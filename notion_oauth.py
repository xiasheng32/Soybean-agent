"""Notion 官方 MCP OAuth。授权码仅经回环地址返回，凭据保存在系统钥匙串。"""

import asyncio
import secrets
import sys
import time
import webbrowser
from contextlib import asynccontextmanager
from urllib.parse import parse_qs, urlsplit

import keyring
from mcp.client.auth import AuthorizationCodeResult, OAuthClientProvider
from mcp.shared.auth import OAuthClientInformationFull, OAuthClientMetadata, OAuthToken
from pydantic import BaseModel


NOTION_URL = "https://mcp.notion.com/mcp"
PORT = 48731
REDIRECT = f"http://127.0.0.1:{PORT}/callback"
SERVICE = "soyAgent.notion.mcp"


def mcp_notice(message):
    print(f"[MCP] {message}", file=sys.stderr)


class NotionStore(BaseModel):
    client: OAuthClientInformationFull | None = None
    tokens: OAuthToken | None = None
    expires_at: float | None = None

    @classmethod
    def load(cls):
        saved = keyring.get_password(SERVICE, "oauth")
        return cls.model_validate_json(saved) if saved else cls()

    def save(self):
        keyring.set_password(SERVICE, "oauth", self.model_dump_json())

    async def get_client_info(self):
        return self.client

    async def set_client_info(self, client_info):
        self.client = client_info
        self.tokens = None
        self.save()

    async def get_tokens(self):
        return self.tokens

    async def set_tokens(self, tokens):
        self.tokens = tokens
        self.expires_at = time.time() + tokens.expires_in - 30 if tokens.expires_in is not None else None
        self.save()


class BrowserLogin:
    def __init__(self):
        self.result = asyncio.get_running_loop().create_future()
        self.state = None

    async def redirect(self, url):
        self.state = parse_qs(urlsplit(url).query)["state"][0]
        print("请在浏览器中选择 Notion 工作区并授权 Soybean agent。", file=sys.stderr, flush=True)
        if not await asyncio.to_thread(webbrowser.open, url):
            raise RuntimeError("无法打开默认浏览器")

    async def callback(self):
        return await asyncio.wait_for(self.result, timeout=600)

    async def receive(self, reader, writer):
        status, message = "400 Bad Request", "授权请求无效，请返回终端重试。"
        try:
            raw = await asyncio.wait_for(reader.readuntil(b"\r\n\r\n"), timeout=5)
            method, target, _ = raw.split(b"\r\n", 1)[0].decode("ascii").split()
            parsed = urlsplit(target)
            args = parse_qs(parsed.query)
            state = args.get("state", [""])[0]
            if (method == "GET" and parsed.path == "/callback" and self.state
                    and secrets.compare_digest(state, self.state) and not self.result.done()):
                if "error" in args:
                    self.result.set_exception(PermissionError("Notion 授权未获批准"))
                    message = "未授权。可以关闭此页面。"
                elif args.get("code"):
                    self.result.set_result(AuthorizationCodeResult(
                        code=args["code"][0], state=state, iss=args.get("iss", [None])[0]
                    ))
                    status, message = "200 OK", "已收到 Notion 授权回调。请关闭此页并在终端查看结果。"
            writer.write((
                f"HTTP/1.1 {status}\r\nContent-Type: text/plain; charset=utf-8\r\n"
                f"Cache-Control: no-store\r\nConnection: close\r\n\r\n{message}"
            ).encode())
            await writer.drain()
        except (ValueError, TimeoutError, asyncio.IncompleteReadError, asyncio.LimitOverrunError, OSError):
            pass
        finally:
            writer.close()


@asynccontextmanager
async def notion_auth(login=False):
    store = NotionStore.load()
    if not login and not store.tokens:
        mcp_notice("请运行 python bot02.py --login-notion 授权 Notion。")
        yield None
        return

    browser = BrowserLogin() if login else None
    if login:
        store.tokens = None
    provider = OAuthClientProvider(
        server_url=NOTION_URL,
        client_metadata=OAuthClientMetadata(
            client_name="soyAgent", redirect_uris=[REDIRECT], token_endpoint_auth_method="none"
        ),
        storage=store,
        redirect_handler=browser.redirect if browser else None,
        callback_handler=browser.callback if browser else None,
    )
    if browser:
        async with await asyncio.start_server(browser.receive, "127.0.0.1", PORT):
            yield provider
    else:
        # SDK 从存储恢复凭据时，需要同时恢复过期时间才能跨进程刷新。
        provider.context.token_expiry_time = store.expires_at
        yield provider
