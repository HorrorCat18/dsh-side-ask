# 市场文案 · dsh-side-ask

## 一句话（中文）

把追问放进侧边栏：继承主对话上下文，不打断主 Agent，还能顺手盯后台任务。

## 一句话（English）

Ask from the sidebar: answers inherit the conversation, never interrupt the agent — with a live background-job board underneath.

## 长描述（中文）

侧边提问在右侧栏开一条旁注对话。每次提问都会读取主对话日志作为上下文，支持只读的 `read`/`grep`/`glob`、模型与思考等级切换、独立历史线程；下半屏是后台任务面板，自动给任务起中文标题，显示倒计时/卡死提示、下载进度和输出日志，停止时可填原因并选择只注入上下文或让主 Agent 回复。侧问不写入主对话日志。

## 长描述（English）

Side Ask opens a side conversation in the right sidebar. Every question reads the main conversation log as context, with read-only `read`/`grep`/`glob`, model and reasoning-effort switching, and its own thread history. The lower pane is a background-job board: automatic Chinese titles, countdown/stuck detection, download progress and output logs, plus stop-with-reason that can either inject context or send a message to the main agent. Side asks never write into the main conversation log.

## 功能亮点

- **上下文继承**：`session.deriveMessages()` 实时读取主对话，包含工具调用与结果（截断）。
- **只读工具**：`read` / `grep` / `glob`，限制在当前工作区；不能写文件或执行命令。
- **模型与思考**：可跟随主对话，也可单独选模型、reasoning effort 和“快速/正常/谨慎”提示词档位。
- **历史线程**：每次侧问独立成线程，标题自动生成，按时间排序，可删除、可继续。
- **后台任务板**：倒计时、卡死标记、下载进度、输出日志、手动重新起名。
- **带原因停止**：停止任务时可选择“只注入上下文”或“发消息让主 Agent 回复”。
- **引用联动**：主对话选中文字可直接插入侧问草稿；后台任务也能一键引用到侧问。

## 安装

```bash
# 发布到 npm 后
dsh plugin --profile web add dsh-side-ask

# 本地开发
dsh plugin --profile web add /home/hithcat/下载/dsh-side-ask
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
