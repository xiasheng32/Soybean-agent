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
        self.enterContext(patch.object(web.bot, "SETTINGS_FILE", root / "settings.json"))
        self.server = web.Web(root)
        self.local = await self.browser(True)
        self.lan = await self.browser(False)
        self.calls = []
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
        self.calls.append(json.loads(request.content))
        answer = self.answers.pop(0)
        if isinstance(answer, tuple):
            name, args = answer
            delta = {"tool_calls": [dict(index=0, type="function", id=f"call_{len(self.calls)}",
                                         function=dict(name=name, arguments=json.dumps(args)))]}
            reason = "tool_calls"
        else:
            delta, reason = {"content": answer}, "stop"
        body = ""
        for part, end in [({"role": "assistant"}, None), (delta, None), ({}, reason)]:
            chunk = dict(id="chatcmpl-test", object="chat.completion.chunk", created=1, model=self.calls[-1]["model"],
                         choices=[dict(index=0, delta=part, finish_reason=end)])
            body += "data: " + json.dumps(chunk) + "\n\n"
        return httpx.Response(200, headers={"content-type": "text/event-stream"}, text=body+"data: [DONE]\n\n")

    async def new(self, client):
        (await client.post("/api/index", json={})).raise_for_status()
        return (await client.post("/api/new", json={})).json()["id"]

    async def chat(self, client, chat, prompt, *, model="qwen4-35b-a3b", effort="high", **kwargs):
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
        self.assertNotIn("待清空的回答", str(self.calls[-1]["messages"]))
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
            chat=remote, model="qwen4-35b-a3b", effort="high", mode="full", prompt="test"))).status_code, 403)
        self.answers = ["收到"]
        with patch.object(web.bot, "build_message", side_effect=AssertionError):
            result = await self.chat(self.lan, remote, "@settings.json", web=False)
        self.assertEqual(result[-1]["type"], "done")
        groups = self.calls[0]["tools"][0]["function"]["parameters"]["properties"]["group"]["enum"]
        self.assertEqual(set(groups), web.LAN_GROUPS - {"Exa网页搜索与读取"})
        self.assertEqual(self.calls[0]["messages"][-1]["content"], "@settings.json")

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
        with patch.object(web.bot.MCPPool, "get", AsyncMock(return_value=server)) as connect:
            events = await self.chat(self.lan, chat, "请搜索并读取 Notion 试验记录")
        self.assertEqual(events[-1]["type"], "done", events)
        connect.assert_awaited_once_with("notion")
        self.assertIn("未知工具分类", str(self.calls[1]["messages"][-1]["content"]))
        for call in self.calls[2:]:
            self.assertEqual({t["function"]["name"] for t in call["tools"]},
                             {"load_tools", "ask_clarification", "notion-search", "notion-fetch"})
        self.assertEqual(server.call_tool.await_count, 2)

    async def test_homepage_greeting_name(self):
        for name in ("  小林  ", ""):
            with patch.dict(os.environ, {"SOY_GREETING_NAME": name}):
                for client in (self.local, self.lan):
                    response = await client.post("/api/index", json={})
                    self.assertEqual(response.json()["greeting_name"], name.strip())

    async def test_access_and_static_files(self):
        for path in ("/", "/web.js", "/pet.js", "/assets/soybean.png", "/chat.css", "/markdown-it.js",
                     "/citations.js", "/clarification.js", "/activity.js", "/toolbox.js", "/completions.js",
                     "/model-viewer.min.js", "/library.js", "/starters.js", "/dictation.js"):
            self.assertEqual((await self.local.get(path)).status_code, 200)
        for path in ("/bot02.py", "/settings.json", "/chat_store.py"):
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
        with patch.object(web.bot, "DEFAULT_WORKSPACE", root):
            self.assertEqual((await self.lan.post("/api/files", json={})).status_code, 403)
            for prefix in ("../", "田间 数据/../../", "/", "~/", "outside/"):
                self.assertEqual((await self.local.post("/api/files", json={"prefix": prefix})).status_code, 403)
            entries = (await self.local.post("/api/files", json={})).json()
            self.assertEqual([e["name"] for e in entries], ["田间 数据", "Test.py", "照片.png"])
            self.assertEqual((await self.local.post("/api/files", json={"images": True})).json(), [entries[0], entries[2]])
            (root / "IMG.HEIC").touch()
            (root / "IMG.heif").touch()
            photos = await self.local.post("/api/files", json={"images": True, "prefix": "IMG"})
            self.assertEqual([p["name"] for p in photos.json()], ["IMG.HEIC", "IMG.heif"])
            self.assertEqual((await self.local.post("/api/files", json={"prefix": "EST"})).json(), [entries[1]])
            files = (await self.local.post("/api/files", json={"prefix": "田间 数据/记"})).json()
            self.assertEqual(files, [{"name": "记录 1.txt", "folder": False}])
            self.assertEqual(self.calls, [])
            self.answers = ["已读取"]
            await self.chat(self.local, chat, '分析 @"田间 数据/记录 1.txt"')
            self.assertIn("试验田观测数据", self.calls[0]["messages"][-1]["content"])

    async def test_tool_catalog_is_scoped_and_does_not_connect(self):
        with patch.object(web.bot.MCPPool, "get", side_effect=AssertionError), \
                patch("mcp_servers.NotionStore.load") as load:
            local = (await self.local.post("/api/index", json={})).json()
            lan = (await self.lan.post("/api/index", json={})).json()
            self.assertEqual(set(local["mcp"]), {"exa", "amap", "notion"})
            self.assertEqual(set(lan["mcp"]), {"exa", "amap", "notion"})
            self.assertEqual(set(lan["mcp"]["notion"]["tools"]), {"notion-search", "notion-fetch"})
            self.assertEqual(sum(len(service["tools"]) for service in local["mcp"].values()), 11)
            self.assertEqual(len({t for names in local["tools"]["full"].values() for t in names}), 23)
            self.assertEqual(local["custom_tools"], ["get_current_time", "generate_image", "generate_video", "generate_3d",
                                                     "convert_live_photo"])
            self.assertEqual(lan["custom_tools"], local["custom_tools"])
            lan_tools = {name for group in lan["tools"]["qa"].values() for name in group}
            self.assertEqual(lan_tools, set(lan["custom_tools"]) |
                             {name for service in lan["mcp"].values() for name in service["tools"]})
            for config in (local, lan):
                for groups in config["tools"].values():
                    names = {name for group in groups.values() for name in group}
                    self.assertFalse({"get_weather", "calculate"} & names)
                    self.assertIn("maps_weather", names)
            self.assertNotIn("bash", str(lan["tools"]))
            with patch.dict(os.environ, {"AMAP_MAPS_API_KEY": "fake-private-key", "EXA_API_KEY": ""}):
                load.assert_not_called()
                load.return_value = SimpleNamespace(tokens=None)
                remote = await self.lan.post("/api/mcp", json={})
                self.assertEqual(remote.json(), {"exa": "optional", "amap": "configured", "notion": "unauthorized"})
                status = await self.local.post("/api/mcp", json={})
                self.assertEqual(status.json(), remote.json())
                self.assertNotIn("fake-private-key", status.text)
            load.side_effect = RuntimeError("secret error")
            with patch.dict(os.environ, {"AMAP_MAPS_API_KEY": "", "AMAP_API_KEY": "", "EXA_API_KEY": "secret"}):
                status = await self.local.post("/api/mcp", json={})
                self.assertEqual(status.json(), {"exa": "configured", "amap": "missing", "notion": "unknown"})
                self.assertNotIn("secret", status.text)
            self.server.jobs["test"] = SimpleNamespace(db=self.server.stores["local"],
                                                       pool=SimpleNamespace(servers={"exa": object()}))
            self.assertEqual((await self.local.post("/api/mcp", json={})).json()["exa"], "connected")
            self.assertNotEqual((await self.lan.post("/api/mcp", json={})).json()["exa"], "connected")
            self.server.jobs.clear()

    async def test_removed_model_falls_back_and_cannot_be_requested(self):
        old, qwen, deepseek = "qwen4-max", "qwen4-35b-a3b", "deepseek-v4.1-flash-1214"
        settings = {"model": old, "reasoning_effort": {old: "xhigh", qwen: "default"}}
        with patch.object(web.bot, "_read_settings", return_value=settings), \
                patch("sys.stderr"):
            index = (await self.local.post("/api/index", json={})).json()
        self.assertEqual(index["models"], [
            dict(id=qwen, label="Qwen4-35B-A3B", efforts=["off", "low", "high", "xhigh"], effort="high"),
            dict(id=deepseek, label="DeepSeek-V4.1-Flash", efforts=["low", "high", "max"], effort="high"),
        ])
        self.assertEqual(list(index["efforts"]), [qwen, deepseek])
        self.assertEqual(index["model"], qwen)
        chat = (await self.local.post("/api/new", json={})).json()["id"]
        for model, effort in ((old, "high"), ("kimi-k3.1-pro", "high"), (qwen, "default"),
                              (qwen, "max"), (deepseek, "xhigh"), (deepseek, "off")):
            response = await self.local.post("/chat", json=dict(
                chat=chat, prompt="你好", model=model, effort=effort))
            self.assertEqual(response.status_code, 400)
        self.assertEqual(self.calls, [])

    async def test_model_switch_and_effort_on_wire(self):
        chat = await self.new(self.local)
        for model, levels in web.bot.EFFORT_LEVELS.items():
            for level in levels:
                self.answers = ["你好"]
                events = await self.chat(self.local, chat, "你好", model=model, effort=level)
                self.assertEqual(events[-1]["type"], "done", events)
                self.assertEqual(self.calls[-1]["model"], model)
                self.assertEqual(self.calls[-1]["reasoning_effort"], "none" if level == "off" else level)

    async def test_configuration_without_credentials(self):
        chat = await self.new(self.local)
        with patch.object(web.bot.client, "api_key", web.bot.MISSING_KEY):
            result = await self.local.post("/chat", json=dict(
                chat=chat, prompt="你好", model="qwen4-35b-a3b", effort="high"))
        self.assertEqual(result.status_code, 400)
        self.assertEqual(result.json()["error"], web.bot.KEY_HINT)
        self.assertEqual(self.calls, [])
        for path in ("/.env", "/.git/config", "/docs/index.html"):
            self.assertEqual((await self.local.get(path)).status_code, 404)

    async def test_streamed_tools_and_history(self):
        chat = await self.new(self.local)
        self.answers = [("load_tools", {"group": "日期时间"}),
                        ("get_current_time", {"timezone": "UTC"}), "使用 **UTC**。", "UTC"]
        events = await self.chat(self.local, chat, "查询 UTC 时间")
        self.assertEqual(events[-1]["type"], "done", events)
        logs = [e["label"] for e in events if e["type"] == "tool"]
        self.assertEqual(len(logs), 2)
        self.assertIn("get_current_time(UTC)", logs[1])
        self.assertIn("UTC+0000", logs[1])
        self.assertEqual(self.calls[0]["reasoning_effort"], "high")
        await self.chat(self.local, chat, "刚才的答案是什么？")
        self.assertEqual(self.calls[-1]["messages"][-2]["content"], "使用 **UTC**。")
        saved = (await self.local.post("/api/open", json=dict(chat=chat))).json()
        self.assertEqual(len(saved["messages"]), 4)
        self.assertEqual(saved["messages"][1]["blocks"][0]["type"], "tool")

    async def test_generated_media_and_history(self):
        await self.check_generated_media(self.local, self.lan)

    async def test_lan_generated_media_and_history(self):
        other_lan = await self.browser(False)
        await self.check_generated_media(self.lan, self.local, other_lan)

    async def confirm_scale(self, client, chat, name, duration=None, *, previous=None, label=None, **fields):
        msg = await self.pending_question(client, chat, previous)
        pending = msg["clarification"]
        models = pending["models"]
        selected = next(item for item in models if item["label"] == label) if label else models[-1]
        self.assertIn(name, selected["rates"])
        payload = dict(chat=chat, message=msg["id"], action="clarify", id=pending["id"], answer=name,
                       duration=duration, mediaModel=selected["id"], ratio=selected["ratio"])
        payload.update(fields)
        if len(models) > 1:
            for bad in (dict(mediaModel=None), dict(mediaModel="other"), dict(ratio="99:1"),
                        dict(audio="y"), dict(enhance=0)):
                self.assertEqual((await client.post("/api/control", json=payload | bad)).status_code, 400)
        for invalid in (["伪造规格", ""] if duration is None else [None, selected["minimum"] - 1, 46, 5.5, "10"]):
            bad = {"answer": invalid} if duration is None else {"duration": invalid}
            self.assertEqual((await client.post("/api/control", json=payload | bad)).status_code, 400)
        (await client.post("/api/control", json=payload)).raise_for_status()
        self.assertEqual((await client.post("/api/control", json=payload)).status_code, 409)
        return pending

    async def check_generated_media(self, client, *others):
        chat = await self.new(client)
        for other in others:
            await self.new(other)
        image = (web.ROOT / "docs/assets/soybean.png").read_bytes()
        video = (web.ROOT / "tests/fixtures/clip.mp4").read_bytes()
        glb = struct.pack("<4sIII4s", b"glTF", 2, 48, 28, b"JSON") + b'{"asset":{"version":"2.0"}} '
        requests = []
        results = {
            "generation": {"choices": [{"message": {"content": [
                {"image": "https://p4-fdl.klingai.com/image?token=private"}]}}]},
            "video-synthesis": {"video_url": "https://v4-fdl.kechuangai.com/clip?token=private"},
            "3d-generation": {"results": [{"pbr_model_url": "https://openapi.cdn.tripo3d.com/model?token=private",
                                           "rendered_image_url": "https://openapi.cdn.tripo3d.com/image"}]},
        }

        def respond(request):
            requests.append(request)
            name = request.url.path.split("/")[-1]
            if request.method == "POST":
                return httpx.Response(200, json={"output": {"task_id": name, "task_status": "PENDING"}})
            if request.url.path.startswith("/api/v1/tasks/"):
                return httpx.Response(200, json={"output": {"task_status": "SUCCEEDED", **results[name]}})
            return httpx.Response(200, content={"image": image, "clip": video, "model": glb}[name])

        self.answers = [
            ("load_tools", {"group": "文生图"}), ("generate_image", {"prompt": "大豆插画", "ratio": "3:2"}),
            ("load_tools", {"group": "文生视频"}),
            ("generate_video", {"prompt": "幼苗", "duration": 5, "ratio": "16:9"}),
            ("load_tools", {"group": "文生3D"}), ("generate_3d", {"prompt": "豆荚"}),
            "生成完成。", "收到。",
        ]
        with patch.dict(os.environ, DASHSCOPE_API_KEY="test-media-key"), patch("media_tools.POLL_SECONDS", 0), \
                patch("media_tools.AsyncClient", side_effect=lambda **kw: httpx.AsyncClient(transport=httpx.MockTransport(respond))):
            stream = asyncio.create_task(self.chat(client, chat, "生成插画、视频和 3D 模型", web=False))
            await self.pending_question(client, chat)
            self.assertFalse(requests)
            offer = await self.confirm_scale(client, chat, "4K")
            self.assertEqual(offer["models"][-1]["rates"], {"2K": 40, "4K": 60, "8K": 100})
            offer = await self.confirm_scale(client, chat, "480P 样片", 7, previous=offer)
            self.assertEqual(offer["models"][-1]["duration"], 5)
            self.assertEqual(offer["models"][-1]["rates"], {"480P 样片": 40, "1080P 正片": 150})
            offer = await self.confirm_scale(client, chat, "Ultra · 8K 贴图", previous=offer)
            self.assertEqual(offer["models"][0]["rates"]["Ultra · 8K 贴图"], 420)
            events = await asyncio.wait_for(stream, 3)
        self.assertEqual(events[-1]["type"], "done", events)
        media = [e for e in events if e["type"] == "media"]
        self.assertEqual([e["model"] for e in media], ["Kling Image 4.0", "Kling 4.5 Preview", "Tripo H3.1"], events)
        self.assertEqual([r.method for r in requests], ["POST", "GET", "GET"] * 3 + ["GET"])
        submissions = [r for r in requests if r.method == "POST"]
        self.assertEqual([r.url.path.removeprefix("/api/v1/services/aigc/") for r in submissions],
                         ["image-generation/generation", "video-generation/video-synthesis", "video-generation/3d-generation"])
        payloads = [json.loads(r.content) for r in submissions]
        self.assertEqual([p["model"] for p in payloads], ["kling/kling-v4-image-generation",
                         "kling/kling-v4.5-preview-video-generation", "Tripo/Tripo-H3.1"])
        self.assertEqual(payloads[0]["input"], {"messages": [{"role": "user", "content": [{"text": "大豆插画"}]}]})
        self.assertEqual(payloads[0]["parameters"], dict(result_type="single", n=1, resolution="4k", aspect_ratio="3:2"))
        self.assertEqual(payloads[1]["parameters"], dict(duration=7, resolution="480p", aspect_ratio="16:9"))
        self.assertEqual(payloads[2]["input"], {"prompt": "豆荚"})
        self.assertEqual(payloads[2]["parameters"], dict(geometry_quality="ultra", texture=True, pbr=True,
                                                        texture_quality="extreme"))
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
        photo, clip, model = [f"/media/{chat}/{e['file']}" for e in media]
        preview = f"/media/{chat}/{media[-1]['preview']}"
        self.assertEqual((await client.get(photo)).content, image)
        self.assertEqual((await client.get(preview)).content, image)
        download = await client.get(model)
        self.assertEqual(download.headers["content-type"], "model/gltf-binary")
        self.assertEqual(download.content, glb)
        for path in (photo, clip, model, preview):
            for other in others:
                self.assertEqual((await other.get(path)).status_code, 404)
            self.assertEqual((await client.get(path, headers={"sec-fetch-site": "cross-site"})).status_code, 403)
        part = await client.get(clip, headers={"Range": "bytes=4-11"})
        self.assertEqual(part.status_code, 206)
        self.assertEqual(part.content, video[4:12])
        await self.chat(client, chat, "谢谢")
        history = self.calls[-1]["messages"][-2]["content"]
        for label in ("[已生成图片]", "[已生成视频]", "[已生成 3D 模型]", "7 秒 · 约 ¥2.80"):
            self.assertIn(label, history)
        items = (await client.post("/api/library", json={})).json()
        self.assertEqual([item["file"] for item in items], [e["file"] for e in reversed(media)])
        self.assertEqual([item["title"] for item in items], ["豆荚", "幼苗", "大豆插画"])
        self.assertEqual(items[0]["preview"], media[-1]["preview"])
        for other in others:
            self.assertEqual((await other.post("/api/library", json={})).json(), [])
            denied = await other.post("/api/library-remove", json={"file": items[0]["file"]})
            self.assertEqual(denied.status_code, 404)
            self.assertEqual((await other.get("/library/" + items[0]["file"])).status_code, 404)
        await client.post("/api/delete", json=dict(chat=chat))
        for path in (photo, clip, model, preview):
            self.assertEqual((await client.get(path)).status_code, 404)
        for file, content in [(items[0]["file"], glb), (items[0]["preview"], image),
                              (items[1]["file"], video), (items[2]["file"], image)]:
            path = "/library/" + file
            self.assertEqual((await client.get(path)).content, content)
            self.assertEqual((await client.get(path, headers={"sec-fetch-site": "cross-site"})).status_code, 403)
        part = await client.get("/library/" + items[1]["file"], headers={"Range": "bytes=4-11"})
        self.assertEqual(part.content, video[4:12])
        (await client.post("/api/library-remove", json={"file": items[0]["file"]})).raise_for_status()
        self.assertEqual((await client.get("/library/" + items[0]["file"])).status_code, 404)
        self.assertEqual((await client.get("/library/" + items[0]["preview"])).status_code, 404)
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

    async def test_qwen_and_happywan_generation_and_history(self):
        chat = await self.new(self.local)
        self.answers = [
            ("load_tools", {"group": "文生图"}), ("generate_image", {"prompt": "豆子", "ratio": "1:1"}),
            ("load_tools", {"group": "文生视频"}),
            ("generate_video", {"prompt": "发芽", "duration": 5, "ratio": "16:9"}),
            "完成",
        ]
        requests = []

        def respond(request):
            if request.method == "POST":
                body = json.loads(request.content)
                requests.append(body)
                return httpx.Response(200, json={"output": {"task_id": body["model"].split("-")[0],
                                                            "task_status": "PENDING"}})
            url = "https://dashscope-result-bj.oss-cn-beijing.aliyuncs.com/"
            if request.url.path.endswith("/qwen"):
                content = [{"image": url + "photo.png"}]
                result = {"choices": [{"message": {"content": content}}]}
            elif request.url.path.endswith("/happywan"):
                result = {"video_url": url + "clip.mp4"}
            else:
                path = "docs/assets/soybean.png" if request.url.path.endswith(".png") else "tests/fixtures/clip.mp4"
                return httpx.Response(200, content=(web.ROOT / path).read_bytes())
            return httpx.Response(200, json={"output": dict(task_status="SUCCEEDED", **result)})

        with patch.dict(os.environ, DASHSCOPE_API_KEY="test"), patch("media_tools.POLL_SECONDS", 0), \
                patch("media_tools.AsyncClient", side_effect=lambda **kw: httpx.AsyncClient(transport=httpx.MockTransport(respond))):
            stream = asyncio.create_task(self.chat(self.local, chat, "画图和生成视频"))
            image = await self.confirm_scale(self.local, chat, "2K", label="qwen-image-3.0-pro",
                                             enhance=False, ratio="9:16")
            self.assertEqual(image["models"][0]["rates"], {"1K": 25, "2K": 50})
            video = await self.confirm_scale(self.local, chat, "720P", 2, previous=image, label="HappyWan",
                                             audio=False, ratio="adaptive")
            self.assertEqual(video["models"][0]["rates"], {"480P": 30, "720P": 60, "1080P": 120})
            events = await asyncio.wait_for(stream, 3)
        self.assertEqual(events[-1]["type"], "done", events)
        self.assertEqual([r["model"] for r in requests], ["qwen-image-3.0-pro", "happywan"])
        self.assertEqual(requests[0]["input"]["messages"][0]["content"], [{"text": "豆子"}])
        self.assertEqual(requests[0]["parameters"], dict(n=1, size="1440*2560", prompt_extend=False))
        self.assertEqual(requests[1]["input"], dict(prompt="发芽"))
        self.assertEqual(requests[1]["parameters"], dict(duration=2, resolution="720P", ratio="adaptive",
                                                         reference_task_type="auto", audio=False))
        answers = [e["answer"] for e in events if e["type"] == "clarified"]
        self.assertIn("2K · 约 ¥0.50", answers[0])
        self.assertIn("静音 · 720P · 2 秒 · 约 ¥1.20", answers[1])
        items = (await self.local.post("/api/library", json={})).json()
        self.assertEqual([item["model"] for item in items], ["HappyWan", "qwen-image-3.0-pro"])

    async def test_cancel_before_paid_submission(self):
        chat = await self.new(self.local)
        self.answers = [("load_tools", {"group": "文生3D"}), ("generate_3d", {"prompt": "豆荚"})]
        with patch.dict(os.environ, DASHSCOPE_API_KEY="test"), patch("media_tools.AsyncClient") as client:
            stream = asyncio.create_task(self.chat(self.local, chat, "生成 3D 豆荚", mode="full"))
            msg = await self.pending_question(self.local, chat)
            self.assertEqual(msg["clarification"]["models"][0]["rates"]["标准 · 无贴图"], 70)
            (await self.local.post("/api/control", json=dict(chat=chat, message=msg["id"], action="stop"))).raise_for_status()
            self.assertEqual((await asyncio.wait_for(stream, 3))[-1]["type"], "stopped")
            client.assert_not_called()

    async def test_media_failure_does_not_publish_files_or_resubmit(self):
        chat = await self.new(self.local)
        self.answers = [
            ("load_tools", {"group": "文生视频"}),
            ("generate_video", {"prompt": "晨光", "duration": 3, "ratio": "16:9"}),
            "视频生成失败。",
        ]
        calls = []

        def denied(request):
            calls.append(request)
            return httpx.Response(403, json={"code": "AccessDenied", "message": "private server details"})

        with patch.dict(os.environ, DASHSCOPE_API_KEY="test-media-key"), \
                patch("media_tools.AsyncClient", side_effect=lambda **kw: httpx.AsyncClient(transport=httpx.MockTransport(denied))):
            stream = asyncio.create_task(self.chat(self.local, chat, "生成一段视频", mode="full"))
            await self.confirm_scale(self.local, chat, "1080P 正片", 3)
            events = await asyncio.wait_for(stream, 3)
        self.assertEqual([r.method for r in calls], ["POST"])
        self.assertEqual(json.loads(calls[0].content)["parameters"]["resolution"], "1080p")
        self.assertNotIn("private server details", str(events) + str(self.calls))
        self.assertFalse(any(e["type"] == "media" for e in events))
        failure = next(e for e in events if e["type"] == "tool" and e["name"] == "generate_video")
        self.assertTrue(failure["failed"])
        self.assertIn("AccessDenied", failure["label"])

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

    async def test_clarification_resumes_same_turn(self):
        chat = await self.new(self.local)
        await self.new(self.lan)
        question = "想侧重哪方面？"
        self.answers = [("load_tools", {"group": "日期时间"}),
                        ("ask_clarification", dict(question=question, options=[" 效率 ", "效率", "", "成本"])),
                        "按成本优化。", "成本"]
        stream = asyncio.create_task(self.chat(self.local, chat, "帮我优化一下", web=False))
        other = await self.browser(True)
        await other.post("/api/index", json={})
        msg = await self.pending_question(other, chat)
        pending = msg["clarification"]
        self.assertEqual((await other.post("/api/clear", json={"chat": chat})).status_code, 409)
        self.assertEqual(pending["options"], ["效率", "成本"])
        self.assertEqual(len(self.calls), 2)
        for call in self.calls:
            self.assertIn("ask_clarification", [t["function"]["name"] for t in call["tools"]])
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
        self.assertEqual(self.calls[-1]["messages"][-1]["content"], payload["answer"])
        saved = (await self.local.post("/api/open", json=dict(chat=chat))).json()["messages"]
        self.assertEqual(len(saved), 2)
        self.assertIn(dict(type="clarified", question=question, answer=payload["answer"]), saved[1]["blocks"])
        await self.chat(self.local, chat, "我想优化什么？")
        self.assertIn(payload["answer"], self.calls[-1]["messages"][-2]["content"])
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
        with patch.object(web.bot.MCPPool, "get", AsyncMock(return_value=server)):
            events = await self.chat(self.local, chat, "查找相关资料")
        self.assertEqual(events[-1]["type"], "done", events)
        sources = next(e for e in events if e["type"] == "sources")
        search = next(e for e in events if e.get("name") == "web_search_exa")
        self.assertEqual(search["subject"], "大豆")
        self.assertEqual(search["sourceIds"], [1, 2])
        self.assertEqual(sources["items"], [dict(id=1, title="资料一", source=url),
                                           dict(id=2, title="资料二", source="https://test.example.cn")])
        self.assertIn("【1】" + url, str(self.calls[-1]["messages"][-1]["content"]))
        saved = (await self.local.post("/api/open", json=dict(chat=chat))).json()["messages"]
        self.assertIn(sources, saved[-1]["blocks"])
        await self.chat(self.local, chat, "第二条是什么？")
        self.assertIn("【2】https://test.example.cn", self.calls[-1]["messages"][-2]["content"])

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
        self.assertEqual(self.calls[0]["messages"][-1]["content"][0]["type"], "image_url")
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
            part = self.calls[-1]["messages"][-1]["content"][0]
            self.assertEqual(part["image_url"]["url"], "data:image/jpeg;base64," + base64.b64encode(saved.content).decode())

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
            url = self.calls[-1]["messages"][-1]["content"][0]["image_url"]["url"]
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
        self.assertNotIn("OpenUI", self.calls[0]["messages"][0]["content"])
        self.assertIn("不使用表格", self.calls[0]["messages"][0]["content"])
        for path in ("/tables.js", "/tables.css", "/visual.js", "/snapshot.js", "/openui.js", "/openui.css", "/openui-frame.html",
                     "/openui-map.js", "/openui-worker.js", "/jsep.js", "/ui-runtime.js", "/frame.html"):
            self.assertEqual((await self.local.get(path)).status_code, 404, path)
        for path in ("/api/openui-images", "/api/openui-route", "/api/state"):
            self.assertEqual((await self.local.post(path, json=dict(chat=chat))).status_code, 404, path)
        policy = (await self.local.get("/")).headers["content-security-policy"]
        self.assertIn("frame-src 'none'", policy)
        self.assertNotIn("https:", policy)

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
        self.assertNotIn("private source", str(self.calls[-1]["messages"]))
        with store.connection() as db:
            saved = db.execute("SELECT blocks FROM messages WHERE id=?", (reply["id"],)).fetchone()
            self.assertEqual(json.loads(saved[0]), original)

    async def test_presence_counts_browsers_and_tracks_tabs(self):
        reports = []
        online = self.server.presence
        online.report = reports.append
        self.assertEqual(online.summary(), "在线 0 人")
        host = (await self.local.post("/api/index", json={})).json()
        one = (await self.lan.post("/api/index", json={})).json()
        tab = (await self.lan.post("/api/index", json={})).json()
        other = await self.browser(False)
        two = (await other.post("/api/index", json={})).json()
        self.assertEqual([r["user_no"] for r in [host, one, tab, two]], ["#001", "#002", "#002", "#003"])
        self.assertNotEqual(one["page"], tab["page"])
        self.assertEqual(reports, [
            "在线 1 人 · 本机 #001",
            "在线 2 人 · 本机 #001 · 局域网 #002",
            "在线 3 人 · 本机 #001 · 局域网 #002、#003",
        ])
        self.assertNotIn(two["user_no"], json.dumps(one))
        for client, page in [(self.lan, one), (self.lan, one), (self.lan, two)]:
            self.assertEqual((await client.post("/api/leave", json={"page": page["page"]})).status_code, 200)
        self.assertEqual(len(reports), 3)
        await self.lan.post("/api/leave", json={"page": tab["page"]})
        self.assertEqual(online.summary(), "在线 2 人 · 本机 #001 · 局域网 #003")
        self.assertEqual((await self.lan.post("/api/index", json={})).json()["user_no"], one["user_no"])
        self.assertEqual(online.summary(), "在线 3 人 · 本机 #001 · 局域网 #002、#003")
        self.server.close()
        self.assertEqual(reports[-1], "在线 0 人")

    async def test_presence_expires_and_reconnects(self):
        online = self.server.presence
        online.timeout = 0.01
        info = (await self.lan.post("/api/index", json={})).json()
        await asyncio.sleep(0.04)
        self.assertEqual(online.summary(), "在线 0 人")
        online.timeout = 60
        watch = asyncio.create_task(self.lan.post("/api/watch", json={"page": info["page"]}))
        await asyncio.sleep(0.02)
        self.assertEqual(online.summary(), "在线 1 人 · 局域网 #001")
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
