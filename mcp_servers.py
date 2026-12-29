"""按需连接 MCP 服务。"""

import asyncio
import json
import logging
import os
import tempfile
from contextlib import AsyncExitStack, asynccontextmanager

from agents.mcp import MCPServerManager, MCPServerStreamableHttp, create_static_tool_filter

if __package__:
    from .mcp_catalog import ALLOWED_TOOLS
    from .provider_settings import VARIABLES
else:
    from mcp_catalog import ALLOWED_TOOLS
    from provider_settings import VARIABLES

SERVICE_NAMES = {"exa": "Exa", "tavily": "Tavily", "anysearch": "AnySearch"}
# 固定远程 MCP 地址，不接受前端传入的密钥接收地址。
SEARCH_SERVICES = {
    "exa": "https://mcp.exa.ai/mcp",
    "tavily": "https://mcp.tavily.com/mcp/",
    "anysearch": "https://api.anysearch.com/mcp",
}


def needs_key(service):
    return service in SEARCH_SERVICES and service not in ("exa", "anysearch") and not os.getenv(VARIABLES[service])


class MCPSettings:
    """仅保存搜索服务名。None 表示不联网，局域网跟随本机选择。"""

    def __init__(self, path=None):
        self.path = path
        self.search = "exa"
        if path is None:
            return
        try:
            saved = json.loads(path.read_text(encoding="utf-8"))
            if not isinstance(saved, dict) or saved.get("search", "") not in (*SEARCH_SERVICES, None, "baidu"):
                raise ValueError()
            service = saved["search"]
            legacy = saved.get("tools", {})
            if not isinstance(legacy, dict):
                raise ValueError()
            # 升级不能静默重新开放被明确禁用的工具。重新选定服务后才采用新版权限。
            self.search = service if service in ALLOWED_TOOLS and all(
                legacy.get(name, True) is True for name in ALLOWED_TOOLS[service]) else None
        except FileNotFoundError:
            pass
        except (OSError, ValueError, RecursionError):
            self.search = None
            logging.warning("无法读取联网设置，已暂停联网。请在插件中重新选择服务。")

    def enabled(self, service):
        return service in SEARCH_SERVICES and self.search == service and not needs_key(service)

    def tool_enabled(self, service, name):
        return self.enabled(service) and name in ALLOWED_TOOLS[service]

    def filter_groups(self, groups):
        return {group: (service, names) for group, (service, names) in groups.items()
                if not service or self.enabled(service)}

    def select(self, service):
        if service is not None and (not isinstance(service, str) or service not in SEARCH_SERVICES):
            raise ValueError("请选择有效的联网服务。")
        if needs_key(service):
            raise ValueError(f"请先保存 {SERVICE_NAMES[service]} API Key。")
        if self.path is not None:
            self.path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
            with tempfile.NamedTemporaryFile(mode="w", dir=self.path.parent, delete_on_close=False,
                                             encoding="utf-8") as out:
                json.dump(dict(search=service), out)
                out.close()
                os.replace(out.name, self.path)
        self.search = service


def configuration_status(service):
    """查看配置时不连接服务，不返回密钥、令牌或异常内容。"""
    if service in SEARCH_SERVICES:
        if os.getenv(VARIABLES[service]):
            return "configured"
        return "unconfigured" if needs_key(service) else "optional"

    return "unknown"


def server_config(service):
    if service in SEARCH_SERVICES:
        key = os.getenv(VARIABLES[service])
        if service == "exa":
            tools = ",".join(ALLOWED_TOOLS[service])
            return SEARCH_SERVICES[service] + "?tools=" + tools, {"x-api-key": key} if key else {}
        if service == "anysearch":
            headers = {"X-Anysearch-Client": "mcp/1.0.0"}
            if key:
                headers["Authorization"] = "Bearer " + key
            return SEARCH_SERVICES[service], headers
        if not key:
            raise ValueError("请先配置搜索服务的 API Key。")
        return SEARCH_SERVICES[service], {"Authorization": "Bearer " + key}
    raise ValueError("未知服务")


def tool_error(context, error):
    # 连接异常可能含凭据，不向模型返回异常原文。
    return f"MCP 调用失败（{type(error).__name__}），请检查网络、参数或权限。"


@asynccontextmanager
async def open_mcp_servers(*, only):
    logging.getLogger("mcp.client.streamable_http").setLevel(logging.CRITICAL)
    timeout = 30
    servers = []
    async with AsyncExitStack() as stack:
        for service, allowed in ALLOWED_TOOLS.items():
            if service != only:
                continue
            if needs_key(service):
                continue
            url, headers = server_config(service)
            servers.append(MCPServerStreamableHttp(
                name=SERVICE_NAMES[service],
                params={"url": url, "headers": headers, "timeout": 15},
                client_session_timeout_seconds=timeout,
                cache_tools_list=True,
                tool_filter=create_static_tool_filter(allowed_tool_names=list(allowed)),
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

    def __init__(self, settings=None):
        super().__init__()
        self.settings = settings or MCPSettings()
        self.servers = {}
        self.lock = asyncio.Lock()

    async def get(self, service):
        async with self.lock:
            if not self.settings.enabled(service):
                return None
            if service not in self.servers:
                servers = await self.enter_async_context(open_mcp_servers(only=service))
                if not servers:
                    return None
                self.servers[service] = servers[0]
            return self.servers[service] if self.settings.enabled(service) else None
