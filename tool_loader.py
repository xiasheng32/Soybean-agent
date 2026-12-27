"""按每个用户问题选择工具，连接和可见工具分别管理。"""

from typing import Annotated

from agents import Agent, function_tool
from agents.mcp import MCPUtil
from pydantic import Field

if __package__:
    from .core_tools import CORE_TOOLS
    from .media_tools import generation_tools
    from .mcp_servers import MCPPool
    from .tools import get_current_time
    from .vision import convert_live_photo
else:
    from core_tools import CORE_TOOLS
    from media_tools import generation_tools
    from mcp_servers import MCPPool
    from tools import get_current_time
    from vision import convert_live_photo

# 输入工具先于模型执行，仅处理用户提交的附件，不给模型或局域网暴露文件路径参数。
INPUT_TOOLS = {"实况照片转换": convert_live_photo}
MODEL_TOOLS = {get_current_time.name: get_current_time, **generation_tools()}
CUSTOM_TOOLS = MODEL_TOOLS | {tool.__name__: tool for tool in INPUT_TOOLS.values()}
LOCAL_TOOLS = MODEL_TOOLS | {t.name: t for t in CORE_TOOLS}

# 模型最初只看到分类，按需加载具体工具。
GROUPS = {
    "日期时间": (None, ("get_current_time",)),
    "文生图": (None, ("generate_image",)),
    "文生视频": (None, ("generate_video",)),
    "文生3D": (None, ("generate_3d",)),
    "浏览目录与读取文件或图片": (None, ("ls", "read")),
    "查找文件与搜索文本": (None, ("find", "grep")),
    "写入与编辑文件": (None, ("write", "edit")),
    "执行命令": (None, ("bash",)),
    "Exa网页搜索与读取": ("exa", ("web_search_exa", "web_fetch_exa")),
    "高德天气预报": ("amap", ("maps_weather",)),
    "高德地点与周边": ("amap", ("maps_geo", "maps_text_search", "maps_around_search")),
    "高德驾车路线": ("amap", ("maps_geo", "maps_direction_driving")),
    "Notion搜索与读取": ("notion", ("notion-search", "notion-fetch")),
    "Notion新建与编辑": ("notion", ("notion-create-pages", "notion-update-page")),
}
# 分类由运行时字典生成，枚举放在工具参数的 JSON Schema 中。
Group = Annotated[str, Field(json_schema_extra={"enum": list(GROUPS)})]
MAX_ACTIVE = 5

# 会改动环境的分类只在完全控制模式下提供，问答模式下模型看不到也调不到。
WRITE_GROUPS = frozenset({"写入与编辑文件", "执行命令", "Notion新建与编辑"})
MODES = {"qa": "Q&A", "full": "Full Access"}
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
                 media_dir=None, choose_media=None) -> Agent:
    """每个问题独立创建工具列表，审批恢复时继续使用同一个 Agent。"""
    groups = groups_for(mode)
    if allowed_groups is not None:
        groups = {k: v for k, v in groups.items() if k in allowed_groups}
    local_tools = LOCAL_TOOLS
    # 枚举按当前模式生成，模型只会看到本模式下允许的分类。
    Allowed = Annotated[str, Field(json_schema_extra={"enum": list(groups)})]
    assistant = base.clone(tools=[], instructions=f"{base.instructions}\n{MODE_HINTS[mode]}")
    if "Exa网页搜索与读取" in groups:
        assistant.instructions += (
            "用户要求联网检索、阅读网页，或需要核实时效性信息时，按需加载「Exa网页搜索与读取」。"
            "普通问答、仅需处理已有资料或用户要求不联网时，不要调用网页工具。"
        )
    media_groups = [group for group in ("文生图", "文生视频", "文生3D") if group in groups]
    if media_groups:
        if choose_media is not None:
            local_tools = LOCAL_TOOLS | generation_tools(media_dir, choose_media=choose_media)
        assistant.instructions += (
            f"当前会话支持{'、'.join(media_groups)}，生成结果由应用自行保存。"
            "仅在用户明确要求实际生成图片、视频或 3D 模型文件时加载对应工具。3D 风格插画仍用文生图。"
            "介绍模型、撰写提示词或分析附件时不要调用。文生视频固定有声，无法生成静音视频。"
            "每次调用均由应用向用户展示估价并确认规格，完全控制模式也一样。不要另行询问计费档位或代选。"
            "生成会计费，取消或失败后停止，不要自行重复提交或重试。"
            "成功后简短说明结果，不编造链接或画面细节。"
        )
    active = {}

    @function_tool
    async def load_tools(group: Allowed) -> str:
        """需要外部能力时选择当前步骤的一个分类。加载后再调用具体工具。"""
        if group not in groups:
            return "未知工具分类，请从可选分类中选择。"
        service, names = groups[group]  # 按当前模式的分类表取值
        if service is None:
            selected = [local_tools[name] for name in names]
        else:
            try:
                server = await pool.get(service)
                if server is None:
                    return f"{group} 当前不可用，请检查服务配置或授权。"
                selected = [
                    MCPUtil.to_function_tool(tool, server, convert_schemas_to_strict=False, agent=assistant)
                    for tool in await server.list_tools() if tool.name in names
                ]
            except Exception as error:
                return f"{group} 加载失败（{type(error).__name__}）。"

        if not selected:
            return f"{group} 没有可用工具。"
        # 保留最近用到的几个定义，长任务也不会把整个工具库塞进请求。
        for tool in selected:
            active.pop(tool.name, None)
            active[tool.name] = tool
        while len(active) > MAX_ACTIVE:
            del active[next(iter(active))]
        assistant.tools = [load_tools, *active.values()]
        return "当前可调用：" + "、".join(active)

    assistant.tools = [load_tools]
    return assistant
