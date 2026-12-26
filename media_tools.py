"""千问平台文生图、文生视频。只向模型返回结果摘要，不转发媒体数据和临时链接。"""

import asyncio
import base64
import os
import re
import uuid
from pathlib import Path
from tempfile import NamedTemporaryFile
from typing import Literal

from agents import function_tool
from httpx import AsyncClient, HTTPError, TimeoutException, URL
from PIL import Image

ORIGIN = "https://cn-beijing.maas.qianwenaiapi.com"
IMAGE_MODEL = "qwen-image-3.0-pro"
VIDEO_MODEL = "wan3.0-video"
POLL_SECONDS = 15
MAX_DOWNLOAD = 256 * 1024**2


class GenerationError(Exception):
    """可以直接展示给用户的错误信息。"""


def _error(ctx, error):
    if isinstance(error, GenerationError):
        message = str(error)
    elif isinstance(error, (TimeoutError, TimeoutException)):
        message = "请求超时，云端任务可能仍在运行。"
    elif isinstance(error, HTTPError):
        message = "网络请求失败，请检查千问平台连接。"
    elif isinstance(error, OSError):
        message = "无法保存生成结果，请检查磁盘空间和目录权限。"
    else:
        message = "参数或生成结果格式无效。"
    return f"操作失败：{message}请勿自动重试。"


def _headers(prompt):
    if not prompt.strip():
        raise GenerationError("请提供生成内容描述。")
    key = os.getenv("DASHSCOPE_API_KEY")
    if not key:
        raise GenerationError("请先配置 DASHSCOPE_API_KEY。")
    return {"Authorization": f"Bearer {key}"}


def _response(response):
    try:
        data = response.json()
    except ValueError:
        data = {}
    if response.is_error or data.get("code"):
        code = str(data.get("code", response.status_code))
        code = code if re.fullmatch(r"[\w.-]{1,80}", code) else str(response.status_code)
        raise GenerationError(f"千问平台请求失败（{code}），请检查模型权限、额度和参数。")
    return data


async def _video_url(client, prompt, parameters):
    headers = _headers(prompt)
    response = await client.post(
        ORIGIN + "/api/v1/services/aigc/video-generation/video-synthesis",
        headers={**headers, "X-DashScope-Async": "enable"},
        json={"model": VIDEO_MODEL, "input": {"prompt": prompt}, "parameters": parameters},
    )
    output = _response(response)["output"]
    task_id = output["task_id"]
    if not re.fullmatch(r"[\w-]{1,128}", task_id):
        raise GenerationError("视频任务编号无效。")
    # 仅查询原任务，避免重复提交计费请求。
    async with asyncio.timeout(1800):
        while output["task_status"] in ("PENDING", "RUNNING"):
            await asyncio.sleep(POLL_SECONDS)
            poll = await client.get(f"{ORIGIN}/api/v1/tasks/{task_id}", headers=headers)
            output = _response(poll)["output"]
    if output["task_status"] != "SUCCEEDED":
        raise GenerationError(f"视频生成未成功，请在千问平台查看任务 {task_id}。")
    return output["video_url"]


async def _download(client, url, file):
    # 使用服务返回的签名地址，不向存储服务传递 API Key。
    target = URL(url)
    if target.scheme != "https" or not target.host.endswith((".aliyuncs.com", ".qianwenaiapi.com", ".aliyuncs.com.cn")):
        raise GenerationError("生成结果的下载地址无效。")
    async with client.stream("GET", target) as response:
        response.raise_for_status()
        async for chunk in response.aiter_bytes(256 * 1024):
            if file.tell() + len(chunk) > MAX_DOWNLOAD:
                raise GenerationError("生成文件超过 256 MiB。")
            file.write(chunk)


async def _save(client, directory, model, *, url=None, encoded=None):
    video = model == VIDEO_MODEL
    folder = directory or Path.home() / ".local/share/soyagent02/generated"
    folder.mkdir(parents=True, exist_ok=True, mode=0o700)
    path = folder / (uuid.uuid4().hex + (".mp4" if video else ".png"))
    temp = NamedTemporaryFile(dir=folder, delete=False)
    try:
        with temp as file:
            if encoded:
                file.write(base64.b64decode(encoded, validate=True))
            else:
                await _download(client, url, file)
            file.seek(0)
            if video:
                if file.read(12)[4:8] != b"ftyp":
                    raise GenerationError("平台未返回有效的 MP4 视频。")
            else:
                with Image.open(file, formats=["PNG"]) as image:
                    image.verify()
        Path(temp.name).replace(path)
    finally:
        Path(temp.name).unlink(missing_ok=True)
    if directory is None:
        return f"生成完成，文件已保存到 {path}"
    return {"file": path.name, "model": model, "status": "已在对话中展示，可直接下载。请勿重复生成或编造链接。"}


def generation_tools(directory: Path | None = None):
    """网页端每个会话有独立目录，终端使用应用的生成目录。"""
    @function_tool(failure_error_function=_error)
    async def generate_image(prompt: str, size: str = "1024x1024"):
        """文生图。仅在用户明确要求绘图时用 Qwen-Image-3.0-Pro 生成一张 PNG。size 为宽x高，默认 1024x1024。"""
        match = re.fullmatch(r"(\d{2,4})[xX*×](\d{2,4})", size)
        if not match:
            raise GenerationError("尺寸应为宽x高，例如 1024x1024。")
        w, h = map(int, match.groups())
        if not (512**2 <= w * h <= 2048**2 and 1 / 8 <= w / h <= 8):
            raise GenerationError("图片总像素应为 512² 至 2048²，宽高比在 1:8 至 8:1 之间。")
        async with AsyncClient(timeout=600) as client:
            response = await client.post(
                ORIGIN + "/compatible-mode/v1/images/generations", headers=_headers(prompt),
                json={"model": IMAGE_MODEL, "prompt": prompt, "size": f"{w}x{h}",
                      "n": 1, "response_format": "b64_json"},
            )
            item = _response(response)["data"][0]
            return await _save(client, directory, IMAGE_MODEL, encoded=item.get("b64_json"), url=item.get("url"))

    @function_tool(failure_error_function=_error)
    async def generate_video(prompt: str, duration: int = 5,
                             ratio: Literal["16:9", "9:16", "1:1", "4:3", "3:4", "21:9", "adaptive"] = "16:9",
                             resolution: Literal["480P", "720P", "1080P"] = "720P", audio: bool = True):
        """文生视频。仅在用户明确要求生成视频时调用 Wan3.0-Video。时长 2–30 秒，默认 5 秒、16:9、720P。
        默认生成有声 MP4，audio 设为 true。仅当用户明确要求静音或无声时设为 false。
        """
        if not 2 <= duration <= 30:
            raise GenerationError("视频时长应为 2 至 30 秒。")
        async with AsyncClient(timeout=90) as client:
            url = await _video_url(client, prompt, dict(duration=duration, ratio=ratio, resolution=resolution, audio=audio))
            return await _save(client, directory, VIDEO_MODEL, url=url)

    return {tool.name: tool for tool in (generate_image, generate_video)}
