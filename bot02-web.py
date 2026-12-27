"""运行 python bot02-web.py，其他设备可使用终端显示的局域网链接。"""
import argparse
import asyncio
import ipaddress
import json
import os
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
from agents import function_tool
from starlette.applications import Starlette
from starlette.responses import FileResponse, JSONResponse, Response, StreamingResponse
from starlette.routing import Route

import bot02 as bot
from mcp_servers import ALLOWED_TOOLS, SERVICE_NAMES, configuration_status
from media_tools import MODEL_NAMES
from tool_calls import primary, summarize_result
from tool_loader import CUSTOM_TOOLS, INPUT_TOOLS, groups_for
from vision import IMAGE_TYPES

from ui.resources import FILES, MAX_CHAT_BYTES, PAGE_CSP, decode_images
from ui.chat_store import MAX_IMAGE_BYTES, MAX_IMAGE_EDGE, MAX_IMAGES, MEDIA_FILE, RequestError, Store, encode, field
from ui.presence import Presence
from ui.sources import SourceIndex

ROOT = Path(__file__).resolve().parent
UI = ROOT / "ui"
DATA = Path.home() / ".local/share/soyagent02"
LAN_GROUPS = {"日期时间", "文生图", "文生视频", "文生3D", "Exa网页搜索与读取",
              "高德天气预报", "高德地点与周边", "高德驾车路线", "Notion搜索与读取"}
WEB_HINT = """
网页端每轮初始工具以此为准：load_tools 和 ask_clarification 都能直接调用。先结合对话、附件判断用户意图。
若指代不明、缺少必要条件或有多种会明显改变答案或操作的理解，且无法从上下文判断，
务必先单独调用 ask_clarification，等待用户补充，再继续原任务。不要只在正文反问或先猜测执行。
例如查天气缺城市时问城市，要求“帮我优化一下”却有多个可能目标时问具体目标。
每次只问最影响结果的一件事。给出 2–4 个具体不同的简短选项，需填写地名等具体值时传空数组。
问题明确、细节无关紧要或用户已让你自行选择时直接回答。不要把知识不确定或检索失败转给用户决定。
ask_clarification 返回的是用户本人对本轮问题的补充。不要重复询问已知信息。
付费生成工具会让用户选择适用的模型和参数，展示费用并等待确认，禁止用 ask_clarification 代替或重复询问。

引用网页时，把来源紧跟在对应的结论或条目末尾。检索工具给出的本轮来源编号用【1】或【1，2】表示。
提及文献、文章时将标题写为 [真实标题](#source-1)，后接作者、年份与简述，句末标【1】。
只使用对应资料的真实编号，不沿用历史编号。无编号但有明确网址时用 [标题](完整网址)。
不要编造链接、编号或题录，不要另列重复的参考链接，也不要手写站点标签。

使用 Markdown 段落和列表回答，不使用表格。比较数据时按对象分条列出，写清数值和单位，
引用紧跟对应条目。列表按主题分组，避免重复标题。
"""


def available(mode, local, web=True):
    return {k: names for k, (service, names) in groups_for(mode).items()
            if (local or k in LAN_GROUPS) and (web or service != "exa")}


def mcp_catalog(local):
    """只列出当前设备能看到的服务及工具。"""
    visible = {name for names in available("full" if local else "qa", local).values() for name in names}
    return {
        key: dict(name=SERVICE_NAMES[key], tools={k: v for k, v in tools.items() if k in visible})
        for key, tools in ALLOWED_TOOLS.items() if visible.intersection(tools)
    }


def workspace_entries(prefix, images_only=False):
    """补全只列当前工作目录中的名称，选中并发送后再由 build_message 读取内容。"""
    if not isinstance(prefix, str) or len(prefix) > 4096 or not isinstance(images_only, bool):
        raise RequestError("文件名或筛选条件无效。")
    if prefix.startswith(("/", "~")) or ".." in prefix.split("/") or "\0" in prefix:
        raise RequestError("只能在当前工作目录内补全。", 403)
    parent, _, query = prefix.rpartition("/")
    query = query.casefold()
    matches = []
    try:
        root = bot.DEFAULT_WORKSPACE.resolve()
        folder = (root / parent).resolve()
        if not folder.is_relative_to(root):
            raise RequestError("只能在当前工作目录内补全。", 403)
        for entry in folder.iterdir():
            name = entry.name
            if query not in name.casefold() or (name.startswith(".") and not query.startswith(".")):
                continue
            if not name.isprintable() or '"' in name or entry.is_symlink():
                continue
            directory = entry.is_dir()
            if not directory and (not entry.is_file() or (images_only and entry.suffix.lower() not in IMAGE_TYPES)):
                continue
            matches.append(dict(name=name, folder=directory))
    except (OSError, RuntimeError):
        return []
    matches.sort(key=lambda item: (not item["name"].casefold().startswith(query),
                                   not item["folder"], item["name"].casefold()))
    return matches[:100]


def tool_info(name, arguments, arg):
    """文件名取自原参数，避免较长的路径在文件名前被截断。"""
    info = dict(name=name, subject=arg)
    if name not in {"read", "ls", "write", "edit"}:
        return info
    try:
        args = json.loads(arguments or "{}")
    except ValueError:
        return info
    if not isinstance(args, dict) or not isinstance(args.get("path"), str):
        return info
    info["subject"] = Path(args["path"]).name[:255] or arg
    offset = args.get("offset")
    if name == "read" and isinstance(offset, int) and offset > 1:
        info["offset"] = offset
    return info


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
        self.chat, self.user, self.msg, self.history = start
        self.model, self.effort, self.mode = model, effort, mode
        self.local, self.web = local, web
        self.events = asyncio.Queue()
        self.ready = asyncio.Event()
        self.ready.set()
        self.state = dict(model=model, effort=effort, webEnabled=web, pausedAt=None, pausedMs=0,
                          web=None, clarification=None)
        self.answer = None
        self.offer = None
        self.ask_tool = function_tool(self.ask_clarification)
        self.sources = SourceIndex()
        self.tools = {}
        self.pool = bot.MCPPool()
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
        if self.state["clarification"]:
            raise RequestError("正在等待补充信息。", 409)
        if action == "pause" and self.ready.is_set():
            self.ready.clear()
            self.state["pausedAt"] = now
        elif action == "resume" and not self.ready.is_set():
            self.ready.set()
            self.state["pausedMs"] += now - self.state["pausedAt"]
            self.state["pausedAt"] = None
        self.send("control", **self.state)

    async def ask_clarification(self, question: str, options: list[str]) -> str:
        """关键意图无法判断时先向用户提一个问题。options 给出 2–4 个可选答案，或 [] 让用户填写。"""
        await self.ready.wait()
        question = question.strip()
        if not question or len(question) > 500:
            return "请用简短、具体的问题重新调用。"
        if self.answer is not None or any(b.get("question") == question for b in self.blocks):
            return "请勿重复追问，使用用户已提供的补充。"
        choices = (s.strip() for s in options)
        options = list(dict.fromkeys(s for s in choices if 0 < len(s) <= 160))[:4]
        return await self._ask(question, options)

    async def choose_media(self, offer):
        # 每次都生成新的确认 ID，普通追问和此前的选择都不能授权扣费。
        await self.ready.wait()
        if self.stopped or self.answer is not None:
            return None
        return await self._ask(offer.question, [], offer)

    async def _ask(self, question, options, offer=None):
        self.answer = asyncio.get_running_loop().create_future()
        self.offer = offer
        self.state["clarification"] = dict(id=secrets.token_hex(16), question=question, options=options)
        if offer:
            self.state["clarification"]["models"] = [model.public() for model in offer.models]
        started = time.monotonic()
        self.send("control", **self.state)
        try:
            answer = await self.answer
        finally:
            self.answer = None
            self.offer = None
            self.state["clarification"] = None
            self.state["pausedMs"] += int((time.monotonic() - started) * 1000)
            self.send("control", **self.state)
        self.emit(dict(type="clarified", question=question, answer=answer.summary if offer else answer))
        return answer

    def clarify(self, data):
        pending = self.state["clarification"]
        if (self.stopped or not pending or pending["id"] != data.get("id")
                or self.answer.done()):
            raise RequestError("这次追问已结束，请查看最新回答。", 409)
        answer = field(data, "answer", 4000)
        if self.offer:
            try:
                answer = self.offer.select(answer, data.get("duration"), model=data.get("mediaModel"),
                                           ratio=data.get("ratio"), audio=data.get("audio"), enhance=data.get("enhance"))
            except ValueError as error:
                raise RequestError(str(error)) from error
        self.answer.set_result(answer)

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
        if kind == "text" and self.blocks and self.blocks[-1]["type"] == "text":
            self.blocks[-1]["text"] += event["text"]
        else:
            self.blocks.append(event)
        if kind != "text" or time.monotonic() - self.saved > 0.6:
            self.checkpoint()
        self.events.put_nowait(encode(event) + "\n")

    def tool_status(self):
        web = None
        if self.tools:
            info, label, _ = next(iter(self.tools.values()))
            phase = {"web_search_exa": "web_search", "web_fetch_exa": "web_fetch"}.get(info["name"], "tool")
            web = dict(info, phase=phase, host=label)
        self.state["web"] = web
        self.send("control", **self.state)

    async def on_tool_start(self, context, agent, tool):
        await self.ready.wait()
        if tool.name == self.ask_tool.name:
            return
        arg = primary(context.tool_arguments)
        label = f"{tool.name}({arg})" if arg else tool.name
        info = tool_info(tool.name, context.tool_arguments, arg)
        self.tools[context.tool_call_id] = (info, label, time.monotonic())
        self.tool_status()

    async def on_tool_end(self, context, agent, tool, result):
        if tool.name == self.ask_tool.name:
            return
        # load_tools 每次替换工具列表，保留网页端独有的追问工具。
        if tool.name == "load_tools" and self.ask_tool not in agent.tools:
            agent.tools.append(self.ask_tool)
        info, label, started = self.tools.pop(context.tool_call_id)
        text, failed = summarize_result(result)
        media = (tool.name in ("generate_image", "generate_video", "generate_3d")
                 and isinstance(result, dict) and "file" in result)
        if media:
            text = result["scale"]
        if tool.name in ("web_search_exa", "web_fetch_exa") and not failed:
            items = self.sources.register(context.tool_call_id, result,
                                          context.tool_arguments if tool.name == "web_fetch_exa" else None)
            if items:
                self.emit(dict(type="sources", items=items))
            if pages := self.sources.calls.get(context.tool_call_id):
                info["sourceIds"] = [page["id"] for page in pages]
                text = "已返回网页资料"
        self.emit(dict(info, type="tool", label=f"{label} · {time.monotonic()-started:.1f}s  {text}", failed=failed))
        self.tool_status()
        if media:
            block = dict(type="media", file=result["file"], model=MODEL_NAMES[result["model"]])
            if result.get("preview"):
                block["preview"] = result["preview"]
            self.emit(block)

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
        config.call_model_input_filter = lambda data: self.sources.annotate(bot.forward_tool_images(data))
        async with self.pool as pool:
            pool.callback(pool.servers.clear)
            agent = bot.for_question(bot.agent, pool, self.mode,
                                     allowed_groups=available(self.mode, self.local, self.web),
                                     media_dir=self.db.media_dir(self.chat["id"]), choose_media=self.choose_media)
            agent.model = bot.OpenAIChatCompletionsModel(model=self.model, openai_client=bot.client)
            agent.tools.append(self.ask_tool)
            agent.model_settings = agent.model_settings.resolve({"parallel_tool_calls": False})
            agent.instructions += WEB_HINT
            if not self.local:
                agent.instructions += (
                    "局域网会话可使用已开放的查询工具、文生图、文生视频和文生3D，不能访问主机文件或执行命令。"
                    "仅在用户要求时搜索或读取 Notion，不能新建或编辑页面。"
                )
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
                            if event.data.delta:
                                self.emit(dict(type="text", text=event.data.delta))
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
            if not any(b["type"] in ("text", "media") for b in self.blocks):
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
    if not file.is_file():
        return Response(status_code=404)
    return Response(file.read_bytes(), media_type=mime, headers={"Content-Security-Policy": PAGE_CSP})


class Web:
    def __init__(self, data=DATA, report_online=None):
        self.data = data
        self.local_key = secrets.token_urlsafe(24)
        self.lan_key = secrets.token_urlsafe(24)
        self.stores = {}
        self.browsers = {}
        self.jobs = {}
        self.presence = Presence(report_online)
        self.closing = asyncio.Event()
        self.app = Starlette(routes=[
            Route("/api/{action}", self.post, methods=["POST"]),
            Route("/chat", self.post, methods=["POST"]),
            Route("/images/{chat}/{image}", self.image),
            Route("/media/{chat}/{file}", self.media),
            Route("/library/{file}", self.media),
            Route("/{path:path}", static_page),
        ], exception_handlers={RequestError: self.error})

    @staticmethod
    async def error(request, exc):
        return JSONResponse({"error": str(exc)}, exc.status)

    def close(self):
        self.closing.set()
        self.presence.clear()
        for job in self.jobs.values():
            job.control("stop")

    def media_store(self, request):
        # 只允许已经使用有效启动链接登录过的同源浏览器获取媒体。
        key = request.cookies.get("soy02")
        db = self.browsers.get(key)
        if db and db.path.stem == "local" and request.client.host != "127.0.0.1":
            raise RequestError("无权访问该文件。", 403)
        if db is None or request.headers.get("sec-fetch-site") not in (None, "same-origin", "none"):
            raise RequestError("无权访问该文件。", 403)
        return db

    async def image(self, request):
        db = self.media_store(request)
        mime, data = db.image(request.path_params["chat"], request.path_params["image"])
        return Response(data, media_type=mime, headers={"Cross-Origin-Resource-Policy": "same-origin"})

    async def media(self, request):
        db = self.media_store(request)
        name = request.path_params["file"]
        if not MEDIA_FILE.fullmatch(name):
            return Response(status_code=404)
        folder = db.media_dir(request.path_params["chat"]) if "chat" in request.path_params else db.library_dir
        path = folder / name
        if folder.is_symlink() or not path.is_file() or path.is_symlink():
            return Response(status_code=404)
        # FileResponse 支持 Range 请求，允许视频拖动进度条。
        mime = "model/gltf-binary" if path.suffix == ".glb" else None
        return FileResponse(path, media_type=mime, headers={
            "Cross-Origin-Resource-Policy": "same-origin", "Cache-Control": "private, no-store",
            "X-Content-Type-Options": "nosniff",
        })

    async def post(self, request):
        token = request.headers.get("x-soybean", "").encode()
        local = request.client.host == "127.0.0.1" and secrets.compare_digest(token, self.local_key.encode())
        if not local and not secrets.compare_digest(token, self.lan_key.encode()):
            raise RequestError("请使用终端中本次启动的完整链接访问。", 403)
        if (request.headers.get("origin") not in (None, "http://" + request.headers["host"])
                or request.headers.get("content-type", "").split(";")[0] != "application/json"):
            raise RequestError("请求来源或格式无效。", 403)
        action = request.path_params.get("action", "chat")
        limit = MAX_CHAT_BYTES if action in ("chat", "image-preview") else 100000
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
            if not local:
                raise RequestError("只有本机可以关闭服务。局域网用户可在页面输入 /quit 退出当前标签页。", 403)
            self.close()
            return JSONResponse({"closed": True})
        if self.closing.is_set():
            if action == "watch":
                return JSONResponse({"closed": True})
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
            models = [dict(id=m, label=bot.MODEL_LABELS[m], efforts=bot.EFFORT_LEVELS[m], effort=bot.load_effort(m))
                      for m in bot.MODELS]
            modes = bot.MODES if local else {"qa": bot.MODES["qa"]}
            automatic = {label: (tool.__name__,) for label, tool in INPUT_TOOLS.items()}
            tools = {m: available(m, local) | automatic for m in modes}
            visible = {name for names in tools.get("full", tools["qa"]).values() for name in names}
            user_no, page = self.presence.join((local, key))
            response = JSONResponse(dict(
                db.index(), models=models, model=bot.load_choice("model", bot.MODELS, bot.DEFAULT_MODEL),
                user_no=user_no, page=page,
                greeting_name=os.getenv("SOY_GREETING_NAME", "").strip(),
                efforts=bot.EFFORT_LEVELS, mode=bot.load_choice("mode", modes, "qa") if local else "qa",
                modes=modes, local=local, tools=tools, mcp=mcp_catalog(local),
                custom_tools=[name for name in CUSTOM_TOOLS if name in visible],
                web={"available": True},
                image_limits=dict(count=MAX_IMAGES, bytes=MAX_IMAGE_BYTES, edge=MAX_IMAGE_EDGE),
            ))
            response.set_cookie("soy02", key, max_age=31536000, httponly=True, samesite="strict")
            return response

        db = self.browsers.get(key)
        if db is None or (db.path.stem == "local") != local:
            raise RequestError("请刷新页面重新连接。", 403)
        if action in ("watch", "leave"):
            page = field(data, "page", 32)
            if not re.fullmatch(r"[0-9a-f]{32}", page):
                raise RequestError("页面标识无效，请刷新页面。")
            if action == "leave":
                self.presence.leave((local, key), page)
                return JSONResponse({"ok": True})
            self.presence.touch((local, key), page)
            try:
                await asyncio.wait_for(self.closing.wait(), 20)
            except TimeoutError:
                pass
            return JSONResponse({"closed": self.closing.is_set()})
        if action == "image-preview":
            items = data.get("images")
            if not isinstance(items, list) or len(items) != 1:
                raise RequestError("每次只能预览一张照片。")
            image, = await asyncio.to_thread(decode_images, items)
            if "id" in image:
                raise RequestError("请选择要预览的照片。")
            headers = {"Cache-Control": "no-store"}
            if image.get("photo"):
                headers["X-Photo-Kind"] = image["photo"]
            return Response(image["data"], media_type=image["mime"], headers=headers)
        if action == "files":
            if not local:
                raise RequestError("文件补全仅限本机。", 403)
            entries = await asyncio.to_thread(workspace_entries, data.get("prefix", ""), data.get("images", False))
            return JSONResponse(entries)
        if action == "mcp":
            services = mcp_catalog(local)
            states = await asyncio.to_thread(lambda: {key: configuration_status(key) for key in services})
            for job in self.jobs.values():
                if job.db is db:
                    for key in job.pool.servers.keys() & services.keys():
                        states[key] = "connected"
            return JSONResponse(states)
        if action == "new":
            return JSONResponse(db.create())
        if action == "library":
            return JSONResponse(await asyncio.to_thread(db.library))
        if action == "library-remove":
            db.remove_item(field(data, "file"))
            return JSONResponse({"ok": True})
        chat = field(data, "chat")
        job = self.jobs.get((db.path, chat))
        if action == "open":
            result = db.open(chat, data.get("select", True) is not False)
            if job and result["messages"]:
                result["messages"][-1].update(job.state)
            return JSONResponse(result)
        if action == "title":
            return JSONResponse(db.rename(chat, field(data, "title", 100)))
        if action == "clear":
            if job:
                raise RequestError("请先停止当前回答，再清空对话记录。", 409)
            db.clear(chat)
            return JSONResponse({"ok": True})
        if action == "delete":
            if job:
                job.control("stop")
            db.delete(chat)
            return JSONResponse({"ok": True})
        if action == "control":
            if not job or job.msg["id"] != field(data, "message"):
                raise RequestError("这条回答已结束。", 409)
            op = field(data, "action")
            if op == "clarify":
                job.clarify(data)
                return JSONResponse({"ok": True})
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
        if effort not in bot.EFFORT_LEVELS.get(model, ()):
            raise RequestError("模型或推理强度不受支持。")
        if mode not in ("qa", "full") or (not local and mode != "qa") or not isinstance(web, bool):
            raise RequestError("权限模式或联网选项无效。", 403)
        prompt = data.get("prompt", "")
        if not isinstance(prompt, str) or len(prompt) > 20000:
            raise RequestError("请输入不超过 20000 字的文字。")
        images = await asyncio.to_thread(decode_images, data.get("images", []))
        if self.closing.is_set():
            raise RequestError("服务正在关闭。", 503)
        start = db.begin(chat, prompt.strip(), images)
        job = Reply(db, start, model, effort, mode, local, web)
        db.set_scope(chat, job.msg["id"], "allow")
        job.send("start", chat=job.chat, user=job.user, message=dict(job.msg, **job.state))
        for image in images:
            if image.get("photo"):
                live = image["photo"] == "live"
                job.emit(dict(type="tool", name="convert_live_photo", live=live,
                              subject="静态主图 · JPEG" if live else "JPEG",
                              label="已提取静态主图并移除拍摄位置等信息，模型只接收 JPEG。"))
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
    web = Web(report_online=lambda line: print(line, flush=True))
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
            print("仅限可信设备（共享生成额度和 Notion 读取权限） · 本机 /quit 关服")
            print(web.presence.summary(), "· /online 查看在线用户", flush=True)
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
        elif line.strip().lower() == "/online":
            print(web.presence.summary(), flush=True)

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
