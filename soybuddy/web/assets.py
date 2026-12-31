"""只分发白名单中的网页资源，按文件元数据和编码缓存响应。"""
import gzip
from functools import lru_cache

from starlette.responses import Response

from soybuddy.paths import UI

MODULES = (
    "shared/ui.js", "shared/api.js", "shared/glass.js",
    "home/home.js", "home/solar.js",
    "composer/model.js", "composer/completions.js",
    "composer/clarification.js", "composer/tasks.js",
    "chat/activity.js", "chat/attachments.js", "chat/citations.js", "chat/code.js", "chat/data-table.js",
    "chat/markdown.js", "chat/user-message.js", "chat/math.js", "chat/plans.js", "chat/scroll.js",
    "panels/library.js", "panels/settings.js", "panels/toolbox.js", "panels/resize.js",
)
STYLES = (
    "base", "sidebar", "plugins", "layout", "home",
    "composer", "pickers", "tasks", "messages", "plans",
    "activity", "markdown", "dialogs", "responsive",
)
FILES = {
    "/": ("web.html", "text/html"),
    **{"/" + name: (name, "text/javascript") for name in MODULES},
    # 兼容升级前已经打开的页面和此前的模块地址。
    **{"/" + name.rsplit("/", 1)[-1]: (name, "text/javascript") for name in MODULES},
    "/web.js": ("web.js", "text/javascript"),
    **{f"/assets/{name}.svg": (f"vendor/brands/{name}.svg", "image/svg+xml")
       for name in ("deepseek", "ling", "exa", "tavily")},
    "/assets/anysearch.ico": ("vendor/brands/anysearch.ico", "image/x-icon"),
    "/assets/soybean.png": ("../docs/assets/soybean.png", "image/png"),
    "/assets/soybean-32.png": ("../docs/assets/soybean-32.png", "image/png"),
    "/assets/soybean-wave.png": ("../docs/assets/soybean-wave.png", "image/apng"),
    "/assets/JetBrainsMono.woff2": ("../docs/assets/JetBrainsMono.woff2", "font/woff2"),
    "/assets/NotoSansSC.woff2": ("vendor/NotoSansSC.woff2", "font/woff2"),
    "/assets/NotoSansSC-Latin.woff2": ("vendor/NotoSansSC-Latin.woff2", "font/woff2"),
    "/assets/field-050.webp": ("../docs/assets/field-050.webp", "image/webp"),
    "/assets/palette.css": ("../docs/assets/palette.css", "text/css"),
    "/glass.css": ("styles/glass.css", "text/css"),
    "/verify.js": ("verify.js", "text/javascript"),
    "/pet.js": ("../docs/assets/pet.js", "text/javascript"),
    "/markdown-it.js": ("vendor/markdown-it.min.js", "text/javascript"),
    "/highlight.js": ("vendor/highlight.min.js", "text/javascript"),
    "/katex.js": ("vendor/katex.min.js", "text/javascript"),
}
PAGE_CSP = (
    "default-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; "
    "frame-ancestors 'none'; frame-src 'none'; img-src 'self' data: blob:; "
    "connect-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'"
)


@lru_cache(maxsize=96)
def static_content(files, revision, compress):
    """静态白名单内的文件按修改时间缓存，代码更新后无需重启。"""
    content = b"\n".join(file.read_bytes() for file in files)
    return gzip.compress(content, compresslevel=4, mtime=0) if compress else content


def static_page(request):
    path = request.url.path
    if path == "/chat.css":
        # 多个样式源文件合并成一次传输，不需要前端构建步骤。
        files = tuple(UI / "styles" / (name + ".css") for name in STYLES)
        mime = "text/css"
    elif path in FILES:
        name, mime = FILES[path]
        files = (UI / name,)
    else:
        return Response(status_code=404)
    try:
        stats = [file.stat() for file in files]
    except FileNotFoundError:
        return Response(status_code=404)
    revision = ".".join(f"{stat.st_mtime_ns:x}-{stat.st_size:x}" for stat in stats)
    compress = False
    headers = {"Content-Security-Policy": PAGE_CSP, "Cache-Control": "no-cache"}
    if mime.startswith("text/") and sum(stat.st_size for stat in stats) > 1024:
        headers["Vary"] = "Accept-Encoding"
        compress = "gzip" in (value.strip() for value in request.headers.get("accept-encoding", "").split(","))
        if compress:
            headers["Content-Encoding"] = "gzip"
    headers["ETag"] = f'"{revision}-{int(compress)}"'
    if request.headers.get("if-none-match") == headers["ETag"]:
        return Response(status_code=304, headers=headers)
    return Response(static_content(files, revision, compress), media_type=mime, headers=headers)
