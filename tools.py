import operator
from datetime import datetime
from decimal import Decimal, DecimalException
from typing import Literal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import httpx
from agents import function_tool

# Open-Meteo 使用 WMO 天气代码。
WEATHER_CODES = {
    0: "晴", 1: "大部晴朗", 2: "局部多云", 3: "阴",
    45: "雾", 48: "雾凇",
    51: "轻微毛毛雨", 53: "毛毛雨", 55: "强毛毛雨", 56: "冻毛毛雨", 57: "强冻毛毛雨",
    61: "小雨", 63: "中雨", 65: "大雨", 66: "冻雨", 67: "强冻雨",
    71: "小雪", 73: "中雪", 75: "大雪", 77: "雪粒",
    80: "小阵雨", 81: "中阵雨", 82: "强阵雨", 85: "小阵雪", 86: "强阵雪",
    95: "雷暴", 96: "雷暴伴冰雹", 99: "雷暴伴强冰雹",
}


@function_tool
async def get_weather(city: str) -> str:
    """查询指定城市的当前天气。城市可写为北京、东京或 Paris, FR。"""
    city = city.strip().removesuffix("市")
    if not city:
        return "请先询问用户所在的城市。"

    try:
        async with httpx.AsyncClient(timeout=10) as http:
            location = await http.get(
                "https://geocoding-api.open-meteo.com/v1/search",
                params={"name": city, "language": "zh", "count": 1},
            )
            location.raise_for_status()
            places = location.json().get("results")
            if not places:
                return "未找到该城市，请用户补充国家或省份。"
            place = places[0]
            response = await http.get(
                "https://api.open-meteo.com/v1/forecast",
                params={
                    "latitude": place["latitude"],
                    "longitude": place["longitude"],
                    "timezone": "auto",
                    "current": "temperature_2m,relative_humidity_2m,weather_code,wind_speed_10m",
                },
            )
            response.raise_for_status()
            now = response.json()["current"]
            condition = WEATHER_CODES.get(now["weather_code"], "天气状况未知")
            return (
                f"{place.get('country', '')}{place['name']}，当地时间 {now['time']}，"
                f"{condition}，气温 {now['temperature_2m']} °C，"
                f"相对湿度 {now['relative_humidity_2m']}%，风速 {now['wind_speed_10m']} km/h。"
                "数据来源：Open-Meteo。"
            )
    except (httpx.HTTPError, ValueError, KeyError, TypeError):
        return "当前天气查询失败，请稍后重试。"


@function_tool
def get_current_time(timezone: str = "local") -> str:
    """查询当前日期和时间。使用 local 表示本机时区，或传入 Asia/Shanghai 等 IANA 时区名。"""
    try:
        now = datetime.now().astimezone() if timezone == "local" else datetime.now(ZoneInfo(timezone))
    except (ZoneInfoNotFoundError, ValueError):
        return "无法识别时区，请核对城市或时区名。"
    return f"{timezone} {now:%Y-%m-%d %H:%M:%S %Z (UTC%z)}"


@function_tool
def calculate(left: str, op: Literal["+", "-", "*", "/"], right: str) -> str:
    """对两个十进制数做四则运算。left 和 right 传数字字符串，op 传运算符。"""
    operations = {"+": operator.add, "-": operator.sub, "*": operator.mul, "/": operator.truediv}
    try:
        a, b = Decimal(left), Decimal(right)
        if not a.is_finite() or not b.is_finite():
            return "请输入有限数字。"
        if op == "/" and b == 0:
            return "除数不能为零。"
        return str(operations[op](a, b))
    except DecimalException:
        return "无法计算，请检查数字格式或大小。"
