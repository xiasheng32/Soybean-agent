"""Web 入口的离线测试，模型仅使用本地模拟的 SSE 响应。"""
import asyncio
import base64
import importlib
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import httpx

sys.path.insert(0, str(Path(__file__).resolve().parent))
try:
    web = importlib.import_module("bot02-web")
finally:
    sys.path.pop(0)


class WebTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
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
            chunk = dict(id="chatcmpl-test", object="chat.completion.chunk", created=1, model="qwen4-max",
                         choices=[dict(index=0, delta=part, finish_reason=end)])
            body += "data: " + json.dumps(chunk) + "\n\n"
        return httpx.Response(200, headers={"content-type": "text/event-stream"}, text=body+"data: [DONE]\n\n")

    async def new(self, client):
        (await client.post("/api/index", json={})).raise_for_status()
        return (await client.post("/api/new", json={})).json()["id"]

    async def chat(self, client, chat, prompt, **kwargs):
        response = await client.post("/chat", json=dict(
            chat=chat, prompt=prompt, model="qwen4-max", effort="high", **kwargs))
        response.raise_for_status()
        return [json.loads(line) for line in response.text.splitlines()]

    async def test_lan_isolation(self):
        chat = await self.new(self.local)
        remote = await self.new(self.lan)
        index = (await self.lan.post("/api/index", json={})).json()
        self.assertEqual(list(index["modes"]), ["qa"])
        self.assertEqual([item["id"] for item in index["chats"]], [remote])
        self.assertEqual((await self.lan.post("/api/open", json={"chat": chat})).status_code, 404)
        self.assertEqual((await self.lan.post("/chat", json=dict(
            chat=remote, model="qwen4-max", effort="default", mode="full", prompt="test"))).status_code, 403)
        self.answers = ["收到"]
        with patch.object(web.bot, "build_message", side_effect=AssertionError):
            result = await self.chat(self.lan, remote, "@settings.json", web=False)
        self.assertEqual(result[-1]["type"], "done")
        groups = self.calls[0]["tools"][0]["function"]["parameters"]["properties"]["group"]["enum"]
        self.assertEqual(set(groups), web.LAN_GROUPS - {"Exa网页搜索与读取"})
        self.assertEqual(self.calls[0]["messages"][-1]["content"], "@settings.json")

    async def test_access_and_static_files(self):
        for path in ("/", "/web.js", "/pet.js", "/assets/soybean.png", "/chat.css", "/markdown-it.js"):
            self.assertEqual((await self.local.get(path)).status_code, 200)
        for path in ("/bot02.py", "/settings.json", "/chat_store.py"):
            self.assertEqual((await self.local.get(path)).status_code, 404)
        for headers in ({"origin": "http://example.org"}, {"x-soybean": ""},
                        {"x-soybean": self.server.local_key, "x-forwarded-for": "127.0.0.1"}):
            self.assertEqual((await self.lan.post("/api/quit", headers=headers, json={})).status_code, 403)
        self.assertFalse(self.server.closing.is_set())

    async def test_configuration_without_credentials(self):
        chat = await self.new(self.local)
        with patch.object(web.bot.client, "api_key", web.bot.MISSING_KEY):
            result = await self.local.post("/chat", json=dict(
                chat=chat, prompt="你好", model="qwen4-max", effort="default"))
        self.assertEqual(result.status_code, 400)
        self.assertEqual(result.json()["error"], web.bot.KEY_HINT)
        self.assertEqual(self.calls, [])
        for path in ("/.env", "/.git/config", "/docs/index.html"):
            self.assertEqual((await self.local.get(path)).status_code, 404)

    async def test_streamed_tools_and_history(self):
        chat = await self.new(self.local)
        self.answers = [("load_tools", {"group": "计算"}),
                        ("calculate", {"left": "6", "op": "*", "right": "7"}), "答案是 **42**。", "42"]
        events = await self.chat(self.local, chat, "6*7")
        self.assertEqual(events[-1]["type"], "done", events)
        logs = [e["label"] for e in events if e["type"] == "tool"]
        self.assertEqual(len(logs), 2)
        self.assertIn("calculate(6 * 7)", logs[1])
        self.assertIn("42", logs[1])
        self.assertEqual(self.calls[0]["reasoning_effort"], "high")
        await self.chat(self.local, chat, "刚才的答案是什么？")
        self.assertEqual(self.calls[-1]["messages"][-2]["content"], "答案是 **42**。")
        saved = (await self.local.post("/api/open", json=dict(chat=chat))).json()
        self.assertEqual(len(saved["messages"]), 4)
        self.assertEqual(saved["messages"][1]["blocks"][0]["type"], "tool")

    async def test_images_and_chart(self):
        chat = await self.new(self.lan)
        image = (web.ROOT / "docs/assets/soybean.png").read_bytes()
        self.answers = ['图表\n```ui 测试\n<slider id="n" min="0" max="10" value="1"/>\n<text>{n}</text>\n```']
        events = await self.chat(self.lan, chat, "分析图像", images=[
            dict(name="soy.png", data=base64.b64encode(image).decode())])
        self.assertEqual(events[-1]["type"], "done", events)
        self.assertIn("ui_end", [e["type"] for e in events])
        self.assertEqual(self.calls[0]["messages"][-1]["content"][0]["type"], "image_url")
        image_id = events[0]["user"]["blocks"][1]["id"]
        path = f"/images/{chat}/{image_id}"
        self.assertEqual((await self.lan.get(path)).content, image)
        self.assertEqual((await self.local.get(path)).status_code, 403)
        second = await self.browser(False)
        await self.new(second)
        self.assertEqual((await second.get(path)).status_code, 404)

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
            watch = asyncio.create_task(other.post("/api/watch", json={}))
            self.assertTrue((await self.lan.post("/api/quit", json={})).json()["closed"])
            self.assertTrue((await asyncio.wait_for(watch, 2)).json()["closed"])
            self.assertEqual((await asyncio.wait_for(stream, 2))[-1]["type"], "stopped")
            self.assertFalse(self.server.jobs)
            self.assertFalse(self.calls)

    async def test_quit_never_calls_model(self):
        r = await self.local.post("/chat", json={"prompt": "  /QUIT "})
        self.assertTrue(r.json()["closed"])
        self.assertFalse(self.calls)
        self.assertFalse(self.server.stores)
