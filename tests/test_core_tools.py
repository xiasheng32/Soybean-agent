"""离线测试：只在临时目录中写入和执行命令，不调用模型或 MCP。"""

import asyncio
import json
import os
import re
import shlex
import shutil
import subprocess
import sys
import tempfile
import threading
import unittest
import zipfile
from contextlib import asynccontextmanager, redirect_stderr
from io import StringIO
from pathlib import Path
from unittest.mock import AsyncMock, patch

import httpx
from agents import (
    ModelBehaviorError, ModelResponse, RunConfig, RunContextWrapper, Runner, ToolErrorFormatterArgs, Usage,
    custom_span, trace,
)
from agents.mcp import MCPServerStreamableHttp
from agents.tool_context import ToolContext
from agents.run_config import CallModelData, ModelInputData
from openpyxl import Workbook
from PIL import Image
from mcp import Tool
from pptx import Presentation
from openai.types.responses import ResponseFunctionToolCall, ResponseOutputMessage, ResponseOutputText

if __name__ == "__main__":
    sys.dont_write_bytecode = True
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from soybuddy.agent import runtime as agent_runtime
from soybuddy.tools import core_tools
from soybuddy.media import media_prompts
from soybuddy.media import media_tools
from soybuddy.media import media_options
from soybuddy.agent.runtime import agent, make_run_config
from soybuddy.tools.core_tools import CORE_TOOLS
from soybuddy.tools.documents import extract_text
from soybuddy.integrations import mcp_servers
from soybuddy.tools.mentions import build_message
from soybuddy.agent.tool_loader import GROUPS, LOCAL_TOOLS, MAX_ACTIVE, WRITE_GROUPS, for_question
from soybuddy.agent.tool_calls import primary, summarize_result
from soybuddy.media.vision import forward_tool_images, user_message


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
        self.enterContext(patch.object(agent_runtime, "SETTINGS_FILE", self.root.parent / "settings.json"))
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
        for prompt in (str(image), shlex.quote(str(image)), str(image).replace(" ", "\\ "), image.as_uri()):
            content = user_message(prompt, self.root)["content"]
            self.assertEqual(content[1]["image_url"], output.image_url)
            self.assertEqual(content[0]["text"], "请描述这张图片，并识别其中的文字。")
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
            shutil.copyfile(Path(os.environ.get("SOY_TEST_FIXTURES", Path(__file__).parent / "fixtures")) / "photo.heic", photo)
            output = await self.call("read", path=name)
            self.assertTrue(output.image_url.startswith("data:image/jpeg;base64,"))
            for prompt in (name, f"看看 @{name}"):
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
        self.assertIn("超时必须", await self.call("bash", command="echo no", timeout=0))
        with patch("soybuddy.tools.core_tools._run", return_value=(0, "ok")) as run:
            self.assertEqual(await self.call("bash", command="echo ok", timeout=120), "退出码 0\nok")
            self.assertEqual(run.await_args.args[2], 60)
        output = await self.call("bash", command="python -c 'print(100000 * chr(65))'")
        self.assertIn("截断", output)
        self.assertLess(len(output), 17000)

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

    async def test_long_plain_text_continuation_and_shell_tail(self):
        lines = [str(i) + " 字" * 250 for i in range(100)]
        (self.root / "长文件.txt").write_text("\n".join(lines))
        first = await self.call("read", path="长文件.txt")
        message, _, _ = build_message("@长文件.txt", self.root)
        self.assertIn(first, message["content"])
        offset = int(re.search(r"offset=(\d+)", first)[1])
        self.assertEqual(first.splitlines()[:-1], lines[:offset-1])
        self.assertTrue((await self.call("read", path="长文件.txt", offset=offset)).startswith(lines[offset-1]))
        output = await self.call("bash", command="python -c 'print(80000 * chr(65))'; echo final-error; exit 7")
        self.assertIn("退出码 7", output)
        self.assertTrue(output.endswith("final-error\n"))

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

        # 旧命令不能触发文件读取。
        for prompt in ("/image", "/image 图.png", '/image "图.png" 识别'):
            message, attached, warnings = build_message(prompt, self.root)
            self.assertEqual((attached, warnings), ([], []))
            self.assertEqual(message, {"role": "user", "content": prompt})

    def test_media_prompt_verbatim_requirements(self):
        brief = '海报写「春分」；不要字幕。'
        plan = dict(detail="叶片微动", shot="低角度", sound="雨声")
        self.assertEqual(media_prompts.compose(brief, dict(as_is=True)), brief)
        self.assertEqual(media_prompts.compose(brief, plan), brief + "\n叶片微动\n低角度")
        with self.assertRaises(media_prompts.BriefError):
            media_prompts.compose(brief, {})
        for invalid in ({"ratio": "3:4", "refusal": "未生成"}, {"ratio": "3:4", "cancel": True},
                        {"ratio": "3:4", "question": "标题？"}, {"ratio": "3:4", "shot": []}):
            with self.assertRaises(media_prompts.BriefError):
                media_prompts.compose(brief, invalid, allow_original=True)

    async def test_session_image_generation(self):
        self.tools.update(media_tools.generation_tools(self.root, preset=dict(image="1K", ratio="16:9")))
        with (
            patch.dict(os.environ, ANT_LING_API_KEY="offline"),
            patch.object(media_tools, "AsyncClient"),
            patch.object(media_tools, "_generate", new_callable=AsyncMock) as generate,
            patch.object(media_tools, "_save_result", return_value={"file": "media"}),
        ):
            self.assertIn("media", str(await self.call("generate_image", prompt="水彩风格的豆荚")))
            self.assertEqual(generate.await_args.args[-1], "1280x720")
            self.assertEqual("水彩风格的豆荚", generate.await_args.args[-2])
            self.assertIn("不再重复生成", await self.call("generate_image", prompt="水彩风格的豆荚"))
            generate.assert_awaited_once()

    async def test_ming_missing_key_never_uses_deepseek_key(self):
        self.tools.update(media_tools.generation_tools(self.root))
        with patch.dict(os.environ, ANT_LING_API_KEY="", DEEPSEEK_API_KEY="chat-only"), \
                patch.object(media_tools, "AsyncClient") as client:
            self.assertIn("ANT_LING_API_KEY", await self.call("generate_image", prompt="豆荚 3:4"))
            client.assert_not_called()

    async def test_ming_retries_once_before_acceptance_with_same_payload(self):
        for error, delay in [(httpx.ConnectTimeout("timeout"), 1), (httpx.ConnectError("dns"), 1),
                             (httpx.Response(429, headers={"Retry-After": "3"}), 3), (httpx.Response(503), 2)]:
            client = AsyncMock()
            client.post.side_effect = [error, httpx.Response(200, json={"data": [{"b64_json": "YWJj"}]})]
            events = []
            director = media_prompts.MediaDirector(AsyncMock(), "deepseek-flash", progress=events.append)
            with patch.object(asyncio, "sleep", new_callable=AsyncMock) as wait:
                output = await media_tools._generate(client, "offline", "豆荚", "2048x2048", director=director)
            self.assertEqual(output, b"abc")
            wait.assert_awaited_once_with(delay)
            self.assertEqual(len(events), 1)
            self.assertEqual(client.post.await_count, 2)
            self.assertEqual(*client.post.await_args_list)

    async def test_ming_persistent_overload_and_stop_during_backoff(self):
        client = AsyncMock()
        client.post.return_value = httpx.Response(503, headers={"Retry-After": "0"})
        with self.assertRaises(media_tools.GenerationError):
            await media_tools._generate(client, "offline", "豆荚", "2048x2048")
        self.assertEqual(client.post.await_count, 2)
        client.reset_mock()
        gate = AsyncMock(side_effect=asyncio.CancelledError)
        director = media_prompts.MediaDirector(AsyncMock(), "deepseek-flash", before_submit=gate)
        with self.assertRaises(asyncio.CancelledError):
            await media_tools._generate(client, "offline", "豆荚", "2048x2048", director=director)
        client.post.assert_awaited_once()

    async def test_ming_edits_never_retry_as_text_only(self):
        client = AsyncMock()
        refs = ("data:image/png;base64,YWJj", "data:image/jpeg;base64,ZGVm")
        client.post.side_effect = [httpx.Response(429, headers={"Retry-After": "0"}), httpx.Response(400)]
        with self.assertRaisesRegex(media_tools.GenerationError, "HTTP 400"):
            await media_tools._generate(client, "test", "换背景", "1024x1024", references=refs)
        first, second = client.post.await_args_list
        self.assertEqual(first, second)
        self.assertEqual(first.args[0], media_tools.EDIT_ENDPOINT)
        self.assertNotIn("json", first.kwargs)
        self.assertEqual([file[1] for _, file in first.kwargs["files"]], [b"abc", b"def"])
        client.reset_mock()
        for invalid in ("https://example.invalid/photo.png", "file:///img.png", "data:image/png;base64,??"):
            with self.assertRaisesRegex(media_tools.GenerationError, "第 2 张参考图"):
                await media_tools._generate(client, "test", "换背景", "1024x1024", references=(refs[0], invalid))
        client.post.assert_not_awaited()
    async def test_media_ambiguous_or_permanent_errors_never_repeat_paid_submission(self):
        for error in (httpx.ReadTimeout("timeout"), httpx.WriteTimeout("timeout"),
                      httpx.Response(429, headers={"Retry-After": "120"}),
                      *(httpx.Response(status) for status in (400, 401, 402, 403, 428, 500, 502, 504))):
            client = AsyncMock()
            client.post.side_effect = [error]
            with self.assertRaises((media_tools.GenerationError, httpx.TimeoutException)):
                await media_tools._generate(client, "offline", "豆荚", "2048x2048")
            client.post.assert_awaited_once()

    async def test_ming_waf_block_page_is_not_reported_as_model_permission(self):
        page = b"<html><head><title>405</title></head><body>Sorry, your transaction is forbidden</body></html>"
        for status in (403, 405):
            client = AsyncMock()
            client.post.return_value = httpx.Response(status, headers={"content-type": "text/html"}, content=page)
            with self.assertRaises(media_tools.GenerationError) as caught:
                await media_tools._generate(client, "offline", "豆荚", "2048x2048")
            message = str(caught.exception)
            self.assertIn(f"HTTP {status}", message)
            self.assertIn("防火墙拦截", message)
            self.assertIn("切换网络或代理节点", message)
            self.assertNotIn("模型权限", message)
            client.post.assert_awaited_once()
        # 百灵 API 自己的 JSON 403 仍提示检查模型权限。
        client = AsyncMock()
        client.post.return_value = httpx.Response(403, headers={"content-type": "application/json"},
                                                  content=b'{"error":{"message":"forbidden"}}')
        with self.assertRaisesRegex(media_tools.GenerationError, "模型权限"):
            await media_tools._generate(client, "offline", "豆荚", "2048x2048")

    async def test_director_retries_invalid_plan_and_keeps_original_when_only_ratio_is_available(self):
        for bad in (ValueError("malformed JSON"), {}, {"detail": "逆光", "ratio": "auto"},
                    {"ratio": "2:3", "detail": "", "shot": ""}):
            director = media_prompts.MediaDirector(AsyncMock(), "deepseek-flash")
            director.plan = AsyncMock(side_effect=[bad, dict(ratio="3:4", detail="", shot="")])
            prompt, canvas = await director.enhance("大豆插画", media_options.prompt_selection("大豆插画"))
            self.assertEqual((prompt, canvas.size), ("大豆插画", "1824x2432"))
            self.assertEqual(director.plan.await_count, 2)
            self.assertIn("retry_hint", director.plan.await_args.args[0])

    async def test_director_only_retries_transient_api_errors(self):
        request = httpx.Request("POST", "https://example.invalid/")
        for status in (401, 503):
            error = media_prompts.APIStatusError("failure", response=httpx.Response(
                status, request=request, headers={"Retry-After": "0"}), body=None)
            director = media_prompts.MediaDirector(AsyncMock(), "deepseek-flash")
            director.plan = AsyncMock(side_effect=[error, dict(as_is=True, ratio="1:1")])
            if status == 401:
                with self.assertRaises(media_prompts.BriefError):
                    await director.enhance("豆荚", media_options.prompt_selection("豆荚"))
                director.plan.assert_awaited_once()
            else:
                result, _ = await director.enhance("豆荚", media_options.prompt_selection("豆荚"))
                self.assertEqual(result, "豆荚")
                self.assertEqual(director.plan.await_count, 2)

    def test_media_prompt_overrides(self):
        preset = dict(image="1K", ratio="16:9")
        canvas = media_options.prompt_selection("生成2k图，比例9：16", preset)
        self.assertEqual(canvas.resolve({"ratio": "1:1"}).size, "1440x2560")
        self.assertEqual(media_options.prompt_selection("海报 960×1280").ratio, "3:4")
        for brief in ("4K 图片", "8K 图片", "480P", "21:9", "0:0"):
            with self.assertRaises(ValueError):
                media_options.prompt_selection(brief)

    async def test_ming_clarification_can_override_canvas_settings(self):
        director = media_prompts.MediaDirector(AsyncMock(), "deepseek-flash", ask=AsyncMock(return_value="豆田 1K 3:4"))
        director.plan = AsyncMock(side_effect=[dict(question="画面主体是什么？"), dict(as_is=True, ratio="1:1")])
        original = media_options.prompt_selection("海报，标题为「08:30」")
        prompt, canvas = await director.enhance("海报，标题为「08:30」", original)
        self.assertIn("豆田 1K 3:4", prompt)
        self.assertEqual(canvas.size, "912x1216")
        self.assertEqual((original.resolution, original.ratio), ("2K", "auto"))

    def test_ming_auto_resolution(self):
        auto = media_options.prompt_selection("手机壁纸")
        self.assertEqual(auto.ratio, "auto")
        self.assertEqual(auto.resolve({"ratio": "9:16"}).size, "1440x2560")
        for invalid in ({}, {"ratio": "auto"}, {"ratio": "7:3"}, {"ratio": []}):
            with self.assertRaises(ValueError):
                auto.resolve(invalid)

    def test_ming_presets_and_supported_aspect_ratios(self):
        self.assertEqual(len(media_options.SIZES), 7)
        for resolution in ("1K", "2K"):
            for ratio in media_options.SIZES:
                preset = dict(image=resolution, ratio=ratio)
                canvas = media_options.prompt_selection("大豆", preset)
                w, h = map(int, canvas.size.split("x"))
                a, b = map(int, ratio.split(":"))
                self.assertEqual(w * b, h * a)
                self.assertEqual(max(w, h) >= 2048, resolution == "2K")
        for invalid in ({"image": []}, {"image": "8K"}, {"duration": 5}, {"video": "480P"},
                        {"style": "恶意输入"}, {"style": []}, {"ratio": "21:9"}):
            with self.assertRaises(ValueError):
                media_options.media_preset(media_options.DEFAULTS | invalid)

    async def test_media_no_submission_without_valid_prompt(self):
        self.tools.update(media_tools.generation_tools(self.root))
        with patch.dict(os.environ, ANT_LING_API_KEY="offline"), patch.object(media_tools, "AsyncClient") as client:
            self.assertIn("描述", await self.call("generate_image", prompt=" "))
            client.assert_not_called()

    def test_media_tools_only_expose_prompt(self):
        tools = media_tools.generation_tools()
        self.assertEqual(set(tools), {"generate_image"})
        for tool in tools.values():
            self.assertEqual(list(tool.params_json_schema["properties"]), ["prompt"])
            self.assertNotRegex(tool.description, r"¥|预估|张数")

    async def test_ming_rejects_invalid_images_and_external_urls(self):
        for entry in ({"url": "https://example.invalid/image.png"}, {"b64_json": "invalid!"}, {}):
            client = AsyncMock()
            client.post.return_value = httpx.Response(200, json={"data": [entry]})
            with self.assertRaises(media_tools.GenerationError):
                await media_tools._generate(client, "offline", "大豆", "1024x1024")
            client.get.assert_not_called()
        with self.assertRaises(media_tools.GenerationError):
            media_tools._save_result(self.root, media_options.prompt_selection("1:1"), b"not png")
        self.assertEqual(list(self.root.iterdir()), [])

    async def test_no_generation_outside_web_session(self):
        self.tools.update(media_tools.generation_tools())
        with patch.object(media_tools, "AsyncClient") as client:
            self.assertIn("缺少网页会话", await self.call("generate_image", prompt="豆荚"))
            client.assert_not_called()

    def test_reasoning_effort(self):
        self.assertEqual(str(agent_runtime.client.base_url).rstrip("/"), "https://api.deepseek.com")
        self.assertEqual(agent_runtime.MODELS, ("deepseek-flash", "deepseek-v4-pro"))
        for model in agent_runtime.MODELS:
            self.assertEqual(agent_runtime.EFFORT_LEVELS[model], ("off", "low", "high", "max"))
            for level in agent_runtime.EFFORT_LEVELS[model]:
                config = make_run_config(model, level)
                self.assertEqual(config.model_settings.reasoning.effort, "none" if level == "off" else level)
                self.assertIsNone(config.model_settings.context_management)
                self.assertFalse(config.model_settings.store)
        for name, level in ((model, "xhigh"), (model, "default"), ("qwen4-35b-a3b", "high"), ("unknown", "high")):
            with self.assertRaises(ValueError):
                make_run_config(name, level)
        agent_runtime.SETTINGS_FILE.write_text(json.dumps({"reasoning_effort": {model: "xhigh"}}))
        with redirect_stderr(StringIO()):
            self.assertEqual(agent_runtime.load_effort(model), "high")

    async def test_lazy_tools(self):
        opened = []

        @asynccontextmanager
        async def connect(*, only):
            opened.append(only)
            server = MCPServerStreamableHttp(
                params={"url": "https://example.invalid"},
            )
            server.list_tools = AsyncMock(return_value=[
                Tool(name=name, inputSchema={"type": "object", "properties": {}})
                for name in mcp_servers.ALLOWED_TOOLS[only]
            ])
            yield [server]

        with patch.dict(os.environ, TAVILY_API_KEY="tvly-test-key"), patch.object(mcp_servers, "open_mcp_servers", connect):
            async with mcp_servers.MCPPool() as pool:
                assistant = for_question(agent, pool, "full", emit=lambda event: None)
                pinned = {"load_tools", *(t.name for t in CORE_TOOLS)}
                self.assertEqual({t.name for t in assistant.tools}, pinned)
                loader = assistant.tools[0]
                lazy = [g for g, (service, names) in GROUPS.items()
                        if (not service or any(pool.settings.tool_enabled(service, n) for n in names)) and not set(names) <= pinned]
                self.assertEqual(loader.params_json_schema["properties"]["group"]["enum"], lazy)
                for retired in ("未知分类", "日期时间", "计算", "当前天气", "高德天气预报", "高德地点与周边", "高德驾车路线", "文生视频"):
                    invalid = json.dumps({"group": retired})
                    ctx = ToolContext(context=self.root, tool_name="load_tools",
                                      tool_call_id="invalid", tool_arguments=invalid)
                    self.assertIn("未知工具分类", await loader.on_invoke_tool(ctx, invalid))
                self.assertEqual({t.name for t in assistant.tools}, pinned)
                self.assertFalse(opened)
                seen = pinned - {"load_tools"}
                for group in lazy:
                    service, names = pool.settings.filter_groups(GROUPS)[group]
                    if service is None:
                        self.assertFalse(opened)
                    args = json.dumps({"group": group})
                    ctx = ToolContext(context=self.root, tool_name="load_tools",
                                      tool_call_id="test", tool_arguments=args)
                    await assistant.tools[0].on_invoke_tool(ctx, args)
                    visible = {t.name: t for t in assistant.tools}
                    self.assertTrue(set(names) <= visible.keys())
                    self.assertLessEqual(len(visible), MAX_ACTIVE + len(pinned))
                    seen.update(names)
                self.assertEqual(opened, ["exa"])
                expected = set(LOCAL_TOOLS) | {"show_table", "show_images"}
                for service in opened:
                    expected.update(mcp_servers.ALLOWED_TOOLS[service])
                self.assertEqual(seen, expected)
                self.assertEqual({t.name for t in for_question(agent, pool, "full").tools}, pinned)
                self.assertNotIn("get_current_time", seen)
                self.assertNotIn("generate_video", seen)
                self.assertTrue(pinned <= visible.keys())

    async def test_evicted_tool_returns_error_to_model(self):
        """工具被移出后模型误调时返回提示并继续，而不是抛错终止整轮。"""
        config = make_run_config(agent_runtime.DEFAULT_MODEL, "high")
        self.assertEqual(config.tool_not_found_behavior, "return_error_to_model")
        self.assertIs(config.tool_error_formatter, agent_runtime.tool_error_message)
        run_context = RunContextWrapper(context=None)
        missing = ToolErrorFormatterArgs(
            kind="tool_not_found", tool_type="function", tool_name="read",
            call_id="call_6", default_message="默认提示", run_context=run_context,
        )
        self.assertIn("load_tools", agent_runtime.tool_error_message(missing))
        failed = ToolErrorFormatterArgs(
            kind="tool_exception", tool_type="function", tool_name="read",
            call_id="call_6", default_message="默认提示", run_context=run_context,
        )
        # 其他错误沿用 SDK 默认文案。
        self.assertIsNone(agent_runtime.tool_error_message(failed))

        (self.root / "a.txt").write_text("hello")
        events = [("load_tools", {"group": group}) for group in (
            "浏览目录与读取文件或图片", "查找文件与搜索文本", "写入与编辑文件", "执行命令",
            "文生视频", "图片生成")] + [
            ("unknown_tool", {}),  # 过期或未知的工具不应终止整轮
            ("load_tools", {"group": "浏览目录与读取文件或图片"}),
            ("read", {"path": "a.txt"}),
        ]

        def replies():
            calls = [
                ResponseFunctionToolCall(
                    type="function_call", name=name, call_id=f"call_{index}", arguments=json.dumps(arguments)
                ) for index, (name, arguments) in enumerate(events)
            ]
            end = ResponseOutputMessage(
                type="message", id="message_1", role="assistant", status="completed",
                content=[ResponseOutputText(type="output_text", text="已读取", annotations=[])],
            )
            return [ModelResponse(output=[item], usage=Usage(), response_id=None) for item in (*calls, end)]

        async def run(run_config):
            assistant = for_question(agent, mcp_servers.MCPPool(), "full")
            with patch.object(assistant.model, "get_response", AsyncMock(side_effect=replies())) as model:
                result = await Runner.run(assistant, "读 a.txt", context=self.root, run_config=run_config)
            return result, model

        # 默认配置找不到 read 会直接抛错，正是截图中请求失败的来源。
        with self.assertRaises(ModelBehaviorError):
            await run(RunConfig(tracing_disabled=True))

        result, model = await run(config)
        self.assertEqual(result.final_output, "已读取")
        outputs = {
            item["call_id"]: item["output"]
            for item in model.await_args_list[-1].kwargs["input"] if item.get("type") == "function_call_output"
        }
        self.assertIn("未知工具分类", outputs["call_4"])
        self.assertIn("当前可调用", outputs["call_5"])
        self.assertNotIn("已移出", outputs["call_5"])
        self.assertIn("load_tools", outputs["call_6"])
        self.assertIn("已直接可用", outputs["call_7"])
        self.assertEqual(outputs["call_8"], "hello")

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

        with patch.dict(os.environ, TAVILY_API_KEY="tvly-test-key"), patch.object(mcp_servers, "open_mcp_servers", connect):
            async with mcp_servers.MCPPool() as pool:
                assistant = for_question(agent, pool, "qa")
                loader = assistant.tools[0]
                pinned = {"load_tools", "ls", "read", "find", "grep"}
                allowed = [name for name, (service, names) in GROUPS.items()
                           if (not service or any(pool.settings.tool_enabled(service, n) for n in names)) and name not in WRITE_GROUPS and name not in ("表格展示", "图片展示") and not set(names) <= pinned]
                self.assertEqual(loader.params_json_schema["properties"]["group"]["enum"], allowed)
                self.assertIn("问答模式", assistant.instructions)
                self.assertFalse(opened)
                for group in WRITE_GROUPS:
                    args = json.dumps({"group": group})
                    ctx = ToolContext(context=self.root, tool_name="load_tools",
                                      tool_call_id="blocked", tool_arguments=args)
                    self.assertIn("未知工具分类", await loader.on_invoke_tool(ctx, args))
                    self.assertEqual({t.name for t in assistant.tools}, pinned)
                args = json.dumps({"group": "Exa网页搜索与读取"})
                ctx = ToolContext(context=self.root, tool_name="load_tools",
                                  tool_call_id="read", tool_arguments=args)
                await loader.on_invoke_tool(ctx, args)
                self.assertEqual({t.name for t in assistant.tools}, pinned | {"web_search_exa", "web_fetch_exa"})
                self.assertEqual(opened, ["exa"])
                with self.assertRaises(ValueError):
                    for_question(agent, pool, "root")

    async def test_batch_read_overlaps_in_input_order(self):
        ready = threading.Barrier(4, timeout=3)

        def read_page(file, offset, limit, *, budget):
            ready.wait()
            return f"{file.name}:{offset}:{limit}"

        paths = ["d.txt", "c.txt", "a.txt", "b.txt"]
        with patch.object(core_tools, "document_page", read_page):
            result = json.loads(await self.call("read", path=paths, offset=2, limit=3))
        self.assertEqual(result, [{"path": p, "content": f"{p}:2:3"} for p in paths])

    async def test_batch_read_limits_redaction_and_partial_failure(self):
        for paths in ([], ["a"] * 5):
            self.assertIn("1 至 4", await self.call("read", path=paths))
        (self.root / "sample.txt").write_text("TOKEN=secret\n" + "x" * 5000)
        paths = ["sample.txt", "missing.txt", "photo.jpg", "not-a-file"]
        output = await self.call("read", path=paths)
        self.assertNotIn("secret", output)
        items = json.loads(output)
        self.assertIn("offset=2", items[0]["content"])
        self.assertTrue(all("error" in item for item in items[1:]))
        self.assertIn("单独", items[2]["error"])
        summary, failed = summarize_result(output, "read")
        self.assertTrue(failed)
        self.assertIn("1/4", summary)
        self.assertEqual(await self.call("read", path=paths[0], offset=2), "x" * 5000)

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

        assistant = for_question(agent, mcp_servers.MCPPool(), "full")
        result = await interrupt(assistant)
        self.assertEqual(len(result.interruptions), 1)
        file = self.root / "approved.txt"
        self.assertFalse(file.exists())
        state = result.to_state()
        state.approve(result.interruptions[0])
        await Runner.run(assistant, state, run_config=config)
        self.assertTrue(file.exists())


if __name__ == "__main__":
    unittest.main()
