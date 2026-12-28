"""运行 python bot02-web.py，其他设备可使用启动时提供的局域网链接。"""
import argparse
import asyncio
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
from agents import RunHooks, Runner, function_tool
from starlette.applications import Starlette
from starlette.responses import FileResponse, JSONResponse, Response, StreamingResponse
from starlette.routing import Route

import agent_runtime as bot
from core_tools import DEFAULT_WORKSPACE
from media_prompts import MediaDirector
from mentions import build_message
from mcp_servers import ALLOWED_TOOLS, SERVICE_NAMES, MCPPool, configuration_status, open_mcp_servers
import skill_catalog
from media_options import MODEL_NAMES, media_catalog, media_preset
from answer_stream import consume_stream
from context_budget import INPUT_LIMIT, cost, trim_tools, usage
from tool_calls import primary, summarize_result
from tool_loader import CUSTOM_TOOLS, INPUT_TOOLS, MODES, for_question, groups_for
from vision import forward_tool_images

from ui.resources import FILES, MAX_CHAT_BYTES, PAGE_CSP, decode_images
from ui.chat_store import MAX_IMAGE_BYTES, MAX_IMAGE_EDGE, MAX_IMAGES, MEDIA_FILE, RequestError, Store, encode, field, media_prefix
from ui.chat_store import clean_media_echo, context as chat_context
from ui.presence import Presence
from ui.sources import SourceIndex

ROOT = Path(__file__).resolve().parent
UI = ROOT / "ui"
DATA = Path.home() / ".local/share/soyagent02"
LAN_GROUPS = {"文生图", "文生视频", "表格展示", "Exa网页搜索与读取",
              "Notion搜索与读取"}
WEB_HINT = """
网页端每轮初始工具以此为准：可直接调用已列出的工具，包括 load_tools 和 ask_clarification。先结合对话、附件判断用户意图。
若指代不明、缺少必要条件或有多种会明显改变答案或操作的理解，且无法从上下文判断，
务必先单独调用 ask_clarification，等待用户补充，再继续原任务。不要只在正文反问或先猜测执行。
例如查天气缺城市时问城市，要求“帮我优化一下”却有多个可能目标时问具体目标。
每次只问最影响结果的一件事。给出 2–4 个具体不同的简短选项，需填写地名等具体值时传空数组。
问题明确、细节无关紧要或用户已让你自行选择时直接回答。不要把知识不确定或检索失败转给用户决定。
ask_clarification 返回的是用户本人对本轮问题的补充。不要重复询问已知信息。
调用媒体生成工具前，如果核心创作意图确实不明确，使用 ask_clarification 补充关键细节。
用户已给出主体或授权发挥时调用对应工具，图片和视频按提示词直接生成。

引用网页时，把来源紧跟在对应的结论或条目末尾。检索工具给出的本轮来源编号用【1】或【1，2】表示。
提及文献、文章时将标题写为 [真实标题](#source-1)，后接作者、年份与简述，句末标【1】。
只使用对应资料的真实编号，不沿用历史编号。无编号但有明确网址时用 [标题](完整网址)。
不要编造链接、编号或题录，不要另列重复的参考链接，也不要手写站点标签。

工具进度由界面自动展示，直接执行所需操作，不逐步播报或输出内部推理。普通解释使用 Markdown 段落和列表。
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


def workspace_entries(prefix):
    """补全只列当前工作目录中的名称，选中并发送后再由 build_message 读取内容。"""
    if not isinstance(prefix, str) or len(prefix) > 4096:
        raise RequestError("文件名无效。")
    if prefix.startswith(("/", "~")) or ".." in prefix.split("/") or "\0" in prefix:
        raise RequestError("只能在当前工作目录内补全。", 403)
    parent, _, query = prefix.rpartition("/")
    query = query.casefold()
    matches = []
    try:
        root = DEFAULT_WORKSPACE.resolve()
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
            if not directory and not entry.is_file():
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
        if not isinstance(turn.get("content"), list):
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


class ReplyEvents:
    """排队的多轮回答共用一条连接。断开后只维护可恢复的会话状态。"""

    def __init__(self):
        self.queue = asyncio.Queue()

    def send(self, event):
        if self.queue is not None:
            self.queue.put_nowait(encode(event) + "\n" if event is not None else None)

    async def stream(self):
        try:
            while (line := await self.queue.get()) is not None:
                # 只合并已到达的事件，不延迟首字，也不跨过结束标记。
                batch = [line]
                while len(batch) < 64 and not self.queue.empty():
                    if (line := self.queue.get_nowait()) is None:
                        yield "".join(batch)
                        return
                    batch.append(line)
                yield "".join(batch)
        finally:
            self.queue = None


class Reply(RunHooks):
    """每轮有独立的模型、工具集和事件流。刷新页面后可以从数据库恢复。"""

    def __init__(self, db, start, model, effort, mode, local, web, *, preset=None, skills=None, sdk_model=None):
        super().__init__()
        self.db = db
        self.chat, self.user, self.msg, self.history = start
        self.model, self.effort, self.mode = model, effort, mode
        self.sdk_model = sdk_model or bot.ResponsesModel(model=model, openai_client=bot.client)
        self.local, self.web = local, web
        self.events = ReplyEvents()
        self.waiting = []
        self.compaction = None
        self.after_compaction = []
        self.ready = asyncio.Event()
        self.ready.set()
        self.state = dict(model=model, effort=effort, webEnabled=web, pausedAt=None, pausedMs=0,
                          web=None, clarification=None, phase="waiting")
        self.answer = None
        self.ask_tool = function_tool(self.ask_clarification)
        self.sources = SourceIndex()
        self.tools = {}
        self.media_details = {}
        self.preset = media_preset(preset)
        self.skills = skills or {}
        self.echo = self.pending_text = ""
        self.pool = MCPPool()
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

    async def wait_until_active(self):
        await self.ready.wait()
        if self.stopped:
            raise asyncio.CancelledError

    async def ask_clarification(self, question: str, options: list[str]) -> str:
        """关键意图无法判断时先向用户提一个问题。options 给出 2–4 个可选答案，或 [] 让用户填写。"""
        await self.wait_until_active()
        question = question.strip()
        if not question or len(question) > 500:
            return "请用简短、具体的问题重新调用。"
        if self.answer is not None or any(b.get("question") == question for b in self.blocks):
            return "请勿重复追问，使用用户已提供的补充。"
        choices = (s.strip() for s in options)
        options = list(dict.fromkeys(s for s in choices if 0 < len(s) <= 160))[:4]
        answer = await self._ask(dict(question=question, options=options))
        self.emit(dict(type="clarified", question=question, answer=answer))
        return answer

    async def _ask(self, question):
        self.answer = asyncio.get_running_loop().create_future()
        self.state["clarification"] = dict(question, id=secrets.token_hex(16))
        started = time.monotonic()
        self.send("control", **self.state)
        try:
            answer = await self.answer
        finally:
            self.answer = None
            self.state["clarification"] = None
            self.state["pausedMs"] += int((time.monotonic() - started) * 1000)
            self.send("control", **self.state)
        return answer

    async def ask_creative_detail(self, question, options):
        # 同一轮已经回答过的问题直接复用原文，不能把追问工具的错误提示当作用户回答。
        for block in self.blocks:
            if block.get("type") == "clarified" and block["question"] == question:
                return block["answer"]
        if self.answer is not None:
            return ""
        return await self.ask_clarification(question, options)

    def clarify(self, data):
        pending = self.state["clarification"]
        if (self.stopped or not pending or pending["id"] != data.get("id")
                or self.answer.done()):
            raise RequestError("这次追问已结束，请查看最新回答。", 409)
        self.answer.set_result(field(data, "answer", 4000))

    def send(self, kind, **data):
        self.events.send(dict(type=kind, **data))

    def queue_view(self):
        return [dict(id=item["id"], text=item["prompt"][:120], images=len(item["images"]))
                for item in self.waiting]

    def queue_changed(self, interrupt=False):
        waiting = self.queue_view()
        self.send("queue", waiting=waiting)
        if interrupt:
            self.control("stop")
        return JSONResponse(dict(waiting=waiting))

    def checkpoint(self, status="streaming", error=""):
        compacted = None
        if status == "done" and self.compaction:
            # 保留最后一次 SDK 压缩后的公开内容，沿用普通历史的过滤规则。
            tail = dict(role="assistant", status="done", blocks=list(clean_media_echo(self.after_compaction)))
            compacted = [self.compaction, *chat_context([tail], after_compaction=True)]
        saved = self.db.checkpoint(self.chat["id"], self.msg["id"], self.blocks, status, error,
                                   compaction=compacted)
        self.saved = time.monotonic()
        return saved

    def emit(self, event):
        kind = event["type"]
        if self.compaction and kind in ("clarified", "table", "media", "sources"):
            self.after_compaction.append(event)
        if kind == "media":
            self.echo = media_prefix(event)
            self.pending_text = ""
        if kind == "text" and self.blocks and self.blocks[-1]["type"] == "text":
            self.blocks[-1]["text"] += event["text"]
        else:
            self.blocks.append(event)
        # 资料和对应工具一起保存。并行子调用共享检查点，外层工具结束时立即保存。
        batch = kind in ("text", "sources") or (kind == "tool" and bool(self.tools))
        if not batch or time.monotonic() - self.saved > 0.6:
            self.checkpoint()
        self.events.send(event)

    def phase(self, value):
        if value == "thinking" and self.effort == "off":
            return
        if value != self.state["phase"]:
            self.state["phase"] = value
            self.send("phase", phase=value)

    def write(self, text):
        # 只在交付作品后的首段缓冲可能的元数据前缀，正文第一个不匹配的字立即发出。
        if self.echo:
            text = self.pending_text + text
            candidate = text.lstrip()
            if self.echo.startswith(candidate) and len(text) <= len(self.echo) + 16:
                self.pending_text = text
                return
            if candidate.startswith(self.echo):
                text = candidate[len(self.echo):].lstrip("\r\n")
                if not text:
                    self.pending_text = self.echo
                    return
            self.echo = self.pending_text = ""
        self.state["phase"] = "writing"
        self.emit(dict(type="text", text=text))

    def tool_status(self):
        web = None
        if self.tools:
            # 编排期间优先显示正在执行的具体操作。
            info, label, _ = next(reversed(self.tools.values()))
            phase = {"web_search_exa": "web_search", "web_fetch_exa": "web_fetch"}.get(info["name"], "tool")
            web = dict(info, phase=phase, host=label)
        if self.state["web"] == web and self.state["phase"] == "waiting":
            return
        self.state["web"] = web
        self.state["phase"] = "waiting"
        self.send("control", **self.state)

    async def on_tool_start(self, context, agent, tool):
        await self.wait_until_active()
        if tool.name == self.ask_tool.name:
            return
        arg = primary(context.tool_arguments)
        label = f"{tool.name}({arg})" if arg else tool.name
        info = tool_info(tool.name, context.tool_arguments, arg)
        self.tools[context.tool_call_id] = (info, label, time.monotonic())
        self.tool_status()

    async def on_tool_end(self, context, agent, tool, result):
        # load_tools 会替换工具列表，保留网页专用的追问工具。
        if tool.name == "load_tools" and self.ask_tool not in agent.tools:
            agent.tools.append(self.ask_tool)
        if tool.name == self.ask_tool.name:
            return
        info, label, started = self.tools.pop(context.tool_call_id)
        if tool.name == "codemode":
            # 超时取消的子调用不会再触发 on_tool_end。
            for key in list(self.tools):
                if key.startswith(context.tool_call_id + "."):
                    del self.tools[key]
        text, failed = summarize_result(result, tool.name)
        media = (tool.name in ("generate_image", "generate_video")
                 and isinstance(result, dict) and "file" in result)
        if media:
            text = result["scale"]
            info.update(self.media_details.pop(result["file"], {}))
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
            self.emit(dict(type="media", file=result["file"], model=MODEL_NAMES[result["model"]], scale=text,
                           subject=info["subject"]))

    def model_input(self, data):
        model = forward_tool_images(data)
        trimmed = trim_tools(model)
        model = self.sources.annotate(model)
        self.state["context"] = usage(model.input, compacted=trimmed)
        self.send("context", context=self.state["context"])
        return model

    async def on_llm_end(self, context, agent, response):
        for item in response.output:
            if item.type == "compaction" and getattr(item, "encrypted_content", None):
                self.compaction = item.model_dump(include={"type", "id", "encrypted_content"}, exclude_none=True)
                self.after_compaction.clear()
            elif self.compaction and item.type == "message":
                text = "".join(p.text for p in item.content if p.type == "output_text")
                if text:
                    self.after_compaction.append(dict(type="text", text=text))
        # 使用这一次模型请求的用量。累加多轮请求会重复计算相同的历史记录。
        if response.usage.input_tokens:
            stats = dict(self.state["context"], used=response.usage.input_tokens + response.usage.output_tokens,
                         measured=True)
            self.state["context"] = stats
            self.send("context", context=stats)

    async def generate(self):
        history = model_history(self.history)
        current = history[-1]
        prompt = next((b["text"] for b in self.user["blocks"] if b["type"] == "text"), "")
        skill = skill_catalog.selected(self.skills, prompt)
        if skill:
            self.emit(dict(type="tool", name="load_skill", label="已加载技能", subject=skill.title))
        if self.local and isinstance(current["content"], str):
            history[-1], attached, warnings = await asyncio.to_thread(
                build_message, current["content"], DEFAULT_WORKSPACE)
            if attached:
                self.emit(dict(type="tool", label="已附加 " + "、".join(attached)))
            for warning in warnings:
                self.emit(dict(type="tool", label=warning, failed=True))

        config = bot.make_run_config(self.model, self.effort)
        config.call_model_input_filter = self.model_input
        async with self.pool as pool:
            pool.callback(pool.servers.clear)
            director = MediaDirector(bot.client, self.model, ask=self.ask_creative_detail,
                                     before_submit=self.wait_until_active)
            agent = for_question(bot.agent, pool, self.mode,
                                 allowed_groups=available(self.mode, self.local, self.web),
                                 media_dir=self.db.media_dir(self.chat["id"]), director=director,
                                 preset=self.preset, skills=self.skills, selected_skill=skill,
                                 media_details=self.media_details, emit=self.emit, hooks=self)
            agent.model = self.sdk_model
            agent.tools.append(self.ask_tool)
            agent.model_settings = agent.model_settings.resolve({"parallel_tool_calls": False})
            agent.instructions += WEB_HINT
            if not self.local:
                agent.instructions += (
                    "局域网会话可使用已开放的查询工具、文生图和文生视频，不能访问主机文件或执行命令。"
                    "仅在用户要求时搜索或读取 Notion，不能新建或编辑页面。"
                )
            if not self.web:
                agent.instructions += "本轮禁用 Exa 搜索和网页读取。"
            while True:
                result = Runner.run_streamed(
                    agent, history, context=DEFAULT_WORKSPACE, hooks=self,
                    run_config=config, max_turns=None,
                )
                await consume_stream(result, self.write, self.phase, self.wait_until_active)
                if not result.interruptions:
                    break
                if not self.local or self.mode != "full":
                    raise PermissionError()
                history = result.to_state()
                for item in result.interruptions:
                    history.approve(item)
            if not any(b["type"] in ("text", "media", "table") for b in self.blocks):
                raise ValueError("empty response")

    async def run(self):
        status, error = "done", ""
        try:
            self.started = True
            if self.stopped:
                raise asyncio.CancelledError
            await self.generate()
            if self.pending_text and self.pending_text.strip() != self.echo:
                self.echo = ""
                self.write(self.pending_text)
            await self.ready.wait()
        except asyncio.CancelledError:
            status = "stopped"
        except Exception as exc:
            status, error = "error", f"请求失败（{type(exc).__name__}），请检查配置或重试。"
        info = None
        try:
            if self.checkpoint(status, error):
                info = self.db.context_usage(self.chat["id"])
        except Exception:
            status, error = "error", "对话保存失败，请检查磁盘空间和文件权限。"
        self.send(status, error=error, context=info, more=bool(self.waiting))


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
    def __init__(self, data=DATA):
        self.data = data
        bundled = skill_catalog.discover(skill_catalog.ROOT)
        self.skills = {False: bundled, True: skill_catalog.discover(data / "skills") | bundled}
        self.local_key = secrets.token_urlsafe(24)
        self.lan_key = secrets.token_urlsafe(24)
        self.stores = {}
        self.browsers = {}
        self.jobs = {}
        self.sdk_models = {}
        self.presence = Presence()
        self.notion_login = asyncio.Lock()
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
            job.waiting.clear()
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
        return FileResponse(path, headers={
            "Cross-Origin-Resource-Policy": "same-origin", "Cache-Control": "private, no-store",
            "X-Content-Type-Options": "nosniff",
        })

    async def post(self, request):
        token = request.headers.get("x-soybean", "").encode()
        local = request.client.host == "127.0.0.1" and secrets.compare_digest(token, self.local_key.encode())
        if not local and not secrets.compare_digest(token, self.lan_key.encode()):
            raise RequestError("请使用本次启动时提供的完整链接访问。", 403)
        if (request.headers.get("origin") not in (None, "http://" + request.headers["host"])
                or request.headers.get("content-type", "").split(";")[0] != "application/json"):
            raise RequestError("请求来源或格式无效。", 403)
        action = request.path_params.get("action", "chat")
        limit = MAX_CHAT_BYTES if action in ("chat", "enqueue", "image-preview") else 100000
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
            modes = MODES if local else {"qa": MODES["qa"]}
            automatic = {label: (tool.__name__,) for label, tool in INPUT_TOOLS.items()}
            tools = {m: available(m, local) | automatic for m in modes}
            visible = {name for names in tools.get("full", tools["qa"]).values() for name in names}
            user_no, page = self.presence.join((local, key))
            response = JSONResponse(dict(
                db.index(), models=models, model=bot.DEFAULT_MODEL,
                user_no=user_no, page=page,
                context=usage([]),
                efforts=bot.EFFORT_LEVELS, mode=bot.load_choice("mode", modes, "qa") if local else "qa",
                modes=modes, local=local, tools=tools, mcp=mcp_catalog(local),
                skills=[s.metadata() for s in self.skills[local].values()], media=media_catalog(),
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
        if action == "skill":
            skill = self.skills[local].get(field(data, "name"))
            if not skill:
                raise RequestError("未找到该技能。", 404)
            return JSONResponse(dict(body=skill.body))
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
            entries = await asyncio.to_thread(workspace_entries, data.get("prefix", ""))
            return JSONResponse(entries)
        if action == "notion-login":
            if not local:
                raise RequestError("仅本机可授权 Notion。", 403)
            if self.notion_login.locked():
                raise RequestError("Notion 授权正在进行中。", 409)
            async with self.notion_login:
                try:
                    async with open_mcp_servers(login_notion=True, only="notion") as servers:
                        connected = bool(servers)
                except Exception:
                    connected = False
                if not connected:
                    raise RequestError("Notion 授权未完成，请检查网络和浏览器后重试。", 502)
            return JSONResponse({"ok": True})
        if action == "mcp":
            services = mcp_catalog(local)
            states = await asyncio.to_thread(lambda: {key: configuration_status(key) for key in services})
            for job in self.jobs.values():
                if job.db is db:
                    for key in job.pool.servers.keys() & services.keys():
                        states[key] = "connected"
            if local:
                states["online"] = self.presence.summary()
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
            if job and data.get("select") is False and data.get("message") == job.msg["id"]:
                # 刷新后的轮询无需重读全部历史、图片和上下文。换轮时回退完整快照。
                return JSONResponse(dict(message=dict(job.msg, **job.state, blocks=job.blocks),
                                         waiting=job.queue_view()))
            result = db.open(chat, data.get("select", True) is not False)
            result["chat"]["waiting"] = job.queue_view() if job else []
            if job and result["messages"]:
                result["messages"][-1].update(job.state, blocks=job.blocks)
                result["chat"]["context"] = job.state.get("context", job.chat["context"])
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
                job.waiting.clear()
                job.control("stop")
            db.delete(chat)
            return JSONResponse({"ok": True})
        if action in ("promote", "dequeue"):
            item_id = field(data, "item")
            item = next((q for q in job.waiting if q["id"] == item_id), None) if job else None
            if not item:
                raise RequestError("这条问题已不在队列中。", 409)
            job.waiting.remove(item)
            if action == "promote":
                job.waiting.insert(0, item)
            return job.queue_changed(interrupt=action == "promote")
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
        if action not in ("chat", "enqueue"):
            raise RequestError("未知接口。", 404)
        if bot.client.api_key == bot.MISSING_KEY:
            raise RequestError(bot.KEY_HINT)
        model, effort = field(data, "model"), field(data, "effort")
        mode, web = data.get("mode", "qa"), data.get("web", True)
        if effort not in bot.EFFORT_LEVELS.get(model, ()):
            raise RequestError("模型或推理强度不受支持。")
        if mode not in ("qa", "full") or (not local and mode != "qa") or not isinstance(web, bool):
            raise RequestError("权限模式或联网选项无效。", 403)
        try:
            preset = media_preset(data.get("preset"))
        except ValueError as exc:
            raise RequestError(str(exc)) from None
        prompt = data.get("prompt", "")
        if not isinstance(prompt, str):
            raise RequestError("请输入文字。")
        if cost(prompt) > INPUT_LIMIT:
            raise RequestError(f"本条文字估计超过平台的可用输入长度（约 {INPUT_LIMIT:,} tokens），请分段发送。")
        images = await asyncio.to_thread(decode_images, data.get("images", []))
        if self.closing.is_set():
            raise RequestError("服务正在关闭。", 503)
        if not prompt.strip() and not images:
            raise RequestError("请输入文字或添加图片。")
        # 图片解码会让出执行权。此时前一轮可能刚结束，也可能已有其他页面先发出了问题。
        job = self.jobs.get((db.path, chat))
        turn = dict(id=secrets.token_hex(16), prompt=prompt.strip(), images=images,
                    model=model, effort=effort, mode=mode, local=local, web=web, preset=preset)
        if action == "enqueue":
            if not job:
                return JSONResponse(dict(idle=True))
            if any("id" in image for image in images):
                raise RequestError("排队时请直接添加原图。")
            interrupt = data.get("interrupt") is True
            if interrupt:
                job.waiting.insert(0, turn)
            else:
                job.waiting.append(turn)
            return job.queue_changed(interrupt=interrupt)
        if job:
            raise RequestError("当前对话正在生成。", 409)
        job = self.start_turn(db, chat, turn)
        return StreamingResponse(job.events.stream(), media_type="application/x-ndjson")

    def start_turn(self, db, chat, turn, previous=None):
        # 等上一轮落库后再取上下文。同一条流继续发送后续回答，刷新后也能从 /open 恢复。
        # 模型适配器只保存接口能力。每轮的 Agent、历史、工具、权限仍相互独立。
        model = turn["model"]
        if model not in self.sdk_models:
            self.sdk_models[model] = bot.ResponsesModel(model=model, openai_client=bot.client)
        start = db.begin(chat, turn["prompt"], turn["images"])
        job = Reply(db, start, turn["model"], turn["effort"], turn["mode"], turn["local"], turn["web"],
                    preset=turn.get("preset"), skills=self.skills[turn["local"]], sdk_model=self.sdk_models[model])
        if previous:
            job.waiting = previous.waiting
            job.events = previous.events
        db.set_scope(chat, job.msg["id"], "allow")
        job.send("start", chat=dict(job.chat, waiting=job.queue_view()), user=job.user, message=dict(job.msg, **job.state))
        for image in turn["images"]:
            if image.get("photo"):
                live = image["photo"] == "live"
                job.emit(dict(type="tool", name="convert_live_photo", live=live,
                              subject="静态主图 · JPEG" if live else "JPEG",
                              label="已提取静态主图并移除拍摄位置等信息，模型只接收 JPEG。"))
        self.jobs[db.path, chat] = job
        job.task = asyncio.create_task(self.run_turn(job))
        return job

    async def run_turn(self, job):
        chat = job.chat["id"]
        key = job.db.path, chat
        try:
            await job.run()
            if job.waiting and not self.closing.is_set():
                self.start_turn(job.db, chat, job.waiting.pop(0), previous=job)
        except Exception:
            job.send("error", error="无法继续当前对话，请检查存储空间后重试。")
        finally:
            if self.jobs.get(key) is job:
                del self.jobs[key]
                job.events.send(None)


LAN_NETWORKS = tuple(map(ipaddress.ip_network, ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16")))


def lan_addresses():
    for entries in psutil.net_if_addrs().values():
        for addr in entries:
            if addr.family == socket.AF_INET:
                ip = ipaddress.ip_address(addr.address)
                if any(ip in network for network in LAN_NETWORKS):
                    yield addr.address


def startup_message(local_url, lan_urls):
    lines = ["SoyBuddy", "", f"  本机    {local_url}"]
    for url in dict.fromkeys(lan_urls):
        lines.append(f"  局域网  {url}")
    if lan_urls:
        lines.append("  仅向可信设备分享链接，局域网用户可使用生成额度和 Notion 读取权限。")
    return "\n".join(lines)


async def main():
    parser = argparse.ArgumentParser(description="SoyBuddy Web")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--no-browser", action="store_true")
    args = parser.parse_args()
    if not 0 <= args.port <= 65535:
        parser.error("端口应在 0 到 65535 之间。")
    if DEFAULT_WORKSPACE.is_symlink():
        parser.error("默认工作目录不能为符号链接。")
    DEFAULT_WORKSPACE.mkdir(exist_ok=True)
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
            lan_urls = [f"http://{ip}:{port}/#{web.lan_key}" for ip in lan_addresses()]
            print(startup_message(url, lan_urls))
            if not args.no_browser:
                asyncio.create_task(asyncio.to_thread(webbrowser.open_new_tab, url))

        async def on_tick(self, counter):
            return web.closing.is_set() or await super().on_tick(counter)

        async def shutdown(self, sockets=None):
            web.close()
            await super().shutdown(sockets)
            if web.jobs:
                await asyncio.gather(*(j.task for j in web.jobs.values()), return_exceptions=True)

    async with bot.client:
        await Server(config).serve()


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        pass
