"""本地图片输入与 Chat Completions 的工具图片适配。"""

import base64
import shlex
from io import BytesIO
from pathlib import Path

from agents.run_config import CallModelData, ModelInputData
from PIL import Image, ImageOps, UnidentifiedImageError
from pillow_heif import register_heif_opener

register_heif_opener(thumbnails=False, depth_images=False, aux_images=False)
IMAGE_TYPES = {".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp", ".tiff", ".tif", ".avif", ".heic", ".heif"}


def local_path(root: Path, path: str) -> Path:
    target = Path.from_uri(path) if path.startswith("file://") else Path(path).expanduser()
    return (root / target).resolve()


def encode_image(source: Image.Image) -> tuple[str, bytes]:
    """只处理主图，按需缩小，移除 EXIF 等附加元数据。"""
    if source.width * source.height > 50_000_000:
        raise ValueError("图片超过 5000 万像素，请先缩小。")
    source.thumbnail((2560, 2560), Image.Resampling.LANCZOS)
    image = ImageOps.exif_transpose(source).convert("RGBA")
    canvas = Image.new("RGB", image.size, "white")
    canvas.paste(image, mask=image.getchannel("A"))
    buffer = BytesIO()
    if source.format != "HEIF":
        canvas.save(buffer, format="PNG")
        if buffer.tell() <= 4_000_000:
            return "image/png", buffer.getvalue()
        buffer = BytesIO()
    canvas.save(buffer, format="JPEG", quality=92)
    return "image/jpeg", buffer.getvalue()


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
    """支持直接粘贴路径、终端拖入图片，或 /image "路径" 问题。"""
    message = {"role": "user", "content": question}
    if question == "/image" or question.startswith("/image "):
        args = shlex.split(question)
        if len(args) < 2:
            raise ValueError('用法：/image "图片路径" 你的问题')
        path = args[1]
        prompt = " ".join(args[2:])
    else:
        path = question
        prompt = ""
        if Path(path.strip("'\"")).suffix.lower() not in IMAGE_TYPES:
            return message
        try:
            if not local_path(root, path).is_file():
                parts = shlex.split(question)
                if len(parts) != 1 or not local_path(root, parts[0]).is_file():
                    return message
                path = parts[0]
        except (OSError, ValueError, RuntimeError):
            return message
    return {"role": "user", "content": [
        {"type": "input_text", "text": prompt or "请描述这张图片，并识别其中的文字。"},
        {"type": "input_image", "image_url": image_url(local_path(root, path)), "detail": "auto"},
    ]}


def forward_tool_images(data: CallModelData) -> ModelInputData:
    """Chat Completions 的工具消息只接收文本，将图片放在同批工具结果之后。"""
    messages = []
    images = []
    for item in data.model_data.input:
        output = item.get("output") if item.get("type") == "function_call_output" else None
        if isinstance(output, list):
            pictures = [p for p in output if p.get("type") == "input_image"]
            if pictures:
                images.extend(pictures)
                item = {**item, "output": "图片已读取，见随后的图片消息。"}
        if images and item.get("type") != "function_call_output":
            messages.append({"role": "user", "content": images})
            images = []
        messages.append(item)
    if images:
        messages.append({"role": "user", "content": images})
    return ModelInputData(input=messages, instructions=data.model_data.instructions)
