"""按需连接 MCP 服务。"""

import asyncio
import logging
import os
import time
from contextlib import AsyncExitStack, asynccontextmanager
from urllib.parse import urlencode

from agents.mcp import MCPServerManager, MCPServerStreamableHttp, create_static_tool_filter

if __package__:
    from .notion_oauth import NOTION_URL, NotionStore, mcp_notice, notion_auth
else:
    from notion_oauth import NOTION_URL, NotionStore, mcp_notice, notion_auth

# 白名单同时提供终端显示的功能名称。
ALLOWED_TOOLS = {
    "exa": {
        "web_search_exa": "网页搜索",
        "web_fetch_exa": "读取网页",
    },
    "amap": {
        "maps_weather": "天气查询",
        "maps_geo": "地址转坐标",
        "maps_text_search": "地点搜索",
        "maps_around_search": "周边搜索",
        "maps_direction_driving": "驾车路线规划",
    },
    "notion": {
        "notion-search": "搜索页面",
        "notion-fetch": "读取页面",
        "notion-create-pages": "新建页面",
        "notion-update-page": "编辑页面",
    },
}
SERVICE_NAMES = {"exa": "Exa", "amap": "高德地图", "notion": "Notion"}


def amap_key():
    return os.getenv("AMAP_MAPS_API_KEY") or os.getenv("AMAP_API_KEY")


def configuration_status(service):
    """查看配置时不连接服务，不返回密钥、令牌或异常内容。"""
    if service == "exa":
        return "configured" if os.getenv("EXA_API_KEY") else "optional"
    if service == "amap":
        return "configured" if amap_key() else "missing"
    if service == "notion":
        try:
            store = NotionStore.load()
            if not store.tokens:
                return "unauthorized"
            if store.expires_at is not None and store.expires_at <= time.time():
                return "refresh" if store.tokens.refresh_token else "expired"
            return "authorized"
        except Exception:
            return "unknown"
    return "unknown"


def server_config(service):
    if service == "exa":
        key = os.getenv("EXA_API_KEY")
        return "https://mcp.exa.ai/mcp", {"x-api-key": key} if key else {}
    if service == "amap":
        key = amap_key()
        if not key:
            mcp_notice("未配置 AMAP_MAPS_API_KEY，跳过高德。")
            return None
        return "https://mcp.amap.com/mcp?" + urlencode({"key": key}), {}
    if service == "notion":
        return NOTION_URL, {}
    raise ValueError("未知服务")


def tool_error(context, error):
    # 高德的请求地址包含 key，不能将原始异常发给模型。
    return f"MCP 调用失败（{type(error).__name__}），请检查网络、参数或权限。"


@asynccontextmanager
async def open_mcp_servers(*, login_notion=False, only=None):
    logging.getLogger("mcp.client.streamable_http").setLevel(logging.CRITICAL)
    timeout = 660 if login_notion else 30
    servers = []
    async with AsyncExitStack() as stack:
        for service, allowed in ALLOWED_TOOLS.items():
            if only is not None and service != only:
                continue
            if login_notion and service != "notion":
                continue
            config = server_config(service)
            if not config:
                continue
            url, headers = config
            auth = None
            if service == "notion":
                try:
                    auth = await stack.enter_async_context(notion_auth(login_notion))
                except Exception as error:
                    print(f"[MCP] Notion 授权初始化失败（{type(error).__name__}）。")
                if auth is None:
                    print("[MCP] 可运行 python bot02.py --login-notion 授权。")
                    continue

            servers.append(MCPServerStreamableHttp(
                name=SERVICE_NAMES[service],
                params={"url": url, "headers": headers, "auth": auth, "timeout": 15},
                client_session_timeout_seconds=timeout,
                cache_tools_list=True,
                tool_filter=create_static_tool_filter(allowed_tool_names=list(allowed)),
                require_approval={
                    name: True for name in allowed
                    if service == "notion" and name not in {"notion-search", "notion-fetch"}
                },
                failure_error_function=tool_error,
            ))

        # 仅发现所选服务的白名单工具，单个服务故障不影响其他服务。
        manager = await stack.enter_async_context(MCPServerManager(
            servers, connect_in_parallel=True, connect_timeout_seconds=timeout
        ))
        for server in manager.failed_servers:
            print(f"[MCP] {server.name} 连接失败，已跳过。")
        active = []
        for server in manager.active_servers:
            try:
                tools = await server.list_tools()
            except Exception as error:
                print(f"[MCP] {server.name} 获取工具失败（{type(error).__name__}），已跳过。")
                continue
            if tools:
                active.append(server)
            if only is None:
                print(f"[MCP] {server.name} 已连接，发现 {len(tools)} 个工具。")
        yield active


class MCPPool(AsyncExitStack):
    """同一终端会话复用连接。首次请求某个服务时才读取配置并连接。"""

    def __init__(self):
        super().__init__()
        self.servers = {}
        self.lock = asyncio.Lock()

    async def get(self, service):
        async with self.lock:
            if service not in self.servers:
                servers = await self.enter_async_context(open_mcp_servers(only=service))
                if not servers:
                    return None
                self.servers[service] = servers[0]
            return self.servers[service]
