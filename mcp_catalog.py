"""每家联网服务只向模型开放搜索和读取。顺序、权限和中文名共用同一份目录。"""

MCP_GROUPS = {
    "Exa网页搜索与读取": ("exa", ("web_search_exa", "web_fetch_exa")),
    "Tavily网页搜索与提取": ("tavily", ("tavily_search", "tavily_extract")),
    "AnySearch网页搜索与提取": ("anysearch", ("search", "extract")),
}
ALLOWED_TOOLS = {
    service: {search: "网页搜索", fetch: "读取网页"}
    for service, (search, fetch) in MCP_GROUPS.values()
}
WEB_PHASES = {name: phase for _, names in MCP_GROUPS.values()
              for name, phase in zip(names, ("web_search", "web_fetch"), strict=True)}
