"""请求体限制与上传图片校验。"""
import base64
import io
import re

from PIL import Image

from soybuddy.media.vision import convert_live_photo
from soybuddy.protocol import MAX_IMAGE_BYTES, MAX_IMAGE_EDGE, MAX_IMAGES, RequestError, field

IMAGE_FORMATS = {"JPEG": "image/jpeg", "PNG": "image/png", "GIF": "image/gif", "WEBP": "image/webp"}
# Allow for base64 padding, file names and the prompt.
MAX_CHAT_BYTES = 4 * ((MAX_IMAGE_BYTES + 2) // 3) + 256 * 1024


def prepare_image(raw, prepared=""):
    try:
        # Pillow 缺少可选的 WebP 插件时会在尝试该格式时中断，先识别 HEIF 主图。
        with Image.open(io.BytesIO(raw), formats=("HEIF", *IMAGE_FORMATS)) as image:
            if max(image.size) > MAX_IMAGE_EDGE:
                raise RequestError(f"图片宽高均不能超过 {MAX_IMAGE_EDGE} 像素。")
            photo = convert_live_photo(image, raw=raw, prepared=prepared)
            if photo:
                return dict(mime="image/jpeg", data=photo.jpeg, photo="live" if photo.live else "still")
            mime = IMAGE_FORMATS[image.format]
            image.verify()
            return dict(mime=mime, data=raw)
    except RequestError:
        raise
    except Exception:
        # Different image decoders raise different errors for corrupt data.
        raise RequestError("图片损坏或格式不支持，请使用 JPEG、PNG、WebP、GIF、HEIC 或 HEIF。") from None


def decode_images(items, *, library=None):
    if not isinstance(items, list) or len(items) > MAX_IMAGES:
        raise RequestError(f"每条消息最多添加 {MAX_IMAGES} 张图片。")
    images = []
    remaining = MAX_IMAGE_BYTES
    for item in items:
        if not isinstance(item, dict):
            raise RequestError("图片格式不正确。")
        if "library" in item:
            if not library or set(item) != {"library"}:
                raise RequestError("资料引用无效，请重新选择。")
            name, raw = library(field(item, "library"), remaining)
            if len(raw) > remaining:
                raise RequestError(f"图片合计不能超过 {MAX_IMAGE_BYTES // 1024**2} MiB。", 413)
            images.append({"name": name, **prepare_image(raw)})
            remaining -= len(raw)
            continue
        if "id" in item:
            image_id = field(item, "id", 32)
            if not re.fullmatch(r"[0-9a-f]{32}", image_id) or "data" in item:
                raise RequestError("图片引用无效，请重新添加。")
            images.append({"id": image_id})
            continue
        name = item.get("name", "图片")
        data = item.get("data")
        if not isinstance(name, str) or len(name) > 255 or not isinstance(data, str) or not data:
            raise RequestError("图片信息不完整，请重新添加。")
        try:
            name.encode("utf-8")
            raw = base64.b64decode(data, validate=True)
        except ValueError:
            raise RequestError("无法读取图片，请重新添加。") from None
        remaining -= len(raw)
        if remaining < 0:
            raise RequestError(f"图片合计不能超过 {MAX_IMAGE_BYTES // 1024**2} MiB。", 413)
        name = name.replace("\\", "/").split("/")[-1].strip() or "图片"
        # 兼容已在 Safari 草稿中转为 JPEG、仍沿用原文件名的照片。
        prepared = item.get("photo") or ("still" if re.search(r"\.hei[cf]s?$", name, re.I) else "")
        images.append({"name": name, **prepare_image(raw, prepared)})
    return images
