"""千问可灵文生图和文生视频。价格以分为单位，只用于展示预估。"""

import re
from dataclasses import dataclass
from math import gcd

IMAGE = "kling/kling-v4-image-generation"
VIDEO = "kling/kling-v4.5-preview-video-generation"
MODEL_NAMES = {IMAGE: "Kling Image 4", VIDEO: "Kling 4.5 Preview"}
# https://platform.qianwenai.com/docs/developer-guides/getting-started/model-prices
# 单图 16/24/40 积分，每积分 0.025 元。视频按实际输出秒数计费。
IMAGE_PRICES = {"2K": 40, "4K": 60, "8K": 100}
VIDEO_PRICES = {"480P": 40, "1080P": 150}
DURATIONS = range(3, 46)
DEFAULTS = {"image": "4K", "video": "480P", "duration": 5}
VIDEO_RATIOS = ("auto", "16:9", "9:16", "1:1", "4:3", "3:4", "21:9")
IMAGE_RATIOS = (*VIDEO_RATIOS, "3:2", "2:3")


def media_catalog():
    return dict(defaults=DEFAULTS, image=IMAGE_PRICES, video=VIDEO_PRICES,
                durations=list(DURATIONS), imageName=MODEL_NAMES[IMAGE], videoName=MODEL_NAMES[VIDEO])


def media_preset(value):
    if value is None:
        return DEFAULTS.copy()
    if (not isinstance(value, dict) or value.keys() != DEFAULTS.keys()
            or not isinstance(value["image"], str) or value["image"] not in IMAGE_PRICES
            or not isinstance(value["video"], str) or value["video"] not in VIDEO_PRICES
            or type(value["duration"]) is not int or value["duration"] not in DURATIONS):
        raise ValueError("生成预设无效，请在插件中重新选择。")
    return value.copy()


@dataclass(frozen=True)
class Selection:
    model: str
    summary: str
    parameters: dict


def select_media(kind, answers):
    image = kind == IMAGE
    keys = {"resolution", "ratio"} if image else {"resolution", "ratio", "duration"}
    if (kind not in MODEL_NAMES or not isinstance(answers, dict) or answers.keys() != keys
            or not all(isinstance(v, str) for v in answers.values())):
        raise ValueError("生成参数无效。")
    resolution, ratio = answers["resolution"], answers["ratio"]
    if resolution not in (IMAGE_PRICES if image else VIDEO_PRICES):
        raise ValueError("图片支持 2K、4K、8K。" if image else "视频支持 480P、1080P。")
    if ratio not in (IMAGE_RATIOS if image else VIDEO_RATIOS):
        raise ValueError("不支持此画幅比例。")
    params = dict(resolution=resolution.lower())
    if image or ratio != "auto":
        params["aspect_ratio"] = ratio
    labels = [MODEL_NAMES[kind], resolution, "自动比例" if ratio == "auto" else ratio]
    if image:
        params.update(result_type="single", n=1)
    else:
        if not re.fullmatch(r"[0-9]{1,2}", answers["duration"]) or int(answers["duration"]) not in DURATIONS:
            raise ValueError("视频时长须为 3 至 45 整秒。")
        params["duration"] = int(answers["duration"])
        labels.extend((f"{params['duration']} 秒", "有声"))
    return Selection(kind, " · ".join(labels), params)


def prompt_selection(kind, prompt, preset=None):
    """只解析润色前的描述。未明确指定的计费参数来自本轮预设。"""
    defaults = media_preset(preset)
    text = prompt.lower()
    ratios = re.findall(r"(?<!\d)(\d{1,3})\s*[:：∶]\s*(\d{1,3})(?!\d)", text)
    pixels = re.findall(r"(\d{3,5})\s*[×x*]\s*(\d{3,5})", text)
    specs = re.findall(r"(?<![\w.])(\d{1,2}\s*k|\d{3,4}\s*p)(?![a-z])", text, re.ASCII)
    resolution = re.sub(r"\s+", "", specs[-1]).upper() if specs else defaults["image" if kind == IMAGE else "video"]
    if pixels or ratios:
        w, h = map(int, (pixels or ratios)[-1])
        if not w or not h:
            raise ValueError("画幅比例无效。")
        if pixels and kind == VIDEO and not specs:
            resolution = f"{min(w,h)}P"
        ratio = f"{w//gcd(w,h)}:{h//gcd(w,h)}"
        if ratio == "7:3":
            ratio = "21:9"
    else:
        ratio = "auto"
    options = dict(resolution=resolution, ratio=ratio)
    if kind == VIDEO:
        times = re.findall(r"(?<![第\d.])(\d+(?:\.\d+)?|[一二两三四五六七八九十]+)\s*(?:秒|s(?:ec(?:onds?)?)?(?![a-z]))", text)
        duration = times[-1] if times else str(defaults["duration"])
        if re.fullmatch("[一二两三四五六七八九十]+", duration):
            a, ten, b = duration.replace("两", "二").partition("十")
            digits = "零一二三四五六七八九"
            duration = str((digits.index(a or "一") * 10 + digits.index(b)) if ten else digits.index(a))
        if re.search(r"静音|无声|无音轨|无音频|(?:不要|不带|关闭|去掉|不需要|没有|不加|不生成|取消)(?:任何)?(?:声音|音频|音轨)|\b(?:silent|muted?|no (?:sound|audio)|without (?:sound|audio))\b", text):
            raise ValueError("Kling 4.5 Preview 固定生成有声视频，无法关闭音轨。")
        options["duration"] = duration
    return select_media(kind, options)
