"""离线测试：只在临时目录中写入和执行命令，不调用模型或 MCP。"""

import asyncio
import base64
import json
import os
import re
import shlex
import shutil
import struct
import subprocess
import sys
import tempfile
import unittest
import zipfile
from contextlib import asynccontextmanager, redirect_stderr, redirect_stdout
from io import StringIO
from pathlib import Path
from unittest.mock import AsyncMock, Mock, patch

import httpx
from agents import ModelResponse, RunConfig, Runner, Usage, custom_span, trace
from agents.mcp import MCPServerStreamableHttp
from agents.tool_context import ToolContext
from agents.run_config import CallModelData, ModelInputData
from openpyxl import Workbook
from PIL import Image
from mcp import Tool
from prompt_toolkit.application import create_app_session
from prompt_toolkit.completion import CompleteEvent
from prompt_toolkit.document import Document
from prompt_toolkit.input import create_input, create_pipe_input
from prompt_toolkit.input.typeahead import get_typeahead
from prompt_toolkit.output import DummyOutput
from pptx import Presentation
from rich.cells import cell_len
from rich.text import Text
from openai.types.responses import ResponseFunctionToolCall, ResponseOutputMessage, ResponseOutputText

if __name__ == "__main__":
    sys.dont_write_bytecode = True

if __package__:
    from . import bot02, media_tools, welcome
    from .bot02 import agent, approve_actions, confirm_actions, make_run_config
    from .command_input import COMMANDS, SlashCompleter, command_session
    from .core_tools import CORE_TOOLS
    from .documents import extract_text
    from . import mcp_servers
    from .mentions import build_message
    from .tool_loader import GROUPS, LOCAL_TOOLS, MAX_ACTIVE, MODES, WRITE_GROUPS, for_question
    from .tool_calls import ToolCalls, primary, summarize_result
    from .vision import forward_tool_images, user_message
else:
    import bot02
    import media_tools
    import welcome
    from bot02 import agent, approve_actions, confirm_actions, make_run_config
    from command_input import COMMANDS, SlashCompleter, command_session
    from core_tools import CORE_TOOLS
    from documents import extract_text
    import mcp_servers
    from mentions import build_message
    from tool_loader import GROUPS, LOCAL_TOOLS, MAX_ACTIVE, MODES, WRITE_GROUPS, for_question
    from tool_calls import ToolCalls, primary, summarize_result
    from vision import forward_tool_images, user_message


def make_docx(path: Path, paragraphs: list[str]) -> None:
    """写一个只含正文的最小 docx。"""
    body = "".join(f"<w:p><w:r><w:t>{text}</w:t></w:r></w:p>" for text in paragraphs)
    with zipfile.ZipFile(path, "w") as archive:
        archive.writestr("word/document.xml",
                         '<?xml version="1.0" encoding="UTF-8"?>'
                         '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
                         f"<w:body>{body}</w:body></w:document>")


def make_pdf(path: Path, text: str) -> None:
    """写一个只有一行文字的最小 PDF，交叉引用表按实际偏移生成。"""
    stream = f"BT /F1 18 Tf 20 100 Td ({text}) Tj ET".encode()
    objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R "
        b"/Resources << /Font << /F1 5 0 R >> >> >>",
        b"<< /Length %d >>\nstream\n%s\nendstream" % (len(stream), stream),
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ]
    out = bytearray(b"%PDF-1.4\n")
    offsets = []
    for number, body in enumerate(objects, 1):
        offsets.append(len(out))
        out += b"%d 0 obj\n" % number + body + b"\nendobj\n"
    xref = len(out)
    out += b"xref\n0 %d\n0000000000 65535 f \n" % (len(objects) + 1)
    for offset in offsets:
        out += b"%010d 00000 n \n" % offset
    out += b"trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (len(objects) + 1, xref)
    path.write_bytes(bytes(out))


class CoreToolsTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve() / "project"
        self.root.mkdir()
        self.enterContext(patch.object(bot02, "SETTINGS_FILE", self.root.parent / "settings.json"))
        self.tools = {tool.name: tool for tool in CORE_TOOLS}

    async def call(self, name, **kwargs):
        data = json.dumps(kwargs)
        ctx = ToolContext(context=self.root, tool_name=name, tool_call_id="test", tool_arguments=data)
        with trace("test", disabled=True), custom_span(name):
            return await self.tools[name].on_invoke_tool(ctx, data)

    async def test_file_workflow(self):
        path = "src/hello.py"
        await self.call("write", path=path, content="# 示例\nprint(42)\n")
        self.assertEqual(await self.call("ls"), "src/")
        self.assertEqual(await self.call("find", pattern="*.py"), path)
        self.assertEqual(await self.call("read", path=path, offset=2, limit=1), "print(42)")
        self.assertIn("src/hello.py:2:print(42)", await self.call("grep", pattern="^print", glob="*.py"))
        await self.call("edit", path=path, old_text="42", new_text="123")
        self.assertEqual((self.root / path).read_text(), "# 示例\nprint(123)\n")
        self.assertEqual((await self.call("bash", command="python src/hello.py")).strip(), "退出码 0\n123")

    async def test_edit_unique_only(self):
        file = self.root / "test.txt"
        file.write_text("abc abc")
        for old in ["abc", "", "missing"]:
            self.assertIn("未修改", await self.call("edit", path=file.name, old_text=old, new_text="X"))
            self.assertEqual(file.read_text(), "abc abc")

    async def test_absolute_paths(self):
        directory = self.root.parent / "外部 文件夹"
        file = directory / ".hello.txt"
        await self.call("write", path=str(file), content="alpha")
        self.assertEqual(await self.call("ls", path=str(directory)), file.name)
        self.assertEqual(await self.call("find", path=str(directory), pattern="*.txt"), str(file))
        self.assertIn(f"{file}:1:alpha", await self.call("grep", path=str(directory), pattern="alpha"))
        await self.call("edit", path=str(file), old_text="alpha", new_text="beta")
        (self.root / "link").symlink_to(file)
        for path in (str(file), "../外部 文件夹/.hello.txt", "link", file.as_uri()):
            self.assertEqual(await self.call("read", path=path), "beta")
        with patch.dict("os.environ", {"HOME": str(directory)}):
            self.assertEqual(await self.call("read", path="~/.hello.txt"), "beta")
        result = await self.call("bash", command=f"cat {shlex.quote(str(file))}")
        self.assertEqual(result.strip(), "退出码 0\nbeta")

    async def test_image_paths(self):
        image = self.root.parent / "图片 sample.png"
        Image.new("RGB", (30, 20), "blue").save(image)
        output = await self.call("read", path=str(image))
        self.assertTrue(output.image_url.startswith("data:image/png;base64,"))
        for prompt in (str(image), shlex.quote(str(image)), str(image).replace(" ", "\\ "),
                       image.as_uri(), f'/image "{image}" 识别颜色'):
            content = user_message(prompt, self.root)["content"]
            self.assertEqual(content[1]["image_url"], output.image_url)
        self.assertEqual(content[0]["text"], "识别颜色")
        self.assertEqual(user_message("查看 test.png", self.root)["content"], "查看 test.png")
        image.write_text("invalid")
        self.assertIn("操作失败", await self.call("read", path=str(image)))

    async def test_image_in_tool_history(self):
        image = {"type": "input_image", "image_url": "data:image/png;base64,AA=="}
        items = [
            {"type": "function_call_output", "output": [image], "call_id": "a"},
            {"type": "function_call_output", "output": "text", "call_id": "b"},
            {"role": "assistant", "content": "ok"},
        ]
        data = CallModelData(ModelInputData(input=items, instructions="test"), agent, self.root)
        converted = forward_tool_images(data)
        self.assertEqual(converted.input[1], items[1])
        self.assertEqual(converted.input[2], {"role": "user", "content": [image]})
        self.assertEqual(converted.input[3], items[2])
        self.assertEqual(items[0]["output"], [image])

    async def test_iphone_photo_paths(self):
        for name in ("照片.HEIC", "照片.heif"):
            photo = self.root / name
            shutil.copyfile(Path(__file__).parent / "tests/fixtures/photo.heic", photo)
            output = await self.call("read", path=name)
            self.assertTrue(output.image_url.startswith("data:image/jpeg;base64,"))
            for prompt in (name, f"/image {name} 看图", f"看看 @{name}"):
                message, _, warnings = build_message(prompt, self.root)
                self.assertEqual(warnings, [])
                self.assertEqual(message["content"][1]["image_url"], output.image_url)

    async def test_key_mask(self):
        key = "sk-" + "x" * 32
        (self.root / "config.txt").write_text("API_KEY=" + key)
        self.assertNotIn(key, await self.call("read", path="config.txt"))
        self.assertNotIn(key, await self.call("grep", pattern="API_KEY"))
        self.assertNotIn(key, await self.call("bash", command="cat config.txt"))

    async def test_bash_limits(self):
        with patch.dict("os.environ", {"PRIVATE_TEST_VALUE": "do_not_copy"}):
            result = await self.call("bash", command='echo "$PRIVATE_TEST_VALUE"; exit 7')
        self.assertNotIn("do_not_copy", result)
        self.assertIn("退出码 7", result)
        self.assertIn("超时", await self.call("bash", command="sleep 5", timeout=1))
        output = await self.call("bash", command="python -c 'print(100000 * chr(65))'")
        self.assertIn("截断", output)
        self.assertLess(len(output), 17000)

    def test_slash_candidates(self):
        completer = SlashCompleter({
            "/model": {label.lower(): label for label in bot02.MODEL_LABELS.values()},
            "/effort": {"low": "低", "high": "高", "max": "最高"},
            "/mode": dict(MODES),
        })

        def options(text):
            return [c.text for c in completer.get_completions(Document(text), CompleteEvent())]

        self.assertEqual(options("/"), list(COMMANDS))
        self.assertEqual(options("/E"), ["/effort"])
        self.assertEqual(options("/q"), ["/quit"])
        self.assertEqual(options("/effort "), ["low", "high", "max"])
        self.assertEqual(options("/effort  m"), ["max"])
        self.assertEqual(options("/effort h"), ["high"])
        self.assertEqual(options("/model "), ["qwen4-35b-a3b", "deepseek-v4.1-flash"])
        self.assertEqual(options("/model qwen4-"), ["qwen4-35b-a3b"])
        self.assertEqual(options("/model DeepSeek-V4.1"), ["deepseek-v4.1-flash"])
        menu = completer.get_completions(Document("/model "), CompleteEvent())
        self.assertEqual([c.display_text for c in menu], ["Qwen4-35B-A3B", "DeepSeek-V4.1-Flash"])
        self.assertEqual(options("/mode "), ["qa", "full"])
        self.assertEqual(options("/mode f"), ["full"])
        completer.set_arguments("/effort", {"off": "", "low": "", "high": "", "xhigh": ""})
        self.assertEqual(options("/effort "), ["off", "low", "high", "xhigh"])
        for line in ("", "查看 /tools", "/Users/example/图.png", "/image /tmp/a.png", "/etc/hosts", "/tools "):
            self.assertEqual(options(line), [])

    async def test_slash_keys(self):
        arguments = {
            "/model": {name: "" for name in bot02.MODELS},
            "/effort": {"low": "低", "high": "高", "max": "最高"},
            "/mode": dict(MODES),
        }
        with (
            patch.dict(os.environ, TERM="xterm-256color"),
            create_pipe_input() as pipe,
            create_app_session(input=pipe, output=DummyOutput()),
        ):
            session = command_session(arguments, welcome.ACCENT)

            async def submit(keys):
                pipe.send_text(keys + "\r")
                return await asyncio.wait_for(session.prompt_async(), timeout=2)

            self.assertEqual(await submit("/to\t"), "/tools")
            self.assertEqual(await submit("/ef\th\t"), "/effort high")
            self.assertEqual(await submit('/im\t"/tmp/图 1.png" 描述'), '/image "/tmp/图 1.png" 描述')
            self.assertEqual(await submit("/effort"), "/effort")
            self.assertEqual(await submit("/quit"), "/quit")
            self.assertEqual(await submit("/q\t"), "/quit")
            self.assertEqual(await submit("/qu\r"), "/quit")
            self.assertEqual(await submit("/Users/example/图片.png"), "/Users/example/图片.png")
            self.assertEqual(await submit("普通问题 /help"), "普通问题 /help")

            async def select(prefix, keys):
                def menu_ready(buffer):
                    if buffer.complete_state and buffer.complete_state.completions:
                        buffer.on_completions_changed -= menu_ready
                        pipe.send_text(keys)

                session.default_buffer.on_completions_changed += menu_ready
                pipe.send_text(prefix)
                return await asyncio.wait_for(session.prompt_async(), timeout=2)

            self.assertEqual(await select("/", "\x1b[B\x1b[B\r"), "/tools")
            self.assertEqual(await select("/", "\x1b[A\r"), "/quit")
            self.assertEqual(await select("/e", "\x1b[B\rhi\t\r"), "/effort high")
            self.assertEqual(await select("/e", "\x1b[A\x1bff\tlow\r"), "/effort low")

    @unittest.skipUnless(hasattr(os, "openpty"), "需要伪终端")
    async def test_busy_input(self):
        import select
        import termios

        master, slave = os.openpty()
        self.addCleanup(os.close, master)
        stream = self.enterContext(os.fdopen(slave, "r", encoding="utf-8"))
        source = create_input(stdin=stream)
        with create_app_session(input=source, output=DummyOutput()):
            session = command_session({}, welcome.ACCENT)
            original = termios.tcgetattr(slave)
            with bot02.busy_input(session):
                os.write(master, b"\x1b[A\x1b[B" * 96 + b"/quit")
                pending = []
                async with asyncio.timeout(2):
                    while len(pending) < 5:
                        await asyncio.sleep(0.01)
                        pending.extend(get_typeahead(source))
                self.assertEqual("".join(key.data for key in pending), "/quit")
                self.assertFalse(select.select([master], [], [], 0)[0])
            # macOS 恢复规范模式后会暂时设置 PENDIN，下一次读取才清除。
            os.write(master, b"ok\n")
            self.assertTrue(select.select([slave], [], [], 1)[0])
            self.assertEqual(os.read(slave, 100), b"ok\n")
            self.assertEqual(termios.tcgetattr(slave), original)

    def test_documents(self):
        make_docx(self.root / "报告.docx", ["第一段", "第二段"])
        self.assertEqual(extract_text(self.root / "报告.docx"), "第一段\n第二段")

        book = Workbook()
        sheet = book.active
        sheet.title = "预算"
        sheet.append(["项目", "金额"])
        sheet.append(["差旅", 1200])
        book.save(self.root / "预算.xlsx")
        self.assertEqual(extract_text(self.root / "预算.xlsx"), "## 工作表 预算\n项目 | 金额\n差旅 | 1200")

        slides = Presentation()
        slide = slides.slides.add_slide(slides.slide_layouts[5])
        slide.shapes.title.text = "季度目标"
        slides.save(self.root / "演示.pptx")
        self.assertEqual(extract_text(self.root / "演示.pptx"), "## 第 1 页\n季度目标")

        make_pdf(self.root / "说明.pdf", "Hello PDF 42")
        self.assertEqual(extract_text(self.root / "说明.pdf"), "## 第 1 页\nHello PDF 42")

        # 损坏或缺失的文件给出可展示的提示，不泄漏底层异常类型。
        (self.root / "损坏.docx").write_text("not a zip")
        with self.assertRaises(ValueError):
            extract_text(self.root / "损坏.docx")
        with self.assertRaises(ValueError):
            extract_text(self.root / "不存在.pdf")

    async def test_read_document(self):
        make_docx(self.root / "报告.docx", ["第一段", "第二段"])
        self.assertEqual(await self.call("read", path="报告.docx"), "第一段\n第二段")

    @unittest.skipUnless(Path("/usr/bin/textutil").exists(), "需要 macOS textutil 生成测试文件")
    async def test_legacy_word(self):
        path = self.root / "旧版 目录.DOC"
        subprocess.run(["/usr/bin/textutil", "-format", "txt", "-inputencoding", "UTF-8",
                        "-convert", "doc", "-stdin", "-output", str(path)],
                       input="期刊目录\n第一类\n农业科学".encode(), check=True)
        original = path.read_bytes()
        self.assertTrue(original.startswith(bytes.fromhex("D0 CF 11 E0 A1 B1 1A E1")))
        self.assertIn("农业科学", await self.call("read", path=path.as_uri()))
        message, attached, warnings = build_message(f'@"{path}" 提取目录', self.root)
        self.assertFalse(warnings)
        self.assertIn("Word", attached[0])
        self.assertIn("期刊目录", message["content"])
        self.assertEqual(path.read_bytes(), original)
        # 仅改后缀的旧文档也能识别。
        copy = self.root / "误命名.docx"
        copy.write_bytes(original)
        self.assertEqual(extract_text(copy), extract_text(path))

    @unittest.skipUnless(shutil.which("soffice"), "需要 LibreOffice 生成二进制测试样本")
    def test_legacy_excel_and_powerpoint(self):
        book = Workbook()
        book.active.title = "预算"
        book.active.append(["差旅", 1200])
        book.create_sheet("另表").append(["保留空列", None, "末列"])
        book.save(self.root / "表.xlsx")
        slides = Presentation()
        slides.slides.add_slide(slides.slide_layouts[5]).shapes.title.text = "季度目标"
        slides.save(self.root / "演示.pptx")
        for source, target, expected in [
            ("表.xlsx", "表.xls", ["工作表 预算", "差旅 | 1200", "工作表 另表", "保留空列 |  | 末列"]),
            ("演示.pptx", "演示.ppt", ["季度目标"]),
        ]:
            subprocess.run(["soffice", "-env:UserInstallation=" + (self.root / "profile").as_uri(),
                            "--headless", "--convert-to", Path(target).suffix[1:], source],
                           cwd=self.root, capture_output=True, timeout=30, check=True)
            text = extract_text(self.root / target)
            message, attached, warnings = build_message("@" + target, self.root)
            self.assertTrue(attached)
            self.assertFalse(warnings)
            self.assertIn(text, message["content"])
            for item in expected:
                self.assertIn(item, text)

    async def test_office_variants_and_corrupt_files(self):
        make_docx(self.root / "模板.dotm", ["目录"])
        self.assertEqual(await self.call("read", path="模板.dotm"), "目录")
        for suffix in (".doc", ".xls", ".ppt", ".xlsb", ".docm", ".pptm", ".ppsx"):
            with self.subTest(suffix=suffix):
                file = self.root / ("损坏" + suffix)
                file.write_bytes(b"bad\0data")
                self.assertIn("无法解析", await self.call("read", path=file.name))
                _, attached, warnings = build_message("@" + file.name, self.root)
                self.assertFalse(attached)
                self.assertIn("无法解析", warnings[0])

    async def test_document_pagination(self):
        lines = [f"第{i}行" + "数据" * 90 for i in range(240)]
        make_docx(self.root / "长文档.docm", lines)
        self.assertEqual(await self.call("read", path="长文档.docm", offset=241), "文件为空或已读到末尾。")
        page = await self.call("read", path="长文档.docm", limit=500)
        message, _, _ = build_message("@长文档.docm", self.root)
        self.assertIn(page, message["content"])
        collected = []
        while match := re.search(r"\n\[内容已截断，可用 read 从 offset=(\d+) 继续\]$", page):
            self.assertLessEqual(len(page), 16000)
            collected.extend(page[:match.start()].splitlines())
            self.assertEqual(len(collected) + 1, int(match[1]))
            page = await self.call("read", path="长文档.docm", offset=int(match[1]), limit=60)
        self.assertEqual(collected + page.splitlines(), lines)

    def test_tool_calls(self):
        output = StringIO()
        calls = ToolCalls(bot02.Console(file=output, width=80, color_system=None))
        calls.start("1", "load_tools", '{"group": "日期时间"}')
        self.assertEqual(calls.status(), "正在调用 load_tools(日期时间)")
        calls.end("1", "当前可调用：get_current_time")
        self.assertEqual(calls.status(), "")
        calls.start("2", "get_current_time", '{"timezone": "UTC"}')
        calls.end("2", "UTC 12:00")
        calls.start("3", "read", '{"path": "a.txt", "offset": 1, "limit": 200}')
        calls.start("4", "read", '{"path": "b.txt"}')
        calls.end("3", "操作失败：文件不存在")
        calls.end("4", "成功")
        calls.start("5", "write", '{"path": "b.txt", "content": "很长的正文"}')
        calls.end("5", "已写入 b.txt（2 字节）。")

        lines = output.getvalue().splitlines()
        self.assertEqual(len(lines), 5)
        self.assertRegex(lines[0], r"^load_tools\(日期时间\).*当前可调用：get_current_time$")
        self.assertRegex(lines[1], r"^get_current_time\(UTC\).*UTC 12:00$")
        self.assertRegex(lines[2], r"^read\(a.txt\).*操作失败：文件不存在$")
        self.assertRegex(lines[3], r"^read\(b.txt\).*成功$")
        self.assertRegex(lines[4], r"^write\(b.txt\).*已写入 b.txt（2 字节）。$")

        self.assertEqual(primary('{"path": "a.txt", "content": "x"}'), "a.txt")
        self.assertEqual(primary('{"command": "ls -l"}'), "ls -l")
        self.assertEqual(primary("不是 JSON"), "")
        self.assertEqual(primary(None), "")
        self.assertEqual(primary('{"content": "只有正文"}'), "")
        self.assertEqual(summarize_result("第一行\n第二行"), ("第一行 第二行", False))
        self.assertEqual(summarize_result("MCP 调用失败（TimeoutError）")[1], True)
        weather = {"type": "text", "text": '{"city":"小店区","forecasts":[]}'}
        for payload in (weather, [weather], weather["text"]):
            self.assertEqual(summarize_result(payload), ("已返回结果", False))
        self.assertEqual(summarize_result({"type": "text", "text": "MCP 调用失败"}), ("MCP 调用失败", True))

    async def test_tool_calls_from_run(self):
        output = StringIO()
        console = bot02.Console(file=output, width=80, color_system=None)
        hooks = bot02.ToolLog(console)
        assistant = for_question(agent, AsyncMock(), "full")
        load = ResponseFunctionToolCall(
            type="function_call", name="load_tools", call_id="call_0",
            arguments=json.dumps({"group": "日期时间"}),
        )
        call = ResponseFunctionToolCall(
            type="function_call", name="get_current_time", call_id="call_1",
            arguments=json.dumps({"timezone": "UTC"}),
        )
        end = ResponseOutputMessage(
            type="message", id="message_1", role="assistant", status="completed",
            content=[ResponseOutputText(type="output_text", text="已查询 UTC 时间", annotations=[])],
        )
        replies = [ModelResponse(output=[item], usage=Usage(), response_id=None) for item in (load, call, end)]
        config = RunConfig(tracing_disabled=True)
        with patch.object(agent.model, "get_response", AsyncMock(side_effect=replies)):
            await Runner.run(assistant, "test", context=self.root, run_config=config, hooks=hooks)
        lines = output.getvalue().splitlines()
        self.assertEqual(len(lines), 2)
        self.assertRegex(lines[0], r"^load_tools\(日期时间\).*当前可调用：get_current_time$")
        self.assertRegex(lines[1], r"^get_current_time\(UTC\).*UTC\+0000\)$")
        hooks.reset()
        self.assertEqual(hooks.calls.running, {})
        self.assertEqual(hooks.calls.status(), "")

    def test_at_completion(self):
        (self.root / "src").mkdir()
        (self.root / "src" / "app.py").write_text("print(1)")
        (self.root / "readme.md").write_text("hi")
        (self.root / ".hidden").write_text("x")
        completer = SlashCompleter({}, self.root)

        def options(text):
            return [c.text for c in completer.get_completions(Document(text), CompleteEvent())]

        self.assertEqual(options("@"), ["src/", "readme.md"])
        self.assertEqual(options("@s"), ["src/"])
        self.assertEqual(options("@src/"), ["app.py"])
        self.assertEqual(options("@src/a"), ["app.py"])
        self.assertEqual(options("@."), [".hidden"])
        self.assertEqual(options("看看 @r"), ["readme.md"])
        self.assertEqual(options("@missing"), [])
        self.assertEqual(options("邮箱 a@b.com"), [])
        completion = next(completer.get_completions(Document("@src/a"), CompleteEvent()))
        self.assertEqual(completion.start_position, -1)

    def test_mentions(self):
        (self.root / "note.txt").write_text("第一行\n第二行")
        (self.root / "src").mkdir()
        (self.root / "src" / "main.py").write_text("print('hi')")
        (self.root / "带 空格.txt").write_text("ok")
        (self.root / "bin.dat").write_bytes(b"\0\x01")
        (self.root / "config.txt").write_text("API_KEY=sk-" + "x" * 32)
        image = self.root / "图.png"
        Image.new("RGB", (8, 8), "red").save(image)

        # 没有 @引用 时保持原有行为。
        self.assertEqual(build_message("普通问题", self.root), ({"role": "user", "content": "普通问题"}, [], []))

        message, attached, warnings = build_message("看看 @note.txt 说了什么", self.root)
        self.assertEqual((attached, warnings), (["note.txt 7 字符"], []))
        self.assertIn("看看 @note.txt 说了什么", message["content"])
        self.assertIn("### 文本文件 note.txt", message["content"])
        self.assertIn("第一行\n第二行", message["content"])

        message, attached, _ = build_message("@src 有哪些文件", self.root)
        self.assertEqual(attached, ["src 目录 1 项"])
        self.assertIn("main.py", message["content"])

        message, attached, _ = build_message('@"带 空格.txt" 读一下', self.root)
        self.assertEqual(attached, ["带 空格.txt 2 字符"])

        # Word、Excel、PowerPoint 和 PDF 先转成文本再附加。
        make_docx(self.root / "报告.docx", ["预算 1200"])
        message, attached, warnings = build_message("@报告.docx 说了什么", self.root)
        self.assertEqual(warnings, [])
        self.assertTrue(attached[0].startswith("报告.docx Word "))
        self.assertIn("### Word文件 报告.docx", message["content"])
        self.assertIn("预算 1200", message["content"])
        _, attached, warnings = build_message("@损坏.docx", self.root)
        self.assertEqual(attached, [])
        self.assertIn("损坏.docx", warnings[0])

        message, attached, _ = build_message("@图.png 识别颜色", self.root)
        self.assertEqual(attached, ["图.png 图片"])
        self.assertEqual([part["type"] for part in message["content"]], ["input_text", "input_image"])
        self.assertTrue(message["content"][1]["image_url"].startswith("data:image/png;base64,"))

        # 文本和图片同时附加，图片跟在文本之后。
        message, attached, _ = build_message("@note.txt 和 @图.png", self.root)
        self.assertEqual(len(attached), 2)
        self.assertEqual([part["type"] for part in message["content"]], ["input_text", "input_image"])
        self.assertIn("### 文本文件 note.txt", message["content"][0]["text"])

        # 重复引用只附加一次。
        _, attached, _ = build_message("@note.txt @note.txt", self.root)
        self.assertEqual(attached, ["note.txt 7 字符"])

        # 找不到的路径给出警告，非路径写法保持原样。
        message, attached, warnings = build_message("@不存在.py 和 @张三", self.root)
        self.assertEqual(attached, [])
        self.assertEqual(message, {"role": "user", "content": "@不存在.py 和 @张三"})
        self.assertEqual(warnings, ["未找到文件：不存在.py"])

        _, attached, warnings = build_message("@bin.dat", self.root)
        self.assertEqual(attached, [])
        self.assertIn("bin.dat", warnings[0])

        # 附件内容同样隐藏密钥。
        message, _, _ = build_message("@config.txt", self.root)
        self.assertNotIn("sk-" + "x" * 32, message["content"])

        # /image 仍走原有图片输入逻辑。
        message, attached, warnings = build_message('/image "图.png" 识别', self.root)
        self.assertEqual((attached, warnings), ([], []))
        self.assertEqual([part["type"] for part in message["content"]], ["input_text", "input_image"])

    async def test_at_keys(self):
        (self.root / "src").mkdir()
        (self.root / "src" / "app.py").write_text("print(1)")

        async def submit(keys):
            # 每种输入用独立会话，避免批量按键在相邻提示之间串扰。
            with (
                patch.dict(os.environ, TERM="xterm-256color"),
                create_pipe_input() as pipe,
                create_app_session(input=pipe, output=DummyOutput()),
            ):
                session = command_session({}, welcome.ACCENT, self.root)
                pipe.send_text(keys + "\r")
                return await asyncio.wait_for(session.prompt_async(), timeout=2)

        # Tab 补全目录后再回车补全文件，第二次回车才提交。
        self.assertEqual(await submit("@sr\t\r\r"), "@src/app.py")
        # 已经完整输入的路径，回车直接提交。
        self.assertEqual(await submit("@src/app.py"), "@src/app.py")
        # 没有候选时回车照常提交，邮箱写法不会被拦截。
        self.assertEqual(await submit("联系 @张三"), "联系 @张三")
        self.assertEqual(await submit("邮箱 a@b.com"), "邮箱 a@b.com")

    async def test_complete_command_submits(self):
        arguments = {
            "/model": {name: "" for name in bot02.MODELS},
            "/effort": {"low": "低", "high": "高", "max": "最高"},
            "/mode": dict(MODES),
        }

        async def submit(keys):
            with (
                patch.dict(os.environ, TERM="xterm-256color"),
                create_pipe_input() as pipe,
                create_app_session(input=pipe, output=DummyOutput()),
            ):
                session = command_session(arguments, welcome.ACCENT, self.root)
                pipe.send_text(keys + "\r")
                return await asyncio.wait_for(session.prompt_async(), timeout=2)

        # 完整命令和完整参数直接提交，不会被相近候选改写。
        self.assertEqual(await submit("/mode"), "/mode")
        self.assertEqual(await submit("/model"), "/model")
        self.assertEqual(await submit("/effort high"), "/effort high")
        # 未写完的部分先补全，再回车才提交。
        self.assertEqual(await submit("/mod\r\r"), "/model ")
        self.assertEqual(await submit("/effort hi\r\r"), "/effort high")

    async def test_clear_conversation(self):
        reply = Mock(final_output="已回答", interruptions=[])
        reply.to_input_list.side_effect = lambda: [{"role": "assistant", "content": "旧回复"}]
        commands = ["旧问题", "追问", "/effort high", "/clear", "新问题", "/quit"]
        with (
            patch.object(sys, "argv", ["bot02.py", "--workspace", str(self.root)]),
            patch.object(bot02, "client", AsyncMock()),
            patch.object(bot02.Console, "input", side_effect=commands),
            patch.object(bot02.Console, "clear") as clear,
            patch.object(bot02, "show_welcome") as welcome,
            patch.object(Runner, "run", AsyncMock(return_value=reply)) as run,
            redirect_stdout(StringIO()),
        ):
            await bot02.main()
        clear.assert_called_once()
        self.assertEqual(welcome.call_count, 2)
        self.assertEqual(welcome.call_args.args[2:], ("high", self.root))
        self.assertEqual(run.await_count, 3)
        self.assertEqual(run.await_args_list[1].args[1][0]["content"], "旧回复")
        self.assertEqual(run.await_args.args[1], [{"role": "user", "content": "新问题"}])

    async def test_terminal_media_choice_each_time(self):
        output = StringIO()
        console = bot02.Console(file=output, width=100, color_system=None)
        timer = bot02.ThinkingTimer(ToolCalls(console), None)
        self.tools.update(media_tools.generation_tools(choose_media=timer.choose_media))
        with (
            patch.dict(os.environ, DASHSCOPE_API_KEY="offline"),
            patch.object(console, "input", side_effect=[
                "0", "", "2", "", "46", "8", "2", "1", "1",
                "1", "2", "2", "1", "1", "", "2", "2", "2", EOFError(),
            ]),
            patch.object(media_tools, "AsyncClient") as client,
            patch.object(media_tools, "_generate", new_callable=AsyncMock) as generate,
            patch.object(media_tools, "_save_result", new_callable=AsyncMock, return_value="已保存"),
        ):
            for name in ("generate_image", "generate_3d"):
                self.assertIn("取消", await self.call(name, prompt="豆荚"))
            client.assert_not_called()
            self.assertEqual(await self.call("generate_video", prompt="豆荚", duration=5), "已保存")
            self.assertEqual(generate.await_args.args[-1], dict(duration=8, resolution="1080p", aspect_ratio="16:9"))
            self.assertEqual(await self.call("generate_3d", prompt="豆荚"), "已保存")
            self.assertEqual(generate.await_args.args[-1], dict(geometry_quality="standard", texture=False, pbr=False))
            self.assertEqual(await self.call("generate_image", prompt="豆荚"), "已保存")
            self.assertEqual(generate.await_args.args[-3], "qwen-image-3.0-pro")
            self.assertEqual(generate.await_args.args[-1], dict(n=1, size="1280*720", prompt_extend=False))
            self.assertEqual(await self.call("generate_video", prompt="豆荚"), "已保存")
            self.assertEqual(generate.await_args.args[-3], "happywan")
            self.assertEqual(generate.await_args.args[-1], dict(reference_task_type="auto", resolution="720P",
                                                               duration=2, ratio="16:9", audio=False))
            self.assertIn("取消", await self.call("generate_3d", prompt="豆荚"))
            self.assertEqual(generate.await_count, 4)
        for text in ("Kling Image 4.0", "1080P 正片 · 8 秒 · 约 ¥12.00", "标准 · 无贴图 · 约 ¥0.70",
                     "1K · 约 ¥0.25", "720P · 2 秒 · 约 ¥1.20"):
            self.assertIn(text, output.getvalue())

    async def test_media_no_submission_without_valid_confirmation(self):
        self.tools.update(media_tools.generation_tools())
        with patch.dict(os.environ, DASHSCOPE_API_KEY="offline"), patch.object(media_tools, "AsyncClient") as client:
            for name in ("generate_image", "generate_video", "generate_3d"):
                self.assertIn("未确认", await self.call(name, prompt="豆荚"))
            choose = AsyncMock()
            self.tools.update(media_tools.generation_tools(choose_media=choose))
            self.assertIn("1024", await self.call("generate_3d", prompt="豆" * 1025))
            self.assertIn("时长", await self.call("generate_video", prompt="豆荚", duration=1))
            self.assertIn("描述", await self.call("generate_image", prompt=" "))
            choose.assert_not_awaited()
            client.assert_not_called()

    def test_tripo_geometry_texture_prices_and_parameters(self):
        offer = media_tools.tripo_offer()
        option, = offer.models
        self.assertEqual(option.geometry, {"标准": 70, "Ultra": 210})
        self.assertEqual(option.textures, {"无贴图": 0, "2K 贴图": 70, "4K 贴图": 140, "8K 贴图": 210})
        for geometry, base in option.geometry.items():
            for texture, extra in option.textures.items():
                result = offer.select(f"{geometry} · {texture}")
                self.assertIn(f"¥{(base + extra)/100:.2f}", result.summary)
                quality = {"2K 贴图": "standard", "4K 贴图": "detailed", "8K 贴图": "extreme"}.get(texture)
                params = dict(geometry_quality="standard" if geometry == "标准" else "ultra",
                              texture=bool(quality), pbr=bool(quality))
                if quality:
                    params["texture_quality"] = quality
                self.assertEqual(result.parameters, params)
        for invalid in ("Ultra", "标准 · 1K 贴图", "无贴图"):
            with self.assertRaises(ValueError):
                offer.select(invalid)

    async def test_tripo_untextured_download_survives_missing_preview(self):
        glb = struct.pack("<4sIII4s", b"glTF", 2, 48, 28, b"JSON") + b'{"asset":{"version":"2.0"}} '
        selection = media_tools.tripo_offer().select("标准 · 无贴图")
        downloads = []

        def respond(request):
            downloads.append(request.url.path)
            if request.url.path == "/expired":
                return httpx.Response(403)
            return httpx.Response(200, content=glb if request.url.path == "/model" else b"invalid")

        root = "https://openapi.cdn.tripo3d.com"
        async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
            for field, preview in (("base_model_url", root + "/expired"), ("model_url", "https://bad:port/")):
                result = await media_tools._save_result(client, self.root, media_tools.TRIPO_MODEL, {
                    "results": [{field: root + "/model", "rendered_image_url": preview}],
                }, selection)
                self.assertNotIn("preview", result)
                self.assertEqual((self.root / result["file"]).read_bytes(), glb)
            for url in (root + "/broken", "https://tripo3d.com.example.org/file"):
                with self.assertRaises(media_tools.GenerationError):
                    await media_tools._save(client, self.root, media_tools.TRIPO_MODEL, url)
        self.assertEqual(downloads, ["/model", "/expired", "/model", "/broken"])
        self.assertEqual(len(list(self.root.iterdir())), 2)

    async def test_welcome_and_tools_stay_offline(self):
        output = StringIO()
        console = bot02.Console(file=output, width=80, height=24, color_system=None)
        with (
            patch.object(sys, "argv", ["bot02.py", "--workspace", str(self.root)]),
            patch.object(bot02, "client", AsyncMock()),
            patch.object(bot02, "Console", return_value=console),
            patch.object(console, "input", side_effect=["/help", "/tools", "/clear", "/quit"]),
            patch.object(mcp_servers, "open_mcp_servers") as connect,
            patch.object(Runner, "run", AsyncMock()) as run,
        ):
            await bot02.main()
        connect.assert_not_called()
        run.assert_not_awaited()
        screen = output.getvalue()
        self.assertEqual(screen.count("/quit"), 1)
        self.assertEqual(screen.count("已连接 0/3"), 1)
        self.assertEqual(screen.count("5 个自定义工具  ·  3 个 MCP 服务"), 2)
        self.assertIn("自定义工具 · 5 个", screen)
        custom, operations = screen.split("本地操作")
        for name in ("get_current_time", "generate_image", "generate_video", "generate_3d", "convert_live_photo"):
            self.assertIn(name, custom)
            self.assertNotIn(name, operations)
        for tool in CORE_TOOLS:
            self.assertIn(tool.name, operations)
        self.assertIn("MCP 工具 · 11 个", screen)
        for command in ("/help", "/tools", "/model", "/effort", "/mode", "/image", "/clear", "/quit"):
            self.assertIn(command, screen)
        for name in LOCAL_TOOLS:
            self.assertIn(name, screen)
        for tools in mcp_servers.ALLOWED_TOOLS.values():
            for name in tools:
                self.assertIn(name, screen)
        # 问答模式下会改动环境的分类只做标注，不提供给模型。
        self.assertEqual(screen.count("（仅 Full Access）"), 4)

        output = StringIO()
        console = bot02.Console(file=output, width=40, height=24, color_system=None)
        bot02.show_tools(console, {"exa"}, "full")
        self.assertIn("已连接 1/3", output.getvalue())
        self.assertIn("Exa · 2 个 · ● 已连接", output.getvalue())
        self.assertIn("高德地图 · 5 个 · ○ 按需连接", output.getvalue())
        self.assertNotIn("仅 Full Access", output.getvalue())

    async def test_interactive_scrollback(self):
        output = StringIO()
        console = bot02.Console(file=output, force_terminal=True, width=80, height=24)
        session = Mock(prompt_async=AsyncMock(side_effect=["/tools", "/help", "/quit"]))
        with (
            patch.dict(os.environ, TERM="xterm-256color"),
            patch.object(sys, "argv", ["bot02.py", "--workspace", str(self.root), "--avatar", "text"]),
            patch.object(sys.stdin, "isatty", return_value=True),
            patch.object(bot02, "client", AsyncMock()),
            patch.object(bot02, "Console", return_value=console),
            patch.object(bot02, "command_session", return_value=session),
        ):
            await bot02.main()
        screen = output.getvalue()
        self.assertIn("Soybean agent", screen)
        self.assertIn("maps_weather", screen)
        self.assertIn("/quit", screen)
        self.assertNotIn("\x1b[?1049", screen)
        self.assertNotIn("\x1b[3J", screen)

    def test_compact_welcome(self):
        for width in (32, 40, 52, 64, 80, 110):
            output = StringIO()
            console = bot02.Console(file=output, width=width, height=24, color_system=None)
            bot02.show_welcome(console, "qwen4-35b-a3b", "xhigh", Path.home() / "project", mode="full")
            screen = output.getvalue()
            self.assertEqual(len(screen.splitlines()), 8)
            for line, label in zip(screen.splitlines()[1:-1], ("模型", "推理", "权限", "目录", "资源", "命令")):
                prefix, value = line.split(label, 1)
                self.assertEqual(cell_len(prefix), 16 if width >= 40 else 2)
                self.assertRegex(value, r"^  \S")
            self.assertLessEqual(max(map(cell_len, screen.splitlines())), min(width, 60))
            for label in ("~/project", "Qwen4-35B-A3B", "xhigh", "Full Access", "/help", "/tools"):
                self.assertIn(label, screen)
            for label in ("欢迎回来", "账号权限", "按需加载", "已连接", "/effort", "千问平台"):
                self.assertNotIn(label, screen)
            output = StringIO()
            console = bot02.Console(file=output, width=width, height=24, color_system=None)
            bot02.show_welcome(console, "deepseek-v4.1-flash-1214", "max", Path.home())
            self.assertIn("DeepSeek-V4.1-Flash", output.getvalue())
            self.assertNotIn("-1214", output.getvalue())

    async def test_image_notice(self):
        for message in ({"role": "user", "content": [{"type": "input_image"}]},
                        {"type": "function_call_output", "output": [{"type": "input_image"}]}):
            hooks = bot02.ToolLog()
            data = CallModelData(ModelInputData(input=[message], instructions=None), agent, self.root)
            items = forward_tool_images(data).input
            with redirect_stdout(StringIO()) as output:
                await hooks.on_llm_start(None, agent, None, [{"role": "user", "content": "hi"}])
                self.assertEqual(output.getvalue(), "")
                await hooks.on_llm_start(None, agent, None, items)
                await hooks.on_llm_start(None, agent, None, items)
            self.assertEqual(output.getvalue().count("图片将发送至千问平台"), 1)

    def test_avatar_modes(self):
        def render(mode, tty=True, width=80, height=24):
            output = StringIO()
            console = bot02.Console(file=output, width=width, height=height, force_terminal=tty,
                                    color_system="truecolor", no_color=False)
            bot02.show_welcome(console, "glm-5.4", "high", self.root, avatar=mode)
            return output.getvalue()

        with patch.dict(os.environ, {"TERM_PROGRAM": "ghostty", "TERM": "xterm-ghostty", "TMUX": "", "STY": ""}):
            ghostty = render("auto")
            self.assertIn("a=T,f=100,c=12,r=6,C=1", ghostty)
            self.assertNotIn("\x1b_G", render("text"))
            parts = re.findall(r"\x1b_G[^;]*m=(\d);([^\x1b]+)\x1b\\", ghostty)
            self.assertTrue(parts)
            self.assertEqual([m for m, _ in parts], ["1"] * (len(parts) - 1) + ["0"])
            self.assertTrue(all(len(part) <= 4096 for _, part in parts))
            png = base64.b64decode("".join(part for _, part in parts), validate=True)
            self.assertEqual(png, welcome.SOYBEAN.read_bytes())
            self.assertNotIn("\x1b_G", render("image", tty=False))
            for width, height in [(72, 20), (80, 24), (100, 32), (64, 30)]:
                text = Text.from_ansi(render("text", width=width, height=height)).plain
                self.assertIn("▀", text)
                self.assertLessEqual(max(map(cell_len, text.splitlines())), width)
            with patch.dict(os.environ, {"TERM_PROGRAM": "vscode", "TERM": "xterm-256color"}):
                screen = render("auto")
                self.assertEqual(screen, render("text"))
                self.assertEqual(render("image"), ghostty)
                plain = Text.from_ansi(screen).plain
                self.assertIn("▀", plain)
                image_lines = Text.from_ansi(ghostty.split("\x1b7")[0]).plain.splitlines()
                self.assertEqual(len(plain.splitlines()), 8)
                self.assertEqual([line[16:] for line in plain.splitlines()],
                                 [line[16:] for line in image_lines])
                self.assertLessEqual(max(map(cell_len, plain.splitlines())), 80)
            with patch.dict(os.environ, {"TERM_PROGRAM": "Apple_Terminal", "TERM": "xterm-256color"}):
                self.assertEqual(render("auto"), render("text"))
            with patch.dict(os.environ, {"TMUX": "test"}):
                self.assertEqual(render("auto"), render("text"))

    def test_avatar_uses_source_pixels(self):
        # 核对 12×6 字符画中双眼、嘴和两侧腮红在原图上的取样点。
        art = welcome._avatar(True)
        console = bot02.Console(color_system="truecolor")
        with Image.open(welcome.SOYBEAN) as image:
            for x, y, sx, sy in [(4, 6, 75, 105), (7, 6, 118, 105), (5, 7, 89, 121),
                                 (6, 7, 104, 121), (3, 7, 61, 121), (8, 7, 132, 121)]:
                style = art.get_style_at_offset(console, (y // 2) * 13 + x)
                color = style.bgcolor if y % 2 else style.color
                self.assertEqual(tuple(color.triplet), image.getpixel((sx, sy))[:3])

    def test_welcome_long_path(self):
        output = StringIO()
        console = bot02.Console(file=output, width=52, height=24, color_system=None)
        path = Path.home() / "很长的项目目录" / "soyAgent02" / "workspace"
        bot02.show_welcome(console, "qwen4-35b-a3b", "xhigh", path, mode="full")
        self.assertIn("目录  …/soyAgent02/workspace", output.getvalue())
        self.assertEqual(len(output.getvalue().splitlines()), 8)

    async def test_effort_persists_between_sessions(self):
        async def session(commands, *args):
            with (
                patch.object(sys, "argv", ["bot02.py", "--workspace", str(self.root), *args]),
                patch.object(bot02, "client", AsyncMock()),
                patch.object(bot02.Console, "input", side_effect=[*commands, "/quit"]),
                patch.object(bot02, "show_welcome") as welcome,
                redirect_stdout(StringIO()),
            ):
                await bot02.main()
            return welcome.call_args.args[1], welcome.call_args.args[2]

        qwen, deepseek = "qwen4-35b-a3b", "deepseek-v4.1-flash-1214"
        self.assertEqual(await session([]), (qwen, "high"))
        self.assertEqual(await session(["/effort xhigh"]), (qwen, "high"))
        self.assertEqual(await session([]), (qwen, "xhigh"))
        self.assertEqual(await session([], "--effort", "low"), (qwen, "low"))
        self.assertEqual(await session(["/effort default"]), (qwen, "low"))
        self.assertEqual(await session(["/model DeepSeek-V4.1-Flash"]), (qwen, "high"))
        self.assertEqual(await session(["/effort max"]), (deepseek, "high"))
        self.assertEqual(await session(["/effort xhigh", "/model Qwen4-35B-A3B"]), (deepseek, "max"))
        self.assertEqual(await session([]), (qwen, "high"))
        self.assertEqual(await session([], "--model", "DeepSeek-V4.1-Flash"), (deepseek, "max"))
        self.assertEqual(await session([], "--model", deepseek), (deepseek, "max"))
        self.assertEqual(await session([], "--model", qwen, "--effort", "off"), (qwen, "off"))
        self.assertEqual(await session([]), (qwen, "off"))

    async def test_mode_persists_between_sessions(self):
        async def session(commands, *args):
            with (
                patch.object(sys, "argv", ["bot02.py", "--workspace", str(self.root), *args]),
                patch.object(bot02, "client", AsyncMock()),
                patch.object(bot02.Console, "input", side_effect=[*commands, "/quit"]),
                patch.object(bot02, "show_welcome") as welcome,
                redirect_stdout(StringIO()),
            ):
                await bot02.main()
            return welcome.call_args.kwargs["mode"]

        self.assertEqual(await session([]), "qa")
        self.assertEqual(await session(["/mode full"]), "qa")
        self.assertEqual(await session([]), "full")
        self.assertEqual(await session(["/mode 未知"]), "full")
        self.assertEqual(await session([], "--mode", "qa"), "qa")

    def test_settings_preserve_other_models_and_invalid_files(self):
        file = bot02.SETTINGS_FILE
        file.write_text(json.dumps({"reasoning_effort": {"other": "low"}, "extra": 42}))
        bot02.save_effort("qwen4-35b-a3b", "high")
        data = json.loads(file.read_text())
        self.assertEqual(data["reasoning_effort"], {"other": "low", "qwen4-35b-a3b": "high"})
        self.assertEqual(data["extra"], 42)
        bot02.save_setting("mode", "full")
        self.assertEqual(json.loads(file.read_text())["mode"], "full")
        file.write_text("{")
        with redirect_stderr(StringIO()) as warnings:
            self.assertEqual(bot02.load_effort("qwen4-35b-a3b"), "high")
            bot02.save_effort("qwen4-35b-a3b", "xhigh")
            self.assertEqual(bot02.load_choice("model", bot02.MODELS, bot02.DEFAULT_MODEL), bot02.DEFAULT_MODEL)
            bot02.save_setting("model", "qwen4-35b-a3b")
        self.assertIn("settings.json", warnings.getvalue())
        self.assertEqual(file.read_text(), "{")

    def test_reasoning_effort(self):
        qwen, deepseek = "qwen4-35b-a3b", "deepseek-v4.1-flash-1214"
        self.assertEqual(bot02.MODELS, (qwen, deepseek))
        self.assertEqual(bot02.EFFORT_LEVELS, {
            qwen: ("off", "low", "high", "xhigh"),
            deepseek: ("low", "high", "max"),
        })
        for model, levels in bot02.EFFORT_LEVELS.items():
            for level in levels:
                config = make_run_config(model, level)
                expected = "none" if level == "off" else level
                self.assertEqual(config.model_settings.extra_body, {"reasoning_effort": expected})
                self.assertIs(config.call_model_input_filter, forward_tool_images)
        for model, level in ((qwen, "max"), (qwen, "default"), (deepseek, "xhigh"),
                             (deepseek, "off"), ("unknown", "high")):
            with self.assertRaises(ValueError):
                make_run_config(model, level)
        bot02.SETTINGS_FILE.write_text(json.dumps({"reasoning_effort": {qwen: "default", deepseek: "xhigh"}}))
        self.assertEqual(bot02.load_effort(qwen), "high")
        with redirect_stderr(StringIO()):
            self.assertEqual(bot02.load_effort(deepseek), "high")

    async def test_lazy_tools(self):
        opened = []

        @asynccontextmanager
        async def connect(*, only):
            opened.append(only)
            server = MCPServerStreamableHttp(
                params={"url": "https://example.invalid"},
                require_approval={"notion-create-pages": True, "notion-update-page": True},
            )
            server.list_tools = AsyncMock(return_value=[
                Tool(name=name, inputSchema={"type": "object", "properties": {}})
                for name in mcp_servers.ALLOWED_TOOLS[only]
            ])
            yield [server]

        with patch.object(mcp_servers, "open_mcp_servers", connect):
            async with mcp_servers.MCPPool() as pool:
                assistant = for_question(agent, pool, "full")
                self.assertEqual([t.name for t in assistant.tools], ["load_tools"])
                loader = assistant.tools[0]
                self.assertEqual(loader.params_json_schema["properties"]["group"]["enum"], list(GROUPS))
                for retired in ("未知分类", "计算", "当前天气"):
                    invalid = json.dumps({"group": retired})
                    ctx = ToolContext(context=self.root, tool_name="load_tools",
                                      tool_call_id="invalid", tool_arguments=invalid)
                    self.assertIn("未知工具分类", await loader.on_invoke_tool(ctx, invalid))
                self.assertEqual(assistant.tools, [loader])
                self.assertFalse(opened)
                seen = set()
                for group, (service, names) in GROUPS.items():
                    if service is None:
                        self.assertFalse(opened)
                    args = json.dumps({"group": group})
                    ctx = ToolContext(context=self.root, tool_name="load_tools",
                                      tool_call_id="test", tool_arguments=args)
                    await assistant.tools[0].on_invoke_tool(ctx, args)
                    visible = {t.name: t for t in assistant.tools}
                    self.assertTrue(set(names) <= visible.keys())
                    self.assertLessEqual(len(visible), MAX_ACTIVE + 1)
                    seen.update(names)
                self.assertEqual(opened, ["exa", "amap", "notion"])
                for name in ("notion-create-pages", "notion-update-page"):
                    self.assertIs(visible[name].needs_approval, True)
                expected = set(LOCAL_TOOLS)
                for allowed in mcp_servers.ALLOWED_TOOLS.values():
                    expected.update(allowed)
                self.assertEqual(seen, expected)
                self.assertEqual([t.name for t in for_question(agent, pool, "full").tools], ["load_tools"])

    async def test_qa_mode_hides_write_tools(self):
        opened = []

        @asynccontextmanager
        async def connect(*, only):
            opened.append(only)
            server = MCPServerStreamableHttp(params={"url": "https://example.invalid"})
            server.list_tools = AsyncMock(return_value=[
                Tool(name=name, inputSchema={"type": "object", "properties": {}})
                for name in mcp_servers.ALLOWED_TOOLS[only]
            ])
            yield [server]

        with patch.object(mcp_servers, "open_mcp_servers", connect):
            async with mcp_servers.MCPPool() as pool:
                assistant = for_question(agent, pool, "qa")
                loader = assistant.tools[0]
                allowed = [name for name in GROUPS if name not in WRITE_GROUPS]
                self.assertEqual(loader.params_json_schema["properties"]["group"]["enum"], allowed)
                self.assertIn("问答模式", assistant.instructions)
                self.assertFalse(opened)
                for group in WRITE_GROUPS:
                    args = json.dumps({"group": group})
                    ctx = ToolContext(context=self.root, tool_name="load_tools",
                                      tool_call_id="blocked", tool_arguments=args)
                    self.assertIn("未知工具分类", await loader.on_invoke_tool(ctx, args))
                    self.assertEqual(assistant.tools, [loader])
                # 只读分类照常可用，包括 Notion 的搜索与读取。
                args = json.dumps({"group": "Notion搜索与读取"})
                ctx = ToolContext(context=self.root, tool_name="load_tools",
                                  tool_call_id="read", tool_arguments=args)
                await loader.on_invoke_tool(ctx, args)
                self.assertEqual({t.name for t in assistant.tools}, {"load_tools", "notion-search", "notion-fetch"})
                self.assertEqual(opened, ["notion"])
                with self.assertRaises(ValueError):
                    for_question(agent, pool, "root")

    async def test_approval(self):
        self.assertEqual({t.name for t in CORE_TOOLS if t.needs_approval}, {"write", "edit", "bash"})
        config = RunConfig(tracing_disabled=True)

        async def interrupt(assistant):
            load = ResponseFunctionToolCall(
                type="function_call", name="load_tools", call_id="call_0",
                arguments=json.dumps({"group": "写入与编辑文件"}),
            )
            call = ResponseFunctionToolCall(
                type="function_call", name="write", call_id="call_1",
                arguments=json.dumps({"path": "approved.txt", "content": "ok"}),
            )
            end = ResponseOutputMessage(
                type="message", id="message_1", role="assistant", status="completed",
                content=[ResponseOutputText(type="output_text", text="done", annotations=[])],
            )
            replies = [ModelResponse(output=[v], usage=Usage(), response_id=None) for v in (load, call, end)]
            # 审批恢复后还会请求最终回复，模拟模型需覆盖两次 Runner.run。
            self.enterContext(patch.object(assistant.model, "get_response", AsyncMock(side_effect=replies)))
            return await Runner.run(assistant, "test", context=self.root, run_config=config)

        for answer in ("", "n", "y"):
            assistant = for_question(agent, AsyncMock(), "full")
            result = await interrupt(assistant)
            self.assertEqual(len(result.interruptions), 1)
            file = self.root / "approved.txt"
            self.assertFalse(file.exists())
            with patch("builtins.input", return_value=answer), redirect_stdout(StringIO()):
                state = confirm_actions(result)
            await Runner.run(assistant, state, run_config=config)
            self.assertEqual(file.exists(), answer == "y")

        # 完全控制模式直接放行，不再询问。
        file = self.root / "approved.txt"
        file.unlink(missing_ok=True)
        assistant = for_question(agent, AsyncMock(), "full")
        result = await interrupt(assistant)
        self.assertFalse(file.exists())
        with patch("builtins.input", side_effect=AssertionError("不应询问")) as ask, redirect_stdout(StringIO()):
            state = approve_actions(result)
        ask.assert_not_called()
        await Runner.run(assistant, state, run_config=config)
        self.assertTrue(file.exists())


if __name__ == "__main__":
    unittest.main()
