# 侧边提问 · dsh-side-ask

> 把追问放进侧边栏：继承主对话上下文，不打断主 Agent，还能顺手盯后台任务。
>
> 完整市场文案（中英双语、功能亮点、Token 经济性）见 [MARKETING.md](MARKETING.md)。

右侧边栏的「侧边提问」页签：点开后先看历史提问列表，再新建或继续一条；回答读取主对话上下文，但不写入、不打断主对话。输入卡片按 DSH 主输入框的样式做（圆角卡片、无边框输入区、只读标识、模型名、蓝色圆形发送键）。

## 安装

当前只通过 [GitHub Releases](https://github.com/HorrorCat18/dsh-side-ask/releases/latest) 分发，暂未发布到 npm。

从 Releases 下载 `Source code (zip)` 并解压，然后在解压目录执行：

```bash
cd dsh-side-ask-1.1
dsh plugin --profile web add "$PWD"
```

也可以直接克隆仓库，后续更新更方便：

```bash
git clone https://github.com/HorrorCat18/dsh-side-ask.git
cd dsh-side-ask
dsh plugin --profile web add "$PWD"
```

要求 DSH `>= 0.2.2-alpha.2`，web profile。

## 用法

1. 刷新一次页面（插件装好后浏览器半边需要重新加载）。
2. 点输入框右侧的「侧边提问」气泡按钮，或从右侧边栏 `+` 指南页选「侧边提问」。
3. 页签首先显示历史列表：点一条继续追问，鼠标悬停可删除；点「新提问」开一条空白线程。
4. Enter 发送、Shift+Enter 换行；回答流式显示，可停止；输入卡片左下 `+` 也是「新提问」。
5. 每条问题和回答下方显示时间（当天 `HH:MM`，跨天 `M/D HH:MM`）；鼠标悬停消息出现复制按钮，复制成功短暂变成对勾。
6. 在主对话里选中文字，浮出的动作条里除了「引用文本」还有「侧边提问」；点它会打开侧边提问的新建输入框，并把选中文本作为**蓝色引文**放进去，你可以继续补充自己的问题再发送。
7. 输入卡片右下角可切换**模型**和**思考等级**：默认跟随主对话的模型与思考等级；切换后只影响这条侧边提问，并记住在本会话里。旧版本保存的模型覆盖会自动迁回「跟随主对话」（新版本用 `modelExplicit` 标记区分手动选择），防止早期手选的 provider 一直生效。思考等级按所选模型实际支持的档位列出（模型不支持时只显示「模型默认」）；回答上方可展开/折叠模型思考过程。

> 改宿主 `index.js` 后需要重启 `dsh web` 才生效；只改 `client.js` 刷新页面即可。

## 历史与存储

- 每条侧边提问是一个独立线程，标题由第一条问题自动截取；按最近更新排序。
- 存在浏览器 `localStorage` 的 `dsh.side-ask.threads.v2.<sessionId>`，按主对话 SessionId 隔离；旧版单线程键 `dsh.side-ask.thread.v1.*` 会自动迁移成一条历史。
- 刷新页面后默认回到历史列表；侧边提问的问答不写入 Session 日志，也不出现在主对话里。

## 请求上限设置

「新提问」按钮右侧的齿轮打开设置，可调整：

- 后台任务起名输出上限（默认 150 tokens，范围 16–2048）；
- 工具轮次每轮输出上限（默认 8192 tokens，范围 256–65536）。

每次请求会先从预设上限里预留约 15%（最少 256、最多 4096 tokens）作为余量；模型用到接近上限时就弹出「本轮输出接近上限」询问是否继续。继续后这一轮不再受上限约束，下一轮重新按设置计算。如果额度全花在思考过程上、用户选择不继续，已显示的思考过程也会保留，不会整条消失。

数字直接填，保存后对之后的请求生效；「恢复默认」把两个输入框填回默认值，再点保存。设置存在浏览器 `localStorage` 的 `dsh.side-ask.limits.v1`。

## 侧边提问 + 后台任务分栏

侧边提问页签现在是上下分栏：上半部分是历史/对话，下半部分是后台任务；中间的分隔条可以上下拖动，比例存在 `localStorage` 的 `dsh.side-ask.split-ratio.v1`。指南页不再单独提供「后台任务」入口，任务统一在侧边提问下半部分查看。

后台任务栏在有任务时自动展开；一旦展开过，任务结束或清空后也不会自动收起，面板会保持展开，由右下角的收起按钮手动收起，避免任务短暂出现又结束时面板闪出闪回。

## 后台任务页签

右侧栏新增「后台任务」页签（指南页里的第二张卡片），只列当前主对话的 DSH 后台任务（`ctx.jobs`）：

- 每张卡显示任务名（命令）、状态、开始时间与已运行时长；展开可看输出日志（尾部 20KB，自动刷新）。
- 倒计时：从 `sleep 60`、`1m 15s timer` 这类命令/进度里解析时长，按 `startedAt` 显示剩余时间；超过 deadline 后 5 秒仍无输出/状态变化 → 标「疑似卡死」。
- 下载：命令或输出里出现 curl/wget/aria2/git clone 等，解析 `%`、速度、ETA 显示进度条；解析不到就显示「进度未知」。
- 停止：弹窗可选填原因；再选通知方式——
  - 只注入上下文（`agent.inject`，不触发回答）；
  - 发消息并让主 Agent 回复（先 `agent.cancel` 停掉当前思考，再 `agent.followup`）。
- 引用：每张卡的「侧边提问」把任务名、状态、命令和最近输出作为蓝色引文插进侧边提问草稿，不自动发送。

> 倒计时/下载都是启发式解析（label + 输出），DSH 的 JobView 没有结构化字段；解析不到就当普通任务。

## 选中文字动作

主对话选中文字时，原「引用文本」动作由 `message-quotes` 注册在 `conversation.chat.text-interaction` 的 `quote` 键上。本插件在该键上以 `priority: -1` 覆盖同一表面，渲染两个按钮：

- **引用文本**：调用 `inputActions.insertQuote(text)`，保持原行为；
- **侧边提问**：打开新建侧问输入框，把选中文本作为蓝色引文插入（可移除），用户补充文字后发送；发送时引文会以 `> 引用` 进入模型可见的问题，并在消息里按主对话同款蓝色引文渲染。

只有这两个按钮同时存在时才覆盖；如果本插件被禁用，原「引用文本」自动恢复。

## 只读与联网工具

侧边提问可以调用这些工具：

- `list`：列出工作区内的目录；
- `read`：读工作区内的 UTF-8 文本文件，返回带行号的片段；
- `grep`：在工作区内按正则搜索，返回 `路径:行号: 内容`；
- `glob`：按 glob 列出工作区文件；
- `web_search`：通过宿主 `ctx.web.search()` 搜索网页，返回摘要和来源链接；
- `web_fetch`：通过宿主 `ctx.web.fetch()` 抓取一个 URL 的正文。

文件工具由宿主 `index.js` 直接实现（`runReadTool` / `runGrepTool` / `runGlobTool`），只读 `ctx.fs`，并用 `fs.contains()` 把路径限制在当前 Session 的工作区内；网页工具走 `ctx.web`，需要 DSH 配置了可用的搜索/抓取提供方。没有写文件、删除、执行命令的能力。工具调用进度会以「读取 xxx / 搜索 xxx」的形式显示在输入卡片上方。

## 侧问能执行的动作（工具）

在侧边对话里明确要求时，模型会调用这些会改状态的工具（不需要手动点按钮）：

- `job_list`：列出当前主对话 Session 的后台任务（id、状态、开始时间、命令）；
- `job_stop(jobId, reason)`：停止该 Session 下的一个后台任务，并把「用户从侧边停止了任务 + 原因」发给主对话。停止由插件宿主直接调用 `ctx.jobs.kill()`，不依赖主对话状态；通知主对话时先 `agent.cancel({kind:'user'}, {keepInbox:true})` 中止当前轮再 `agent.followup()`，保证主对话无论空闲/思考/流式输出都能马上看到原因（已排队的收件箱消息保留）；
- `send_to_main(message, wake)`：把用户在侧问里定的方案/指令发给主对话。`wake=true`（默认）时，主对话运行中用 `agent.steer()` 下一步看到，空闲时用 `agent.followup()` 开新一轮；`wake=false` 只 `agent.inject()` 进上下文不唤醒。

模型只在用户明确要求停止某个任务或明确要求转告主对话时才调用；`job_stop` 必须带用户给出的原因。侧问自己不能擅自停任务或给主对话发指令。

## 上下文从哪来

宿主半边在每次提问时调用 `session.deriveMessages()`，取主对话的 user / assistant / tool 消息：

- 丢掉 system / developer 消息与推理块，避免把主 Agent 的工具权限带进侧边提问；
- 历史消息完整继承，不再按字符预算截断（只对图片占位、丢弃推理块）；
- 自动修剪工具调用配对（开头孤立结果、结尾未完成的 tool-call、无主的结果）；
- 侧边提问使用独立的系统提示：明确没有工具权限、不接管主对话；
- 模型沿用主对话最近一次请求的 `provider/model`，读不到时退回默认模型。

侧边提问不 `append` 任何 Session 事件，所以主对话日志、主 Agent 的下一步都不受影响。

## 接口

`POST /dsh-side-ask/rpc/ask`，请求体：

```json
{ "sessionId": "session-…", "question": "…", "history": [{ "role": "user", "text": "…" }] }
```

响应为 SSE（`text/event-stream`），事件类型：

```json
{"type":"meta","provider":"deepseek-official","model":"deepseek-flash","inherited":12}
{"type":"delta","text":"…"}
{"type":"done"}
{"type":"error","message":"…"}
```

`GET /dsh-side-ask/rpc/session?sessionId=…` 只读返回 `{ provider, model }`，供输入卡片右下角显示主对话当前模型；宿主旧版本没有这个接口时，前端退回「与主对话同模型」。

`GET /dsh-side-ask/rpc/models` 返回可选的 `{ providers: [{ id, name, models: [{ id, name }] }] }`。

`GET /dsh-side-ask/rpc/model?provider=…&model=…` 返回该模型的 `reasoning.efforts`（思考等级）与上下文信息；模型不支持思考等级时 `reasoning` 为 `null`。

## 文件

| 文件 | 作用 |
| --- | --- |
| `index.js` | 宿主：读主对话日志、拼上下文、调 `ctx.llm.stream`、SSE、会话模型查询 |
| `client.js` | 浏览器：历史列表 / 线程页、DSH 样式输入卡片、流式渲染 |
| `cordis.patch.yml` | bundle 插入行 |
| `locale/*.json` | 插件管理器的标题与描述 |
| `icon.svg` | 插件图标 |


## 开发

- 只改 `client.js`：刷新页面即可。
- 改 `index.js`：在插件管理器里关闭再开启 `dsh-side-ask`（或重启 `dsh web`）。
- 语法检查：`npm run check`。
- 发布步骤见 [PUBLISHING.md](PUBLISHING.md)。
