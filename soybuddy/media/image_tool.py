"""只复用本轮用户附图和已读取的本机图片，不根据模型给出的地址取文件。"""
import base64
import re

from agents import function_tool
from pydantic import BaseModel


class Picture(BaseModel):
    source: str
    caption: str


def image_tool(emit, *, save, references, uploads, read_images=None):
    def resolve(source):
        if re.fullmatch(r"[1-9]\d?", source):
            index = int(source) - 1
            if index < len(uploads):
                return {"id": uploads[index]}
            url = references[index] if index < len(references) else None
        else:
            url = read_images.get(source) if read_images else None
        if not url:
            return None
        header, data = url.split(",", 1)
        return dict(name="附图", mime=header[5:].split(";")[0], data=base64.b64decode(data, validate=True))

    @function_tool
    async def show_images(images: list[Picture]) -> str:
        """展示 1–4 张本轮已有图片。source 用从 1 开始的附图序号或本轮 read 已读取的本机图片路径。每张配简短图注。"""
        if not 1 <= len(images) <= 4 or any(not i.caption.strip() or len(i.caption) > 240 for i in images):
            return "操作失败：请提供 1–4 张图片，每张配 1–240 字的图注。"
        pictures, captions, skipped = [], [], []
        for index, image in enumerate(images, 1):
            item = resolve(image.source.strip())
            if item is None:
                skipped.append(str(index))
                continue
            pictures.append(item)
            captions.append(image.caption.strip())
        if not pictures:
            return "操作失败：仅可展示本轮附图或已读取的本机图片。请勿尝试下载网络图片。"
        if not save:
            return "操作失败：当前会话无法保存图片。"
        ids = save(pictures)
        emit(dict(type="gallery", items=[dict(id=i, caption=c) for i, c in zip(ids, captions)]))
        note = "跳过无效的第" + "、".join(skipped) + "张。" if skipped else ""
        return "已展示：" + "、".join(captions) + "。" + note + "请直接补充说明，不要重复展示。"

    return show_images
