"""一轮对话的模型输入、工具生命周期、计划执行、状态快照和流式事件。"""
import asyncio
import json
import os
import re
import secrets
import sys
import time
from pathlib import Path

from agents import MaxTurnsExceeded, RunHooks, Runner, ToolOutputImage, function_tool
from agents.agent import StopAtTools
from openai import APIConnectionError, APITimeoutError, AuthenticationError, RateLimitError

from soybuddy import paths
from soybuddy.agent import runtime as bot
from soybuddy.agent.answer_stream import consume_stream
from soybuddy.agent.context_budget import INPUT_LIMIT, cost, trim_tools, usage
from soybuddy.agent.plans import numbered_plan, plan_steps
from soybuddy.agent.sources import SourceIndex, clean_source_echo
from soybuddy.agent.tool_calls import primary, repeated_results, summarize_result
from soybuddy.agent.tool_loader import WEB_GROUPS, for_question, groups_for, prepare_search
from soybuddy.integrations import skill_catalog
from soybuddy.integrations.mcp_catalog import WEB_PHASES
from soybuddy.integrations.mcp_servers import SEARCH_SERVICES, MCPPool
from soybuddy.media.media_options import IMAGE, MODEL_NAMES, media_preset
from soybuddy.media.media_prompts import MediaDirector
from soybuddy.media.vision import IMAGE_TYPES, forward_tool_images
from soybuddy.protocol import MAX_IMAGES, RequestError, encode, field, media_prefix
from soybuddy.tools.mentions import MENTION, build_message, find_mentions
from soybuddy.tools.task_tools import todo_tool

MAX_MODEL_CALLS = 64
REMOTE_GROUPS = {"图片生成", "图片展示", "表格展示"} | WEB_GROUPS
WEB_HINT = r"""
结合上下文判断意图。缺少会改变答案或操作的关键信息时，先单独调用 ask_clarification，等待用户补充再继续。
每次只问一件事，给出 2–4 个简短选项或用空数组让用户填写。不要重复询问，意图明确或用户允许自行选择时，在当前模式允许的范围内直接处理。
界面自动显示进度，不逐步播报，不输出内部推理。用 Markdown，行内公式用 \( ... \)，独立公式用 \[ ... \]。
"""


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
        self.proposal = None
        self.execution = next((b for b in self.user["blocks"] if b["type"] == "execution"), None)
        if self.execution and not self.execution["web"]:
            self.web = self.state["webEnabled"] = False
        self.completed = 0
        self.last_tool_failed = False
        self.step_failed = False
        self.sources = SourceIndex()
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

    async def submit_plan(self, steps: list[str]) -> str:
        """提交待用户审批的计划。按顺序给出 1–24 步，每步单行、无需编号，包含目标与验收方法。"""
        await self.wait_until_active()
        try:
            self.proposal = plan_steps(steps)
        except ValueError as exc:
            raise RequestError(str(exc)) from None
        return ""

    def step_progress(self):
        self.update_todos([
            dict(content=step, status="completed" if i < self.completed else
                 "in_progress" if i == self.completed else "pending")
            for i, step in enumerate(self.execution["steps"])
        ])

    async def complete_step(self, number: int, summary: str) -> str:
        """核验当前步骤确实成功后单独调用。number 从 1 开始，summary 用一句话指出实际结果。"""
        await self.wait_until_active()
        steps = self.execution["steps"]
        if self.last_tool_failed:
            raise RequestError(f"第 {self.completed + 1} 步操作失败，已停止后续步骤。")
        if number != self.completed + 1 or number > len(steps):
            raise RequestError("步骤编号与当前进度不符，已停止执行。")
        if not summary.strip() or len(summary) > 800:
            raise RequestError("缺少有效的步骤结果，已停止执行。")
        self.emit(dict(type="step", number=number, summary=summary.strip()))
        self.completed = number
        self.step_progress()
        if number < len(steps):
            return f"已完成第 {number} 步。现在只执行第 {number + 1} 步：{steps[number]}"
        return "所有步骤已完成。停止调用工具，向用户简短总结实际结果。"

    def turn_tools(self):
        if self.execution:
            self.step_progress()
            return [self.ask_tool, function_tool(self.complete_step, failure_error_function=None)]
        if self.mode == "plan":
            return [self.ask_tool, todo_tool(self.update_todos),
                    function_tool(self.submit_plan, failure_error_function=None)]
        return [self.ask_tool, todo_tool(self.update_todos)]

    def queue_view(self):
        return [dict(id=item["id"], text=item["prompt"][:120], images=len(item["images"]))
                for item in self.waiting]

    def queue_changed(self, interrupt=False):
        waiting = self.queue_view()
        self.send("queue", waiting=waiting)
        if interrupt:
            self.control("stop")
        return dict(waiting=waiting)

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
        if tool.name in (self.ask_tool.name, "submit_plan", "complete_step"):
            return
        arg = primary(context.tool_arguments, tool.name)
        label = f"{tool.name}({arg})" if arg else tool.name
        info = tool_info(tool.name, context.tool_arguments, arg)
        self.tools[context.tool_call_id] = (info, label, time.monotonic())
        self.tool_status()

    async def on_tool_end(self, context, agent, tool, result):
        if tool.name in (self.ask_tool.name, "submit_plan", "complete_step"):
            return
        info, label, started = self.tools.pop(context.tool_call_id)
        elapsed = time.monotonic() - started
        if self.timing:
            timing = self.timing["tools"].setdefault(tool.name, dict(calls=0, ms=0))
            timing["calls"] += 1
            timing["ms"] += round(elapsed * 1000)
        text, failed = summarize_result(result, tool.name)
        if self.execution:
            # 查询失败可更正参数后再核验。写操作失败可能已经产生副作用，不能自动重试。
            self.last_tool_failed = failed
            self.step_failed = failed and tool.name in ("write", "edit", "bash", "generate_image")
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
        if context.tool_call_id in self.sources.reused:
            return self.sources.calls[context.tool_call_id]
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
        if self.step_failed:
            raise RequestError(f"第 {self.completed + 1} 步操作失败，已停止后续步骤。")
        # 工具审批后 SDK 可能恢复运行，本轮的总预算保持不变。
        if self.model_calls >= MAX_MODEL_CALLS:
            raise MaxTurnsExceeded()
        self.model_calls += 1
        if self.timing:
            self.model_start = time.monotonic()
            self.timing["modelCalls"] += 1

    async def on_llm_end(self, context, agent, response):
        # 服务重复交付同一个调用时必须在执行前拒绝，避免再次写文件或扣费。
        calls = [item for item in response.output if item.type == "function_call"]
        if self.execution and calls:
            if self.completed == len(self.execution["steps"]):
                raise RequestError("计划已完成，已阻止额外操作。")
            if len(calls) > 1:
                raise RequestError("计划需要逐步执行，已阻止并行操作。")
        for item in calls:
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
            message, attached, warnings = await asyncio.to_thread(build_message, prompt, paths.WORKSPACE, names=names)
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
        images = [n for n in names if Path(n).suffix.lower() in IMAGE_TYPES]
        # 按本轮实际顺序给创作指导标注参考图。保留 @昵称 等属于画面文案的原文。
        original = prompt
        if names:
            labels = {name: f"图{i}" for i, name in enumerate(images, len(uploads) + 1)}
            for name in names:
                if any(item.startswith(name + " ") for item in attached):
                    labels.setdefault(name, "附件")
            original = MENTION.sub(lambda m: labels.get(m[1] or m[2], m[0]), prompt)
        elif references and not uploads:
            original = "图1"
        return references, len(references) < len(uploads) + len(images), original

    async def generate(self):
        prompt = next((b["text"] for b in self.user["blocks"] if b["type"] == "text"), "")
        intent = "\n".join(self.execution["steps"]) if self.execution else prompt
        if (not self.pool.settings.enabled(self.pool.settings.search)
                or re.search(r"(?:^|[，。！？；,;\s]|本轮|这次|本次|请|其实)(?:不(?:要|得|许|用|可以)?|禁止|勿|别|无需|避免|停止)"
                             r"\s*(?:联网|上网)", intent)):
            self.web = self.state["webEnabled"] = False
        groups = available(self.mode, self.local, self.web, self.pool.settings)
        if len(self.user["blocks"]) == 1 and (topic := basic_question(prompt)):
            self.write(basic_answer(topic, self.model, groups))
            return
        history = model_history(self.history)
        skill = skill_catalog.selected(self.skills, prompt)
        if skill:
            self.emit(dict(type="tool", name="load_skill", label="已加载技能", subject=skill.title))
        references, missing_image, original = await self.prepare_input(history[-1], prompt)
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
            director = MediaDirector(bot.client, self.model, original=original, ask=self.ask_creative_detail,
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
                                 read_images=self.read_images if self.local else None,
                                 direct_table=bool(re.search(r"表格|制表|对比|比较表|列成表|汇总成表|\btable\b", prompt, re.I)),
                                 initial_search=initial_search, reuse_search=self.sources.reuse_search,
                                 extra_tools=self.turn_tools())
            agent.model = self.sdk_model
            agent.model_settings = agent.model_settings.resolve({"parallel_tool_calls": False})
            agent.instructions += WEB_HINT
            if self.mode == "plan":
                agent.tool_use_behavior = StopAtTools(stop_at_tool_names=["submit_plan"])
                agent.instructions += (
                    "确认需求后必须用 submit_plan 提交完整计划，界面负责展示和审批。"
                    "每步简明、可核验，风险和限制写进相应步骤，不重复输出计划正文。"
                    "若无法制定方案或用户仅问问题，直接回答，不提交计划。"
                )
            elif self.execution:
                agent.instructions += (
                    "用户已确认最后一条消息中的计划。严格以这份快照为准，不采纳历史草稿中的额外操作。"
                    "从第 1 步开始，每次仅做当前一步，一次只调用一个工具。每一步真正完成并核验后，"
                    "必须单独调用 complete_step，得到下一步后才能继续。不可合并或越过步骤。"
                    "遇到失败或受阻立即停下说明原因，不得把未完成的步骤标为完成。最后简短总结结果。"
                )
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
                result = Runner.run_streamed(agent, history, context=paths.WORKSPACE, hooks=self,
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
            if self.execution and self.completed < len(self.execution["steps"]):
                raise RequestError(f"第 {self.completed + 1} 步未确认完成，已停止后续步骤。")
            if not self.proposal and not any(b["type"] in ("text", "media", "table", "gallery", "step") for b in self.blocks):
                raise ValueError("empty response")
            await self.wait_until_active()
            if self.mode == "plan":
                if not self.proposal and self.blocks[-1]["type"] == "text":
                    self.proposal = numbered_plan(self.blocks[-1]["text"])
                    if self.proposal:
                        self.blocks.pop()
                if self.proposal:
                    self.blocks.append(dict(type="plan", status="pending", version=1, steps=self.proposal, web=self.web))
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
        extra = {}
        if status == "done" and self.proposal:
            extra.update(plan=self.blocks[-1], planIndex=len(self.blocks) - 1)
        self.send(status, error=error, context=info, more=bool(self.waiting), **extra)
        if self.timing:
            self.timing.update(status=status, totalMs=round((time.monotonic() - self.turn_start) * 1000),
                               pausedMs=self.state["pausedMs"], reusedSearches=len(self.sources.reused))
            print("[loop]", encode(self.timing), file=sys.stderr)
