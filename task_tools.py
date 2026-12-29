"""按本轮消息维护任务清单，仅在模型更新时通知页面。"""
from typing import Literal

from agents import function_tool
from pydantic import BaseModel, ConfigDict


class TodoItem(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)
    content: str
    status: Literal["pending", "in_progress", "completed"]


def todo_tool(update):
    def invalid(context, error):
        return "操作失败：请检查任务清单的内容和状态。"

    @function_tool(failure_error_function=invalid)
    async def todo(todos: list[TodoItem]) -> str:
        """只在大型多步骤任务中使用。提交完整的公开任务清单，合并同一阶段的状态变化，验证后标记 completed。"""
        if not 1 <= len(todos) <= 40 or any(not 1 <= len(item.content) <= 160 for item in todos):
            return "操作失败：请提供 1–40 个步骤，每项 1–160 字。"
        update([item.model_dump() for item in todos])
        done = sum(item.status == "completed" for item in todos)
        return f"任务清单已更新，已完成 {done}/{len(todos)} 项。"

    return todo
