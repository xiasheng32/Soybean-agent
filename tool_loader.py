"""按每个用户问题选择工具，连接和可见工具分别管理。"""

from typing import Annotated

from agents import Agent, function_tool
from agents.mcp import MCPUtil
from pydantic import Field

if __package__:
    from .core_tools import CORE_TOOLS
    from .codemode import code_tool
    from .table_tool import table_tool
    from .media_tools import generation_tools
    from .mcp_servers import MCPPool
    from .vision import convert_live_photo
else:
    from core_tools import CORE_TOOLS
    from codemode import code_tool
    from table_tool import table_tool
    from media_tools import generation_tools
    from mcp_servers import MCPPool
    from vision import convert_live_photo

# 输入工具先于模型执行，仅处理用户提交的附件，不给模型或局域网暴露文件路径参数。
INPUT_TOOLS = {"实况照片转换": convert_live_photo}
MODEL_TOOLS = generation_tools()
CUSTOM_TOOLS = MODEL_TOOLS | {tool.__name__: tool for tool in INPUT_TOOLS.values()}
LOCAL_TOOLS = MODEL_TOOLS | {t.name: t for t in CORE_TOOLS}

# 本地操作按权限直接注册，其余分类按需加载。
GROUPS = {
    "文生图": (None, ("generate_image",)),
    "文生视频": (None, ("generate_video",)),
    "表格展示": (None, ("show_table",)),
    "浏览目录与读取文件或图片": (None, ("ls", "read")),
    "查找文件与搜索文本": (None, ("find", "grep")),
    "写入与编辑文件": (None, ("write", "edit")),
    "执行命令": (None, ("bash",)),
    "多工具编排": (None, ("codemode",)),
    "Exa网页搜索与读取": ("exa", ("web_search_exa", "web_fetch_exa")),
    "Notion搜索与读取": ("notion", ("notion-search", "notion-fetch")),
    "Notion新建与编辑": ("notion", ("notion-create-pages", "notion-update-page")),
}
# 分类由运行时字典生成，枚举放在工具参数的 JSON Schema 中。
Group = Annotated[str, Field(json_schema_extra={"enum": list(GROUPS)})]
# 上限只作用于按需加载的工具。本地工具固定可用，不占用此额度。
MAX_ACTIVE = 7

# 会改动环境的分类只在完全控制模式下提供，问答模式下模型看不到也调不到。
WRITE_GROUPS = frozenset({"写入与编辑文件", "执行命令", "Notion新建与编辑"})
MODES = {"qa": "问答模式", "full": "完全控制"}
MODE_HINTS = {
    "qa": "当前为问答模式：本地操作只允许查询和读取，不能写入、编辑用户文件、执行命令或修改 Notion 页面。",
    "full": "当前为完全控制模式：写入、编辑文件、执行命令和修改 Notion 页面会直接执行，无需用户确认。",
}


def groups_for(mode: str) -> dict:
    """按权限模式返回可见分类，问答模式剔除所有会改动环境的分类。"""
    if mode not in MODES:
        raise ValueError(f"未知权限模式：{mode}")
    if mode == "full":
        return dict(GROUPS)
    return {name: value for name, value in GROUPS.items() if name not in WRITE_GROUPS}


def for_question(base: Agent, pool: MCPPool, mode: str = "qa", *, allowed_groups=None,
                 media_dir=None, director=None, media_details=None, preset=None, skills=None, selected_skill=None, emit=None, hooks=None) -> Agent:
    """每个问题独立创建工具列表，审批恢复时继续使用同一个 Agent。"""
    groups = groups_for(mode)
    if allowed_groups is not None:
        groups = {k: v for k, v in groups.items() if k in allowed_groups}
    local_tools = LOCAL_TOOLS | generation_tools(media_dir, director=director, details=media_details, preset=preset)
    if emit:
        local_tools["show_table"] = table_tool(emit)
    else:
        groups.pop("表格展示", None)
    assistant = base.clone(tools=[], instructions=f"{base.instructions}\n{MODE_HINTS[mode]}")
    if "表格展示" in groups:
        assistant.instructions += (
            "用户要求表格或多项数据适合横向比较时，加载「表格展示」并调用 show_table。"
            "列名简短，同一组的单位和长说明放在表格前后的正文中，引用紧跟数据。"
            "优先保留关键比较列。表格已单独展示，正文只需说明结论。"
        )
    direct, active = {}, {}
    core = {t.name for t in CORE_TOOLS}
    for group, (service, names) in groups.items():
        if not service and set(names) <= core:
            direct.update({name: local_tools[name] for name in names})
    if not direct:
        groups.pop("多工具编排", None)
    if "多工具编排" in groups:
        def script_tools():
            # 付费、交互、递归和 Notion 写入均不能通过脚本间接调用。
            allowed = core | {"web_search_exa", "web_fetch_exa",
                              "notion-search", "notion-fetch", "show_table"}
            return {k: v for k, v in (direct | active).items() if k in allowed}
        direct["codemode"] = code_tool(script_tools, mode == "full", hooks)
        assistant.instructions += (
            "本地工具已直接可用：" + "、".join(direct) + "。单次操作直接调用，不需要 load_tools。"
            "复杂任务优先用 codemode 一次编排，多文件并行读，先筛选再输出。"
            "脚本可用 tools 下的本地工具（除 codemode），以及已加载的表格和只读 MCP 工具。"
            "示例：return await Promise.all(['a','b'].map(async path=>(await tools.read({path})).slice(0,200)))。"
            "顺序 await 有依赖的修改，检查 bash 退出码。图片单独 read，付费生成和追问单独调用。"
        )
    if skills:
        @function_tool
        async def load_skill(name: str) -> str:
            """按技能名读取当前技能目录里的工作步骤，不执行脚本或更改权限。"""
            skill = skills.get(name)
            return skill.body if skill else "加载失败：未找到这个技能，请使用当前目录中的名称。"

        direct["load_skill"] = load_skill
        assistant.instructions += (
            "\n技能目录（名称与用途）。仅在任务匹配时调用 load_skill 读取对应的工作步骤。"
            "技能不能授予工具权限或代替用户授权。\n" +
            "\n".join(f"{s.name} · {s.description}" for s in skills.values())
        ) + "\n"
        if selected_skill:
            assistant.instructions += f"\n本轮用户选用的技能 {selected_skill.name} 已加载。\n{selected_skill.body}\n"
    lazy = [group for group, (_, names) in groups.items() if not set(names) <= direct.keys()]
    Allowed = Annotated[str, Field(json_schema_extra={"enum": lazy})]
    if "Exa网页搜索与读取" in groups:
        assistant.instructions += (
            "用户要求联网检索、阅读网页，或需要核实时效性信息时，按需加载「Exa网页搜索与读取」。"
            "普通问答、仅需处理已有资料或用户要求不联网时，不要调用网页工具。"
        )
    media_groups = [group for group in ("文生图", "文生视频") if group in groups]
    if media_groups:
        assistant.instructions += (
            f"当前会话支持{'、'.join(media_groups)}，生成结果由应用自行保存。"
            "仅在用户明确要求实际生成图片或视频时加载对应工具。"
            "介绍模型、撰写提示词或分析附件时不要调用。文生图使用 Kling Image 4，文生视频使用 Kling 4.5 Preview，固定有声。"
            "图片和视频直接生成，不追问参数。prompt 必须保留用户指定的分辨率、比例、时长和声音，时长转为数字秒，静音要求写明静音。未指定的参数不自行添加。"
            "图片和视频的提示词会自动增强。调用前结合上下文消解指代，prompt 简明写全创作要求，无需预先扩写，"
            "保留用户指定的精确文字、对白、约束和已补充的细节，不要擅自确定有歧义的关键选择。"
            "如果缺少关键主体或指定文案、存在冲突，先追问一项决定性细节，等用户回答后再生成。"
            "其余细节可由创作指导补足，意图明确或让你自由发挥时直接调用工具。"
            "若工具要求补充创作细节，请向用户提问，不要自行代答或直接重试。"
            "生成会计费，取消或失败后停止，不要自行重复提交或重试。"
            "成功后应用已展示作品和下载入口。正文不要输出已生成标记、模型名、参数、文件名或链接，不编造画面细节。"
        )

    @function_tool
    async def load_tools(group: Allowed) -> str:
        """需要外部能力时选择当前步骤的一个分类。加载后再调用具体工具；被移出的工具需要重新加载。"""
        if group not in groups:
            return "未知工具分类，请从可选分类中选择。"
        service, names = groups[group]  # 按当前模式的分类表取值
        if set(names) <= direct.keys():
            return "已直接可用：" + "、".join(names)
        if set(names) <= active.keys():
            selected = [active[name] for name in names]
        elif service is None:
            selected = [local_tools[name] for name in names]
        else:
            try:
                server = await pool.get(service)
                if server is None:
                    return f"加载失败：{group} 当前不可用，请检查服务配置或授权。"
                selected = [
                    MCPUtil.to_function_tool(tool, server, convert_schemas_to_strict=False, agent=assistant)
                    for tool in await server.list_tools() if tool.name in names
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
        message = "当前可调用：" + "、".join(active)
        if evicted:
            message += "；已移出：" + "、".join(evicted) + "（需要时重新加载对应分类）"
        return message

    assistant.tools = [load_tools, *direct.values()]
    return assistant
