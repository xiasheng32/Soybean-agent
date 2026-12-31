"""离线对比同一组任务的模型轮次、检索次数和请求体大小，不连接模型或搜索服务。"""
import asyncio
import json
from pathlib import Path
import statistics
import sys
import time
import unittest
from unittest.mock import AsyncMock, patch

from agents.mcp import MCPServerStreamableHttp
from mcp.types import CallToolResult, TextContent, Tool

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from soybuddy.integrations.mcp_servers import MCPPool
from tests.test_web import WebTests, web


class LoopBenchmark(WebTests):
    async def measure(self):
        self.server.mcp_settings.select("anysearch")
        table = dict(title="地块", columns=["编号"], rows=[["1"]])
        article = "Title: 试验站\nURL: https://example.org/report\nText: " + "试验年度甲，产量数据。" * 250
        result = CallToolResult(content=[TextContent(type="text", text=article)])
        server = MCPServerStreamableHttp(params={"url": "https://example.invalid"})
        server.list_tools = AsyncMock(return_value=[
            Tool(name=name, inputSchema={"type": "object", "properties": {}})
            for name in ("search", "extract")])

        async def search(*args, **kwargs):
            await asyncio.sleep(.015)
            return result

        server.call_tool = AsyncMock(side_effect=search)

        async def respond(request):
            # 每次只选最先能执行的一步，让加载工具所需的额外往返反映在统计中。
            body = json.loads(request.content)
            tools = {tool["name"] for tool in body["tools"]}
            calls = [v["name"] for v in body["input"] if v.get("type") == "function_call"]
            self.assertLess(len(self.calls), 8, "工具未能加载或未能完成")
            await asyncio.sleep(.020)
            if searches and "search" not in tools:
                response = ("load_tools", dict(group="AnySearch网页搜索与提取"))
            elif calls.count("search") < searches:
                response = ("search", dict(query="大豆"))
            elif show_table and "show_table" not in tools:
                response = ("load_tools", dict(group="表格展示"))
            elif show_table and "show_table" not in calls:
                response = ("show_table", table)
            else:
                response = "汇总完成。"
            self.answers = [response]
            return await self.respond(request)

        cases = [
            ("预热", "简单问答", 0, False),
            ("普通问答", "试验地块怎么编号？", 0, False),
            ("表格展示", "请用表格列出地块编号", 0, True),
            ("联网对比", "联网查询试验结果并对比", 1, True),
            ("重复搜索", "核实试验结果", 2, False),
        ]
        with patch.object(MCPPool, "get", AsyncMock(return_value=server)), \
                patch.object(self.transport, "handler", respond):
            for name, prompt, searches, show_table in cases:
                times = []
                for _ in range(5):
                    self.calls.clear()
                    server.call_tool.reset_mock()
                    chat = await self.new(self.local)
                    start = time.perf_counter()
                    events = await self.chat(self.local, chat, prompt, effort="max")
                    times.append((time.perf_counter() - start) * 1000)
                    self.assertEqual(events[-1]["type"], "done", events[-1])
                    self.assertEqual(events[-2]["text"], "汇总完成。")
                    self.assertEqual(sum(event["type"] == "table" for event in events), int(show_table))
                    self.assertEqual(sum(event["type"] == "sources" for event in events), int(bool(searches)))
                if name != "预热":
                    size = sum(len(web.encode(body).encode()) for body in self.calls)
                    print(f"{name}  模型 {len(self.calls)} 次  检索 {server.call_tool.await_count} 次  "
                          f"首轮指令 {len(self.calls[0]['instructions'])} 字符  请求合计 {size} 字节  "
                          f"模拟耗时中位数 {statistics.median(times):.1f} ms", flush=True)


if __name__ == "__main__":
    unittest.main(defaultTest="LoopBenchmark.measure")
