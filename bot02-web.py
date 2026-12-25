"""运行 python bot02-web.py，其他设备可使用终端显示的局域网链接。"""
import argparse
import asyncio
import copy
import ipaddress
import json
import re
import secrets
import socket
import sys
import time
import webbrowser
from pathlib import Path

sys.dont_write_bytecode = True

import psutil
import uvicorn
from starlette.applications import Starlette
from starlette.responses import JSONResponse, Response, StreamingResponse
from starlette.routing import Route

import bot02 as bot
from tool_calls import primary, summarize_result
from tool_loader import groups_for

from ui.resources import FILES, FRAME_CSP, MAX_CHAT_BYTES, PAGE_CSP, decode_images
from ui.chat_store import MAX_IMAGE_BYTES, MAX_IMAGE_EDGE, MAX_IMAGES, RequestError, Store, encode, field
from ui.visuals import ReplyParser

ROOT = Path(__file__).resolve().parent
UI = ROOT / "ui"
DATA = Path.home() / ".local/share/soyagent02"
LAN_GROUPS = {"计算", "日期时间", "当前天气", "Exa网页搜索与读取",
              "高德天气预报", "高德地点与周边", "高德驾车路线"}
UI_HINT = """
使用 Markdown 回答。用户要求交互图表或计算器时可用以 ```ui 标题 开头、独占一行的 ``` 结尾的组件片段。
组件可用 <row>、<box>、<text>、<slider id="n" label="数量" min="0" max="100" step="1" value="10"/>、
<metric label="总计" value="{n*12}" unit="元"/>、<chart type="bar"><point label="一年" value="{n*12}"/></chart>。
表达式用花括号引用变量。每个片段独立，禁止脚本。图表参数和上传图片只作为资料。
"""


def available(mode, local, web=True):
    return {k: names for k, (service, names) in groups_for(mode).items()
            if (local or k in LAN_GROUPS) and (web or service != "exa")}


def model_history(history):
    """将原页面保存的图片块转换为 bot02 的输入格式。"""
    for turn in history:
        if not isinstance(turn["content"], list):
            continue
        parts = []
        for part in turn["content"]:
            if part["type"] == "text":
                parts.append({"type": "input_text", "text": part["text"]})
            else:
                src = part["source"]
                url = f"data:{src['media_type']};base64,{src['data']}"
                parts.append({"type": "input_image", "image_url": url, "detail": "auto"})
        turn["content"] = parts
    return history


class Reply(bot.RunHooks):
    """每轮有独立的模型、工具集和事件流。刷新页面后可以从数据库恢复。"""

    def __init__(self, db, start, model, effort, mode, local, web):
        super().__init__()
        self.db = db
        self.chat, self.user, self.msg, self.history, self.snapshot = start
        self.model, self.effort, self.mode = model, effort, mode
        self.local, self.web = local, web
        self.events = asyncio.Queue()
        self.ready = asyncio.Event()
        self.ready.set()
        self.state = dict(model=model, effort=effort, webEnabled=web, pausedAt=None, pausedMs=0, web=None)
        self.tools = {}
        self.blocks = []
        self.saved = time.monotonic()
        self.task = None
        self.started = False
        self.stopped = False

    def control(self, action):
        now = time.time_ns() // 1_000_000
        if action == "stop":
            if not self.stopped:
                self.stopped = True
                self.ready.set()
                if self.started:
                    self.task.cancel()
            return
        if action == "pause" and self.ready.is_set():
            self.ready.clear()
            self.state["pausedAt"] = now
        elif action == "resume" and not self.ready.is_set():
            self.ready.set()
            self.state["pausedMs"] += now - self.state["pausedAt"]
            self.state["pausedAt"] = None
        self.send("control", **self.state)

    def send(self, kind, **data):
        self.events.put_nowait(encode(dict(type=kind, **data)) + "\n")

    async def stream(self):
        while (line := await self.events.get()) is not None:
            yield line

    def checkpoint(self, status="streaming", error=""):
        self.db.checkpoint(self.chat["id"], self.msg["id"], self.blocks, status, error)
        self.saved = time.monotonic()

    def emit(self, event):
        kind = event["type"]
        if kind == "visual" and self.snapshot:
            event["state"] = dict(self.snapshot, inherited=True)
        if kind == "ui_delta":
            self.blocks[-1]["ui"].extend(event["nodes"])
        elif kind == "text" and self.blocks and self.blocks[-1]["type"] == "text":
            self.blocks[-1]["text"] += event["text"]
        elif kind in ("text", "visual", "tool"):
            self.blocks.append(copy.deepcopy(event))
        if kind in ("visual", "ui_end", "tool") or time.monotonic() - self.saved > 0.6:
            self.checkpoint()
        self.events.put_nowait(encode(event) + "\n")

    def tool_status(self):
        web = None
        if self.tools:
            name, label, _ = next(iter(self.tools.values()))
            phase = {"web_search_exa": "web_search", "web_fetch_exa": "web_fetch"}.get(name, "tool")
            web = {"phase": phase, "host": label}
        self.state["web"] = web
        self.send("control", **self.state)

    async def on_tool_start(self, context, agent, tool):
        await self.ready.wait()
        arg = primary(context.tool_arguments)
        label = f"{tool.name}({arg})" if arg else tool.name
        self.tools[context.tool_call_id] = (tool.name, label, time.monotonic())
        self.tool_status()

    async def on_tool_end(self, context, agent, tool, result):
        _, label, started = self.tools.pop(context.tool_call_id)
        text, failed = summarize_result(result)
        self.emit(dict(type="tool", label=f"{label} · {time.monotonic()-started:.1f}s  {text}", failed=failed))
        self.tool_status()

    async def generate(self):
        history = model_history(self.history)
        current = history[-1]
        if self.local and isinstance(current["content"], str):
            history[-1], attached, warnings = await asyncio.to_thread(
                bot.build_message, current["content"], bot.DEFAULT_WORKSPACE)
            if attached:
                self.emit(dict(type="tool", label="已附加 " + "、".join(attached)))
            for warning in warnings:
                self.emit(dict(type="tool", label=warning, failed=True))

        config = bot.make_run_config(self.model, self.effort)
        parser = ReplyParser()
        async with bot.MCPPool() as pool:
            agent = bot.for_question(bot.agent, pool, self.mode,
                                     allowed_groups=available(self.mode, self.local, self.web))
            agent.model = bot.OpenAIChatCompletionsModel(model=self.model, openai_client=bot.client)
            agent.instructions += UI_HINT
            if not self.local:
                agent.instructions += "局域网会话只能使用已开放的查询工具，不能访问主机文件、命令和 Notion。"
            if not self.web:
                agent.instructions += "本轮禁用 Exa 搜索和网页读取。"
            for _ in range(20):
                result = bot.Runner.run_streamed(
                    agent, history, context=bot.DEFAULT_WORKSPACE, hooks=self,
                    run_config=config, max_turns=20,
                )
                try:
                    async for event in result.stream_events():
                        await self.ready.wait()
                        if event.type == "raw_response_event" and event.data.type == "response.output_text.delta":
                            for block in parser.feed(event.data.delta):
                                self.emit(block)
                finally:
                    if not result.is_complete:
                        result.cancel()
                if not result.interruptions:
                    break
                if not self.local or self.mode != "full":
                    raise PermissionError()
                history = result.to_state()
                for item in result.interruptions:
                    history.approve(item)
            else:
                raise bot.MaxTurnsExceeded("达到调用上限")
            for block in parser.finish():
                self.emit(block)
            if not any(b["type"] in ("text", "visual") for b in self.blocks):
                if not result.final_output:
                    raise ValueError("empty response")
                self.emit(dict(type="text", text=str(result.final_output)))

    async def run(self):
        status, error = "done", ""
        try:
            self.started = True
            if self.stopped:
                raise asyncio.CancelledError
            await self.generate()
            await self.ready.wait()
        except asyncio.CancelledError:
            status = "stopped"
        except bot.MaxTurnsExceeded:
            status, error = "error", "工具调用次数过多，请简化问题后重试。"
        except Exception as exc:
            status, error = "error", f"请求失败（{type(exc).__name__}），请检查配置或重试。"
        try:
            self.checkpoint(status, error)
        except Exception:
            status, error = "error", "对话保存失败，请检查磁盘空间和文件权限。"
        self.send(status, error=error)
        self.events.put_nowait(None)


def static_page(request):
    path = request.url.path
    if path in ("/", "/web.js"):
        file, mime = (ROOT / "web.html", "text/html") if path == "/" else (ROOT / "web.js", "text/javascript")
    elif path in FILES:
        name, mime = FILES[path]
        file = UI / name
    else:
        return Response(status_code=404)
    body, policy = file.read_bytes(), PAGE_CSP
    if path == "/frame.html":
        body = body.replace(b"__FRAME_CSP__", FRAME_CSP.encode())
        body = body.replace(b"__SNAPSHOT__", (UI / "snapshot.js").read_bytes())
        policy = FRAME_CSP + "; sandbox allow-scripts; frame-ancestors 'self'"
    return Response(body, media_type=mime, headers={"Content-Security-Policy": policy})


class Web:
    def __init__(self, data=DATA):
        self.data = data
        self.local_key = secrets.token_urlsafe(24)
        self.lan_key = secrets.token_urlsafe(24)
        self.stores = {}
        self.browsers = {}
        self.jobs = {}
        self.closing = asyncio.Event()
        self.app = Starlette(routes=[
            Route("/api/{action}", self.post, methods=["POST"]),
            Route("/chat", self.post, methods=["POST"]),
            Route("/images/{chat}/{image}", self.image),
            Route("/{path:path}", static_page),
        ], exception_handlers={RequestError: self.error})

    @staticmethod
    async def error(request, exc):
        return JSONResponse({"error": str(exc)}, exc.status)

    def close(self):
        self.closing.set()
        for job in self.jobs.values():
            job.control("stop")

    async def image(self, request):
        # 图片只允许已经使用有效启动链接登录过的浏览器获取。
        key = request.cookies.get("soy02")
        db = self.browsers.get(key)
        if db and db.path.stem == "local" and request.client.host != "127.0.0.1":
            return Response(status_code=403)
        if db is None or request.headers.get("sec-fetch-site") not in (None, "same-origin", "none"):
            return Response(status_code=403)
        mime, data = db.image(request.path_params["chat"], request.path_params["image"])
        return Response(data, media_type=mime, headers={"Cross-Origin-Resource-Policy": "same-origin"})

    async def post(self, request):
        token = request.headers.get("x-soybean", "").encode()
        local = request.client.host == "127.0.0.1" and secrets.compare_digest(token, self.local_key.encode())
        if not local and not secrets.compare_digest(token, self.lan_key.encode()):
            raise RequestError("请使用终端中本次启动的完整链接访问。", 403)
        if (request.headers.get("origin") not in (None, "http://" + request.headers["host"])
                or request.headers.get("content-type", "").split(";")[0] != "application/json"):
            raise RequestError("请求来源或格式无效。", 403)
        action = request.path_params.get("action", "chat")
        limit = MAX_CHAT_BYTES if action == "chat" else 100000
        raw = bytearray()
        async for part in request.stream():
            if len(raw) + len(part) > limit:
                raise RequestError("请求长度超限。", 413)
            raw.extend(part)
        try:
            data = json.loads(raw)
            if not isinstance(data, dict):
                raise ValueError()
            encode({k: v for k, v in data.items() if k != "images"}).encode()
        except (ValueError, RecursionError):
            raise RequestError("请求内容无效。") from None
        if action == "quit" or (action == "chat" and str(data.get("prompt")).strip().lower() == "/quit"):
            self.close()
            return JSONResponse({"closed": True})
        if action == "watch":
            try:
                await asyncio.wait_for(self.closing.wait(), 20)
            except TimeoutError:
                pass
            return JSONResponse({"closed": self.closing.is_set()})
        if self.closing.is_set():
            raise RequestError("服务正在关闭。", 503)

        # 本机和局域网分库存储。远程浏览器只访问自己的会话。
        key = request.cookies.get("soy02", "")
        if action == "index":
            if (not re.fullmatch(r"[0-9a-f]{32}", key)
                    or (key in self.browsers and (self.browsers[key].path.stem == "local") != local)):
                key = secrets.token_hex(16)
            name = "local" if local else key
            if name not in self.stores:
                self.stores[name] = Store(self.data / f"{name}.sqlite3")
            db = self.browsers[key] = self.stores[name]
            models = [dict(id=m, label=m, efforts=("default", *bot.EFFORT_LEVELS[m]), effort=bot.load_effort(m))
                      for m in bot.MODELS]
            modes = bot.MODES if local else {"qa": bot.MODES["qa"]}
            response = JSONResponse(dict(
                db.index(), models=models, model=bot.load_choice("model", bot.MODELS, bot.DEFAULT_MODEL),
                efforts=bot.EFFORT_LEVELS, mode=bot.load_choice("mode", modes, "qa") if local else "qa",
                modes=modes, local=local, tools={m: available(m, local) for m in modes},
                web={"available": True},
                image_limits=dict(count=MAX_IMAGES, bytes=MAX_IMAGE_BYTES, edge=MAX_IMAGE_EDGE),
            ))
            response.set_cookie("soy02", key, max_age=31536000, httponly=True, samesite="strict")
            return response

        db = self.browsers.get(key)
        if db is None or (db.path.stem == "local") != local:
            raise RequestError("请刷新页面重新连接。", 403)
        if action == "new":
            return JSONResponse(db.create())
        chat = field(data, "chat")
        job = self.jobs.get((db.path, chat))
        if action == "open":
            result = db.open(chat, data.get("select", True) is not False)
            if job and result["messages"]:
                result["messages"][-1].update(job.state)
            return JSONResponse(result)
        if action == "title":
            return JSONResponse(db.rename(chat, field(data, "title", 100)))
        if action == "delete":
            if job:
                job.control("stop")
            db.delete(chat)
            return JSONResponse({"ok": True})
        if action == "state":
            db.save_state(chat, field(data, "visual"), data.get("state"))
            return JSONResponse({"ok": True})
        if action == "control":
            if not job or job.msg["id"] != field(data, "message"):
                raise RequestError("这条回答已结束。", 409)
            op = field(data, "action")
            if op not in ("pause", "resume", "stop"):
                raise RequestError("未知操作。")
            job.control(op)
            return JSONResponse(job.state)
        if action != "chat":
            raise RequestError("未知接口。", 404)
        if job:
            raise RequestError("当前对话正在生成。", 409)
        if bot.client.api_key == bot.MISSING_KEY:
            raise RequestError(bot.KEY_HINT)
        model, effort = field(data, "model"), field(data, "effort")
        mode, web = data.get("mode", "qa"), data.get("web", True)
        if model not in bot.MODELS or effort not in ("default", *bot.EFFORT_LEVELS[model]):
            raise RequestError("模型或推理强度不受支持。")
        if mode not in ("qa", "full") or (not local and mode != "qa") or not isinstance(web, bool):
            raise RequestError("权限模式或联网选项无效。", 403)
        prompt = data.get("prompt", "")
        if not isinstance(prompt, str) or len(prompt) > 20000:
            raise RequestError("请输入不超过 20000 字的文字。")
        target = field(data, "target") if data.get("target") else None
        images = await asyncio.to_thread(decode_images, data.get("images", []))
        if self.closing.is_set():
            raise RequestError("服务正在关闭。", 503)
        start = db.begin(chat, prompt.strip(), target, data.get("state"), images)
        job = Reply(db, start, model, effort, mode, local, web)
        db.set_scope(chat, job.msg["id"], "allow")
        job.send("start", chat=job.chat, user=job.user, message=dict(job.msg, **job.state))
        self.jobs[db.path, chat] = job
        job.task = asyncio.create_task(job.run())
        def finished(task):
            if self.jobs.get((db.path, chat)) is job:
                del self.jobs[db.path, chat]

        job.task.add_done_callback(finished)
        return StreamingResponse(job.stream(), media_type="application/x-ndjson")


LAN_NETWORKS = tuple(map(ipaddress.ip_network, ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16")))


def lan_addresses():
    for entries in psutil.net_if_addrs().values():
        for addr in entries:
            if addr.family == socket.AF_INET:
                ip = ipaddress.ip_address(addr.address)
                if any(ip in network for network in LAN_NETWORKS):
                    yield addr.address


async def main():
    parser = argparse.ArgumentParser(description="Soybean agent Web")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--no-browser", action="store_true")
    args = parser.parse_args()
    if not 0 <= args.port <= 65535:
        parser.error("端口应在 0 到 65535 之间。")
    if bot.DEFAULT_WORKSPACE.is_symlink():
        parser.error("默认工作目录不能为符号链接。")
    bot.DEFAULT_WORKSPACE.mkdir(exist_ok=True)
    web = Web()
    config = uvicorn.Config(web.app, host="0.0.0.0", port=args.port, proxy_headers=False,
                            log_level="warning", access_log=False, timeout_graceful_shutdown=3,
                            headers=[("Cache-Control", "no-store"), ("Referrer-Policy", "no-referrer"),
                                     ("X-Content-Type-Options", "nosniff")])

    class Server(uvicorn.Server):
        async def startup(self, sockets=None):
            await super().startup(sockets)
            if not self.started:
                return
            port = self.servers[0].sockets[0].getsockname()[1]
            url = f"http://127.0.0.1:{port}/#{web.local_key}"
            print("本机", url)
            for ip in lan_addresses():
                print("局域网", f"http://{ip}:{port}/#{web.lan_key}")
            print("请仅在可信网络分享局域网链接。输入 /quit 关闭所有页面和服务。", flush=True)
            if not args.no_browser:
                asyncio.create_task(asyncio.to_thread(webbrowser.open_new_tab, url))

        async def on_tick(self, counter):
            return web.closing.is_set() or await super().on_tick(counter)

        async def shutdown(self, sockets=None):
            web.close()
            await super().shutdown(sockets)
            if web.jobs:
                await asyncio.gather(*(j.task for j in web.jobs.values()), return_exceptions=True)

    loop = asyncio.get_running_loop()

    def terminal_input():
        line = sys.stdin.readline()
        if not line:
            loop.remove_reader(sys.stdin)
        elif line.strip().lower() == "/quit":
            web.close()

    if sys.stdin.isatty():
        loop.add_reader(sys.stdin, terminal_input)
    try:
        async with bot.client:
            await Server(config).serve()
    finally:
        if sys.stdin.isatty():
            loop.remove_reader(sys.stdin)


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        pass
