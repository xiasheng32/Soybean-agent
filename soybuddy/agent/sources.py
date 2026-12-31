"""只为本轮网页工具返回的页面分配引用编号。"""
import json
import re
import time

from urllib.parse import urlsplit

from soybuddy.integrations.mcp_catalog import WEB_PHASES


def results(value, depth=0):
    """兼容 MCP 文本块、Exa 和 AnySearch 的标题/网址行及结构化结果，忽略正文中的普通超链接。"""
    if depth > 6:
        return
    if isinstance(value, list):
        for part in value:
            yield from results(part, depth + 1)
    elif isinstance(value, dict):
        if value.get("error") or value.get("isError"):
            return
        if "url" in value:
            yield value["url"], value.get("title")
        else:
            for key in ("results", "references", "content", "text", "data", "structuredContent"):
                if key in value:
                    yield from results(value[key], depth + 1)
    elif isinstance(value, str):
        if value.lstrip().startswith(("{", "[")):
            try:
                parsed = json.loads(value)
            except (ValueError, RecursionError):
                pass
            else:
                yield from results(parsed, depth + 1)
                return
        title = ""
        for line in value.splitlines():
            if heading := re.match(r"\s*###\s+\d+\.\s+(.+)", line):
                title = heading[1].strip()
                continue
            match = re.match(r"\s*(?:- \*\*)?(Title|URL)(?:\*\*)?\s*[:：]\s*(.*)", line, re.I)
            if not match:
                continue
            if match[1].lower() == "title":
                title = match[2]
            else:
                yield match[2].strip("<> "), title
                title = ""


def web_url(value):
    if not isinstance(value, str) or len(value) > 2048 or re.search(r'[\s\x00-\x1f<>"\\]', value):
        return False
    try:
        url = urlsplit(value)
        return (url.scheme in ("https", "http") and url.hostname and url.username is None
                and (url.port is None or url.port > 0))
    except ValueError:
        return False


# 只识别程序生成的页首标记和紧随其后的编号网址。代码、正文和用户原文不做全局替换。
_HEADERS = ("[该条历史回答的来源]", "本轮来源编号")
_URL_ROW = re.compile(r"(?:【\d{1,2}】|\[\d{1,2}\])\s*(?:<?https?://\S+>?|\[[^\n]*?\]\(https?://\S+\))")


def clean_source_echo(text, *, partial=False):
    """流式前缀尚未收全时返回 None，普通正文首字直接通过。"""
    candidate = text.lstrip()
    if partial and any(header.startswith(candidate) for header in _HEADERS):
        return None
    if not candidate.startswith(_HEADERS):
        return text
    header, _, rest = candidate.partition("\n")
    if header.strip() not in _HEADERS:
        return text
    consumed = False
    while True:
        rest = rest.lstrip()
        line, sep, tail = rest.partition("\n")
        if partial and not sep and (not rest or rest.startswith(("【", "["))):
            return None
        if not _URL_ROW.fullmatch(line.rstrip()):
            return rest if consumed else text
        consumed, rest = True, tail


def _ordinal(value):
    if value.isdecimal():
        return int(value)
    digits = "零一二三四五六七八九"
    if "十" in value:
        tens, units = value.split("十")
        return (digits.index(tens) if tens else 1) * 10 + digits.index(units)
    return digits.index(value)


_NUMBER = r"(?:\d{1,2}|[一二三四]?十[一二三四五六七八九]?|[一二三四五六七八九])"
_REFERENCE = re.compile(
    rf"(?:第\s*({_NUMBER})\s*(?:条|篇|个|项|份|则|点)|(?:来源|引用|链接|文献|资料|source)\s*#?\s*({_NUMBER})|"
    r"【(\d{1,2})】|\[(\d{1,2})\])", re.I
)


def requested_sources(prompt, pages):
    """仅在追问来源时给最近一次检索补充少量可解析的链接，不回传整个页面清单。"""
    if not prompt:
        return ""
    ids = {_ordinal(next(v for v in match.groups() if v)) for match in _REFERENCE.finditer(prompt)}
    if not ids and not re.search(r"(?:刚才|上[一轮条面次]+|这些|上述|你的).{0,8}(?:来源|引用|链接|出处|参考文献)"
                                r"|(?:来源|出处|原文链接)(?:呢|是|在哪|[？?]|$)", prompt):
        return ""
    selected = []
    remaining = 2400
    for page in pages:
        if ids and page["id"] not in ids:
            continue
        if web_url(page["source"]):
            line = f"【{page['id']}】{page['source']}"
            if len(line) > remaining:
                continue
            selected.append(line)
            remaining -= len(line) + 1
            if len(selected) == 4:
                break
    return "\n".join(selected)


def history_prose(text, pages):
    """去掉只在原回答里有效的锚点和编号，保留标题和代码示例。"""
    ids = {page["id"] for page in pages}
    segments = re.split(r"(`{3}[\s\S]*?`{3}|`[^`\n]*`)", text)
    for i in range(0, len(segments), 2):
        prose = re.sub(r"\[([^\]\n]+)\]\(#source-(\d{1,2})\)",
                       lambda m: m[1] if int(m[2]) in ids else m[0], segments[i])
        segments[i] = re.sub(r"【(\d{1,2}(?:\s*[,，、]\s*\d{1,2})*)】",
                             lambda m: "" if set(map(int, re.split("[,，、]", m[1]))) <= ids else m[0], prose)
    return "".join(segments)


# 仅合并短时间内参数完全相同的网页查询。原始正文仍在本轮上下文中。
SEARCH_NAMES = {name for name, phase in WEB_PHASES.items() if phase == "web_search"}
SEARCH_TTL = 90


def search_key(name, arguments):
    if name not in SEARCH_NAMES or not arguments:
        return None
    try:
        params = json.loads(arguments)
        if isinstance(params, dict) and params:
            return name, json.dumps(params, sort_keys=True, ensure_ascii=False)
    except (ValueError, TypeError, RecursionError):
        pass
    return None


class SourceIndex:
    def __init__(self):
        self.pages = {}
        self.calls = {}
        self.searches = {}
        self.reused = set()

    def reuse_search(self, name, arguments, call_id):
        previous = self.searches.get(search_key(name, arguments))
        if previous:
            received, pages = previous
            if time.monotonic() - received < SEARCH_TTL:
                self.reused.add(call_id)
                self.calls[call_id] = pages
                return "本轮相同检索已有结果，请复用上文的原始资料，仅针对缺失证据更换查询。"
        return None

    def register(self, call_id, result, fetch_args=None, *, name=None, arguments=None):
        added, found = [], {}
        for url, title in results(result):
            if web_url(url):
                found[url] = found.get(url) or title
        # 单页读取有时只返回正文，网址在工具参数中。
        if not found and fetch_args and result:
            try:
                args = json.loads(fetch_args)
            except (TypeError, ValueError, RecursionError):
                args = {}
            if isinstance(args, dict):
                urls = args.get("urls", args.get("url"))
                if isinstance(urls, list) and len(urls) == 1:
                    urls = urls[0]
                if web_url(urls):
                    found[urls] = ""
        items = []
        for url, title in found.items():
            if url not in self.pages:
                if len(self.pages) >= 40:
                    continue
                title = " ".join(title.split())[:200] if isinstance(title, str) else ""
                item = dict(id=len(self.pages) + 1, source=url, title=title)
                self.pages[url] = item
                added.append(item)
            items.append(self.pages[url])
        if items:
            self.calls[call_id] = items
            if key := search_key(name, arguments):
                self.searches[key] = (time.monotonic(), items)
        return added

    def annotate(self, data, *, trimmed=False):
        if trimmed:
            # 压缩后原文可能已不在模型可见范围，允许重新查询。
            self.searches.clear()
        # 将编号放回对应的工具消息，避免将网页内容放入系统提示或反复修改历史。
        mentioned = set()
        for i, item in enumerate(data.input):
            if item.get("type") != "function_call_output":
                continue
            pages = self.calls.get(item.get("call_id"))
            if pages:
                # 同页复用编号。过长网址用结果顺序对应，浏览器仍保留完整链接。
                lines = []
                remaining = 2400
                for position, page in enumerate(pages, 1):
                    url = page["source"]
                    label = f"【{page['id']}】"
                    if url in mentioned or len(url) > remaining:
                        lines.append(f"第{position}项{label}")
                    else:
                        lines.append(label + url)
                        remaining -= len(url)
                    mentioned.add(url)
                note = "\n\n本轮来源编号\n" + "\n".join(lines)
                output = item["output"]
                data.input[i] = dict(item, output=(
                    [*output, {"type": "input_text", "text": note}]
                    if isinstance(output, list) else output + note
                ))
        return data
