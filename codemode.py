"""将本轮允许的工具注入 QuickJS，独立读并发，产生副作用的操作保序。"""

import asyncio
import json
import sys
from contextlib import suppress
from pathlib import Path

from agents import RunContextWrapper, ToolOutputImage, function_tool
from agents.tool_context import ToolContext

if __package__:
    from .core_tools import _clip
else:
    from core_tools import _clip

MUTATIONS = {"write", "edit", "bash"}
MAX_CALLS = 24
WORKER = Path(__file__).with_name("codemode_worker.py")


async def run_script(ctx, code, tools, hooks=None):
    if __package__:
        from .tool_calls import summarize_result
    else:
        from tool_calls import summarize_result
    if not code.strip() or len(code) > 64000:
        return "操作失败：请输入 1 至 64000 字符的 JavaScript。"
    proc = await asyncio.create_subprocess_exec(
        sys.executable, "-I", "-B", str(WORKER), env={}, limit=2**20,
        stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL)
    concurrent = asyncio.Semaphore(4)
    count = 0

    async def invoke(index, name, args):
        async with concurrent:
            tool = tools[name]
            arguments = json.dumps(args, ensure_ascii=False, allow_nan=False)
            child = ToolContext(context=ctx.context, tool_name=name, tool_arguments=arguments,
                                tool_call_id=f"{ctx.tool_call_id}.{index}")
            if hooks:
                await hooks.on_tool_start(child, None, tool)
            try:
                result = await tool.on_invoke_tool(child, arguments)
            except Exception as exc:
                result = f"操作失败：{name}（{type(exc).__name__}）"
            if hooks:
                await hooks.on_tool_end(child, None, tool, result)
            if isinstance(result, ToolOutputImage):
                return dict(error="请单独使用 read 查看图片。")
            summary, failed = summarize_result(result)
            if failed or (isinstance(result, str) and result.startswith(("未修改。", "超时必须", "offset 和"))):
                return dict(error=summary)
            return dict(value=result)

    async def exchange(payload):
        proc.stdin.write(json.dumps(payload, ensure_ascii=False, allow_nan=False).encode() + b"\n")
        await proc.stdin.drain()
        line = await proc.stdout.readline()
        if not line:
            raise ValueError("执行环境已退出")
        return json.loads(line)

    try:
        async with asyncio.timeout(90):
            packet = await exchange([list(tools), code])
            while isinstance(packet, dict) and "calls" in packet:
                batch = packet["calls"]
                if not isinstance(batch, list) or not batch or count + len(batch) > MAX_CALLS:
                    return "操作失败：脚本有未解决的 Promise 或工具调用超过 24 次。"
                # 即使脚本篡改 JavaScript 原型，也不能绕过宿主侧的本轮白名单。
                for call in batch:
                    if (not isinstance(call, list) or len(call) != 2 or not isinstance(call[0], str)
                            or call[0] not in tools or not isinstance(call[1], dict)):
                        return "操作失败：工具未授权或调用参数无效。"
                if any(name in MUTATIONS for name, _ in batch):
                    results = []
                    for index, (name, args) in enumerate(batch, count):
                        result = await invoke(index, name, args)
                        results.append(result)
                        if "error" in result:
                            return "操作失败：" + result["error"]
                else:
                    async with asyncio.TaskGroup() as group:
                        tasks = [group.create_task(invoke(i, name, args))
                                 for i, (name, args) in enumerate(batch, count)]
                    results = [task.result() for task in tasks]
                count += len(batch)
                packet = await exchange(results)
            output = packet["output"]
            if packet.get("error"):
                return _clip(f"操作失败：{packet['error']}\n{output}")
            return _clip(output) or f"脚本已完成（{count} 次调用），请使用 text() 或 return 输出结果。"
    except TimeoutError:
        return "操作失败：编排超时，已停止等待。已执行的操作不会回滚。"
    except (ValueError, TypeError, KeyError, RecursionError, OSError):
        return "操作失败：编排进程异常或输出过大，请检查 quickjs-ng 和脚本。"
    finally:
        with suppress(ProcessLookupError):
            proc.kill()
        await proc.wait()


def code_tool(available, writable, hooks):
    @function_tool(needs_approval=writable)
    async def codemode(ctx: RunContextWrapper[Path], code: str) -> str:
        """在 QuickJS 中运行异步 JS，使用 await tools.read({path:'a.txt'}) 等调用本轮工具。用 Promise.all 并发独立读取，写操作逐个 await。只返回 text(value) 或 return 的内容。无 Node、网络或宿主 API，至多 24 次调用、90 秒。"""
        return await run_script(ctx, code, available(), hooks)

    return codemode
