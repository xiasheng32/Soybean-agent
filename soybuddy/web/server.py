"""HTTP 会话、访问控制、请求分发和对话队列。"""
import asyncio
import json
import os
import re
import secrets

from starlette.applications import Starlette
from starlette.responses import FileResponse, JSONResponse, Response, StreamingResponse
from starlette.routing import Route

from soybuddy import paths
from soybuddy.agent import runtime as bot
from soybuddy.agent.context_budget import CONTEXT_WINDOW, INPUT_LIMIT, cost, usage
from soybuddy.agent.reply import Reply, available, basic_question
from soybuddy.agent.tool_loader import CUSTOM_TOOLS, INPUT_TOOLS, MODES
from soybuddy.integrations import provider_settings, skill_catalog
from soybuddy.integrations.mcp_servers import (ALLOWED_TOOLS, SEARCH_SERVICES, SERVICE_NAMES,
                                               MCPSettings, configuration_status)
from soybuddy.media.media_options import media_catalog, media_preset
from soybuddy.paths import DATA, ROOT, UI
from soybuddy.protocol import (MAX_IMAGE_BYTES, MAX_IMAGE_EDGE, MAX_IMAGES, MEDIA_FILE,
                                RequestError, encode, field)
from soybuddy.storage.chat_store import Store
from soybuddy.web.assets import PAGE_CSP, static_page
from soybuddy.web.lan_access import LanAccess, local_request
from soybuddy.web.presence import Presence
from soybuddy.web.uploads import MAX_CHAT_BYTES, decode_images

MAX_QUEUE = 16
MAX_QUEUE_BYTES = 64 * 1024 * 1024


def permission_modes(request, local):
    # 局域网始终只开放 Ask。本机用移动浏览器访问时同样收窄，不能靠修改请求体切换。
    if (not local or request.headers.get("sec-ch-ua-mobile") == "?1"
            or re.search(r"Android|iPhone|iPad|iPod|Mobile", request.headers.get("user-agent", ""), re.I)):
        return {"qa": MODES["qa"]}
    return MODES


def mcp_catalog(local):
    """只列出当前设备能看到的服务及工具。"""
    visible = {name for names in available("full" if local else "qa", local).values() for name in names}
    return {
        key: dict(name=SERVICE_NAMES[key], search=key in SEARCH_SERVICES,
                  tools={k: v for k, v in tools.items() if k in visible})
        for key, tools in ALLOWED_TOOLS.items() if visible.intersection(tools)
    }


def workspace_entries(prefix):
    """文件补全只列当前工作目录中的名称。"""
    if not isinstance(prefix, str) or len(prefix) > 4096:
        raise RequestError("文件名无效。")
    if prefix.startswith(("/", "~")) or ".." in prefix.split("/") or "\0" in prefix:
        raise RequestError("只能在当前工作目录内补全。", 403)
    parent, _, query = prefix.rpartition("/")
    query = query.casefold()
    matches = []
    try:
        root = paths.WORKSPACE.resolve()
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


class Web:
    def __init__(self, data=DATA):
        self.data = data
        self.env_path = (ROOT if data == DATA else data) / ".env"
        bundled = skill_catalog.discover(skill_catalog.ROOT)
        private = skill_catalog.discover(data / "skills")
        self.skills = {False: bundled, True: bundled | {k: v for k, v in private.items() if k not in bundled}}
        self.local_key = secrets.token_urlsafe(24)
        self.lan = LanAccess()
        self.stores = {}
        self.browsers = {}
        self.jobs = {}
        self.sdk_models = {}
        self.presence = Presence()
        self.mcp_settings = MCPSettings(data / "mcp.json")
        self.closing = asyncio.Event()
        self.app = Starlette(routes=[
            Route("/", self.home),
            Route("/api/{action}", self.post, methods=["POST"]),
            Route("/chat", self.post, methods=["POST"]),
            Route("/images/{chat}/{image}", self.image),
            Route("/media/{chat}/{file}", self.media),
            Route("/library/{file}", self.media),
            Route("/{path:path}", static_page),
        ], exception_handlers={RequestError: self.error})

    @staticmethod
    async def error(request, exc):
        return JSONResponse({"error": str(exc)}, exc.status, headers={"Cache-Control": "no-store"})

    def close(self):
        self.closing.set()
        self.presence.clear()
        self.presence.on_change = None
        self.lan.origin = ""
        self.lan.sessions.clear()
        for job in self.jobs.values():
            job.waiting.clear()
            job.control("stop")

    async def home(self, request):
        if not self.lan.accepts(request):
            if not local_request(request):
                return Response(status_code=403)
        elif not self.lan.authenticated(request):
            return Response((UI / "verify.html").read_bytes(), media_type="text/html",
                            headers={"Content-Security-Policy": PAGE_CSP, "Cache-Control": "no-store"})
        return static_page(request)

    def media_store(self, request):
        # 图片请求没有自定义请求头，也必须检查入口和登录态。
        key = request.cookies.get("soy02")
        db = self.browsers.get(key)
        if db and not (local_request(request) if db.path.stem == "local" else self.lan.authenticated(request)):
            raise RequestError("无权访问该文件。", 403)
        if db is None or request.headers.get("sec-fetch-site") not in (None, "same-origin", "none"):
            raise RequestError("无权访问该文件。", 403)
        return db

    async def image(self, request):
        db = self.media_store(request)
        mime, data = db.image(request.path_params["chat"], request.path_params["image"])
        return Response(data, media_type=mime, headers={"Cross-Origin-Resource-Policy": "same-origin",
                                                        "Cache-Control": "private, no-store"})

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
        response = await self.dispatch(request)
        response.headers["Cache-Control"] = "no-store"
        return response

    async def dispatch(self, request):
        action = request.path_params.get("action", "chat")
        token = request.headers.get("x-soybean", "").encode()
        local = local_request(request) and secrets.compare_digest(token, self.local_key.encode())
        if not local and not self.lan.accepts(request):
            raise RequestError("请使用本次启动时自动打开的页面或局域网地址。", 403)
        origin = "http://" + request.headers["host"] if local else self.lan.origin
        if (request.headers.get("origin", origin) != origin
                or request.headers.get("content-type", "").split(";")[0] != "application/json"):
            raise RequestError("请求来源或格式无效。", 403)
        if action == "verify":
            if local or request.headers.get("origin") != origin:
                raise RequestError("请在局域网登录页面验证。", 403)
            limit = 256
        else:
            if not local and not self.lan.authenticated(request):
                raise RequestError("请输入服务器上的验证码。", 401)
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
        if action == "verify":
            return self.lan.verify(request, data.get("code"))
        if action == "quit" or (action == "chat" and "edit" not in data and str(data.get("prompt")).strip().lower() == "/quit"):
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
            models = [dict(id=m, label=bot.MODEL_LABELS[m], efforts=bot.EFFORT_LEVELS[m], effort=bot.load_effort(m),
                           context_window=CONTEXT_WINDOW, vision=m == bot.VISION_MODEL)
                      for m in bot.MODELS]
            modes = permission_modes(request, local)
            automatic = {label: (tool.__name__,) for label, tool in INPUT_TOOLS.items()}
            tools = {m: available(m, local) | automatic for m in modes}
            visible = {name for names in tools.get("full", tools["qa"]).values() for name in names}
            user_no, page = self.presence.join((local, key))
            response = JSONResponse(dict(
                db.index(), models=models, model=bot.load_choice("model", bot.MODELS, bot.DEFAULT_MODEL),
                user_no=user_no, page=page,
                context=usage([]),
                efforts=bot.EFFORT_LEVELS, mode=bot.load_choice("mode", modes, "qa") if len(modes) > 1 else "qa",
                modes=modes, local=local, settings=local, tools=tools, mcp=mcp_catalog(local),
                skills=[s.metadata() for s in self.skills[local].values()], media=media_catalog(),
                custom_tools=[name for name in CUSTOM_TOOLS if name in visible],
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
        if action in ("providers", "save-key", "import-skill"):
            if not local:
                raise RequestError("仅本机可管理供应商和插件。", 403)
            if action == "providers":
                return JSONResponse(dict(deepseek=bot.client.api_key != bot.MISSING_KEY,
                                         ling=bool(os.getenv("ANT_LING_API_KEY"))))
            if action == "save-key":
                service = field(data, "service")
                try:
                    new_key = provider_settings.save_key(self.env_path, service, data.get("key"))
                except (OSError, UnicodeError):
                    raise RequestError("无法更新本机 .env 文件，请检查权限和编码。", 500) from None
                except ValueError as error:
                    raise RequestError(str(error)) from None
                if service == "deepseek":
                    bot.client.api_key = new_key
                return JSONResponse({"ok": True})
            try:
                skill = skill_catalog.import_skill(self.data / "skills", data.get("source"), self.skills[True])
            except OSError:
                raise RequestError("无法写入本机技能目录，请检查权限。", 500) from None
            except ValueError as error:
                raise RequestError(str(error)) from None
            self.skills[True] = self.skills[True] | {skill.name: skill}
            return JSONResponse(skill.metadata())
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
        if action == "predict":
            if set(data) != {"chat", "message"}:
                raise RequestError("预测只接受对话和回答编号。")
            history = await asyncio.to_thread(
                db.prediction_context, field(data, "chat"), field(data, "message"))
            prediction = await bot.predict_message(history)
            return JSONResponse(dict(message=prediction), headers={"Cache-Control": "no-store"})
        if action == "mcp-select":
            if not local:
                raise RequestError("仅本机可选择联网服务。", 403)
            if set(data) != {"service"}:
                raise RequestError("请只指定一个联网服务。")
            try:
                self.mcp_settings.select(data["service"])
            except ValueError as error:
                raise RequestError(str(error)) from None
            except OSError:
                raise RequestError("无法保存联网设置，请检查本机资料目录权限。", 500) from None
        if action in ("mcp", "mcp-select"):
            services = mcp_catalog(local)
            states = {key: configuration_status(key) for key in services}
            enabled = {key: self.mcp_settings.enabled(key) for key in services}
            states["enabled"] = enabled
            for job in self.jobs.values():
                if job.db is db:
                    for key in job.pool.servers.keys() & services.keys():
                        if enabled[key]:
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
            return JSONResponse(job.queue_changed(interrupt=action == "promote"))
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
        approval = None
        if action in ("plan-edit", "plan-decline", "execute-plan"):
            if "full" not in permission_modes(request, local):
                raise RequestError("请在本机桌面端审批计划。", 403)
            if job:
                raise RequestError("当前对话正在生成。", 409)
            allowed = {"chat", "message", "version"}
            if action != "plan-decline":
                allowed.add("steps")
            if action == "execute-plan":
                allowed.update(("model", "effort", "preset"))
            if data.keys() - allowed or (action == "plan-edit" and "steps" not in data):
                raise RequestError("计划请求参数无效。")
            if action != "execute-plan":
                plan = db.edit_plan(chat, data, decline=action == "plan-decline")
                return JSONResponse(dict(plan=plan, context=db.context_usage(chat)))
            approval = data
            data = dict(data, mode="full", prompt="确认执行计划")
        elif action not in ("chat", "enqueue"):
            raise RequestError("未知接口。", 404)
        edit = field(data, "edit", 32) if "edit" in data else None
        if edit and (action != "chat" or data.get("images")):
            raise RequestError("编辑消息只能修改原提问的文字。")
        model, effort = field(data, "model"), field(data, "effort")
        mode, web = data.get("mode", "qa"), data.get("web", True)
        if effort not in bot.EFFORT_LEVELS.get(model, ()):
            raise RequestError("模型或推理强度不受支持。")
        modes = permission_modes(request, local)
        if isinstance(mode, str):
            mode = next((key for key, label in modes.items() if mode.lower() in (key, label.lower())), None)
        if not isinstance(mode, str) or mode not in modes or not isinstance(web, bool):
            raise RequestError("权限模式或联网选项无效。", 403)
        try:
            preset = media_preset(data.get("preset"))
        except ValueError as exc:
            raise RequestError(str(exc)) from None
        prompt = data.get("prompt", "")
        if not isinstance(prompt, str):
            raise RequestError("请输入文字。")
        image_error = None
        if bot.client.api_key == bot.MISSING_KEY:
            if not basic_question(prompt):
                raise RequestError(bot.KEY_HINT)
            image_error = bot.KEY_HINT
        elif model != bot.VISION_MODEL:
            image_error = "Pro 仅支持文本，请切换到 Flash 后发送图片。"
        if image_error and data.get("images"):
            raise RequestError(image_error)
        if cost(prompt) > INPUT_LIMIT:
            raise RequestError(f"本条文字估计超过平台的可用输入长度（约 {INPUT_LIMIT:,} tokens），请分段发送。")
        images = data.get("images", [])
        if images != []:
            images = await asyncio.to_thread(decode_images, images, library=db.library_image)
        if self.closing.is_set():
            raise RequestError("服务正在关闭。", 503)
        if not prompt.strip() and not images:
            raise RequestError("请输入文字或添加图片。")
        # 图片解码会让出执行权。此时前一轮可能刚结束，也可能已有其他页面先发出了问题。
        job = self.jobs.get((db.path, chat))
        turn = dict(id=secrets.token_hex(16), prompt=prompt.strip(), images=images,
                    model=model, effort=effort, mode=mode, local=local, web=web, preset=preset, approval=approval, edit=edit)
        if edit:
            # 编辑时原附件在存储事务里恢复，同样要检查密钥和模型能力。
            turn["image_error"] = image_error
        if action == "enqueue":
            if not job:
                return JSONResponse(dict(idle=True))
            if any("id" in image for image in images):
                raise RequestError("排队时请直接添加原图。")
            # 避免多个标签页持续排入大附件耗尽进程内存。按解码后的实际大小计算。
            queued_bytes = sum(len(q["prompt"].encode()) + sum(len(img["data"]) for img in q["images"])
                               for q in [*job.waiting, turn])
            if len(job.waiting) >= MAX_QUEUE or queued_bytes > MAX_QUEUE_BYTES:
                raise RequestError("排队内容已达上限，请等待当前回答结束或移除排队问题。", 429)
            interrupt = data.get("interrupt") is True
            if interrupt:
                job.waiting.insert(0, turn)
            else:
                job.waiting.append(turn)
            return JSONResponse(job.queue_changed(interrupt=interrupt))
        if job:
            raise RequestError("当前对话正在生成。", 409)
        job = self.start_turn(db, chat, turn)
        return StreamingResponse(job.events.stream(), media_type="application/x-ndjson")

    def start_turn(self, db, chat, turn, previous=None):
        # 等上一轮落库后再取上下文。同一条流继续发送后续回答，刷新后也能从 /open 恢复。
        # 每轮的 Agent、历史、工具、权限相互独立。
        model = turn["model"]
        if model not in self.sdk_models:
            self.sdk_models[model] = bot.OpenAIResponsesModel(model=model, openai_client=bot.client)
        extra = {}
        if turn.get("edit"):
            start, extra["history"] = db.begin_edit(chat, turn["edit"], turn["prompt"],
                                                    vision=model == bot.VISION_MODEL, image_error=turn["image_error"])
            chat = start[0]["id"]
        else:
            start = db.begin(chat, turn["prompt"], turn["images"], vision=model == bot.VISION_MODEL,
                             approval=turn.get("approval"))
        job = Reply(db, start, turn["model"], turn["effort"], turn["mode"], turn["local"], turn["web"],
                    preset=turn.get("preset"), skills=self.skills[turn["local"]], sdk_model=self.sdk_models[model],
                    mcp_settings=self.mcp_settings)
        if previous:
            job.waiting = previous.waiting
            job.events = previous.events
        db.set_scope(chat, job.msg["id"], "allow")
        job.send("start", chat=dict(job.chat, waiting=job.queue_view()), user=job.user, message=dict(job.msg, **job.state), **extra)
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
