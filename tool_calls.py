"""提取 Web 工具调用的参数和结果摘要。"""

import json

from agents import ToolOutputImage

# 正文类参数不展示。
SKIP_KEYS = frozenset({"content", "new_text", "old_text", "body", "code", "rows", "columns", "images"})
# 优先展示的主参数，按工具习惯排序。
PRIMARY_KEYS = ("path", "command", "pattern", "group", "query", "url", "city")
MAX_ARGUMENT = 60
MAX_RESULT = 100
# 工具返回的失败提示前缀。
ERROR_PREFIXES = ("操作失败", "MCP 调用失败", "未知工具分类", "加载失败", "搜索失败", "候选文件超过")


def _short(value: object, limit: int = MAX_ARGUMENT) -> str:
    text = " ".join(str(value)[:max(512, limit * 4)].split())
    return text if len(text) <= limit else text[:limit] + "…"


def primary(arguments: str | None, name: str = "") -> str:
    """只挑一个最关键的参数值，写成 Tool(参数) 的形式。"""
    if not arguments:
        return ""
    try:
        data = json.loads(arguments)
    except (ValueError, TypeError, RecursionError):
        return ""
    if not isinstance(data, dict):
        return ""
    if name == "todo":
        return f"{len(data['todos'])} 项" if isinstance(data.get("todos"), list) else ""
    if isinstance(data.get("path"), list):
        return f"{len(data['path'])} 个文件"
    for key in PRIMARY_KEYS:
        if key in data:
            return _short(data[key])
    for key, value in data.items():
        if key not in SKIP_KEYS:
            return _short(value)
    return ""


def summarize_result(result: object, name: str = "") -> tuple[str, bool]:
    """把工具结果压成一行，并判断是否失败。"""
    if isinstance(result, ToolOutputImage):
        return "已读取图片", False
    # MCP 的结构化内容留给模型，网页只显示简短状态或错误。
    if isinstance(result, (dict, list)):
        if name == "read" and isinstance(result, list) and result and all(
            isinstance(item, dict) and "path" in item and ("content" in item or "error" in item)
            for item in result
        ):
            failed = [item for item in result if "error" in item]
            summary = f"已读取 {len(result) - len(failed)}/{len(result)} 个文件"
            if failed:
                return _short(f"{summary}。{failed[0]['error']}", MAX_RESULT), True
            return summary, False
        parts = result if isinstance(result, list) else [result]
        for part in parts:
            if isinstance(part, dict):
                message = part.get("error") or part.get("text")
                if part.get("isError") or (part.get("error") and not isinstance(part["error"], str)):
                    return "操作失败：服务返回错误，请检查参数或稍后再试。", True
                if isinstance(message, str) and (part.get("error") or message.startswith(ERROR_PREFIXES)):
                    return _short(message, MAX_RESULT), True
        return "已返回结果", False
    if isinstance(result, str) and result.lstrip().startswith(("{", "[")):
        try:
            return summarize_result(json.loads(result), name)
        except (ValueError, RecursionError):
            pass
    text = _short(result, MAX_RESULT)
    # 这些提示只对产生它们的工具有效，文件内容也可能以“退出码”开头。
    if name == "bash" and text.startswith("退出码 "):
        return text, text.split()[1] != "0"
    if ((name == "bash" and text.startswith("超时必须"))
            or (name == "edit" and text.startswith("未修改。"))
            or (name == "read" and text.startswith("offset 和 limit 必须为正整数。"))):
        return text, True
    return text, text.startswith(ERROR_PREFIXES)


def repeated_results(items):
    """只比较最近完整的调用和结果，忽略调用编号、参数顺序，允许同一查询取得新内容。"""
    outputs = {}
    recent = []
    for item in reversed(items):
        if item.get("role") == "user":
            break
        kind = item.get("type")
        key = item.get("call_id")
        if kind == "function_call_output":
            outputs[key] = item.get("output")
        elif kind == "function_call" and key in outputs:
            args = item.get("arguments")
            try:
                args = json.loads(args)
            except (TypeError, ValueError, RecursionError):
                pass
            recent.append((item.get("name"), args, outputs.pop(key)))
            if len(recent) == 4 and all(step == recent[0] for step in recent[1:]):
                return True
            if len(recent) == 6:
                return recent[:2] == recent[2:4] == recent[4:6]
    return False
