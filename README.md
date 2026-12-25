<p align="center">
  <a href="https://xiasheng32.github.io/Soybean-agent/">
    <img src="docs/assets/soybean-wave.png" width="108" alt="小豆芽向你挥手">
  </a>
</p>

<h1 align="center">Soybean agent</h1>
<p align="center">浏览器和终端里的 AI 助手，陪你读文档、做图表、写代码。</p>
<p align="center">
  <strong><a href="https://xiasheng32.github.io/Soybean-agent/">访问中文官网 ↗</a></strong> ·
  <a href="https://xiasheng32.github.io/Soybean-agent/#preview">实机预览</a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="https://github.com/xiasheng32/Soybean-agent/tree/v0.1.0">v0.1.0</a>
</p>

[![四周阅读计划的网页端实机截图](docs/shots/chart.png)](https://xiasheng32.github.io/Soybean-agent/#preview)

## 可以试试

- **交互图表**　输入「做一个交互式阅读计划。用滑块设置每天的阅读页数，用柱状图显示第 1 到第 4 周累计读完的页数。」生成后可调整参数，或导出图表。
- **文档分析**　把自己的表格放进 `workspace/`，输入「帮我分析 @市集销量.xlsx 哪种饮品最受欢迎？」请把文件名换成实际名称。也可以引用 Word、PowerPoint、PDF、图片和文本文件。
- **看图提问**　把图片拖进网页输入框，或在终端输入 `/image "图片路径" 请提取主要信息`。
- **终端操作**　输入 `/` 查看命令，输入 `@` 补全路径。支持切换模型、推理强度和权限模式。

更多实机截图见[表格分析](docs/shots/sheet.png)、[模型选择](docs/shots/models.png)和[Ghostty 终端对话](https://xiasheng32.github.io/Soybean-agent/#terminal)。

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

如果系统的 `python3` 版本过低，请在创建虚拟环境时改用已安装的 `python3.13` 或 `python3.14`。

### 2. 配置

打开根目录下的 `.env`，在 `DASHSCOPE_API_KEY=` 后填写千问平台密钥并保存。该文件只保留在本机。更改密钥后需重启服务。

| 设置 | 用途 |
| --- | --- |
| `DASHSCOPE_API_KEY` | 对话必填。可用模型取决于账号权限 |
| `EXA_API_KEY` | 可选，用于网页搜索和读取 |
| `AMAP_MAPS_API_KEY` | 可选，用于高德天气、地点和驾车路线 |

要连接 Notion，请运行 `python bot02.py --login-notion` 并在浏览器完成授权。凭据由系统钥匙串保存。

### 3. 启动网页或终端

```bash
python bot02-web.py
```

网页端会自动打开。也可使用 `python bot02-web.py --port 8765 --no-browser`，再打开终端显示的完整本机链接。网页端左上角的产品名称可跳转到官网。输入 `/quit` 会关闭当前服务和所有已连接页面。

想留在命令行里，运行以下命令。

```bash
python bot02.py
```

再次打开终端时，进入项目目录并运行 `source .venv/bin/activate` 后即可启动。

## 使用与权限

| 命令 | 操作 |
| --- | --- |
| `/help`、`/tools` | 查看命令和工具 |
| `/model qwen4-max` | 切换模型，也可选 `kimi-k3.1-pro`、`qwen4-35b-a3b` |
| `/effort high` | 设置推理强度，支持的档位随模型变化 |
| `/mode qa` | 问答模式，开放读取和查询工具 |
| `/mode full` | 完全控制模式，允许写入文件、执行命令和编辑已授权的 Notion 页面 |
| `/quit` | 退出当前程序 |

**默认使用问答模式。** 完全控制模式下，改动类操作会自动执行，无需逐次确认。请仅在可信任务中开启。终端会记住选择，结束后建议用 `/mode qa` 切回。网页端切换模式仅影响当前页面。

- 默认工作目录为 `workspace/`。本机工具也可访问当前账号有权限访问的其他路径。对话、引用文件的内容、图片及工具结果可能发送至模型服务，请留意敏感信息。
- 网页服务监听所有网络接口。本机链接和局域网链接都包含本次启动的访问凭据。仅在可信网络使用，只将局域网链接交给可信设备。局域网会话使用受限查询工具，无法访问主机文件、命令和 Notion。
- 网页端会话与图片存放在运行服务的电脑上，目录为 `~/.local/share/soyagent02/`。本机和局域网浏览器分别存储。终端设置保存在本地 `settings.json`。

## 开发

```bash
python -B -m unittest -q
python -m http.server 8000 --bind 127.0.0.1 --directory docs
```

第一条命令运行离线测试。第二条命令在 [本机 8000 端口](http://127.0.0.1:8000/) 预览官网。官网使用原生 HTML、CSS 和 JavaScript，由 GitHub Pages 从 `main` 分支的 `docs/` 发布。在线页面仅提供产品介绍和安装指南，实际对话服务在本机运行。

- `bot02.py` 和 `bot02-web.py` 分别是终端和网页入口。
- `ui/` 包含网页端会话存储、交互图表、界面代码与[第三方依赖及其许可](ui/vendor/)。
- `docs/assets/` 包含网页端和官网共用的小豆芽形象、动作及官网背景。中文优先使用系统苹方简体，西文使用 [JetBrains Mono](docs/assets/JetBrainsMono-OFL.txt)。
