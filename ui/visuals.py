"""流式回复中的交互组件与图表。"""
import re
from uuid import uuid4

from .intelligent_ui import UICompiler

MAX_SOURCE = 120000


def make_visual(title, source):
    source = source.strip()
    questions = []
    match = re.search(
        r"<!--\s*(?:追问|followups?)\s*[:：]\s*(.*?)-->", source, re.DOTALL | re.IGNORECASE
    )
    if match:
        questions = [s.strip()[:80] for s in re.split("[|｜]", match[1]) if s.strip()][:3]
        source = (source[: match.start()] + source[match.end() :]).strip()
    if (
        len(source) > MAX_SOURCE
        or not re.search(r"<[A-Za-z]", source)
        or len(re.findall(r"<script\b", source, re.IGNORECASE))
        != len(re.findall(r"</script\s*>", source, re.IGNORECASE))
    ):
        raise ValueError("图表内容不完整")
    return {
        "type": "visual",
        "id": uuid4().hex,
        "title": title or "交互图表",
        "html": source,
        "asks": questions,
        "state": {},
    }


class ReplyParser:
    """Recognize UI fences only at line starts and outside other code fences."""

    def __init__(self, legacy=False):
        self.legacy = legacy
        self.prefix = ""
        self.start = True
        self.fence = None
        self.ui = None
        self.html = None
        self.source = []

    def _line(self, line):
        if self.ui:
            if line.strip() == "```":
                yield from self.ui.feed("", final=True)
                self.ui = None
            else:
                yield from self.ui.feed(line)
        elif self.html is not None:
            if line.strip() == "```":
                yield make_visual(self.html, "".join(self.source))
                self.html = None
                self.source.clear()
            else:
                self.source.append(line)
        else:
            token = line.rstrip()
            if self.fence:
                if token.lstrip().startswith(self.fence) and not token.strip().strip(self.fence[0]):
                    self.fence = None
            elif match := re.match(r"^ {0,3}```(ui|visual)(?:\s|$)", token, re.IGNORECASE):
                title = token[match.end():].strip().strip(":：").strip()[:60]
                if match[1].lower() == "ui":
                    self.ui = UICompiler(title)
                    return
                if self.legacy:
                    self.html = title or "交互图表"
                    yield {"type": "building", "title": self.html}
                    return
                self.fence = "```"
            elif fence := re.match(r"^ {0,3}(`{3,}|~{3,})", token):
                self.fence = fence[1]
            yield {"type": "text", "text": line}

    def feed(self, chunk):
        # Buffer only a possible fence. Ordinary text and completed tags stream immediately.
        for part in re.findall(r"[^\n]*\n|[^\n]+$", chunk):
            line = self.prefix + part
            self.prefix = ""
            if self.start:
                token = line.lstrip(" ")
                if not line.endswith("\n") and len(line) <= 512 and (
                    not token or token.startswith(("`", "~"))
                ):
                    self.prefix = line
                    continue
                if token.startswith(("`", "~")):
                    yield from self._line(line)
                    self.start = line.endswith("\n")
                    continue
            if self.ui:
                yield from self.ui.feed(line)
            elif self.html is not None:
                self.source.append(line)
            else:
                yield {"type": "text", "text": line}
            self.start = line.endswith("\n")

    def finish(self):
        if self.prefix:
            yield from self._line(self.prefix)
            self.prefix = ""
        if self.html is not None or self.ui:
            raise InterruptedError("可视化未完成")
