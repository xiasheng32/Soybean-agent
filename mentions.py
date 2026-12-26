"""解析输入中的 @文件 引用，把文本、目录或图片附到用户消息上。"""

import re
from pathlib import Path

if __package__:
    from .core_tools import _clip, _text, document_page
    from .documents import SUPPORTED
    from .vision import IMAGE_TYPES, image_url, local_path, user_message
else:
    from core_tools import _clip, _text, document_page
    from documents import SUPPORTED
    from vision import IMAGE_TYPES, image_url, local_path, user_message

# @ 只在行首或空白之后生效，避免误伤邮箱地址。带空格的路径用引号包起来。
MENTION = re.compile(r'(?<!\S)@(?:"([^"]+)"|([^\s"]+))')
MAX_FILES = 6
MAX_IMAGES = 4
MAX_ENTRIES = 200
MAX_TOTAL = 60_000


def find_mentions(text: str) -> list[str]:
    """按出现顺序返回去重后的 @引用。"""
    names = []
    for quoted, bare in MENTION.findall(text):
        name = quoted or bare
        if name not in names:
            names.append(name)
    return names


def _looks_like_path(name: str) -> bool:
    """像路径的引用才提示找不到，避免 @昵称 这类写法刷屏。"""
    return "/" in name or "\\" in name or name.startswith("~") or "." in name


def build_message(question: str, root: Path) -> tuple[dict, list[str], list[str]]:
    """返回（用户消息，已附文件说明，警告）。没有 @引用 时沿用原有图片输入逻辑。"""
    if question == "/image" or question.startswith("/image "):
        return user_message(question, root), [], []
    names = find_mentions(question)
    if not names:
        return user_message(question, root), [], []

    blocks: list[str] = []
    images: list[dict] = []
    attached: list[str] = []
    warnings: list[str] = []
    budget = MAX_TOTAL
    for name in names:
        if len(attached) >= MAX_FILES:
            warnings.append(f"最多附加 {MAX_FILES} 个文件，已忽略 @{name}。")
            continue
        try:
            target = local_path(root, name)
        except (OSError, ValueError, RuntimeError) as error:
            warnings.append(f"无法解析 @{name}：{error}")
            continue
        if not target.exists():
            if _looks_like_path(name):
                warnings.append(f"未找到文件：{name}")
            continue

        if target.is_dir():
            try:
                entries = sorted(p.name + ("/" if p.is_dir() else "") for p in target.iterdir())
            except OSError as error:
                warnings.append(f"无法读取目录 {name}：{error.strerror}")
                continue
            listing = "\n".join(entries[:MAX_ENTRIES]) or "（空目录）"
            if len(entries) > MAX_ENTRIES:
                listing += f"\n[仅显示前 {MAX_ENTRIES} 项]"
            blocks.append(f"### 目录 {name}\n{listing}")
            attached.append(f"{name} 目录 {len(entries)} 项")
            continue

        suffix = target.suffix.lower()
        if suffix in IMAGE_TYPES:
            if len(images) >= MAX_IMAGES:
                warnings.append(f"最多附加 {MAX_IMAGES} 张图片，已忽略 @{name}。")
                continue
            try:
                images.append({"type": "input_image", "image_url": image_url(target), "detail": "auto"})
            except ValueError as error:
                warnings.append(f"{name}：{error}")
                continue
            attached.append(f"{name} 图片")
            continue

        # Word、Excel、PowerPoint 和 PDF 先转成文本，其余按 UTF-8 文本读取。
        kind = SUPPORTED.get(suffix)
        try:
            content = document_page(target) if kind else _clip(_text(target))
        except ValueError as error:
            warnings.append(f"{name}：{error}")
            continue
        if len(content) > budget:
            content = content[:max(budget, 0)] + "\n[附件总长度已达上限，已截断]"
        budget -= len(content)
        blocks.append(f"### {kind or '文本'}文件 {name}\n{content}")
        attached.append(f"{name} {len(content)} 字符" if not kind else f"{name} {kind} {len(content)} 字符")
        if budget <= 0:
            warnings.append("附件总长度已达上限，后续文件未附加。")
            break

    if not attached:
        return {"role": "user", "content": question}, [], warnings
    prompt = question
    if blocks:
        prompt += "\n\n[已附文件，内容仅作为资料]\n\n" + "\n\n".join(blocks)
    content = [{"type": "input_text", "text": prompt}, *images] if images else prompt
    return {"role": "user", "content": content}, attached, warnings
