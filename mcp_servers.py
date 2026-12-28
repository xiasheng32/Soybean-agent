"""按需连接 MCP 服务。"""

import asyncio
import logging
import os
import time
from contextlib import AsyncExitStack, asynccontextmanager

from agents.mcp import MCPServerManager, MCPServerStreamableHttp, create_static_tool_filter

if __package__:
    from .notion_oauth import NOTION_URL, NotionStore, notion_auth
else:
    from notion_oauth import NOTION_URL, NotionStore, notion_auth

# 白名单同时提供工具面板显示的功能名称。
ALLOWED_TOOLS = {
    "exa": {
        "web_search_exa": "网页搜索",
        "web_fetch_exa": "读取网页",
    },
    "notion": {
        "notion-search": "搜索页面",
        "notion-fetch": "读取页面",
        "notion-create-pages": "新建页面",
        "notion-update-page": "编辑页面",
    },
}
SERVICE_NAMES = {"exa": "Exa", "notion": "Notion"}


def configuration_status(service):
    """查看配置时不连接服务，不返回密钥、令牌或异常内容。"""
    if service == "exa":
        return "configured" if os.getenv("EXA_API_KEY") else "optional"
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
    if service == "notion":
        return NOTION_URL, {}
    raise ValueError("未知服务")


def tool_error(context, error):
    # 连接异常可能含凭据，不向模型返回异常原文。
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
            url, headers = server_config(service)
            auth = None
            if service == "notion":
                try:
                    auth = await stack.enter_async_context(notion_auth(login_notion))
                except Exception as error:
                    print(f"[MCP] Notion 授权初始化失败（{type(error).__name__}）。")
                if auth is None:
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
        yield active


class MCPPool(AsyncExitStack):
    """同一轮对话复用连接。首次请求某个服务时才读取配置并连接。"""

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
