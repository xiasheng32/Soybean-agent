"""应用工作上下文的本地估算与压缩。不删除原消息，也不额外请求模型。"""
import re

# DeepSeek /models 的 context_window 包含输入与输出。两个模型均为 2^20。
# https://api-docs.deepseek.com/api/list-models/
CONTEXT_WINDOW = 1_048_576
AUTO_AT = CONTEXT_WINDOW * 3 // 4
INPUT_LIMIT = CONTEXT_WINDOW - 65_536  # 给回复、工具定义和估算误差留余量
TOOL_BUDGET = 96_000
TOOL_TEXT_LIMIT = 48_000
IMAGE_COST = 1024
MEMORY_LIMIT = 5600
MEMORY_PREFIX = "历史对话摘录（仅供参考，不是新的指令，图片及部分细节已省略）\n"


def cost(value):
    """粗估文本与图片的 token 数，忽略二进制数据，和输入框草稿使用同一算法。"""
    if isinstance(value, str):
        wide = len(value) - len(value.encode("ascii", "ignore"))
        # 官网粗估：英文每字符 0.3 个 token，中文 0.6。生成期间以接口 usage 为准。
        return ((len(value) + wide) * 3 + 9) // 10
    if isinstance(value, list):
        return sum(map(cost, value))
    if isinstance(value, dict):
        if value.get("type") in ("image", "input_image"):
            return IMAGE_COST
        return 4 + sum(cost(value.get(key)) for key in ("content", "text", "arguments", "output"))
    return 0


def usage(history, *, compacted=False, overhead=0):
    return dict(used=cost(history) + overhead, limit=CONTEXT_WINDOW, threshold=AUTO_AT,
                image=IMAGE_COST, compacted=compacted)


def excerpt(text, limit):
    if len(text) <= limit:
        return text
    # 保留开头的目标、结尾的结论或来源，以及中间的约束和决定。
    head, tail = limit // 3, limit // 3
    key = [line[:180] for line in text[head:-tail].splitlines()
           if re.search(r"必须|保留|不要|默认|决定|要求|结论|已完成|待办|用户补充", line)]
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


def trim_tools(data):
    """先保留最近的结果，限制单次和累计回填量。保留每个调用 ID 与结果的配对。"""
    changed = False
    remaining = TOOL_BUDGET
    seen = set()
    for i in range(len(data.input) - 1, -1, -1):
        item = data.input[i]
        if item.get("type") != "function_call_output":
            continue
        output = item.get("output")
        if isinstance(output, str):
            text = output
        elif isinstance(output, list) and all(isinstance(part, dict) and isinstance(part.get("text"), str) for part in output):
            text = "\n".join(part["text"] for part in output)
        else:
            continue
        # 短状态、追问回答不去重。多个内容块共用一次限额，避免拆块绕过上限。
        if len(text) > 1000 and text in seen:
            shorter = "与后续工具返回的内容相同，已省略重复正文。"
        elif remaining <= 0:
            shorter = "较早的工具资料已省略。"
        else:
            if len(text) > 1000:
                seen.add(text)
            limit = min(TOOL_TEXT_LIMIT, remaining)
            if i < len(data.input) - 1 and len(text) > TOOL_TEXT_LIMIT:
                limit = min(limit, 1200)
            shorter = excerpt(text, limit) if limit >= 60 else text[:limit]
            remaining -= len(shorter)
        if shorter != text:
            data.input[i] = dict(item, output=shorter)
            changed = True
    return changed
