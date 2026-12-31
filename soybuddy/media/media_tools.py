"""百灵图片生成。参考图仅来自用户本轮输入，生成结果只向对话模型返回摘要。"""

import asyncio
import base64
import os
import time
import uuid
from io import BytesIO
from pathlib import Path
from tempfile import NamedTemporaryFile

from agents import function_tool
from httpx import AsyncClient, ConnectError, ConnectTimeout, HTTPError, PoolTimeout, TimeoutException
from PIL import Image

from soybuddy.media.media_prompts import BriefError, MediaDirector, retry_delay
from soybuddy.media.media_options import IMAGE, prompt_selection

ENDPOINT = "https://api.ant-ling.com/v1/images/generations"
EDIT_ENDPOINT = "https://api.ant-ling.com/v1/images/edits"
MAX_RESPONSE = 64 * 1024**2


class GenerationError(Exception):
    """可以直接展示给用户的错误信息。"""


def _gateway_blocked(response):
    """识别接口网关（如阿里云 WAF）返回的 HTML 拦截页，区别于 API 的 JSON 错误。"""
    if response.status_code not in (403, 405):
        return False
    content_type = response.headers.get("content-type", "").lower()
    head = response.content[:512].lstrip().lower()
    return "html" in content_type or head.startswith(b"<")


def _error(ctx, error):
    if isinstance(error, (GenerationError, BriefError)):
        message = str(error)
    elif isinstance(error, (ConnectError, ConnectTimeout, PoolTimeout)):
        message = "重试后仍无法连接百灵，请检查网络。"
    elif isinstance(error, (TimeoutError, TimeoutException)):
        message = "请求超时，云端任务可能仍在运行。"
    elif isinstance(error, HTTPError):
        message = "网络请求失败，请检查百灵平台连接。"
    elif isinstance(error, OSError):
        message = "无法保存生成结果，请检查磁盘空间和目录权限。"
    else:
        message = "参数或生成结果格式无效。"
    return f"操作失败：{message}请勿自动重试。"


def _reference_files(references):
    """只解码应用已校验的内嵌图片，不接受模型指定的路径或 URL。"""
    files = []
    for index, url in enumerate(references, 1):
        try:
            header, encoded = url.split(",", 1)
            mime = header.removeprefix("data:").removesuffix(";base64")
            if header != f"data:{mime};base64" or mime not in ("image/png", "image/jpeg", "image/webp", "image/gif"):
                raise ValueError()
            raw = base64.b64decode(encoded, validate=True)
            if not raw:
                raise ValueError()
            if mime == "image/gif":
                with Image.open(BytesIO(raw), formats=["GIF"]) as image:
                    frame = BytesIO()
                    image.convert("RGBA").save(frame, "PNG")
                    mime, raw = "image/png", frame.getvalue()
        except (ValueError, OSError, Image.DecompressionBombError) as exc:
            raise GenerationError(f"无法读取第 {index} 张参考图，请重新添加。") from exc
        files.append(("image[]", (f"reference-{index}.{mime.split('/')[1]}", raw, mime)))
    return files


async def _generate(client, key, prompt, size, *, director=None, references=()):
    # POST 可能已产生费用。只在连接尚未建立或明确限流、过载时补试一次。
    payload = dict(model=IMAGE, prompt=prompt, size=size, output_format="png", response_format="b64_json")
    if references:
        # 百灵 edits 使用同名 image[] 字段。用字节而非文件游标，限流后可原样重发。
        endpoint = EDIT_ENDPOINT
        body = dict(data=payload, files=await asyncio.to_thread(_reference_files, references))
    else:
        endpoint, body = ENDPOINT, dict(json=payload)
    for attempt in range(2):
        try:
            response = await client.post(endpoint, headers={"Authorization": f"Bearer {key}"}, **body)
        except (ConnectError, ConnectTimeout, PoolTimeout):
            if attempt:
                raise
            reason, delay = "未能连接百灵", 1
        else:
            if attempt or response.status_code not in (429, 503):
                break
            reason = "百灵请求受限" if response.status_code == 429 else "百灵服务繁忙"
            delay = retry_delay(response, 2)
            if delay is None:
                break
        if director:
            await director.retry(f"{reason}，自动重试 1 次。", delay)
        else:
            await asyncio.sleep(delay)
    if not response.is_success:
        if _gateway_blocked(response):
            raise GenerationError(
                f"百灵图片生成请求失败（HTTP {response.status_code}）。请求被百灵接口防火墙拦截，请切换网络或代理节点后重试。")
        hint = {
            400: "请检查提示词与图片尺寸。", 401: "请检查百灵 API 密钥。",
            402: "请检查百灵账户余额。", 403: "请检查模型权限。",
            428: "请求未通过内容审核。", 429: "请求过于频繁，请稍后再试。",
            503: "百灵服务繁忙，请稍后再试。",
        }.get(response.status_code, "请在百灵平台查看请求状态。")
        raise GenerationError(f"百灵图片生成请求失败（HTTP {response.status_code}）。{hint}")
    if len(response.content) > MAX_RESPONSE:
        raise GenerationError("百灵返回的图片数据过大。")
    try:
        encoded = response.json()["data"][0]["b64_json"]
        return base64.b64decode(encoded, validate=True)
    except (ValueError, TypeError, KeyError, IndexError) as exc:
        raise GenerationError("百灵未返回有效的图片数据。") from exc


def _save_result(directory, canvas, data):
    try:
        with Image.open(BytesIO(data), formats=["PNG"]) as image:
            if max(image.size) > 4096:
                raise GenerationError("百灵返回的图片尺寸超出限制。")
            image.verify()
    except (OSError, SyntaxError, ValueError, Image.DecompressionBombError) as exc:
        raise GenerationError("百灵未返回有效的 PNG 图片。") from exc
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    path = directory / (uuid.uuid4().hex + ".png")
    with NamedTemporaryFile(dir=directory, delete_on_close=False) as temp:
        temp.write(data)
        temp.close()
        Path(temp.name).replace(path)
    return dict(file=path.name, model=IMAGE, scale=canvas.summary,
                status="已在对话中展示，可直接下载。请勿重复生成或编造链接。")


def generation_tools(directory: Path | None = None, *, director: MediaDirector | None = None,
                     details=None, preset=None, references=()):
    """按本轮提示词和可选参考图生成图片。"""
    submitted = set()
    lock = asyncio.Lock()

    @function_tool(failure_error_function=_error)
    async def generate_image(prompt: str):
        """百灵 Ming-Image-0.2-Design 图片生成与编辑。本轮附图自动作为参考图，按顺序说明要修改和保留的部分。保留主体、用途、风格、精确文字和约束。支持 1K、2K，默认 2K。只转述用户明确的规格，画幅由创作指导按内容选择。"""
        if not prompt.strip():
            raise GenerationError("请提供生成内容描述。")
        if directory is None:
            raise GenerationError("缺少网页会话的保存目录。")
        key = os.getenv("ANT_LING_API_KEY")
        if not key:
            raise GenerationError("请在本机「模型供应商」中配置百灵 ANT_LING_API_KEY。")
        request = prompt.strip()
        if request in submitted:
            return "本轮已处理过相同内容，不再重复生成。"
        submitted.add(request)
        async with lock:
            try:
                canvas = prompt_selection(prompt, preset)
            except ValueError as exc:
                raise GenerationError(f"未提交任务。{exc}") from exc
            start = time.monotonic()
            if director:
                prompt, canvas = await director.enhance(prompt, canvas, references)
            elif canvas.ratio == "auto":
                raise GenerationError("自动选择画幅需要创作指导，请指定画幅。")
            prepared = time.monotonic()
            async with AsyncClient(timeout=300) as client:
                data = await _generate(client, key, prompt, canvas.size, director=director, references=references)
            received = time.monotonic()
            result = _save_result(directory, canvas, data)
            if references:
                result["scale"] += f" · {len(references)} 张参考图"
            if details is not None:
                timings = dict(prepare=round((prepared - start) * 1000),
                               request=round((received - prepared) * 1000),
                               save=round((time.monotonic() - received) * 1000))
                details[result["file"]] = dict(prompt=prompt, timingsMs=timings)
            return result

    return {generate_image.name: generate_image}
