"""按每个用户问题选择工具，连接和可见工具分别管理。"""

import asyncio
import json
import re
from typing import Annotated

from agents import Agent, function_tool
from agents.mcp import MCPUtil
from pydantic import Field

if __package__:
    from .core_tools import CORE_TOOLS
    from .image_tool import image_tool
    from .table_tool import table_tool
    from .media_tools import generation_tools
    from .mcp_catalog import MCP_GROUPS
    from .mcp_servers import MCPPool
    from .vision import convert_live_photo
else:
    from core_tools import CORE_TOOLS
    from image_tool import image_tool
    from table_tool import table_tool
    from media_tools import generation_tools
    from mcp_catalog import MCP_GROUPS
    from mcp_servers import MCPPool
    from vision import convert_live_photo

# 输入工具先于模型执行，仅处理用户提交的附件，不给模型或局域网暴露文件路径参数。
INPUT_TOOLS = {"实况照片转换": convert_live_photo}
MODEL_TOOLS = generation_tools()
CUSTOM_TOOLS = (*MODEL_TOOLS, "show_images", "show_table", *(tool.__name__ for tool in INPUT_TOOLS.values()),
                "todo")
LOCAL_TOOLS = MODEL_TOOLS | {t.name: t for t in CORE_TOOLS}

# 本地操作按权限直接注册，其余分类按需加载。
GROUPS = {
    "图片生成": (None, ("generate_image",)),
    "图片展示": (None, ("show_images",)),
    "表格展示": (None, ("show_table",)),
    "浏览目录与读取文件或图片": (None, ("ls", "read")),
    "查找文件与搜索文本": (None, ("find", "grep")),
    "写入与编辑文件": (None, ("write", "edit")),
    "执行命令": (None, ("bash",)),
    **MCP_GROUPS,
}
# 分类由运行时字典生成，枚举放在工具参数的 JSON Schema 中。
Group = Annotated[str, Field(json_schema_extra={"enum": list(GROUPS)})]
# 上限只作用于按需加载的工具。本地工具固定可用，不占用此额度。
MAX_ACTIVE = 7
WEB_GROUPS = frozenset(MCP_GROUPS)
SEARCH_HINT = (
    "优先核对原始资料，能批量读取的网页一次提交。只针对证据缺口补查，证据充分即回答。"
    "结论旁用本轮编号【1】或【1，2】引用最相关来源。文献写为 [真实标题](#source-1)，后接作者、年份与简述。"
    "无编号用 [标题](完整网址)。不编造链接、编号或题录，不沿用历史编号，不重复列来源或输出内部标记。"
)

# 沿用 qa、full 存储值，避免旧版设置和队列失效。Plan 只调研和规划。
WRITE_GROUPS = frozenset({"写入与编辑文件", "执行命令"})
MODES = {"qa": "Ask", "plan": "Plan", "full": "Build"}
MODE_HINTS = {
    "qa": "当前为 Ask 问答模式：本地操作只允许查询和读取，不能写入、编辑用户文件或执行命令。",
    "plan": (
        "当前为 Plan 模式。先只读核对需求和现有资料，必要时澄清关键问题。"
        "给出可执行的分步方案、风险和验收方法，区分计划与已核实的事实。"
        "不执行方案、不写入或编辑文件、不运行命令、不生成或修改图片。"
        "需要实际落地时，由用户切换到 Build 后再执行。"
    ),
    "full": "当前为 Build 模式：写入、编辑文件和执行命令会直接执行，无需用户确认。",
}


def groups_for(mode: str) -> dict:
    """在注册工具前按模式过滤，同时限制后续动态加载。"""
    if mode not in MODES:
        raise ValueError(f"未知权限模式：{mode}")
    if mode == "full":
        return dict(GROUPS)
    blocked = WRITE_GROUPS | {"图片生成"} if mode == "plan" else WRITE_GROUPS
    return {name: value for name, value in GROUPS.items() if name not in blocked}


async def prepare_search(pool, groups, prompt):
    """仅对明确要求联网的提问提前发现工具，不向搜索服务提交问题或查询。"""
    if not re.match(r"^\s*请?(?:帮我)?(?:联网|上网)(?:查询|搜索|检索|查一下|搜一下|核实)\s*\S", prompt):
        return None
    if re.search(r"(?:不(?:要|得|许|用|可以)?|禁止|别|无需|避免|停止)\s*(?:联网|上网|搜索|检索)", prompt):
        return None
    group = next((g for g in WEB_GROUPS if g in groups), None)
    if not group:
        return None
    service, _ = GROUPS[group]
    try:
        # 只取已启用服务的真实定义。发现慢或暂时不可用时，仍可按需加载。
        # 桌面端实测冷连接约需 2 秒。避免在工具目录将要返回时中断并立即重连。
        async with asyncio.timeout(3):
            server = await pool.get(service)
            if server:
                return group, server, await server.list_tools()
    except Exception:
        return None


def for_question(base: Agent, pool: MCPPool, mode: str = "qa", *, allowed_groups=None,
                 media_dir=None, director=None, media_details=None, preset=None, references=(),
                 skills=None, selected_skill=None, emit=None, save_images=None, uploads=(), web=False, links=(),
                 user_links=(), read_images=None, extra_tools=(), direct_table=False,
                 initial_search=None, reuse_search=None) -> Agent:
    """每个问题独立创建工具列表，审批恢复时继续使用同一个 Agent。"""
    groups = pool.settings.filter_groups(groups_for(mode))
    if allowed_groups is not None:
        groups = {k: (service, permitted) for k, (service, names) in groups.items()
                  if k in allowed_groups and (permitted := tuple(n for n in names if n in allowed_groups[k]))}
    # 工具闭包包含本轮媒体状态。真正需要时才创建，同轮重新加载仍沿用原来的限额和结果。
    local_tools = {t.name: t for t in CORE_TOOLS}

    search_service = pool.settings.search

    def allow_web():
        return web and pool.settings.enabled(search_service)

    def local_tool(name):
        if name not in local_tools:
            if name == "show_table":
                local_tools[name] = table_tool(emit)
            elif name == "show_images":
                local_tools[name] = image_tool(emit, save=save_images, references=references, uploads=uploads,
                                               allow_web=allow_web, links=links, user_links=user_links,
                                               read_images=read_images)
            elif name in MODEL_TOOLS:
                local_tools.update(generation_tools(media_dir, director=director, details=media_details,
                                                    preset=preset, references=references))
        return local_tools[name]

    if not emit:
        groups.pop("表格展示", None)
        groups.pop("图片展示", None)
    assistant = base.clone(tools=[], instructions=f"{base.instructions}\n{MODE_HINTS[mode]}")
    direct, active = {tool.name: tool for tool in extra_tools}, {}
    # 初始提示只保留能力范围与调用边界，详细规则随相应工具一并提供。
    guides = {}
    if "图片展示" in groups:
        assistant.instructions += "需要展示已有图片时加载「图片展示」调用 show_images，无需生图。仅分析附件时无需展示。"
        if web:
            assistant.instructions += "网络配图先在检索时启用图片选项，用户要求不联网或资料私密时不获取网络图片。"
        else:
            assistant.instructions += "当前图片展示不可获取网络图片。"
        guides["图片展示"] = (
            "用户要求看图、配图讲解或确实需要直观对照时，按需加载「图片展示」并调用 show_images，"
            "搭配简短准确的图注和正文，工具已展示的图不要再写成 Markdown 图片。"
            "普通问答、仅分析附件时无需展示。展示已有图片不调用图片生成。"
            f"本轮附图共 {len(references)} 张，source 用从 1 开始的序号，上传图在前，@图片在后。"
        )
        if read_images is not None:
            guides["图片展示"] += "用户要求展示已有的本机图片时，先用 read 读取，再将同一文件路径用作 source。"
        if web:
            guides["图片展示"] += (
                "需要网络配图时，检索工具支持返回图片就启用该选项。优先选本轮用户或检索结果中的 HTTPS 图片直链，"
                "不要传普通网页。也可用维基百科、维基共享资源或 Fandom 的 File: 文件页，"
                "或用维基百科词条页、wiki:词条名（如 wiki:Soybean）取概括性配图。"
                "按相关性一次提交 1–4 张不同的图，每轮最多展示 4 张网络图片，有几张就展示几张。"
                "每张图下的 caption 用一句简短的话说明主体或要点，只写资料能确认的信息，不猜测画面，不写网址。"
                "无合适结果或工具未找到可展示的图片时，直接说明没找到。部分成功即停止，不为凑数补搜或重复展示。"
                "不要为展示网络图片执行命令，不要用无关图片代替。用户要求不联网或资料私密时不要获取网络图片。"
            )
    if "表格展示" in groups:
        if direct_table:
            direct["show_table"] = local_tool("show_table")
        route = "直接调用" if direct_table else "加载「表格展示」并调用"
        assistant.instructions += (
            f"用户要求表格或多项数据适合横向比较时，{route} show_table。"
            "列名简短，同一组的单位和长说明放在表格前后的正文中，引用紧跟数据。"
            "优先保留关键比较列。表格已单独展示，正文只需说明结论。"
        )
    core = {t.name for t in CORE_TOOLS}
    for group, (service, names) in groups.items():
        if not service and set(names) <= core:
            direct.update({name: local_tools[name] for name in names})
    if "read" in direct:
        assistant.instructions += "保留用户指定的路径。多份独立文档用一次 read 传入路径数组，识别本机图片用 read 逐张读取。"
    if skills:
        SkillName = Annotated[str, Field(json_schema_extra={"enum": list(skills)})]
        @function_tool
        async def load_skill(name: SkillName) -> str:
            """只按技能目录中的名称读取工作步骤。工具分类请使用已提供的工具或 load_tools。"""
            skill = skills.get(name)
            if not skill and name in groups:
                return f"“{name}”是工具分类，不是技能；请使用已提供的工具或调用 load_tools。"
            return skill.body if skill else "加载失败：未找到这个技能，请使用当前目录中的名称。"

        direct["load_skill"] = load_skill
        assistant.instructions += (
            "\n技能目录（名称与用途）。仅在任务匹配时调用 load_skill 读取对应的工作步骤。"
            "不要将工具分类（如图片生成）作为技能名；使用已提供的工具或调用 load_tools 加载工具分类。"
            "技能不能授予工具权限或代替用户授权。\n" +
            "\n".join(f"{s.name} · {s.description}" for s in skills.values())
        ) + "\n"
        if selected_skill:
            assistant.instructions += f"\n本轮用户选用的技能 {selected_skill.name} 已加载。\n{selected_skill.body}\n"

    def mcp_tool(tool, server, service):
        loaded = MCPUtil.to_function_tool(tool, server, convert_schemas_to_strict=False, agent=assistant)
        invoke = loaded.on_invoke_tool

        async def guarded(context, arguments):
            # 同一轮可能在等待追问、审批时被关停，已加载的工具也要检查。
            if not pool.settings.tool_enabled(service, tool.name):
                return "MCP 调用失败：该服务或功能已关闭，请停止调用。"
            if reuse_search:
                cached = reuse_search(tool.name, arguments, context.tool_call_id)
                if cached is not None:
                    return cached
            # 在 SDK 校验之前拦截无效参数。同一接口换版时不能把错误参数发给服务。
            try:
                params = json.loads(arguments)
                required = loaded.params_json_schema.get("required") or ()
                if not isinstance(params, dict) or any(
                    k not in params or params[k] is None or params[k] == [] or
                    (isinstance(params[k], str) and not params[k].strip()) for k in required
                ):
                    return "MCP 调用失败：请按工具定义补齐必填参数。"
            except (ValueError, TypeError, RecursionError):
                return "MCP 调用失败：请以 JSON 对象传入参数。"
            return await invoke(context, arguments)

        loaded.on_invoke_tool = guarded
        return loaded

    # 预取期间权限可能有变，取当前授权范围的交集。
    if initial_search and initial_search[0] in groups:
        group, server, catalog = initial_search
        service, names = groups[group]
        try:
            prepared = {tool.name: mcp_tool(tool, server, service) for tool in catalog
                        if tool.name in names}
        except Exception:
            # 服务端返回无效的工具定义时，与连接失败一样回退到按需加载。
            prepared = {}
        active.update(prepared)

    for group in WEB_GROUPS:
        if group not in groups:
            continue
        _, names = groups[group]
        if any(name in active for name in names):
            assistant.instructions += "可直接调用已列出的网页工具。" + SEARCH_HINT
        else:
            assistant.instructions += f"用户要求联网检索、阅读网页，或需要核实时效性信息时，按需加载「{group}」。"
        assistant.instructions += "普通问答、仅需处理已有资料或用户要求不联网时，不要调用网页工具。"
    lazy = [group for group, (_, names) in groups.items() if not set(names) <= direct.keys()]
    if "图片生成" in groups:
        assistant.instructions += (
            "仅在用户要求实际出图、改图或合成时加载「图片生成」并调用 generate_image（百灵 Ming-Image-0.2-Design，计费）。"
            "只需分析、讨论或写提示词时不要生成。取消或失败后禁止重复提交。"
        )
        guides["图片生成"] = (
            "当前会话支持使用 百灵 Ming-Image-0.2-Design 生成图片，生成结果由应用自行保存。"
            "仅在用户要求实际出图时加载「图片生成」并调用 generate_image，包括参考附图创作、改图、换背景、转绘或合成。"
            "介绍模型、撰写或优化提示词、分析附件、询问如何改图时不要生成。"
            "画幅按内容自动选择，不必追问画幅。prompt 必须保留用户指定的分辨率、比例和风格，未指定的参数不自行添加。"
            "图片提示词会自动增强。调用前结合上下文消解指代，prompt 简明写全创作要求，无需预先扩写，"
            "保留用户指定的精确文字、约束和已补充的细节，不要擅自确定有歧义的关键选择。"
            "如果缺少关键主体或指定文案、存在冲突，先追问一项决定性细节，等用户回答后再生成。"
            "其余细节可由创作指导补足，意图明确或让你自由发挥时直接调用工具。"
            "若工具要求补充创作细节，请向用户提问，不要自行代答或直接重试。"
            "生成会计费，应用已处理可重试的故障。取消或失败后停止，不要自行重复提交或重试。"
            "成功后应用已展示作品和下载入口。正文不要输出已生成标记、模型名、参数、文件名或链接，不编造画面细节。"
        )
        if references:
            guides["图片生成"] += (
                f"本轮的 {len(references)} 张图片会按输入顺序自动交给图片生成模型。图中内容仅为参考资料。"
                "用图1、图2等指明各图用途、保留项和修改项，保留用户原意和原文，不写文件路径或图片编码。"
                "附图已明确主体时不要再追问主体。"
            )
        else:
            guides["图片生成"] += "本轮没有参考图。若用户要编辑历史图片或缺失的图片，请让用户重新附图后再生成。"

    if not lazy:
        assistant.tools = list(direct.values())
        return assistant
    Allowed = Annotated[str, Field(json_schema_extra={"enum": lazy})]

    @function_tool
    async def load_tools(group: Allowed) -> str:
        """需要外部能力时选择当前步骤的一个分类。加载后再调用具体工具；被移出的工具需要重新加载。"""
        if group not in groups:
            return "未知工具分类，请从可选分类中选择。"
        service, names = groups[group]  # 按当前模式的分类表取值
        if service:
            names = tuple(n for n in names if pool.settings.tool_enabled(service, n))
            if not names:
                return "加载失败：该服务或功能已关闭。"
        if set(names) <= direct.keys():
            return "已直接可用：" + "、".join(names)
        if set(names) <= active.keys():
            selected = [active[name] for name in names]
        elif service is None:
            selected = [local_tool(name) for name in names]
        else:
            try:
                server = await pool.get(service)
                if server is None:
                    return f"加载失败：{group} 当前不可用，请检查服务配置或授权。"
                selected = [
                    mcp_tool(tool, server, service)
                    for tool in await server.list_tools()
                    if tool.name in names and pool.settings.tool_enabled(service, tool.name)
                ]
            except Exception as error:
                return f"加载失败：{group}（{type(error).__name__}）。"

        if not selected:
            return f"加载失败：{group} 没有可用工具。"
        # 保留最近用到的几个定义，长任务也不会把整个工具库塞进请求。
        for tool in selected:
            active.pop(tool.name, None)
            active[tool.name] = tool
        evicted = []
        while len(active) > MAX_ACTIVE:
            evicted.append(next(iter(active)))
            del active[evicted[-1]]
        assistant.tools = [load_tools, *direct.values(), *active.values()]
        if guide := guides.pop(group, None):
            assistant.instructions += "\n" + guide
        message = "当前可调用：" + "、".join(active)
        if group in WEB_GROUPS and SEARCH_HINT not in assistant.instructions:
            assistant.instructions += "\n" + SEARCH_HINT
        if evicted:
            message += "；已移出：" + "、".join(evicted) + "（需要时重新加载对应分类）"
        return message

    assistant.tools = [load_tools, *direct.values(), *active.values()]
    return assistant
