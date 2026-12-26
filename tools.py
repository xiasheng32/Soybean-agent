from datetime import datetime
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from agents import function_tool


@function_tool
def get_current_time(timezone: str = "local") -> str:
    """查询当前日期和时间。使用 local 表示本机时区，或传入 Asia/Shanghai 等 IANA 时区名。"""
    try:
        now = datetime.now().astimezone() if timezone == "local" else datetime.now(ZoneInfo(timezone))
    except (ZoneInfoNotFoundError, ValueError):
        return "无法识别时区，请核对城市或时区名。"
    return f"{timezone} {now:%Y-%m-%d %H:%M:%S %Z (UTC%z)}"
