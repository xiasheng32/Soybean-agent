"""Web 入口的离线测试，模型仅使用本地模拟的 SSE 响应。"""
import asyncio
import base64
import json
import os
import struct
import sys
import tempfile
import time
import unittest
from email import policy
from email.parser import BytesParser
from io import BytesIO
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import httpx
from agents.mcp import MCPServerStreamableHttp
from mcp.types import CallToolResult, TextContent, Tool
from PIL import ExifTags, Image

if __name__ == "__main__":
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from soybuddy import paths
from soybuddy.agent import reply
from soybuddy.agent.answer_stream import consume_stream
from soybuddy.agent.sources import SourceIndex
from soybuddy.agent.tool_calls import primary, summarize_result
from soybuddy.cli import show_lan
from soybuddy.integrations import mcp_servers
from soybuddy.media.media_options import IMAGE
from soybuddy.web import assets, server as web


FIXTURES = Path(os.environ.get("SOY_TEST_FIXTURES", web.ROOT / "tests/fixtures"))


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
        self.enterContext(patch.dict(os.environ, TAVILY_API_KEY="", ANYSEARCH_API_KEY=""))
        self.enterContext(patch.object(web.skill_catalog, "ROOT", root / "shared-skills"))
        self.enterContext(patch.object(web.bot, "SETTINGS_FILE", root / "settings.json"))
        self.server = web.Web(root)
        self.local = await self.browser(True)
        self.lan = await self.browser(False)
        self.calls = []
        self.authorization = []
        self.usage = []
        self.plans = []
        self.director_calls = []
        self.answers = []
        self.transport = httpx.MockTransport(self.respond)
        model = await self.enterAsyncContext(web.bot.AsyncOpenAI(
            api_key="test", base_url="https://api.deepseek.com", max_retries=0,
            http_client=httpx.AsyncClient(transport=self.transport),
        ))
        self.enterContext(patch.object(web.bot, "client", model))

    async def browser(self, local, *, login=True):
        self.server.lan.origin = "http://192.168.10.15:8765"
        # 访客从同一局域网连接，本机管理页面走回环接口。
        client = await self.enterAsyncContext(httpx.AsyncClient(
            base_url="http://127.0.0.1:8765" if local else self.server.lan.origin,
            transport=httpx.ASGITransport(app=self.server.app, client=("127.0.0.1" if local else "192.168.10.16", 3000)),
            headers={"X-Soybean": self.server.local_key} if local else {"Origin": self.server.lan.origin},
        ))
        if not local and login:
            (await client.post("/api/verify", json={"code": self.server.lan.code})).raise_for_status()
        return client

    async def respond(self, request):
        self.assertEqual(str(request.url), "https://api.deepseek.com/responses")
        self.authorization.append(request.headers.get("authorization"))
        body = json.loads(request.content)
        self.assertIs(body["store"], False)
        self.assertNotIn("messages", body)
        director = body.get("text", {}).get("format") == {"type": "json_object"}
        if director:
            self.director_calls.append(body)
            answer = json.dumps(self.plans.pop(0) if self.plans else {"as_is": True, "ratio": "1:1"})
        else:
            self.calls.append(body)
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

    async def chat(self, client, chat, prompt, *, model="deepseek-flash", effort="high", **kwargs):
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
        image = (FIXTURES / "pattern-0.png").read_bytes()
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

    async def test_edit_starts_from_selected_turn_and_keeps_the_original(self):
        chat = await self.new(self.local)
        store = self.server.stores["local"]
        raw = (FIXTURES / "pattern-0.png").read_bytes()
        upload = dict(name="幼苗.png", data=base64.b64encode(raw).decode())
        self.answers = ["先前的回答", "旧答案", "不应复用的后续内容", "新答案"]
        first = await self.chat(self.local, chat, "首轮", images=[upload])
        edit = (await self.chat(self.local, chat, "旧问题", images=[upload]))[0]["user"]["id"]
        await self.chat(self.local, chat, "之后的问题")
        original = store.open(chat)
        events = await self.chat(self.local, chat, "新问题", edit=edit)
        branch = events[0]["chat"]["id"]
        self.assertNotEqual(chat, branch)
        self.assertEqual(store.index()["selected"], branch)
        self.assertEqual(store.open(chat, select=False), original)
        self.assertEqual(events[-1]["type"], "done", events)
        visible = store.open(branch)["messages"]
        self.assertEqual(len(visible), 4)
        self.assertEqual(visible[:2], events[0]["history"])
        self.assertNotEqual(visible[0]["id"], first[0]["user"]["id"])
        self.assertNotIn("旧问题", str(self.calls[-1]["input"]))
        self.assertNotIn("之后的问题", str(self.calls[-1]["input"]))
        self.assertIn("先前的回答", str(self.calls[-1]["input"]))
        self.assertIn("新问题", str(self.calls[-1]["input"]))
        store.delete(chat)
        for message in visible[::2]:
            self.assertEqual(store.image(branch, message["blocks"][1]["id"])[1], raw)

    async def test_edit_rechecks_model_and_key_for_restored_attachments(self):
        chat = await self.new(self.local)
        store = self.server.stores["local"]
        image = dict(name="豆苗.png", mime="image/png", data=(FIXTURES / "pattern-0.png").read_bytes())
        _, user, message, _ = store.begin(chat, "图中是什么？", [image])
        store.checkpoint(chat, message["id"], [], "done")
        before = store.index()
        payload = dict(chat=chat, model=web.bot.VISION_MODEL, effort="high", prompt="你是谁", edit=user["id"])
        with patch.object(web.bot.client, "api_key", web.bot.MISSING_KEY):
            result = await self.local.post("/chat", json=payload)
            self.assertEqual(result.status_code, 400)
            self.assertEqual(result.json()["error"], web.bot.KEY_HINT)
        result = await self.local.post("/chat", json=dict(payload, model="deepseek-v4-pro"))
        self.assertEqual(result.status_code, 400)
        self.assertIn("Pro 仅支持文本", result.json()["error"])
        self.assertEqual(store.index(), before)
        self.assertFalse(self.calls)

    async def test_edit_does_not_reapprove_plans_or_cross_chats(self):
        chat = await self.new(self.local)
        store = self.server.stores["local"]
        _, user, msg, _ = store.begin(chat, "计划")
        store.checkpoint(chat, msg["id"], [dict(type="plan", status="pending", steps=["读取文件"],
                                                web=False, version=1)], "done")
        _, execution, msg, _ = store.begin(chat, "确认执行计划", approval=dict(message=msg["id"], version=1))
        store.checkpoint(chat, msg["id"], [], "done")
        other = await self.new(self.local)
        before = store.index()
        for source, target, status in [(chat, execution["id"], 400), (other, user["id"], 404),
                                       (chat, msg["id"], 404)]:
            response = await self.local.post("/chat", json=dict(chat=source, prompt="新内容", edit=target,
                                                                 model="deepseek-flash", effort="high"))
            self.assertEqual(response.status_code, status)
        self.assertEqual(store.index(), before)
        self.assertFalse(self.calls)

    def add_artwork(self, store, source):
        raw = (FIXTURES / "pattern-1.png").read_bytes()
        name = "a" * 32 + ".png"
        folder = store.media_dir(source)
        folder.mkdir(parents=True)
        (folder / name).write_bytes(raw)
        _, _, reply, _ = store.begin(source, "画一张豆苗")
        media = dict(type="media", subject="豆苗", file=name, model=IMAGE)
        store.checkpoint(source, reply["id"], [media])
        store.checkpoint(source, reply["id"], [media], "done")
        return name, raw

    async def test_library_reference_is_scoped_and_survives_source_removal(self):
        source, guest = await self.new(self.local), await self.new(self.lan)
        store = self.server.stores["local"]
        name, raw = self.add_artwork(store, source)
        chat = await self.new(self.local)
        store.delete(source)
        self.assertEqual(store.library()[0]["size"], len(raw))
        ref = dict(library=name)
        for client, key, item, expected in [
            (self.lan, guest, ref, 404), (self.local, chat, dict(library="../"+name), 400),
            (self.local, chat, dict(library="a"*32 + ".mp4"), 400),
            (self.local, chat, dict(ref, data="fake"), 400),
        ]:
            result = await client.post("/chat", json=dict(chat=key, prompt="看图", model="deepseek-flash",
                                                           effort="low", images=[item]))
            self.assertEqual(result.status_code, expected)
        self.assertFalse(self.calls)
        self.answers = [("load_tools", {"group": "图片展示"}),
                        ("show_images", {"images": [dict(source="1", caption="已引用")]}), "已展示"]
        events = await self.chat(self.local, chat, "展示这张图片", images=[ref])
        self.assertEqual(events[-1]["type"], "done", events)
        self.assertEqual(self.calls[0]["input"][-1]["content"][0]["image_url"],
                         "data:image/png;base64," + base64.b64encode(raw).decode())
        saved = events[0]["user"]["blocks"][1]
        gallery, = [evt for evt in events if evt["type"] == "gallery"]
        self.assertEqual(gallery["items"][0]["id"], saved["id"])
        store.remove_item(name)
        self.assertEqual(store.image(chat, saved["id"])[1], raw)
        result = await self.local.post("/chat", json=dict(chat=chat, prompt="再看", model="deepseek-flash",
                                                          effort="low", images=[ref]))
        self.assertEqual(result.status_code, 404)

    async def test_lan_isolation(self):
        chat = await self.new(self.local)
        remote = await self.new(self.lan)
        index = (await self.lan.post("/api/index", json={})).json()
        self.assertEqual(list(index["modes"]), ["qa"])
        self.assertEqual([item["id"] for item in index["chats"]], [remote])
        self.assertEqual((await self.lan.post("/api/open", json={"chat": chat})).status_code, 404)
        self.assertEqual((await self.lan.post("/chat", json=dict(
            chat=remote, model="deepseek-flash", effort="high", mode="full", prompt="test"))).status_code, 403)
        self.answers = ["收到"]
        with patch.object(reply, "build_message", side_effect=AssertionError):
            result = await self.chat(self.lan, remote, "@settings.json", web=False)
        self.assertEqual(result[-1]["type"], "done")
        groups = self.calls[0]["tools"][0]["parameters"]["properties"]["group"]["enum"]
        self.assertEqual(set(groups), reply.REMOTE_GROUPS - {"Exa网页搜索与读取", "Tavily网页搜索与提取", "AnySearch网页搜索与提取"})
        self.assertEqual(self.calls[0]["input"][-1]["content"], "@settings.json")

    async def test_lan_cannot_load_notion(self):
        chat = await self.new(self.lan)
        self.assertNotIn("notion", web.ALLOWED_TOOLS)
        self.answers = [("load_tools", {"group": group}) for group in
                        ("Notion新建与编辑", "Notion搜索与读取", "Notion评论与历史")] + ["无权访问。"]
        with patch.object(mcp_servers.MCPPool, "get", AsyncMock()) as connect:
            events = await self.chat(self.lan, chat, "请搜索并读取 Notion 试验记录")
        self.assertEqual(events[-1]["type"], "done", events)
        connect.assert_not_awaited()
        for call in self.calls[1:]:
            self.assertIn("未知工具分类", str(call["input"][-1]["output"]))
            self.assertNotIn("Notion", str(call["tools"]))

    async def test_homepage_greeting_has_anonymous_fallback(self):
        with patch.dict(os.environ, {"SOY_GREETING_NAME": "小林"}):
            for client in (self.local, self.lan):
                self.assertIn("今天想聊点什么？", (await client.get("/")).text)
                self.assertNotIn("greeting_name", (await client.post("/api/index", json={})).json())

    async def test_access_and_static_files(self):
        for path in ("/", "/web.js", "/pet.js", "/assets/soybean.png", "/assets/palette.css", "/chat.css", "/markdown-it.js",
                     "/citations.js", "/clarification.js", "/activity.js", "/tasks.js", "/toolbox.js", "/settings.js", "/completions.js",
                     "/library.js", "/home.js", "/solar.js"):
            self.assertEqual((await self.local.get(path)).status_code, 200)
        for path in ("/agent_runtime.py", "/settings.json", "/chat_store.py", "/starters.js", "/model-viewer.min.js", "/scene.min.js"):
            self.assertEqual((await self.local.get(path)).status_code, 404)
        for headers in ({"origin": "http://example.org"}, {"x-soybean": ""},
                        {"x-soybean": self.server.local_key, "x-forwarded-for": "127.0.0.1"}):
            self.assertEqual((await self.lan.post("/api/quit", headers=headers, json={})).status_code, 403)
        self.assertFalse(self.server.closing.is_set())

    async def test_frontend_modules_are_all_registered(self):
        scripts = {str(p.relative_to(paths.UI)) for p in paths.UI.rglob("*.js")}
        self.assertEqual(scripts, {name for name, _ in assets.FILES.values()
                                   if name.endswith(".js") and not name.startswith("../")})
        self.assertEqual(len(assets.MODULES), len({Path(name).name for name in assets.MODULES}))
        for name in assets.MODULES:
            source = paths.UI / name
            result = await self.local.get("/" + name)
            self.assertEqual(result.status_code, 200, name)
            self.assertEqual(result.content, source.read_bytes())
        for forbidden in ("/soybuddy/web/server.py", "/soybuddy/protocol.py", "/.env", "/workspace/", "/tests/"):
            self.assertEqual((await self.local.get(forbidden)).status_code, 404)

    async def test_styles_revalidate_when_a_single_component_changes(self):
        css = paths.UI / "styles"
        self.assertEqual({p.stem for p in css.glob("*.css")}, {*assets.STYLES, "glass"})
        response = (await self.local.get("/chat.css")).raise_for_status()
        self.assertEqual(response.content, b"\n".join((css / (name + ".css")).read_bytes() for name in assets.STYLES))
        root = self.server.data
        (root / "styles").mkdir()
        first, second = root / "styles/a.css", root / "styles/b.css"
        first.write_bytes(b"body {}")
        second.write_bytes(b"form {}")
        with patch.object(assets, "UI", root), patch.object(assets, "STYLES", ("a", "b")):
            old = await self.local.get("/chat.css")
            headers = {"if-none-match": old.headers["etag"]}
            self.assertEqual((await self.local.get("/chat.css", headers=headers)).status_code, 304)
            second.write_bytes(b"form { color: green }")
            new = await self.local.get("/chat.css", headers=headers)
            self.assertEqual(new.status_code, 200)
            self.assertEqual(new.content, first.read_bytes() + b"\n" + second.read_bytes())
            self.assertNotEqual(new.headers["etag"], old.headers["etag"])

    async def test_only_static_assets_revalidate_by_encoding(self):
        first = (await self.local.get("/web.js", headers={"accept-encoding": "gzip"})).raise_for_status()
        tag = first.headers["etag"]
        self.assertEqual(first.headers["content-encoding"], "gzip")
        self.assertEqual(first.headers["vary"], "Accept-Encoding")
        self.assertEqual(first.headers["cache-control"], "no-cache")
        again = await self.local.get("/web.js", headers={"accept-encoding": "gzip", "if-none-match": tag})
        self.assertEqual((again.status_code, again.content), (304, b""))
        plain = await self.local.get("/web.js", headers={"accept-encoding": "identity", "if-none-match": tag})
        self.assertNotEqual(plain.headers["etag"], tag)
        self.assertEqual(plain.content, first.content)
        self.assertNotIn("etag", (await self.local.post("/api/index", json={})).headers)
        art = (await self.local.get("/assets/field-050.webp")).raise_for_status()
        self.assertEqual(art.headers["content-type"], "image/webp")
        self.assertNotIn("content-encoding", art.headers)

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
        with patch.object(paths, "WORKSPACE", root):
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

    async def test_next_message_is_scoped_read_only_and_text_only(self):
        chat = await self.new(self.lan)
        await self.new(self.local)
        store = self.server.browsers[self.lan.cookies["soy02"]]
        for decision in ("deny", "allow"):
            _, _, reply, _ = store.begin(chat, decision + "问题", [dict(name="附件", mime="image/png", data=b"secret")])
            store.set_scope(chat, reply["id"], decision)
            store.checkpoint(chat, reply["id"], [dict(type="text", text=decision + "回答" + "甲" * 900 + "结尾"),
                                                dict(type="tool", label="工具日志")], "done")
        before = store.open(chat, select=False)
        data = dict(chat=chat, message=reply["id"])
        self.assertEqual((await self.local.post("/api/predict", json=data)).status_code, 404)
        for bad in (dict(draft="未发送的草稿"), dict(images=[]), dict(message=None)):
            self.assertEqual((await self.lan.post("/api/predict", json=data | bad)).status_code, 400)
        self.assertEqual(self.director_calls, [])
        suggestion = "请把刚才的过程整理成一份检查清单。"
        self.plans = [dict(message=suggestion)]
        result = await self.lan.post("/api/predict", json=data)
        self.assertEqual(result.json(), dict(message=suggestion))
        call, = self.director_calls
        self.assertNotIn("tools", call)
        self.assertEqual(json.loads(call["input"]), [dict(role="user", content="allow问题"),
                         dict(role="assistant", content="allow回答" + "甲" * 393 + "…" + "甲" * 398 + "结尾")])
        self.assertEqual(store.open(chat, select=False), before)
        self.assertFalse(self.calls or self.server.jobs)

    async def test_image_generation_is_excluded_from_prediction(self):
        chat = await self.new(self.local)
        store = self.server.stores["local"]
        for block in (dict(type="media", file="a" * 32 + ".png", model=IMAGE),
                      dict(type="tool", name="generate_image", failed=True)):
            _, _, msg, _ = store.begin(chat, "画一张豆田插画")
            store.set_scope(chat, msg["id"], "allow")
            store.checkpoint(chat, msg["id"], [block], "done")
            result = await self.local.post("/api/predict", json=dict(chat=chat, message=msg["id"]))
            self.assertEqual(result.json(), dict(message=""))
        result = await self.local.post("/api/image-prompt", json=dict(chat=chat, prompt="画一张豆田插画"))
        self.assertEqual(result.status_code, 404)
        self.assertFalse(self.director_calls)

    async def test_prediction_requires_latest_success_and_valid_message(self):
        chat = await self.new(self.local)
        store = self.server.stores["local"]
        for status in ("done", "stopped", "error", "streaming"):
            _, _, reply, _ = store.begin(chat, "绘制水彩插画")
            store.set_scope(chat, reply["id"], "allow")
            data = dict(chat=chat, message=reply["id"])
            if status != "streaming":
                store.checkpoint(chat, reply["id"], [dict(type="text", text="水彩的特点是色彩通透。")], status)
            if status == "done":
                previous = data
                for invalid in (None, [], "甲" * 101, "绘制水彩插画", "读 @file.txt", "/quit", "内容\n更多内容"):
                    self.plans = [dict(message=invalid)]
                    result = await self.local.post("/api/predict", json=data)
                    self.assertEqual(result.json(), dict(message=""))
                self.assertNotIn("图片优化", self.director_calls[-1]["instructions"])
                self.assertIn("水彩的特点", self.director_calls[-1]["input"])
                self.director_calls.clear()
            else:
                for item in (data, previous):
                    result = await self.local.post("/api/predict", json=item)
                    self.assertEqual(result.json(), dict(message=""))
                self.assertFalse(self.director_calls)

    async def proposal(self, steps=None):
        chat = await self.new(self.local)
        self.answers = [("submit_plan", dict(steps=steps or ["写入旧版报告", "复核报告"]))]
        events = await self.chat(self.local, chat, "为试验准备两步计划", mode="Plan")
        self.assertEqual(events[-1]["type"], "done", events)
        self.assertEqual(events[-1]["plan"]["status"], "pending")
        self.assertFalse(any(e["type"] == "text" for e in events))
        return dict(chat=chat, message=events[0]["message"]["id"], version=1)

    async def execute_plan(self, data, status=200):
        result = await self.local.post("/api/execute-plan", json=dict(data, model="deepseek-flash", effort="high"))
        self.assertEqual(result.status_code, status, result.text[:300])
        return [json.loads(line) for line in result.text.splitlines()]

    async def test_plan_edit_approve_execute(self):
        data = await self.proposal()
        steps = ["将新报告写入分区.txt", "读取分区.txt 并核对"]
        save = await self.local.post("/api/plan-edit", json=dict(data, steps=steps))
        self.assertEqual(save.json()["plan"]["version"], 2)
        item = (await self.local.post("/api/open", json={"chat": data["chat"]})).json()
        self.assertEqual(item["messages"][-1]["blocks"][-1]["steps"], steps)
        await self.execute_plan(data, 409)
        data["version"] = 2
        file = self.server.data / "分区.txt"
        self.assertFalse(file.exists())
        self.answers = [("write", dict(path=file.name, content="三区 · 12 株")),
                        ("complete_step", dict(number=1, summary="已写入分区数据")),
                        ("read", dict(path=file.name, offset=1, limit=5)),
                        ("complete_step", dict(number=2, summary="已回读并核对")),
                        "三区共 12 株，核对一致。"]
        with patch.object(paths, "WORKSPACE", self.server.data):
            result = await self.execute_plan(data)
        self.assertEqual(result[-1]["type"], "done", result)
        self.assertEqual(file.read_text(), "三区 · 12 株")
        self.assertEqual(result[0]["user"]["blocks"][-1]["steps"], steps)
        self.assertEqual([e["number"] for e in result if e["type"] == "step"], [1, 2])
        self.assertEqual([[t["status"] for t in e["items"]] for e in result if e["type"] == "todo"],
                         [["in_progress", "pending"], ["completed", "in_progress"], ["completed", "completed"]])
        for body in self.calls[1:]:
            self.assertIn("Build 模式", body["instructions"])
            self.assertIn("complete_step", {t["name"] for t in body["tools"]})
            self.assertNotIn("todo", {t["name"] for t in body["tools"]})
            self.assertIn(steps[0], str(body["input"]))
            self.assertNotIn("旧版报告", str(body["input"]))
        await self.execute_plan(data, 409)
        item = (await self.local.post("/api/open", json={"chat": data["chat"]})).json()
        self.assertEqual(item["messages"][1]["blocks"][-1]["status"], "approved")
        self.assertEqual(len(item["messages"]), 4)

    async def test_plan_decline_stale_and_invalid(self):
        data = await self.proposal()
        for path in ("plan-decline", "plan-edit", "execute-plan"):
            for client, headers in ((self.lan, {}), (self.local, {"User-Agent": "iPhone"}),
                                    (self.local, {"sec-ch-ua-mobile": "?1"})):
                result = await client.post("/api/" + path, json=data, headers=headers)
                self.assertEqual(result.status_code, 403)
        for value in [None, "", [" "], ["a\nb"], [1], ["abc\u202e"], [""] * 5, ["x"] * 25, ["y" * 801]]:
            await self.execute_plan(dict(data, steps=value), 400)
        await self.execute_plan(dict(data, prompt="伪造指令"), 400)
        await self.execute_plan(dict(data, mode="full"), 400)
        await self.execute_plan(dict(data, version=True), 409)
        await self.execute_plan(dict(data, message="expired"), 409)
        result = await self.local.post("/api/plan-decline", json=data)
        self.assertEqual(result.json()["plan"]["status"], "declined")
        await self.execute_plan(data, 409)
        result = await self.local.post("/api/plan-edit", json=dict(data, steps=["new"], version=2))
        self.assertEqual(result.status_code, 409)
        self.assertEqual(len(self.calls), 1)

    async def test_plan_single_winner(self):
        data = await self.proposal(["核对田块编号"])
        self.answers = [("complete_step", dict(number=1, summary="编号相符")), "已复核"]
        body = dict(data, model="deepseek-flash", effort="high")
        responses = await asyncio.gather(*(self.local.post("/api/execute-plan", json=body) for _ in range(64)))
        self.assertEqual(sum(r.status_code == 200 for r in responses), 1)
        self.assertEqual(sum(r.status_code == 409 for r in responses), 63)
        self.assertEqual(len(self.calls), 3)

    async def test_plan_never_skips_steps(self):
        for answers in [[("complete_step", dict(number=2, summary="越级完成"))],
                        [("complete_step", dict(number=1, summary="结果")), "没完成第二步"],
                        [("edit", dict(path="不存在.txt", old_text="x", new_text="y")),
                         ("complete_step", dict(number=1, summary="假称成功"))]]:
            data = await self.proposal()
            self.answers = list(answers)
            with patch.object(paths, "WORKSPACE", self.server.data):
                result = await self.execute_plan(data)
            self.assertEqual(result[-1]["type"], "error", result)
            self.assertLess(len([e for e in result if e["type"] == "step"]), 2)
            await self.execute_plan(data, 409)

    async def test_plan_numbered_output_and_supersession(self):
        chat = await self.new(self.local)
        self.answers = ["1. 检查地块\n2. 整理数据", "本轮只提问"]
        events = await self.chat(self.local, chat, "列出方案", mode="plan")
        self.assertEqual(events[-1]["planIndex"], 0)
        self.assertEqual(events[-1]["plan"]["steps"], ["检查地块", "整理数据"])
        data = dict(chat=chat, message=events[0]["message"]["id"], version=1)
        response = await self.chat(self.local, chat, "换一个方向", mode="plan")
        self.assertNotIn("plan", response[-1])
        await self.execute_plan(data, 409)

    async def test_plan_rolls_back_on_failure_and_preserves_web_limit(self):
        chat = await self.new(self.local)
        self.answers = [("submit_plan", dict(steps=["读取编号"]))]
        events = await self.chat(self.local, chat, "不联网，做好计划", mode="plan")
        data = dict(chat=chat, message=events[0]["message"]["id"], version=1)
        with patch.object(web.Store, "_working", side_effect=web.RequestError("模拟磁盘写入失败", 503)):
            await self.execute_plan(data, 503)
        state = (await self.local.post("/api/open", json=dict(chat=chat))).json()
        self.assertEqual(len(state["messages"]), 2)
        self.assertEqual(state["messages"][-1]["blocks"][-1]["status"], "pending")
        self.answers = [("complete_step", dict(number=1, summary="编号一致")), "成功"]
        result = await self.execute_plan(dict(data, steps=["核对编号 @记录.txt"]))
        self.assertEqual(result[-1]["type"], "done")
        self.assertFalse(result[0]["message"]["webEnabled"])
        self.assertFalse(any(e["type"] == "tool" for e in result))
        self.assertEqual(result[0]["user"]["blocks"][-1]["steps"], ["核对编号 @记录.txt"])

    async def test_plan_abort_keeps_checkpoint_and_next_queue_permissions(self):
        data = await self.proposal(["确认编号", "导出结果"])
        chat = data["chat"]
        self.answers = [("complete_step", dict(number=1, summary="第七区编号正确")),
                        ("ask_clarification", dict(question="保存到哪里？", options=[])), "已中断操作。"]
        stream = asyncio.create_task(self.execute_plan(data))
        async with asyncio.timeout(3):
            while not self.server.jobs and not stream.done():
                await asyncio.sleep(0)
        snapshot = await self.pending_question(self.local, chat)
        self.assertEqual([t["status"] for t in snapshot["todos"]], ["completed", "in_progress"])
        self.assertEqual([b["number"] for b in snapshot["blocks"] if b["type"] == "step"], [1])
        await self.execute_plan(data, 409)
        queued = dict(chat=chat, model=web.bot.DEFAULT_MODEL, mode="qa", effort="low", prompt="汇报当前进度")
        (await self.local.post("/api/enqueue", json=queued)).raise_for_status()
        (await self.local.post("/api/control", json=dict(chat=chat, message=snapshot["id"], action="stop"))).raise_for_status()
        result = await asyncio.wait_for(stream, 3)
        self.assertEqual([e["type"] for e in result if e["type"] in ("done", "stopped")], ["stopped", "done"])
        self.assertIn("第七区编号正确", str(self.calls[-1]["input"]))
        self.assertIn("计划执行中断", str(self.calls[-1]["input"]))
        self.assertFalse({"write", "complete_step", "bash"} & {t["name"] for t in self.calls[-1]["tools"]})
        await self.execute_plan(data, 409)
        self.assertFalse(self.server.jobs)

    async def test_plan_stops_extra_actions_and_failed_reads(self):
        for calls in [[("read", dict(path="无记录.txt", offset=1, limit=5)),
                       ("complete_step", dict(number=1, summary="伪造核验结果"))],
                      [("complete_step", dict(number=1, summary="已确认")),
                       ("write", dict(path="多余.txt", content="禁止额外写入"))]]:
            data = await self.proposal(["检查记录"])
            self.answers = calls
            with patch.object(paths, "WORKSPACE", self.server.data):
                events = await self.execute_plan(data)
            self.assertEqual(events[-1]["type"], "error", events)
            self.assertFalse((self.server.data / "多余.txt").exists())
            self.assertNotIn("伪造核验结果", [e.get("summary") for e in events])

    async def test_plan_mode_reads_but_never_acts(self):
        chat = await self.new(self.local)
        config = (await self.local.post("/api/index", json={})).json()
        blocked = {"write", "edit", "bash", "generate_image"}
        planned = {name for group in config["tools"]["plan"].values() for name in group}
        self.assertTrue({"read", "find", "grep", "todo", "show_table"}.issubset(planned))
        self.assertFalse(planned & blocked)
        self.answers = [("load_tools", dict(group="执行命令")), ("load_tools", dict(group="图片生成")),
                        ("load_tools", dict(group="写入与编辑文件")), "先检查，再实施。"]
        result = await self.chat(self.local, chat, "为这份试验拟个计划", mode="Plan")
        self.assertEqual(result[-1]["type"], "done")
        for body in self.calls:
            self.assertIn("Plan 模式", body["instructions"])
            self.assertIn("不执行方案", body["instructions"])
            self.assertFalse(blocked & {t["name"] for t in body["tools"]})
        self.assertEqual(sum(e.get("failed", False) for e in result), 3)
        self.assertFalse(self.director_calls)
        for label, can_write in (("Build", True), ("ask", False), ("full", True), ("qa", False)):
            self.answers = ["完成"]
            result = await self.chat(self.local, chat, "复核操作范围", mode=label)
            self.assertEqual(result[-1]["type"], "done")
            self.assertEqual("bash" in {tool["name"] for tool in self.calls[-1]["tools"]}, can_write)

    async def test_mode_change_controls_file_writes_in_same_chat(self):
        chat = await self.new(self.local)
        target = self.server.data / "新建田块记录.txt"
        target.write_text("取样点 18")
        with patch.object(paths, "WORKSPACE", target.parent):
            for mode in ("Ask", "Plan", "Build", "Ask"):
                original = target.read_text()
                self.answers = [("read", dict(path=target.name, offset=1, limit=10)),
                                ("write", dict(path=target.name, content=original + " 已核对")), "完成。"]
                reply = await self.chat(self.local, chat, "读取并更新取样点记录", mode=mode)
                self.assertEqual(reply[-1]["type"], "done", reply[-1])
                self.assertIn(original, self.calls[-2]["input"][-1]["output"])
                self.assertEqual(target.read_text(), original + (" 已核对" if mode == "Build" else ""))
                self.assertEqual(any(e.get("name") == "write" for e in reply), mode == "Build")

    async def test_mobile_and_lan_only_receive_ask_even_when_default_is_build(self):
        web.bot.SETTINGS_FILE.write_text('{"mode":"Build"}')
        self.assertEqual((await self.local.post("/api/index", json={})).json()["mode"], "full")
        for client, headers in ((self.lan, {}), (self.local, {"User-Agent": "iPhone Mobile"}),
                                (self.local, {"Sec-CH-UA-Mobile": "?1"})):
            chat = await self.new(client)
            config = (await client.post("/api/index", headers=headers, json={})).json()
            self.assertEqual(config["mode"], "qa")
            self.assertEqual(config["modes"], {"qa": "Ask"})
            self.assertEqual(list(config["tools"]), ["qa"])
            for mode in ("full", "Build", "plan", "Plan", [], None):
                payload = dict(chat=chat, prompt="执行", model=web.bot.DEFAULT_MODEL, effort="high", mode=mode)
                for route in ("/chat", "/api/enqueue"):
                    self.assertEqual((await client.post(route, headers=headers, json=payload)).status_code, 403)
        self.assertFalse(self.calls)

    async def test_tool_catalog_is_scoped_and_does_not_connect(self):
        with patch.object(mcp_servers.MCPPool, "get", side_effect=AssertionError):
            local = (await self.local.post("/api/index", json={})).json()
            lan = (await self.lan.post("/api/index", json={})).json()
            self.assertEqual(local["modes"], {"qa": "Ask", "plan": "Plan", "full": "Build"})
            self.assertEqual(lan["modes"], {"qa": "Ask"})
            self.assertEqual(list(local["mcp"]), ["exa", "tavily", "anysearch"])
            self.assertEqual(list(lan["mcp"]), ["exa", "tavily", "anysearch"])
            self.assertNotIn("notion", str(lan["mcp"]))
            for service in local["mcp"].values():
                self.assertEqual(list(service["tools"].values()), ["网页搜索", "读取网页"])
            self.assertEqual(sum(len(service["tools"]) for service in local["mcp"].values()), 6)
            self.assertEqual(len({t for names in local["tools"]["full"].values() for t in names}), 18)
            self.assertNotIn("online", local)
            self.assertEqual(local["tools"]["qa"]["图片展示"], ["show_images"])
            self.assertEqual(local["custom_tools"], ["generate_image", "show_images", "show_table", "convert_live_photo",
                                                      "todo"])
            self.assertEqual(lan["custom_tools"], local["custom_tools"])
            lan_tools = {name for group in lan["tools"]["qa"].values() for name in group}
            self.assertEqual(lan_tools, set(lan["custom_tools"]) |
                             {name for service in lan["mcp"].values() for name in service["tools"]})
            for config in (local, lan):
                self.assertEqual(set(config["media"]), {"defaults", "image", "imageName", "ratios"})
                self.assertEqual(config["media"]["defaults"], {"image": "2K", "ratio": "auto"})
                for mode, groups in config["tools"].items():
                    if mode == "plan":
                        self.assertNotIn("图片生成", groups)
                    else:
                        self.assertEqual(groups["图片生成"], ["generate_image"])
                    self.assertNotIn("文生图", groups)
                    self.assertNotIn("文生视频", groups)
                    names = {name for group in groups.values() for name in group}
                    self.assertFalse({"get_weather", "calculate", "get_current_time"} & names)
                    self.assertNotIn("generate_3d", names)
                    self.assertNotIn("generate_video", names)
                    self.assertIn("show_table", names)
                    self.assertFalse(any(name.startswith("maps_") for name in names))
            self.assertNotIn("bash", str(lan["tools"]))
            with patch.dict(os.environ, {"AMAP_MAPS_API_KEY": "fake-private-key", "EXA_API_KEY": ""}):
                remote = await self.lan.post("/api/mcp", json={})
                enabled = {"exa": True, "tavily": False, "anysearch": False}
                self.assertNotIn("notion", remote.text)
                self.assertEqual(remote.json()["enabled"], {k: enabled[k] for k in web.SEARCH_SERVICES})
                self.assertNotIn("tools", remote.json())
                self.assertEqual(remote.json()["exa"], "optional")
                status = await self.local.post("/api/mcp", json={})
                self.assertNotIn("online", status.json())
                self.assertEqual(status.json()["enabled"], enabled)
                self.assertNotIn("notion", status.text)
                self.assertNotIn("fake-private-key", status.text)
            with patch.dict(os.environ, {"EXA_API_KEY": "secret"}):
                status = await self.local.post("/api/mcp", json={})
                self.assertEqual(status.json(), {"exa": "configured", "tavily": "unconfigured", "anysearch": "optional", "enabled": enabled})
                self.assertNotIn("secret", status.text)
            self.server.jobs["test"] = SimpleNamespace(db=self.server.stores["local"],
                                                       pool=SimpleNamespace(servers={"exa": object()}))
            self.assertEqual((await self.local.post("/api/mcp", json={})).json()["exa"], "connected")
            self.assertNotEqual((await self.lan.post("/api/mcp", json={})).json()["exa"], "connected")
            self.server.jobs.clear()

    async def test_removed_model_falls_back_and_cannot_be_requested(self):
        flash, pro = "deepseek-flash", "deepseek-v4-pro"
        settings = {"model": "qwen4-35b-a3b", "reasoning_effort": {flash: "max", pro: "low"}}
        with patch.object(web.bot, "_read_settings", return_value=settings):
            index = (await self.local.post("/api/index", json={})).json()
        levels = ["off", "low", "high", "max"]
        self.assertEqual(index["models"], [
            dict(id=flash, label="DeepSeek-V4.1-Flash-1214", efforts=levels, effort="max",
                 context_window=1_048_576, vision=True),
            dict(id=pro, label="DeepSeek-V4-Pro-0813", efforts=levels, effort="low",
                 context_window=1_048_576, vision=False),
        ])
        self.assertEqual(list(index["efforts"]), [flash, pro])
        self.assertEqual(index["model"], flash)
        chat = (await self.local.post("/api/new", json={})).json()["id"]
        for model, effort in (("qwen4-35b-a3b", "high"), ("kimi-k3.1-pro", "high"), (pro, "default"),
                              ("deepseek-v4.1-flash-1214", "high"), (flash, "xhigh")):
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
                chat=chat, prompt="你好", model="deepseek-flash", effort="high"))
        self.assertEqual(result.status_code, 400)
        self.assertEqual(result.json()["error"], web.bot.KEY_HINT)
        self.assertEqual(self.calls, [])
        for path in ("/.env", "/.git/config", "/docs/index.html"):
            self.assertEqual((await self.local.get(path)).status_code, 404)

    async def test_basic_questions_are_short_and_permission_aware(self):
        async def answer(client, prompt, **options):
            events = await self.chat(client, await self.new(client), prompt, **options)
            self.assertEqual(events[-1]["type"], "done")
            return "".join(e["text"] for e in events if e["type"] == "text")

        with patch.object(web.bot.client, "api_key", web.bot.MISSING_KEY), patch.dict(os.environ, ANT_LING_API_KEY=""):
            self.assertEqual(await answer(self.lan, "你是谁？"), "我是 SoyBuddy（豆伴），你的 AI 助手。")
            self.assertIn(web.bot.MODEL_LABELS[web.bot.DEFAULT_MODEL], await answer(self.lan, "请问，你是什么模型？"))
            self.assertIn(IMAGE, await answer(self.local, "你用什么模型生图"))
            remote = await answer(self.lan, "你有哪些工具")
            self.assertIn("Exa", remote)
            self.assertNotRegex(remote, "文件|执行命令|图片生成|Notion")
            local = await answer(self.local, "你能做什么", mode="full", web=False)
            self.assertIn("执行命令", local)
            self.assertNotRegex(local, "Exa|Notion")
        self.assertFalse(self.calls)
        self.answers = ["这是复合问题。"]
        await answer(self.local, "你是谁？再介绍一下你使用的模型。")
        self.assertIn(web.bot.MODEL_LABELS[web.bot.DEFAULT_MODEL], self.calls[-1]["instructions"])

    async def test_key_settings_update_existing_client_and_private_env(self):
        chat = await self.new(self.local)
        await self.new(self.lan)
        self.answers = ["旧", "新", "禁用"]
        await self.chat(self.local, chat, "测试")
        self.assertNotIn("Tavily网页搜索与提取", str(self.calls[-1]["tools"]))
        env = self.server.env_path
        self.assertEqual(env, self.server.data / ".env")
        env.write_text("# 保留注释\nOTHER=100\nEXA_API_KEY=old")
        for path in ("providers", "save-key", "import-skill"):
            resp = await self.lan.post("/api/" + path, json={"service": "deepseek", "key": "sk-test-secret"})
            self.assertEqual(resp.status_code, 403)
        for service, value in [("unknown", "arg-secret"), ("qwen", "sk-ws-old-secret"), ("deepseek", "arg-secret\nNAME=value"),
                               ("deepseek", "sk-sp-unsupported"), ("deepseek", "sk-studio-test"), ("tavily", "wrong-prefix"), ("ling", None), ("exa", "")]:
            resp = await self.local.post("/api/save-key", json={"service": service, "key": value})
            self.assertEqual(resp.status_code, 400)
            self.assertNotIn("arg-secret", resp.text)
        self.assertEqual(env.read_text(), "# 保留注释\nOTHER=100\nEXA_API_KEY=old")
        for service, variable in web.provider_settings.VARIABLES.items():
            key = {"deepseek": "sk-", "ling": "sk-studio-", "tavily": "tvly-"}.get(service, "") + "test-secret-" + service
            resp = await self.local.post("/api/save-key", json={"service": service, "key": key})
            self.assertEqual(resp.json(), {"ok": True})
            self.assertEqual(os.environ[variable], key)
            self.assertIn(variable + "=" + key, env.read_text())
        self.assertEqual(env.stat().st_mode & 0o777, 0o600)
        self.assertIn("# 保留注释\nOTHER=100\n", env.read_text())
        self.assertNotIn("=old", env.read_text())
        self.assertEqual(mcp_servers.server_config("exa")[1], {"x-api-key": "test-secret-exa"})
        self.assertEqual(mcp_servers.server_config("tavily"),
                         ("https://mcp.tavily.com/mcp/", {"Authorization": "Bearer tvly-test-secret-tavily"}))
        self.assertEqual((await self.local.post("/api/providers", json={})).json(), {"deepseek": True, "ling": True})
        for client in self.local, self.lan:
            index = await client.post("/api/index", json={})
            self.assertEqual(index.json()["settings"], client is self.local)
            self.assertNotIn("test-secret", index.text)
            states = await client.post("/api/mcp", json={})
            self.assertEqual(states.json()["tavily"], "configured")
            self.assertNotIn("baidu", states.json())
            self.assertNotIn("test-secret", states.text)
        await self.chat(self.local, chat, "测试")
        self.assertEqual(self.authorization, ["Bearer test", "Bearer sk-test-secret-deepseek"])
        self.assertNotIn("Tavily网页搜索与提取", str(self.calls[-1]["tools"]))
        self.assertIn("Exa网页搜索与读取", str(self.calls[-1]["tools"]))
        await self.chat(self.local, chat, "不联网", web=False)
        self.assertNotIn("Tavily网页搜索与提取", str(self.calls[-1]["tools"]))
        self.assertNotIn("Exa网页搜索与读取", str(self.calls[-1]["tools"]))

    async def test_key_settings_reject_symlinks(self):
        await self.new(self.local)
        target = self.server.data / "other"
        target.write_text("unrelated")
        self.server.env_path.symlink_to(target)
        result = await self.local.post("/api/save-key", json={"service": "deepseek", "key": "sk-test-secret"})
        self.assertEqual(result.status_code, 500)
        self.assertNotIn("test-secret", result.text)
        self.assertEqual(target.read_text(), "unrelated")
        self.assertEqual(web.bot.client.api_key, "test")

    async def test_bundled_creator_and_its_example(self):
        root = web.ROOT / "skills" / "skill-creator"
        self.enterContext(patch.object(web.skill_catalog, "ROOT", root.parent))
        self.server = web.Web(self.server.data)
        local = await self.browser(True)
        lan = await self.browser(False)
        guide = self.server.skills[True]["skill-creator"]
        self.assertEqual(guide.title, "创建技能")
        for client in (local, lan):
            chat = await self.new(client)
            self.answers = ["请描述要复用的工作。"]
            events = await self.chat(client, chat, "$skill-creator")
            self.assertEqual(events[-1]["type"], "done")
            self.assertIn(guide.body, self.calls[-1]["instructions"])
            self.assertIn(guide.metadata(), (await client.post("/api/index", json={})).json()["skills"])
        draft = guide.body.split("```skill\n", 1)[1].split("```", 1)[0]
        result = await local.post("/api/import-skill", json={"source": draft})
        self.assertEqual(result.json()["name"], "field-rounds")
        self.assertNotIn("field-rounds", self.server.skills[False])
        shadow = await local.post("/api/import-skill", json={"source": (root / "SKILL.md").read_text()})
        self.assertEqual(shadow.status_code, 400)

    async def test_import_skill_local_persistent_no_overwrite(self):
        chat = await self.new(self.local)
        await self.new(self.lan)
        source = "\ufeff---\r\nname: notes\r\ndescription: 调查记录\r\n---\r\n按日期排列记录。"
        for bad in (None, "", "x" * 32769, source.replace("notes", "../outside"),
                    source.replace("notes", "[oops"), source.replace("description", "missing")):
            self.assertEqual((await self.local.post("/api/import-skill", json={"source": bad})).status_code, 400)
        result = await self.local.post("/api/import-skill", json={"source": source})
        self.assertEqual(result.json(), dict(name="notes", title="notes", description="调查记录"))
        result = await self.local.post("/api/import-skill", json={"source": source + "覆盖"})
        self.assertEqual(result.status_code, 400)
        self.assertEqual((await self.lan.post("/api/skill", json={"name": "notes"})).status_code, 404)
        self.assertEqual((await self.lan.post("/api/index", json={})).json()["skills"], [])
        self.assertEqual(web.Web(self.server.data).skills[True]["notes"].body, "按日期排列记录。")
        self.answers = ["完成"]
        await self.chat(self.local, chat, "$notes 整理")
        self.assertIn("按日期排列记录。", self.calls[-1]["instructions"])

    async def test_tavily_returns_sources(self):
        chat = await self.new(self.local)
        os.environ["TAVILY_API_KEY"] = "tvly-test"
        self.server.mcp_settings.select("tavily")
        server = MCPServerStreamableHttp(params={"url": "https://example.invalid"})
        server.list_tools = AsyncMock(return_value=[
            Tool(name=name, inputSchema={"type": "object", "properties": {}})
            for name in mcp_servers.ALLOWED_TOOLS["tavily"]])
        url = "https://example.org/article"
        server.call_tool = AsyncMock(side_effect=[
            CallToolResult(content=[TextContent(type="text", text=json.dumps({"results": [{"url": url}]}, ensure_ascii=False))]),
            CallToolResult(content=[TextContent(type="text", text="正文")])])
        self.answers = [("load_tools", {"group": "Tavily网页搜索与提取"}),
                        ("tavily_search", {"query": "大豆"}), ("tavily_extract", {"urls": [url]}), "【1】"]
        with patch.object(mcp_servers.MCPPool, "get", AsyncMock(return_value=server)) as connect:
            events = await self.chat(self.local, chat, "用 Tavily 查询大豆资料")
        connect.assert_awaited_once_with("tavily")
        self.assertEqual(events[-1]["type"], "done")
        self.assertEqual([e["sourceIds"] for e in events if "sourceIds" in e], [[1], [1]])

    async def test_anysearch_anonymous_and_numbered_sources(self):
        chat = await self.new(self.lan)
        headers = {"X-Anysearch-Client": "mcp/1.0.0"}
        self.assertEqual(mcp_servers.server_config("anysearch"), ("https://api.anysearch.com/mcp", headers))
        with patch.dict(os.environ, ANYSEARCH_API_KEY="test-anysearch"):
            self.assertEqual(mcp_servers.server_config("anysearch")[1], headers | {"Authorization": "Bearer test-anysearch"})
        self.server.mcp_settings.select("anysearch")
        self.assertFalse(self.server.mcp_settings.enabled("exa"))
        server = MCPServerStreamableHttp(params={"url": "https://example.invalid"})
        server.list_tools = AsyncMock(return_value=[
            Tool(name=name, inputSchema={"type": "object", "properties": {}})
            for name in mcp_servers.ALLOWED_TOOLS["anysearch"]])
        url = "https://example.org/article"
        server.call_tool = AsyncMock(side_effect=[
            CallToolResult(content=[TextContent(type="text", text=f"### 1. 大豆\n- **URL**: {url}\n- 摘要")]),
            CallToolResult(content=[TextContent(type="text", text=json.dumps({"url": url, "content": "正文"}))])])
        self.answers = [("search", {"query": "大豆"}), ("extract", {"url": url}), "【1】"]
        with patch.object(mcp_servers.MCPPool, "get", AsyncMock(return_value=server)) as connect:
            events = await self.chat(self.lan, chat, "联网查询大豆资料")
        connect.assert_awaited_once_with("anysearch")
        self.assertEqual(len(self.calls), 3)
        for call in self.calls:
            self.assertNotIn("batch_search", call["instructions"])
            self.assertIn("search", {tool["name"] for tool in call["tools"]})
            self.assertNotIn("score", {tool["name"] for tool in call["tools"]})
        self.assertEqual(events[-1]["type"], "done")
        self.assertEqual([e["sourceIds"] for e in events if "sourceIds" in e], [[1], [1]])
        self.assertEqual([e["items"] for e in events if e["type"] == "sources"],
                         [[dict(id=1, title="大豆", source=url)]])

    async def test_explicit_search_only_prepares_permitted_tools(self):
        chat = await self.new(self.local)
        server = MCPServerStreamableHttp(params={"url": "https://example.invalid"})
        server.list_tools = AsyncMock(return_value=[
            Tool(name=name, inputSchema={"type": "object", "properties": {}})
            for name in ("web_search_exa", "web_fetch_exa", "agent_run", "unknown")])
        server.call_tool = AsyncMock()
        self.answers = ["已了解。"] * 5
        with patch.object(mcp_servers.MCPPool, "get", AsyncMock(return_value=server)) as connect:
            await self.chat(self.local, chat, "请介绍联网查询的原理")
            await self.chat(self.local, chat, "不要联网查询")
            await self.chat(self.local, chat, "联网查询年度降水，其实不要联网")
            await self.chat(self.local, chat, "联网查询年度降水", web=False)
            connect.assert_not_awaited()
            await self.chat(self.local, chat, "请帮我联网查询年度降水并对比")
        connect.assert_awaited_once_with("exa")
        server.call_tool.assert_not_awaited()
        names = [tool["name"] for tool in self.calls[-1]["tools"]]
        self.assertIn("web_search_exa", names)
        self.assertIn("show_table", names)
        self.assertIn("web_fetch_exa", names)
        self.assertFalse(set(names) & {"agent_run", "unknown"})
        self.assertTrue(all("web_search_exa" not in str(body["tools"]) for body in self.calls[:-1]))

    async def test_preparation_failure_falls_back_to_lazy_search(self):
        chat = await self.new(self.lan)
        server = MCPServerStreamableHttp(params={"url": "https://example.invalid"})
        server.list_tools = AsyncMock(return_value=[
            Tool(name="web_search_exa", inputSchema={"type": "object", "properties": {}})])
        self.answers = [("load_tools", {"group": "Exa网页搜索与读取"}), "完成"]
        with patch.object(mcp_servers.MCPPool, "get", AsyncMock(side_effect=[TimeoutError(), server])):
            events = await self.chat(self.lan, chat, "联网查询大豆资料")
        self.assertEqual(events[-1]["type"], "done", events)
        self.assertNotIn("web_search_exa", str(self.calls[0]["tools"]))
        self.assertIn("web_search_exa", str(self.calls[1]["tools"]))

    async def test_media_rules_follow_the_loaded_tool_once(self):
        chat = await self.new(self.local)
        generate = ("load_tools", {"group": "图片生成"})
        display = ("load_tools", {"group": "图片展示"})
        self.answers = [generate, generate, display, "已确认工具。", "下一轮"]
        events = await self.chat(self.local, chat, "检查工具")
        self.assertEqual(events[-1]["type"], "done", events)
        await self.chat(self.local, chat, "下一轮")
        rules = [call["instructions"] for call in self.calls]
        self.assertIn("计费", rules[0])
        self.assertNotIn("show_table", [tool["name"] for tool in self.calls[0]["tools"]])
        self.assertEqual([s.count("本轮没有参考图") for s in rules], [0, 1, 1, 1, 0])
        self.assertEqual([s.count("本轮附图共") for s in rules], [0, 0, 0, 1, 0])
        self.assertIn("取消或失败后停止", rules[1])

    async def test_repeat_search_reuses_only_successful_evidence_for_one_turn(self):
        chat = await self.new(self.local)
        server = MCPServerStreamableHttp(params={"url": "https://example.invalid"})
        server.list_tools = AsyncMock(return_value=[
            Tool(name="web_search_exa", inputSchema={"type": "object", "properties": {}})])
        article = CallToolResult(content=[TextContent(type="text", text="Title: 试验站\nURL: https://example.org/a\nText: 原始数据")])
        server.call_tool = AsyncMock(side_effect=[
            CallToolResult(content=[TextContent(type="text", text="搜索失败")]),
            CallToolResult(content=[TextContent(type="text", text="暂无资料")]), article, article, article])
        load = ("load_tools", {"group": "Exa网页搜索与读取"})
        search = ("web_search_exa", dict(query="地块", count=3))
        self.answers = [load, search, search, search, ("web_search_exa", dict(count=3, query="地块")),
                        ("web_search_exa", dict(query="地块", count=5)), "已核对【1】。", load, search, "新结果【1】。"]
        with patch.object(mcp_servers.MCPPool, "get", AsyncMock(return_value=server)):
            events = await self.chat(self.local, chat, "核实产量")
            self.assertEqual(events[-1]["type"], "done", events)
            self.assertEqual(server.call_tool.await_count, 4)
            self.assertEqual(sum(e["type"] == "sources" for e in events), 1)
            self.assertEqual([e["sourceIds"] for e in events if "sourceIds" in e], [[1], [1], [1]])
            self.assertEqual(sum("已复用" in e.get("label", "") for e in events), 1)
            context = self.calls[5]["input"]
            self.assertEqual(str(context).count("原始数据"), 1)
            self.assertIn("本轮相同检索", str(context[-1]["output"]))
            self.assertIn("【1】", str(context[-1]["output"]))
            self.assertNotIn("https://example.org/a", str(context[-1]["output"]))
            await self.chat(self.local, chat, "重新检索")
            self.assertEqual(server.call_tool.await_count, 5)

    def test_search_reuse_expires_and_stops_after_compaction(self):
        index = SourceIndex()
        args = json.dumps(dict(query="大豆"))
        with patch("soybuddy.agent.sources.time.monotonic", return_value=1000):
            index.register("a", dict(url="https://example.org"), name="search", arguments=args)
            self.assertIsNotNone(index.reuse_search("search", args, "b"))
            self.assertIsNone(index.reuse_search("search", "not-json", "c"))
            for name in ("notion-search", "tavily_research", "agent_run", "extract", "score"):
                index.register(name, dict(url="https://example.org"), name=name, arguments=args)
                self.assertIsNone(index.reuse_search(name, args, name + "-2"))
        with patch("soybuddy.agent.sources.time.monotonic", return_value=1090):
            self.assertIsNone(index.reuse_search("search", args, "d"))
            index.register("e", dict(url="https://example.org"), name="search", arguments=args)
            index.annotate(SimpleNamespace(input=[]), trimmed=True)
            self.assertIsNone(index.reuse_search("search", args, "f"))

    async def test_disable_search_overrides_reuse(self):
        chat = await self.new(self.lan)
        server = MCPServerStreamableHttp(params={"url": "https://example.invalid"})
        server.list_tools = AsyncMock(return_value=[
            Tool(name="web_search_exa", inputSchema={"type": "object", "properties": {}})])
        server.call_tool = AsyncMock(return_value=CallToolResult(content=[
            TextContent(type="text", text="URL: https://example.org")]))
        search = ("web_search_exa", dict(query="大豆"))
        self.answers = [("load_tools", {"group": "Exa网页搜索与读取"}), search, search, "完成"]

        async def disable(request):
            if len(self.calls) == 2:
                self.server.mcp_settings.select(None)
            return await self.respond(request)

        with patch.object(mcp_servers.MCPPool, "get", AsyncMock(return_value=server)), patch.object(self.transport, "handler", disable):
            events = await self.chat(self.lan, chat, "核对记录")
        self.assertEqual(events[-1]["type"], "done", events)
        server.call_tool.assert_awaited_once()
        self.assertEqual([e["failed"] for e in events if e.get("name") == "web_search_exa"], [False, True])
        self.assertIn("已关闭", str(self.calls[-1]["input"][-1]["output"]))

    async def test_loop_timing_is_opt_in_local_and_has_no_content(self):
        chat = await self.new(self.lan)
        self.answers = [("show_table", dict(title="测试数据", columns=["序号"], rows=[["1"]])), "专用测试回答", "再次确认"]
        self.usage = [(85, 7), (106, 10)]
        with patch("builtins.print") as log:
            with patch.dict(os.environ, SOY_LOOP_TIMING="1"):
                events = await self.chat(self.lan, chat, "请用表格展示保密内容", effort="max")
            with patch.dict(os.environ, SOY_LOOP_TIMING="0"):
                await self.chat(self.lan, chat, "新问题")
        self.assertEqual(events[-1]["type"], "done", events)
        self.assertNotIn("modelMs", str(events))
        lines = [entry.args[1] for entry in log.call_args_list if entry.args[0] == "[loop]"]
        self.assertEqual(len(lines), 1)
        self.assertNotRegex(lines[0], "保密内容|测试数据|专用测试回答|" + chat)
        timing = json.loads(lines[0])
        self.assertEqual((timing["modelCalls"], timing["inputTokens"], timing["outputTokens"]), (2, 191, 17))
        self.assertLessEqual(timing["firstTextMs"], timing["totalMs"])
        self.assertEqual(timing["tools"]["show_table"]["calls"], 1)
        self.assertTrue(all(call["reasoning"]["effort"] == "max" for call in self.calls[:2]))

    async def test_mcp_migration_does_not_reactivate_retired_tools(self):
        await self.new(self.local)
        path = self.server.mcp_settings.path
        for saved in ({"search": "baidu"}, {"search": "exa", "tools": {"web_fetch_exa": False}},
                      {"search": "exa", "tools": []}, {"search": None}):
            path.write_text(json.dumps(saved))
            self.assertIsNone(web.MCPSettings(path).search)
        path.write_text('{"search":"anysearch","notion":true,"tools":{"notion-search":true,"score":true}}')
        old = web.MCPSettings(path)
        self.assertTrue(old.enabled("anysearch"))
        self.assertFalse(old.tool_enabled("anysearch", "score"))
        self.assertFalse(old.tool_enabled("anysearch", "batch_search"))
        self.assertFalse(old.enabled("notion"))
        self.assertEqual((await self.local.post("/api/mcp-select", json=dict(service="exa", tool="score"))).status_code, 400)
        with patch.dict(os.environ, EXA_API_KEY="test"):
            self.assertEqual(mcp_servers.server_config("exa")[0].split("?tools=")[1], "web_search_exa,web_fetch_exa")

    async def test_mcp_selection_exclusive_persistent_and_local_only(self):
        chat, remote = await self.new(self.local), await self.new(self.lan)

        async def select(service, status=200, client=self.local):
            response = await client.post("/api/mcp-select", json=dict(service=service))
            self.assertEqual(response.status_code, status, response.text)
            return response.json().get("enabled")

        await select("exa", 403, self.lan)
        for invalid in (False, "unknown", [], "tavily"):
            await select(invalid, 400)
        self.assertTrue(self.server.mcp_settings.enabled("exa"))
        os.environ["TAVILY_API_KEY"] = "tvly-fake"
        active = await select("tavily")
        self.assertEqual(active, dict(exa=False, tavily=True, anysearch=False))
        self.assertEqual((await self.lan.post("/api/mcp", json={})).json()["enabled"],
                         {k: active[k] for k in web.SEARCH_SERVICES})
        saved = web.Web(self.server.data).mcp_settings
        self.assertFalse(saved.enabled("notion"))
        self.assertTrue(saved.enabled("tavily"))
        self.assertFalse(saved.enabled("exa"))
        self.assertNotIn("tvly-fake", saved.path.read_text())
        self.answers = ["完成"] * 4
        for client, thread, mode in ((self.local, chat, "full"), (self.lan, remote, "qa")):
            await self.chat(client, thread, "测试", mode=mode)
            self.assertIn("Tavily网页搜索与提取", str(self.calls[-1]["tools"]))
            self.assertNotIn("Exa", str(self.calls[-1]["tools"]))
            self.assertNotIn("Notion", str(self.calls[-1]["tools"]))
        await self.chat(self.local, chat, "仅用已有资料", web=False)
        self.assertNotIn("Tavily", str(self.calls[-1]["tools"]))
        self.assertEqual(await select("exa"), dict(exa=True, tavily=False, anysearch=False))
        self.assertEqual(await select(None), dict(exa=False, tavily=False, anysearch=False))
        await self.chat(self.local, chat, "测试")
        self.assertNotIn("网页", str(self.calls[-1]["tools"]))
        with patch("soybuddy.integrations.mcp_servers.os.replace", side_effect=OSError):
            await select("anysearch", 500)
        self.assertFalse(self.server.mcp_settings.enabled("anysearch"))
        self.assertEqual(await select("anysearch"), dict(exa=False, tavily=False, anysearch=True))

    async def test_turn_cannot_reuse_disabled_mcp(self):
        chat = await self.new(self.local)
        server = MCPServerStreamableHttp(params={"url": "https://example.invalid"})
        server.list_tools = AsyncMock(return_value=[
            Tool(name="web_search_exa", inputSchema={"type": "object", "properties": {}})])
        server.call_tool = AsyncMock()
        self.answers = [("load_tools", {"group": "Exa网页搜索与读取"}), ("web_search_exa", {}), "完成"]
        original = self.respond

        async def disable_before_call(request):
            if len(self.calls) == 1:
                self.server.mcp_settings.select("anysearch")
            return await original(request)

        with patch.object(mcp_servers.MCPPool, "get", AsyncMock(return_value=server)), \
                patch.object(self.transport, "handler", disable_before_call):
            events = await self.chat(self.local, chat, "查找资料")
        self.assertEqual(events[-1]["type"], "done")
        self.assertTrue(any(e.get("failed") and e.get("name") == "web_search_exa" for e in events))
        server.call_tool.assert_not_awaited()

    async def test_mcp_required_fields_checked_before_request(self):
        chat = await self.new(self.local)
        server = MCPServerStreamableHttp(params={"url": "https://example.invalid"})
        schema = dict(type="object", properties={"query": {"type": "string"}, "objective": {"type": "string"}},
                      required=["query", "objective"])
        server.list_tools = AsyncMock(return_value=[Tool(name="web_search_exa", inputSchema=schema)])
        server.call_tool = AsyncMock(return_value=CallToolResult(content=[TextContent(type="text", text="无结果")]))
        self.answers = [("load_tools", {"group": "Exa网页搜索与读取"}),
                        ("web_search_exa", {"query": "大豆"}), ("web_search_exa", {"query": "大豆", "objective": " "}),
                        ("web_search_exa", {"query": "大豆", "objective": "试验"}), "完成"]
        with patch.object(mcp_servers.MCPPool, "get", AsyncMock(return_value=server)):
            events = await self.chat(self.local, chat, "查找资料")
        self.assertEqual(events[-1]["type"], "done")
        self.assertEqual([e["failed"] for e in events if e.get("name") == "web_search_exa"], [True, True, False])
        server.call_tool.assert_awaited_once()

    async def test_combined_picture_budget(self):
        chat = await self.new(self.local)
        folder = FIXTURES
        data = base64.b64encode((folder / "pattern-1.png").read_bytes()).decode()
        images = [dict(name=f"图片{i}.png", data=data) for i in range(web.MAX_IMAGES)]
        prompt = "参考 @pattern-0.png 重新画一张"
        with patch.object(paths, "WORKSPACE", folder):
            events = await self.chat(self.local, chat, prompt, images=images)
        self.assertFalse(self.calls or self.director_calls)
        self.assertEqual(events[-1]["type"], "error")
        self.assertIn("合计", events[-1]["error"])

    async def test_notion_preset_and_login_removed(self):
        for client in self.local, self.lan:
            chat = await self.new(client)
            self.assertNotIn("notion", (await client.post("/api/index", json={})).text.lower())
            self.assertEqual((await client.post("/api/notion-login", json=dict(chat=chat))).status_code, 404)
        self.assertFalse(web.MCPSettings().enabled("notion"))
        with self.assertRaises(ValueError):
            mcp_servers.server_config("notion")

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

    async def test_todo_live_plan_and_hidden_details(self):
        chat = await self.new(self.local)
        plan = [dict(content="核对输入", status="completed"), dict(content="计算", status="in_progress")]
        finished = [dict(t, status="completed") for t in plan]
        self.answers = [("todo", dict(todos=plan)), ("load_tools", {"group": "表格展示"}),
                        ("todo", dict(todos=[])), ("todo", dict(todos=finished)), "已完成。"]
        events = await self.chat(self.local, chat, "分步计算")
        self.assertEqual(events[-1]["type"], "done", events)
        self.assertEqual([e["items"] for e in events if e["type"] == "todo"], [plan, finished])
        self.assertEqual([e["failed"] for e in events if e.get("name") == "todo"], [False, True, False])
        for call in self.calls:
            names = {t["name"] for t in call["tools"]}
            self.assertTrue({"todo", "ask_clarification"} <= names)
            self.assertNotIn("subagent", names)
            self.assertNotIn("子智能体", call["instructions"])
        self.assertIn("1/2", self.calls[1]["input"][-1]["output"])
        self.assertNotIn("核对输入", str((await self.local.post("/api/open", json=dict(chat=chat))).json()))

    async def test_invalid_todo_arguments_stay_private(self):
        chat = await self.new(self.local)
        self.answers = [("todo", dict(todos=[dict(content="内部步骤", status="unknown")])), "请核对步骤。"]
        events = await self.chat(self.local, chat, "检查参数")
        self.assertEqual(events[-1]["type"], "done", events)
        self.assertEqual(len(self.calls), 2)
        self.assertEqual([e["failed"] for e in events if e["type"] == "tool"], [True])
        self.assertNotIn("内部步骤", str(events))
        self.assertFalse(any(e["type"] in ("agents", "pulse", "todo") for e in events))

    async def test_obsolete_activity_hidden_without_rewriting_history(self):
        chat = await self.new(self.local)
        db = self.server.stores["local"]
        _, _, reply, _ = db.begin(chat, "旧记录")
        old = [dict(type="agents", items=[]), dict(type="pulse", text="仍在分析问题"),
               dict(type="tool", name="subagent", label="此前的分工")]
        keep = [dict(type="tool", name="read", label="已读取"), dict(type="text", text="已核对。")]
        db.checkpoint(chat, reply["id"], old + keep, "done")
        self.assertEqual(db.open(chat)["messages"][-1]["blocks"], keep)
        with db.connection() as conn:
            raw = conn.execute("SELECT blocks FROM messages WHERE id=?", (reply["id"],)).fetchone()[0]
        self.assertEqual(json.loads(raw), old + keep)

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
        await consume_stream(result, output.append, output.append)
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
            job.saved = time.monotonic()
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

    async def test_queued_reference_survives_removal_and_edit(self):
        chat = await self.new(self.local)
        store = self.server.stores["local"]
        name, raw = self.add_artwork(store, chat)
        started, release = asyncio.Event(), asyncio.Event()

        async def generate(job):
            started.set()
            await release.wait()
            job.write("已收到")

        with patch.object(web.Reply, "generate", generate):
            stream = asyncio.create_task(self.chat(self.local, chat, "当前问题"))
            await asyncio.wait_for(started.wait(), 2)
            try:
                payload = dict(chat=chat, model=web.bot.VISION_MODEL, effort="high", prompt="看看这张图",
                               images=[dict(library=name)])
                (await self.local.post("/api/enqueue", json=payload)).raise_for_status()
                store.remove_item(name)
            finally:
                release.set()
            events = await asyncio.wait_for(stream, 3)
            last = [e["user"] for e in events if e["type"] == "start"][-1]
            self.assertEqual(store.image(chat, last["blocks"][1]["id"])[1], raw)
            with patch.object(Path, "hardlink_to", side_effect=OSError("different devices")):
                branch = (await self.chat(self.local, chat, "请描述构图", edit=last["id"]))[0]["chat"]["id"]
        store.delete(chat)
        self.assertEqual((store.media_dir(branch) / name).read_bytes(), raw)
        self.assertEqual(store.library(), [])
        edited = store.open(branch)["messages"][-2]
        self.assertEqual(store.image(branch, edited["blocks"][1]["id"])[1], raw)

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
                           preset=dict(image="1K", ratio="auto"))
            result = (await self.local.post("/api/enqueue", json=payload)).raise_for_status().json()
            first = result["waiting"][0]
            self.assertEqual((await self.lan.post("/api/enqueue", json=payload)).status_code, 403)
            self.assertEqual((await self.lan.post("/api/promote", json=dict(chat=chat, item=first["id"]))).status_code, 409)
            image = base64.b64encode((FIXTURES / "pattern-0.png").read_bytes()).decode()
            payload["preset"].update(image="2K", ratio="9:16")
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
            dict(image="2K", ratio="auto"), dict(image="1K", ratio="auto"),
            dict(image="2K", ratio="9:16")])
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

    async def test_stalled_tools_stop_and_next_turn_starts_clean(self):
        chat = await self.new(self.local)
        for batch in ([("load_tools", {"group": "表格展示"})] * 4,
                      [("load_tools", {"group": "表格展示"}), ("load_tools", {"group": "图片展示"})] * 4,
                      [("unavailable", {})] * 4):
            self.answers = list(batch) + ["不应到达"]
            events = await asyncio.wait_for(self.chat(self.local, chat, "重复工具"), 5)
            self.assertEqual(events[-1]["type"], "error", events[-1])
            self.assertIn("相同结果", events[-1]["error"])
            self.assertFalse(self.server.jobs)
            self.answers = ["恢复正常"]
            self.assertEqual((await self.chat(self.local, chat, "继续"))[-1]["type"], "done")
            self.assertNotIn("重复工具", str(self.calls[-1]["input"]))

    async def test_budget_bounds_changing_calls_even_with_approval(self):
        chat = await self.new(self.local)
        self.answers = [("bash", dict(command=f"printf {i}", timeout=1)) for i in range(8)] + ["不应到达"]
        with patch.object(reply, "MAX_MODEL_CALLS", 4), patch.object(paths, "WORKSPACE", self.server.data):
            events = await asyncio.wait_for(self.chat(self.local, chat, "按顺序输出数字", mode="full"), 6)
        self.assertEqual(events[-1]["type"], "error")
        self.assertIn("上限", events[-1]["error"])
        self.assertEqual(len(self.calls), 4)
        self.assertFalse(self.server.jobs)

    async def test_duplicate_tool_id_never_repeats_side_effect(self):
        chat = await self.new(self.local)
        target = self.server.data / "calls.txt"
        self.answers = [("bash", dict(command="echo ok >> calls.txt", timeout=2))] * 2 + ["错误"]
        async def duplicate(request):
            response = await self.respond(request)
            return httpx.Response(200, headers={"content-type": "text/event-stream"},
                                  content=response.content.replace(b"call_2", b"call_1"))
        with patch.object(self.transport, "handler", duplicate), patch.object(paths, "WORKSPACE", self.server.data):
            events = await self.chat(self.local, chat, "执行一次测试", mode="full")
        self.assertEqual(target.read_text(), "ok\n")
        self.assertEqual(events[-1]["type"], "error")
        self.assertIn("重复", events[-1]["error"])

    async def test_queue_limit_rejects_without_stopping_current_job(self):
        chat = await self.new(self.local)
        self.answers = [("ask_clarification", dict(question="测试？", options=[])), "排队完成"]
        stream = asyncio.create_task(self.chat(self.local, chat, "第一条"))
        msg = await self.pending_question(self.local, chat)
        payload = dict(chat=chat, model=web.bot.DEFAULT_MODEL, effort="high", prompt="第二条")
        with patch.object(web, "MAX_QUEUE_BYTES", 1):
            self.assertEqual((await self.local.post("/api/enqueue", json=payload)).status_code, 429)
        (await self.local.post("/api/enqueue", json=payload)).raise_for_status()
        with patch.object(web, "MAX_QUEUE", 1):
            over = await self.local.post("/api/enqueue", json=dict(payload, interrupt=True))
            self.assertEqual(over.status_code, 429)
        self.assertFalse(stream.done())
        (await self.local.post("/api/control", json=dict(chat=chat, message=msg["id"], action="stop"))).raise_for_status()
        events = await asyncio.wait_for(stream, 4)
        self.assertEqual([e["type"] for e in events if e["type"] in ("stopped", "done")], ["stopped", "done"])

    async def test_model_failure_stays_private_and_next_request_recovers(self):
        chat = await self.new(self.local)
        for failure, expected in [(401, "验证失败"), (429, "限流"),
                                  (httpx.ConnectError, "连接"), (httpx.ReadTimeout, "超时")]:
            async def unavailable(request):
                if isinstance(failure, int):
                    return httpx.Response(failure, json={"error": {"message": "private diagnostic"}})
                raise failure("private diagnostic", request=request)

            with patch.object(self.transport, "handler", unavailable):
                failed = await asyncio.wait_for(self.chat(self.local, chat, "模拟断线"), 5)
            self.assertEqual(failed[-1]["type"], "error")
            self.assertIn(expected, failed[-1]["error"])
            self.assertNotIn("private diagnostic", str(failed))
            self.assertFalse(self.server.jobs)
            self.answers = ["正常"]
            self.assertEqual((await self.chat(self.local, chat, "重连"))[-1]["type"], "done")
            self.assertNotIn("模拟断线", str(self.calls[-1]["input"]))

    async def test_mcp_structured_errors_and_malformed_results(self):
        for value in ({"error": {"code": 403, "detail": "do-not-log"}}, [{"isError": True, "text": "do-not-log"}]):
            message, failed = summarize_result(value, "search")
            self.assertTrue(failed)
            self.assertNotIn("do-not-log", message)
        self.assertEqual(primary("[" * 2000 + "]" * 2000), "")

    async def test_explicit_offline_excludes_web_even_when_model_tries_loading(self):
        chat = await self.new(self.local)
        self.answers = [("load_tools", {"group": "Exa网页搜索与读取"}), "仅用给定资料"]
        with patch.object(mcp_servers.MCPPool, "get", AsyncMock()) as connect:
            events = await self.chat(self.local, chat, "请不要联网，整理这段材料")
        connect.assert_not_awaited()
        self.assertEqual(events[-1]["type"], "done")
        self.assertNotIn("Exa", str(self.calls[0]["tools"]))
        self.assertIn("不可获取网络图片", self.calls[0]["instructions"])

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
        with patch.object(mcp_servers.MCPPool, "get", AsyncMock(side_effect=[None, server])) as connect:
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
        skill_tool = next(t for t in self.calls[0]["tools"] if t["name"] == "load_skill")
        self.assertEqual(skill_tool["parameters"]["properties"]["name"]["enum"], [skill.name])
        events = await self.chat(self.local, chat, f"${skill.name} 整理会议记录")
        self.assertIn(skill.body, self.calls[-1]["instructions"])
        self.assertEqual([e["subject"] for e in events if e.get("name") == "load_skill"], [skill.title])

    async def test_tool_group_is_not_a_skill(self):
        skill = web.skill_catalog.Skill("notes", "记录整理", "整理会议记录", "按议题提取负责人。")
        self.server.skills[True][skill.name] = skill
        chat = await self.new(self.local)
        self.answers = [("load_skill", {"name": "图片生成"}), "收到"]
        await self.chat(self.local, chat, "生成图片")
        output = self.calls[1]["input"][-1]["output"]
        self.assertIn("工具分类", output)
        self.assertIn("load_tools", output)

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

    async def test_public_history_preserves_table_across_turns(self):
        chat = await self.new(self.local)
        table = dict(title="产量", columns=["地块", "单产"], rows=[["东田", "518"]])
        self.answers = [("load_tools", {"group": "表格展示"}), ("show_table", table), "整理完毕。", "东田"]
        await self.chat(self.local, chat, "展示数据")
        await self.chat(self.local, chat, "哪个地块？")
        items = self.calls[-1]["input"]
        self.assertEqual(items[0]["role"], "user")
        self.assertIn("518", items[1]["content"])
        self.assertIn("整理完毕", items[1]["content"])

    async def test_old_provider_compaction_is_never_sent_to_deepseek(self):
        chat = await self.new(self.local)
        self.answers = [("load_tools", {"group": "表格展示"}), "第一轮结论", "已继续"]
        events = await self.chat(self.local, chat, "需要保留的记录")
        store = self.server.stores["local"]
        with store.connection(True) as db:
            db.execute("CREATE TABLE chat_compaction (chat TEXT, through TEXT, items TEXT)")
            db.execute("INSERT INTO chat_compaction VALUES(?,?,?)", (chat, events[0]["message"]["id"],
                       json.dumps([dict(type="compaction", encrypted_content="opaque-state")])))
        await self.chat(self.local, chat, "继续")
        for call in self.calls:
            self.assertNotIn("context_management", call)
            self.assertNotIn("opaque-state", str(call))
            self.assertIn("需要保留的记录", str(call["input"]))
        self.assertIn("第一轮结论", str(self.calls[-1]["input"]))
        self.assertNotIn("opaque-state", str(store.open(chat)))

    async def test_context_uses_model_window_and_each_stream_usage(self):
        chat = await self.new(self.local)
        index = (await self.local.post("/api/index", json={})).json()
        self.assertEqual(index["context"]["limit"], 1_048_576)
        self.assertEqual(index["context"]["threshold"], 786_432)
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
        for effort, size in (("high", web.INPUT_LIMIT), ("off", web.INPUT_LIMIT)):
            response = await self.local.post("/chat", json=dict(
                chat=chat, model=web.bot.DEFAULT_MODEL, effort=effort, prompt="豆" * (size * 10 // 6 + 1)))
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
        self.answers = ["答复" + "乙" * 1_297_000, "好的", "收到"]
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
        photo = (FIXTURES / "pattern-0.png").read_bytes()
        self.answers = ["说明" + "数" * 1_320_000 + "最终结论", "已知"]
        events = await self.chat(self.local, chat, "记录图片", images=[
            dict(name="soy.png", data=base64.b64encode(photo).decode())])
        self.assertEqual(events[-1]["type"], "done")
        self.assertTrue(events[-1]["context"]["compacted"])
        await self.chat(self.local, chat, "接着说")
        self.assertNotIn("base64", str(self.calls[-1]["input"]))
        self.assertIn("最终结论", str(self.calls[-1]["input"]))
        store = self.server.stores["local"]
        self.assertEqual(store.image(chat, events[0]["user"]["blocks"][1]["id"])[1], photo)
        self.assertEqual(len(store.open(chat)["messages"][1]["blocks"][0]["text"]), 1320006)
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
        data = dict(chat=chat, prompt="画一张豆苗", model=web.bot.DEFAULT_MODEL, effort="high",
                    preset=dict(image="4K", video="480P", duration=5))
        self.assertEqual((await self.local.post("/chat", json=data)).status_code, 400)
        self.assertFalse(self.calls)

    async def test_generated_media_and_history(self):
        await self.check_generated_media(self.local, self.lan)

    async def test_lan_generated_media_and_history(self):
        other_lan = await self.browser(False)
        await self.check_generated_media(self.lan, self.local, other_lan)

    async def test_image_edit_uses_only_current_references_in_order(self):
        chat = await self.new(self.lan)
        files = []
        for color in ("blue", "red", "green"):
            buf = BytesIO()
            Image.new("RGB", (20, 14), color).save(buf, "PNG")
            files.append(dict(name=f"private-{color}.png", data=base64.b64encode(buf.getvalue()).decode()))
        brief = "把图1的背景换成图2的颜色，保留「春分」\n统一视角、大小比例和光影方向，让交界处自然过渡。"
        self.answers = ["蓝色", ("load_tools", {"group": "图片生成"}), ("generate_image", {"prompt": brief}),
                        "已完成", ("load_tools", {"group": "图片生成"}), ("generate_image", {"prompt": "新画一朵花"}), "完成"]
        self.plans = [dict(ratio="3:2", detail="保留主体轮廓"), dict(ratio="1:1", as_is=True)]
        requests = []

        def respond(request):
            requests.append(request)
            return httpx.Response(200, json={"data": [{"b64_json": files[0]["data"]}]})

        with patch.dict(os.environ, ANT_LING_API_KEY="test"), patch(
                "soybuddy.media.media_tools.AsyncClient", side_effect=lambda **kw: httpx.AsyncClient(transport=httpx.MockTransport(respond))):
            await self.chat(self.lan, chat, "这是什么颜色？", images=files[:1])
            self.assertFalse(requests or self.director_calls)
            events = await self.chat(self.lan, chat, brief, images=files[1:])
            self.assertEqual(events[-1]["type"], "done", events)
            await self.chat(self.lan, chat, "新画一朵花")

        edit, text_only = requests
        self.assertEqual(str(edit.url), "https://api.ant-ling.com/v1/images/edits")
        self.assertEqual(edit.headers["authorization"], "Bearer test")
        form = BytesParser(policy=policy.default).parsebytes(
            f'Content-Type: {edit.headers["content-type"]}\r\n\r\n'.encode() + edit.content)
        fields, uploads = {}, []
        for part in form.iter_parts():
            name = part.get_param("name", header="content-disposition")
            if part.get_filename():
                self.assertEqual((name, part.get_content_type()), ("image[]", "image/png"))
                uploads.append(part.get_payload(decode=True))
            else:
                fields[name] = part.get_payload(decode=True).decode()
        self.assertEqual(uploads, [base64.b64decode(f["data"]) for f in files[1:]])
        self.assertNotIn(b"private-", edit.content)
        self.assertEqual(fields, dict(model="Ming-Image-0.2-Design", prompt=brief + "\n保留主体轮廓",
                                      size="2496x1664", output_format="png", response_format="b64_json"))
        direction, pure = self.director_calls
        text, *pictures = direction["input"][0]["content"]
        self.assertEqual(json.loads(text["text"])["brief"], brief)
        self.assertEqual([p["image_url"] for p in pictures], ["data:image/png;base64," + f["data"] for f in files[1:]])
        self.assertIn("2 张参考图", next(e["scale"] for e in events if e["type"] == "media"))
        self.assertNotIn("base64", str(events))
        self.assertIsInstance(pure["input"], str)
        self.assertEqual(text_only.url.path, "/v1/images/generations")
        self.assertEqual(json.loads(text_only.content)["prompt"], "新画一朵花")

    async def test_image_edit_combines_upload_and_local_mention(self):
        chat = await self.new(self.local)
        root = self.server.data
        Image.new("RGB", (12, 12), "blue").save(root / "样图.png")
        data = base64.b64encode((FIXTURES / "pattern-0.png").read_bytes()).decode()
        self.answers = [("load_tools", {"group": "图片生成"}), ("generate_image", {"prompt": "按图2风格转绘图1"}), "已完成"]
        with patch.object(paths, "WORKSPACE", root), patch.dict(os.environ, ANT_LING_API_KEY="test"), \
                patch("soybuddy.media.media_tools._generate", return_value=base64.b64decode(data)) as generate:
            events = await self.chat(self.local, chat, "按 @样图.png 的风格转绘上传的图", images=[dict(data=data)])
        self.assertEqual(events[-1]["type"], "done", events)
        refs = generate.await_args.kwargs["references"]
        direction = json.loads(self.director_calls[-1]["input"][0]["content"][0]["text"])
        self.assertEqual(direction["original"], "按 图2 的风格转绘上传的图")
        self.assertEqual(len(refs), 2)
        self.assertEqual(refs[0], "data:image/png;base64," + data)
        self.assertNotEqual(refs[0], refs[1])
        self.assertEqual(list(refs), [p["image_url"] for p in self.calls[0]["input"][-1]["content"]
                                      if p["type"] == "input_image"])

    async def test_missing_image_mention_cannot_silently_fall_back_to_text_generation(self):
        chat = await self.new(self.local)
        self.answers = [("load_tools", {"group": "图片生成"}), "请重新附图。"]
        with patch.object(paths, "WORKSPACE", self.server.data), patch("soybuddy.media.media_tools.AsyncClient") as client:
            events = await self.chat(self.local, chat, "把 @missing.png 转绘成水彩")
        self.assertTrue(any(e.get("failed") and "missing.png" in e["label"] for e in events))
        self.assertNotIn("图片生成", self.calls[0]["tools"][0]["parameters"]["properties"]["group"]["enum"])
        self.assertNotIn("generate_image", [tool["name"] for tool in self.calls[-1]["tools"]])
        client.assert_not_called()

    async def check_generated_media(self, client, *others):
        chat = await self.new(client)
        for other in others:
            await self.new(other)
        image = (FIXTURES / "pattern-0.png").read_bytes()
        requests = []
        encoded = base64.b64encode(image).decode()

        def respond(request):
            requests.append(request)
            return httpx.Response(200, json={"data": [{"b64_json": encoded}]})

        self.plans = [dict(detail="逆光下的绒毛", shot="低机位构图")]
        self.answers = [
            ("load_tools", {"group": "图片生成"}), ("generate_image", {"prompt": "大豆插画 3:4"}),
            "生成完成。", "收到。",
        ]
        with patch.dict(os.environ, ANT_LING_API_KEY="test-media-key"), \
                patch("soybuddy.media.media_tools.AsyncClient", side_effect=lambda **kw: httpx.AsyncClient(transport=httpx.MockTransport(respond))):
            stream = asyncio.create_task(self.chat(client, chat, "生成插画", web=False))
            events = await asyncio.wait_for(stream, 3)
        self.assertEqual(events[-1]["type"], "done", events)
        media = [e for e in events if e["type"] == "media"]
        self.assertEqual([e["model"] for e in media], ["Ming-Image-0.2-Design"], events)
        self.assertEqual([r.method for r in requests], ["POST"])
        self.assertEqual(str(requests[0].url), "https://api.ant-ling.com/v1/images/generations")
        self.assertEqual(requests[0].headers["Authorization"], "Bearer test-media-key")
        self.assertNotIn("X-DashScope-Async", requests[0].headers)
        payload = json.loads(requests[0].content)
        director, = self.director_calls
        self.assertIn("Ming-Image-0.2-Design", director["instructions"])
        self.assertEqual(director["model"], web.bot.DEFAULT_MODEL)
        self.assertEqual(director["reasoning"]["effort"], "none")
        self.assertNotIn("tools", director)
        self.assertEqual(json.loads(director["input"]), dict(brief="大豆插画 3:4", original="生成插画", model=payload["model"],
                                                            parameters=dict(resolution="2K", ratio="3:4")))
        image_prompt = "大豆插画 3:4\n逆光下的绒毛\n低机位构图"
        self.assertEqual(payload, dict(model="Ming-Image-0.2-Design", prompt=image_prompt, size="1824x2432",
                                       output_format="png", response_format="b64_json"))
        self.assertEqual([event["prompt"] for event in events if "prompt" in event], [image_prompt])
        self.assertNotIn(encoded, str(events) + str(self.calls))
        self.assertNotIn("test-media-key", str(events) + str(self.calls))
        saved = (await client.post("/api/open", json=dict(chat=chat))).json()["messages"][-1]
        self.assertEqual([b for b in saved["blocks"] if b["type"] == "media"], media)
        photo_times, = [b["timingsMs"] for b in saved["blocks"] if "timingsMs" in b]
        self.assertEqual(set(photo_times), {"prepare", "request", "save"})
        self.assertNotRegex(str(self.calls), "timingsMs|逆光下的绒毛|低机位构图")

        # 模拟升级前已保存在对话中的视频，仍应支持拖动、下载及资料空间权限隔离。
        store = self.server.browsers[client.cookies["soy02"]]
        video = (FIXTURES / "clip.mp4").read_bytes()
        name, brief = "a" * 32 + ".mp4", "历史幼苗视频"
        (store.media_dir(chat) / name).write_bytes(video)
        _, _, reply, _ = store.begin(chat, brief)
        store.set_scope(chat, reply["id"], "allow")
        block = dict(type="media", file=name, model="Kling 4.5 Preview", scale="480P · 9:16 · 11 秒 · 有声")
        blocks = [dict(type="tool", name="generate_video", subject=brief, label=block["scale"]), block]
        store.checkpoint(chat, reply["id"], blocks)
        store.checkpoint(chat, reply["id"], blocks, "done")
        photo, clip = [f"/media/{chat}/{e['file']}" for e in [*media, block]]
        self.assertEqual((await client.get(photo)).content, image)
        for path in (photo, clip):
            for other in others:
                self.assertEqual((await other.get(path)).status_code, 404)
            self.assertEqual((await client.get(path, headers={"sec-fetch-site": "cross-site"})).status_code, 403)
        part = await client.get(clip, headers={"Range": "bytes=4-11"})
        self.assertEqual(part.status_code, 206)
        self.assertEqual(part.content, video[4:12])
        await self.chat(client, chat, "谢谢")
        history = str(self.calls[-1]["input"])
        self.assertNotRegex(str(events) + history, r"¥|估价|预估")
        self.assertNotRegex(history, r"\[已生成(图片|视频)\]")
        for label in ("图片已交付", "视频已交付", "2K · 3:4", block["scale"]):
            self.assertIn(label, history)
        items = (await client.post("/api/library", json={})).json()
        self.assertEqual([item["file"] for item in items], [name, media[0]["file"]])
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

    async def test_on_demand_images_with_text_and_history(self):
        chat = await self.new(self.lan)
        raw = (FIXTURES / "pattern-0.png").read_bytes()
        upload = dict(name="参考.png", data=base64.b64encode(raw).decode())
        self.answers = [("load_tools", {"group": "图片展示"}),
                        ("show_images", {"images": [dict(source="1", caption="附图"),
                                                     dict(source="wiki:Soybean", caption="大豆植株")]}),
                        "图文说明。", "已对比"]
        with patch("httpx.AsyncClient.stream", side_effect=AssertionError) as network:
            events = await self.chat(self.lan, chat, "展示这张图和大豆植株的配图。", images=[upload])
        self.assertEqual(events[-1]["type"], "done", events)
        network.assert_not_called()
        self.assertNotIn("show_images", {t["name"] for t in self.calls[0]["tools"]})
        self.assertIn("show_images", {t["name"] for t in self.calls[1]["tools"]})
        self.assertNotIn("generate_image", {t["name"] for t in self.calls[1]["tools"]})
        self.assertNotIn("base64", str(events))
        gallery, = [item for item in events if item["type"] == "gallery"]
        first, = gallery["items"]
        self.assertEqual(first["id"], events[0]["user"]["blocks"][1]["id"])
        self.assertEqual(first["caption"], "附图")
        path = f"/images/{chat}/{first['id']}"
        self.assertEqual((await self.lan.get(path)).content, raw)
        guest = await self.browser(False, login=False)
        guest.cookies["soy02"] = self.lan.cookies["soy02"]
        self.assertEqual((await guest.get(path)).status_code, 403)
        saved = (await self.lan.post("/api/open", json={"chat": chat})).json()
        self.assertIn(gallery, saved["messages"][-1]["blocks"])
        self.assertEqual((await self.lan.post("/api/library", json={})).json(), [])
        await self.chat(self.lan, chat, "对比一下")
        self.assertIn("[已展示图片]附图", str(self.calls[-1]["input"]))
        self.assertNotIn("show_images", {t["name"] for t in self.calls[-1]["tools"]})
        await self.lan.post("/api/clear", json={"chat": chat})
        self.assertEqual((await self.lan.get(path)).status_code, 404)

    async def test_image_display_local_mention_no_network_or_path_resolution(self):
        chat = await self.new(self.local)
        root = self.server.data
        Image.new("RGB", (12, 12), "blue").save(root / "样图.png")
        self.answers = [("load_tools", {"group": "图片展示"}),
                        ("show_images", {"images": [dict(source="1", caption="本轮附图"),
                                                    dict(source="wiki:Soybean", caption="禁止联网"),
                                                    dict(source="/private.png", caption="其他本机路径")]}),
                        "已展示。"]
        with patch.object(paths, "WORKSPACE", root):
            events = await self.chat(self.local, chat, "展示 @样图.png 并配说明", web=False)
        gallery, = [item for item in events if item["type"] == "gallery"]
        item, = gallery["items"]
        self.assertEqual(item["caption"], "本轮附图")
        path = f"/images/{chat}/{item['id']}"
        self.assertEqual((await self.local.get(path)).headers["content-type"], "image/png")
        self.assertEqual((await self.lan.get(path)).status_code, 403)

    async def test_display_reuses_read_image_only_in_same_local_turn(self):
        chat = await self.new(self.local)
        name = str(self.server.data / "样图.png")
        Image.new("RGB", (10, 20), "green").save(name)
        display = [("load_tools", {"group": "图片展示"}),
                   ("show_images", {"images": [dict(source=name, caption="样图")]})]
        self.answers = [("read", {"path": name}), *display, "配图说明。", *display, "请重新读取。"]
        events = await self.chat(self.local, chat, "读取并展示本地图片", web=False)
        gallery, = [item for item in events if item["type"] == "gallery"]
        item, = gallery["items"]
        self.assertEqual(item["caption"], "样图")
        self.assertNotIn(name, str(item))
        events = await self.chat(self.local, chat, "只展示这轮的图", web=False)
        self.assertFalse(any(e["type"] == "gallery" for e in events))

    async def test_old_gallery_hides_only_web_items(self):
        chat = await self.new(self.local)
        store = self.server.stores["local"]
        _, _, msg, _ = store.begin(chat, "旧记录")
        store.set_scope(chat, msg["id"], "allow")
        local = dict(id="a" * 32, caption="本地", link="")
        remote = dict(id="b" * 32, caption="网页", link="https://example.org/a.png")
        store.checkpoint(chat, msg["id"], [dict(type="gallery", items=[remote, local]),
                                           dict(type="gallery", items=[], unavailable=[remote])], "done")
        self.assertEqual(store.open(chat)["messages"][-1]["blocks"], [dict(type="gallery", items=[local])])
        self.assertNotIn("网页", str(store.prediction_context(chat, msg["id"])))

    async def test_display_rejects_untrusted_or_private_images(self):
        chat = await self.new(self.lan)
        self.answers = [("load_tools", {"group": "图片展示"}),
                        ("show_images", {"images": [dict(source="https://127.0.0.1/a", caption="回环地址"),
                                                    dict(source="https://unknown.example/a", caption="未知网址"),
                                                    dict(source="file:///private.png", caption="本机路径")]}),
                        "图片不可用。"]
        with patch("httpx.AsyncClient.stream", side_effect=AssertionError) as network:
            events = await self.chat(self.lan, chat, "请展示 https://127.0.0.1/a")
        network.assert_not_called()
        self.assertTrue(any(b.get("failed") and b.get("name") == "show_images" for b in events), events)
        self.assertFalse(any(b["type"] == "gallery" for b in events))

    async def test_on_demand_table_direct_retry(self):
        chat = await self.new(self.local)
        table = dict(title="记录", columns=["编号", "结果"], rows=[["甲", "1"], ["乙", "2"]])
        self.answers = [("show_table", dict(table, rows=[["错列"]])),
                        ("show_table", table),
                        "完成。", "收到"]
        events = await self.chat(self.local, chat, "请用表格展示")
        self.assertIn("show_table", {t["name"] for t in self.calls[0]["tools"]})
        self.assertEqual(len(self.calls), 3)
        self.assertEqual([e for e in events if e["type"] == "table"], [dict(type="table", **table)], events)
        await self.chat(self.local, chat, "上一张表有几条？")
        self.assertIn("已展示表格", str(self.calls[-1]["input"]))

    async def test_media_failure_does_not_publish_files_or_resubmit(self):
        chat = await self.new(self.local)
        self.answers = [
            ("load_tools", {"group": "图片生成"}),
            ("generate_image", {"prompt": "晨光"}),
            ("generate_image", {"prompt": "晨光"}),
            "图片生成失败。",
        ]
        calls = []

        def denied(request):
            calls.append(request)
            return httpx.Response(403, json={"code": "AccessDenied", "message": "private server details"})

        with patch.dict(os.environ, ANT_LING_API_KEY="test-media-key"), \
                patch("soybuddy.media.media_tools.AsyncClient", side_effect=lambda **kw: httpx.AsyncClient(transport=httpx.MockTransport(denied))):
            stream = asyncio.create_task(self.chat(self.local, chat, "生成一张图片", mode="full"))
            events = await asyncio.wait_for(stream, 3)
        self.assertEqual([r.method for r in calls], ["POST"])
        self.assertEqual(json.loads(calls[0].content)["size"], "2048x2048")
        self.assertNotIn("private server details", str(events) + str(self.calls))
        self.assertFalse(any(e["type"] == "media" for e in events))
        failure = next(e for e in events if e["type"] == "tool" and e["name"] == "generate_image")
        self.assertTrue(failure["failed"])
        self.assertIn("HTTP 403", failure["label"])

    def test_activity_identifies_unsuccessful_operations(self):
        for name, text in [("bash", "退出码 124\n命令执行超时"), ("edit", "未修改。请读取原文。"),
                           ("read", "offset 和 limit 必须为正整数。")]:
            self.assertTrue(summarize_result(text, name)[1])
        self.assertFalse(summarize_result("退出码 0\n完成", "bash")[1])
        self.assertFalse(summarize_result("退出码 7\n手册", "read")[1])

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

    async def test_image_suggestions_are_offered_before_generation(self):
        brief = "豆田海报，标题「春耕」"
        original = "帮我画一张豆田海报，标题必须是「春耕」"
        suggestion = "在右下角加一小束麦穗。"
        reason = "呼应收获主题。"
        raw = (FIXTURES / "pattern-0.png").read_bytes()
        change = "改成竖版 3:4，只画豆苗"
        for decision in ("采用建议", "不采用", change, "不采用\n" + change, "取消"):
            chat = await self.new(self.local)
            self.answers = [("load_tools", {"group": "图片生成"}), ("generate_image", {"prompt": brief}), "完成"]
            # 即使模型把可选项也写进基础方案，拒绝后也不能带入最终提示词。
            shot = "标题居中" + (suggestion if decision == "不采用" else "")
            self.plans = [dict(ratio="1:1", detail="逆光下的绒毛", shot=shot,
                               suggestion=suggestion, reason=reason)]
            if decision.endswith(change):
                self.plans.append(dict(ratio="1:1", detail="单株豆苗"))
            with patch.dict(os.environ, ANT_LING_API_KEY="test"), \
                    patch("soybuddy.media.media_tools._generate", return_value=raw) as generate:
                stream = asyncio.create_task(self.chat(self.local, chat, original))
                msg = await self.pending_question(self.local, chat)
                pending = msg["clarification"]
                self.assertIn(suggestion, pending["question"])
                self.assertIn(reason, pending["question"])
                self.assertEqual(pending["options"], ["采用建议", "不采用"])
                self.assertEqual(json.loads(self.director_calls[-1]["input"])["original"], original)
                generate.assert_not_awaited()
                result = await self.local.post("/api/control", json=dict(chat=chat, message=msg["id"],
                    action="clarify", id=pending["id"], answer=decision))
                result.raise_for_status()
                events = await asyncio.wait_for(stream, 3)
                if decision == "取消":
                    generate.assert_not_awaited()
                    continue
                generate.assert_awaited_once()
                prompt, size = generate.await_args.args[-2:]
                self.assertTrue(prompt.startswith(brief))
                self.assertNotIn(reason, prompt)
                self.assertNotIn("采用", prompt)
                self.assertEqual(suggestion in prompt, decision == "采用建议")
                if decision.endswith(change):
                    self.assertIn(change, prompt)
                    if decision.startswith("不采用"):
                        revision = json.loads(self.director_calls[-1]["input"])
                        self.assertIs(revision["adopt_suggestion"], False)
                        self.assertEqual(revision["answer"], change)
                    self.assertEqual(size, "1824x2432")
                else:
                    self.assertIn("逆光下的绒毛\n标题居中", prompt)
                self.assertIn(prompt, [e.get("prompt") for e in events])

    async def test_ming_waits_for_missing_title_before_submission(self):
        chat = await self.new(self.local)
        question, title = "海报的标题是什么？", "春耕 2026 · 一粒种子"
        brief = "豆田海报，使用指定标题，禁止其他文字"
        self.answers = [("load_tools", {"group": "图片生成"}), ("generate_image", {"prompt": brief}), "完成"]
        self.plans = [dict(question=question, options=[]), dict(ratio="3:4", detail="田垄延伸至远方", shot="上方为标题留白")]
        with patch.dict(os.environ, ANT_LING_API_KEY="test"), patch("soybuddy.media.media_tools.AsyncClient"), \
                patch("soybuddy.media.media_tools._generate", new_callable=AsyncMock) as generate, \
                patch("soybuddy.media.media_tools._save_result", return_value=dict(
                    file="a" * 32 + ".png", scale="海报", model="Ming-Image-0.2-Design")):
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
                         dict(brief=brief, original="画海报", model="Ming-Image-0.2-Design", question=question, answer=title,
                              parameters=parameters))
        self.assertEqual(parameters, dict(resolution="2K", ratio="auto"))
        self.assertEqual(generate.await_args.args[-1], "1824x2432")
        self.assertEqual(generate.await_args.args[-2], f"{brief}\n{title}\n田垄延伸至远方\n上方为标题留白")
        self.assertIn(dict(type="clarified", question=question, answer=title), events)

    async def test_ming_recovers_empty_plan_after_clarification_without_duplicate_submission(self):
        chat = await self.new(self.local)
        self.answers = [("load_tools", {"group": "图片生成"}), ("generate_image", {"prompt": "大豆海报"}), "已生成"]
        self.plans = [dict(question="海报标题？"), dict(ratio="3:4", detail="", shot=""),
                      dict(ratio="3:4", detail="保留标题区")]
        image = (FIXTURES / "pattern-0.png").read_bytes()
        requests = []

        def respond(request):
            requests.append(json.loads(request.content))
            return httpx.Response(200, json={"data": [{"b64_json": base64.b64encode(image).decode()}]})

        with patch.dict(os.environ, ANT_LING_API_KEY="test"), patch(
                "soybuddy.media.media_tools.AsyncClient", side_effect=lambda **kw: httpx.AsyncClient(transport=httpx.MockTransport(respond))):
            stream = asyncio.create_task(self.chat(self.local, chat, "画大豆海报"))
            msg = await self.pending_question(self.local, chat)
            payload = dict(chat=chat, message=msg["id"], action="clarify", id=msg["clarification"]["id"], answer="春耕")
            (await self.local.post("/api/control", json=payload)).raise_for_status()
            events = await asyncio.wait_for(stream, 3)
        self.assertEqual([e["type"] for e in events if e["type"] in ("clarified", "progress", "media")],
                         ["clarified", "progress", "media"])
        self.assertEqual(len(self.director_calls), 3)
        self.assertEqual(json.loads(self.director_calls[-1]["input"])["answer"], "春耕")
        request, = requests
        self.assertEqual(request["prompt"], "大豆海报\n春耕\n保留标题区")
        self.assertEqual(request["size"], "1824x2432")
        self.assertEqual(len((await self.local.post("/api/library", json={})).json()), 1)

    async def test_cancelled_or_invalid_media_plans_never_submit(self):
        chat = await self.new(self.local)
        self.answers = [("load_tools", {"group": "图片生成"}), ("generate_image", {"prompt": "生成特写"}), "已取消",
                        ("load_tools", {"group": "图片生成"}), ("generate_image", {"prompt": "豆苗"}), "未生成"]
        self.plans = [dict(question="特写要拍什么？", options=["叶片", "豆荚"]), {}, {}]
        with patch.dict(os.environ, ANT_LING_API_KEY="test"), patch("soybuddy.media.media_tools.AsyncClient") as client:
            stream = asyncio.create_task(self.chat(self.local, chat, "画一张特写图"))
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
        self.assertEqual(len(self.director_calls), 3)

    async def test_stopping_a_paused_prompt_rewrite_skips_media_submission(self):
        chat = await self.new(self.local)
        self.answers = [("load_tools", {"group": "图片生成"}), ("generate_image", {"prompt": "一片落叶"})]
        planning, finish = asyncio.Event(), asyncio.Event()

        async def plan(*args):
            planning.set()
            await finish.wait()
            return {"shot": "跟随落叶下移"}

        with patch.dict(os.environ, ANT_LING_API_KEY="test"), patch("soybuddy.media.media_tools.AsyncClient") as client, \
                patch.object(reply.MediaDirector, "plan", plan):
            stream = asyncio.create_task(self.chat(self.local, chat, "生成落叶插画"))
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
        with patch.object(mcp_servers.MCPPool, "get", AsyncMock(return_value=server)):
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
        index = SourceIndex()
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
        image = (FIXTURES / "pattern-0.png").read_bytes()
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
        raw = (FIXTURES / "photo.heic").read_bytes()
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
        raw = (FIXTURES / "photo.heic").read_bytes()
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
        upload["data"] = base64.b64encode((FIXTURES / "photo.heic").read_bytes()).decode()
        with patch("soybuddy.web.uploads.MAX_IMAGE_EDGE", 100):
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

    def test_lan_address_ignores_proxy_and_loopback(self):
        from soybuddy.web.lan_access import lan_address, lan_ip
        for host in ("198.18.0.1", "127.0.0.1", "8.8.8.8", "172.32.1.2", "::1"):
            self.assertFalse(lan_ip(host))
        for host in ("192.168.1.1", "172.16.20.30", "10.0.0.3"):
            self.assertTrue(lan_ip(host))
        with patch("soybuddy.web.lan_access.socket.socket") as sock, patch("soybuddy.web.lan_access.socket.gethostbyname_ex") as lookup:
            sock.return_value.__enter__.return_value.getsockname.return_value = ("198.18.0.1", 10000)
            lookup.return_value = ("host", [], ["127.0.0.1", "192.168.1.3"])
            self.assertEqual(lan_address(), "192.168.1.3")
            lookup.side_effect = OSError
            self.assertEqual(lan_address(), "")

    async def test_lan_status_stays_on_server(self):
        with patch("builtins.print") as output, patch("sys.stdout.isatty", return_value=True):
            show_lan(self.server, "192.168.10.15", 8765)
            output.assert_called_once_with("SoyBuddy\n\n本机：  http://127.0.0.1:8765\n局域网：http://192.168.10.15:8765\n"
                                           f"验证码：{self.server.lan.code}    局域网在线：0 人", end="\n\n", flush=True)
            _, page = self.server.presence.join((False, "guest"))
            prefix = f"\r\033[2A\033[2K验证码：{self.server.lan.code}    局域网在线："
            output.assert_called_with(prefix + "1 人", end="\n\n", flush=True)
            self.server.presence.leave((False, "guest"), page)
            output.assert_called_with(prefix + "0 人", end="\n\n", flush=True)
            self.server.close()
        self.assertFalse(self.server.lan.origin)
        self.assertFalse(self.server.lan.sessions)

    async def test_redirected_status_uses_plain_text(self):
        from io import StringIO
        with patch("sys.stdout", new_callable=StringIO) as output:
            show_lan(self.server, "192.168.10.15", 8765)
            self.server.presence.join((False, "guest"))
            self.server.close()
        status = f"验证码：{self.server.lan.code}    局域网在线："
        self.assertEqual(output.getvalue(), "SoyBuddy\n\n本机：  http://127.0.0.1:8765\n局域网：http://192.168.10.15:8765\n"
                         + status + "0 人\n\n" + status + "1 人\n" + status + "0 人\n")

    async def test_lan_random_code_and_login_expire_on_restart(self):
        guest = await self.browser(False, login=False)
        code = self.server.lan.code
        login = await guest.get("/")
        self.assertIn('id="code"', login.text)
        self.assertNotIn("/chat.css", login.text)
        self.assertIn('<img src="/assets/soybean.png"', login.text)
        self.assertEqual(login.headers["cache-control"], "no-store")
        self.assertRegex(code, r"^[1-9][0-9]{3}$")
        self.assertIn('maxlength="4"', login.text)
        self.assertIn('pattern="[0-9]{4}"', login.text)
        self.assertEqual((await guest.get("/", headers={"x-forwarded-proto": "http"})).status_code, 403)
        async with httpx.AsyncClient(base_url=self.server.lan.origin, transport=httpx.ASGITransport(
                app=self.server.app, client=("8.8.8.8", 3210))) as outside:
            self.assertEqual((await outside.get("/")).status_code, 403)
            self.assertEqual((await outside.post("/api/verify", headers={"Origin": self.server.lan.origin},
                                                 json={"code": code})).status_code, 403)
        self.assertNotIn(code, login.text)
        self.assertNotIn(self.server.local_key, login.text)
        for token in ("", code, self.server.local_key):
            resp = await guest.post("/api/index", headers={"X-Soybean": token}, json={})
            self.assertEqual(resp.status_code, 401)
        for headers in ({"origin": "https://other.example"}, {"host": "other.example"}, {"x-forwarded-proto": "http"}):
            self.assertEqual((await guest.post("/api/verify", headers=headers, json={"code": code})).status_code, 403)
        response = await guest.post("/api/verify", json={"code": code})
        self.assertEqual(response.json(), {"ok": True})
        self.assertEqual(self.server.lan.code, code)
        self.assertIn("HttpOnly", response.headers["set-cookie"])
        self.assertNotIn("Secure", response.headers["set-cookie"])
        self.assertIn("SameSite=strict", response.headers["set-cookie"])
        self.assertIn('id="prompt"', (await guest.get("/")).text)
        data = (await guest.post("/api/index", headers={"X-Soybean": self.server.local_key}, json={})).json()
        self.assertFalse(data["local"])
        self.assertFalse(data["settings"])
        self.assertEqual(data["modes"], {"qa": "Ask"})
        second = await self.browser(False, login=False)
        self.assertEqual((await second.post("/api/verify", json={"code": code})).status_code, 200)
        self.assertNotEqual(guest.cookies["soy02"], second.cookies["soy02"])
        self.assertEqual(self.server.lan.code, code)
        # 固定第二次的随机值，避免独立随机取值偶尔相同。
        with patch("soybuddy.web.lan_access.secrets.randbelow", return_value=int(code) % 9000):
            self.server.lan = web.LanAccess()
        self.server.lan.origin = str(guest.base_url).rstrip("/")
        self.assertEqual((await guest.post("/api/index", json={})).status_code, 401)
        self.assertEqual((await guest.post("/api/verify", json={"code": code})).status_code, 403)
        self.server.lan.failures.clear()
        self.assertEqual((await guest.post("/api/verify", json={"code": self.server.lan.code})).status_code, 200)
        stranger = await self.browser(False, login=False)
        stranger.cookies["soy02"] = guest.cookies["soy02"]
        self.assertEqual((await stranger.post("/api/index", json={})).status_code, 401)
        for _ in range(8):
            self.assertEqual((await stranger.post("/api/verify", json={"code": "0000"})).status_code, 403)
        self.assertEqual((await stranger.post("/api/verify", json={"code": "0000"})).status_code, 429)
        self.assertEqual((await guest.post("/api/index", json={})).status_code, 200)

    async def test_presence_counts_browsers_and_tracks_tabs(self):
        online = self.server.presence
        counts = []
        online.on_change = lambda: counts.append(len(online.pages))
        self.assertEqual(online.summary(), "局域网在线：0 人")
        host = (await self.local.post("/api/index", json={})).json()
        watch = asyncio.create_task(self.local.post("/api/watch", json={"page": host["page"]}))
        await asyncio.sleep(0.02)
        self.assertEqual(online.summary(), "局域网在线：0 人")
        one = (await self.lan.post("/api/index", json={})).json()
        tab = (await self.lan.post("/api/index", json={})).json()
        other = await self.browser(False)
        two = (await other.post("/api/index", json={})).json()
        self.assertEqual([r["user_no"] for r in [host, one, tab, two]], [None, "#001", "#001", "#002"])
        self.assertNotEqual(one["page"], tab["page"])
        self.assertEqual(online.summary(), "局域网在线：2 人")
        self.assertNotIn(two["user_no"], json.dumps(one))
        for client, page in [(self.lan, one), (self.lan, one), (self.lan, two)]:
            self.assertEqual((await client.post("/api/leave", json={"page": page["page"]})).status_code, 200)
        self.assertEqual(len(online.pages), 2)
        await self.lan.post("/api/leave", json={"page": tab["page"]})
        self.assertEqual(online.summary(), "局域网在线：1 人")
        self.assertEqual((await self.lan.post("/api/index", json={})).json()["user_no"], one["user_no"])
        self.assertEqual(online.summary(), "局域网在线：2 人")
        self.server.close()
        self.assertTrue((await asyncio.wait_for(watch, 2)).json()["closed"])
        self.assertEqual(counts, [1, 2, 1, 2, 0])
        self.assertEqual(online.summary(), "局域网在线：0 人")

    async def test_presence_expires_and_reconnects(self):
        online = self.server.presence
        online.timeout = 0.01
        info = (await self.lan.post("/api/index", json={})).json()
        await asyncio.sleep(0.04)
        self.assertEqual(online.summary(), "局域网在线：0 人")
        online.timeout = 60
        watch = asyncio.create_task(self.lan.post("/api/watch", json={"page": info["page"]}))
        await asyncio.sleep(0.02)
        self.assertEqual(online.summary(), "局域网在线：1 人")
        self.server.close()
        self.assertTrue((await asyncio.wait_for(watch, 2)).json()["closed"])

    async def test_lan_cannot_stop_service(self):
        chat = await self.new(self.lan)
        for path in ("/api/quit", "/chat"):
            response = await self.lan.post(path, json={"chat": chat, "prompt": "  /QuIt ", "local": True})
            self.assertEqual(response.status_code, 403)
            self.assertFalse(self.server.closing.is_set())
        # The LAN link is still restricted if opened from the host computer.
        local_lan = await self.local.post("/api/quit", headers={"X-Soybean": self.server.lan.code}, json={})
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
