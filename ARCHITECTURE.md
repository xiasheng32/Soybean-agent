# SoyBuddy 架构与维护

在项目根目录运行 `python bot02-web.py`。桌面浏览器和局域网访客共用前端，服务端按访问来源判断可用权限。前端不需要打包。

## 按功能找源码

| 需要修改的功能 | 位置 |
| --- | --- |
| 命令行、端口、打开浏览器和关闭服务 | [bot02-web.py](bot02-web.py) 及 [soybuddy/cli.py](soybuddy/cli.py) |
| 项目路径、工作区、用户数据目录 | [soybuddy/paths.py](soybuddy/paths.py) |
| 请求校验、图片限制、错误和消息编码 | [soybuddy/protocol.py](soybuddy/protocol.py) |
| HTTP 接口、任务队列、登录、在线状态、上传和静态文件 | [soybuddy/web](soybuddy/web/) |
| 模型、单轮执行、计划、上下文、流式输出、引用和工具调度 | [soybuddy/agent](soybuddy/agent/) |
| 读写、命令、文档、文件引用、表格、任务清单 | [soybuddy/tools](soybuddy/tools/) |
| 图片识别、本地图集、创作建议、图片生成和参数 | [soybuddy/media](soybuddy/media/) |
| MCP 服务、供应商配置、技能发现和导入 | [soybuddy/integrations](soybuddy/integrations/) |
| SQLite 会话、计划版本、上下文摘要、资料库 | [soybuddy/storage](soybuddy/storage/) |
| 页面结构、应用状态和事件分发 | [ui/web.html](ui/web.html) 及 [ui/web.js](ui/web.js) |
| 请求与流解析、图标、通用控件、玻璃交互 | [ui/shared](ui/shared/) |
| 首页问候语和节气日期 | [ui/home](ui/home/) |
| 模型选择、补全、追问、任务进度 | [ui/composer](ui/composer/) |
| 消息排版、引用、工具活动、计划卡、表格、附件和滚动 | [ui/chat](ui/chat/) |
| 侧栏宽度、资料空间、插件和模型供应商 | [ui/panels](ui/panels/) |
| 组件样式、窄屏和动效适配 | [ui/styles](ui/styles/) |
| 官网及共用的水彩背景、字体、配色和小豆芽 | [docs](docs/) 及 [docs/assets](docs/assets/) |
| 自动化用例、隔离浏览器服务和压力测试 | [tests](tests/) |

## 一轮对话

1. [ui/web.js](ui/web.js) 根据对话状态选择发送、排队或计划审批。[shared/api.js](ui/shared/api.js) 负责凭据、请求及逐行读取响应。
2. [web/server.py](soybuddy/web/server.py) 验证来源、会话、权限和参数。排队的请求在上一轮保存完毕后再创建，避免读到旧上下文。
3. [storage/chat_store.py](soybuddy/storage/chat_store.py) 创建用户消息和回答占位。审批计划时，最新回答、计划版本和待确认状态在同一写事务中核对并更新。
4. [agent/reply.py](soybuddy/agent/reply.py) 负责一轮的工具、暂停、取消和进度。[agent/tool_loader.py](soybuddy/agent/tool_loader.py) 根据模式筛选工具。前端灰显只负责显示，执行权限由服务端决定。
5. 回答以流式事件交付并写入检查点。断线后页面通过 `/api/open` 恢复正在生成的消息。Plan 提交计划，Build 依据用户确认的版本顺次核验步骤。

## 消息编辑与图片

- [user-message.js](ui/chat/user-message.js) 管理复制和编辑。编辑提交原消息 ID 与新文字，服务端从当前用户的会话取回原附件。[Store.begin_edit](soybuddy/storage/chat_store.py) 在一个事务里建立编辑版对话，只复制被编辑消息之前的历史并重建消息和图片引用。原对话的摘要、后续回答与排队任务不会带入。
- [library.js](ui/panels/library.js) 按选择顺序向草稿添加资料。图片传文件标识，由 [uploads.py](soybuddy/web/uploads.py) 从当前资料库读取并校验。视频由浏览器提取选中的一帧。入队时已读取图片，后续移除资料不影响队列。
- [image_tool.py](soybuddy/media/image_tool.py) 只读取本轮附件和已读的本机图片。历史图集在读取时过滤网络项，保留原库数据。
- [media_prompts.py](soybuddy/media/media_prompts.py) 在发送后根据原话、创作描述、参考图和画幅补充细节，可选建议通过追问控件交给用户决定。普通对话的下一句预测只接收已提交的问答摘录，生图轮次在前后端均跳过预测。

## 页面与样式

[web/assets.py](soybuddy/web/assets.py) 的 `MODULES` 登记可公开的前端模块。新增模块时在对应目录创建文件并使用相对路径导入。保留的旧版短地址会取文件名，因此各目录的公开 JS 文件名需要唯一。

`STYLES` 决定各组件 CSS 的层叠顺序。服务端将它们合并为 `/chat.css`，根据各文件的修改时间、尺寸和响应编码刷新缓存。单独加载的 [glass.css](ui/styles/glass.css) 也用于验证页，负责玻璃质感与无障碍适配。

首页使用静态标志和静态玻璃效果。进入对话后才启用小豆芽的状态动作、滑板和输入框动态高光。[glass.js](ui/shared/glass.js) 负责输入框的边缘折射贴图、光斑跟随和选项切换动画。

`.env`、`settings.json`、`skills/` 和 `workspace/` 仍位于项目根目录。运行中的会话和资料位于 `~/.local/share/soyagent02/`。静态资源只从登记表中读取。

## 回归

在项目根目录运行。浏览器用例需要 Chrome、Node.js 和 `playwright-core`。重新生成合成素材需要 FFmpeg，可用 `FFMPEG` 指定路径。

```bash
export SOY_TEST_FIXTURES="$PWD/workspace/qa-samples"
python -B tests/make_samples.py
python -B -m unittest -q
python -B tests/stress_loop.py
python -B tests/benchmark_loop.py
node tests/browser.cjs
node tests/website.cjs
```

`SOY_TEST_FIXTURES` 让生成器和各套用例共用同一批新样本。省略该变量时使用 `tests/fixtures/`。网页聊天测试通过 `tests/browser_fixture.py` 启动临时实例，模型答复和第三方服务使用模拟数据。
