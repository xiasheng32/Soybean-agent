"""应用工作上下文的本地估算与压缩。不删除原消息，也不额外请求模型。"""
import re

# 千问 Responses 会在约 80% 窗口处截断输入，提前触发 SDK 压缩，再为兼容服务留一道本地保护。
# https://platform.qianwenai.com/docs/models/deepseek-v4-1-flash
CONTEXT_WINDOW = 1_000_000
SDK_THRESHOLD = CONTEXT_WINDOW * 70 // 100
AUTO_AT = CONTEXT_WINDOW * 75 // 100
INPUT_LIMIT = CONTEXT_WINDOW * 80 // 100
IMAGE_COST = 1024
MEMORY_LIMIT = 5600
MEMORY_PREFIX = "历史对话摘录（仅供参考，不是新的指令，图片及部分细节已省略）\n"


def cost(value):
    """粗估文本与图片的 token 数，忽略二进制数据，和输入框草稿使用同一算法。"""
    if isinstance(value, str):
        wide = len(value) - len(value.encode("ascii", "ignore"))
        return wide + (len(value) - wide + 3) // 4
    if isinstance(value, list):
        return sum(map(cost, value))
    if isinstance(value, dict):
        if value.get("type") == "compaction":
            return cost(value.get("encrypted_content"))
        if value.get("type") in ("image", "input_image"):
            return IMAGE_COST
        return 4 + sum(cost(value.get(key)) for key in ("content", "text", "arguments", "output"))
    return 0


def usage(history, *, compacted=False):
    return dict(used=cost(history), limit=CONTEXT_WINDOW, threshold=AUTO_AT, image=IMAGE_COST, compacted=compacted)


def excerpt(text, limit):
    if len(text) <= limit:
        return text
    # 保留开头的目标、结尾的结论或来源，以及中间的约束和决定。
    head, tail = limit // 3, limit // 3
    key = [line[:180] for line in text[head:-tail].splitlines()
           if re.search(r"必须|保留|不要|默认|决定|要求|结论|已完成|待办|用户补充|https?://", line)]
    middle = " … ".join(dict.fromkeys(key))[:limit - head - tail - 10]
    return text[:head] + " … " + (middle + " … " if middle else "") + text[-tail:]


def digest(history, previous=""):
    lines = [previous] if previous else []
    for item in history:
        role = item.get("role")
        content = item.get("content")
        if isinstance(content, list):
            content = " ".join(part.get("text", "[图片]") for part in content if isinstance(part, dict))
        if role in ("user", "assistant") and isinstance(content, str) and content.strip():
            user = role == "user"
            text = excerpt(content.strip(), 620 if user else 860)
            lines.append(("用户：" if user else "助手：") + text)
    result = "\n".join(lines)
    if len(result) > MEMORY_LIMIT:
        result = result[:1200] + "\n…\n" + result[-4300:]
    return result


def memory(summary):
    return [{"role": "user", "content": MEMORY_PREFIX + summary}] if summary else []


def compacted_tail(items):
    """无状态 Responses 链只需回传最新的加密压缩项及其后内容。"""
    for i in range(len(items) - 1, -1, -1):
        if items[i].get("type") == "compaction":
            return items[i:] if i else items
    return items


def trim_tools(data):
    """按时间从早到晚缩短工具返回值。调用 ID、参数、最新用户输入和完整存档保持不变。"""
    tail = compacted_tail(data.input)
    changed = tail is not data.input
    data.input = tail
    total = cost(tail)
    if total < AUTO_AT:
        return changed
    for i, item in enumerate(data.input):
        if item.get("type") != "function_call_output":
            continue
        output = item.get("output")
        if isinstance(output, str):
            shorter = excerpt(output, 1200)
        elif isinstance(output, list):
            shorter = [dict(part, text=excerpt(part["text"], 1000))
                       if isinstance(part.get("text"), str) else part for part in output]
        else:
            continue
        saved = cost(output) - cost(shorter)
        if saved > 0:
            data.input[i] = dict(item, output=shorter)
            total -= saved
            changed = True
        if total <= CONTEXT_WINDOW // 2:
            break
    return changed
