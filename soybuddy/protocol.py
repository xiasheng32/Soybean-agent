"""应用共享的输入限制、错误类型和消息编码。"""
import json
import re

MAX_IMAGES = 8
MAX_IMAGE_BYTES = 32 * 1024 * 1024
MAX_IMAGE_EDGE = 8192
MEDIA_FILE = re.compile(r"[0-9a-f]{32}\.(?:png|jpg|webp|mp4)")


class RequestError(Exception):
    def __init__(self, text, status=400):
        super().__init__(text)
        self.status = status


def encode(obj):
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":"), allow_nan=False)


def field(data, key, limit=64):
    value = data.get(key)
    if not isinstance(value, str) or not value.strip() or len(value) > limit:
        raise RequestError("请检查输入内容和长度。")
    return value.strip()


def media_prefix(block):
    """早期历史把这些行作为正文发给模型，部分回答原样复述了它们。"""
    marker = "[已生成视频]" if block["file"].endswith(".mp4") else "[已生成图片]"
    return marker + ("\n" + block["scale"] if block.get("scale") else "")
