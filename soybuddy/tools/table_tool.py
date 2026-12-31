"""按需输出有大小限制的纯文本表格。"""

from agents import function_tool


def table_tool(emit):
    @function_tool
    async def show_table(title: str, columns: list[str], rows: list[list[str]]) -> str:
        """展示适合横向比较的数据表。列名含单位，每行对应所有列，单元格为纯文本。最多 16 列、200 行。"""
        if not title.strip() or len(title) > 100 or not 1 <= len(columns) <= 16 or not 1 <= len(rows) <= 200:
            return "操作失败：表格需要标题（100 字以内）、1–16 列和 1–200 行。"
        if any(not col.strip() or len(col) > 100 for col in columns) or any(len(r) != len(columns) for r in rows):
            return "操作失败：请提供简短列名，确保每行的列数与表头相同。"
        if sum(len(v) for r in rows for v in r) > 40000 or any(len(v) > 1000 for r in rows for v in r):
            return "操作失败：表格过大，请先提取重点。"
        emit(dict(type="table", title=title, columns=columns, rows=rows))
        return f"已展示《{title}》，共 {len(rows)} 行。只需说明结论，不要重复表格。"

    return show_table
