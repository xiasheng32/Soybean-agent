"""千问 AI 平台的付费生成工具。只向模型返回结果摘要。"""

import asyncio
import os
import re
import time
import uuid
from datetime import datetime
from pathlib import Path
from tempfile import NamedTemporaryFile

from agents import function_tool
from httpx import AsyncClient, HTTPError, InvalidURL, TimeoutException, TransportError, URL
from PIL import Image

if __package__:
    from .media_prompts import BriefError, MediaDirector
    from .media_options import IMAGE, VIDEO, prompt_selection
else:
    from media_prompts import BriefError, MediaDirector
    from media_options import IMAGE, VIDEO, prompt_selection

ORIGIN = "https://cn-beijing.maas.qianwenaiapi.com"
ENDPOINTS = {
    IMAGE: "image-generation/generation",
    VIDEO: "video-generation/video-synthesis",
}
POLL_SECONDS = {IMAGE: 3, VIDEO: 5}
MAX_DOWNLOAD = 256 * 1024**2
IMAGE_EXTENSIONS = {"PNG": ".png", "JPEG": ".jpg", "WEBP": ".webp"}


class GenerationError(Exception):
    """可以直接展示给用户的错误信息。"""


def _error(ctx, error):
    if isinstance(error, (GenerationError, BriefError)):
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


def _response(response):
    try:
        data = response.json()
    except ValueError:
        data = {}
    if response.is_error or data.get("code"):
        code = str(data.get("code", response.status_code))
        code = code if re.fullmatch(r"[\w.-]{1,80}", code) else str(response.status_code)
        raise GenerationError(f"千问平台请求失败（{code}），请检查模型权限、额度和参数。")
    return data["output"]


async def _generate(client, headers, model, prompt, parameters):
    inputs = {"prompt": prompt}
    if model == IMAGE:
        inputs = {"messages": [{"role": "user", "content": [{"text": prompt}]}]}
    response = await client.post(
        f"{ORIGIN}/api/v1/services/aigc/{ENDPOINTS[model]}",
        headers={**headers, "X-DashScope-Async": "enable"},
        json={"model": model, "input": inputs, "parameters": parameters},
    )
    output = _response(response)
    task_id = output["task_id"]
    if not re.fullmatch(r"[\w-]{1,128}", task_id):
        raise GenerationError("生成任务编号无效。")
    # 仅查询原任务，避免重复提交计费请求。
    async with asyncio.timeout(1800):
        failures = 0
        while output["task_status"] in ("PENDING", "RUNNING"):
            await asyncio.sleep(POLL_SECONDS[model] * 2**failures)
            try:
                poll = await client.get(f"{ORIGIN}/api/v1/tasks/{task_id}", headers=headers)
            except TransportError:
                poll = None
            if poll is None or poll.status_code in (408, 429, 500, 502, 503, 504):
                if failures >= 2:
                    raise GenerationError(f"暂时无法查询结果，请在千问平台查看原任务 {task_id}。")
                failures += 1
                continue
            output = _response(poll)
            failures = 0
    if output["task_status"] != "SUCCEEDED":
        raise GenerationError(f"生成未成功，请在千问平台查看任务 {task_id}。")
    return output


async def _download(client, url, file):
    # 只访问平台和模型提供商的签名地址，不向存储服务传递 API Key。
    try:
        target = URL(url)
    except (InvalidURL, TypeError) as exc:
        raise GenerationError("生成结果的下载地址无效。") from exc
    domains = (".aliyuncs.com", ".qianwenaiapi.com", ".aliyuncs.com.cn", ".klingai.com", ".kechuangai.com")
    if target.scheme != "https" or target.port is not None or target.userinfo or not target.host.endswith(domains):
        raise GenerationError("生成结果的下载地址无效。")
    async with client.stream("GET", target) as response:
        response.raise_for_status()
        async for chunk in response.aiter_bytes(256 * 1024):
            if file.tell() + len(chunk) > MAX_DOWNLOAD:
                raise GenerationError("生成文件超过 256 MiB。")
            file.write(chunk)


def _extension(file, model):
    file.seek(0)
    if model == VIDEO:
        if file.read(12)[4:8] != b"ftyp":
            raise GenerationError("平台未返回有效的 MP4 视频。")
        return ".mp4"
    try:
        with Image.open(file, formats=list(IMAGE_EXTENSIONS)) as image:
            image.verify()
            return IMAGE_EXTENSIONS[image.format]
    except (OSError, SyntaxError, Image.DecompressionBombError) as exc:
        raise GenerationError("平台未返回有效的图片。") from exc


async def _save(client, folder, model, url):
    folder.mkdir(parents=True, exist_ok=True, mode=0o700)
    temp = NamedTemporaryFile(dir=folder, delete=False)
    try:
        with temp as file:
            await _download(client, url, file)
            extension = _extension(file, model)
        path = folder / (uuid.uuid4().hex + extension)
        Path(temp.name).replace(path)
        return path
    finally:
        Path(temp.name).unlink(missing_ok=True)


async def _save_result(client, directory, selection, output):
    model = selection.model
    if model == IMAGE:
        url = next((item["image"] for choice in output["choices"]
                    for item in choice["message"]["content"] if item.get("image")), None)
    else:
        url = output.get("video_url")
    if not url:
        raise GenerationError("没有可保存的生成结果。")
    path = await _save(client, directory, model, url)
    return dict(file=path.name, model=model, scale=selection.summary,
                status="已在对话中展示，可直接下载。请勿重复生成或编造链接。")


def _cloud_times(output):
    """只记录平台明确返回的排队和执行耗时，不把网络和轮询等待算入渲染。"""
    try:
        submitted, started, ended = (datetime.fromisoformat(output[key])
                                     for key in ("submit_time", "scheduled_time", "end_time"))
        if submitted <= started <= ended:
            return dict(queue=round((started - submitted).total_seconds() * 1000),
                        render=round((ended - started).total_seconds() * 1000))
    except (KeyError, ValueError, TypeError, OverflowError):
        pass
    return {}


def generation_tools(directory: Path | None = None, *, director: MediaDirector | None = None, details=None, preset=None):
    """图片和视频按提示词直接生成。"""
    submitted = set()
    lock = asyncio.Lock()

    async def run(prompt, kind):
        if not prompt.strip():
            raise GenerationError("请提供生成内容描述。")
        if directory is None:
            raise GenerationError("缺少网页会话的保存目录。")
        key = os.getenv("DASHSCOPE_API_KEY")
        if not key:
            raise GenerationError("请先配置 DASHSCOPE_API_KEY。")
        request = (kind, prompt.strip())
        if request in submitted:
            return "本轮已处理过相同内容，不再重复生成。"
        submitted.add(request)
        async with lock:
            try:
                selection = prompt_selection(kind, prompt, preset)
            except ValueError as exc:
                raise GenerationError(f"提示词中的生成规格不受支持，未提交任务。{exc}") from exc
            model = selection.model
            parameters = selection.parameters
            start = time.monotonic()
            if director:
                prompt = await director.enhance(prompt, model, parameters)
            prepared = time.monotonic()
            async with AsyncClient(timeout=90) as client:
                headers = {"Authorization": f"Bearer {key}"}
                output = await _generate(client, headers, model, prompt, parameters)
                received = time.monotonic()
                result = await _save_result(client, directory, selection, output)
                if details is not None:
                    # 元数据只交给本轮网页，避免把长提示词再传回对话模型。
                    timings = dict(prepare=round((prepared - start) * 1000),
                                   request=round((received - prepared) * 1000),
                                   save=round((time.monotonic() - received) * 1000),
                                   **_cloud_times(output))
                    details[result["file"]] = dict(prompt=prompt, timingsMs=timings)
                return result

    @function_tool(failure_error_function=_error)
    async def generate_image(prompt: str):
        """文生图。保留主体、用途、风格、精确文字和约束。Kling Image 4 单图，支持 2K、4K、8K。仅转述用户明确指定的规格，未指定时由应用填入预设。"""
        return await run(prompt, IMAGE)

    @function_tool(failure_error_function=_error)
    async def generate_video(prompt: str):
        """文生视频。保留主体、动作、镜头、台词和声音要求。Kling 4.5 Preview 固定有声，480P 或 1080P，3 至 45 整秒。仅转述用户明确指定的规格，未指定时由应用填入预设。"""
        return await run(prompt, VIDEO)

    return {tool.name: tool for tool in (generate_image, generate_video)}
