<p align="center">
  <a href="https://xiasheng32.github.io/Soybean-agent/">
    <img src="docs/assets/soybean-wave.png" width="108" alt="小豆芽向你挥手">
  </a>
</p>

<h1 align="center">SoyBuddy</h1>
<p align="center">SoyBuddy（中文名「豆伴」）是面向大豆种植与科研的 AI 助手，可以帮你选品种、读田间记录、查文献。</p>
<p align="center">
  <strong><a href="https://xiasheng32.github.io/Soybean-agent/">访问中文官网 ↗</a></strong> ·
  <a href="https://xiasheng32.github.io/Soybean-agent/#preview">产品演示</a> ·
  <a href="https://xiasheng32.github.io/Soybean-agent/#architecture">运行原理</a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="https://github.com/xiasheng32/Soybean-agent/releases/tag/v0.4.0">v0.4.0</a> ·
  <a href="LICENSE">MIT 许可证</a>
</p>

[![SoyBuddy 首页与对话输入框](docs/shots/home.webp)](https://xiasheng32.github.io/Soybean-agent/#preview)

## 可以试试

- **实时进展**　处理时显示当前操作，回答开始时自动折叠。点击摘要可查看已执行的工具和公开结果。内部思考原文和分段计时不显示在聊天记录中。

- **追加问题**　网页回答期间仍可输入文字和添加图片。按 Enter 或点击「排队」后，问题会按顺序自动发送。在「＋」中选择「打断并立即发送」会打断当前回答，优先处理这条问题，其他问题继续排队。已排队的问题也可以插队或移除。
- **队列与历史**　各对话独立排队，使用提交时的权限和推理强度。切换对话或刷新网页后仍能继续。关闭标签页不会取消服务器上的任务。停止回答只影响当前一条，删除对话或停止服务会清空未开始的队列。已提交的云端生成任务仍可能继续计费。
- **代码阅读**　本机和局域网聊天页使用同一套本地语法高亮，支持 Go、Python、R、JavaScript、C++、SQL 等语言。代码块左上角显示语言，点击右上角图标即可复制整段代码。未标注语言时会尝试识别常用语言，无法确定时保留原文。
- **联网搜索**　输入「近两年哪些大豆抗旱研究有多点田间试验支持？请附原文链接。」助手按需调用 Exa MCP，可在「插件 → MCP」中查看 Exa 状态。若本次只想使用已有资料，可在问题中写明「不要联网」。
- **表格展示**　输入「用表格比较各地块的亩产，列出单位」。网页端可按需调用 `show_table`。网页点击表头依次升序、降序、恢复原序，移到表格右上角可复制到电子表格。表格与正文左右对齐，超宽时可在表内横向滚动，历史记录保留完整数据。
- **文档分析**　把自己的表格放进 `workspace/`，输入「根据 @田间记录.xlsx 比较各地块最近两次巡田结果，哪些地块需要优先复查？」请把文件名换成实际名称。也可以引用 Word、PowerPoint、PDF、图片和文本文件。
- **旧版 Office 文件**　`read` 和 `@文件` 都支持 `.doc`、`.xls`、`.ppt`、`.xlsb`，以及常见的 Office 模板、放映和启用宏的文档。只提取文字和表格，不运行宏。路径中有空格时使用 `@"期刊 目录.doc"`。长文档可以按返回的 `offset` 继续读取。
- **看图提问**　直接在本机或局域网手机上选取 iPhone 照片。自定义工具 `convert_live_photo` 自动处理 HEIC、HEIF 和 Safari 导出的多图层 JPEG（MPO）。浏览器能解码 HEIC 时在设备上转换，其他情况由运行服务的电脑在预览或发送时处理。只把静态主图转为 JPEG 交给模型，长边最多 2560 像素，移除拍摄时间和定位信息，保留原文件。识别到实况标记时，回答上方会显示「已转换实况照片」。本机网页也可以输入 `请提取 @"田间照片.png" 中的主要信息`，或直接粘贴单张图片的路径。
- **文生图**　输入「画一张清晨大豆幼苗的水彩插画」。[Kling Image 4](https://platform.qianwenai.com/docs/models/kling-v4-image-generation) 默认生成一张 4K 图片。按[千问平台原价](https://platform.qianwenai.com/docs/developer-guides/getting-started/model-prices#kli002a0h3001)，2K、4K、8K 单张分别为 0.40、0.60、1.00 元。
- **文生视频**　输入「生成一段大豆幼苗随风摇曳的微距视频」。[Kling 4.5 Preview](https://platform.qianwenai.com/docs/models/kling-v4-5-preview-video-generation) 固定有声，可选 3 至 45 整秒。480P 样片每秒 0.40 元，1080P 正片每秒 1.50 元。默认直接生成 5 秒样片，原价 2 元，不自动转正片。

[官网产品演示](https://xiasheng32.github.io/Soybean-agent/#preview)展示了桌面端生成的[水彩病虫害图谱](docs/media/field-guide.png)和手机端的[出苗视频](docs/media/emergence.mp4)。可在网页上对比两年亩产，也可以下载[品种试验表](docs/media/品种试验.xlsx) 到本地体验。图谱和视频为 AI 生成样例，表格中的亩产为演示数值。

[运行原理](https://xiasheng32.github.io/Soybean-agent/#architecture)结合源码讲解 OpenAI Agents SDK 的运行流程、工具按需加载、MCP 连接复用、Code Mode 和流式输出。

### 图片和视频提示词增强

DeepSeek 会按图片比例补充主体姿态、构图、材质与光线，或按视频时长安排动作和运镜。视频会考虑同步音效。可以指定必须保留的文字、台词或排除项。展开网页回答上方的生成记录即可查看提交的提示词。

未指定画幅时由模型决定，图片使用 `aspect_ratio=auto`，视频省略该参数。明确的比例会传给模型。像素尺寸按宽高比处理，不能指定精确像素。预设价格仅含文生图或文生视频，不含提示词增强，实际费用以平台账单为准。图片每 3 秒、视频每 5 秒查询一次原任务，查询不会重复提交生成请求。

增强通常会增加一次 DeepSeek 文本请求，发送本次创作描述、模型名和所选规格。缺少关键主体、指定文案或要求冲突时，助手会先追问。若增强过程中发起追问，收到补充后会再请求一次 DeepSeek。取消或增强失败时不会提交生成任务。

## 快速开始

使用 macOS 或 Linux，准备 Git、Python 3.13 及以上版本和千问平台 API 密钥。依次运行以下命令。

### 1. 安装

```bash
git clone https://github.com/xiasheng32/Soybean-agent.git SoyBuddy
cd SoyBuddy
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
cp -n .env.example .env
```

如果系统的 `python3` 版本过低，请在创建虚拟环境时改用已安装的 `python3.13` 或 `python3.14`。从旧版升级时，在原环境中重新运行 `python -m pip install -r requirements.txt`，然后重启服务。v0.4.0 统一使用浏览器界面，移除了终端对话入口、语音输入和 3D 生成。沿用原有的数据目录，升级前建议备份。

### 2. 配置

打开根目录下的 `.env`，在 `DASHSCOPE_API_KEY=` 后填写千问平台密钥并保存。该文件只保留在本机。更改密钥后需重启服务。

| 设置 | 用途 |
| --- | --- |
| `DASHSCOPE_API_KEY` | 对话、文生图和文生视频共用千问 AI 平台北京地域密钥。请在模型市场确认已开通需要使用的模型 |
| `EXA_API_KEY` | 可选，用于网页搜索和读取 |

要连接 Notion，请在服务启动后打开本机网页，进入「插件 → MCP」中的 Notion，点击「授权 Notion」，按浏览器提示完成授权。凭据由系统钥匙串保存。

### 3. 启动网页

```bash
python bot02-web.py
```

网页端会自动打开。也可使用 `python bot02-web.py --port 8765 --no-browser`，再打开启动时显示的完整本机链接。网页端左上角的产品名称可跳转到官网。

- **局域网在线人数**　本机网页打开或刷新「插件 → MCP」面板时可查看当前局域网访客人数。同一浏览器的多个标签页只计一人。局域网访客可以在面板顶部查看自己的编号。
- **退出与关服**　在局域网页面输入 `/quit` 只退出当前标签页，保留对话记录。只有本机链接打开的网页能通过 `/quit` 关闭整个服务。

- **命令补全**　在网页输入框开头键入 `/`，按命令前缀或中文说明筛选。用 ↑↓ 选择，Tab 补全，Esc 收起，也可直接点击候选。补全 `/mode ` 后可继续选择权限。输入框下方显示当前模型，点击推理强度可调整档位。
- **文件补全**　在本机网页输入 `@`，按文件名筛选当前 `workspace/` 下的文件和目录。选择目录可继续浏览，文件名含空格时会自动加引号。局域网会话不提供本机文件候选。

- **补充信息**　当模型判断问题缺少关键信息时，输入框上方会展开追问。可点选答案、直接输入，或选完再补充。发送后继续当前回答。等待期间可以切换对话或刷新页面，也可以点击停止。
- **查看处理过程**　处理时用一行显示当前操作和本轮用时。页面直接使用模型和工具的状态更新进度，无需模型单独调用工具汇报。点击箭头可查看工具调用和追问记录，点击具体工具可查看结果摘要、工具耗时和相关来源。准备回复时，明细自动收起。再次展开后，后续输出不会打断阅读。页面不展示分段思考秒数或原始推理。
- **恢复回答**　收到本轮消息后，刷新页面或遇到短暂断线时，页面会同步服务端正在生成的回答，不会重新提交问题或重复执行工具。服务关闭后无法继续尚未完成的任务。
- **调整侧栏宽度**　左右拖动侧栏右边缘。双击分隔线恢复默认宽度，也可以用 Tab 选中分隔线，再按左右方向键微调。浏览器会记住选择的宽度。
- **插件**　点击侧栏「资料空间」下方的「插件」。MCP 显示服务、授权和连接状态，刷新状态不会主动连接服务。Skills 可以预览技能说明，点击「使用此技能」把 `$技能名` 加到草稿开头。Tools 显示生成预设和工具权限。手机上点左箭头返回，按 Esc 逐级退出。
- **输入框**　「＋」中可以添加图片、引用本地文件，回答过程中可以暂停、继续或插队。右侧模型名称和推理强度共用一个入口。主按钮根据当前状态显示发送、停止或排队。
- **选择生成参数**　在「插件 → Tools → 自定义工具」或输入框「＋ → 图片与视频预设」修改默认值。浏览器保存设置，排队问题使用提交时的预设。提示词中明确写出的参数优先。
- **生成与下载**　本机和局域网网页均可生成图片和视频，使用服务端账号额度。提交后自动查询进度，停止回答会停止等待，云端任务仍可能继续并计费。
- **资料空间**　打开侧栏「资料空间」可按类别筛选或搜索图片和视频，点开即可预览和下载。首次使用会收录历史对话中仍存在的生成文件。清空或删除对话后，资料空间中的文件和名称仍会保留。从详情页移除资料不会删除原对话中的文件。本机与各局域网浏览器分别保存资料，上传的参考图不收录。
- **查看引用**　点击回答中带下划线的标题或域名标签，在新标签页打开来源。鼠标悬停在标签上可查看标题和域名。若检索结果未标到具体语句，会在回答末尾显示「检索来源」。

## 使用与权限

| 命令 | 操作 |
| --- | --- |
| `/clear` | 清空当前对话记录，保留会话和标题。网页端会清理上传的图片，资料空间中的文件和已下载的文件不受影响 |
| `/model` | 查看当前对话模型 |
| `/effort high` | 设置推理强度 |
| `/mode 问答模式` | 本地操作只读，支持生成图片和视频。兼容 `/mode qa` |
| `/mode 完全控制` | 允许写入文件、执行命令和编辑已授权的 Notion 页面。兼容 `/mode full` |
| `/quit` | 局域网页面仅退出当前标签页。本机网页关闭整个网页服务 |

对话使用 [DeepSeek-V4.1-Flash](https://platform.qianwenai.com/docs/models/deepseek-v4-1-flash)（`deepseek-v4.1-flash-1214`），支持 Off（关闭思考）、Low、High 和 Max。首次启动使用 High，之后记住上次选择。应用不设单次回答的固定模型轮数或工具调用总次数。长任务可能消耗更多时间和额度，可在网页点击停止。

**默认使用问答模式。** 完全控制模式下，文件改写、命令和 Notion 编辑会自动执行。请仅在可信任务中开启。网页端切换模式仅影响当前页面。

- 默认工作目录为 `workspace/`。本机工具也可访问当前账号有权限访问的其他路径。对话、引用文件的内容、图片及工具结果可能发送至模型服务，请留意敏感信息。
- 网页服务监听所有网络接口。本机链接和局域网链接都包含本次启动的访问凭据。仅在可信网络使用，只将局域网链接交给可信设备。局域网设备可使用服务端账号额度生成图片和视频，也能搜索和读取服务端账号已授权的 Notion 内容。局域网只支持问答模式，不能新建或编辑 Notion 页面、访问主机文件或执行命令。
- 网页端会话与图片存放在运行服务的电脑上，目录为 `~/.local/share/soyagent02/`。本机和局域网浏览器分别存储。服务端默认设置可通过项目中的 `settings.json` 配置。

### 本地工具与 Code Mode

本机问答模式可直接调用 `read`、`ls`、`find`、`grep`。完全控制模式还提供 `write`、`edit` 和 `bash`。这些工具始终可用，媒体、表格与 MCP 工具通过 `load_tools` 按需加载。局域网不提供本机文件、命令或 `codemode`。

参考 [Pi Codemode](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/codemode.md)，助手可在一次 `codemode` 调用中编排多个操作。比如并行读取试验记录，在本地筛选后只返回目标行。

```js
const files = ["东区.txt", "西区.txt"];
const records = await Promise.all(files.map(path => tools.read({path})));
return records.map((s, i) => [files[i], s.split("\n").filter(line => line.includes("亩产"))]);
```

脚本在独立 QuickJS 进程运行，使用 `text(value)` 或 `return` 输出。一次最多 24 次工具调用、4 项并行读取、90 秒，含写入或命令的批次按顺序执行。脚本支持当前权限下的本地工具和已加载的只读 MCP 及表格工具。图片请单独用 `read` 查看。生成、追问、Notion 写入和递归编排不在脚本工具列表中。完全控制下的命令仍可使用当前账号权限，失败或停止不会撤销已完成的写入。

### 添加技能

内置技能位于 `skills/`，本机专用技能放在 `~/.local/share/soyagent02/skills/<name>/SKILL.md`，重启后生效。目录名使用小写英文字母、数字和连字符，必须与文件头的 `name` 一致。每份技能说明不超过 32 KiB，文件和目录不允许使用符号链接。只安装可信内容。

```markdown
---
name: meeting-notes
title: 会议记录
description: 根据会议原文提取决议和待办。
---

按议题整理决定、负责人、截止日期和原文依据。未确认的事项单列。
```

模型只接收可用技能的名称和用途，任务匹配时通过 `load_skill` 读取说明。也可以在问题开头写 `$meeting-notes` 主动选用。技能不会扩展当前工具权限，也不会自动执行脚本。

### 长对话自动压缩

网页端通过千问平台的 [Responses API](https://platform.qianwenai.com/docs/api-reference/chat/openai-responses) 调用 DeepSeek。请求使用 `store=false`。模型窗口为 100 万 tokens，平台会在约 80% 的输入长度处截断上下文。

应用通过 Agents SDK 0.30.0 的 `ModelSettings.context_management` [请求服务端自动压缩](https://developers.openai.com/api/docs/guides/compaction)，触发值设为 700,000 tokens。服务端返回加密压缩项时，后续请求携带最新压缩项和之后的内容。网页保留原始消息和附件，压缩项不显示在对话里。

千问平台暂未在文档中列出该参数。服务明确拒绝时，应用移除该参数重试一次，并在本次服务运行期间记住该模型的兼容性。没有返回压缩项而估算达到 750,000 tokens 时，本地自动缩短早期对话或过长工具结果。摘录可能省略细节，原始聊天记录仍可查看。

## 开发

```bash
python -B -m unittest -q
python -m http.server 8000 --bind 127.0.0.1 --directory docs
```

第一条命令运行离线测试。第二条命令在 [本机 8000 端口](http://127.0.0.1:8000/) 预览官网。官网使用原生 HTML、CSS 和 JavaScript，由 GitHub Pages 从 `main` 分支的 `docs/` 发布。在线页面提供交互演示、示例下载和安装指南。实际对话服务在本机运行。

可选的浏览器回归测试使用本机 Chrome，无需模型密钥。在能加载 `playwright-core` 的 Node.js 环境中运行 `node tests/browser.cjs` 测试网页对话，运行 `node tests/website.cjs` 测试官网产品演示、源码导览与版本切换。可通过 `CHROME_PATH` 和 `PYTHON` 指定可执行文件。

- `bot02-web.py` 是唯一启动入口。
- 成功生成媒体后，工具记录的 `timingsMs` 按毫秒记录提示词准备（含等待补充或恢复）、提交到收到结果、下载保存（`prepare`、`request`、`save`）。如果平台提供完整的[任务时间](https://platform.qianwenai.com/docs/api-reference/image-generation/kling-image-generation/query-result)，还会记录排队和生成（`queue`、`render`）。这两段已包含在 `request` 中。
- `ui/` 包含网页端会话存储、界面代码与[第三方依赖及其许可](ui/vendor/)。
- `docs/assets/` 包含网页端和官网共用的小豆芽形象、动作、[JetBrains Mono](docs/assets/JetBrainsMono-OFL.txt) 及官网背景。官网中文优先使用系统苹方简体。
- 本机和局域网聊天页共用服务端提供的字体，界面西文和代码使用 JetBrains Mono，常用中文和回答正文使用 [Noto Sans SC](ui/vendor/NotoSansSC-OFL.txt)。后者取自 `@fontsource-variable/noto-sans-sc` 6.0.0 的简体中文和拉丁文子集，未收录的字符由系统字体补充。
- [v0.2.2 官网存档](https://xiasheng32.github.io/Soybean-agent/v0.2.2/)保存在 `docs/v0.2.2/`。
- [v0.1.0 官网存档](https://xiasheng32.github.io/Soybean-agent/v0.1.0/)保存在 `docs/v0.1.0/`，可从新版官网页脚切换。对应代码见 [v0.1.0 标签](https://github.com/xiasheng32/Soybean-agent/tree/v0.1.0)。

## 许可证

SoyBuddy 源代码按 [MIT 许可证](LICENSE) 开源。第三方库和字体沿用各自的许可证。使用模型和外部服务仍需遵守对应平台的服务条款。
