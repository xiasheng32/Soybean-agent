"""Local chat server for browser regression tests. All questions and replies are fixtures."""
import asyncio
import importlib
import os
from pathlib import Path
import shutil
import sys
import tempfile
from types import SimpleNamespace
import uuid
from unittest.mock import patch

import uvicorn

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
web = importlib.import_module("bot02-web")
from media_options import prompt_selection, MODEL_NAMES, IMAGE, VIDEO
image = Path(os.environ.get("SOY_TEST_PNG", web.ROOT / "docs/assets/soybean.png"))
video = Path(os.environ.get("SOY_TEST_MP4", web.ROOT / "tests/fixtures/clip.mp4"))


async def generate(job):
    if any(block["type"] == "image" for block in job.user["blocks"]):
        job.emit(dict(type="text", text="已收到照片。"))
        return
    prompt = job.user["blocks"][0]["text"]
    if prompt == "请整理试验进展":
        job.emit(dict(type="text", text="正在核对三块试验田的巡田记录。"))
        await asyncio.Future()
    if prompt.startswith("追加问题"):
        job.emit(dict(type="text", text="已回答" + prompt[4:]))
        return
    if prompt.startswith("代码示例\n"):
        job.emit(dict(type="text", text=prompt.split("\n", 1)[1]))
        return
    if prompt == "对照田间记录和网页资料，说明大豆苗期怎么查苗。":
        job.write("我先看一下田间记录，再对照资料整理查苗要点。")
        for name, args, result in [
                ("read", '{"path":"试验田/苗期记录.md"}', "已读取 12 行"),
                ("web_search_exa", '{"query":"大豆苗期 查苗 田间调查方法"}',
                 "Title: 大豆苗期调查记录（示例）\nURL: https://example.org/field")]:
            tool = SimpleNamespace(name=name)
            ctx = SimpleNamespace(tool_call_id=name, tool_arguments=args)
            await job.on_tool_start(ctx, None, tool)
            await asyncio.sleep(.8)
            await job.on_tool_end(ctx, None, tool, result)
        job.phase("thinking")
        await asyncio.sleep(1.5)
        job.phase("writing")
        await asyncio.sleep(.8)
        job.write("先看**出苗是否均匀**，再检查缺苗处的土壤和种子。")
        await asyncio.sleep(.8)
        job.write("\n\n在地块内选几个有代表性的样点，按相同行长数苗，记录连续缺苗的位置【1】。")
        return
    if prompt == "进展与宽表":
        # 兼容旧会话的公开进度和分段计时。
        job.emit(dict(type="progress", text="已整理 9 个模型，接着核对价格和发布日期。"))
        job.phase("thinking")
        await asyncio.sleep(.6)
        job.emit(dict(type="thinking_time", ms=600))
        job.write("以下是核对后的数据。")
        job.emit(dict(type="tool", name="read", subject="评分表", label="读取了 9 行"))
        job.emit(dict(type="table", title="模型跑分（示例数据）",
                      columns=["模型", "发布日期", "Low", "Medium", "High", "Xhigh", "Max", "API 价格（每 1M tokens 输入/输出）", "名称"],
                      rows=[[f"GPT-6.{n} Astra", "2026-12-11", "39", "54", "58", "59", "61", "$8 / $40", "示例"] for n in range(9)]))
        job.phase("thinking")
        await asyncio.sleep(.4)
        job.write("核对完成。")
        return
    if prompt == "表格示例":
        job.emit(dict(type="table", title="对比", columns=["地块", "单产（kg）"],
                      rows=[["<北田>", "9.5"], ["南田", "5.2"], ["西田", "11"]]))
        return
    if prompt.startswith(("画一张", "生成一段")):
        if prompt.startswith("画"):
            source, tool, kind = image, "generate_image", IMAGE
        else:
            source, tool, kind = video, "generate_video", VIDEO
        selection = prompt_selection(kind, prompt, job.preset)
        model = MODEL_NAMES[selection.model]
        directory = job.db.media_dir(job.chat["id"])
        directory.mkdir(parents=True, exist_ok=True)
        file = uuid.uuid4().hex + source.suffix
        shutil.copyfile(source, directory / file)
        step = dict(type="tool", name=tool, label=model, subject=prompt)
        step["prompt"] = prompt + "\n逆光下的绒毛，保留原文 <豆苗>。"
        # 旧版在工具调用之前和生成结果之后都保存了计时块。
        job.emit(dict(type="thinking_time", ms=3494))
        job.emit(step)
        block = dict(type="media", file=file, model=model, scale=selection.summary)
        job.emit(block)
        job.emit(dict(type="thinking_time", ms=129))
        job.write("已生成。")
        return
    if prompt == "只追问":
        await job.ask_clarification("想优先比较哪一项？", ["成本", "性能"])
        job.emit(dict(type="text", text="收到，我会先比较成本。"))
        return
    if prompt == "历史数据":
        job.emit(dict(type="text", text="我先核对数据。"))
        await job.ask_clarification("要比较哪些项目？", [])
        job.emit(dict(type="tool", name="read", subject="销量.xlsx", label="读取了 3 行。"))
        job.emit(dict(type="sources", items=[dict(id=1, source="https://example.org/report", title="销量报告")]))
        for chunk in [
            "## 销量对比\n\n这份记录包含三天的数据【1】。\n\n",
            "|饮品名称|周一销量|周二销量|周三销量|三天合计|\n|---|---|---|---|---|\n",
            "|**手冲咖啡**|86|120|94|300|\n",
            "\n```text\n|a|b|\n|---|---|\n|1|2|\n```\n",
        ]:
            job.emit(dict(type="text", text=chunk))
            await asyncio.sleep(.06)
        return
    if prompt == "多次追问":
        await job.ask_clarification("选择哪块试验田？", [])
        job.emit(dict(type="tool", name="ls", subject="田间记录", label="查看完成。"))
        await job.ask_clarification("选择查看时间。", ["上午", "下午"])
        job.emit(dict(type="text", text="查看时间已确定。"))
        return
    await job.ask_clarification("你想整理哪块试验田的记录？", [])
    for subject in ("东区", "西区"):
        job.emit(dict(type="tool", name="read", subject=subject, label="读取了 3 行。"))
    for text in [
        "### 东区和西区 · 巡田记录\n\n",
        "东区明天可以安排灌溉，西区需要再观察一天。\n\n",
        "### 建议\n\n",
        "- **东区。** 土壤偏干，适合明天上午灌溉。\n",
        "- **西区。** 叶片正常，暂时不用处理。",
    ]:
        job.emit(dict(type="text", text=text))
        await asyncio.sleep(.06)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as directory, patch.object(web.Reply, "generate", generate), \
            patch.object(web, "configuration_status", side_effect={
                "exa": "configured", "notion": "unauthorized",
            }.__getitem__), \
            patch.object(web.bot.client, "api_key", "test"), \
            patch.object(web.skill_catalog, "ROOT", Path(directory) / "shared-skills"), \
            patch.object(web.bot, "SETTINGS_FILE", Path(directory) / "settings.json"), \
            patch.object(web, "DEFAULT_WORKSPACE", Path(directory) / "workspace"):
        root = web.DEFAULT_WORKSPACE
        (root / "田间 数据").mkdir(parents=True)
        (root / "田间 数据" / "示范记录.txt").write_text("播种日期", encoding="utf-8")
        (root / "binary_search.py").touch()
        (root / "bubble_sort.go").touch()
        (root / "苗期.png").touch()
        skill = Path(directory) / "skills" / "notes"
        skill.mkdir(parents=True)
        (skill / "SKILL.md").write_text(
            "---\nname: notes\ntitle: 记录整理\ndescription: 整理会议记录\n---\n按议题提取负责人。", encoding="utf-8")
        app = web.Web(Path(directory))

        class Server(uvicorn.Server):
            async def shutdown(self, sockets=None):
                app.close()
                await super().shutdown(sockets)

            async def startup(self, sockets=None):
                await super().startup(sockets)
                port = self.servers[0].sockets[0].getsockname()[1]
                print(f"http://127.0.0.1:{port}/#{app.local_key}", flush=True)
                print(f"http://127.0.0.1:{port}/#{app.lan_key}", flush=True)

        Server(uvicorn.Config(app.app, host="127.0.0.1", port=0, log_level="warning",
                              access_log=False, timeout_graceful_shutdown=1)).run()
