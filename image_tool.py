"""仅在需要图文回答时，展示本轮附图或公开资料中的已有图片。"""
import asyncio
import base64
import ipaddress
import re
import socket
from html import unescape
from io import BytesIO
from urllib.parse import quote, unquote

import httpx
from agents import function_tool
from PIL import Image, ImageChops, ImageStat
from pydantic import BaseModel

if __package__:
    from .vision import encode_image
else:
    from vision import encode_image


# 部分本机网络会给媒体域名返回代理的虚拟地址。只对明确的公共图床接受该网段。
PROXY_RANGE = ipaddress.ip_network("198.18.0.0/15")
MEDIA_HOSTS = frozenset({
    "upload.wikimedia.org", "static.wikia.nocookie.net", "images.unsplash.com",
    "images.pexels.com", "cdn.pixabay.com", "i.imgur.com", "i.pinimg.com",
    "img.moegirl.org.cn", "image.baidu.com", "imgsrc.baidu.com", "i0.hdslb.com",
    "i1.hdslb.com", "i2.hdslb.com", "pbs.twimg.com", "raw.githubusercontent.com",
})
MAX_WEB_IMAGES = 4
WIKI_PAGE = re.compile(
    r"https://(commons\.wikimedia\.org|[a-z0-9-]+\.fandom\.com|[a-z0-9-]+(?:\.m)?\.wikipedia\.org)"
    r"/(?:wiki|zh(?:-[a-z]+)?)/([^?#]+)(?:\?.*)?"
)
FILE_TITLE = re.compile(r"(?:File:|Image:|文件:|檔案:|档案:|图像:|圖像:|Special:(?:FilePath|Redirect/file)/)(.+)", re.I)


class ImageUnavailable(ValueError):
    """仅放可以直接展示给用户的简短说明。"""


def normalize_link(url):
    url = unescape(url.replace(r"\/", "/").replace(r"\u0026", "&"))
    url, _, fragment = url.partition("#")
    # 维基媒体查看器把选中的图片放在片段里。丢掉它会让同一词条的多张图都指向主图。
    if fragment.startswith("/media/") and (page := WIKI_PAGE.fullmatch(url)):
        name = fragment.removeprefix("/media/")
        if FILE_TITLE.fullmatch(unquote(name)):
            url = f"https://{page[1]}/wiki/{name}"
    return url.rstrip(".,;，。；、")


def image_links(text):
    # 兼容 Markdown 链接、网页实体、JSON 转义和命令输出的制表符分隔表。
    text = text.replace(r"\/", "/").replace(r"\u0026", "&")
    candidates = re.findall(r"""https://(?:[^\s<>"'\\()\[\]（）【】「」『』，。；、]|\([^\s<>()]*\))+""", text)
    return {normalize_link(url) for url in candidates if len(url) <= 2048}


class Picture(BaseModel):
    source: str
    caption: str


def clean_image(raw):
    with Image.open(BytesIO(raw), formats=("JPEG", "PNG", "GIF", "WEBP")) as source:
        if source.width * source.height > 20_000_000:
            raise ValueError()
        return encode_image(source, jpeg=source.format == 'JPEG')


async def image_target(url):
    if (url.scheme != "https" or url.userinfo or url.port or not url.host or "%" in url.host
            or len(str(url)) > 2048):
        raise ImageUnavailable("只支持标准 HTTPS 图片地址")
    addresses = await asyncio.get_running_loop().getaddrinfo(url.host, 443, type=socket.SOCK_STREAM)
    ips = [ipaddress.ip_address(item[4][0]) for item in addresses]
    if not ips or not all((ip.is_global and not ip.is_multicast)
                          or (url.host in MEDIA_HOSTS and ip in PROXY_RANGE) for ip in ips):
        raise ImageUnavailable("图源未解析到可用的公网地址")
    host = url.raw_host.decode()
    # 连接固定到校验过的 IP，TLS 仍验证原域名。每次跳转都要重新校验。
    return url.copy_with(host=str(ips[0])), dict(headers={"Host": host}, extensions={"sni_hostname": host})


async def public_image(client, source):
    url = httpx.URL(source)
    for _ in range(4):
        target, options = await image_target(url)
        async with client.stream("GET", target, **options) as response:
            if response.has_redirect_location:
                url = url.join(response.headers["location"])
                continue
            response.raise_for_status()
            if not response.headers.get("content-type", "").lower().startswith("image/"):
                raise ImageUnavailable("链接返回的不是图片，请改用图片直链")
            if response.headers.get("content-encoding", "identity").lower() != "identity":
                raise ImageUnavailable("图源的压缩格式不受支持")
            raw = bytearray()
            async for chunk in response.aiter_bytes():
                if len(raw) + len(chunk) > 8 * 1024**2:
                    raise ImageUnavailable("图片超过 8 MB")
                raw.extend(chunk)
        return await asyncio.to_thread(clean_image, raw)
    raise ImageUnavailable("图源跳转次数过多")


async def wiki_file(client, host, name):
    # File 页面是 HTML，通过站点的公开 MediaWiki 接口查找对应图片。
    if "|" in name or len(name) > 255:
        raise ImageUnavailable("文件名无效")
    endpoint = "/api.php" if host.endswith(".fandom.com") else "/w/api.php"
    response = await client.get("https://" + host + endpoint, params=dict(
        action="query", format="json", formatversion=2, redirects=1, prop="imageinfo",
        iiprop="url", iiurlwidth=960, titles="File:" + name))
    response.raise_for_status()
    info = response.json()["query"]["pages"][0]["imageinfo"][0]
    return info.get("thumburl") or info["url"]


async def image_location(client, source):
    """将明确支持的维基页面解析为图片地址和可供查看的来源页。"""
    if source.startswith("wiki:"):
        title = source[5:].strip()
        host = "zh.wikipedia.org" if re.search(r"[\u3400-\u9fff]", title) else "en.wikipedia.org"
    elif page := WIKI_PAGE.fullmatch(source):
        host = page[1].replace(".m.wikipedia.org", ".wikipedia.org")
        title = unquote(page[2])
        if file := FILE_TITLE.fullmatch(title):
            return await wiki_file(client, host, file[1]), source
        if not host.endswith(".wikipedia.org"):
            raise ImageUnavailable("请使用图片文件页或图片直链")
    else:
        return source, source

    if not title or len(title) > 100 or "|" in title:
        raise ImageUnavailable("词条名无效")
    response = await client.get(f"https://{host}/w/api.php", params=dict(
        action="query", format="json", formatversion=2, redirects=1, prop="pageimages",
        piprop="thumbnail|name", pithumbsize=960, titles=title))
    response.raise_for_status()
    article = response.json()["query"]["pages"][0]
    thumbnail = article["thumbnail"]["source"]
    if not thumbnail.startswith("https://upload.wikimedia.org/wikipedia/commons/"):
        raise ImageUnavailable("未找到共享资源配图")
    return thumbnail, "https://commons.wikimedia.org/wiki/File:" + quote(article["pageimage"])


async def illustration(source):
    async with httpx.AsyncClient(timeout=8, follow_redirects=False, trust_env=False, headers={
            "User-Agent": "SoyBuddy/0.5.0 (https://github.com/xiasheng32/Soybean-agent)",
            "Accept-Encoding": "identity"}) as client:
        source, link = await image_location(client, source)
        mime, raw = await public_image(client, source)
        return dict(name="配图", mime=mime, data=raw), link


def failure_reason(exc):
    if isinstance(exc, ImageUnavailable):
        return str(exc)
    if isinstance(exc, httpx.HTTPStatusError):
        code = exc.response.status_code
        return f"图源拒绝访问（{code}）" if code in (401, 403) else f"图源返回 HTTP {code}"
    if isinstance(exc, (TimeoutError, httpx.TimeoutException)):
        return "图片加载超时"
    if isinstance(exc, (KeyError, IndexError)):
        return "未找到可展示的配图"
    if isinstance(exc, (httpx.RequestError, socket.gaierror)):
        return "无法连接图源"
    return "图片无效或格式不受支持"


def image_sample(data):
    # 原图和不同宽度、压缩质量的缩略图可能有不同网址和字节内容。
    with Image.open(BytesIO(data)) as image:
        return image.width / image.height, image.resize((32, 32), Image.Resampling.BOX).convert("RGB")


def same_picture(a, b):
    ratio, sample = a
    other_ratio, other = b
    if abs(ratio / other_ratio - 1) > 0.01:
        return False
    difference = ImageChops.difference(sample, other)
    return max(ImageStat.Stat(difference).mean) <= 2


def image_tool(emit, *, save, references, uploads, allow_web, links, user_links=(), read_images=None):
    # 工具随问题创建。失败的地址也不重复下载，只有已展示的网络图片占名额。
    attempted = set()
    shown = {}

    async def resolve(source):
        if re.fullmatch(r"[1-8]", source):
            index = int(source) - 1
            if index < len(uploads):
                return {"id": uploads[index]}, "", None
            if index >= len(references):
                raise ImageUnavailable("附图序号超出范围")
            head, data = references[index].split(",", 1)
            return dict(name="附图", mime=head.split(";")[0][5:], data=base64.b64decode(data, validate=True)), "", None
        # 仅复用本轮 read 已经返回的图像，展示工具自己从不访问本机路径。
        if read_images and source in read_images:
            head, data = read_images[source].split(",", 1)
            return dict(name="配图", mime=head.split(";")[0][5:], data=base64.b64decode(data, validate=True)), "", None
        if not allow_web():
            raise ImageUnavailable("本轮未开启联网")
        if not (source.startswith("wiki:") or source in links or source in user_links):
            raise ImageUnavailable("该图片地址未出现在本轮资料中")
        if source in attempted or source in shown or len(shown) >= MAX_WEB_IMAGES:
            return None
        attempted.add(source)
        item, link = await asyncio.wait_for(illustration(source), 15)
        return item, link, await asyncio.to_thread(image_sample, item["data"])

    @function_tool
    async def show_images(images: list[Picture]) -> str:
        """展示已有图片。source 用附图序号、wiki:词条名、本轮 HTTPS 图片直链、维基百科词条或 File: 文件页。每张 caption 简述图片内容。网络图片按相关性选 1–4 张，无需凑数。"""
        if allow_web() and all(i.source.strip().startswith(("https://", "wiki:")) for i in images):
            images = images[:MAX_WEB_IMAGES]
        elif not 1 <= len(images) <= 4:
            return "操作失败：请提供 1–4 张图片。"
        if any(not i.caption.strip() or len(i.caption) > 240 for i in images):
            return "操作失败：请提供 1–4 张图片，每张配 1–240 字的图注。"
        sources = [i.source.strip() for i in images]
        sources = [normalize_link(s) if s.startswith("https://") else s for s in sources]
        results = await asyncio.gather(*(resolve(s) for s in sources), return_exceptions=True)
        valid, errors, unavailable = [], [], []
        for n, (picture, source, result) in enumerate(zip(images, sources, results), 1):
            if result is None:
                continue
            caption = picture.caption.strip()
            if isinstance(result, Exception):
                # 搜索结果中失效、受限或无法解析的候选直接跳过。用户指定的链接仍给出具体原因。
                if source in attempted and source not in user_links:
                    continue
                reason = failure_reason(result)
                errors.append(f"第{n}张{reason}")
                if (source in user_links and isinstance(result, httpx.HTTPStatusError)
                        and result.response.status_code in (401, 403)):
                    unavailable.append(dict(caption=caption, reason=reason, link=source))
                continue
            item, link, sample = result
            if link:
                if (len(shown) >= MAX_WEB_IMAGES or link in shown
                        or any(same_picture(sample, past) for past in shown.values())):
                    continue
                shown[link] = sample
            valid.append((caption, item, link))

        if valid or unavailable:
            if not save:
                return "操作失败：当前会话无法保存图片。"
            ids = save([item for _, item, _ in valid]) if valid else []
            items = [dict(id=image_id, caption=caption, link=link)
                     for image_id, (caption, _, link) in zip(ids, valid)]
            block = dict(type="gallery", items=items)
            if unavailable:
                block["unavailable"] = unavailable
            emit(block)

        note = "，".join(errors) + "。" if errors else ""
        if unavailable:
            note += "界面已附受限图片的来源链接。"
        if valid:
            return "已展示：" + "、".join(c for c, _, _ in valid) + "。" + note + "正文补充说明即可，不要补搜或重复展示。"
        if errors:
            return "操作失败：" + note + "请简短说明，不要重复尝试。"
        if shown:
            return f"本轮已展示 {len(shown)} 张网络图片，没有新增图片。请直接回答，不要补搜。"
        return "没有找到可展示的相关图片。请直接向用户说明，不要补搜、重试或执行命令下载。"

    return show_images
