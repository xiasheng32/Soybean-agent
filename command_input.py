"""交互终端的斜杠命令菜单与 @文件 路径补全。候选只取自本地命令和模型配置。"""

import re
import signal
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path

from prompt_toolkit import PromptSession
from prompt_toolkit.application import get_app
from prompt_toolkit.completion import CompleteEvent, Completer, Completion
from prompt_toolkit.document import Document
from prompt_toolkit.filters import Condition, has_completions
from prompt_toolkit.history import DummyHistory
from prompt_toolkit.input.typeahead import store_typeahead
from prompt_toolkit.key_binding import KeyBindings, KeyPressEvent
from prompt_toolkit.keys import Keys
from prompt_toolkit.styles import Style

COMMANDS = {
    "/help": "查看命令",
    "/tools": "查看工具清单和 MCP 连接状态",
    "/model": "查看或切换模型",
    "/effort": "查看或切换推理强度",
    "/mode": "查看或切换权限模式",
    "/image": "拖入图片或输入图片路径和问题",
    "/clear": "清空当前对话记录",
    "/quit": "退出程序",
}
# 需要跟参数的命令，补全后自动补一个空格。
ARGUMENT_COMMANDS = frozenset({"/model", "/effort", "/mode", "/image"})
EFFORT_LABELS = {
    "off": "关闭思考", "low": "低", "high": "高", "xhigh": "极高", "max": "最高",
}
MODEL_LABELS = {
    "qwen4-35b-a3b": "Qwen4-35B-A3B",
    "deepseek-v4.1-flash-1214": "DeepSeek-V4.1-Flash",
}
MAX_ENTRIES = 200


@contextmanager
def busy_input(session: PromptSession[str]):
    """等待回复时关闭终端回显，忽略方向键，保留提前键入的下一条消息。"""
    source = session.app.input

    def read_keys() -> None:
        pending = []
        for press in source.read_keys():
            if press.key == Keys.ControlC:
                signal.raise_signal(signal.SIGINT)
                return
            if press.key not in (Keys.Up, Keys.Down, Keys.Left, Keys.Right):
                pending.append(press)
        store_typeahead(source, pending)

    with source.raw_mode(), source.attach(read_keys):
        yield


class SlashCompleter(Completer):
    """斜杠命令候选，带参数的命令从 arguments 取可选值；@ 开头时补全工作目录里的路径。"""

    def __init__(self, arguments: dict[str, dict[str, str]] | None = None,
                 root: Path | None = None) -> None:
        self.arguments: dict[str, dict[str, str]] = dict(arguments or {})
        self.root = Path(root) if root else Path.cwd()

    def set_arguments(self, command: str, options: dict[str, str]) -> None:
        """模型或模式切换后更新候选，例如 /effort 的档位随模型变化。"""
        self.arguments[command] = dict(options)

    def _paths(self, typed: str) -> Iterator[Completion]:
        # 用字符串切分，保留用户输入的 "." 等前缀，交给 startswith 判断。
        head, sep, name = typed.rpartition("/")
        try:
            base = Path(head + sep).expanduser() if sep else self.root
        except (OSError, ValueError, RuntimeError):
            return
        if not base.is_absolute():
            base = self.root / base
        try:
            entries = sorted(base.iterdir(), key=lambda p: (p.is_file(), p.name.lower()))
        except OSError:
            return
        for entry in entries[:MAX_ENTRIES]:
            if not entry.name.startswith(name):
                continue
            # 隐藏文件只在用户主动输入点号时才出现。
            if entry.name.startswith(".") and not name.startswith("."):
                continue
            folder = entry.is_dir()
            yield Completion(entry.name + ("/" if folder else ""), start_position=-len(name),
                             display_meta="目录" if folder else "文件")

    def get_completions(self, document: Document, complete_event: CompleteEvent) -> Iterator[Completion]:
        word = document.text_before_cursor.rsplit(" ", 1)[-1]
        if word.startswith("@"):
            yield from self._paths(word[1:])
            return
        if not document.is_cursor_at_the_end:
            return
        prefix = document.text.lower()
        options = COMMANDS
        match = re.fullmatch(r"(/[a-z]+) +([\w.-]*)", prefix)
        if match:
            if match[1] not in self.arguments:
                return
            prefix = match[2]
            options = self.arguments[match[1]]
        elif not prefix.startswith("/"):
            return
        for name, description in options.items():
            if name.startswith(prefix):
                if match and match[1] == "/model" and description:
                    yield Completion(name, start_position=-len(prefix), display=description)
                else:
                    yield Completion(name, start_position=-len(prefix), display_meta=description)


def command_session(arguments: dict[str, dict[str, str]], accent: str,
                    root: Path | None = None) -> PromptSession[str]:
    completer = SlashCompleter(arguments, root)
    keys = KeyBindings()

    def in_menu() -> bool:
        text = get_app().current_buffer.text
        return text.startswith("/") or text.rsplit(" ", 1)[-1].startswith("@")

    menu = Condition(in_menu)

    @keys.add("escape", filter=has_completions, eager=True)
    def cancel(event: KeyPressEvent) -> None:
        event.current_buffer.cancel_completion()

    @keys.add("backspace", filter=menu)
    def refresh(event: KeyPressEvent) -> None:
        buffer = event.current_buffer
        buffer.delete_before_cursor()
        buffer.start_completion()

    @keys.add("enter", filter=menu)
    @keys.add("tab", filter=menu)
    def complete(event: KeyPressEvent) -> None:
        buffer = event.current_buffer
        state = buffer.complete_state
        choice = state.current_completion if state else None
        enter = event.key_sequence[-1].key == Keys.Enter
        needs_argument = ARGUMENT_COMMANDS
        if buffer.document.text_before_cursor.rsplit(" ", 1)[-1].startswith("@"):
            # 路径补全：已经完整输入时回车直接提交，否则套用候选。
            if choice is None:
                choice = next(completer.get_completions(buffer.document, CompleteEvent()), None)
            if enter and (choice is None or buffer.text.endswith(choice.text)):
                buffer.validate_and_handle()
            elif choice is not None:
                buffer.apply_completion(choice)
            return
        # 已经输入完整的命令或参数时回车直接提交，避免 /mode 被补成 /model。
        text = buffer.text.lower()
        command, _, argument = text.partition(" ")
        complete = (text in COMMANDS
                    or (command in completer.arguments and argument in completer.arguments[command]))
        if choice is not None:
            if enter and choice.text not in needs_argument:
                buffer.validate_and_handle()
                return
        else:
            # 连续敲键时菜单可能尚未显示。缩写先补全，避免直接执行 /clear 或 /quit。
            choice = next(completer.get_completions(buffer.document, CompleteEvent()), None)
            if enter and (not choice or complete or buffer.text == "/" or buffer.text.endswith(" ")
                          or text.endswith(choice.text)):
                buffer.validate_and_handle()
                return
        if choice:
            buffer.apply_completion(choice)
            if choice.text in needs_argument:
                buffer.insert_text(" ")

    return PromptSession(
        [("class:prompt", "❯ ")],
        completer=completer, complete_while_typing=menu, key_bindings=keys,
        history=DummyHistory(), reserve_space_for_menu=5,
        style=Style.from_dict({
            "prompt": f"bold {accent}",
            "completion-menu.completion": f"bg:#262626 {accent}",
            "completion-menu.meta": "bg:#262626 #cccccc",
            "completion-menu.completion.current": f"bg:{accent} #181818 bold",
            "completion-menu.meta.current": f"bg:{accent} #181818",
        }),
    )
