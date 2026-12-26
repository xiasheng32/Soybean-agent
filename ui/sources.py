"""只为本轮网页工具返回的页面分配引用编号。"""
import json
import re
from urllib.parse import urlsplit


def results(value, depth=0):
    """兼容 MCP 文本块、Exa 的 Title/URL 行和结构化结果，忽略正文中的普通超链接。"""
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
            for key in ("results", "content", "text", "data"):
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
            match = re.match(r"\s*(Title|URL)\s*[:：]\s*(.*)", line, re.I)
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


class SourceIndex:
    def __init__(self):
        self.pages = {}
        self.calls = {}

    def register(self, call_id, result, fetch_args=None):
        added, found = [], {}
        for url, title in results(result):
            if web_url(url):
                found[url] = found.get(url) or title
        # 单页读取有时只返回正文，网址在工具参数中。
        if not found and fetch_args and result:
            try:
                args = json.loads(fetch_args)
            except ValueError:
                args = {}
            if isinstance(args, dict) and web_url(args.get("url")):
                found[args["url"]] = ""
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
        return added

    def annotate(self, data):
        # 将编号放回对应的工具消息，避免将网页内容放入系统提示或反复修改历史。
        for i, item in enumerate(data.input):
            if item.get("type") != "function_call_output":
                continue
            pages = self.calls.get(item.get("call_id"))
            if pages:
                note = "\n\n本轮来源编号\n" + "\n".join(
                    f"【{page['id']}】{page['source']}" for page in pages
                )
                output = item["output"]
                data.input[i] = dict(item, output=(
                    [*output, {"type": "input_text", "text": note}]
                    if isinstance(output, list) else output + note
                ))
        return data
