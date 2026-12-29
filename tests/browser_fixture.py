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
from media_options import prompt_selection, MODEL_NAMES, IMAGE
image = Path(os.environ.get("SOY_TEST_PNG", web.ROOT / "tests/fixtures/pattern-0.png"))
video = Path(os.environ.get("SOY_TEST_MP4", web.ROOT / "tests/fixtures/clip.mp4"))


async def generate(job):
    if any(block["type"] == "image" for block in job.user["blocks"]):
        job.emit(dict(type="text", text="已收到照片。"))
        return
    prompt = job.user["blocks"][0]["text"]
    if prompt == "核对本轮权限":
        job.write(f"服务端本轮权限为 {web.MODES[job.mode]}。")
        return
    if prompt in ("核对三块试验田的记录，整理复查建议。", "更新任务清单", "长清单"):
        plan = [dict(content=name, status=status) for name, status in [
            ("整理三块试验田的巡田记录", "completed"), ("核对各地块的出苗率和缺苗位置", "in_progress"),
            ("汇总差异，列出优先复查地块", "pending")]]
        if prompt == "长清单":
            plan = [dict(content=f"第 {n} 份试验记录", status="completed") for n in range(1, 20)] + plan
            plan[-1]["content"] = "<span>复查</span>" + "Calibrate" * 12
        job.update_todos(plan)
        job.phase("thinking")
        if prompt != "更新任务清单":
            await asyncio.Future()
        await asyncio.sleep(.3)
        job.update_todos([plan[0], dict(plan[1], status="completed"), dict(plan[2], status="in_progress")])
        await asyncio.sleep(.55)
        job.update_todos([dict(item, status="completed") for item in plan])
        await asyncio.sleep(.4)
        job.write("已复查三块试验田。")
        return
    if prompt == "那价格上，速度上呢":
        job.state["context"] = dict(web.usage([]), used=262144, measured=True)
        job.send("context", context=job.state["context"])
        await asyncio.sleep(.7)
        pages = [dict(id=i, title=f"性能测试报告 {i}", source=f"https://example.org/article/{i}") for i in range(1, 20)]
        job.emit(dict(type="sources", items=pages))
        job.write("[该条历史")
        job.write("回答的来源]\n" + "".join(f"【{p['id']}】{p['source']}\n" for p in pages))
        job.write("\n**价格和速度可以分开比较。**\n\n先看每百万 tokens 的价格，再看首字延迟和输出速度。")
        return
    if prompt == "查看多来源":
        job.emit(dict(type="sources", items=[dict(id=i, title=f"资料 {i}", source=f"https://example.org/{i}")
                                            for i in range(1, 4)]))
        job.write("多份资料支持这一结论。【1，2，2，3】")
        return
    if prompt == "长操作列表":
        for i in range(24):
            job.emit(dict(type="tool", name="read", subject=f"资料{i}.md", label="已读取"))
        job.emit(dict(type="tool", name="show_images", subject="第1张图源拒绝访问（403）", failed=True, label="操作失败"))
        job.write("已核对图源。")
        return
    if prompt in ("网络配图", "混合图片"):
        files = [web.ROOT / "tests/fixtures" / f"pattern-{n}.png" for n in (1, 2, 3, 0)]
        ids = job.db.save_gallery(job.chat["id"], [
            dict(name=f.name, mime="image/" + f.suffix[1:], data=f.read_bytes()) for f in files])
        items = [dict(id=i, caption=c, link="https://example.org/" + f.name) for i, c, f in
                 zip(ids, ["田野全景", "田间小路", "大豆幼苗", "挥手的小豆芽"], files)]
        if prompt == "混合图片":
            job.emit(dict(type="gallery", items=[items[1], dict(id=ids[0], caption="本机图", link="")]))
        else:
            job.emit(dict(type="gallery", items=items))
            # 旧版历史可能分批返回重复的来源和第五张网络图片。
            job.emit(dict(type="gallery", items=[items[0], dict(items[1], link="https://example.org/extra")]))
        job.write("配图展示完毕。")
        return
    if prompt == "图文与公式":
        job.write("广义遗传力的定义为：\n" + r"\[" + "\n" + r"H^2 = \frac{V_G}{V_P}")
        await asyncio.sleep(.12)
        job.write(r" = \frac{V_G}{V_G + V_E}" + "\n" + r"\]" + "\n\n")
        job.write(r"- \(V_G\) 为遗传方差，$V_E$ 为环境方差。")
        files = [dict(name="配图", mime="image/png", data=image.read_bytes()) for _ in range(2)]
        ids = job.db.save_gallery(job.chat["id"], files)
        job.emit(dict(type="gallery", items=[dict(id=i, caption=c, link="https://example.org/" + i)
                                             for i, c in zip(ids, ["第一张配图", "第二张配图"])],
                      unavailable=[dict(caption="第三张配图", link="https://example.org/file", reason="图源拒绝访问（403）")]))
        job.emit(dict(type="tool", name="show_images", failed=False, label="已展示"))
        job.write("换算示例\n$$\n" + r"\frac{3}{4}=0.75" + "\n$$\n\n")
        job.write(r"价格 $8 和 $40，行内代码 `\(V_G\)`。" + "\n\n" + r"[$技能](https://example.org)" +
                  "\n\n```tex\n" + r"\[x^2\]" + "\n```")
        return
    if prompt == "连续输出巡田记录":
        job.write("## 田间调查记录\n\n" + "请按地块记录大豆的生育阶段和株高，复核缺苗情况。\n\n" * 35)
        for i in range(1, 16):
            await asyncio.sleep(.14)
            job.write(f"第 {i} 组记录已整理。\n\n")
        job.write("巡田记录已全部整理。")
        return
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
    if prompt.startswith("画一张") or prompt == "历史视频示例":
        if prompt == "画一张黄豆插画":
            job.state["web"] = dict(name="generate_image", phase="tool", subject=prompt)
            job.send("control", **job.state)
            job.emit(dict(type="progress", name="generate_image", text="百灵服务繁忙，自动重试 1 次。"))
            await asyncio.sleep(.7)
            job.state["web"] = None
            job.send("control", **job.state)
        if prompt.startswith("画"):
            source, tool = image, "generate_image"
            model = MODEL_NAMES[IMAGE]
            scale = prompt_selection(prompt, job.preset).resolve({"ratio": "3:4"}).summary
        else:
            # 回放旧版本已保存的工具记录和视频，验证历史资料兼容性。
            source, tool = video, "generate_video"
            model = "Kling 4.5 Preview"
            scale = model + " · 480P · 自动比例 · 5 秒 · 有声"
        directory = job.db.media_dir(job.chat["id"])
        directory.mkdir(parents=True, exist_ok=True)
        file = uuid.uuid4().hex + source.suffix
        shutil.copyfile(source, directory / file)
        step = dict(type="tool", name=tool, label=model, subject=prompt)
        step["prompt"] = prompt + "\n逆光下的绒毛，保留原文 <豆苗>。"
        # 旧版在工具调用之前和生成结果之后都保存了计时块。
        job.emit(dict(type="thinking_time", ms=3494))
        job.emit(step)
        block = dict(type="media", file=file, model=model, scale=scale)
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
            patch.object(web.bot, "predict_message", return_value=""), \
            patch.object(web.MediaDirector, "suggest", return_value=""), \
            patch.dict(os.environ, TAVILY_API_KEY="", ANYSEARCH_API_KEY="", ANT_LING_API_KEY="test"), \
            patch.object(web, "configuration_status", side_effect=lambda service: {
                "tavily": "configured" if os.getenv("TAVILY_API_KEY") else "unconfigured",
                "anysearch": "configured" if os.getenv("ANYSEARCH_API_KEY") else "optional",
                "exa": "configured",
            }[service]), \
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
        shutil.copytree(web.ROOT / "skills" / "skill-creator", web.skill_catalog.ROOT / "skill-creator")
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
                app.lan.origin = f"http://localhost:{port}"
                print(app.lan.origin + "/", flush=True)
                print(app.lan.code, flush=True)

        Server(uvicorn.Config(app.app, host="127.0.0.1", port=0, log_level="warning",
                              access_log=False, timeout_graceful_shutdown=1)).run()
