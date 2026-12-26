"""把 Word、Excel、PowerPoint 和 PDF 转成纯文本，供 @附件 和 read 工具使用。"""

import subprocess
import zipfile
from pathlib import Path
from xml.etree import ElementTree

MAX_DOCUMENT = 20_000_000
MAX_ROWS = 500
MAX_PAGES = 50
OLE_HEADER = bytes.fromhex("D0 CF 11 E0 A1 B1 1A E1")


def is_document(file: Path) -> bool:
    return file.suffix.lower() in SUPPORTED


def _docx(file: Path) -> str:
    """按段落顺序拼接文本，表格单元格里的段落也会被收进来。"""
    with zipfile.ZipFile(file) as archive:
        root = ElementTree.fromstring(archive.read("word/document.xml"))
    # Strict 和 Transitional 两种 OOXML 的命名空间不同。
    ns = root.tag.rpartition("}")[0] + "}"
    lines = []
    for paragraph in root.iter(f"{ns}p"):
        parts = []
        for node in paragraph.iter():
            if node.tag == f"{ns}t" and node.text:
                parts.append(node.text)
            elif node.tag == f"{ns}tab":
                parts.append("\t")
            elif node.tag in (f"{ns}br", f"{ns}cr"):
                parts.append("\n")
        text = "".join(parts).strip()
        if text:
            lines.append(text)
    return "\n".join(lines)


def _office(file: Path) -> str:
    """旧版 Word 和 PowerPoint 按内容识别格式，保留表格行、列和幻灯片分隔。"""
    try:
        from office_oxide import Document, ParseOptions
    except ImportError as error:
        # 升级前的 macOS 环境也能直接读 .doc，不依赖模型调用 bash。
        if file.suffix.lower() in (".doc", ".dot") and Path("/usr/bin/textutil").is_file():
            result = subprocess.run(
                ["/usr/bin/textutil", "-format", "doc", "-convert", "txt", "-encoding", "UTF-8",
                 "-stdout", "--", str(file.resolve())],
                stdin=subprocess.DEVNULL, capture_output=True, timeout=20, check=True,
            )
            return result.stdout.decode("utf-8")
        raise ValueError("读取此 Office 格式需要安装 office-oxide，请更新 requirements.txt 中的依赖。") from error
    with Document.open(file, options=ParseOptions(strict=True)) as doc:
        return doc.to_markdown()


def _sheet(title, values):
    rows = []
    for index, row in enumerate(values):
        if index >= MAX_ROWS:
            rows.append(f"[仅显示前 {MAX_ROWS} 行]")
            break
        cells = ["" if value is None else str(value) for value in row]
        while cells and not cells[-1]:
            cells.pop()
        if cells:
            rows.append(" | ".join(cells))
    return f"## 工作表 {title}\n" + ("\n".join(rows) or "（空表）")


def _binary_excel(file: Path) -> str:
    try:
        from python_calamine import CalamineWorkbook, SheetTypeEnum
    except ImportError as error:
        raise ValueError("读取二进制 Excel 需要安装 python-calamine，请更新 requirements.txt 中的依赖。") from error
    with file.open("rb") as stream, CalamineWorkbook.from_filelike(stream) as book:
        return "\n\n".join(
            _sheet(sheet.name, book.get_sheet_by_name(sheet.name).iter_rows())
            for sheet in book.sheets_metadata if sheet.typ == SheetTypeEnum.WorkSheet
        )


def _xlsx(file: Path) -> str:
    try:
        from openpyxl import load_workbook
    except ImportError as error:
        raise ValueError("解析 Excel 需要安装 openpyxl。") from error
    book = load_workbook(file, read_only=True, data_only=True)
    try:
        return "\n\n".join(_sheet(sheet.title, sheet.iter_rows(values_only=True)) for sheet in book.worksheets)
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


# read 和 @附件 共用一份格式表。宏、模板、放映文件仅提取文字。
_FORMATS = {
    **dict.fromkeys((".doc", ".dot"), ("Word", _office)),
    **dict.fromkeys((".docx", ".docm", ".dotx", ".dotm"), ("Word", _docx)),
    **dict.fromkeys((".xls", ".xlt", ".xlsb"), ("Excel", _binary_excel)),
    **dict.fromkeys((".xlsx", ".xlsm", ".xltx", ".xltm"), ("Excel", _xlsx)),
    **dict.fromkeys((".ppt", ".pot", ".pps", ".ppsx", ".ppsm", ".potx", ".potm"), ("PowerPoint", _office)),
    **dict.fromkeys((".pptx", ".pptm"), ("PowerPoint", _pptx)),
    ".pdf": ("PDF", _pdf),
}
SUPPORTED = {suffix: kind for suffix, (kind, _) in _FORMATS.items()}


def extract_text(file: Path) -> str:
    """返回可直接展示的纯文本，失败时抛出带中文说明的 ValueError。"""
    if not file.is_file():
        raise ValueError("请指定一个存在的文件。")
    if file.stat().st_size > MAX_DOCUMENT:
        raise ValueError("文件超过 20 MB，请先精简。")
    suffix = file.suffix.lower()
    if suffix not in _FORMATS:
        raise ValueError("不支持的文档格式。")
    kind, parser = _FORMATS[suffix]
    try:
        # 有些旧文件仅被改了扩展名，实际仍是 Office 97–2003 二进制文件。
        if parser in (_docx, _xlsx, _pptx):
            with file.open("rb") as stream:
                if stream.read(len(OLE_HEADER)) == OLE_HEADER:
                    parser = _binary_excel if kind == "Excel" else _office
        text = parser(file)
    except ValueError:
        raise
    except Exception as error:
        # 解析库的异常类型繁杂，统一转成可展示的提示。
        raise ValueError(f"无法解析 {kind} 文件（{suffix}），请检查文件是否损坏、加密或扩展名有误。") from error
    return text.strip() or f"（{kind} 文件中没有可提取的文字）"
