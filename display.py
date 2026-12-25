"""终端里的次要提示：附件警告与工具日志。"""

from rich.console import Console
from rich.text import Text

if __package__:
    from .welcome import MUTED
else:
    from welcome import MUTED

WARN = "#e0a030"


def show_warning(console: Console, message: str) -> None:
    """附件等次要问题的提示。"""
    console.print(Text.assemble(("  ! ", f"bold {WARN}"), (message, WARN)))


def tool_line(label: str, name: str) -> Text:
    """工具日志等次要信息，统一用灰色，不与正文抢视觉。"""
    return Text.assemble((label, MUTED), (name, "bold " + MUTED))
