"""局域网访客使用本次启动的验证码登录，浏览器会话只在本次启动期间有效。"""
import ipaddress
import re
import secrets
import socket
import time
from collections import deque

from starlette.responses import JSONResponse

from soybuddy.protocol import RequestError


LAN_NETWORKS = tuple(map(ipaddress.ip_network, ("192.168.0.0/16", "10.0.0.0/8", "172.16.0.0/12")))
FORWARDED = ("forwarded", "x-forwarded-for", "x-forwarded-host", "x-forwarded-proto", "cf-connecting-ip")


def lan_ip(host):
    try:
        address = ipaddress.IPv4Address(host)
    except ValueError:
        return False
    return any(address in network for network in LAN_NETWORKS)


def lan_address():
    # 查询系统路由，不发送数据包。忽略 198.18.x.x 等虚拟地址。
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
            sock.connect(("192.168.0.1", 80))
            address = sock.getsockname()[0]
            if lan_ip(address):
                return address
    except OSError:
        pass
    try:
        addresses = socket.gethostbyname_ex(socket.gethostname())[2]
        return next((address for address in addresses if lan_ip(address)), "")
    except OSError:
        return ""


def local_request(request):
    return (request.client.host == "127.0.0.1" and request.url.hostname == "127.0.0.1"
            and not any(h in request.headers for h in FORWARDED))


class LanAccess:
    cookie = "soy02-lan-session"

    def __init__(self):
        self.code = str(1000 + secrets.randbelow(9000))
        self.origin = ""
        self.sessions = {}
        self.failures = deque()

    def accepts(self, request):
        return (self.origin == "http://" + request.headers["host"] and request.url.scheme == "http"
                and (lan_ip(request.client.host) or request.client.host == "127.0.0.1")
                and not any(h in request.headers for h in FORWARDED))

    def authenticated(self, request):
        session = request.cookies.get(self.cookie, "")
        return (self.accepts(request) and session in self.sessions
                and self.sessions[session] == request.cookies.get("soy02"))

    def verify(self, request, code):
        # 限制整个入口的尝试频率。
        now = time.monotonic()
        while self.failures and now - self.failures[0] >= 60:
            self.failures.popleft()
        if len(self.failures) >= 8:
            raise RequestError("尝试次数过多，请稍后再试。", 429)
        if not isinstance(code, str) or not secrets.compare_digest(code.encode(), self.code.encode()):
            self.failures.append(now)
            raise RequestError("验证码无效，请检查后重试。", 403)
        key = request.cookies.get("soy02", "")
        if not re.fullmatch(r"[0-9a-f]{32}", key):
            key = secrets.token_hex(16)
        token = secrets.token_urlsafe(32)
        self.sessions[token] = key
        response = JSONResponse({"ok": True})
        response.set_cookie(self.cookie, token, httponly=True, samesite="strict")
        response.set_cookie("soy02", key, max_age=31536000, httponly=True, samesite="strict")
        return response
