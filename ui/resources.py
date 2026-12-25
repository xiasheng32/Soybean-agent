"""本地网页的静态文件白名单和图片校验。"""
import base64
import io

from .chat_store import MAX_IMAGE_BYTES, MAX_IMAGE_EDGE, MAX_IMAGES, RequestError

IMAGE_FORMATS = {"JPEG": "image/jpeg", "PNG": "image/png", "WEBP": "image/webp", "GIF": "image/gif"}
# Allow for base64 padding, file names, the prompt and any selected visual state.
MAX_CHAT_BYTES = 4 * ((MAX_IMAGE_BYTES + 2) // 3) + 256 * 1024
FILES = {
    "/assets/soybean.png": ("../docs/assets/soybean.png", "image/png"),
    "/assets/soybean-32.png": ("../docs/assets/soybean-32.png", "image/png"),
    "/assets/soybean-wave.png": ("../docs/assets/soybean-wave.png", "image/apng"),
    "/chat.css": ("chat.css", "text/css"),
    "/pet.js": ("../docs/assets/pet.js", "text/javascript"),
    "/attachments.js": ("attachments.js", "text/javascript"),
    "/ui.js": ("ui.js", "text/javascript"),
    "/visual.js": ("visual.js", "text/javascript"),
    "/ui-runtime.js": ("ui-runtime.js", "text/javascript"),
    "/ui-runtime.css": ("ui-runtime.css", "text/css"),
    "/snapshot.js": ("snapshot.js", "text/javascript"),
    "/jsep.js": ("vendor/jsep.min.js", "text/javascript"),
    "/markdown-it.js": ("vendor/markdown-it.min.js", "text/javascript"),
    "/highlight.js": ("vendor/highlight.min.js", "text/javascript"),
    "/katex.js": ("vendor/katex.min.js", "text/javascript"),
    "/auto-render.js": ("vendor/auto-render.min.js", "text/javascript"),
    "/frame.html": ("frame.html", "text/html"),
}
PAGE_CSP = (
    "default-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; "
    "frame-ancestors 'none'; frame-src 'self'; img-src 'self' data: blob:; "
    "style-src 'self' 'unsafe-inline'; script-src 'self'"
)
FRAME_CSP = (
    "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; "
    "img-src data: blob:; base-uri 'none'; form-action 'none'; frame-src 'none'; "
    "connect-src 'none'; object-src 'none'"
)


def image_type(raw):
    try:
        from PIL import Image
    except ImportError:
        raise RequestError("图片功能需要 Pillow，请安装 requirements.txt 中的依赖。", 500) from None
    try:
        with Image.open(io.BytesIO(raw), formats=tuple(IMAGE_FORMATS)) as image:
            if max(image.size) > MAX_IMAGE_EDGE:
                raise RequestError(f"图片宽高均不能超过 {MAX_IMAGE_EDGE} 像素。")
            mime = IMAGE_FORMATS[image.format]
            image.verify()
            return mime
    except RequestError:
        raise
    except Exception:
        # Different image decoders raise different errors for corrupt data.
        raise RequestError("图片损坏或格式不支持，请使用 JPEG、PNG、WebP 或 GIF。") from None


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
        images.append({"name": name, "mime": image_type(raw), "data": raw})
    return images
