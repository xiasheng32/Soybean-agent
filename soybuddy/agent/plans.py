"""可审批计划的内容约束。生成、修改和执行共用同一套校验。"""
import re


def plan_steps(items):
    if not isinstance(items, list) or not 1 <= len(items) <= 24:
        raise ValueError("计划需要 1–24 个步骤，每行一步。")
    steps = []
    for item in items:
        if not isinstance(item, str) or not 1 <= len(item.strip()) <= 800:
            raise ValueError("每步需要 1–800 个字。")
        if re.search(r"[\x00-\x1f\x7f\ud800-\udfff\u202a-\u202e\u2066-\u2069]", item):
            raise ValueError("请移除步骤中的换行、控制字符和方向标记。")
        steps.append(item.strip())
    return steps


def numbered_plan(text):
    """兼容只输出有序列表的模型。非步骤内容保留原文，不把自由回答整体当作计划。"""
    steps = []
    for line in text.strip().splitlines():
        if not line.strip():
            continue
        match = re.fullmatch(r"\s*(\d{1,2})[.、．)）]\s*(\S.*)", line)
        if not match or int(match[1]) != len(steps) + 1:
            return None
        steps.append(match[2])
    try:
        return plan_steps(steps)
    except ValueError:
        return None
