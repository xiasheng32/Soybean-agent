"""把 Word、Excel、PowerPoint 和 PDF 转成纯文本，供 @附件 和 read 工具使用。"""

import zipfile
from pathlib import Path
from xml.etree import ElementTree

MAX_DOCUMENT = 20_000_000
MAX_ROWS = 500
MAX_PAGES = 50
# 只解析 OOXML 压缩包格式，旧版 .doc/.xls/.ppt 是二进制结构，不在支持范围内。
SUPPORTED = {".docx": "Word", ".xlsx": "Excel", ".pptx": "PowerPoint", ".pdf": "PDF"}
WORD_NS = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"


def is_document(file: Path) -> bool:
    return file.suffix.lower() in SUPPORTED


def _docx(file: Path) -> str:
    """按段落顺序拼接文本，表格单元格里的段落也会被收进来。"""
    with zipfile.ZipFile(file) as archive:
        root = ElementTree.fromstring(archive.read("word/document.xml"))
    lines = []
    for paragraph in root.iter(f"{WORD_NS}p"):
        parts = []
        for node in paragraph.iter():
            if node.tag == f"{WORD_NS}t" and node.text:
                parts.append(node.text)
            elif node.tag == f"{WORD_NS}tab":
                parts.append("\t")
            elif node.tag in (f"{WORD_NS}br", f"{WORD_NS}cr"):
                parts.append("\n")
        text = "".join(parts).strip()
        if text:
            lines.append(text)
    return "\n".join(lines)


def _xlsx(file: Path) -> str:
    try:
        from openpyxl import load_workbook
    except ImportError as error:
        raise ValueError("解析 Excel 需要安装 openpyxl。") from error
    book = load_workbook(file, read_only=True, data_only=True)
    try:
        blocks = []
        for sheet in book.worksheets:
            rows = []
            for index, row in enumerate(sheet.iter_rows(values_only=True)):
                if index >= MAX_ROWS:
                    rows.append(f"[仅显示前 {MAX_ROWS} 行]")
                    break
                cells = ["" if value is None else str(value) for value in row]
                while cells and not cells[-1]:
                    cells.pop()
                if cells:
                    rows.append(" | ".join(cells))
            blocks.append(f"## 工作表 {sheet.title}\n" + ("\n".join(rows) or "（空表）"))
        return "\n\n".join(blocks)
    finally:
        book.close()


def _pptx(file: Path) -> str:
    try:
        from pptx import Presentation
    except ImportError as error:
        raise ValueError("解析 PowerPoint 需要安装 python-pptx。") from error
    blocks = []
    for number, slide in enumerate(Presentation(file).slides, 1):
        lines = []
        for shape in slide.shapes:
            if shape.has_text_frame:
                text = "\n".join(paragraph.text for paragraph in shape.text_frame.paragraphs).strip()
                if text:
                    lines.append(text)
            if getattr(shape, "has_table", False):
                for row in shape.table.rows:
                    lines.append(" | ".join(cell.text.strip() for cell in row.cells))
        blocks.append(f"## 第 {number} 页\n" + ("\n".join(lines) or "（无文字）"))
    return "\n\n".join(blocks)


def _pdf(file: Path) -> str:
    try:
        import pdfplumber
    except ImportError as error:
        raise ValueError("解析 PDF 需要安装 pdfplumber。") from error
    pages = []
    with pdfplumber.open(file) as pdf:
        for number, page in enumerate(pdf.pages[:MAX_PAGES], 1):
            text = (page.extract_text() or "").strip()
            pages.append(f"## 第 {number} 页\n{text or '（无文字，可能是扫描件）'}")
    return "\n\n".join(pages)


_PARSERS = {".docx": _docx, ".xlsx": _xlsx, ".pptx": _pptx, ".pdf": _pdf}


def extract_text(file: Path) -> str:
    """返回可直接展示的纯文本，失败时抛出带中文说明的 ValueError。"""
    if not file.is_file():
        raise ValueError("请指定一个存在的文件。")
    if file.stat().st_size > MAX_DOCUMENT:
        raise ValueError("文件超过 20 MB，请先精简。")
    suffix = file.suffix.lower()
    kind = SUPPORTED[suffix]
    try:
        text = _PARSERS[suffix](file)
    except ValueError:
        raise
    except Exception as error:
        # 解析库的异常类型繁杂，统一转成可展示的提示。
        raise ValueError(f"无法解析 {kind} 文件（{type(error).__name__}）。") from error
    return text.strip() or f"（{kind} 文件中没有可提取的文字）"
