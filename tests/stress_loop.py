"""并发走完整聊天、工具、排队与中断流程。仅替换模型网络响应。"""
import asyncio
import json
from pathlib import Path
import re
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from tests.test_web import WebTests, web


class Storm(WebTests):
    async def exercise(self):
        count = 24
        started = [asyncio.Event() for _ in range(count)]
        release = asyncio.Event()
        chats = []
        for i in range(count):
            chat = await self.new(self.local)
            (await self.local.post("/api/title", json=dict(chat=chat, title=f"并发 {i}"))).raise_for_status()
            chats.append(chat)
        self.assertEqual(len(set(chats)), count)

        async def model(request):
            body = json.loads(request.content)
            items = body["input"]
            last = max(i for i, v in enumerate(items) if v.get("role") == "user")
            mark = re.search(r"田块(\d+)-(\d+)", str(items[last]))
            i, step = map(int, mark.groups())
            if step == 0:
                started[i].set()
                await release.wait()
            await asyncio.sleep((i % 4) * .002)
            if step == 0 and i % 3 == 1:
                answer = ("load_tools", {"group": "表格展示"})  # 不产生新结果，必须终止
            elif not any(item.get("name") == "show_table" for item in items[last:]):
                answer = ("show_table", dict(title="田块", columns=["编号"], rows=[[mark[0]]]))
            else:
                answer = "收到" + mark[0]
            self.answers = [answer]
            return await self.respond(request)

        async def queue(i, chat):
            for step in (1, 2, 3):
                payload = dict(chat=chat, model=web.bot.DEFAULT_MODEL, effort="high",
                               prompt=f"表格列出田块{i}-{step}", interrupt=step == 3 and i % 3 == 0)
                (await self.local.post("/api/enqueue", json=payload)).raise_for_status()

        self.server.mcp_settings.select(None)
        self.enterContext(patch.object(self.transport, "handler", model))
        async with asyncio.timeout(90):
            streams = [asyncio.create_task(self.chat(self.local, chat, f"表格列出田块{i}-0"))
                       for i, chat in enumerate(chats)]
            await asyncio.wait_for(asyncio.gather(*(gate.wait() for gate in started)), 25)
            await asyncio.gather(*(queue(i, chat) for i, chat in enumerate(chats)))
            release.set()
            replies = await asyncio.gather(*streams)

        for i, events in enumerate(replies):
            order = [0, 3, 1, 2] if i % 3 == 0 else [0, 1, 2, 3]
            states = [e["type"] for e in events if e["type"] in ("done", "stopped", "error")]
            self.assertEqual(states, [["stopped", "error", "done"][i % 3]] + ["done"] * 3, (i, states))
            expected = [f"田块{i}-{step}" for step in order if step or i % 3 == 2]
            self.assertEqual([e["text"] for e in events if e["type"] == "text"], ["收到" + k for k in expected])
            self.assertEqual([e["rows"][0][0] for e in events if e["type"] == "table"], expected)
            if i % 3 == 1:
                self.assertIn("相同结果", next(e["error"] for e in events if e["type"] == "error"))
        self.assertFalse(self.server.jobs)
        print(f"{count} 个并发对话，{count * 4} 个问题，{count // 3} 次中断和 {count // 3} 次工具死循环，队列全部清空。")


if __name__ == "__main__":
    unittest.main(defaultTest="Storm.exercise")
