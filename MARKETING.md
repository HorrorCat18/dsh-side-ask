# 市场文案 · dsh-side-ask

## 一句话（中文）

把追问放进侧边栏：继承主对话上下文，不打断主 Agent，还能顺手盯后台任务。

## 一句话（English）

Ask from the sidebar: answers inherit the conversation, never interrupt the agent — with a live background-job board underneath.

## 长描述（中文）

侧边提问在右侧栏开一条旁注对话。每次提问都会读取主对话日志作为上下文，支持只读的 `read`/`grep`/`glob`、模型与思考等级切换、独立历史线程；下半屏是后台任务面板，自动给任务起中文标题，显示倒计时/卡死提示、下载进度和输出日志，停止时可填原因并选择只注入上下文或让主 Agent 回复。侧问不写入主对话日志。起名结果按任务缓存、只生成一次；设置里能调起名输出、标题长度和工具轮次输出上限，避免无谓的 token 消耗。

## 长描述（English）

Side Ask opens a side conversation in the right sidebar. Every question reads the main conversation log as context, with read-only `read`/`grep`/`glob`, model and reasoning-effort switching, and its own thread history. The lower pane is a background-job board: automatic Chinese titles, countdown/stuck detection, download progress and output logs, plus stop-with-reason that can either inject context or send a message to the main agent. Side asks never write into the main conversation log. Job titles are cached per job, and settings let you cap title output, title length and per-round tool output — so token spend stays predictable.

## 功能亮点

- **上下文继承**：`session.deriveMessages()` 实时读取主对话，包含工具调用与结果（截断）。
- **只读工具**：`read` / `grep` / `glob`，限制在当前工作区；不能写文件或执行命令。
- **模型与思考**：可跟随主对话，也可单独选模型、reasoning effort 和“快速/正常/谨慎”提示词档位。
- **历史线程**：每次侧问独立成线程，标题自动生成，按时间排序，可删除、可继续。
- **后台任务板**：倒计时、卡死标记、下载进度、输出日志、手动重新起名。
- **带原因停止**：停止任务时可选择“只注入上下文”或“发消息让主 Agent 回复”。
- **引用联动**：主对话选中文字可直接插入侧问草稿；后台任务也能一键引用到侧问。
- **可调的 token 预算**：设置里用数字填空调整起名输出（默认 150）、标题长度（默认 6–10 字）和工具轮次每轮输出（默认 8192）；起名按任务缓存、只调一次，「重新起名」才重调。

## Token 经济性（市场可强调）

- **起名只调一次**：标题按 `jobId` 缓存，重开侧边栏、刷新页面都不再请求模型；只有手动「重新起名」才重调。
- **起名很省**：只带最近 12k 字符上下文 + 150 tokens 输出上限，且用“快速”提示；能在设置里继续调低。
- **不额外起 Agent 轮次**：侧问直接调模型，不 fork Session；只读工具按需调用，不写主对话。
- **用量可见**：每条回答下面显示 token 用量，方便判断哪次问得贵。
- **上限可调**：起名输出、标题长度、工具轮次输出都能用数字填空改，并带「恢复默认」。

## 安装

当前只通过 [GitHub Releases](https://github.com/HorrorCat18/dsh-side-ask/releases/latest) 分发，暂未发布到 npm。下载 Release 源码解压后执行：

```bash
cd dsh-side-ask-1.1
dsh plugin --profile web add "$PWD"
```

要求 DSH `>= 0.2.2-alpha.2`，web profile。

## 适用场景

- 主 Agent 正在跑长任务，你想问一句但不希望打断它。
- 需要快速查一下工作区里的文件/符号，又不想让主对话多一轮工具调用。
- 同时盯着几个后台任务：哪个在倒计时、哪个像卡死、哪个能停。
- 选中一段代码或日志，直接追问，不用复制粘贴。

## 已知边界

- 工具只读：不能修改文件、不能执行命令。
- 倒计时/下载进度是从命令和输出里解析的启发式，解析不到就当普通任务。
- 选择“发消息并让主 Agent 回复”会先停掉主 Agent 当前这轮思考。
- 侧问线程与任务标题缓存在浏览器 `localStorage`，换浏览器/清站点数据会丢。

## 截图建议（市场会自动从 README 抓图）

1. 侧边提问的历史列表 + 下半屏后台任务。
2. 一条带蓝色引文的侧问线程。
3. 后台任务卡片：倒计时/下载进度 + 日志展开。
