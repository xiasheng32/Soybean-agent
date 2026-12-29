"""运行 python bot02-web.py，其他设备可通过局域网地址和服务器验证码访问。"""
import argparse
import asyncio
import base64
import gzip
import json
import os
import re
import secrets
import socket
import sys
import time
import webbrowser
from contextlib import ExitStack
from functools import lru_cache
from pathlib import Path

sys.dont_write_bytecode = True

import uvicorn
from agents import MaxTurnsExceeded, RunHooks, Runner, ToolOutputImage, function_tool
from openai import APIConnectionError, APITimeoutError, AuthenticationError, RateLimitError
from starlette.applications import Starlette
from starlette.responses import FileResponse, JSONResponse, Response, StreamingResponse
from starlette.routing import Route

import agent_runtime as bot
from core_tools import DEFAULT_WORKSPACE
from image_tool import image_links
from media_prompts import MediaDirector
from mentions import MAX_IMAGES as MAX_MENTION_IMAGES, MENTION, build_message, find_mentions
from mcp_catalog import WEB_PHASES
from mcp_servers import (ALLOWED_TOOLS, SEARCH_SERVICES, SERVICE_NAMES, MCPPool, MCPSettings,
                         configuration_status)
import provider_settings
import skill_catalog
from media_options import IMAGE, MODEL_NAMES, media_catalog, media_preset, prompt_selection
from answer_stream import consume_stream
from context_budget import CONTEXT_WINDOW, INPUT_LIMIT, cost, trim_tools, usage
from task_tools import todo_tool
from tool_calls import primary, repeated_results, summarize_result
from tool_loader import CUSTOM_TOOLS, INPUT_TOOLS, MODES, WEB_GROUPS, for_question, groups_for, prepare_search
from vision import IMAGE_TYPES, forward_tool_images, image_url

from ui.resources import FILES, MAX_CHAT_BYTES, PAGE_CSP, decode_images
from ui.chat_store import MAX_IMAGE_BYTES, MAX_IMAGE_EDGE, MAX_IMAGES, MEDIA_FILE, RequestError, Store, encode, field, media_prefix
from ui.presence import Presence
from ui.lan_access import LanAccess, lan_address, local_request
from ui.sources import SourceIndex, clean_source_echo

ROOT = Path(__file__).resolve().parent
UI = ROOT / "ui"
DATA = Path.home() / ".local/share/soyagent02"
MAX_MODEL_CALLS = 64
MAX_QUEUE = 16
MAX_QUEUE_BYTES = 64 * 1024 * 1024
REMOTE_GROUPS = {"图片生成", "图片展示", "表格展示"} | WEB_GROUPS
WEB_HINT = r"""
结合上下文判断意图。缺少会改变答案或操作的关键信息时，先单独调用 ask_clarification，等待用户补充再继续。
每次只问一件事，给出 2–4 个简短选项或用空数组让用户填写。不要重复询问，意图明确或用户允许自行选择时，在当前模式允许的范围内直接处理。
界面自动显示进度，不逐步播报，不输出内部推理。用 Markdown，行内公式用 \( ... \)，独立公式用 \[ ... \]。
"""


def permission_modes(request, local):
    # 局域网始终只开放 Ask。本机用移动浏览器访问时同样收窄，不能靠修改请求体切换。
    if (not local or request.headers.get("sec-ch-ua-mobile") == "?1"
            or re.search(r"Android|iPhone|iPad|iPod|Mobile", request.headers.get("user-agent", ""), re.I)):
        return {"qa": MODES["qa"]}
    return MODES


def available(mode, local, web=True, settings=None):
    groups = groups_for(mode)
    if settings is not None:
        groups = settings.filter_groups(groups)
    return {k: names for k, (service, names) in groups.items()
            if (local or k in REMOTE_GROUPS) and (web or service not in SEARCH_SERVICES)} | {"任务清单": ("todo",)}


def basic_question(prompt):
    # 仅匹配完整的简短提问。带附件、追问细节或要求执行任务时仍交给模型。
    question = prompt.strip().rstrip("？?！!。.").strip().removeprefix("请问").lstrip("，, ")
    if question in ("你是谁", "你叫什么", "你叫什么名字", "介绍一下你自己"):
        return "identity"
    if question in ("你是什么模型", "你用的什么模型", "你用的是什么模型", "你使用的是什么模型",
                    "你的模型是什么", "当前是什么模型", "你是什么大模型"):
        return "model"
    if question in ("生图用的什么模型", "生图用的是什么模型", "你用什么模型生图"):
        return "image"
    if question in ("你有哪些工具", "你有什么工具", "你能用哪些工具", "你能做什么", "你有哪些功能", "有哪些工具"):
        return "tools"


def basic_answer(topic, model, groups):
    if topic == "identity":
        return "我是 SoyBuddy（豆伴），你的 AI 助手。"
    if topic == "model":
        return f"我用的是 {bot.MODEL_LABELS[model]}。"
    if topic == "image":
        return f"生图使用百灵 {IMAGE}。"
    names = [name for name in groups if name != "图片生成" or os.getenv("ANT_LING_API_KEY")]
    return "本轮开放的工具有" + "、".join(names) + "。"


def mcp_catalog(local):
    """只列出当前设备能看到的服务及工具。"""
    visible = {name for names in available("full" if local else "qa", local).values() for name in names}
    return {
        key: dict(name=SERVICE_NAMES[key], search=key in SEARCH_SERVICES,
                  tools={k: v for k, v in tools.items() if k in visible})
        for key, tools in ALLOWED_TOOLS.items() if visible.intersection(tools)
    }


def preview_inputs(prompt, uploads, local):
    """草稿只读取本轮附图。本机图片引用先换成图号，保留原引用供采纳时还原。"""
    images = decode_images(uploads)
    if any("id" in image for image in images):
        raise RequestError("提示词预览仅接受本次上传的图片。")
    references = [f'data:{img["mime"]};base64,' + base64.b64encode(img["data"]).decode() for img in images]
    mentions = {}

    def replace(match):
        name = match[1] or match[2]
        if name not in mentions:
            if (not local or len(mentions) >= MAX_MENTION_IMAGES or len(references) >= MAX_IMAGES
                    or Path(name).suffix.lower() not in IMAGE_TYPES):
                raise ValueError()
            root = DEFAULT_WORKSPACE.resolve()
            target = (root / name).resolve(strict=True)
            if not target.is_relative_to(root):
                raise ValueError()
            references.append(image_url(target))
            mentions[name] = (match[0], len(references))
        return f"图{mentions[name][1]}"

    brief = MENTION.sub(replace, prompt)
    return brief, references, [token for token, _ in mentions.values()]


async def preview_image_prompt(data, local):
    if set(data) - {"prompt", "images", "preset"}:
        raise RequestError("提示词预览参数无效。")
    prompt = field(data, "prompt", 4000)
    if bot.client.api_key == bot.MISSING_KEY or prompt.startswith(("/", "$")):
        return ""
    try:
        brief, references, tokens = await asyncio.to_thread(preview_inputs, prompt, data.get("images", []), local)
        canvas = prompt_selection(brief, data.get("preset"))
    except (ValueError, OSError, RuntimeError):
        # 附图不完整或规格尚未输入完整时，不用残缺的上下文生成建议。
        return ""
    suggestion = await MediaDirector(bot.client, bot.DEFAULT_MODEL).suggest(brief, canvas, references)
    if not suggestion or find_mentions(suggestion):
        return ""
    # 把引用放在前面，光标落在正文末尾，避免再次唤起 @文件 补全。
    return (" ".join(tokens) + "\n" if tokens else "") + suggestion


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
    except (ValueError, TypeError, RecursionError):
        return info
    path = args.get("path") if isinstance(args, dict) else None
    if name == "read" and isinstance(path, list) and path and all(isinstance(p, str) for p in path):
        info["subject"] = "、".join(Path(p).name for p in path)[:255]
    elif isinstance(path, str):
        info["subject"] = Path(path).name[:255] or arg
    else:
        return info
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

    def __init__(self, db, start, model, effort, mode, local, web, *, preset=None, skills=None, sdk_model=None, mcp_settings=None):
        super().__init__()
        self.db = db
        self.chat, self.user, self.msg, self.history = start
        self.model, self.effort, self.mode = model, effort, mode
        self.sdk_model = sdk_model or bot.OpenAIResponsesModel(model=model, openai_client=bot.client)
        self.local, self.web = local, web
        self.events = ReplyEvents()
        self.waiting = []
        self.source_prefix = ""
        self.ready = asyncio.Event()
        self.ready.set()
        self.state = dict(model=model, effort=effort, webEnabled=web, pausedAt=None, pausedMs=0,
                          web=None, clarification=None, phase="waiting")
        self.answer = None
        self.ask_tool = function_tool(self.ask_clarification)
        self.sources = SourceIndex()
        self.image_links = set()
        self.read_images = {}
        self.tools = {}
        self.tool_ids = set()
        self.model_calls = 0
        self.media_details = {}
        self.preset = media_preset(preset)
        self.skills = skills or {}
        self.echo = self.pending_text = ""
        self.pool = MCPPool(mcp_settings)
        self.blocks = []
        self.saved = time.monotonic()
        self.task = None
        self.started = False
        self.stopped = False
        # 诊断信息只在本机终端输出，不保存问题、工具参数、正文或会话标识。
        self.timing = None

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

    def update_todos(self, items):
        if items != self.state.get("todos"):
            self.state["todos"] = items
            self.send("todo", items=items)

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
        saved = self.db.checkpoint(self.chat["id"], self.msg["id"], self.blocks, status, error)
        self.saved = time.monotonic()
        return saved

    def emit(self, event):
        kind = event["type"]
        if kind == "media":
            self.echo = media_prefix(event)
            self.pending_text = ""
        if kind == "text" and self.blocks and self.blocks[-1]["type"] == "text":
            self.blocks[-1]["text"] += event["text"]
        else:
            self.blocks.append(event)
        # 资料和对应工具一起保存。多个工具共享检查点，最后一个工具结束时立即保存。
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
        if self.source_prefix is not None:
            self.source_prefix += text
            text = clean_source_echo(self.source_prefix, partial=True)
            if text is None:
                return
            self.source_prefix = None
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
        if self.timing and text and self.timing["firstTextMs"] is None:
            self.timing["firstTextMs"] = round((time.monotonic() - self.turn_start) * 1000)
        self.state["phase"] = "writing"
        self.emit(dict(type="text", text=text))

    def tool_status(self):
        web = None
        if self.tools:
            info, label, _ = next(reversed(self.tools.values()))
            phase = WEB_PHASES.get(info["name"], "tool")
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
        arg = primary(context.tool_arguments, tool.name)
        label = f"{tool.name}({arg})" if arg else tool.name
        info = tool_info(tool.name, context.tool_arguments, arg)
        self.tools[context.tool_call_id] = (info, label, time.monotonic())
        self.tool_status()

    async def on_tool_end(self, context, agent, tool, result):
        if tool.name == self.ask_tool.name:
            return
        info, label, started = self.tools.pop(context.tool_call_id)
        elapsed = time.monotonic() - started
        if self.timing:
            timing = self.timing["tools"].setdefault(tool.name, dict(calls=0, ms=0))
            timing["calls"] += 1
            timing["ms"] += round(elapsed * 1000)
        text, failed = summarize_result(result, tool.name)
        media = (tool.name == "generate_image"
                 and isinstance(result, dict) and "file" in result)
        if media:
            text = result["scale"]
            info.update(self.media_details.pop(result["file"], {}))
        if self.local and tool.name == "read" and isinstance(result, ToolOutputImage) and result.image_url:
            path = json.loads(context.tool_arguments)["path"]
            self.read_images[path] = result.image_url
        if tool.name == "show_images" and failed:
            info["subject"] = text.removeprefix("操作失败：").split("。")[0]
        if tool.name == "bash" and failed and text.startswith("超时必须"):
            info["subject"] = text
        if not failed and (pages := self.register_sources(context, tool, result)):
            info["sourceIds"] = [page["id"] for page in pages]
            text = "已复用本轮检索资料" if context.tool_call_id in self.sources.reused else "已返回网页资料"
        self.emit(dict(info, type="tool", label=f"{label} · {elapsed:.1f}s  {text}", failed=failed))
        self.tool_status()
        if media:
            self.emit(dict(type="media", file=result["file"], model=MODEL_NAMES[result["model"]], scale=text,
                           subject=info["subject"]))

    def register_sources(self, context, tool, result):
        # 只记录本轮实际返回的网址，不从命令参数、失败信息或历史消息中放行链接。
        if context.tool_call_id in self.sources.reused:
            return self.sources.calls[context.tool_call_id]
        from_shell = self.local and self.mode == "full" and tool.name == "bash"
        if self.web and (tool.name in WEB_PHASES or from_shell):
            if isinstance(result, (str, list, dict)):
                self.image_links.update(image_links(result if isinstance(result, str) else encode(result)))
        if tool.name in WEB_PHASES:
            fetch_args = context.tool_arguments if WEB_PHASES[tool.name] == "web_fetch" else None
            items = self.sources.register(context.tool_call_id, result, fetch_args,
                                          name=tool.name, arguments=context.tool_arguments)
            if items:
                self.emit(dict(type="sources", items=items))
            return self.sources.calls.get(context.tool_call_id)

    def model_input(self, data):
        # 在压缩前比较真实结果，防止大文件的不同页因截断而被误判。
        if repeated_results(data.model_data.input):
            raise RequestError("工具反复返回相同结果，已停止本轮。请缩小范围或换一种方法。")
        model = forward_tool_images(data, vision=self.model == bot.VISION_MODEL)
        trimmed = trim_tools(model)
        model = self.sources.annotate(model, trimmed=trimmed)
        # 勿漏算系统提示和本次真正挂载的工具，未加载的目录和图片编码不计入。
        schemas = [(tool.name, tool.description, tool.params_json_schema)
                   for tool in getattr(getattr(data, "agent", None), "tools", ()) if hasattr(tool, "params_json_schema")]
        overhead = cost(model.instructions) + (cost(encode(schemas)) if schemas else 0)
        self.state["context"] = usage(model.input, compacted=trimmed, overhead=overhead)
        if self.state["context"]["used"] > INPUT_LIMIT:
            raise RequestError("本轮输入和工具资料过长，请缩小资料范围或分段发送。")
        self.send("context", context=self.state["context"])
        return model

    async def on_llm_start(self, context, agent, system_prompt, input_items):
        await self.wait_until_active()
        # 工具审批后 SDK 可能恢复运行，本轮的总预算保持不变。
        if self.model_calls >= MAX_MODEL_CALLS:
            raise MaxTurnsExceeded()
        self.model_calls += 1
        if self.timing:
            self.model_start = time.monotonic()
            self.timing["modelCalls"] += 1

    async def on_llm_end(self, context, agent, response):
        # 服务重复交付同一个调用时必须在执行前拒绝，避免再次写文件或扣费。
        for item in response.output:
            if item.type != "function_call":
                continue
            if not item.call_id or item.call_id in self.tool_ids:
                raise RequestError("模型返回了无效或重复的工具调用编号，已停止执行。")
            self.tool_ids.add(item.call_id)
        if self.timing:
            self.timing["modelMs"] += round((time.monotonic() - self.model_start) * 1000)
            self.timing["inputTokens"] += response.usage.input_tokens or 0
            self.timing["outputTokens"] += response.usage.output_tokens or 0
            self.timing["cachedInputTokens"] += getattr(response.usage.input_tokens_details, "cached_tokens", 0) or 0
            self.timing["reasoningTokens"] += getattr(response.usage.output_tokens_details, "reasoning_tokens", 0) or 0
        # 使用这一次模型请求的用量。累加多轮请求会重复计算相同的历史记录。
        if response.usage.input_tokens:
            stats = dict(self.state["context"], used=response.usage.input_tokens + response.usage.output_tokens,
                         measured=True)
            self.state["context"] = stats
            self.send("context", context=stats)

    async def prepare_input(self, current, prompt):
        """只选本轮上传和明确引用的图片，不使用历史图片或工具读取的图片。"""
        content = current["content"]
        uploads = [p for p in content if p["type"] == "input_image"] if isinstance(content, list) else []
        names = find_mentions(prompt) if self.local else []
        if self.local and (names or (not uploads and Path(prompt.strip("'\"")).suffix.lower() in IMAGE_TYPES)):
            message, attached, warnings = await asyncio.to_thread(build_message, prompt, DEFAULT_WORKSPACE, names=names)
            if attached:
                self.emit(dict(type="tool", label="已附加 " + "、".join(attached)))
            for warning in warnings:
                self.emit(dict(type="tool", label=warning, failed=True))
            # 混合提交时，先排列上传图片，再按正文中的 @ 引用顺序排列本机图片。
            content = message["content"]
            if uploads:
                parts = content if isinstance(content, list) else [dict(type="input_text", text=content)]
                content = uploads + parts
            current["content"] = content
        parts = content if isinstance(content, list) else []
        references = tuple(p["image_url"] for p in parts if p["type"] == "input_image")
        expected = len(uploads) + sum(Path(name).suffix.lower() in IMAGE_TYPES for name in names)
        return references, len(references) < expected

    async def generate(self):
        prompt = next((b["text"] for b in self.user["blocks"] if b["type"] == "text"), "")
        if (not self.pool.settings.enabled(self.pool.settings.search)
                or re.search(r"(?:^|[，。！？；,;\s]|本轮|这次|本次|请|其实)(?:不(?:要|得|许|用|可以)?|禁止|勿|别|无需|避免|停止)"
                             r"\s*(?:联网|上网)", prompt)):
            self.web = self.state["webEnabled"] = False
        groups = available(self.mode, self.local, self.web, self.pool.settings)
        if len(self.user["blocks"]) == 1 and (topic := basic_question(prompt)):
            self.write(basic_answer(topic, self.model, groups))
            return
        history = model_history(self.history)
        skill = skill_catalog.selected(self.skills, prompt)
        if skill:
            self.emit(dict(type="tool", name="load_skill", label="已加载技能", subject=skill.title))
        references, missing_image = await self.prepare_input(history[-1], prompt)
        if references and self.model != bot.VISION_MODEL:
            raise RequestError("Pro 仅支持文本，请切换到 Flash 后读取图片。")
        if len(references) > MAX_IMAGES:
            raise RequestError(f"上传和引用的图片合计不能超过 {MAX_IMAGES} 张。")
        if missing_image:
            groups.pop("图片生成", None)

        config = bot.make_run_config(self.model, self.effort)
        config.call_model_input_filter = self.model_input
        async with self.pool as pool:
            pool.callback(pool.servers.clear)
            director = MediaDirector(bot.client, self.model, ask=self.ask_creative_detail,
                                     before_submit=self.wait_until_active,
                                     progress=lambda text: self.emit(dict(type="progress", name="generate_image", text=text)))
            await self.wait_until_active()
            started = time.monotonic()
            initial_search = await prepare_search(pool, groups, prompt)
            if self.timing:
                self.timing["searchSetupMs"] = round((time.monotonic() - started) * 1000)
            agent = for_question(bot.agent, pool, self.mode, allowed_groups=groups,
                                 media_dir=self.db.media_dir(self.chat["id"]), director=director,
                                 preset=self.preset, references=references, skills=self.skills, selected_skill=skill,
                                 media_details=self.media_details, emit=self.emit,
                                 save_images=lambda items: self.db.save_gallery(self.chat["id"], items),
                                 uploads=[b["id"] for b in self.user["blocks"] if b["type"] == "image"],
                                 web=self.web, links=self.image_links, user_links=image_links(prompt),
                                 read_images=self.read_images if self.local else None,
                                 direct_table=bool(re.search(r"表格|制表|对比|比较表|列成表|汇总成表|\btable\b", prompt, re.I)),
                                 initial_search=initial_search, reuse_search=self.sources.reuse_search,
                                 extra_tools=[self.ask_tool, todo_tool(self.update_todos)])
            agent.model = self.sdk_model
            agent.model_settings = agent.model_settings.resolve({"parallel_tool_calls": False})
            agent.instructions += WEB_HINT
            agent.instructions += f"本轮对话模型是 {bot.MODEL_LABELS[self.model]}。工具信息按本轮开放的分类与权限回答。"
            if self.model != bot.VISION_MODEL:
                agent.instructions += "当前模型只接收文本。需要分析图片时提示用户切换到 Flash，不猜测图片内容。"
            if missing_image:
                agent.instructions += "本轮有引用的图片未能附加，无法生成图片。若要生图，请提示用户重新附图并说明要求。"
            if not self.local:
                agent.instructions += (
                    "局域网会话可使用已开放的查询工具和图片生成，不能访问主机文件或执行命令。"
                )
            if WEB_GROUPS.isdisjoint(groups):
                agent.instructions += "本轮没有可用的网页搜索与读取工具。"
            while True:
                await self.wait_until_active()
                result = Runner.run_streamed(agent, history, context=DEFAULT_WORKSPACE, hooks=self,
                                             run_config=config, max_turns=MAX_MODEL_CALLS)
                await consume_stream(result, self.write, self.phase, self.wait_until_active)
                if not result.interruptions:
                    break
                if not self.local or self.mode != "full":
                    raise PermissionError()
                history = result.to_state()
                for item in result.interruptions:
                    history.approve(item)

    async def run(self):
        status, error = "done", ""
        if os.getenv("SOY_LOOP_TIMING") == "1":
            self.turn_start = time.monotonic()
            self.timing = dict(effort=self.effort, modelCalls=0, modelMs=0, inputTokens=0, outputTokens=0,
                               cachedInputTokens=0, reasoningTokens=0, firstTextMs=None, tools={})
        try:
            self.started = True
            if self.stopped:
                raise asyncio.CancelledError
            await self.generate()
            if self.source_prefix:
                tail = clean_source_echo(self.source_prefix)
                self.source_prefix = None
                if tail:
                    self.write(tail)
            if self.pending_text and self.pending_text.strip() != self.echo:
                self.echo = ""
                self.write(self.pending_text)
            if not any(b["type"] in ("text", "media", "table", "gallery") for b in self.blocks):
                raise ValueError("empty response")
            await self.ready.wait()
        except asyncio.CancelledError:
            status = "stopped"
        except RequestError as exc:
            status, error = "error", str(exc)
        except MaxTurnsExceeded:
            status, error = "error", f"本轮已达到 {MAX_MODEL_CALLS} 次模型请求上限，请拆分任务后继续。"
        except APITimeoutError:
            status, error = "error", "模型响应超时，请检查网络后重试。"
        except APIConnectionError:
            status, error = "error", "未能连接模型服务，请检查网络后重试。"
        except AuthenticationError:
            status, error = "error", "模型服务验证失败，请在本机「模型供应商」中检查密钥。"
        except RateLimitError:
            status, error = "error", "模型服务已限流，请稍后重试或检查可用额度。"
        except Exception as exc:
            status, error = "error", f"请求失败（{type(exc).__name__}），请检查配置或重试。"
        info = None
        try:
            if self.checkpoint(status, error):
                info = self.db.context_usage(self.chat["id"])
        except Exception:
            status, error = "error", "对话保存失败，请检查磁盘空间和文件权限。"
        self.send(status, error=error, context=info, more=bool(self.waiting))
        if self.timing:
            self.timing.update(status=status, totalMs=round((time.monotonic() - self.turn_start) * 1000),
                               pausedMs=self.state["pausedMs"], reusedSearches=len(self.sources.reused))
            print("[loop]", encode(self.timing), file=sys.stderr)


@lru_cache(maxsize=96)
def static_content(file, modified_ns, size, compress):
    """静态白名单内的文件按修改时间缓存，代码更新后无需重启。"""
    content = file.read_bytes()
    return gzip.compress(content, compresslevel=4, mtime=0) if compress else content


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
    stat = file.stat()
    compress = False
    headers = {"Content-Security-Policy": PAGE_CSP, "Cache-Control": "no-cache"}
    if mime.startswith("text/") and stat.st_size > 1024:
        headers["Vary"] = "Accept-Encoding"
        compress = "gzip" in (value.strip() for value in request.headers.get("accept-encoding", "").split(","))
        if compress:
            headers["Content-Encoding"] = "gzip"
    headers["ETag"] = f'"{stat.st_mtime_ns:x}-{stat.st_size:x}-{int(compress)}"'
    if request.headers.get("if-none-match") == headers["ETag"]:
        return Response(status_code=304, headers=headers)
    return Response(static_content(file, stat.st_mtime_ns, stat.st_size, compress), media_type=mime, headers=headers)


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
            limit = MAX_CHAT_BYTES if action in ("chat", "enqueue", "image-preview", "image-prompt") else 100000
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
        if action == "image-prompt":
            suggestion = await preview_image_prompt(data, local)
            return JSONResponse(dict(prompt=suggestion), headers={"Cache-Control": "no-store"})
        if action == "predict":
            if set(data) != {"chat", "message"}:
                raise RequestError("预测只接受对话和回答编号。")
            history, generated_image = await asyncio.to_thread(
                db.prediction_context, field(data, "chat"), field(data, "message"))
            prediction = await bot.predict_message(history, generated_image=generated_image)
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
        if bot.client.api_key == bot.MISSING_KEY and (data.get("images") or not basic_question(prompt)):
            raise RequestError(bot.KEY_HINT)
        if model != bot.VISION_MODEL and data.get("images"):
            raise RequestError("Pro 仅支持文本，请切换到 Flash 后发送图片。")
        if cost(prompt) > INPUT_LIMIT:
            raise RequestError(f"本条文字估计超过平台的可用输入长度（约 {INPUT_LIMIT:,} tokens），请分段发送。")
        images = data.get("images", [])
        if images != []:
            images = await asyncio.to_thread(decode_images, images)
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
            return job.queue_changed(interrupt=interrupt)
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
        start = db.begin(chat, turn["prompt"], turn["images"], vision=model == bot.VISION_MODEL)
        job = Reply(db, start, turn["model"], turn["effort"], turn["mode"], turn["local"], turn["web"],
                    preset=turn.get("preset"), skills=self.skills[turn["local"]], sdk_model=self.sdk_models[model],
                    mcp_settings=self.mcp_settings)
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


def terminal_status(code, summary):
    return f"验证码：{code}    {summary}"


def local_address(port):
    return f"http://127.0.0.1:{port}"


def show_lan(web, address, port, *, local_url=None):
    tty = sys.stdout.isatty()
    web.lan.origin = f"http://{address}" + (f":{port}" if port != 80 else "")

    def update():
        status = terminal_status(web.lan.code, web.presence.summary())
        if tty:
            print("\r\033[2A\033[2K" + status, end="\n\n", flush=True)
        else:
            print(status, flush=True)

    web.presence.on_change = update
    print(f"SoyBuddy\n\n本机：  {local_url or local_address(port)}\n局域网：{web.lan.origin}\n"
          + terminal_status(web.lan.code, web.presence.summary()), end="\n\n", flush=True)


async def main():
    parser = argparse.ArgumentParser(description="SoyBuddy Web")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--no-browser", action="store_true")
    parser.add_argument("--local-only", action="store_true", help="仅允许本机访问")
    args = parser.parse_args()
    if not 0 <= args.port <= 65535:
        parser.error("端口应在 0 到 65535 之间。")
    if DEFAULT_WORKSPACE.is_symlink():
        parser.error("默认工作目录不能为符号链接。")
    DEFAULT_WORKSPACE.mkdir(exist_ok=True)
    web = Web()
    config = uvicorn.Config(web.app, host="127.0.0.1", port=args.port, proxy_headers=False,
                            log_level="warning", access_log=False, timeout_graceful_shutdown=3,
                            headers=[("Referrer-Policy", "no-referrer"),
                                     ("X-Content-Type-Options", "nosniff")])

    class Server(uvicorn.Server):
        async def startup(self, sockets=None):
            await super().startup(sockets)
            if not self.started:
                return
            port = self.servers[0].sockets[0].getsockname()[1]
            url = f"{local_address(port)}/#{web.local_key}"
            # 手动启动时提供首次登录链接。正常启动只显示可收藏的地址。
            local_url = url if args.no_browser else local_address(port)
            if address:
                show_lan(web, address, port, local_url=local_url)
            else:
                note = "" if args.local_only else "\n未找到局域网地址，仅本机可用。"
                print(f"SoyBuddy\n\n本机：  {local_url}{note}", flush=True)
            if not args.no_browser:
                asyncio.create_task(asyncio.to_thread(webbrowser.open_new_tab, url))

        async def on_tick(self, counter):
            return web.closing.is_set() or await super().on_tick(counter)

        async def shutdown(self, sockets=None):
            web.close()
            await super().shutdown(sockets)
            if web.jobs:
                await asyncio.gather(*(j.task for j in web.jobs.values()), return_exceptions=True)

    # 两个入口共用端口，只绑定回环和选中的局域网网卡。
    address = "" if args.local_only else lan_address()
    with ExitStack() as stack:
        try:
            local = stack.enter_context(socket.create_server(("127.0.0.1", args.port)))
        except OSError as error:
            parser.error(f"本机端口不可用，请用 --port 指定其他端口（{error}）。")
        listeners = [local]
        if address:
            try:
                listeners.append(stack.enter_context(socket.create_server((address, local.getsockname()[1]))))
            except OSError as error:
                print(f"局域网监听失败（{error}）。", file=sys.stderr)
                address = ""
        async with bot.client:
            await Server(config).serve(sockets=listeners)


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        pass
