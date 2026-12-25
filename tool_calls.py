"""按工具调用 ID 记录开始和结束，支持同名工具并发执行。"""

import json
from time import monotonic

from agents import ToolOutputImage
from rich.console import Console
from rich.text import Text

if __package__:
    from .welcome import MUTED
else:
    from welcome import MUTED

OK_COLOR = "#5fb878"
ERROR_COLOR = "#e06c60"
# 正文类参数不展示。
SKIP_KEYS = frozenset({"content", "new_text", "old_text", "body"})
# 优先展示的主参数，按工具习惯排序。
PRIMARY_KEYS = ("path", "command", "pattern", "group", "query", "url", "city", "timezone", "expression")
MAX_ARGUMENT = 60
MAX_RESULT = 100
# 工具返回的失败提示前缀。
ERROR_PREFIXES = ("操作失败", "MCP 调用失败", "未知工具分类", "加载失败", "搜索失败", "候选文件超过")


def _short(value: object, limit: int = MAX_ARGUMENT) -> str:
    text = " ".join(str(value).split())
    return text if len(text) <= limit else text[:limit] + "…"


def primary(arguments: str | None) -> str:
    """只挑一个最关键的参数值，写成 Tool(参数) 的形式。"""
    if not arguments:
        return ""
    try:
        data = json.loads(arguments)
    except ValueError:
        return ""
    if not isinstance(data, dict):
        return ""
    if {"left", "op", "right"} <= data.keys():
        return _short(f"{data['left']} {data['op']} {data['right']}")
    for key in PRIMARY_KEYS:
        if key in data:
            return _short(data[key])
    for key, value in data.items():
        if key not in SKIP_KEYS:
            return _short(value)
    return ""


def summarize_result(result: object) -> tuple[str, bool]:
    """把工具结果压成一行，并判断是否失败。"""
    if isinstance(result, ToolOutputImage):
        return "已读取图片", False
    # MCP 的结构化内容留给模型，终端只显示简短状态或错误。
    if isinstance(result, (dict, list)):
        parts = result if isinstance(result, list) else [result]
        for part in parts:
            if isinstance(part, dict):
                message = part.get("error") or part.get("text")
                if isinstance(message, str) and (part.get("error") or message.startswith(ERROR_PREFIXES)):
                    return _short(message, MAX_RESULT), True
        return "已返回结果", False
    if isinstance(result, str) and result.lstrip().startswith(("{", "[")):
        try:
            return summarize_result(json.loads(result))
        except (ValueError, RecursionError):
            pass
    text = _short(result, MAX_RESULT)
    return text, text.startswith(ERROR_PREFIXES)


class ToolCalls:
    def __init__(self, console: Console | None = None) -> None:
        self.console = console or Console()
        self.running: dict[str, tuple[str, float]] = {}

    def reset(self) -> None:
        self.running.clear()

    def start(self, call_id: str, name: str, arguments: str) -> None:
        argument = primary(arguments)
        label = f"{name}({argument})" if argument else name
        self.running[call_id] = (label, monotonic())

    def end(self, call_id: str, result: object) -> None:
        entry = self.running.pop(call_id, None)
        if entry is None:
            return
        label, started = entry
        text, failed = summarize_result(result)
        color = ERROR_COLOR if failed else OK_COLOR
        line = Text.assemble(
            (label, color), (f" · {monotonic() - started:.1f}s  ", MUTED),
            (text, ERROR_COLOR if failed else MUTED),
        )
        self.console.print(line, no_wrap=True, overflow="ellipsis")

    def status(self) -> str:
        labels = [label for label, _ in self.running.values()]
        return f"正在调用 {'、'.join(labels)}" if labels else ""
