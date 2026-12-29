"""本地图片输入与 Responses 工具图片适配。"""

import base64
import re
import shlex
import struct
from dataclasses import dataclass
from io import BytesIO
from pathlib import Path

from agents.run_config import CallModelData, ModelInputData
from PIL import ExifTags, Image, ImageOps, UnidentifiedImageError
from pillow_heif import register_heif_opener

register_heif_opener(thumbnails=False, depth_images=False, aux_images=False)
IMAGE_TYPES = {".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp", ".tiff", ".tif", ".avif", ".heic", ".heif"}


def local_path(root: Path, path: str) -> Path:
    target = Path.from_uri(path) if path.startswith("file://") else Path(path).expanduser()
    return (root / target).resolve()


def _encode(source: Image.Image, *, jpeg: bool) -> tuple[str, bytes]:
    """只处理主图，按需缩小，移除 EXIF 等附加元数据。"""
    if source.width * source.height > 50_000_000:
        raise ValueError("图片超过 5000 万像素，请先缩小。")
    source.thumbnail((2560, 2560), Image.Resampling.LANCZOS)
    image = ImageOps.exif_transpose(source).convert("RGBA")
    canvas = Image.new("RGB", image.size, "white")
    canvas.paste(image, mask=image.getchannel("A"))
    buffer = BytesIO()
    if not jpeg:
        canvas.save(buffer, format="PNG")
        if buffer.tell() <= 4_000_000:
            return "image/png", buffer.getvalue()
        buffer = BytesIO()
    canvas.save(buffer, format="JPEG", quality=92)
    return "image/jpeg", buffer.getvalue()


def _has_live_id(note: bytes) -> bool:
    """Apple MakerNote 的 0x11 是静态照片与配对视频共享的 UUID。只判断，不保存编号。"""
    if not isinstance(note, bytes) or len(note) < 16 or not note.startswith(b"Apple iOS\0"):
        return False
    order = {b"MM": ">", b"II": "<"}.get(note[12:14])
    if not order:
        return False
    count, = struct.unpack_from(order + "H", note, 14)
    if count > (len(note) - 16) // 12:
        return False
    for pos in range(16, 16 + count * 12, 12):
        tag, kind, size, offset = struct.unpack_from(order + "HHII", note, pos)
        if tag == 0x11 and kind == 2 and size in (36, 37) and offset + size <= len(note):
            value = note[offset:offset + size].rstrip(b"\0")
            return bool(re.fullmatch(rb"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}", value, re.I))
    return False


@dataclass(frozen=True)
class Photo:
    jpeg: bytes
    live: bool


def convert_live_photo(source: Image.Image, *, raw: bytes | None = None, prepared: str = "") -> Photo | None:
    """输入工具，在模型请求前提取静态主图。普通图片交回原有流程。"""
    if source.format not in ("HEIF", "MPO", "JPEG"):
        return None
    exif = source.getexif()
    note = exif.get_ifd(ExifTags.IFD.Exif).get(ExifTags.IFD.MakerNote)
    live = _has_live_id(note)
    # Safari 可能已将 HEIC 转为带 HDR 辅图的 JPEG (MPO)，也可能仅保留普通 JPEG。
    # 文件后缀、相机型号和多图容器都不能单独证明这是实况照片。
    if source.format == "JPEG" and not live and exif.get(ExifTags.Base.Make) != "Apple":
        if prepared not in ("live", "still"):
            return None
        # 设备端已完成转换。仍校验实际像素，只复用无相机元数据的单帧 JPEG。
        if raw is not None and max(source.size) <= 2560 and not exif and not source.info.get("xmp"):
            source.load()
            return Photo(raw, prepared == "live")
    # HEIF 解码器已选择主图。MPO 的首张是主图，其余可能是增益图或深度图。
    _, data = _encode(source, jpeg=True)
    return Photo(data, live or prepared == "live")


def encode_image(source: Image.Image, *, jpeg=False) -> tuple[str, bytes]:
    photo = convert_live_photo(source)
    if photo:
        return "image/jpeg", photo.jpeg
    return _encode(source, jpeg=jpeg)


def image_url(file: Path) -> str:
    if not file.is_file():
        raise ValueError("图片不存在或不是普通文件。")
    try:
        with Image.open(file) as source:
            mime, data = encode_image(source)
    except (UnidentifiedImageError, Image.DecompressionBombError, OSError, EOFError, RuntimeError) as error:
        raise ValueError("图片损坏、过大或格式不支持。") from error
    return f"data:{mime};base64," + base64.b64encode(data).decode("ascii")


def user_message(question: str, root: Path) -> dict:
    """仅在输入内容是单个本地图片路径时附加图片。"""
    message = {"role": "user", "content": question}
    if Path(question.strip("'\"")).suffix.lower() not in IMAGE_TYPES:
        return message
    try:
        path = local_path(root, question)
        if not path.is_file():
            parts = shlex.split(question)
            if len(parts) != 1 or parts[0] == question:
                return message
            path = local_path(root, parts[0])
            if not path.is_file():
                return message
    except (OSError, ValueError, RuntimeError):
        return message
    return {"role": "user", "content": [
        {"type": "input_text", "text": "请描述这张图片，并识别其中的文字。"},
        {"type": "input_image", "image_url": image_url(path), "detail": "auto"},
    ]}


def forward_tool_images(data: CallModelData, *, vision=True) -> ModelInputData:
    """将工具图片放在同批工具结果之后，兼容只接收文本工具输出的平台。"""
    messages = []
    images = []
    for item in data.model_data.input:
        output = item.get("output") if item.get("type") == "function_call_output" else None
        if isinstance(output, list):
            pictures = [p for p in output if isinstance(p, dict) and p.get("type") == "input_image"]
            if pictures:
                if vision:
                    images.extend(pictures)
                    note = "图片已读取，见随后的图片消息。"
                else:
                    note = "Pro 无法查看图片，请提示用户切换到 Flash，不要重复读取。"
                text = [p["text"] for p in output if isinstance(p, dict) and p.get("type") == "input_text" and isinstance(p.get("text"), str)]
                item = {**item, "output": "\n".join([*text, note])}
        if images and item.get("type") != "function_call_output":
            messages.append({"role": "user", "content": images})
            images = []
        messages.append(item)
    if images:
        messages.append({"role": "user", "content": images})
    return ModelInputData(input=messages, instructions=data.model_data.instructions)
