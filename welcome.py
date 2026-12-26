"""SoyAgent 终端欢迎页。只显示本地信息，不发起网络请求。"""

import base64
import os
from collections.abc import Collection
from pathlib import Path

from PIL import Image
from rich.color import Color
from rich.cells import cell_len
from rich.console import Console
from rich.panel import Panel
from rich.style import Style
from rich.table import Table
from rich.text import Text

if __package__:
    from .command_input import COMMANDS, MODEL_LABELS
    from .mcp_servers import ALLOWED_TOOLS, SERVICE_NAMES
    from .tool_loader import CUSTOM_TOOLS, GROUPS, INPUT_TOOLS, MODES, WRITE_GROUPS
else:
    from command_input import COMMANDS, MODEL_LABELS
    from mcp_servers import ALLOWED_TOOLS, SERVICE_NAMES
    from tool_loader import CUSTOM_TOOLS, GROUPS, INPUT_TOOLS, MODES, WRITE_GROUPS

ACCENT = "#e48661"
SOYBEAN = Path(__file__).resolve().parent / "docs" / "assets" / "soybean.png"
MUTED = "dim"
MAX_WIDTH = 64
AVATAR_ROWS = 6
AVATAR_COLS = 2 * AVATAR_ROWS


def _use_graphics(console: Console, mode: str) -> bool:
    """只在支持 Kitty 图形协议的交互终端发送图片。"""
    if mode == "text" or not console.is_terminal or console.is_dumb_terminal or os.getenv("TMUX") or os.getenv("STY"):
        return False
    if mode == "image":
        return True
    program = os.getenv("TERM_PROGRAM", "").lower()
    if program == "vscode":
        # VS Code 默认关闭终端图片，使用原图生成字符画，避免头像留白。
        return False
    return program in {"ghostty", "kitty"} or os.getenv("TERM") in {"xterm-ghostty", "xterm-kitty"}


def _place_image(console: Console, panel: Panel, png: bytes) -> None:
    # 从 Rich 的实际布局找到占位格，避免依赖固定行号。
    lines = console.render_lines(panel, pad=False)
    for line_number, line in enumerate(lines):
        column = 0
        for segment in line:
            if segment.style and segment.style.meta.get("soybean"):
                data = base64.b64encode(png).decode("ascii")
                commands = [f"\x1b7\r\x1b[{len(lines) - line_number}A\x1b[{column}C"]
                options = f"a=T,f=100,c={segment.cell_length},r={AVATAR_ROWS},C=1,"
                for start in range(0, len(data), 4096):
                    chunk = data[start:start + 4096]
                    more = int(start + 4096 < len(data))
                    commands.append(f"\x1b_G{options}q=2,m={more};{chunk}\x1b\\")
                    options = ""
                console.file.write("".join(commands) + "\x1b8")
                console.file.flush()
                return
            column += segment.cell_length


def _avatar(color: bool) -> Text:
    """字符画和原图共用 12 列 × 6 行的占位，每格显示两个纵向像素。"""
    size = AVATAR_COLS
    with Image.open(SOYBEAN) as image:
        # 对齐小豆芽的双眼、嘴和脚，避免缩小时只采到高光。
        box = (11, 4, 183, 192) if image.size == (192, 192) else None
        pixels = image.convert("RGBA").resize((size, size), Image.Resampling.NEAREST, box=box)

    def pixel(x: int, y: int) -> Color | None:
        r, g, b, alpha = pixels.getpixel((x, y))
        return Color.from_rgb(r, g, b) if alpha >= 128 else None

    art = Text(no_wrap=True)
    for y in range(0, size, 2):
        if y:
            art.append("\n")
        for x in range(size):
            upper, lower = pixel(x, y), pixel(x, y + 1)
            if not color:
                shades = [sum(p.triplet) // 3 for p in (upper, lower) if p]
                art.append("█▓▒░"[min(shades) // 64] if shades else " ")
            elif upper:
                art.append("▀", Style(color=upper, bgcolor=lower))
            elif lower:
                art.append("▄", Style(color=lower))
            else:
                art.append(" ")
    return art


def _blocked_names() -> set[str]:
    """问答模式下不提供的工具名。"""
    return {name for label, (_, names) in GROUPS.items() if label in WRITE_GROUPS for name in names}


def show_help(console: Console) -> None:
    commands = Table.grid(padding=(0, 2))
    commands.add_column(style="bold " + ACCENT, no_wrap=True)
    commands.add_column()
    examples = {
        "/model": "/model Qwen4-35B-A3B",
        "/effort": "/effort high",
        "/mode": "/mode full",
        "/image": '/image "图片路径" 问题',
    }
    for name, description in COMMANDS.items():
        example = f"，例如 {examples[name]}" if name in examples else ""
        commands.add_row(name, description + example)
    console.print(commands)
    if console.is_terminal and not console.is_dumb_terminal:
        console.print(Text("输入 / 查看候选  ↑↓ 选择  Tab 补全  Enter 确认  Esc 收起", MUTED))


def show_tools(console: Console, connected: Collection[str], mode: str = "qa") -> None:
    """从本地注册表和 MCP 白名单生成清单，不触发服务连接。"""
    blocked = _blocked_names() if mode != "full" else set()
    note = f"（仅 {MODES['full']}）"
    console.print(Text(f"权限模式 · {MODES[mode]}", "bold " + ACCENT))
    custom = Table.grid(padding=(0, 2))
    operations = Table.grid(padding=(0, 2))
    for label, (service, names) in GROUPS.items():
        if service is not None:
            continue
        mark = note if blocked and label in WRITE_GROUPS else ""
        for table, is_custom in ((custom, True), (operations, False)):
            items = [name for name in names if (name in CUSTOM_TOOLS) == is_custom]
            if items:
                table.add_row("  " + " / ".join(items), Text(label + mark, MUTED))
    for label, tool in INPUT_TOOLS.items():
        custom.add_row("  " + tool.__name__, Text(label + "（自动）", MUTED))
    console.print(Text(f"自定义工具 · {len(CUSTOM_TOOLS)} 个", "bold " + ACCENT))
    console.print(custom)
    console.print(Text("本地操作", "bold " + ACCENT))
    console.print(operations)
    mcp_count = sum(len(tools) for tools in ALLOWED_TOOLS.values())
    console.print(Text(
        f"MCP 工具 · {mcp_count} 个 · 已连接 {len(connected)}/{len(ALLOWED_TOOLS)}",
        "bold " + ACCENT,
    ))
    for key, tools in ALLOWED_TOOLS.items():
        status = "● 已连接" if key in connected else "○ 按需连接"
        console.print(Text(f"{SERVICE_NAMES[key]} · {len(tools)} 个 · {status}", "bold " + ACCENT))
        table = Table.grid(padding=(0, 2))
        for name, description in tools.items():
            mark = note if name in blocked else ""
            table.add_row("  " + name, Text(description + mark, MUTED))
        console.print(table)


def _workspace_label(workspace: Path, width: int) -> str:
    """优先保留末尾目录名，整段省略放不下的父目录。"""
    home = Path.home()
    path = Path("~") / workspace.relative_to(home) if workspace.is_relative_to(home) else workspace
    if cell_len(str(path)) <= width:
        return str(path)
    suffix = path.name
    for parent in reversed(path.parts[1:-1]):
        candidate = f"{parent}/{suffix}"
        if cell_len("…/" + candidate) > width:
            break
        suffix = candidate
    return "…/" + suffix


def show_welcome(console: Console, model: str, effort: str, workspace: Path,
                 *, avatar: str = "auto", mode: str = "qa") -> None:
    width = min(console.width, MAX_WIDTH)
    model_name = MODEL_LABELS.get(model, model)
    # 在窄终端给完整的模型名留出空间。
    label_width, gap = 4, 2
    fixed = 4 + label_width + gap
    png = b""
    portrait = Text()
    if width >= max(40, fixed + AVATAR_COLS + gap + cell_len(model_name)) and console.height >= AVATAR_ROWS + 3:
        try:
            if _use_graphics(console, avatar):
                png = SOYBEAN.read_bytes()
                space = "\n".join([" " * AVATAR_COLS] * AVATAR_ROWS)
                portrait = Text(space, style=Style(meta={"soybean": True}))
            else:
                portrait = _avatar(bool(console.color_system and not console.no_color))
        except OSError:
            pass  # 原图缺失时保留欢迎信息。

    if portrait:
        fixed += AVATAR_COLS + gap
    available = max(1, width - fixed)
    count, services = len(CUSTOM_TOOLS), len(ALLOWED_TOOLS)
    resources = f"{count} 个自定义工具  ·  {services} 个 MCP 服务"
    if cell_len(resources) > available:
        resources = f"{count} 工具 · {services} MCP"
    shortcuts = Text.assemble(
        ("/help", ACCENT), (" 查看命令   ", MUTED), ("/tools", ACCENT), (" 查看工具", MUTED),
    )
    if shortcuts.cell_len > available:
        shortcuts = Text("/help   /tools", ACCENT)

    fields = [
        ("模型", Text(model_name, "bold")),
        ("推理", Text(effort, ACCENT)),
        ("权限", Text(MODES[mode], ACCENT)),
        ("目录", Text(_workspace_label(workspace, available))),
        ("资源", Text(resources)),
        ("命令", shortcuts),
    ]
    width = min(width, fixed + max(value.cell_len for _, value in fields))
    details = Table.grid(expand=True, padding=(0, gap))
    details.add_column(width=label_width, style=MUTED, no_wrap=True)
    details.add_column(ratio=1, no_wrap=True, overflow="ellipsis")
    for label, value in fields:
        details.add_row(label, value)

    body = Table.grid(expand=True, padding=(0, gap))
    if portrait:
        body.add_column(width=AVATAR_COLS)
        body.add_column(ratio=1)
        body.add_row(portrait, details)
    else:
        body.add_row(details)

    panel = Panel(
        body, width=width, padding=(0, 1),
        title=Text("Soybean agent", "bold " + ACCENT), title_align="left", border_style=ACCENT,
    )
    console.print(panel)
    if png:
        _place_image(console, panel, png)
