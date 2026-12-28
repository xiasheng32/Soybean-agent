"""Web 入口的离线测试，模型仅使用本地模拟的 SSE 响应。"""
import asyncio
import base64
import importlib
import json
import os
import struct
import sys
import tempfile
import unittest
from io import BytesIO
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import httpx
from agents.mcp import MCPServerStreamableHttp
from mcp.types import CallToolResult, TextContent, Tool
from PIL import ExifTags, Image

# 导入入口文件时，Python 会在执行其模块代码前写入字节码。
sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
try:
    web = importlib.import_module("bot02-web")
finally:
    sys.path.pop(0)


def iphone_photo(fmt="MPO", *, live=True):
    """无个人信息的合成样本。主图为红色，MPO 辅图为蓝色，方向标签要求旋转 90 度。"""
    metadata = Image.Exif()
    metadata[ExifTags.Base.Make] = "Apple"
    metadata[ExifTags.Base.Model] = "iPhone"
    metadata[ExifTags.Base.Orientation] = 6
    metadata[ExifTags.IFD.GPSInfo] = {1: "N"}
    identifier = b"00000000-1111-2222-3333-444444444444\0"
    note = (b"Apple iOS\0\0\1MM" + struct.pack(">HHHIII", 1, 17 if live else 18, 2, len(identifier), 32, 0)
            + identifier)
    metadata[ExifTags.IFD.Exif] = {ExifTags.IFD.MakerNote: note}
    buffer = BytesIO()
    extra = dict(save_all=True, append_images=[Image.new("RGB", (40, 20), "blue")]) if fmt == "MPO" else {}
    Image.new("RGB", (2800, 1400), "red").save(buffer, fmt, exif=metadata, **extra)
    return base64.b64encode(buffer.getvalue()).decode()


class WebTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.object(web.skill_catalog, "ROOT", root / "shared-skills"))
        self.enterContext(patch.object(web.bot, "SETTINGS_FILE", root / "settings.json"))
        self.server = web.Web(root)
        self.local = await self.browser(True)
        self.lan = await self.browser(False)
        self.calls = []
        self.usage = []
        self.plans = []
        self.director_calls = []
        self.answers = []
        model = await self.enterAsyncContext(web.bot.AsyncOpenAI(
            api_key="test", max_retries=0,
            http_client=httpx.AsyncClient(transport=httpx.MockTransport(self.respond)),
        ))
        self.enterContext(patch.object(web.bot, "client", model))

    async def browser(self, local):
        host = "127.0.0.1" if local else "192.168.1.2"
        client = httpx.AsyncClient(
            base_url="http://127.0.0.1:8765",
            transport=httpx.ASGITransport(app=self.server.app, client=(host, 3000)),
            headers={"X-Soybean": self.server.local_key if local else self.server.lan_key},
        )
        return await self.enterAsyncContext(client)

    async def respond(self, request):
        self.assertEqual(request.url.path, "/v1/responses")
        body = json.loads(request.content)
        self.assertIs(body["store"], False)
        self.assertNotIn("messages", body)
        director = body.get("text", {}).get("format") == {"type": "json_object"}
        if director:
            self.director_calls.append(body)
            answer = json.dumps(self.plans.pop(0) if self.plans else {"as_is": True})
        else:
            self.calls.append(body)
            if getattr(self, "reject_compaction", False) and "context_management" in body:
                return httpx.Response(400, json={"error": {"message": "Unsupported parameter: context_management"}})
            answer = self.answers.pop(0)
        n = len(self.calls)
        if isinstance(answer, tuple):
            name, args = answer
            item = dict(type="function_call", name=name, arguments=json.dumps(args), status="completed",
                        id=f"fc_{n}", call_id=f"call_{n}")
        else:
            item = dict(type="message", role="assistant", status="completed", id=f"msg_{n}",
                        content=[dict(type="output_text", text=answer, annotations=[])])
        output = [item]
        if getattr(self, "native_compaction", False):
            output.insert(0, dict(type="compaction", id="cmp_example", encrypted_content="opaque-state"))
            self.native_compaction = False
        prompt, completion = self.usage.pop(0) if self.usage else (0, 0)
        response = dict(id=f"resp_{n}", object="response", created_at=1, model=body["model"], status="completed",
                        output=output, parallel_tool_calls=False, tool_choice="auto", tools=[],
                        usage=dict(input_tokens=prompt, input_tokens_details=dict(cached_tokens=0),
                                   output_tokens=completion, output_tokens_details=dict(reasoning_tokens=0),
                                   total_tokens=prompt + completion))
        if not body.get("stream"):
            return httpx.Response(200, json=response)
        events = [dict(type="response.created", response=dict(response, output=[], status="in_progress"))]
        if getattr(self, "stream_thought", False):
            events += [dict(type="response.reasoning_text.delta", item_id="r1", output_index=0,
                            content_index=0, delta="private payload") for _ in range(2)]
        for i, part in enumerate(output):
            if part["type"] == "message":
                events.append(dict(type="response.output_text.delta", delta=answer, content_index=0,
                                   output_index=i, item_id=part["id"], logprobs=[]))
            events.append(dict(type="response.output_item.done", item=part, output_index=i))
        events.append(dict(type="response.completed", response=response))
        data = "".join("data: " + json.dumps(dict(event, sequence_number=i)) + "\n\n" for i, event in enumerate(events))
        return httpx.Response(200, headers={"content-type": "text/event-stream"}, text=data)

    async def new(self, client):
        (await client.post("/api/index", json={})).raise_for_status()
        return (await client.post("/api/new", json={})).json()["id"]

    async def chat(self, client, chat, prompt, *, model="deepseek-v4.1-flash-1214", effort="high", **kwargs):
        response = await client.post("/chat", json=dict(
            chat=chat, prompt=prompt, model=model, effort=effort, **kwargs))
        response.raise_for_status()
        return [json.loads(line) for line in response.text.splitlines()]

    async def test_new_reuses_only_unnamed_empty_chats(self):
        original = await self.new(self.local)
        self.assertEqual(await self.new(self.local), original)
        self.answers = ["收到"]
        await self.chat(self.local, original, "新对话")
        empty = await self.new(self.local)
        self.assertNotEqual(empty, original)
        await self.local.post("/api/open", json={"chat": original})
        self.assertEqual(await self.new(self.local), empty)
        index = (await self.local.post("/api/index", json={})).json()
        self.assertEqual(index["selected"], empty)
        self.assertEqual(len(index["chats"]), 2)
        await self.local.post("/api/title", json={"chat": empty, "title": "我的笔记"})
        other = await self.new(self.local)
        self.assertNotIn(other, (original, empty))
        await self.local.post("/api/delete", json={"chat": other})
        self.assertNotIn(await self.new(self.local), (original, empty, other))

    async def test_concurrent_new_requests_share_one_empty_chat(self):
        await self.local.post("/api/index", json={})
        store = self.server.stores["local"]
        chats = await asyncio.gather(*(asyncio.to_thread(store.create) for _ in range(8)))
        self.assertEqual({chat["id"] for chat in chats}, {store.index()["selected"]})
        self.assertEqual(len(store.index()["chats"]), 1)

    async def test_clear_only_current_chat(self):
        other = await self.new(self.local)
        self.answers = ["保留这条回答", "待清空的回答", "全新上下文"]
        await self.chat(self.local, other, "其他对话")
        chat = await self.new(self.local)
        image = (web.ROOT / "docs/assets/soybean.png").read_bytes()
        events = await self.chat(self.local, chat, "先前的问题", images=[
            dict(name="soy.png", data=base64.b64encode(image).decode())])
        image_id = events[0]["user"]["blocks"][1]["id"]
        store = self.server.stores["local"]
        before = store.index()
        original = store.open(other, select=False)
        for key in (chat, other):
            folder = store.media_dir(key)
            folder.mkdir(parents=True)
            (folder / ("a" * 32 + ".png")).write_bytes(image)

        await self.new(self.lan)
        self.assertEqual((await self.lan.post("/api/clear", json={"chat": chat})).status_code, 404)
        self.assertEqual(len(store.open(chat)["messages"]), 2)
        (await self.local.post("/api/clear", json={"chat": chat})).raise_for_status()
        self.assertEqual(store.index(), before)
        self.assertEqual(store.open(chat)["messages"], [])
        self.assertEqual(store.open(other, select=False), original)
        self.assertEqual((await self.local.get(f"/images/{chat}/{image_id}")).status_code, 404)
        self.assertFalse(store.media_dir(chat).exists())
        self.assertTrue(store.media_dir(other).is_dir())
        self.assertEqual(len(self.calls), 2)
        self.assertNotEqual(await self.new(self.local), chat)
        await self.chat(self.local, chat, "新的问题")
        self.assertNotIn("待清空的回答", str(self.calls[-1]["input"]))
        self.assertEqual(store.open(chat)["chat"]["title"], "先前的问题")
        (await self.local.post("/api/title", json={"chat": chat, "title": "我的笔记"})).raise_for_status()
        (await self.local.post("/api/clear", json={"chat": chat})).raise_for_status()
        self.assertEqual(store.open(chat)["chat"]["title"], "我的笔记")

    async def test_lan_isolation(self):
        chat = await self.new(self.local)
        remote = await self.new(self.lan)
        index = (await self.lan.post("/api/index", json={})).json()
        self.assertEqual(list(index["modes"]), ["qa"])
        self.assertEqual([item["id"] for item in index["chats"]], [remote])
        self.assertEqual((await self.lan.post("/api/open", json={"chat": chat})).status_code, 404)
        self.assertEqual((await self.lan.post("/chat", json=dict(
            chat=remote, model="deepseek-v4.1-flash-1214", effort="high", mode="full", prompt="test"))).status_code, 403)
        self.answers = ["收到"]
        with patch.object(web, "build_message", side_effect=AssertionError):
            result = await self.chat(self.lan, remote, "@settings.json", web=False)
        self.assertEqual(result[-1]["type"], "done")
        groups = self.calls[0]["tools"][0]["parameters"]["properties"]["group"]["enum"]
        self.assertEqual(set(groups), web.LAN_GROUPS - {"Exa网页搜索与读取"})
        self.assertEqual(self.calls[0]["input"][-1]["content"], "@settings.json")

    async def test_lan_notion_only_loads_search_and_fetch(self):
        chat = await self.new(self.lan)
        server = MCPServerStreamableHttp(params={"url": "https://example.invalid"})
        server.list_tools = AsyncMock(return_value=[
            Tool(name=name, inputSchema={"type": "object", "properties": {}})
            for name in web.ALLOWED_TOOLS["notion"]
        ])
        server.call_tool = AsyncMock(return_value=CallToolResult(content=[TextContent(type="text", text="试验记录")]))
        self.answers = [
            ("load_tools", {"group": "Notion新建与编辑"}),
            ("load_tools", {"group": "Notion搜索与读取"}),
            ("notion-search", {}), ("notion-fetch", {}), "已读取。",
        ]
        with patch.object(web.MCPPool, "get", AsyncMock(return_value=server)) as connect:
            events = await self.chat(self.lan, chat, "请搜索并读取 Notion 试验记录")
        self.assertEqual(events[-1]["type"], "done", events)
        connect.assert_awaited_once_with("notion")
        self.assertIn("未知工具分类", str(self.calls[1]["input"][-1]["output"]))
        for call in self.calls[2:]:
            self.assertEqual({t["name"] for t in call["tools"]},
                             {"load_tools", "ask_clarification", "notion-search", "notion-fetch"})
        self.assertEqual(server.call_tool.await_count, 2)

    async def test_homepage_greeting_is_fixed(self):
        with patch.dict(os.environ, {"SOY_GREETING_NAME": "小林"}):
            for client in (self.local, self.lan):
                self.assertIn("今天想聊点什么？", (await client.get("/")).text)
                self.assertNotIn("greeting_name", (await client.post("/api/index", json={})).json())

    async def test_access_and_static_files(self):
        for path in ("/", "/web.js", "/pet.js", "/assets/soybean.png", "/assets/palette.css", "/chat.css", "/markdown-it.js",
                     "/citations.js", "/clarification.js", "/activity.js", "/toolbox.js", "/completions.js",
                     "/library.js"):
            self.assertEqual((await self.local.get(path)).status_code, 200)
        for path in ("/agent_runtime.py", "/settings.json", "/chat_store.py", "/starters.js", "/model-viewer.min.js", "/scene.min.js"):
            self.assertEqual((await self.local.get(path)).status_code, 404)
        for headers in ({"origin": "http://example.org"}, {"x-soybean": ""},
                        {"x-soybean": self.server.local_key, "x-forwarded-for": "127.0.0.1"}):
            self.assertEqual((await self.lan.post("/api/quit", headers=headers, json={})).status_code, 403)
        self.assertFalse(self.server.closing.is_set())

    async def test_local_and_lan_share_web_fonts(self):
        for name in ("JetBrainsMono", "NotoSansSC", "NotoSansSC-Latin"):
            path = f"/assets/{name}.woff2"
            local = await self.local.get(path)
            lan = await self.lan.get(path)
            for response in (local, lan):
                self.assertEqual(response.status_code, 200)
                self.assertEqual(response.headers["content-type"], "font/woff2")
                self.assertTrue(response.content.startswith(b"wOF2"))
            self.assertEqual(local.content, lan.content)

    async def test_workspace_completion(self):
        await self.new(self.lan)
        chat = await self.new(self.local)
        root = self.server.data / "workspace"
        sub = root / "田间 数据"
        sub.mkdir(parents=True)
        (sub / "记录 1.txt").write_text("试验田观测数据", encoding="utf-8")
        (root / "Test.py").touch()
        (root / "照片.png").touch()
        (root / ".hidden").touch()
        (root / "outside").symlink_to(root.parent, target_is_directory=True)
        with patch.object(web, "DEFAULT_WORKSPACE", root):
            self.assertEqual((await self.lan.post("/api/files", json={})).status_code, 403)
            for prefix in ("../", "田间 数据/../../", "/", "~/", "outside/"):
                self.assertEqual((await self.local.post("/api/files", json={"prefix": prefix})).status_code, 403)
            entries = (await self.local.post("/api/files", json={})).json()
            self.assertEqual([e["name"] for e in entries], ["田间 数据", "Test.py", "照片.png"])
            (root / "IMG.HEIC").touch()
            (root / "IMG.heif").touch()
            photos = await self.local.post("/api/files", json={"prefix": "IMG"})
            self.assertEqual([p["name"] for p in photos.json()], ["IMG.HEIC", "IMG.heif"])
            self.assertEqual((await self.local.post("/api/files", json={"prefix": "EST"})).json(), [entries[1]])
            files = (await self.local.post("/api/files", json={"prefix": "田间 数据/记"})).json()
            self.assertEqual(files, [{"name": "记录 1.txt", "folder": False}])
            self.assertEqual(self.calls, [])
            self.answers = ["已读取"]
            await self.chat(self.local, chat, '分析 @"田间 数据/记录 1.txt"')
            self.assertIn("试验田观测数据", self.calls[0]["input"][-1]["content"])

    async def test_tool_catalog_is_scoped_and_does_not_connect(self):
        with patch.object(web.MCPPool, "get", side_effect=AssertionError), \
                patch("mcp_servers.NotionStore.load") as load:
            local = (await self.local.post("/api/index", json={})).json()
            lan = (await self.lan.post("/api/index", json={})).json()
            self.assertEqual(local["modes"], {"qa": "问答模式", "full": "完全控制"})
            self.assertEqual(lan["modes"], {"qa": "问答模式"})
            self.assertEqual(set(local["mcp"]), {"exa", "notion"})
            self.assertEqual(set(lan["mcp"]), {"exa", "notion"})
            self.assertEqual(set(lan["mcp"]["notion"]["tools"]), {"notion-search", "notion-fetch"})
            self.assertEqual(sum(len(service["tools"]) for service in local["mcp"].values()), 6)
            self.assertEqual(len({t for names in local["tools"]["full"].values() for t in names}), 17)
            self.assertEqual(local["custom_tools"], ["generate_image", "generate_video", "convert_live_photo"])
            self.assertEqual(lan["custom_tools"], local["custom_tools"])
            lan_tools = {name for group in lan["tools"]["qa"].values() for name in group}
            self.assertEqual(lan_tools, set(lan["custom_tools"]) | {"show_table"} |
                             {name for service in lan["mcp"].values() for name in service["tools"]})
            for config in (local, lan):
                for groups in config["tools"].values():
                    names = {name for group in groups.values() for name in group}
                    self.assertFalse({"get_weather", "calculate", "get_current_time"} & names)
                    self.assertNotIn("generate_3d", names)
                    self.assertIn("show_table", names)
                    self.assertFalse(any(name.startswith("maps_") for name in names))
            self.assertNotIn("bash", str(lan["tools"]))
            with patch.dict(os.environ, {"AMAP_MAPS_API_KEY": "fake-private-key", "EXA_API_KEY": ""}):
                load.assert_not_called()
                load.return_value = SimpleNamespace(tokens=None)
                remote = await self.lan.post("/api/mcp", json={})
                self.assertEqual(remote.json(), {"exa": "optional", "notion": "unauthorized"})
                status = await self.local.post("/api/mcp", json={})
                self.assertEqual(status.json(), dict(remote.json(), online="局域网在线  1 人"))
                self.assertNotIn("fake-private-key", status.text)
            load.side_effect = RuntimeError("secret error")
            with patch.dict(os.environ, {"EXA_API_KEY": "secret"}):
                status = await self.local.post("/api/mcp", json={})
                self.assertEqual(status.json(), {"exa": "configured", "notion": "unknown", "online": "局域网在线  1 人"})
                self.assertNotIn("secret", status.text)
            self.server.jobs["test"] = SimpleNamespace(db=self.server.stores["local"],
                                                       pool=SimpleNamespace(servers={"exa": object()}))
            self.assertEqual((await self.local.post("/api/mcp", json={})).json()["exa"], "connected")
            self.assertNotEqual((await self.lan.post("/api/mcp", json={})).json()["exa"], "connected")
            self.server.jobs.clear()

    async def test_removed_model_falls_back_and_cannot_be_requested(self):
        old, qwen, deepseek = "qwen4-max", "qwen4-35b-a3b", "deepseek-v4.1-flash-1214"
        settings = {"model": qwen, "reasoning_effort": {qwen: "xhigh", deepseek: "default"}}
        with patch.object(web.bot, "_read_settings", return_value=settings), \
                patch("sys.stderr"):
            index = (await self.local.post("/api/index", json={})).json()
        self.assertEqual(index["models"], [
            dict(id=deepseek, label="DeepSeek-V4.1-Flash", efforts=["off", "low", "high", "max"], effort="high"),
        ])
        self.assertEqual(list(index["efforts"]), [deepseek])
        self.assertEqual(index["model"], deepseek)
        chat = (await self.local.post("/api/new", json={})).json()["id"]
        for model, effort in ((old, "high"), ("kimi-k3.1-pro", "high"), (qwen, "default"),
                              (qwen, "high"), (deepseek, "xhigh"), (deepseek, "default")):
            response = await self.local.post("/chat", json=dict(
                chat=chat, prompt="你好", model=model, effort=effort))
            self.assertEqual(response.status_code, 400)
        self.assertEqual(self.calls, [])

    async def test_responses_effort_on_wire(self):
        chat = await self.new(self.local)
        for model, levels in web.bot.EFFORT_LEVELS.items():
            for level in levels:
                self.answers = ["你好"]
                events = await self.chat(self.local, chat, "你好", model=model, effort=level)
                self.assertEqual(events[-1]["type"], "done", events)
                self.assertEqual(self.calls[-1]["model"], model)
                self.assertEqual(self.calls[-1]["reasoning"]["effort"], "none" if level == "off" else level)

    async def test_configuration_without_credentials(self):
        chat = await self.new(self.local)
        with patch.object(web.bot.client, "api_key", web.bot.MISSING_KEY):
            result = await self.local.post("/chat", json=dict(
                chat=chat, prompt="你好", model="deepseek-v4.1-flash-1214", effort="high"))
        self.assertEqual(result.status_code, 400)
        self.assertEqual(result.json()["error"], web.bot.KEY_HINT)
        self.assertEqual(self.calls, [])
        for path in ("/.env", "/.git/config", "/docs/index.html"):
            self.assertEqual((await self.local.get(path)).status_code, 404)

    async def test_notion_login_is_local_only(self):
        await self.new(self.local)
        await self.new(self.lan)
        with patch.object(web, "open_mcp_servers") as connect:
            self.assertEqual((await self.lan.post("/api/notion-login", json={})).status_code, 403)
            connect.assert_not_called()
            connect.return_value.__aenter__.return_value = [object()]
            self.assertEqual((await self.local.post("/api/notion-login", json={})).json(), {"ok": True})
            connect.assert_called_once_with(login_notion=True, only="notion")
            connect.return_value.__aenter__.return_value = []
            self.assertEqual((await self.local.post("/api/notion-login", json={})).status_code, 502)

    async def test_thinking_only_reports_live_phases_without_extra_calls(self):
        chat = await self.new(self.local)
        self.stream_thought = True
        self.answers = [("load_tools", {"group": "表格展示"}), "已核对。"]
        events = await self.chat(self.local, chat, "核对数据")
        self.assertEqual(events[-1]["type"], "done", events)
        self.assertEqual(len(self.calls), 2)
        self.assertNotIn("report_progress", str(self.calls))
        self.assertEqual(sum(e.get("phase") == "thinking" and e["type"] == "phase" for e in events), 2)
        saved = (await self.local.post("/api/open", json=dict(chat=chat))).json()["messages"][-1]
        self.assertEqual([b["type"] for b in saved["blocks"]], ["tool", "text"])
        self.assertNotIn("thinking_time", str(events))
        self.assertEqual(saved["blocks"][-1], dict(type="text", text="已核对。"))
        self.assertNotIn("private payload", str(events) + str(saved))
        self.answers = ["继续回答"]
        events = await self.chat(self.local, chat, "继续", effort="off")
        self.assertFalse(any(e.get("phase") == "thinking" for e in events))

    async def test_writing_boundary_and_partial_text_stream(self):
        message = SimpleNamespace(type="message", content=[
            SimpleNamespace(type="output_text", text="第一段"),
            SimpleNamespace(type="output_text", text="第二段"),
        ])

        async def events():
            for kind, fields in [
                ("reasoning_summary_text.delta", dict(delta="private payload")),
                ("output_item.added", dict(item=SimpleNamespace(type="function_call"))),
                ("output_item.added", dict(item=message)),
                ("output_text.delta", dict(content_index=0, delta="第")),
                ("output_text.done", dict(content_index=0, text="第一段")),
                ("output_item.done", dict(item=message)),
            ]:
                data = SimpleNamespace(type="response." + kind, output_index=1, **fields)
                yield SimpleNamespace(type="raw_response_event", data=data)

        result = SimpleNamespace(stream_events=events, final_output="第一段第二段", interruptions=[], is_complete=True)
        output = []
        await web.consume_stream(result, output.append, output.append)
        self.assertEqual(output, ["thinking", "preparing", "writing", "第", "一段", "第二段"])

    async def test_live_snapshot_uses_current_blocks_without_reading_history(self):
        chat = await self.new(self.local)
        ready = asyncio.Event()

        async def generate(job):
            job.write("我先核对文件。")
            job.phase("thinking")
            ready.set()
            await asyncio.Future()

        with patch.object(web.Reply, "generate", generate):
            stream = asyncio.create_task(self.chat(self.local, chat, "查资料"))
            await asyncio.wait_for(ready.wait(), 2)
            snapshot = (await self.local.post("/api/open", json=dict(chat=chat))).json()
            msg = snapshot["messages"][-1]
            self.assertEqual(msg["blocks"][0]["text"], "我先核对文件。")
            payload = dict(chat=chat, select=False, message=msg["id"])
            with patch.object(self.server.stores["local"], "open", side_effect=AssertionError("不应重读历史")):
                current = (await self.local.post("/api/open", json=payload)).json()
            self.assertNotIn("messages", current)
            self.assertEqual(current["message"]["blocks"], msg["blocks"])
            self.assertEqual(current["message"]["phase"], "thinking")
            stale = (await self.local.post("/api/open", json=dict(payload, message="old"))).json()
            self.assertEqual(stale["messages"][-1]["id"], msg["id"])
            for action in ("pause", "stop"):
                (await self.local.post("/api/control", json=dict(payload, action=action))).raise_for_status()
            events = await asyncio.wait_for(stream, 2)
            self.assertEqual(events[-1]["type"], "stopped")
            self.assertNotIn("thinking_time", str(events))
            saved = (await self.local.post("/api/open", json=payload)).json()
            self.assertEqual(saved["messages"][-1]["blocks"], msg["blocks"])

    async def test_overlapping_tool_checkpoints_and_disconnected_stream(self):
        chat = await self.new(self.local)
        db = self.server.stores["local"]
        job = web.Reply(db, db.begin(chat, "汇总文件"), web.bot.DEFAULT_MODEL, "high", "qa", True, True)
        read = SimpleNamespace(name="read")
        calls = [SimpleNamespace(tool_call_id=f"read_{i}", tool_arguments=json.dumps({"path": f"{i}.md"}))
                 for i in range(5)]
        await job.on_tool_start(calls[0], None, read)
        stream = job.events.stream()
        self.assertEqual(json.loads(await anext(stream))["web"]["name"], "read")
        await stream.aclose()
        with patch.object(db, "checkpoint", wraps=db.checkpoint) as save:
            job.saved = web.time.monotonic()
            for i, ctx in enumerate(calls[1:], 1):
                await job.on_tool_start(ctx, None, read)
                self.assertEqual(job.state["web"]["subject"], f"{i}.md")
            for ctx in calls[:-1]:
                await job.on_tool_end(ctx, None, read, "内容")
            await job.on_tool_end(calls[-1], None, read, "操作失败：文件不存在")
        self.assertEqual(save.call_count, 1)
        self.assertIsNone(job.state["web"])
        self.assertFalse(job.tools)
        self.assertIsNone(job.events.queue)
        blocks = db.open(chat)["messages"][-1]["blocks"]
        self.assertEqual(len(blocks), 5)
        self.assertTrue(blocks[-1]["failed"])

    async def test_streamed_tools_and_history(self):
        chat = await self.new(self.local)
        self.answers = [("load_tools", {"group": "表格展示"}),
                        ("show_table", dict(title="产量", columns=["千克"], rows=[["10"]])),
                        "产量为 **10 千克**。", "10 千克"]
        events = await self.chat(self.local, chat, "列出产量")
        self.assertEqual(events[-1]["type"], "done", events)
        logs = [e["label"] for e in events if e["type"] == "tool"]
        self.assertEqual(len(logs), 2)
        self.assertIn("show_table(产量)", logs[1])
        self.assertIn("已展示《产量》", logs[1])
        self.assertEqual(self.calls[0]["reasoning"]["effort"], "high")
        await self.chat(self.local, chat, "刚才的答案是什么？")
        self.assertIn("产量为 **10 千克**。", self.calls[-1]["input"][-2]["content"])
        saved = (await self.local.post("/api/open", json=dict(chat=chat))).json()
        self.assertEqual(len(saved["messages"]), 4)
        self.assertEqual(saved["messages"][1]["blocks"][0]["type"], "tool")

    async def test_queued_turns_run_in_order_with_their_settings_and_attachments(self):
        chat = await self.new(self.local)
        await self.new(self.lan)
        started, release = asyncio.Event(), asyncio.Event()
        seen = []

        async def generate(job):
            seen.append(job)
            if len(seen) == 1:
                started.set()
                await release.wait()
            job.emit(dict(type="text", text=f"回答{len(seen)}"))

        with patch.object(web.Reply, "generate", generate):
            stream = asyncio.create_task(self.chat(self.local, chat, "当前问题"))
            await asyncio.wait_for(started.wait(), 2)
            payload = dict(chat=chat, model=web.bot.DEFAULT_MODEL, effort="max", mode="full", prompt="排队一",
                           preset=dict(image="8K", video="1080P", duration=10))
            result = (await self.local.post("/api/enqueue", json=payload)).raise_for_status().json()
            first = result["waiting"][0]
            self.assertEqual((await self.lan.post("/api/enqueue", json=payload)).status_code, 403)
            self.assertEqual((await self.lan.post("/api/promote", json=dict(chat=chat, item=first["id"]))).status_code, 409)
            image = base64.b64encode((web.ROOT / "docs/assets/soybean.png").read_bytes()).decode()
            payload["preset"].update(image="2K", video="480P", duration=3)
            payload.update(prompt="排队二", effort="low", mode="qa", images=[dict(name="测试.png", data=image)])
            (await self.local.post("/api/enqueue", json=payload)).raise_for_status()
            opened = (await self.local.post("/api/open", json=dict(chat=chat))).json()
            self.assertEqual(len(opened["messages"]), 2)
            self.assertEqual([q["images"] for q in opened["chat"]["waiting"]], [0, 1])
            self.assertEqual(len(seen), 1)
            release.set()
            events = await asyncio.wait_for(stream, 3)
        self.assertEqual([e["more"] for e in events if e["type"] == "done"], [True, True, False])
        self.assertEqual([(j.effort, j.mode) for j in seen], [("high", "qa"), ("max", "full"), ("low", "qa")])
        self.assertEqual([j.preset for j in seen], [
            dict(image="4K", video="480P", duration=5), dict(image="8K", video="1080P", duration=10),
            dict(image="2K", video="480P", duration=3)])
        self.assertEqual([j.user["blocks"][0]["text"] for j in seen], ["当前问题", "排队一", "排队二"])
        self.assertEqual(seen[-1].user["blocks"][1]["type"], "image")
        self.assertIn("回答2", str(seen[-1].history))
        self.assertNotIn("排队二", str(seen[1].history))
        self.assertFalse(self.server.jobs)

    async def test_interrupt_stops_only_active_reply_and_preserves_the_queue(self):
        chat = await self.new(self.local)
        self.answers = [("ask_clarification", dict(question="测试？", options=[])), "优先回答", "普通回答"]
        stream = asyncio.create_task(self.chat(self.local, chat, "初始问题"))
        await self.pending_question(self.local, chat)
        payload = dict(chat=chat, model=web.bot.DEFAULT_MODEL, effort="high", prompt="普通")
        (await self.local.post("/api/enqueue", json=payload)).raise_for_status()
        (await self.local.post("/api/enqueue", json=dict(payload, prompt="优先", interrupt=True))).raise_for_status()
        events = await asyncio.wait_for(stream, 3)
        self.assertEqual([e["type"] for e in events if e["type"] in ("stopped", "done")],
                         ["stopped", "done", "done"])
        self.assertEqual([e["user"]["blocks"][0]["text"] for e in events if e["type"] == "start"],
                         ["初始问题", "优先", "普通"])
        self.assertIn("优先回答", str(self.calls[-1]["input"]))

    async def test_tools_stay_available_beyond_32_calls(self):
        chat = await self.new(self.local)
        self.answers = [("load_tools", {"group": "表格展示"})] + [
            ("show_table", dict(title=f"记录{i}", columns=["序号"], rows=[[str(i)]]))
            for i in range(41)
        ] + ["依据已有资料回答。", "下一轮正常"]
        events = await self.chat(self.local, chat, "逐一列出记录")
        self.assertEqual(events[-1]["type"], "done")
        self.assertEqual(len(self.calls), 43)
        self.assertTrue(all(call.get("tools") for call in self.calls))
        self.assertIn("已展示《记录40》", str(self.calls[-1]["input"]))
        self.assertEqual(events[-2]["text"], "依据已有资料回答。")
        await self.chat(self.local, chat, "继续")
        self.assertTrue(self.calls[-1].get("tools"))
        self.assertNotIn("本轮工具调用已结束", self.calls[-1]["instructions"])

    async def test_repeated_calls_do_not_disable_the_toolset(self):
        chat = await self.new(self.local)
        self.answers = [("load_tools", {"group": "表格展示"})] * 3 + ["停止重复。"]
        events = await self.chat(self.local, chat, "准备展示表格")
        self.assertEqual(events[-1]["type"], "done")
        self.assertTrue(self.calls[-1].get("tools"))

    async def test_only_successful_mcp_loads_are_reused(self):
        chat = await self.new(self.local)
        server = MCPServerStreamableHttp(params={"url": "https://example.invalid"})
        server.list_tools = AsyncMock(return_value=[
            Tool(name=name, inputSchema={"type": "object", "properties": {}})
            for name in ("web_search_exa", "web_fetch_exa")
        ])
        self.answers = [("load_tools", {"group": "Exa网页搜索与读取"})] * 3 + ["已加载。"]
        with patch.object(web.MCPPool, "get", AsyncMock(side_effect=[None, server])) as connect:
            events = await self.chat(self.local, chat, "加载搜索工具")
        self.assertEqual(events[-1]["type"], "done", events)
        self.assertEqual([e["failed"] for e in events if e["type"] == "tool"], [True, False, False])
        self.assertEqual(connect.await_count, 2)
        server.list_tools.assert_awaited_once()

    async def test_empty_skill_catalog(self):
        for client in (self.local, self.lan):
            data = (await client.post("/api/index", json={})).json()
            self.assertEqual(data["skills"], [])
            chat = await self.new(client)
            self.answers = ["收到"]
            await self.chat(client, chat, "你好")
            self.assertNotIn("load_skill", {tool["name"] for tool in self.calls[-1]["tools"]})

    async def test_skills_are_lazy_and_can_be_applied_explicitly(self):
        skill = web.skill_catalog.Skill("notes", "记录整理", "整理会议记录", "按议题提取负责人。")
        self.server.skills[True][skill.name] = skill
        chat = await self.new(self.local)
        data = (await self.local.post("/api/index", json={})).json()
        self.assertIn(skill.metadata(), data["skills"])
        self.assertNotIn(skill.body, str(data))
        self.assertEqual((await self.local.post("/api/skill", json={"name": skill.name})).json()["body"], skill.body)
        self.assertEqual((await self.local.post("/api/skill", json={"name": "../.env"})).status_code, 404)
        self.answers = [("load_skill", {"name": skill.name}), "会议记录", "第二份记录"]
        events = await self.chat(self.local, chat, "整理今天的会议")
        self.assertEqual(events[-1]["type"], "done")
        self.assertNotIn(skill.body, self.calls[0]["instructions"])
        self.assertIn(skill.body, self.calls[1]["input"][-1]["output"])
        events = await self.chat(self.local, chat, f"${skill.name} 整理会议记录")
        self.assertIn(skill.body, self.calls[-1]["instructions"])
        self.assertEqual([e["subject"] for e in events if e.get("name") == "load_skill"], [skill.title])

    async def test_custom_skill_scope_and_invalid_files(self):
        root = self.server.data / "skills"
        folder = root / "custom"
        folder.mkdir(parents=True)
        (folder / "SKILL.md").write_text("---\nname: custom\ndescription: 本机技能\n---\n本机说明")
        (root / "link").symlink_to(folder)
        (root / "broken").mkdir()
        (root / "broken/SKILL.md").write_text("---\nname: broken\ndescription: [\n---\n无效")
        self.server = web.Web(self.server.data)
        local, lan = await self.browser(True), await self.browser(False)
        for client, expected in [(local, 200), (lan, 404)]:
            data = (await client.post("/api/index", json={})).json()
            names = {s["name"] for s in data["skills"]}
            self.assertEqual("custom" in names, expected == 200)
            self.assertFalse(names & {"broken", "link"})
            self.assertEqual((await client.post("/api/skill", json={"name": "custom"})).status_code, expected)

    async def test_compaction_preserves_later_table_across_turns(self):
        chat = await self.new(self.local)
        self.native_compaction = True
        table = dict(title="产量", columns=["地块", "单产"], rows=[["东田", "518"]])
        self.answers = [("load_tools", {"group": "表格展示"}), ("show_table", table), "整理完毕。", "东田"]
        await self.chat(self.local, chat, "展示数据")
        await self.chat(self.local, chat, "哪个地块？")
        items = self.calls[-1]["input"]
        self.assertEqual(items[0]["type"], "compaction")
        self.assertIn("518", items[1]["content"])
        self.assertIn("整理完毕", items[1]["content"])

    async def test_server_compaction_carries_across_tools_and_persisted_turns(self):
        chat = await self.new(self.local)
        self.answers = [("load_tools", {"group": "表格展示"}), "第一轮结论", "已继续"]
        self.native_compaction = True
        events = await self.chat(self.local, chat, "需要压缩的历史")
        self.assertEqual(events[-1]["type"], "done", events)
        self.assertEqual(self.calls[0]["context_management"], [{"type": "compaction", "compact_threshold": 700000}])
        self.assertNotIn("opaque-state", str(events))
        saved = self.server.stores["local"].open(chat)
        self.assertNotIn("opaque-state", str(saved))
        self.assertEqual(len(saved["messages"]), 2)
        await self.chat(self.local, chat, "继续")
        for call in self.calls[1:]:
            self.assertEqual(call["input"][0]["type"], "compaction")
            self.assertEqual(call["input"][0]["encrypted_content"], "opaque-state")
            self.assertNotIn("需要压缩的历史", str(call["input"]))
        self.assertIn("第一轮结论", str(self.calls[-1]["input"]))
        self.assertEqual((await self.local.post("/api/compact", json=dict(chat=chat))).status_code, 404)
        store = self.server.stores["local"]
        store.clear(chat)
        with store.connection() as db:
            self.assertFalse(db.execute("SELECT 1 FROM chat_compaction").fetchall())

    async def test_unsupported_server_compaction_retries_only_responses_without_parameter(self):
        chat = await self.new(self.local)
        self.reject_compaction = True
        self.answers = [("load_tools", {"group": "表格展示"}), "完成"]
        events = await self.chat(self.local, chat, "准备展示表格")
        self.assertEqual(events[-1]["type"], "done", events)
        self.assertEqual(["context_management" in call for call in self.calls], [True, False, False])
        self.assertEqual(self.calls[0]["input"], self.calls[1]["input"])
        self.answers = ["第二轮回答"]
        await self.chat(self.local, chat, "继续")
        self.assertNotIn("context_management", self.calls[-1])

    async def test_context_uses_model_window_and_each_stream_usage(self):
        chat = await self.new(self.local)
        index = (await self.local.post("/api/index", json={})).json()
        self.assertEqual(index["context"]["limit"], 1_000_000)
        self.assertEqual(index["context"]["threshold"], 750_000)
        self.answers = ["首轮回答", ("load_tools", {"group": "表格展示"}), "完成"]
        self.usage = [(19000, 4), (56212, 25), (56662, 9)]
        await self.chat(self.local, chat, "甲" * 17_000)
        events = await self.chat(self.local, chat, "乙" * 37_000)
        self.assertTrue(all(call["stream"] for call in self.calls))
        measured = [e["context"]["used"] for e in events if e["type"] == "context" and e["context"].get("measured")]
        self.assertEqual(measured, [56237, 56671])
        self.assertIn("甲" * 17_000, str(self.calls[-1]["input"]))
        self.assertIn("乙" * 37_000, str(self.calls[-1]["input"]))
        self.assertGreater(events[-1]["context"]["used"], 32_000)
        self.assertFalse(events[-1]["context"]["compacted"])

    async def test_large_input_checks_responses_input_limit(self):
        chat = await self.new(self.local)
        for effort, size in (("high", 800_000), ("off", 800_000)):
            response = await self.local.post("/chat", json=dict(
                chat=chat, model=web.bot.DEFAULT_MODEL, effort=effort, prompt="豆" * (size + 1)))
            self.assertEqual(response.status_code, 400)
            self.assertIn(f"{size:,}", response.text)
        self.assertFalse(self.calls)

    async def test_auto_compaction_keeps_current_question_and_excludes_failed_turns(self):
        chat = await self.new(self.local)
        store = self.server.stores["local"]
        for status, question, decision in [("done", "不能进入摘要", "deny"), ("error", "出错问题", "allow")]:
            _, _, reply, _ = store.begin(chat, question)
            store.set_scope(chat, reply["id"], decision)
            store.checkpoint(chat, reply["id"], [dict(type="text", text="隐私内容")], status)
        self.answers = ["答复" + "乙" * 736_000, "好的", "收到"]
        await self.chat(self.local, chat, "最初要求" + "甲" * 11000)
        current = "请继续" + "新" * 4000
        events = await self.chat(self.local, chat, current)
        info = events[0]["chat"]["context"]
        self.assertTrue(info["compacted"])
        self.assertLess(info["used"], info["threshold"])
        self.assertEqual(self.calls[-1]["input"][-1]["content"], current)
        model_input = str(self.calls[-1]["input"])
        self.assertIn("最初要求", model_input)
        self.assertNotRegex(model_input, "不能进入摘要|出错问题|隐私内容|乙{2000}")
        self.assertEqual(len(store.open(chat)["messages"]), 8)
        self.assertFalse((await self.chat(self.local, chat, "继续"))[0]["chat"]["context"]["compacted"])

    async def test_long_answer_compacted_on_finish_and_image_omitted_only_from_summary(self):
        chat = await self.new(self.local)
        photo = (web.ROOT / "docs/assets/soybean.png").read_bytes()
        self.answers = ["说明" + "数" * 800_000 + "最终结论", "已知"]
        events = await self.chat(self.local, chat, "记录图片", images=[
            dict(name="soy.png", data=base64.b64encode(photo).decode())])
        self.assertEqual(events[-1]["type"], "done")
        self.assertTrue(events[-1]["context"]["compacted"])
        await self.chat(self.local, chat, "接着说")
        self.assertNotIn("base64", str(self.calls[-1]["input"]))
        self.assertIn("最终结论", str(self.calls[-1]["input"]))
        store = self.server.stores["local"]
        self.assertEqual(store.image(chat, events[0]["user"]["blocks"][1]["id"])[1], photo)
        self.assertEqual(len(store.open(chat)["messages"][1]["blocks"][0]["text"]), 800006)
        store.delete(chat)
        with store.connection() as db:
            self.assertFalse(db.execute("SELECT 1 FROM chat_memory").fetchall())

    async def test_tool_trimming_keeps_latest_response_and_source_numbers(self):
        from agents.run_config import ModelInputData
        chat = await self.new(self.local)
        db = self.server.stores["local"]
        job = web.Reply(db, db.begin(chat, "问题"), web.bot.DEFAULT_MODEL, "high", "qa", True, True)
        job.sources.calls["first"] = [dict(id=1, source="https://example.org")]
        items = [dict(role="user", content="问题"),
                 dict(type="function_call_output", call_id="first", output="首" + "文" * 800_000 + "尾"),
                 dict(type="function_call_output", call_id="second", output="最新资料")]
        model = job.model_input(SimpleNamespace(model_data=ModelInputData(input=items, instructions="")))
        self.assertTrue(job.state["context"]["compacted"])
        self.assertLess(job.state["context"]["used"], 3000)
        self.assertEqual(model.input[-1], items[-1])
        self.assertIn("【1】https://example.org", model.input[1]["output"])
        self.assertEqual(model.input[1]["call_id"], "first")
        self.assertEqual(len(items[1]["output"]), 800002)

    async def test_media_echo_split_across_chunks_and_old_history(self):
        chat = await self.new(self.local)
        db = self.server.stores["local"]
        job = web.Reply(db, db.begin(chat, "作图"), web.bot.DEFAULT_MODEL, "high", "qa", True, True)
        block = dict(type="media", file="1"*32 + ".png", scale="Kling Image 4 · 4K · 自动比例", model="Kling Image 4")
        job.emit(block)
        for c in "[已生成图片]\n" + block["scale"] + "\n\n叶片细节。":
            job.write(c)
        self.assertEqual(job.blocks, [block, dict(type="text", text="叶片细节。")])
        job.checkpoint("done")
        _, _, reply, _ = db.begin(chat, "旧记录")
        old = dict(block, scale="Qwen-Image-3.0 · 2K · 4:3")
        text = "[已生成图片]\n" + old["scale"] + "\n\n保留的说明。"
        db.checkpoint(chat, reply["id"], [old, dict(type="text", text=text)], "done")
        self.assertEqual(db.open(chat)["messages"][-1]["blocks"][-1]["text"], "保留的说明。")
        with db.connection() as conn:
            raw = conn.execute("SELECT blocks FROM messages WHERE id=?", (reply["id"],)).fetchone()[0]
            self.assertEqual(json.loads(raw)[-1]["text"], text)

    async def test_invalid_preset_rejected_before_model(self):
        chat = await self.new(self.local)
        data = dict(chat=chat, prompt="生成视频", model=web.bot.DEFAULT_MODEL, effort="high",
                    preset=dict(image="4K", video="720P", duration=40))
        self.assertEqual((await self.local.post("/chat", json=data)).status_code, 400)
        self.assertFalse(self.calls)

    async def test_generated_media_and_history(self):
        await self.check_generated_media(self.local, self.lan)

    async def test_lan_generated_media_and_history(self):
        other_lan = await self.browser(False)
        await self.check_generated_media(self.lan, self.local, other_lan)

    async def check_generated_media(self, client, *others):
        chat = await self.new(client)
        for other in others:
            await self.new(other)
        resolution = "1080P" if client is self.lan else "480P"
        brief = f"幼苗 {resolution} 9:16 11秒有声"
        image = (web.ROOT / "docs/assets/soybean.png").read_bytes()
        video = (web.ROOT / "tests/fixtures/clip.mp4").read_bytes()
        requests = []
        results = {
            "generation": {"submit_time": "2026-12-28 09:00:00.100", "scheduled_time": "2026-12-28 09:00:01.300",
                           "end_time": "2026-12-28 09:00:56.667", "choices": [{"message": {"content": [
                {"image": "https://p4-fdl.klingai.com/image?token=private"}]}}]},
            "video-synthesis": {"video_url": "https://v4-fdl.kechuangai.com/clip?token=private"},
        }

        def respond(request):
            requests.append(request)
            name = request.url.path.split("/")[-1]
            if request.method == "POST":
                return httpx.Response(200, json={"output": {"task_id": name, "task_status": "PENDING"}})
            if request.url.path.startswith("/api/v1/tasks/"):
                return httpx.Response(200, json={"output": {"task_status": "SUCCEEDED", **results[name]}})
            return httpx.Response(200, content={"image": image, "clip": video}[name])

        self.plans = [dict(detail="逆光下的绒毛", shot="低机位构图"), dict(detail="叶片向右轻摆", shot="缓慢推近", sound="风声")]
        self.answers = [
            ("load_tools", {"group": "文生图"}), ("generate_image", {"prompt": "大豆插画 3:4"}),
            ("load_tools", {"group": "文生视频"}),
            ("generate_video", {"prompt": brief}),
            "生成完成。", "收到。",
        ]
        with patch.dict(os.environ, DASHSCOPE_API_KEY="test-media-key"), \
                patch("media_tools.POLL_SECONDS", {"kling/kling-v4-image-generation": 0, "kling/kling-v4.5-preview-video-generation": 0}), \
                patch("media_tools.AsyncClient", side_effect=lambda **kw: httpx.AsyncClient(transport=httpx.MockTransport(respond))):
            stream = asyncio.create_task(self.chat(client, chat, "生成插画和视频", web=False))
            events = await asyncio.wait_for(stream, 3)
        self.assertEqual(events[-1]["type"], "done", events)
        media = [e for e in events if e["type"] == "media"]
        self.assertEqual([e["model"] for e in media], ["Kling Image 4", "Kling 4.5 Preview"], events)
        self.assertEqual([r.method for r in requests], ["POST", "GET", "GET"] * 2)
        submissions = [r for r in requests if r.method == "POST"]
        self.assertEqual([r.url.path.removeprefix("/api/v1/services/aigc/") for r in submissions],
                         ["image-generation/generation", "video-generation/video-synthesis"])
        payloads = [json.loads(r.content) for r in submissions]
        self.assertEqual([p["model"] for p in payloads], ["kling/kling-v4-image-generation", "kling/kling-v4.5-preview-video-generation"])
        self.assertEqual(len(self.director_calls), 2)
        for request, kind in zip(self.director_calls, ("Kling Image 4", "Kling 4.5 Preview")):
            self.assertIn(kind, request["instructions"])
            self.assertEqual(request["model"], web.bot.DEFAULT_MODEL)
            self.assertEqual(request["reasoning"]["effort"], "none")
            self.assertNotIn("tools", request)
            self.assertEqual(set(json.loads(request["input"])), {"brief", "model", "parameters"})
        image_prompt = "大豆插画 3:4\n逆光下的绒毛\n低机位构图"
        video_prompt = brief + "\n叶片向右轻摆\n缓慢推近" + "\n风声"
        self.assertEqual(payloads[0]["input"], {"messages": [{"role": "user", "content": [{"text": image_prompt}]}]})
        self.assertEqual(payloads[1]["input"], {"prompt": video_prompt})
        self.assertEqual([event["prompt"] for event in events if "prompt" in event], [image_prompt, video_prompt])
        self.assertEqual(payloads[0]["parameters"], dict(n=1, result_type="single", aspect_ratio="3:4", resolution="4k"))
        self.assertEqual(payloads[1]["parameters"], dict(duration=11, resolution=resolution.lower(), aspect_ratio="9:16"))
        for payload, director in zip(payloads, self.director_calls):
            self.assertEqual(json.loads(director["input"])["parameters"],
                             payload["parameters"])
            self.assertEqual(json.loads(director["input"])["model"], payload["model"])
        for request in requests:
            if request.method == "POST":
                self.assertEqual(request.headers["X-DashScope-Async"], "enable")
            if request.url.host == "cn-beijing.maas.qianwenaiapi.com":
                self.assertEqual(request.headers["Authorization"], "Bearer test-media-key")
            else:
                self.assertNotIn("Authorization", request.headers)
        self.assertNotIn("token=private", str(events) + str(self.calls))
        self.assertNotIn("test-media-key", str(events) + str(self.calls))
        saved = (await client.post("/api/open", json=dict(chat=chat))).json()["messages"][-1]
        self.assertEqual([b for b in saved["blocks"] if b["type"] == "media"], media)
        photo_times, clip_times = [b["timingsMs"] for b in saved["blocks"] if "timingsMs" in b]
        self.assertEqual((photo_times["queue"], photo_times["render"]), (1200, 55367))
        self.assertEqual(set(clip_times), {"prepare", "request", "save"})
        self.assertNotRegex(str(self.calls), "timingsMs|逆光下的绒毛|低机位构图|叶片向右轻摆")
        photo, clip = [f"/media/{chat}/{e['file']}" for e in media]
        self.assertEqual((await client.get(photo)).content, image)
        for path in (photo, clip):
            for other in others:
                self.assertEqual((await other.get(path)).status_code, 404)
            self.assertEqual((await client.get(path, headers={"sec-fetch-site": "cross-site"})).status_code, 403)
        part = await client.get(clip, headers={"Range": "bytes=4-11"})
        self.assertEqual(part.status_code, 206)
        self.assertEqual(part.content, video[4:12])
        await self.chat(client, chat, "谢谢")
        history = self.calls[-1]["input"][-2]["content"]
        self.assertNotRegex(str(events) + history, r"¥|估价|预估")
        self.assertNotRegex(history, r"\[已生成(图片|视频)\]")
        for label in ("图片已交付", "视频已交付", "4K · 3:4", f"{resolution} · 9:16 · 11 秒 · 有声"):
            self.assertIn(label, history)
        items = (await client.post("/api/library", json={})).json()
        self.assertEqual([item["file"] for item in items], [e["file"] for e in reversed(media)])
        self.assertEqual([item["title"] for item in items], [brief, "大豆插画 3:4"])
        for other in others:
            self.assertEqual((await other.post("/api/library", json={})).json(), [])
            denied = await other.post("/api/library-remove", json={"file": items[0]["file"]})
            self.assertEqual(denied.status_code, 404)
            self.assertEqual((await other.get("/library/" + items[0]["file"])).status_code, 404)
        await client.post("/api/delete", json=dict(chat=chat))
        for path in (photo, clip):
            self.assertEqual((await client.get(path)).status_code, 404)
        for file, content in [(items[0]["file"], video), (items[1]["file"], image)]:
            path = "/library/" + file
            self.assertEqual((await client.get(path)).content, content)
            self.assertEqual((await client.get(path, headers={"sec-fetch-site": "cross-site"})).status_code, 403)
        part = await client.get("/library/" + items[0]["file"], headers={"Range": "bytes=4-11"})
        self.assertEqual(part.content, video[4:12])
        (await client.post("/api/library-remove", json={"file": items[0]["file"]})).raise_for_status()
        self.assertEqual((await client.get("/library/" + items[0]["file"])).status_code, 404)
        self.assertEqual((await client.post("/api/library", json={})).json(), items[1:])

    async def test_import_existing_media_once_and_retain_across_clear_and_restart(self):
        chat = await self.new(self.local)
        store = self.server.stores["local"]
        folder = store.media_dir(chat)
        folder.mkdir(parents=True)
        keep, remove, missing = [n * 32 + ".png" for n in "abc"]
        for file in (keep, remove):
            (folder / file).write_bytes(b"existing")
        # Simulate the previous schema and messages, with one externally deleted file.
        with store.connection(True) as db:
            db.execute("DROP TABLE library")
            db.execute("DELETE FROM settings WHERE key='library_imported'")
        _, _, reply, _ = store.begin(chat, "旧对话")
        blocks = [dict(type="media", model="旧模型", file=f) for f in (keep, remove, missing)]
        store.checkpoint(chat, reply["id"], blocks, "done")
        store = web.Store(store.path)
        self.assertEqual({i["file"] for i in store.library()}, {keep, remove})
        store.remove_item(remove)
        self.assertTrue((folder / remove).is_file())
        store = web.Store(store.path)
        self.assertEqual([i["file"] for i in store.library()], [keep])
        store.clear(chat)
        self.assertFalse(folder.exists())
        self.assertEqual((await self.local.get("/library/" + keep)).content, b"existing")
        self.assertEqual((await self.local.get("/library/" + remove)).status_code, 404)

    async def test_removed_models_stay_out_of_history_and_library(self):
        chat = await self.new(self.local)
        store = self.server.stores["local"]
        name = "a" * 32 + ".glb"
        folder = store.media_dir(chat)
        folder.mkdir(parents=True)
        (folder / name).write_bytes(b"old")
        _, _, reply, _ = store.begin(chat, "旧版作品")
        text = dict(type="text", text="保留正文")
        blocks = [text, dict(type="media", file=name, model="旧模型")]
        store.checkpoint(chat, reply["id"], blocks)
        store.checkpoint(chat, reply["id"], blocks, "done")
        self.assertFalse((store.library_dir / name).exists())
        store.library_dir.mkdir(parents=True, exist_ok=True)
        (store.library_dir / name).write_bytes(b"old")
        with store.connection(True) as db:
            db.execute("INSERT INTO library(file,model,title,created) VALUES(?,?,?,0)", (name, "旧模型", "旧版作品"))
        self.assertEqual(store.open(chat)["messages"][-1]["blocks"], [text])
        self.assertEqual((await self.local.post("/api/library", json={})).json(), [])
        for url in (f"/media/{chat}/{name}", f"/library/{name}", f"/library/{name}?format=html"):
            self.assertEqual((await self.local.get(url)).status_code, 404)

    async def test_on_demand_table_direct_retry(self):
        chat = await self.new(self.local)
        table = dict(title="记录", columns=["编号", "结果"], rows=[["甲", "1"], ["乙", "2"]])
        self.answers = [("load_tools", {"group": "表格展示"}), ("show_table", dict(table, rows=[["错列"]])),
                        ("show_table", table),
                        "完成。", "收到"]
        events = await self.chat(self.local, chat, "请用表格展示")
        self.assertNotIn("show_table", {t["name"] for t in self.calls[0]["tools"]})
        self.assertIn("show_table", {t["name"] for t in self.calls[1]["tools"]})
        self.assertEqual([e for e in events if e["type"] == "table"], [dict(type="table", **table)], events)
        await self.chat(self.local, chat, "上一张表有几条？")
        self.assertIn("已展示表格", str(self.calls[-1]["input"]))

    async def test_media_failure_does_not_publish_files_or_resubmit(self):
        chat = await self.new(self.local)
        self.answers = [
            ("load_tools", {"group": "文生视频"}),
            ("generate_video", {"prompt": "晨光"}),
            ("generate_video", {"prompt": "晨光"}),
            "视频生成失败。",
        ]
        calls = []

        def denied(request):
            calls.append(request)
            return httpx.Response(403, json={"code": "AccessDenied", "message": "private server details"})

        with patch.dict(os.environ, DASHSCOPE_API_KEY="test-media-key"), \
                patch("media_tools.AsyncClient", side_effect=lambda **kw: httpx.AsyncClient(transport=httpx.MockTransport(denied))):
            stream = asyncio.create_task(self.chat(self.local, chat, "生成一段视频", mode="full"))
            events = await asyncio.wait_for(stream, 3)
        self.assertEqual([r.method for r in calls], ["POST"])
        self.assertEqual(json.loads(calls[0].content)["parameters"], dict(resolution="480p", duration=5))
        self.assertNotIn("private server details", str(events) + str(self.calls))
        self.assertFalse(any(e["type"] == "media" for e in events))
        failure = next(e for e in events if e["type"] == "tool" and e["name"] == "generate_video")
        self.assertTrue(failure["failed"])
        self.assertIn("AccessDenied", failure["label"])

    def test_activity_identifies_unsuccessful_operations(self):
        for name, text in [("bash", "退出码 124\n命令执行超时"), ("edit", "未修改。请读取原文。"),
                           ("read", "offset 和 limit 必须为正整数。")]:
            self.assertTrue(web.summarize_result(text, name)[1])
        self.assertFalse(web.summarize_result("退出码 0\n完成", "bash")[1])
        self.assertFalse(web.summarize_result("退出码 7\n手册", "read")[1])

    async def test_batch_read_one_tool_round(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        paths = [root / name for name in ("东区.txt", "西区.txt")]
        for n, path in enumerate(paths):
            path.write_text(f"产量{n}")
        self.answers = [("read", {"path": list(map(str, paths))}), "汇总完成"]
        events = await self.chat(self.local, await self.new(self.local), "比较两组记录")
        self.assertEqual(events[-1]["type"], "done")
        self.assertEqual(len(self.calls), 2)
        results = [i["output"] for i in self.calls[1]["input"] if i.get("type") == "function_call_output"]
        self.assertEqual(len(results), 1)
        self.assertEqual([r["content"] for r in json.loads(results[0])], ["产量0", "产量1"])
        tools = [e for e in events if e["type"] == "tool"]
        self.assertEqual([(t["name"], t["subject"], t["failed"]) for t in tools],
                         [("read", "东区.txt、西区.txt", False)])
        self.assertIn("已读取 2/2 个文件", tools[0]["label"])
        self.assertNotIn(str(root), tools[0]["label"])

    async def test_activity_subject_and_read_offset(self):
        chat = await self.new(self.local)
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        directory = root / ("long-folder-" * 7)
        directory.mkdir()
        path = directory / "期刊目录.txt"
        path.write_text("第一行\n第二行")
        self.answers = [("load_tools", {"group": "浏览目录与读取文件或图片"}),
                        ("read", {"path": str(path), "offset": 2, "limit": 1}), "读取完成"]
        events = await self.chat(self.local, chat, "查看目录")
        self.assertEqual(events[-1]["type"], "done")
        live = next(e["web"] for e in events if (e.get("web") or {}).get("name") == "read")
        tool = next(e for e in events if e.get("name") == "read")
        for item in (live, tool):
            self.assertEqual((item["subject"], item["offset"]), (path.name, 2))
        self.assertIn("第二行", tool["label"])
        saved = (await self.local.post("/api/open", json=dict(chat=chat))).json()["messages"]
        self.assertIn(tool, saved[-1]["blocks"])

    async def pending_question(self, client, chat, previous=None):
        async with asyncio.timeout(3):
            while True:
                messages = (await client.post("/api/open", json=dict(chat=chat))).json()["messages"]
                if messages and messages[-1].get("clarification") and messages[-1]["clarification"] != previous:
                    return messages[-1]
                if messages and messages[-1]["status"] != "streaming":
                    self.fail(messages[-1])
                await asyncio.sleep(0.01)

    async def test_kling_waits_for_missing_title_before_submission(self):
        chat = await self.new(self.local)
        question, title = "海报的标题是什么？", "春耕 2026 · 一粒种子"
        brief = "豆田海报，使用指定标题，禁止其他文字"
        self.answers = [("load_tools", {"group": "文生图"}), ("generate_image", {"prompt": brief}), "完成"]
        self.plans = [dict(question=question, options=[]), dict(detail="田垄延伸至远方", shot="上方为标题留白")]
        with patch.dict(os.environ, DASHSCOPE_API_KEY="test"), patch("media_tools.AsyncClient"), \
                patch("media_tools._generate", new_callable=AsyncMock) as generate, \
                patch("media_tools._save_result", new_callable=AsyncMock, return_value=dict(
                    file="a" * 32 + ".png", scale="海报", model="kling/kling-v4-image-generation")):
            stream = asyncio.create_task(self.chat(self.local, chat, "画海报"))
            msg = await self.pending_question(self.local, chat)
            self.assertEqual(msg["clarification"]["question"], question)
            generate.assert_not_awaited()
            payload = dict(chat=chat, message=msg["id"], action="clarify", id=msg["clarification"]["id"], answer=title)
            (await self.local.post("/api/control", json=payload)).raise_for_status()
            events = await asyncio.wait_for(stream, 3)
            generate.assert_awaited_once()
        self.assertEqual(events[-1]["type"], "done")
        self.assertEqual(len(self.director_calls), 2)
        parameters = json.loads(self.director_calls[-1]["input"])["parameters"]
        self.assertEqual(json.loads(self.director_calls[-1]["input"]),
                         dict(brief=brief, model="kling/kling-v4-image-generation", question=question, answer=title,
                              parameters=parameters))
        self.assertEqual(generate.await_args.args[-1], parameters)
        self.assertEqual(generate.await_args.args[-2], f"{brief}\n{title}\n田垄延伸至远方\n上方为标题留白")
        self.assertIn(dict(type="clarified", question=question, answer=title), events)

    async def test_cancelled_or_invalid_media_plans_never_submit(self):
        chat = await self.new(self.local)
        self.answers = [("load_tools", {"group": "文生视频"}), ("generate_video", {"prompt": "生成特写"}), "已取消",
                        ("load_tools", {"group": "文生图"}), ("generate_image", {"prompt": "豆苗"}), "未生成"]
        self.plans = [dict(question="特写要拍什么？", options=["叶片", "豆荚"]), {}]
        with patch.dict(os.environ, DASHSCOPE_API_KEY="test"), patch("media_tools.AsyncClient") as client:
            stream = asyncio.create_task(self.chat(self.local, chat, "拍一段特写视频"))
            msg = await self.pending_question(self.local, chat)
            self.assertEqual(msg["clarification"]["options"], ["叶片", "豆荚"])
            payload = dict(chat=chat, message=msg["id"], action="clarify", id=msg["clarification"]["id"], answer="取消")
            (await self.local.post("/api/control", json=payload)).raise_for_status()
            await asyncio.wait_for(stream, 3)
            self.assertIn("用户已取消生成", str(self.calls[-1]["input"]))
            stream = asyncio.create_task(self.chat(self.local, chat, "画一张豆苗插画"))
            await asyncio.sleep(0)  # 让第二轮先进入 streaming。
            await asyncio.wait_for(stream, 3)
            self.assertIn("未收到有效的创作描述", str(self.calls[-1]["input"]))
            client.assert_not_called()
        self.assertEqual(len(self.director_calls), 2)

    async def test_stopping_a_paused_prompt_rewrite_skips_media_submission(self):
        chat = await self.new(self.local)
        self.answers = [("load_tools", {"group": "文生视频"}), ("generate_video", {"prompt": "一片落叶"})]
        planning, finish = asyncio.Event(), asyncio.Event()

        async def plan(*args):
            planning.set()
            await finish.wait()
            return {"shot": "跟随落叶下移"}

        with patch.dict(os.environ, DASHSCOPE_API_KEY="test"), patch("media_tools.AsyncClient") as client, \
                patch.object(web.MediaDirector, "plan", plan):
            stream = asyncio.create_task(self.chat(self.local, chat, "生成落叶视频"))
            await asyncio.wait_for(planning.wait(), 3)
            msg = (await self.local.post("/api/open", json=dict(chat=chat))).json()["messages"][-1]
            payload = dict(chat=chat, message=msg["id"])
            (await self.local.post("/api/control", json=dict(payload, action="pause"))).raise_for_status()
            finish.set()
            await asyncio.sleep(0.02)
            self.assertFalse(stream.done())
            (await self.local.post("/api/control", json=dict(payload, action="stop"))).raise_for_status()
            self.assertEqual((await asyncio.wait_for(stream, 3))[-1]["type"], "stopped")
            client.assert_not_called()

    async def test_clarification_resumes_same_turn(self):
        chat = await self.new(self.local)
        await self.new(self.lan)
        question = "想侧重哪方面？"
        self.answers = [("load_tools", {"group": "表格展示"}),
                        ("ask_clarification", dict(question=question, options=[" 效率 ", "效率", "", "成本"])),
                        "按成本优化。", "成本"]
        stream = asyncio.create_task(self.chat(self.local, chat, "帮我优化一下", web=False))
        other = await self.browser(True)
        await other.post("/api/index", json={})
        msg = await self.pending_question(other, chat)
        pending = msg["clarification"]
        self.assertEqual((await other.post("/api/clear", json={"chat": chat})).status_code, 409)
        self.assertEqual((await other.post("/api/compact", json={"chat": chat})).status_code, 404)
        self.assertEqual(pending["options"], ["效率", "成本"])
        self.assertEqual(len(self.calls), 2)
        for call in self.calls:
            self.assertIn("ask_clarification", [t["name"] for t in call["tools"]])
        payload = dict(chat=chat, message=msg["id"], action="clarify", id=pending["id"], answer="成本\n每月预算 500")
        for client, changed, code in [(self.lan, {}, 409), (other, {"id": "wrong"}, 409),
                                      (other, {"answer": " "}, 400), (other, {"answer": "a"*4001}, 400)]:
            self.assertEqual((await client.post("/api/control", json=payload | changed)).status_code, code)
        self.assertFalse(stream.done())
        (await other.post("/api/control", json=payload)).raise_for_status()
        events = await asyncio.wait_for(stream, 3)
        self.assertEqual(events[-1]["type"], "done", events)
        self.assertEqual((await other.post("/api/control", json=payload)).status_code, 409)
        self.assertTrue(any(e.get("clarification") == pending for e in events))
        self.assertEqual(self.calls[-1]["input"][-1]["output"], payload["answer"])
        saved = (await self.local.post("/api/open", json=dict(chat=chat))).json()["messages"]
        self.assertEqual(len(saved), 2)
        self.assertIn(dict(type="clarified", question=question, answer=payload["answer"]), saved[1]["blocks"])
        await self.chat(self.local, chat, "我想优化什么？")
        self.assertIn(payload["answer"], self.calls[-1]["input"][-2]["content"])
        self.assertNotIn("ask_clarification", web.bot.agent.instructions)

    async def test_stop_while_waiting_for_free_text(self):
        chat = await self.new(self.lan)
        self.answers = [("ask_clarification", dict(question="哪个城市？", options=[]))]
        stream = asyncio.create_task(self.chat(self.lan, chat, "天气怎么样？"))
        msg = await self.pending_question(self.lan, chat)
        self.assertEqual(msg["clarification"]["options"], [])
        (await self.lan.post("/api/control", json=dict(chat=chat, message=msg["id"], action="stop"))).raise_for_status()
        self.assertEqual((await asyncio.wait_for(stream, 3))[-1]["type"], "stopped")
        self.assertEqual(len(self.calls), 1)
        self.assertFalse(self.server.jobs)

    async def test_exa_sources_stream_and_history(self):
        chat = await self.new(self.local)
        server = MCPServerStreamableHttp(params={"url": "https://example.invalid"})
        server.list_tools = AsyncMock(return_value=[
            Tool(name="web_search_exa", inputSchema={"type": "object", "properties": {"query": {"type": "string"}}})
        ])
        url = "https://www.example.org/paper"
        results = [{"url": url}, {"url": "https://test.example.cn", "title": "资料二"},
                   {"url": "javascript:void(0)"}, {"url": "https://user:pw@example.org"}]
        server.call_tool = AsyncMock(return_value=CallToolResult(content=[
            TextContent(type="text", text=f"Title: 资料一\nURL: {url}\nText: 正文 https://ignored.invalid"),
            TextContent(type="text", text=json.dumps({"results": results}, ensure_ascii=False)),
        ]))
        self.answers = [("load_tools", {"group": "Exa网页搜索与读取"}),
                        ("web_search_exa", {"query": "大豆"}), "[资料一](#source-1)。【1，2】", "资料二"]
        with patch.object(web.MCPPool, "get", AsyncMock(return_value=server)):
            events = await self.chat(self.local, chat, "查找相关资料")
        self.assertEqual(events[-1]["type"], "done", events)
        sources = next(e for e in events if e["type"] == "sources")
        search = next(e for e in events if e.get("name") == "web_search_exa")
        self.assertEqual(search["subject"], "大豆")
        self.assertEqual(search["sourceIds"], [1, 2])
        self.assertEqual(sources["items"], [dict(id=1, title="资料一", source=url),
                                           dict(id=2, title="资料二", source="https://test.example.cn")])
        self.assertIn("【1】" + url, str(self.calls[-1]["input"][-1]["output"]))
        saved = (await self.local.post("/api/open", json=dict(chat=chat))).json()["messages"]
        self.assertIn(sources, saved[-1]["blocks"])
        await self.chat(self.local, chat, "第二条是什么？")
        self.assertIn("【2】https://test.example.cn", self.calls[-1]["input"][-2]["content"])

    def test_source_index_reuses_numbers_for_fetched_pages(self):
        index = web.SourceIndex()
        url = "https://example.org/article"
        self.assertEqual(index.register("search", f"Title: 标题\nURL: {url}"),
                         [dict(id=1, source=url, title="标题")])
        self.assertEqual(index.register("fetch", "网页正文", json.dumps({"url": url})), [])
        self.assertEqual(index.calls["fetch"], index.calls["search"])
        self.assertFalse(index.register("invalid", [{"url": "file:///tmp/file"},
                                                    {"url": "https://user@host/"}, {"url": "https://[no"}]))
        next_page = "https://example.org/other"
        self.assertEqual(index.register("other", {"type": "text", "text": "正文"},
                                        json.dumps({"url": next_page})),
                         [dict(id=2, source=next_page, title="")])

    async def test_images_and_markdown(self):
        chat = await self.new(self.lan)
        image = (web.ROOT / "docs/assets/soybean.png").read_bytes()
        self.answers = ["图片里有一颗小豆芽。"]
        events = await self.chat(self.lan, chat, "分析图像", images=[
            dict(name="soy.png", data=base64.b64encode(image).decode())])
        self.assertEqual(events[-1]["type"], "done", events)
        self.assertEqual("".join(e["text"] for e in events if e["type"] == "text"), "图片里有一颗小豆芽。")
        self.assertEqual(self.calls[0]["input"][-1]["content"][0]["type"], "input_image")
        image_id = events[0]["user"]["blocks"][1]["id"]
        path = f"/images/{chat}/{image_id}"
        self.assertEqual((await self.lan.get(path)).content, image)
        self.assertEqual((await self.local.get(path)).status_code, 403)
        second = await self.browser(False)
        await self.new(second)
        self.assertEqual((await second.get(path)).status_code, 404)

    async def test_iphone_photo_preview_and_chat(self):
        raw = (web.ROOT / "tests/fixtures/photo.heic").read_bytes()
        for client, name in ((self.local, "田间.HEIC"), (self.lan, "IMG_001.heif")):
            chat = await self.new(client)
            images = [dict(name=name, data=base64.b64encode(raw).decode())]
            preview = await client.post("/api/image-preview", json=dict(images=images))
            self.assertEqual(preview.headers["content-type"], "image/jpeg")
            self.assertEqual(preview.headers["x-photo-kind"], "still")
            with Image.open(BytesIO(preview.content)) as image:
                self.assertEqual(image.format, "JPEG")
                self.assertEqual(image.size, (96, 128))
                self.assertFalse(image.getexif())
            self.assertEqual((await client.post("/api/open", json=dict(chat=chat))).json()["messages"], [])
            self.answers = ["已看图。"]
            events = await self.chat(client, chat, "", images=images)
            self.assertEqual(events[-1]["type"], "done", events)
            self.assertEqual(events[1]["name"], "convert_live_photo")
            self.assertFalse(events[1]["live"])
            block = events[0]["user"]["blocks"][0]
            self.assertEqual(block["name"], name)
            saved = await client.get(f"/images/{chat}/{block['id']}")
            self.assertEqual(saved.content, preview.content)
            self.assertEqual(saved.headers["content-type"], "image/jpeg")
            part = self.calls[-1]["input"][-1]["content"][0]
            self.assertEqual(part["image_url"], "data:image/jpeg;base64," + base64.b64encode(saved.content).decode())

    async def test_iphone_live_photo_safari_mpo(self):
        # Safari 将实况照片作为 .jpeg 发来，文件实际包含两幅图。不能按扩展名或帧数判定实况。
        upload = dict(name="IMG_0001.jpeg", data=iphone_photo())
        for client in (self.local, self.lan):
            chat = await self.new(client)
            self.answers = ["红色主图"]
            events = await self.chat(client, chat, "这是什么", images=[upload])
            self.assertEqual(events[-1]["type"], "done", events)
            self.assertEqual(events[1]["name"], "convert_live_photo")
            self.assertTrue(events[1]["live"])
            block = events[0]["user"]["blocks"][1]
            saved = await client.get(f"/images/{chat}/{block['id']}")
            with Image.open(BytesIO(saved.content)) as image:
                self.assertEqual((image.format, image.size), ("JPEG", (1280, 2560)))
                self.assertGreater(image.getpixel((0, 0))[0], 240)
                self.assertFalse(image.getexif())
            url = self.calls[-1]["input"][-1]["content"][0]["image_url"]
            self.assertEqual(url, "data:image/jpeg;base64," + base64.b64encode(saved.content).decode())
            self.assertNotIn("00000000-1111", str(events))
            self.assertNotIn("convert_live_photo", str(self.calls[-1]["tools"]))
            self.answers = ["仍为红色"]
            retry = await self.chat(client, chat, "重新识别", images=[{"id": block["id"]}])
            self.assertFalse(any(e.get("name") == "convert_live_photo" for e in retry))
            self.assertEqual(retry[-1]["type"], "done")

    async def test_iphone_live_marker_and_preview_reuse(self):
        chat = await self.new(self.lan)
        for fmt, live in (("JPEG", True), ("HEIF", True), ("MPO", False), ("JPEG", False)):
            with self.subTest(fmt=fmt, live=live):
                preview = await self.lan.post("/api/image-preview", json={"images": [
                    dict(name="image", data=iphone_photo(fmt, live=live))]})
                self.assertEqual(preview.headers["x-photo-kind"], "live" if live else "still")
                self.assertEqual(preview.headers["content-type"], "image/jpeg")
                self.assertFalse(Image.open(BytesIO(preview.content)).getexif())
                upload = dict(name="image", data=base64.b64encode(preview.content).decode(),
                              photo=preview.headers["x-photo-kind"])
                self.answers = ["收到"]
                events = await self.chat(self.lan, chat, "", images=[upload])
                self.assertEqual(events[1]["live"], live)
                block = events[0]["user"]["blocks"][0]
                self.assertEqual((await self.lan.get(f"/images/{chat}/{block['id']}")).content, preview.content)

    async def test_iphone_photo_without_webp_decoder(self):
        await self.new(self.lan)
        raw = (web.ROOT / "tests/fixtures/photo.heic").read_bytes()
        upload = {"name": "IMG.HEIC", "data": base64.b64encode(raw).decode()}
        Image.init()
        with patch.dict(Image.OPEN):
            Image.OPEN.pop("WEBP", None)
            preview = await self.lan.post("/api/image-preview", json={"images": [upload]})
        self.assertEqual(preview.status_code, 200)
        self.assertEqual(preview.headers["content-type"], "image/jpeg")

    async def test_iphone_photo_validation(self):
        upload = {"name": "假的.HEIC", "data": base64.b64encode(b"not a photo").decode()}
        endpoint = "/api/image-preview"
        self.assertEqual((await self.lan.post(endpoint, json={"images": [upload]})).status_code, 403)
        await self.new(self.lan)
        for items in ([upload], [], [upload, upload], [{"id": "a" * 32}]):
            self.assertEqual((await self.lan.post(endpoint, json={"images": items})).status_code, 400)
        upload["data"] = base64.b64encode((web.ROOT / "tests/fixtures/photo.heic").read_bytes()).decode()
        with patch("ui.resources.MAX_IMAGE_EDGE", 100):
            error = await self.lan.post(endpoint, json={"images": [upload]})
            self.assertEqual(error.status_code, 400)
            self.assertIn("100 像素", error.json()["error"])

    async def test_markdown_only_and_retired_routes(self):
        chat = await self.new(self.local)
        code = "普通代码示例\n```openui\nroot = Text(\"示例\")\n```"
        self.answers = [code]
        events = await self.chat(self.local, chat, "解释这段代码")
        self.assertEqual("".join(e["text"] for e in events if e["type"] == "text"), code)
        self.assertFalse(any(e["type"] == "visual" or e["type"].startswith("openui") for e in events))
        self.assertNotIn("OpenUI", self.calls[0]["instructions"])
        self.assertIn("show_table", self.calls[0]["instructions"])
        for path in ("/tables.js", "/tables.css", "/visual.js", "/snapshot.js", "/openui.js", "/openui.css", "/openui-frame.html",
                     "/openui-map.js", "/openui-worker.js", "/jsep.js", "/ui-runtime.js", "/frame.html"):
            self.assertEqual((await self.local.get(path)).status_code, 404, path)
        for path in ("/api/openui-images", "/api/openui-route", "/api/state"):
            self.assertEqual((await self.local.post(path, json=dict(chat=chat))).status_code, 404, path)
        policy = (await self.local.get("/")).headers["content-security-policy"]
        self.assertIn("frame-src 'none'", policy)
        self.assertNotIn("https:", policy)

    async def test_old_media_estimates_hidden_without_rewriting_history(self):
        chat = await self.new(self.local)
        store = self.server.stores["local"]
        _, _, reply, _ = store.begin(chat, "生成图片")
        summary = "Kling Image 4.0 · 1:1 · 4K"
        label = f"generate_image(豆芽) · 1.2s  {summary}"
        original = [
            dict(type="clarified", question="选择文生图模型", answer=summary + " · 约 ¥0.60"),
            dict(type="tool", name="generate_image", label=label + " · 约 ¥0.60"),
            dict(type="clarified", question="预算是多少？", answer="每份 · 约 ¥2.00"),
            dict(type="text", text="参考预算 · 约 ¥2.00"),
        ]
        store.set_scope(chat, reply["id"], "allow")
        store.checkpoint(chat, reply["id"], original, "done")
        shown = store.open(chat)["messages"][-1]["blocks"]
        self.assertEqual(shown[0]["answer"], summary)
        self.assertEqual(shown[1]["label"], label)
        self.assertEqual(shown[2:], original[2:])
        with store.connection() as db:
            saved = db.execute("SELECT blocks FROM messages WHERE id=?", (reply["id"],)).fetchone()
            self.assertEqual(json.loads(saved[0]), original)
        _, _, _, history = store.begin(chat, "继续")
        self.assertNotIn("¥0.60", str(history))
        self.assertIn("¥2.00", str(history))

    async def test_old_charts_are_title_only_without_rewriting_history(self):
        chat = await self.new(self.local)
        store = self.server.stores["local"]
        _, _, reply, _ = store.begin(chat, "过去的问题")
        original = [
            dict(type="clarified", question="哪个城市？", answer="小店区"),
            dict(type="visual", id="a", title="天气", openui="private source", state={"n": 1}),
            dict(type="visual", id="b", title="统计", ui=[[-1, "box", {}]]),
            dict(type="text", text="正文"),
        ]
        store.set_scope(chat, reply["id"], "allow")
        store.checkpoint(chat, reply["id"], original, "done")
        result = (await self.local.post("/api/open", json=dict(chat=chat))).json()
        self.assertEqual(result["messages"][-1]["blocks"], [
            original[0], dict(type="archive", title="天气"), dict(type="archive", title="统计"), original[-1],
        ])
        self.answers = ["收到"]
        await self.chat(self.local, chat, "继续")
        self.assertNotIn("private source", str(self.calls[-1]["input"]))
        with store.connection() as db:
            saved = db.execute("SELECT blocks FROM messages WHERE id=?", (reply["id"],)).fetchone()
            self.assertEqual(json.loads(saved[0]), original)

    def test_startup_message(self):
        header = web.startup_message("local-url", ["lan-url", "lan-url"])
        self.assertEqual(header.splitlines()[0], "SoyBuddy")
        self.assertEqual(header.count("lan-url"), 1)
        self.assertIn("本机    local-url", header)
        self.assertNotIn("/online", header)
        self.assertNotIn("/quit", header)
        self.assertNotIn("本机 #", header)
        self.assertNotIn("可信设备", web.startup_message("local-url", []))

    async def test_presence_counts_browsers_and_tracks_tabs(self):
        online = self.server.presence
        self.assertEqual(online.summary(), "局域网在线  0 人")
        host = (await self.local.post("/api/index", json={})).json()
        watch = asyncio.create_task(self.local.post("/api/watch", json={"page": host["page"]}))
        await asyncio.sleep(0.02)
        self.assertEqual(online.summary(), "局域网在线  0 人")
        one = (await self.lan.post("/api/index", json={})).json()
        tab = (await self.lan.post("/api/index", json={})).json()
        other = await self.browser(False)
        two = (await other.post("/api/index", json={})).json()
        self.assertEqual([r["user_no"] for r in [host, one, tab, two]], [None, "#001", "#001", "#002"])
        self.assertNotEqual(one["page"], tab["page"])
        self.assertEqual(online.summary(), "局域网在线  2 人")
        self.assertNotIn(two["user_no"], json.dumps(one))
        for client, page in [(self.lan, one), (self.lan, one), (self.lan, two)]:
            self.assertEqual((await client.post("/api/leave", json={"page": page["page"]})).status_code, 200)
        self.assertEqual(len(online.pages), 2)
        await self.lan.post("/api/leave", json={"page": tab["page"]})
        self.assertEqual(online.summary(), "局域网在线  1 人")
        self.assertEqual((await self.lan.post("/api/index", json={})).json()["user_no"], one["user_no"])
        self.assertEqual(online.summary(), "局域网在线  2 人")
        self.server.close()
        self.assertTrue((await asyncio.wait_for(watch, 2)).json()["closed"])
        self.assertEqual(online.summary(), "局域网在线  0 人")

    async def test_presence_expires_and_reconnects(self):
        online = self.server.presence
        online.timeout = 0.01
        info = (await self.lan.post("/api/index", json={})).json()
        await asyncio.sleep(0.04)
        self.assertEqual(online.summary(), "局域网在线  0 人")
        online.timeout = 60
        watch = asyncio.create_task(self.lan.post("/api/watch", json={"page": info["page"]}))
        await asyncio.sleep(0.02)
        self.assertEqual(online.summary(), "局域网在线  1 人")
        self.server.close()
        self.assertTrue((await asyncio.wait_for(watch, 2)).json()["closed"])

    async def test_lan_cannot_stop_service(self):
        chat = await self.new(self.lan)
        for path in ("/api/quit", "/chat"):
            response = await self.lan.post(path, json={"chat": chat, "prompt": "  /QuIt ", "local": True})
            self.assertEqual(response.status_code, 403)
            self.assertFalse(self.server.closing.is_set())
        # The LAN link is still restricted if opened from the host computer.
        local_lan = await self.local.post("/api/quit", headers={"X-Soybean": self.server.lan_key}, json={})
        self.assertEqual(local_lan.status_code, 403)
        self.assertFalse(self.calls)
        self.answers = ["仍然可以使用。"]
        self.assertEqual((await self.chat(self.lan, chat, "你好"))[-1]["type"], "done")

    async def test_quit_while_paused(self):
        chat = await self.new(self.local)
        pending = asyncio.Event()

        async def generate(job):
            pending.set()
            await asyncio.Future()

        with patch.object(web.Reply, "generate", generate):
            stream = asyncio.create_task(self.chat(self.local, chat, "耗时任务"))
            await asyncio.wait_for(pending.wait(), 2)
            other = await self.browser(True)
            index = (await other.post("/api/index", json={})).json()
            self.assertTrue(index["chats"][0]["busy"])
            msg = (await other.post("/api/open", json=dict(chat=chat))).json()["messages"][-1]
            for action in ("pause", "resume", "pause"):
                state = (await other.post("/api/control", json=dict(
                    chat=chat, message=msg["id"], action=action))).json()
                self.assertEqual(bool(state["pausedAt"]), action == "pause")
            watch = asyncio.create_task(other.post("/api/watch", json={"page": index["page"]}))
            lan = (await self.lan.post("/api/index", json={})).json()
            self.assertEqual((await self.lan.post("/api/quit", json={})).status_code, 403)
            await self.lan.post("/api/leave", json={"page": lan["page"]})
            self.assertFalse(watch.done())
            self.assertFalse(stream.done())
            self.assertTrue((await self.local.post("/api/quit", json={})).json()["closed"])
            self.assertTrue((await asyncio.wait_for(watch, 2)).json()["closed"])
            self.assertEqual((await asyncio.wait_for(stream, 2))[-1]["type"], "stopped")
            self.assertFalse(self.server.jobs)
            self.assertFalse(self.calls)

    async def test_quit_never_calls_model(self):
        r = await self.local.post("/chat", json={"prompt": "  /QUIT "})
        self.assertTrue(r.json()["closed"])
        self.assertFalse(self.calls)
        self.assertFalse(self.server.stores)
