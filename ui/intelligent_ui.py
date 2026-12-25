"""Incrementally turn a fenced UI into append-only, parent-indexed component nodes."""

import re
from html import escape, unescape
from uuid import uuid4

CONTAINERS = {"box", "row", "text", "note", "heading", "button", "svg", "g", "tspan", "chart"}
LEAVES = {
    "slider",
    "number",
    "stepper",
    "tabs",
    "select",
    "check",
    "state",
    "calc",
    "metric",
    "ask",
    "rule",
    "point",
    "bar",
    "progress",
    "path",
    "circle",
    "ellipse",
    "line",
    "rect",
    "polyline",
    "polygon",
}
PROPS = [
    "id",
    "label",
    "value",
    "min",
    "max",
    "step",
    "unit",
    "options",
    "color",
    "when",
    "set",
    "reset",
    "type",
    "xMin",
    "xMax",
    "formula",
    "digits",
    "viewBox",
    "x",
    "y",
    "x1",
    "x2",
    "y1",
    "y2",
    "cx",
    "cy",
    "r",
    "rx",
    "ry",
    "width",
    "height",
    "d",
    "points",
    "transform",
    "fill",
    "stroke",
    "opacity",
    "stroke-width",
    "stroke-linecap",
    "stroke-linejoin",
    "stroke-dasharray",
    "fill-opacity",
    "text-anchor",
    "font-size",
    "font-weight",
]
# Accept familiar JSX spellings without passing arbitrary attributes to the DOM.
NAMES = {name.replace("-", "").lower(): name for name in PROPS}
TAG = re.compile(r"<\s*(/?)\s*([a-zA-Z][\w-]*)")
ATTR = re.compile(r"""\s+([\w-]+)(?:\s*=\s*("[^"]*"|'[^']*'|\{[^{}]*\}|[^\s<>'"/=]+))?""")
STATIC_VALUES = {"min", "max", "step", "digits", "xMin", "xMax", "reset"}
MAX_NODES = 2000


class UICompiler:
    """Never wait for closing tags or serialize the preceding tree again."""

    def __init__(self, title):
        self.title = title or "交互视图"
        self.id = uuid4().hex
        self.stack = []
        self.count = 0
        self.size = 0
        self.token = []
        self.in_tag = False
        self.quoted = ""
        self.in_expr = False
        self.batch = []

    def _emit(self, tag, props):
        if self.count >= MAX_NODES or len(self.stack) >= 32:
            raise ValueError("界面过于复杂")
        parent = self.stack[-1][1] if self.stack else -1
        self.batch.append([parent, tag, props])
        self.count += 1

    def _text(self):
        content = "".join(self.token).strip()
        self.token.clear()
        if content:
            self._emit("#", unescape(content))

    def _element(self):
        source = "".join(self.token)
        self.token.clear()
        if source.startswith("<!--"):
            return
        match = TAG.match(source)
        if not match:
            raise ValueError("界面标签不完整")
        closing, name = match.groups()
        name = name.lower()
        if name not in CONTAINERS and name not in LEAVES:
            raise ValueError("不支持的界面标签")
        if closing:
            for i in range(len(self.stack) - 1, -1, -1):
                if self.stack[i][0] == name:
                    del self.stack[i:]
                    break
            return
        props = {}
        pos = match.end()
        while attr := ATTR.match(source, pos):
            key, value = attr.groups()
            pos = attr.end()
            key = NAMES.get(key.lower().replace("-", ""))
            if key:
                if value and value[0] in ('"', "'"):
                    value = value[1:-1]
                if (
                    key in STATIC_VALUES
                    and value
                    and re.fullmatch(r"\{(?:-?\d+(?:\.\d+)?|true|false)\}", value)
                ):
                    value = value[1:-1]
                props[key] = unescape(value) if value is not None else "true"
        if source[pos:].strip() not in (">", "/>"):
            raise ValueError("界面属性不完整")
        self._emit(name, props)
        if name in CONTAINERS and not source.endswith("/>"):
            self.stack.append((name, self.count - 1))

    def feed(self, chunk, *, final=False):
        # Keep incomplete tags/quoted values private, even across arbitrary token boundaries.
        self.size += len(chunk)
        if self.size > 120_000:
            raise ValueError("界面过长")
        for ch in chunk:
            if self.quoted:
                if ch == self.quoted:
                    self.quoted = ""
            elif self.in_expr:
                if ch == "}":
                    self.in_expr = False
            elif ch == "{":
                self.in_expr = True
            elif self.in_tag:
                if ch in ('"', "'"):
                    self.quoted = ch
                elif ch == ">":
                    self.token.append(ch)
                    self._element()
                    self.in_tag = False
                    continue
            elif ch == "<" or ch == "\n":
                self._text()
                self.in_tag = ch == "<"
            self.token.append(ch)

        if final:
            if self.in_tag or self.in_expr:
                raise ValueError("界面内容不完整")
            self._text()
            if not self.count:
                raise ValueError("空界面")
        if self.batch:
            nodes, self.batch = self.batch, []
            if self.count == len(nodes):
                yield {
                    "type": "visual",
                    "ui": nodes,
                    "id": self.id,
                    "title": self.title,
                    "state": {},
                    "asks": [],
                }
            else:
                yield {"type": "ui_delta", "id": self.id, "nodes": nodes}
        if final:
            yield {"type": "ui_end", "id": self.id}


def ui_source(nodes):
    """Reconstruct readable markup only for an explicitly referenced UI."""
    stack = []
    parts = []
    for index, (parent, tag, props) in enumerate(nodes):
        while stack and stack[-1][0] != parent:
            parts.append(f"</{stack.pop()[1]}>")
        if tag == "#":
            parts.append(escape(props, quote=False))
            continue
        attrs = "".join(f' {key}="{escape(value)}"' for key, value in props.items())
        if tag in CONTAINERS:
            parts.append(f"<{tag}{attrs}>")
            stack.append((index, tag))
        else:
            parts.append(f"<{tag}{attrs}/>")
    parts.extend(f"</{tag}>" for _, tag in reversed(stack))
    return "".join(parts)
