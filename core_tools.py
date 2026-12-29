"""Pi 风格的本地工具。Runner 的 context 是本次会话的工作目录。"""

import asyncio
import json
import os
import re
import signal
import sys
from contextlib import suppress
from itertools import islice
from pathlib import Path
from tempfile import NamedTemporaryFile

from agents import RunContextWrapper, ToolOutputImage, function_tool

if __package__:
    from .documents import is_document, extract_text
    from .vision import IMAGE_TYPES, image_url, local_path
else:
    from documents import is_document, extract_text
    from vision import IMAGE_TYPES, image_url, local_path

DEFAULT_WORKSPACE = Path(__file__).resolve().parent / "workspace"
MAX_OUTPUT = 16_000
MAX_FILE = 2_000_000


def _tool_error(ctx, error: Exception) -> str:
    if isinstance(error, UnicodeError):
        return "操作失败：请使用 UTF-8 文本。"
    if type(error) is ValueError:
        return f"操作失败：{error}"
    if isinstance(error, OSError):
        return f"操作失败：{error.strerror}"
    return f"操作失败（{type(error).__name__}），请检查参数。"


def _path(root: Path, path: str) -> Path:
    target = local_path(root, path)
    if target.exists() and not (target.is_dir() or target.is_file()):
        raise ValueError("仅支持普通文件和目录。")
    return target


def _text(file: Path) -> str:
    if not file.is_file() or file.stat().st_size > MAX_FILE:
        raise ValueError("请指定一个存在且不超过 2 MB 的文本文件。")
    data = file.read_bytes()
    if b"\0" in data:
        raise ValueError("不支持二进制文件。")
    return data.decode("utf-8")


def _save(file: Path, content: str) -> str:
    data = content.encode("utf-8")
    if len(data) > MAX_FILE or b"\0" in data:
        raise ValueError("仅支持不超过 2 MB 的文本。")
    if file.exists():
        _text(file)
    file.parent.mkdir(parents=True, exist_ok=True)
    # 在同一目录原子替换，避免写入失败时破坏原文件。
    with NamedTemporaryFile(dir=file.parent, delete=False) as temp:
        tmp = Path(temp.name)
        try:
            temp.write(data)
            temp.close()
            if file.exists():
                tmp.chmod(file.stat().st_mode & 0o777)
            tmp.replace(file)
        finally:
            tmp.unlink(missing_ok=True)
    return f"已写入 {file}（{len(data)} 字节）。"


def _files(root: Path, path: str, glob: str):
    start = _path(root, path)
    # 绝对路径或跨目录查询保留完整路径，便于后续工具继续使用。
    absolute = Path(path).expanduser().is_absolute() or not start.is_relative_to(root)
    if start.is_file():
        yield start if absolute else start.relative_to(root)
        return
    if not start.is_dir():
        raise ValueError("目录不存在。")
    pattern = glob if "/" in glob else "**/" + glob
    for directory, dirs, names in start.walk(follow_symlinks=False):
        dirs.sort()
        for name in sorted(names):
            file = directory / name
            if file.relative_to(start).full_match(pattern) and file.is_file():
                yield file if absolute else file.relative_to(root)


def _redact(text: str) -> str:
    # 防止读取配置文件时将明文密钥发送给模型。
    text = re.sub(r"sk-[A-Za-z0-9_.-]{16,}", "[已隐藏密钥]", text)
    return re.sub(r"(?im)^(\s*[\w-]*(?:api_?key|token|password|secret)\s*=\s*).+", r"\1[已隐藏]", text)


def _clip(text: str) -> str:
    text = _redact(text)
    return text if len(text) <= MAX_OUTPUT else text[:MAX_OUTPUT] + "\n[输出已截断]"


def document_page(file: Path, offset: int = 1, limit: int | None = None, *, budget: int = MAX_OUTPUT) -> str:
    """附件和 read 使用同一套文本行号。为续读提示预留空间，超长单行也能分段读完。"""
    text = _redact(extract_text(file) if is_document(file) else _text(file))
    width = MAX_OUTPUT - 80
    lines = (line[i:i + width] for line in text.splitlines()
             for i in range(0, max(1, len(line)), width))
    selected = []
    # 批量阅读时平分输出额度，但分行宽度保持不变，便于单独续读。
    remaining = budget - 80
    for number, line in enumerate(lines, 1):
        if number < offset:
            continue
        if (limit is not None and len(selected) >= limit) or len(line) > remaining:
            hint = "可用 read" if budget == MAX_OUTPUT else "请单独用 read"
            selected.append(f"[内容已截断，{hint} 从 offset={number} 继续]")
            break
        selected.append(line)
        remaining -= len(line) + 1
    return "\n".join(selected) if selected else "文件为空或已读到末尾。"


@function_tool(failure_error_function=_tool_error)
def ls(ctx: RunContextWrapper[Path], path: str = ".") -> str:
    """列出指定目录的内容，支持绝对路径、~ 和相对路径，子目录以 / 结尾。"""
    directory = _path(ctx.context, path)
    entries = sorted(p.name + ("/" if p.is_dir() else "") for p in directory.iterdir())
    return _clip("\n".join(entries)) or "目录为空。"


@function_tool(failure_error_function=_tool_error)
def find(ctx: RunContextWrapper[Path], pattern: str, path: str = ".") -> str:
    """从指定目录递归查找文件，pattern 为通配符，例如 *.py 或 src/**/*.txt。"""
    results = []
    for file in _files(ctx.context, path, pattern):
        if len(results) == 500:
            results.append("[仅显示前 500 个文件]")
            break
        results.append(str(file))
    return _clip("\n".join(results)) or "未找到文件。"


def _read_file(root: Path, path: str, offset: int, limit: int, *, batch_size: int = 0) -> str | ToolOutputImage:
    file = _path(root, path)
    if file.suffix.lower() in IMAGE_TYPES:
        if batch_size:
            raise ValueError("图片请单独传入一个路径读取。")
        return ToolOutputImage(image_url=image_url(file), detail="auto")
    return document_page(file, offset, limit, budget=MAX_OUTPUT // (batch_size or 1))


@function_tool(failure_error_function=_tool_error)
async def read(ctx: RunContextWrapper[Path], path: str | list[str], offset: int = 1, limit: int = 200) -> str | ToolOutputImage:
    """读取本地文件。图片传单个路径；UTF-8 文本、Word、Excel、PowerPoint 和 PDF 可传路径或最多 4 个路径的数组。按文件从第 offset 行起读 limit 行，长文档按提示单独续读。"""
    if offset < 1 or limit < 1:
        return "offset 和 limit 必须为正整数。"
    if isinstance(path, str):
        return await asyncio.to_thread(_read_file, ctx.context, path, offset, limit)
    if not 1 <= len(path) <= 4:
        raise ValueError("批量读取需要 1 至 4 个文件路径。")

    def read_one(name):
        try:
            text = _read_file(ctx.context, name, offset, limit, batch_size=len(path))
            return {"path": name, "content": text}
        except (OSError, ValueError, RuntimeError) as exc:
            return {"path": name, "error": _tool_error(ctx, exc)}

    results = await asyncio.gather(*(asyncio.to_thread(read_one, name) for name in path))
    return json.dumps(results, ensure_ascii=False)


@function_tool(needs_approval=True, failure_error_function=_tool_error)
def write(ctx: RunContextWrapper[Path], path: str, content: str) -> str:
    """新建或完整覆盖 UTF-8 文件，可自动创建父目录。修改已有片段请用 edit。"""
    return _save(_path(ctx.context, path), content)


@function_tool(needs_approval=True, failure_error_function=_tool_error)
def edit(ctx: RunContextWrapper[Path], path: str, old_text: str, new_text: str) -> str:
    """精确替换文件中唯一匹配的 old_text，保留其他内容。"""
    file = _path(ctx.context, path)
    text = _text(file)
    if not old_text or old_text not in text or text.find(old_text) != text.rfind(old_text):
        return "未修改。old_text 必须非空且在原文中恰好出现一次，请读取文件后补充上下文。"
    return _save(file, text.replace(old_text, new_text, 1))


async def _run(root: Path, argv: list[str], timeout: int, *, tail=False) -> tuple[int, str]:
    # 使用账号的主目录与工具搜索路径，不将 MCP 认证环境变量传入子进程。
    env = {
        "HOME": str(Path.home()),
        "PATH": f"{Path(sys.executable).parent}:{os.environ.get('PATH', os.defpath)}",
        "LANG": "en_US.UTF-8",
        "PYTHONDONTWRITEBYTECODE": "1",
    }
    proc = await asyncio.create_subprocess_exec(
        *argv, cwd=root, env=env, start_new_session=True, stdin=asyncio.subprocess.DEVNULL,
        stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT,
    )
    output = bytearray()
    capacity = MAX_OUTPUT * 4 + 1
    truncated = False
    try:
        async with asyncio.timeout(timeout):
            while chunk := await proc.stdout.read(8192):
                if tail:
                    output.extend(chunk)
                    if len(output) > capacity:
                        del output[:-capacity]
                        truncated = True
                elif len(output) < capacity:
                    output.extend(chunk[:capacity - len(output)])
            code = await proc.wait()
    except TimeoutError:
        return 124, f"命令执行超时（{timeout} 秒），已终止。"
    finally:
        with suppress(ProcessLookupError):
            os.killpg(proc.pid, signal.SIGKILL)
        await proc.wait()
    text = output.decode("utf-8", errors="replace")
    if tail and (truncated or len(text) > MAX_OUTPUT):
        # 构建和测试通常在末尾给出错误摘要。丢弃缓冲区起始的不完整行。
        if truncated and "\n" in text[:-1]:
            text = text.partition("\n")[2]
        return code, "[较早输出已截断]\n" + _redact(text)[-MAX_OUTPUT:]
    return code, _clip(text)


@function_tool(failure_error_function=_tool_error)
async def grep(ctx: RunContextWrapper[Path], pattern: str, path: str = ".", glob: str = "*") -> str:
    """用扩展正则表达式搜索文本，返回文件名、行号和匹配行。glob 可指定 *.py 等。"""
    # 遍历大目录期间仍允许其他会话暂停、停止和读取流。
    files = await asyncio.to_thread(lambda: list(islice(map(str, _files(ctx.context, path, glob)), 501)))
    if len(files) > 500:
        return "候选文件超过 500 个，请缩小 path 或 glob 范围。"
    if not files:
        return "未找到文件。"
    code, output = await _run(ctx.context, ["/usr/bin/grep", "-nIHE", "-e", pattern, "--", *files], 10)
    if code == 1:
        return "未找到匹配行。"
    return output if code == 0 else f"搜索失败：{output}"


@function_tool(needs_approval=True, failure_error_function=_tool_error)
async def bash(ctx: RunContextWrapper[Path], command: str, timeout: int = 30) -> str:
    """以当前账号运行非交互 Bash 命令，可使用绝对路径和网络。超时单位为秒，超过 60 秒按 60 秒执行。"""
    if timeout < 1:
        return "超时必须在 1 到 60 秒之间。"
    argv = ["/bin/bash", "--noprofile", "--norc", "-c", command]
    code, output = await _run(ctx.context, argv, min(timeout, 60), tail=True)
    return f"退出码 {code}\n{output}"


CORE_TOOLS = [read, write, edit, bash, grep, find, ls]
