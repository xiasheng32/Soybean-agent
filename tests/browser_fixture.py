"""Local chat server for browser regression tests. All questions and replies are fixtures."""
import asyncio
import importlib
import os
from pathlib import Path
import shutil
import sys
import tempfile
import uuid
from unittest.mock import patch

import uvicorn

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
web = importlib.import_module("bot02-web")
from media_tools import MODEL_NAMES, image_offer, video_offer, tripo_offer
image = Path(os.environ.get("SOY_TEST_PNG", web.ROOT / "docs/assets/soybean.png"))
video = Path(os.environ.get("SOY_TEST_MP4", web.ROOT / "tests/fixtures/clip.mp4"))
sprout = web.ROOT / "docs/media/sprout.glb"
poster = Path(os.environ.get("SOY_TEST_POSTER", web.ROOT / "docs/assets/soybean.png"))


async def generate(job):
    if any(block["type"] == "image" for block in job.user["blocks"]):
        job.emit(dict(type="text", text="已收到照片。"))
        return
    prompt = job.user["blocks"][0]["text"]
    if prompt.startswith("代码示例\n"):
        job.emit(dict(type="text", text=prompt.split("\n", 1)[1]))
        return
    if prompt.startswith(("画一张", "生成一段", "生成 3D")):
        if prompt.startswith("画"):
            source, tool, offer = image, "generate_image", image_offer("1:1")
        elif prompt.startswith("生成一段"):
            source, tool, offer = video, "generate_video", video_offer("16:9", 5)
        else:
            source, tool, offer = sprout, "generate_3d", tripo_offer()
        selection = await job.choose_media(offer)
        model = MODEL_NAMES[selection.model]
        directory = job.db.media_dir(job.chat["id"])
        directory.mkdir(parents=True, exist_ok=True)
        file = uuid.uuid4().hex + source.suffix
        shutil.copyfile(source, directory / file)
        job.emit(dict(type="tool", name=tool, label=model, subject=prompt))
        block = dict(type="media", file=file, model=model)
        if source == sprout:
            block["preview"] = uuid.uuid4().hex + ".png"
            shutil.copyfile(poster, directory / block["preview"])
        job.emit(block)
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
        await job.ask_clarification("出发地点？", [])
        job.emit(dict(type="tool", name="maps_geo", subject="太原", label="已定位。"))
        await job.ask_clarification("选择出发时间。", ["上午", "下午"])
        job.emit(dict(type="text", text="出发时间已确定。"))
        return
    await job.ask_clarification("你想查询哪个城市的天气？（告诉我城市名即可，例如“北京”“上海”）", [])
    for subject in ("小店区", "太原"):
        job.emit(dict(type="tool", name="maps_weather", subject=subject, label="天气查询完成。"))
    for text in [
        "### 太原市小店区 · 天气示例\n\n",
        "今天是晴天，气温 **−5.4 °C**。相对湿度 19%，风速 20.0 km/h。\n\n",
        "### 出行建议\n\n",
        "- **注意保暖。** 风比较大，出门可以穿防风外套，戴好围巾和手套。\n",
        "- **留意路面。** 背阴处可能有积冰，经过桥面和台阶时放慢脚步。",
    ]:
        job.emit(dict(type="text", text=text))
        await asyncio.sleep(.06)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as directory, patch.object(web.Reply, "generate", generate), \
            patch.object(web, "configuration_status", side_effect={
                "exa": "configured", "amap": "configured", "notion": "unauthorized",
            }.__getitem__), \
            patch.object(web.bot.client, "api_key", "test"), \
            patch.object(web.bot, "SETTINGS_FILE", Path(directory) / "settings.json"), \
            patch.object(web.bot, "DEFAULT_WORKSPACE", Path(directory) / "workspace"):
        root = web.bot.DEFAULT_WORKSPACE
        (root / "田间 数据").mkdir(parents=True)
        (root / "田间 数据" / "示范记录.txt").write_text("播种日期", encoding="utf-8")
        (root / "binary_search.py").touch()
        (root / "bubble_sort.go").touch()
        (root / "苗期.png").touch()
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
