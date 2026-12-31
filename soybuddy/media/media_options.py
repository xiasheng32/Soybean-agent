"""百灵图片生成画布。应用内预设与生成接口的 size 分开处理。"""

import re
from dataclasses import dataclass, replace
from math import gcd

IMAGE = "Ming-Image-0.2-Design"
MODEL_NAMES = {IMAGE: IMAGE}
# 2K 取模型卡给出的各画幅示例，1K 宽高各减半。
# https://huggingface.co/inclusionAI/Ming-Image-0.2-Design
SIZES = {
    "1:1": (2048, 2048), "2:3": (1664, 2496), "3:2": (2496, 1664),
    "3:4": (1824, 2432), "4:3": (2432, 1824), "16:9": (2560, 1440), "9:16": (1440, 2560),
}
RESOLUTIONS = ("2K", "1K")
DEFAULTS = {"image": "2K", "ratio": "auto"}


def media_catalog():
    return dict(defaults=DEFAULTS, image=RESOLUTIONS, imageName=IMAGE,
                ratios=["auto", *SIZES])


def media_preset(value):
    if value is None:
        return DEFAULTS.copy()
    if (not isinstance(value, dict) or value.keys() != DEFAULTS.keys()
            or not all(isinstance(v, str) for v in value.values())
            or value["image"] not in RESOLUTIONS
            or value["ratio"] not in ("auto", *SIZES)):
        raise ValueError("图片生成预设无效，请在「插件系统 → 工具」中重新选择。")
    return value.copy()


@dataclass(frozen=True)
class Canvas:
    resolution: str
    ratio: str

    def resolve(self, plan):
        ratio = plan.get("ratio") if self.ratio == "auto" else self.ratio
        if not isinstance(ratio, str) or ratio not in SIZES:
            raise ValueError("没有确定画幅，请补充图片用途或指定画面比例。")
        return replace(self, ratio=ratio)

    @property
    def size(self):
        w, h = SIZES[self.ratio]
        scale = 2 if self.resolution == "1K" else 1
        return f"{w // scale}x{h // scale}"

    @property
    def summary(self):
        return " · ".join((IMAGE, self.resolution, self.ratio))


def prompt_selection(prompt, preset=None):
    """只解析润色前的描述，明确指定的规格优先于预设。"""
    defaults = media_preset(preset)
    text = prompt.lower()
    specs = re.findall(r"(?<![\w.])(\d{1,2}\s*k|\d{3,4}\s*p)(?![a-z])", text, re.ASCII)
    resolution = re.sub(r"\s+", "", specs[-1]).upper() if specs else defaults["image"]
    if resolution not in RESOLUTIONS:
        raise ValueError("百灵图片生成支持 1K、2K。")
    ratio = defaults["ratio"]
    # 忽略常见海报时间文案，例如 08:30 和 12:00。
    geometry = re.sub(r"(?<!\d)(?:0\d:[0-5]\d|[12]?\d:(?:00|30))(?!\d)", "", text)
    ratios = re.findall(r"(?<!\d)(\d{1,3})\s*[:：∶]\s*(\d{1,3})(?!\d)", geometry)
    pixels = re.findall(r"(\d{3,5})\s*[×x*]\s*(\d{3,5})", text)
    if ratios or pixels:
        w, h = map(int, (ratios or pixels)[-1])
        if not w or not h:
            raise ValueError("画幅比例无效。")
        divisor = gcd(w, h)
        ratio = f"{w // divisor}:{h // divisor}"
        if ratio not in SIZES:
            raise ValueError("可选画幅为 " + "、".join(SIZES) + "。")
    return Canvas(resolution, ratio)
