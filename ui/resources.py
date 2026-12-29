"""本地网页的静态文件白名单和图片校验。"""
import base64
import io
import re

from PIL import Image

from vision import convert_live_photo
from .chat_store import MAX_IMAGE_BYTES, MAX_IMAGE_EDGE, MAX_IMAGES, RequestError, field

IMAGE_FORMATS = {"JPEG": "image/jpeg", "PNG": "image/png", "GIF": "image/gif", "WEBP": "image/webp"}
# Allow for base64 padding, file names and the prompt.
MAX_CHAT_BYTES = 4 * ((MAX_IMAGE_BYTES + 2) // 3) + 256 * 1024
FILES = {
    **{f"/assets/{name}.svg": (f"vendor/brands/{name}.svg", "image/svg+xml")
       for name in ("deepseek", "ling", "exa", "tavily")},
    "/assets/anysearch.ico": ("vendor/brands/anysearch.ico", "image/x-icon"),
    "/assets/soybean.png": ("../docs/assets/soybean.png", "image/png"),
    "/assets/soybean-32.png": ("../docs/assets/soybean-32.png", "image/png"),
    "/assets/soybean-wave.png": ("../docs/assets/soybean-wave.png", "image/apng"),
    "/assets/JetBrainsMono.woff2": ("../docs/assets/JetBrainsMono.woff2", "font/woff2"),
    "/assets/NotoSansSC.woff2": ("vendor/NotoSansSC.woff2", "font/woff2"),
    "/assets/NotoSansSC-Latin.woff2": ("vendor/NotoSansSC-Latin.woff2", "font/woff2"),
    "/assets/field-050.webp": ("../docs/assets/field-050.webp", "image/webp"),
    "/assets/palette.css": ("../docs/assets/palette.css", "text/css"),
    "/chat.css": ("chat.css", "text/css"),
    "/pet.js": ("../docs/assets/pet.js", "text/javascript"),
    "/verify.js": ("verify.js", "text/javascript"),
    "/home.js": ("home.js", "text/javascript"),
    "/solar.js": ("solar.js", "text/javascript"),
    "/attachments.js": ("attachments.js", "text/javascript"),
    "/library.js": ("library.js", "text/javascript"),
    "/data-table.js": ("data-table.js", "text/javascript"),
    "/code.js": ("code.js", "text/javascript"),
    "/completions.js": ("completions.js", "text/javascript"),
    "/image-suggestions.js": ("image-suggestions.js", "text/javascript"),
    "/activity.js": ("activity.js", "text/javascript"),
    "/tasks.js": ("tasks.js", "text/javascript"),
    "/settings.js": ("settings.js", "text/javascript"),
    "/toolbox.js": ("toolbox.js", "text/javascript"),
    "/clarification.js": ("clarification.js", "text/javascript"),
    "/citations.js": ("citations.js", "text/javascript"),
    "/ui.js": ("ui.js", "text/javascript"),
    "/markdown-it.js": ("vendor/markdown-it.min.js", "text/javascript"),
    "/highlight.js": ("vendor/highlight.min.js", "text/javascript"),
    "/katex.js": ("vendor/katex.min.js", "text/javascript"),
    "/math.js": ("math.js", "text/javascript"),
}
PAGE_CSP = (
    "default-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; "
    "frame-ancestors 'none'; frame-src 'none'; img-src 'self' data: blob:; "
    "connect-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'"
)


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


def decode_images(items):
    if not isinstance(items, list) or len(items) > MAX_IMAGES:
        raise RequestError(f"每条消息最多添加 {MAX_IMAGES} 张图片。")
    images = []
    remaining = MAX_IMAGE_BYTES
    for item in items:
        if not isinstance(item, dict):
            raise RequestError("图片格式不正确。")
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
