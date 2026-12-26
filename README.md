<p align="center">
  <a href="https://xiasheng32.github.io/Soybean-agent/">
    <img src="docs/assets/soybean-wave.png" width="108" alt="小豆芽向你挥手">
  </a>
</p>

<h1 align="center">Soybean agent</h1>
<p align="center">面向大豆种植与科研的 AI 助手，在浏览器里选品种、读田间记录、查文献。</p>
<p align="center">
  <strong><a href="https://xiasheng32.github.io/Soybean-agent/">访问中文官网 ↗</a></strong> ·
  <a href="https://xiasheng32.github.io/Soybean-agent/#preview">应用场景</a> ·
  <a href="https://xiasheng32.github.io/Soybean-agent/#media">图像与视频</a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="https://github.com/xiasheng32/Soybean-agent/releases/tag/v0.2.2">v0.2.2</a>
</p>

[![输入框下方的栽培、育种和植保三类提问建议](docs/shots/home.webp)](https://xiasheng32.github.io/Soybean-agent/#preview)

## 可以试试

- **首页建议**　本机和局域网网页的输入框下方提供三类建议。点「栽培」问雨后播种、缺苗补种和浇水，点「育种」看种子袋、选抗倒品种、算换种成本，点「植保」问豆苗发黄、查蚜虫和除草。每类有 3 条问答、1 条绘图和 1 条视频建议。点选只填入草稿，发送后才执行。
- **代码阅读**　本机和局域网聊天页使用同一套本地语法高亮，支持 Go、Python、R、JavaScript、C++、SQL 等语言。代码块左上角显示语言，点击右上角图标即可复制整段代码。未标注语言时会尝试识别常用语言，无法确定时保留原文。
- **联网搜索**　输入「近两年哪些大豆抗旱研究有多点田间试验支持？请附原文链接。」助手按需调用 Exa MCP，可在「工具与 MCP」中查看 Exa 状态。若本次只想使用已有资料，可在问题中写明「不要联网」。
- **查询天气**　配置高德地图 MCP 后，输入「看看本地天气，这几天适合播大豆吗？」如果收到地点追问，在输入框补充所在地即可。回答开始后，追问和补充会收进工具记录。
- **文档分析**　把自己的表格放进 `workspace/`，输入「根据 @田间记录.xlsx 比较各地块最近两次巡田结果，哪些地块需要优先复查？」请把文件名换成实际名称。也可以引用 Word、PowerPoint、PDF、图片和文本文件。
- **旧版 Office 文件**　`read` 和 `@文件` 都支持 `.doc`、`.xls`、`.ppt`、`.xlsb`，以及常见的 Office 模板、放映和启用宏的文档。只提取文字和表格，不运行宏。路径中有空格时使用 `@"期刊 目录.doc"`。长文档可以按返回的 `offset` 继续读取。
- **看图提问**　直接在本机或局域网手机上选取 iPhone 照片。自定义工具 `convert_live_photo` 自动处理 HEIC、HEIF 和 Safari 导出的多图层 JPEG（MPO）。浏览器能解码 HEIC 时在设备上转换，其他情况由运行服务的电脑在预览或发送时处理。只把静态主图转为 JPEG 交给模型，长边最多 2560 像素，移除拍摄时间和定位信息，保留原文件。识别到实况标记时，回答上方会显示「已转换实况照片」。终端也可以输入 `/image "图片路径" 请提取主要信息`。
- **文生图**　输入「画一张清晨大豆幼苗的水彩插画，横版 1280×832」。`generate_image` 使用 [Qwen-Image-3.0-Pro](https://platform.qianwenai.com/docs/api-reference/image-generation/qwen-text-to-image-openai) 生成一张 PNG，默认 1024×1024。
- **文生视频**　输入「生成一段大豆幼苗随风摇曳的 5 秒微距视频，配上鸟鸣和叶片沙沙声」。`generate_video` 使用 [Wan3.0-Video](https://platform.qianwenai.com/docs/api-reference/video-generation/wan30-video/create-task) 生成 MP4，默认带声音，时长 5 秒、16:9、720P。支持 2–30 秒和 480P、720P、1080P。需要无声视频时，在提示中注明「静音」即可。
- **终端操作**　输入 `/` 查看命令，输入 `@` 补全路径。支持切换模型、推理强度和权限模式。

查看[种子包装问答](docs/shots/seed.webp)、[田间记录分析](docs/shots/field.webp)和[科研检索词示例](docs/shots/research.webp)。对话截图使用演示数据。[豆荚插画与幼苗有声视频](https://xiasheng32.github.io/Soybean-agent/#media)由项目的图片和视频工具实际生成。

## 快速开始

使用 macOS 或 Linux，准备 Git、Python 3.13 及以上版本和千问平台 API 密钥。以下命令在同一个终端中依次运行。

### 1. 安装

```bash
git clone https://github.com/xiasheng32/Soybean-agent.git
cd Soybean-agent
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
cp -n .env.example .env
```

如果系统的 `python3` 版本过低，请在创建虚拟环境时改用已安装的 `python3.13` 或 `python3.14`。从旧版升级时，在原环境中重新运行 `python -m pip install -r requirements.txt` 安装照片解码依赖 `pillow-heif`，然后重启服务。

### 2. 配置

打开根目录下的 `.env`，在 `DASHSCOPE_API_KEY=` 后填写千问平台密钥并保存。该文件只保留在本机。更改密钥后需重启服务。

| 设置 | 用途 |
| --- | --- |
| `DASHSCOPE_API_KEY` | 对话和图像、视频生成共用千问平台北京地域密钥。可用模型取决于账号权限 |
| `EXA_API_KEY` | 可选，用于网页搜索和读取 |
| `AMAP_MAPS_API_KEY` | 可选，用于高德天气、地点和驾车路线 |

要连接 Notion，请运行 `python bot02.py --login-notion` 并在浏览器完成授权。凭据由系统钥匙串保存。

### 3. 启动网页或终端

```bash
python bot02-web.py
```

网页端会自动打开。也可使用 `python bot02-web.py --port 8765 --no-browser`，再打开终端显示的完整本机链接。网页端左上角的产品名称可跳转到官网。

- **在线用户**　服务器终端在用户进出时显示在线人数及本机、局域网用户号，输入 `/online` 可随时查看。网页输入 `/help` 可查看自己的编号。每次启动服务重新编号，同一浏览器的多个标签页只计一人，不同浏览器或独立浏览器配置分别计数。异常断网后，超过 60 秒未收到心跳的页面会自动移出统计。
- **退出与关服**　在局域网页面输入 `/quit` 只退出当前标签页，保留对话记录。只有本机链接打开的网页和服务器终端能通过 `/quit` 关闭整个服务。

- **命令补全**　在网页输入框开头键入 `/`，按命令前缀或中文说明筛选。用 ↑↓ 选择，Tab 补全，Esc 收起，也可直接点击候选。补全 `/mode ` 后可继续选择权限。模型和推理强度由输入框下方的控件选择。
- **文件补全**　在本机网页输入 `@`，按文件名筛选当前 `workspace/` 下的文件和目录。选择目录可继续浏览，文件名含空格时会自动加引号。`/image ` 只列出目录和图片。局域网会话不提供本机文件候选。

- **补充信息**　当模型判断问题缺少关键信息时，输入框上方会展开追问。可点选答案、直接输入，或选完再补充。发送后继续当前回答。等待期间可以切换对话或刷新页面，也可以点击停止。
- **查看处理过程**　点击回答上方的「已读取文件」「已搜索网页」等摘要，展开本轮的追问和补充、进度说明与工具记录。点击单项可查看耗时和结果摘要。开始输出回答时，处理过程会自动折叠。
- **查看工具与 MCP**　点击侧栏底部的工具数量，或输入 `/tools`。侧栏分别统计自定义工具和 MCP 服务。文件与命令操作单列在「本地操作」中，展开可查看权限限制。点击刷新可重新读取配置和连接状态。MCP 服务在调用时才连接，查询状态不会发起外部连接。
- **生成与下载**　本机和局域网设备均可在问答模式下生成图片和视频，无需开启完全控制。生成使用服务端配置的千问平台密钥，可能单独计费。视频提交后自动查询进度。停止回答会停止等待，云端任务仍可能继续。网页中可点开原图、播放视频或下载。删除对话时会清理对应的生成文件。终端输出保存在 `~/.local/share/soyagent02/generated/`。
- **查看引用**　点击回答中的蓝色标题或灰色域名标签，在新标签页打开来源。鼠标悬停在标签上可查看标题和域名。若检索结果未标到具体语句，会在回答末尾显示「检索来源」。

想留在命令行里，运行以下命令。

```bash
python bot02.py
```

再次打开终端时，进入项目目录并运行 `source .venv/bin/activate` 后即可启动。

## 使用与权限

| 命令 | 操作 |
| --- | --- |
| `/help`、`/tools` | 查看命令和工具 |
| `/clear` | 清空当前对话记录，保留会话和标题。网页端会一并清理该对话中已发送的图片和生成的媒体，已下载的文件不受影响 |
| `/model qwen4-35b-a3b` | 切换模型，也可选 `deepseek-v4.1-flash` |
| `/effort high` | 设置推理强度，支持的档位随模型变化 |
| `/mode qa` | 问答模式，本地操作只读，支持生成图片和视频 |
| `/mode full` | 完全控制模式，允许写入文件、执行命令和编辑已授权的 Notion 页面 |
| `/quit` | 局域网页面仅退出当前标签页。本机网页或服务器终端关闭整个网页服务。独立命令行程序退出自身 |

首次启动时使用 **Qwen4-35B-A3B**。两款模型均通过千问平台接入，初始推理强度为 High，之后分别记住上次选择。

| 模型 | 可选推理强度 |
| --- | --- |
| Qwen4-35B-A3B | Off（关闭思考）、Low、High、XHigh |
| DeepSeek-V4.1-Flash | Low、High、Max |

**默认使用问答模式。** 完全控制模式下，改动类操作会自动执行，无需逐次确认。请仅在可信任务中开启。终端会记住选择，结束后建议用 `/mode qa` 切回。网页端切换模式仅影响当前页面。

- 默认工作目录为 `workspace/`。本机工具也可访问当前账号有权限访问的其他路径。对话、引用文件的内容、图片及工具结果可能发送至模型服务，请留意敏感信息。
- 网页服务监听所有网络接口。本机链接和局域网链接都包含本次启动的访问凭据。仅在可信网络使用，只将局域网链接交给可信设备。局域网设备可使用服务端账号额度生成图片和视频，也能搜索和读取服务端账号已授权的 Notion 内容。局域网只支持问答模式，不能新建或编辑 Notion 页面、访问主机文件或执行命令。
- 网页端会话与图片存放在运行服务的电脑上，目录为 `~/.local/share/soyagent02/`。本机和局域网浏览器分别存储。终端设置保存在本地 `settings.json`。

## 开发

```bash
python -B -m unittest -q
python -m http.server 8000 --bind 127.0.0.1 --directory docs
```

第一条命令运行离线测试。第二条命令在 [本机 8000 端口](http://127.0.0.1:8000/) 预览官网。官网使用原生 HTML、CSS 和 JavaScript，由 GitHub Pages 从 `main` 分支的 `docs/` 发布。在线页面仅提供产品介绍和安装指南，实际对话服务在本机运行。

可选的浏览器回归测试使用本机 Chrome，无需模型密钥。在能加载 `playwright-core` 的 Node.js 环境中运行 `node tests/browser.cjs` 测试网页对话，运行 `node tests/website.cjs` 测试官网场景、媒体播放与版本切换。可通过 `CHROME_PATH` 和 `PYTHON` 指定可执行文件。

- `bot02.py` 和 `bot02-web.py` 分别是终端和网页入口。
- `ui/` 包含网页端会话存储、界面代码与[第三方依赖及其许可](ui/vendor/)。
- `docs/assets/` 包含网页端和官网共用的小豆芽形象、动作、[JetBrains Mono](docs/assets/JetBrainsMono-OFL.txt) 及官网背景。官网中文优先使用系统苹方简体。
- 本机和局域网聊天页共用服务端提供的字体，界面西文和代码使用 JetBrains Mono，常用中文和回答正文使用 [Noto Sans SC](ui/vendor/NotoSansSC-OFL.txt)。后者取自 `@fontsource-variable/noto-sans-sc` 6.0.0 的简体中文和拉丁文子集，未收录的字符由系统字体补充。
- [v0.1.0 官网存档](https://xiasheng32.github.io/Soybean-agent/v0.1.0/)保存在 `docs/v0.1.0/`，可从新版官网页脚切换。对应代码见 [v0.1.0 标签](https://github.com/xiasheng32/Soybean-agent/tree/v0.1.0)。
