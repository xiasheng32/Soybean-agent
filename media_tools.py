"""千问 AI 平台的付费生成工具。每次先由应用询价确认，只向模型返回结果摘要。"""

import asyncio
import os
import re
import struct
import uuid
from dataclasses import dataclass
from pathlib import Path
from tempfile import NamedTemporaryFile
from typing import Literal

from agents import function_tool
from httpx import AsyncClient, HTTPError, InvalidURL, TimeoutException, URL
from PIL import Image

ORIGIN = "https://cn-beijing.maas.qianwenaiapi.com"
QWEN_IMAGE = "qwen-image-3.0-pro"
KLING_IMAGE = "kling/kling-v4-image-generation"
HAPPYWAN = "happywan"
KLING_VIDEO = "kling/kling-v4.5-preview-video-generation"
TRIPO_MODEL = "Tripo/Tripo-H3.1"
MODEL_NAMES = {
    QWEN_IMAGE: "qwen-image-3.0-pro", KLING_IMAGE: "Kling Image 4.0",
    HAPPYWAN: "HappyWan", KLING_VIDEO: "Kling 4.5 Preview", TRIPO_MODEL: "Tripo H3.1",
}
IMAGE_MODELS = (QWEN_IMAGE, KLING_IMAGE)
VIDEO_MODELS = (HAPPYWAN, KLING_VIDEO)
ENDPOINTS = {
    **dict.fromkeys(IMAGE_MODELS, "image-generation/generation"),
    **dict.fromkeys(VIDEO_MODELS, "video-generation/video-synthesis"),
    TRIPO_MODEL: "video-generation/3d-generation",
}
POLL_SECONDS = 15
MAX_DOWNLOAD = 256 * 1024**2
IMAGE_EXTENSIONS = {"PNG": ".png", "JPEG": ".jpg", "WEBP": ".webp"}

# 千问按像素面积划档：不超过 2,250,000 为 1K，2K 上限为 2048²。
QWEN_SIZES = {
    ratio: {"1K": f"{w}*{h}", "2K": f"{2*w}*{2*h}"}
    for ratio, (w, h) in {
        "1:1": (1024, 1024), "16:9": (1280, 720), "9:16": (720, 1280),
        "4:3": (1152, 864), "3:4": (864, 1152), "3:2": (1200, 800),
        "2:3": (800, 1200), "21:9": (1456, 624),
    }.items()
}
VIDEO_RATIOS = ("16:9", "9:16", "1:1", "4:3", "3:4", "21:9")


class GenerationError(Exception):
    """可以直接展示给用户的错误信息。"""


@dataclass(frozen=True)
class Selection:
    model: str
    summary: str
    parameters: dict


@dataclass(frozen=True)
class ModelOption:
    model: str
    tiers: dict[str, tuple[int, dict]]
    ratios: tuple[str, ...] = ()
    ratio: str | None = None
    duration: int | None = None
    minimum: int | None = None
    audio: bool | None = None
    geometry: dict[str, int] | None = None
    textures: dict[str, int] | None = None

    @property
    def label(self):
        return MODEL_NAMES[self.model]

    @property
    def sizes(self):
        return QWEN_SIZES if self.model == QWEN_IMAGE else None

    def public(self):
        return dict(id=self.model, label=self.label,
                    rates={name: cents for name, (cents, _) in self.tiers.items()},
                    ratios=self.ratios, ratio=self.ratio, duration=self.duration, minimum=self.minimum,
                    audio=self.audio, sizes=self.sizes, geometry=self.geometry, textures=self.textures)


@dataclass(frozen=True)
class Offer:
    """价格以分为单位，视频按秒计。服务端根据确认的模型、规格和参数计算总额。"""
    question: str
    models: tuple[ModelOption, ...]

    def select(self, name, duration=None, *, model=None, ratio=None, audio=None, enhance=None):
        option = next((item for item in self.models if item.model == model), None)
        if model is None and len(self.models) == 1:
            option = self.models[0]
        if not option:
            raise ValueError("请从本次提供的模型中选择。")
        if name not in option.tiers:
            raise ValueError("请从该模型提供的规格中选择。")
        cents, params = option.tiers[name]
        params = params.copy()
        labels = [option.label]
        if option.ratios:
            if ratio not in option.ratios:
                raise ValueError("该模型不支持此画幅。")
            labels.append(ratio)
        elif ratio is not None:
            raise ValueError("该规格不支持画幅。")
        if option.model == QWEN_IMAGE:
            if type(enhance) is not bool:
                raise ValueError("请选择是否优化提示词。")
            size = QWEN_SIZES[ratio][name]
            params.update(size=size, prompt_extend=enhance)
            labels.extend([size.replace("*", "×"), "优化提示词" if enhance else "原始提示词"])
        elif enhance is not None:
            raise ValueError("该模型不支持此提示词选项。")
        if option.model in (KLING_IMAGE, KLING_VIDEO):
            params["aspect_ratio"] = ratio
        if option.model == HAPPYWAN:
            if type(audio) is not bool:
                raise ValueError("请选择视频声音。")
            params.update(reference_task_type="auto", ratio=ratio, audio=audio)
        elif audio is not None:
            raise ValueError("该模型不支持切换声音。")
        if option.duration is not None:
            if type(duration) is not int or not option.minimum <= duration <= 45:
                raise ValueError(f"视频时长应为 {option.minimum} 至 45 秒的整数。")
            params["duration"] = duration
            cents *= duration
            labels.extend(["静音" if audio is False else "有声", name, f"{duration} 秒"])
        elif duration is not None:
            raise ValueError("该规格不支持时长。")
        else:
            labels.append(name)
        labels.append(f"约 ¥{cents / 100:.2f}")
        return Selection(option.model, " · ".join(labels), params)


# 北京地域公开原价，优惠以账单为准。https://platform.qianwenai.com/docs/developer-guides/getting-started/model-prices
def image_offer(ratio):
    return Offer("选择文生图模型", (
        ModelOption(QWEN_IMAGE, {"1K": (25, dict(n=1)), "2K": (50, dict(n=1))},
                    tuple(QWEN_SIZES), ratio if ratio in QWEN_SIZES else "1:1"),
        ModelOption(KLING_IMAGE, {
            label: (cents, dict(result_type="single", n=1, resolution=label.lower()))
            for label, cents in (("2K", 40), ("4K", 60), ("8K", 100))
        }, (*QWEN_SIZES, "auto"), ratio),
    ))


def video_offer(ratio, duration, audio=True):
    if not 2 <= duration <= 45:
        raise GenerationError("视频时长应为 2 至 45 秒。")
    return Offer("选择文生视频模型", (
        ModelOption(HAPPYWAN, {
            label: (cents, dict(resolution=label))
            for label, cents in (("480P", 30), ("720P", 60), ("1080P", 120))
        }, (*VIDEO_RATIOS, "adaptive"), ratio, duration, 2, audio),
        ModelOption(KLING_VIDEO, {
            "480P 样片": (40, dict(resolution="480p")),
            "1080P 正片": (150, dict(resolution="1080p")),
        }, VIDEO_RATIOS, ratio if ratio in VIDEO_RATIOS else "16:9", max(3, duration), 3),
    ))


def tripo_offer():
    # 文生 3D 基础价 10 积分，Ultra 加 20 积分，贴图另计，每积分 7 分。
    geometry = {"标准": ("standard", 10), "Ultra": ("ultra", 30)}
    textures = {"无贴图": (None, 0), "2K 贴图": ("standard", 10),
                "4K 贴图": ("detailed", 20), "8K 贴图": ("extreme", 30)}
    base = {label: points * 7 for label, (_, points) in geometry.items()}
    extra = {label: points * 7 for label, (_, points) in textures.items()}
    tiers = {}
    for label, (precision, _) in geometry.items():
        for texture, (quality, _) in textures.items():
            params = dict(geometry_quality=precision, texture=bool(quality), pbr=bool(quality))
            if quality:
                params["texture_quality"] = quality
            tiers[f"{label} · {texture}"] = (base[label] + extra[texture], params)
    option = ModelOption(TRIPO_MODEL, tiers, geometry=base, textures=extra)
    return Offer(f"{option.label} · 文生 3D（GLB）", (option,))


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
    if model in IMAGE_MODELS:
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
        while output["task_status"] in ("PENDING", "RUNNING"):
            await asyncio.sleep(POLL_SECONDS)
            poll = await client.get(f"{ORIGIN}/api/v1/tasks/{task_id}", headers=headers)
            output = _response(poll)
    if output["task_status"] != "SUCCEEDED":
        raise GenerationError(f"生成未成功，请在千问平台查看任务 {task_id}。")
    return output


async def _download(client, url, file):
    # 只访问平台和模型提供商的签名地址，不向存储服务传递 API Key。
    try:
        target = URL(url)
    except (InvalidURL, TypeError) as exc:
        raise GenerationError("生成结果的下载地址无效。") from exc
    domains = (".aliyuncs.com", ".qianwenaiapi.com", ".aliyuncs.com.cn",
               ".klingai.com", ".kechuangai.com", ".tripo3d.com")
    if target.scheme != "https" or target.userinfo or not target.host.endswith(domains):
        raise GenerationError("生成结果的下载地址无效。")
    async with client.stream("GET", target) as response:
        response.raise_for_status()
        async for chunk in response.aiter_bytes(256 * 1024):
            if file.tell() + len(chunk) > MAX_DOWNLOAD:
                raise GenerationError("生成文件超过 256 MiB。")
            file.write(chunk)


def _extension(file, model):
    size = file.tell()
    file.seek(0)
    if model in VIDEO_MODELS:
        if file.read(12)[4:8] != b"ftyp":
            raise GenerationError("平台未返回有效的 MP4 视频。")
        return ".mp4"
    if model == TRIPO_MODEL:
        header = file.read(20)
        if (len(header) < 20 or header[:12] != struct.pack("<4sII", b"glTF", 2, size)
                or header[16:20] != b"JSON" or not 0 < int.from_bytes(header[12:16], "little") <= size - 20):
            raise GenerationError("平台未返回有效的 GLB 模型。")
        return ".glb"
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


async def _save_result(client, directory, model, output, selection):
    folder = directory or Path.home() / ".local/share/soyagent02/generated"
    preview = None
    if model in IMAGE_MODELS:
        content = output["choices"][0]["message"]["content"]
        url = next(item["image"] for item in content if item.get("image"))
    elif model in VIDEO_MODELS:
        url = output["video_url"]
    else:
        item = output["results"][0]
        key = "pbr_model_url" if selection.parameters["pbr"] else "base_model_url"
        url = item.get(key) or item["model_url"]
        preview = item.get("rendered_image_url")
    path = await _save(client, folder, model, url)
    if directory is None:
        return f"生成完成（{selection.summary}），文件已保存到 {path}"
    result = dict(file=path.name, model=model, scale=selection.summary,
                  status="已在对话中展示，可直接下载。请勿重复生成或编造链接。")
    if preview:
        # 预览图不影响已保存的 GLB，也不触发新的生成任务。
        try:
            async with asyncio.timeout(15):
                result["preview"] = (await _save(client, folder, KLING_IMAGE, preview)).name
        except (TimeoutError, HTTPError, OSError, GenerationError):
            pass
    return result


def generation_tools(directory: Path | None = None, *, choose_media=None):
    """网页端每个会话有独立目录，终端使用应用的生成目录。"""
    async def run(prompt, offer):
        if not prompt.strip():
            raise GenerationError("请提供生成内容描述。")
        key = os.getenv("DASHSCOPE_API_KEY")
        if not key:
            raise GenerationError("请先配置 DASHSCOPE_API_KEY。")
        if choose_media is None:
            raise GenerationError("未确认生成规格，未提交任务。")
        selection = await choose_media(offer)
        if selection is None:
            return "用户已取消生成，未提交任务。请勿重试。"
        model = selection.model
        async with AsyncClient(timeout=90) as client:
            headers = {"Authorization": f"Bearer {key}"}
            output = await _generate(client, headers, model, prompt, selection.parameters)
            return await _save_result(client, directory, model, output, selection)

    @function_tool(failure_error_function=_error)
    async def generate_image(prompt: str, ratio: Literal["auto", "9:16", "2:3", "3:4", "1:1",
                                                         "4:3", "3:2", "16:9", "21:9"] = "1:1"):
        """文生图。仅在用户明确要求绘图时调用。ratio 为建议画幅，用户会自行选择千问或可灵模型和生成参数。"""
        return await run(prompt, image_offer(ratio))

    @function_tool(failure_error_function=_error)
    async def generate_video(prompt: str, duration: int = 5,
                             ratio: Literal["16:9", "9:16", "1:1", "4:3", "3:4", "21:9", "adaptive"] = "16:9",
                             audio: bool = True):
        """文生视频。用户选择 HappyWan 或 Kling 4.5 Preview 和生成参数。建议时长 2–45 秒，默认 5 秒。明确要求静音时设 audio=false。不要在 prompt 里固定总时长或分辨率。"""
        return await run(prompt, video_offer(ratio, duration, audio))

    @function_tool(failure_error_function=_error)
    async def generate_3d(prompt: str):
        """文生 3D。Tripo H3.1 生成一个 GLB 模型。描述不超过 1024 字符，用户选择几何精度和贴图。"""
        if len(prompt) > 1024:
            raise GenerationError("3D 模型描述不能超过 1024 个字符。")
        return await run(prompt, tripo_offer())

    return {tool.name: tool for tool in (generate_image, generate_video, generate_3d)}
