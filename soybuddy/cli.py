"""启动参数、本机与局域网监听，以及退出时的任务清理。"""
import argparse
import asyncio
import socket
import sys
import webbrowser
from contextlib import ExitStack

import uvicorn

from soybuddy import paths
from soybuddy.agent import runtime as bot
from soybuddy.web.lan_access import lan_address
from soybuddy.web.server import Web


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
    if paths.WORKSPACE.is_symlink():
        parser.error("默认工作目录不能为符号链接。")
    paths.WORKSPACE.mkdir(exist_ok=True)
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
