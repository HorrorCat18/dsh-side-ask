/**
 * 侧边提问 · dsh-side-ask —— 浏览器半边
 * ============================================================================
 *
 * 结构（对齐反重力的侧边提问）：
 *   1. 点输入框右侧的「侧边提问」按钮 → 右侧边栏页签先显示历史列表；
 *   2. 历史列表按最近更新排序，点一条继续追问，垃圾桶删除；
 *   3. 「新提问」进入空白线程；发送第一条问题后自动生成标题；
 *   4. 线程里的输入框按 DSH 主输入框的样式做：圆角卡片、无边框输入区、
 *      左下 + / 只读标识，右下模型与蓝色圆形发送键；
 *   5. 每次提问都把当前 Session 的 id 和本线程历史发给宿主，宿主读主对话
 *      日志拼上下文、流式回答；侧边提问不写入主对话。
 *
 * 线程按 SessionId 存在 localStorage（v2 多线程；v1 单线程自动迁移）。
 */

window.__ModuleLoader__.load({
  id: 'dsh-side-ask',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    /** 与宿主 index.js 的 ROUTE_PATH 必须一致。 */
    const ROUTE_ASK = '/dsh-side-ask/rpc/ask'
    const ROUTE_SESSION = '/dsh-side-ask/rpc/session'
    const ROUTE_MODELS = '/dsh-side-ask/rpc/models'
    const ROUTE_MODEL_INFO = '/dsh-side-ask/rpc/model'
    const ROUTE_JOBS = '/dsh-side-ask/rpc/jobs'
    const ROUTE_JOB_OUTPUT = '/dsh-side-ask/rpc/job-output'
    const ROUTE_JOB_STOP = '/dsh-side-ask/rpc/job-stop'
    /** 语言命名空间。 */
    const NS = 'sideAsk'
    /** 右侧边栏的页签类型（kind 与实现 id）。 */
    const KIND = 'sideask'
    const TAB_ID = 'dsh-side-ask'
    const JOBS_TAB_ID = 'dsh-side-ask-jobs'
    const JOBS_KIND = 'sideask-jobs'
    const JOBS_POLL_MS = 1500
    const SPLIT_STORAGE = 'dsh.side-ask.split-ratio.v1'
    const JOB_TITLES_KEY = 'dsh.side-ask.job-titles.v1'
    const ROUTE_JOB_TITLE = '/dsh-side-ask/rpc/job-title'
    const ROUTE_JOB_CLEAR = '/dsh-side-ask/rpc/job-clear'
    const ROUTE_TOKEN_DECISION = '/dsh-side-ask/rpc/token-decision'
    const LIMITS_KEY = 'dsh.side-ask.limits.v1'
    const DEFAULT_LIMITS = { titleMaxTokens: 150, titleMinChars: 6, titleMaxChars: 10, roundMaxTokens: 8192 }

    function clampTokenLimit(value, min, max, fallback) {
      const number = Math.floor(Number(value))
      return Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : fallback
    }

    const requestLimits = { ...DEFAULT_LIMITS }
    try {
      const raw = JSON.parse(window.localStorage.getItem(LIMITS_KEY) ?? 'null')
      requestLimits.titleMaxTokens = clampTokenLimit(raw?.titleMaxTokens, 16, 2048, DEFAULT_LIMITS.titleMaxTokens)
      requestLimits.titleMinChars = clampTokenLimit(raw?.titleMinChars, 1, 12, DEFAULT_LIMITS.titleMinChars)
      requestLimits.titleMaxChars = Math.max(
        requestLimits.titleMinChars,
        clampTokenLimit(raw?.titleMaxChars, 1, 20, DEFAULT_LIMITS.titleMaxChars)
      )
      requestLimits.roundMaxTokens = clampTokenLimit(raw?.roundMaxTokens, 256, 65536, DEFAULT_LIMITS.roundMaxTokens)
    } catch {
      /* 坏数据用默认 */
    }

    function saveRequestLimits(next) {
      requestLimits.titleMaxTokens = clampTokenLimit(next?.titleMaxTokens, 16, 2048, DEFAULT_LIMITS.titleMaxTokens)
      requestLimits.titleMinChars = clampTokenLimit(next?.titleMinChars, 1, 12, DEFAULT_LIMITS.titleMinChars)
      requestLimits.titleMaxChars = Math.max(
        requestLimits.titleMinChars,
        clampTokenLimit(next?.titleMaxChars, 1, 20, DEFAULT_LIMITS.titleMaxChars)
      )
      requestLimits.roundMaxTokens = clampTokenLimit(next?.roundMaxTokens, 256, 65536, DEFAULT_LIMITS.roundMaxTokens)
      try {
        window.localStorage.setItem(LIMITS_KEY, JSON.stringify(requestLimits))
      } catch {
        /* 存不下只影响下次启动 */
      }
    }

    /** 后台任务的人话标题（jobId → title），跨会话共用，最多保留 300 条。 */
    const jobTitles = new Map()
    try {
      const raw = JSON.parse(window.localStorage.getItem(JOB_TITLES_KEY) ?? 'null')
      for (const [id, title] of Object.entries(raw ?? {})) {
        if (typeof title === 'string' && title.trim()) jobTitles.set(id, title)
      }
    } catch {
      /* 坏数据当空 */
    }

    function saveJobTitles() {
      try {
        const out = {}
        let count = 0
        for (const [id, title] of jobTitles) {
          if (count >= 300) break
          out[id] = title
          count += 1
        }
        window.localStorage.setItem(JOB_TITLES_KEY, JSON.stringify(out))
      } catch {
        /* 存不下只影响下次显示 */
      }
    }
    /** 本地存储。 */
    const STORAGE_V2 = 'dsh.side-ask.threads.v2.'
    const STORAGE_V1 = 'dsh.side-ask.thread.v1.'
    const STORAGE_PREFS = 'dsh.side-ask.prefs.v1.'
    const MAX_THREADS = 40
    const MAX_ITEMS = 40

    // ── 文案 ────────────────────────────────────────────────────────────────

    const ZH = {
      'tab.title': '侧边提问',
      'open.label': '侧边提问',
      'open.tooltip': '侧边提问：就当前主对话提问（不会打断主对话）',
      'guide.title': '侧边提问',
      'guide.description': '就当前主对话追问，回答继承上下文但不写回主对话。',
      'history.title': '侧边提问',
      'history.new': '新提问',
      'settings.title': '设置',
      'settings.namingSection': '任务命名引擎',
      'settings.toolSection': '工具轮次',
      'settings.titleLimit': '输出上限',
      'settings.roundLimit': '每轮输出上限',
      'settings.titleMin': '名称长度下限',
      'settings.titleMax': '名称长度上限',
      'settings.default': '默认 {value}',
      'settings.hint': '单位 tokens；每一轮回答单独计算，不跨轮累计。',
      'limit.title': '本轮输出接近上限',
      'limit.body': '本轮已用 {used} tokens，预设上限 {limit}；已提前预留 {reserve} tokens 作为余量，因此现在询问是否继续。要继续回答吗？继续后这一轮不再受这个上限约束。',
      'limit.partial': '已写出的部分会保留，追加后接着往下写。',
      'limit.add': '追加 token',
      'limit.decline': '放弃',
      'settings.reset': '恢复默认',
      'settings.cancel': '取消',
      'settings.save': '保存',
      'history.empty.title': '还没有侧边提问',
      'history.empty.body': '点「新提问」，就当前主对话问一个问题。回答会读取主对话的上下文。',
      'history.empty.action': '新提问',
      'history.streaming': '回答中…',
      'history.delete': '删除这条提问',
      'thread.back': '返回历史',
      'thread.newTitle': '新提问',
      'thread.delete': '删除这条提问',
      'thread.context': '继承主对话',
      'thread.inherited': '已继承 {count} 条消息',
      'thread.example1': '总结一下目前的进展',
      'thread.example2': '接下来最该做什么？',
      'thread.empty.title': '就主对话提问',
      'thread.empty.body': '回答会读取当前会话的上下文，但不会写入主对话，也不会打断主对话继续执行。',
      'composer.placeholder': '问一句…（Enter 发送，Shift+Enter 换行）',
      'composer.send': '发送',
      'composer.stop': '停止',
      'composer.new': '新提问',
      'composer.readonly': '只读',
      'composer.readonly.tooltip': '侧边提问只读主对话：不改文件，也不写入主对话',
      'composer.modelFallback': '与主对话同模型',
      'menu.model': '模型',
      'menu.follow': '跟随主对话',
      'menu.effort': '思考等级',
      'menu.effortDefault': '模型默认',
      'menu.noEffort': '该模型不支持思考等级',
      'menu.noRoute': '主对话模型未知',
      'menu.loading': '加载中…',
      'menu.failed': '加载失败',
      'status.thinking': '正在读主对话并回答…',
      'status.stopped': '已停止',
      'msg.copy': '复制',
      'msg.copied': '已复制',
      'depth.label': '思考程度',
      'depth.quick': '快速',
      'depth.normal': '正常',
      'depth.careful': '谨慎',
      'depth.quick.hint': '直接回答，适合起名/简单问题',
      'depth.normal.hint': '不额外注入提示',
      'depth.careful.hint': '多检查上下文与逻辑',
      'msg.truncated': '回答达到输出上限，以上是已生成的部分。',
      'reasoning.title': '思考过程',
      'reasoning.thinking': '思考中…',
      'reasoning.count': '{count} 字',
      'msg.usage': '用量 {total}',
      'msg.usage.title': '输入 {input} · 输出 {output}',
      'select.quote': '引用文本',
      'select.ask': '侧边提问',
      'quote.remove': '移除引用',
      'jobs.title': '后台任务',
      'jobs.desc': '查看当前对话的后台任务、倒计时、下载进度和输出日志。',
      'jobs.empty': '当前对话没有后台任务',
      'jobs.refresh': '刷新',
      'jobs.rename': '重新起名',
      'jobs.clearDone': '清空已完成任务',
      'jobs.collapse': '收起后台任务',
      'jobs.expand': '展开后台任务',
      'jobs.logs': '日志',
      'jobs.hideLogs': '收起日志',
      'jobs.quote': '侧边提问',
      'jobs.stop': '停止',
      'jobs.stuck': '疑似卡死',
      'jobs.stuck.body': '倒计时已结束，但任务没有新的输出或状态变化。',
      'jobs.timer': '倒计时',
      'jobs.remaining': '剩余 {time}',
      'jobs.overdue': '已超时 {time}',
      'jobs.download': '下载进度',
      'jobs.download.unknown': '进度未知',
      'jobs.eta': '剩余 {eta}',
      'jobs.started': '开始于 {time}',
      'jobs.elapsed': '已运行 {time}',
      'jobs.ran': '运行 {time}',
      'jobs.status.running': '运行中',
      'jobs.status.stopping': '停止中',
      'jobs.status.completed': '已完成',
      'jobs.status.killed': '已停止',
      'jobs.status.failed': '失败',
      'jobs.stop.title': '停止后台任务',
      'jobs.stop.reason': '停止原因（可空）',
      'jobs.stop.reasonPlaceholder': '例如：下载卡住了，先停掉',
      'jobs.stop.notify': '停止后怎么通知主对话',
      'jobs.stop.inject': '只注入上下文（不触发回答）',
      'jobs.stop.message': '发消息并让主 Agent 回复（会先停掉当前思考）',
      'jobs.stop.confirm': '停止任务',
      'jobs.stop.cancel': '取消',
      'jobs.stop.failed': '停止失败',
      'jobs.noOutput': '（暂无输出）',
      'jobs.quote.title': '后台任务',
      'jobs.quote.status': '状态：{status}',
      'jobs.quote.command': '命令：{command}',
      'jobs.quote.output': '最近输出：',
      'error.label': '侧边提问失败',
      'time.justNow': '刚刚',
      'time.minutesAgo': '{n} 分钟前',
      'time.hoursAgo': '{n} 小时前',
      'time.daysAgo': '{n} 天前'
    }

    const EN = {
      'tab.title': 'Side ask',
      'open.label': 'Side ask',
      'open.tooltip': 'Side ask: ask about this conversation without interrupting it',
      'guide.title': 'Side ask',
      'guide.description': 'Ask a follow-up about this conversation without writing into it.',
      'history.title': 'Side ask',
      'history.new': 'New question',
      'settings.title': 'Settings',
      'settings.namingSection': 'Task naming engine',
      'settings.toolSection': 'Tool rounds',
      'settings.titleLimit': 'Output limit',
      'settings.roundLimit': 'Per-round output limit',
      'settings.titleMin': 'Title length min',
      'settings.titleMax': 'Title length max',
      'settings.default': 'Default {value}',
      'settings.hint': 'Tokens; counted per answer round, never accumulated across rounds.',
      'limit.title': 'This round is approaching its output limit',
      'limit.body': 'This round used {used} of {limit} tokens; {reserve} tokens are reserved as headroom, so you are being asked now. Continue? The rest of this round will ignore that limit.',
      'limit.partial': 'What is already written stays; the answer continues from there.',
      'limit.add': 'Add tokens',
      'limit.decline': 'Stop here',
      'settings.reset': 'Reset defaults',
      'settings.cancel': 'Cancel',
      'settings.save': 'Save',
      'history.empty.title': 'No side questions yet',
      'history.empty.body': 'Choose “New question” and ask something about this conversation. Answers read its context.',
      'history.empty.action': 'New question',
      'history.streaming': 'Answering…',
      'history.delete': 'Delete this question',
      'thread.back': 'Back to history',
      'thread.newTitle': 'New question',
      'thread.delete': 'Delete this question',
      'thread.context': 'Inherits this chat',
      'thread.inherited': '{count} messages inherited',
      'thread.example1': 'Summarize the progress so far',
      'thread.example2': 'What should happen next?',
      'thread.empty.title': 'Ask about this chat',
      'thread.empty.body': 'Answers read the current conversation, but nothing is written back and the main agent keeps running.',
      'composer.placeholder': 'Ask a side question… (Enter to send, Shift+Enter for a newline)',
      'composer.send': 'Send',
      'composer.stop': 'Stop',
      'composer.new': 'New question',
      'composer.readonly': 'Read only',
      'composer.readonly.tooltip': 'Side asks only read this chat: no file changes and nothing written back',
      'composer.modelFallback': 'Same model as this chat',
      'menu.model': 'Model',
      'menu.follow': 'Follow this chat',
      'menu.effort': 'Reasoning effort',
      'menu.effortDefault': 'Model default',
      'menu.noEffort': 'This model has no reasoning levels',
      'menu.noRoute': 'The chat model is unknown',
      'menu.loading': 'Loading…',
      'menu.failed': 'Failed to load',
      'status.thinking': 'Reading this chat and answering…',
      'status.stopped': 'Stopped',
      'msg.copy': 'Copy',
      'msg.copied': 'Copied',
      'depth.label': 'Thinking depth',
      'depth.quick': 'Quick',
      'depth.normal': 'Normal',
      'depth.careful': 'Careful',
      'depth.quick.hint': 'Answer directly; good for naming and simple questions',
      'depth.normal.hint': 'No extra prompt',
      'depth.careful.hint': 'Re-check context and logic',
      'msg.truncated': 'The answer hit the output limit; this is the partial response.',
      'reasoning.title': 'Thinking',
      'reasoning.thinking': 'Thinking…',
      'reasoning.count': '{count} chars',
      'msg.usage': 'Usage {total}',
      'msg.usage.title': 'Input {input} · output {output}',
      'select.quote': 'Quote',
      'select.ask': 'Side ask',
      'quote.remove': 'Remove quote',
      'jobs.title': 'Background jobs',
      'jobs.desc': 'Inspect this conversation\'s background jobs, timers, download progress and output logs.',
      'jobs.empty': 'No background jobs in this conversation',
      'jobs.refresh': 'Refresh',
      'jobs.rename': 'Rename all',
      'jobs.clearDone': 'Clear finished jobs',
      'jobs.collapse': 'Collapse jobs',
      'jobs.expand': 'Expand jobs',
      'jobs.logs': 'Logs',
      'jobs.hideLogs': 'Hide logs',
      'jobs.quote': 'Side ask',
      'jobs.stop': 'Stop',
      'jobs.stuck': 'Possibly stuck',
      'jobs.stuck.body': 'The countdown has ended but the job produced no new output or status change.',
      'jobs.timer': 'Countdown',
      'jobs.remaining': '{time} left',
      'jobs.overdue': '{time} overdue',
      'jobs.download': 'Download',
      'jobs.download.unknown': 'Progress unknown',
      'jobs.eta': '{eta} left',
      'jobs.started': 'Started {time}',
      'jobs.elapsed': 'Running {time}',
      'jobs.ran': 'Ran {time}',
      'jobs.status.running': 'Running',
      'jobs.status.stopping': 'Stopping',
      'jobs.status.completed': 'Completed',
      'jobs.status.killed': 'Stopped',
      'jobs.status.failed': 'Failed',
      'jobs.stop.title': 'Stop background job',
      'jobs.stop.reason': 'Reason (optional)',
      'jobs.stop.reasonPlaceholder': 'e.g. the download is stuck, stop it',
      'jobs.stop.notify': 'How to notify the main conversation',
      'jobs.stop.inject': 'Inject context only (no reply)',
      'jobs.stop.message': 'Send a message and let the main agent reply (stops current thinking first)',
      'jobs.stop.confirm': 'Stop job',
      'jobs.stop.cancel': 'Cancel',
      'jobs.stop.failed': 'Failed to stop',
      'jobs.noOutput': '(no output yet)',
      'jobs.quote.title': 'Background job',
      'jobs.quote.status': 'Status: {status}',
      'jobs.quote.command': 'Command: {command}',
      'jobs.quote.output': 'Recent output:',
      'error.label': 'Side ask failed',
      'time.justNow': 'just now',
      'time.minutesAgo': '{n} min ago',
      'time.hoursAgo': '{n} h ago',
      'time.daysAgo': '{n} d ago'
    }

    // ── 状态（按 SessionId）─────────────────────────────────────────────────

    const sessions = new Map()
    const listeners = new Map()

    function blankSession() {
      return {
        threads: [],
        activeId: null,
        /** 'history' | 'thread'，不落盘：刷新后总是先回到历史。 */
        view: 'history',
        route: null,
        routeLoading: false,
        openIntent: null,
        pendingQuote: null,
        /** 从主对话点「侧边提问」带引用进来时置真：让侧问输入框聚焦一次。 */
        focusQuote: false,
        prefs: { provider: null, model: null, reasoningEffort: null, depth: 'normal', modelExplicit: false },
        catalog: null,
        catalogLoading: false,
        modelInfo: new Map(),
        revision: 0
      }
    }

    function cleanItems(items, fallbackAt) {
      if (!Array.isArray(items)) return []
      const fallback = Number(fallbackAt) || Date.now()
      return items
        .filter(
          (item) =>
            item &&
            (item.role === 'user' || item.role === 'assistant') &&
            ((typeof item.text === 'string' && item.text.trim())
              || (typeof item.quote === 'string' && item.quote.trim()))
        )
        .slice(-MAX_ITEMS)
        .map((item) => ({
          role: item.role,
          text: typeof item.text === 'string' ? stripToolMarkup(item.text) : '',
          ...(typeof item.quote === 'string' && item.quote.trim() ? { quote: item.quote } : {}),
          ...(sanitizeUsage(item.usage) ? { usage: sanitizeUsage(item.usage) } : {}),
          at: Number(item.at) || fallback
        }))
    }

    function cleanThreads(raw) {
      if (!Array.isArray(raw)) return []
      const seen = new Set()
      const threads = []
      for (const value of raw) {
        if (!value || typeof value.id !== 'string' || seen.has(value.id)) continue
        seen.add(value.id)
        const items = cleanItems(value.items, Number(value.updatedAt) || Number(value.createdAt))
        if (items.length === 0) continue
        threads.push({
          id: value.id,
          title: typeof value.title === 'string' && value.title.trim() ? value.title : items[0].text.slice(0, 42),
          createdAt: Number(value.createdAt) || Date.now(),
          updatedAt: Number(value.updatedAt) || Number(value.createdAt) || Date.now(),
          items,
          error: null,
          meta: null,
          streaming: false,
          controller: null
        })
      }
      threads.sort((a, b) => b.updatedAt - a.updatedAt)
      return threads.slice(0, MAX_THREADS)
    }

    function loadSession(sessionId) {
      const state = blankSession()
      try {
        const raw = JSON.parse(window.localStorage.getItem(STORAGE_V2 + sessionId) ?? 'null')
        state.threads = cleanThreads(raw?.threads)
      } catch {
        /* 坏数据按空处理 */
      }
      if (state.threads.length === 0) migrateV1(sessionId, state)
      try {
        const prefs = JSON.parse(window.localStorage.getItem(STORAGE_PREFS + sessionId) ?? 'null')
        if (prefs && typeof prefs === 'object') {
          const modelExplicit = prefs.modelExplicit === true
          state.prefs = {
            // 旧版本没有 modelExplicit 标记：把旧模型选择迁回“跟随主对话”，
            // 避免早期的一次手选把后续所有侧问都固定到别的 provider。
            provider: modelExplicit && typeof prefs.provider === 'string' ? prefs.provider : null,
            model: modelExplicit && typeof prefs.model === 'string' ? prefs.model : null,
            reasoningEffort: typeof prefs.reasoningEffort === 'string' ? prefs.reasoningEffort : null,
            depth: prefs.depth === 'quick' || prefs.depth === 'careful' ? prefs.depth : 'normal',
            modelExplicit
          }
        }
      } catch {
        /* 坏数据按跟随主对话 */
      }
      return state
    }

    /** 旧版单线程 → 迁移成一条历史，避免升级后丢内容。 */
    function migrateV1(sessionId, state) {
      try {
        const raw = JSON.parse(window.localStorage.getItem(STORAGE_V1 + sessionId) ?? 'null')
        const items = cleanItems(raw?.items, Date.now())
        if (items.length === 0) return
        const first = items.find((item) => item.role === 'user') ?? items[0]
        const now = Date.now()
        state.threads = [
          {
            id: `t-${now.toString(36)}`,
            title: titleFrom(first.text),
            createdAt: now,
            updatedAt: now,
            items,
            error: null,
            meta: null,
            streaming: false,
            controller: null
          }
        ]
        window.localStorage.removeItem(STORAGE_V1 + sessionId)
        persist(sessionId, state)
      } catch {
        /* 迁移失败就保留旧键 */
      }
    }

    function sessionState(sessionId) {
      let state = sessions.get(sessionId)
      if (!state) {
        state = loadSession(sessionId)
        sessions.set(sessionId, state)
      }
      return state
    }

    function subscribe(sessionId, listener) {
      let set = listeners.get(sessionId)
      if (!set) {
        set = new Set()
        listeners.set(sessionId, set)
      }
      set.add(listener)
      return () => {
        set.delete(listener)
        if (set.size === 0) listeners.delete(sessionId)
      }
    }

    function notify(sessionId) {
      const state = sessions.get(sessionId)
      if (state) state.revision += 1
      const set = listeners.get(sessionId)
      if (!set) return
      for (const listener of [...set]) {
        try {
          listener()
        } catch {
          /* 一个订阅者出错不拖累其它 */
        }
      }
    }

    function persist(sessionId, explicit) {
      const state = explicit ?? sessions.get(sessionId)
      if (!state) return
      try {
        const threads = state.threads.slice(0, MAX_THREADS).map((thread) => ({
          id: thread.id,
          title: thread.title,
          createdAt: thread.createdAt,
          updatedAt: thread.updatedAt,
          items: thread.items
            .filter((item) => !item.pending
              && ((item.text && item.text.trim()) || (item.quote && item.quote.trim())))
            .slice(-MAX_ITEMS)
            .map((item) => ({
              role: item.role,
              text: item.text || '',
              ...(item.quote ? { quote: item.quote } : {}),
              ...(item.usage ? { usage: item.usage } : {}),
              at: item.at || Date.now()
            }))
        }))
        window.localStorage.setItem(STORAGE_V2 + sessionId, JSON.stringify({ threads }))
      } catch {
        /* 存储满或隐私模式：不持久化也不影响本次使用 */
      }
    }

    function titleFrom(question) {
      const clean = String(question ?? '').replace(/\s+/g, ' ').trim()
      if (!clean) return ''
      const first = clean.split(/[。！？!?；;\n]/)[0] || clean
      return first.length > 42 ? `${first.slice(0, 42)}…` : first
    }

    function newThreadId() {
      return `t-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
    }

    function showHistory(sessionId) {
      const state = sessionState(sessionId)
      state.view = 'history'
      state.openIntent = null
      state.pendingQuote = null
      notify(sessionId)
    }

    function newThreadView(sessionId) {
      const state = sessionState(sessionId)
      state.activeId = null
      state.view = 'thread'
      state.pendingQuote = null
      notify(sessionId)
    }

    /** 从主对话选中文字进入新建侧问草稿：只放引文，不发送。 */
    function draftWithQuote(sessionId, text) {
      const clean = String(text ?? '').trim().slice(0, 4000)
      if (!clean) return
      const state = sessionState(sessionId)
      state.openIntent = 'thread'
      state.activeId = null
      state.view = 'thread'
      state.pendingQuote = clean
      state.focusQuote = true
      notify(sessionId)
    }

    function clearPendingQuote(sessionId) {
      const state = sessionState(sessionId)
      if (state.pendingQuote === null) return
      state.pendingQuote = null
      notify(sessionId)
    }

    function openThread(sessionId, threadId) {
      const state = sessionState(sessionId)
      if (!state.threads.some((thread) => thread.id === threadId)) return
      state.activeId = threadId
      state.view = 'thread'
      state.pendingQuote = null
      notify(sessionId)
    }

    function deleteThread(sessionId, threadId) {
      const state = sessionState(sessionId)
      const index = state.threads.findIndex((thread) => thread.id === threadId)
      if (index < 0) return
      const [thread] = state.threads.splice(index, 1)
      thread.controller?.abort()
      if (state.activeId === threadId) {
        state.activeId = null
        state.view = 'history'
      }
      persist(sessionId)
      notify(sessionId)
    }

    /** 新线程：先落标题，再发第一条问题。 */
    function startThread(sessionId, question, title, userItem) {
      const state = sessionState(sessionId)
      const now = Date.now()
      const thread = {
        id: newThreadId(),
        title: (title && title.trim()) || titleFrom(question) || question.slice(0, 42),
        createdAt: now,
        updatedAt: now,
        items: [],
        error: null,
        meta: null,
        streaming: false,
        controller: null
      }
      state.threads.unshift(thread)
      state.threads = state.threads.slice(0, MAX_THREADS)
      state.activeId = thread.id
      state.view = 'thread'
      void askThread(sessionId, thread.id, question, userItem)
      return thread
    }

    async function ensureRoute(sessionId, force = false) {
      const state = sessionState(sessionId)
      if ((!force && state.route) || state.routeLoading) return
      state.routeLoading = true
      try {
        const response = await fetch(
          `${ROUTE_SESSION}?sessionId=${encodeURIComponent(sessionId)}`,
          { cache: 'no-store' }
        )
        if (response.ok) {
          const data = await response.json()
          if (data?.ok && data.provider && data.model) {
            state.route = {
              provider: String(data.provider),
              model: String(data.model),
              reasoningEffort: typeof data.reasoningEffort === 'string' && data.reasoningEffort
                ? data.reasoningEffort
                : null
            }
            notify(sessionId)
          }
        }
      } catch {
        /* 宿主旧版本没有这个接口：静默退回“与主对话同模型” */
      } finally {
        state.routeLoading = false
      }
    }

    function persistPrefs(sessionId) {
      const state = sessionState(sessionId)
      try {
        window.localStorage.setItem(
          STORAGE_PREFS + sessionId,
          JSON.stringify({
            provider: state.prefs.provider,
            model: state.prefs.model,
            reasoningEffort: state.prefs.reasoningEffort,
            depth: state.prefs.depth,
            modelExplicit: state.prefs.modelExplicit === true
          })
        )
      } catch {
        /* 存不下不影响本次选择 */
      }
    }

    async function ensureCatalog(sessionId) {
      const state = sessionState(sessionId)
      if (state.catalog || state.catalogLoading) return
      state.catalogLoading = true
      try {
        const response = await fetch(ROUTE_MODELS, { cache: 'no-store' })
        if (response.ok) {
          const data = await response.json()
          if (data?.ok && Array.isArray(data.providers)) state.catalog = data.providers
        }
      } catch {
        /* 宿主还没重启时静默失败，菜单显示“加载失败” */
      } finally {
        state.catalogLoading = false
        notify(sessionId)
      }
    }

    function modelInfoKey(provider, model) {
      return `${provider}\u0000${model}`
    }

    async function ensureModelInfo(sessionId, provider, model) {
      if (!provider || !model) return
      const state = sessionState(sessionId)
      const key = modelInfoKey(provider, model)
      if (state.modelInfo.has(key)) return
      state.modelInfo.set(key, undefined)
      try {
        const response = await fetch(
          `${ROUTE_MODEL_INFO}?provider=${encodeURIComponent(provider)}&model=${encodeURIComponent(model)}`,
          { cache: 'no-store' }
        )
        if (response.ok) {
          const data = await response.json()
          state.modelInfo.set(key, data?.ok ? data.reasoning ?? null : null)
        } else {
          state.modelInfo.set(key, null)
        }
      } catch {
        state.modelInfo.set(key, null)
      }
      notify(sessionId)
    }

    function selectModel(sessionId, provider, model) {
      const state = sessionState(sessionId)
      state.prefs = { ...state.prefs, provider, model, reasoningEffort: null, modelExplicit: true }
      persistPrefs(sessionId)
      void ensureModelInfo(sessionId, provider, model)
      notify(sessionId)
    }

    function selectEffort(sessionId, effortEffort) {
      const state = sessionState(sessionId)
      state.prefs = { ...state.prefs, reasoningEffort: effortEffort || null }
      persistPrefs(sessionId)
      notify(sessionId)
    }

    function selectDepth(sessionId, depth) {
      if (depth !== 'quick' && depth !== 'careful' && depth !== 'normal') return
      const state = sessionState(sessionId)
      state.prefs = { ...state.prefs, depth }
      persistPrefs(sessionId)
      notify(sessionId)
    }

    function followMainModel(sessionId) {
      const state = sessionState(sessionId)
      state.prefs = { ...state.prefs, provider: null, model: null, reasoningEffort: null, modelExplicit: false }
      persistPrefs(sessionId)
      notify(sessionId)
      void ensureRoute(sessionId, true)
    }

    /** 当前实际使用的模型信息（override 优先，否则主对话）。 */
    function currentModelRoute(state) {
      if (state.prefs.provider && state.prefs.model) {
        return { provider: state.prefs.provider, model: state.prefs.model }
      }
      return state.route ? { provider: state.route.provider, model: state.route.model } : null
    }

    /** 侧问实际使用的思考等级：跟随主对话且没有单独选择时，取主对话当前等级。 */
    function currentEffort(state) {
      if (state.prefs.reasoningEffort === 'default') return null
      if (state.prefs.reasoningEffort) return state.prefs.reasoningEffort
      if (!state.prefs.provider && !state.prefs.model) return state.route?.reasoningEffort ?? null
      return null
    }

    /** 发给宿主的思考等级：'default' 表示明确要模型默认，不跟随主对话。 */
    function requestEffort(state) {
      if (state.prefs.reasoningEffort === 'default') return 'default'
      return currentEffort(state)
    }

    /** 把 provider 和模型显示名一起显示出来，避免只看到模型 id 分不清是官方还是中转。 */
    function routeLabel(state, route) {
      if (!route) return null
      const group = state.catalog?.find((provider) => provider.id === route.provider)
      const entry = group?.models?.find((model) => model.id === route.model)
      return `${route.provider} · ${entry?.name || route.model}`
    }

    function modelDisplayName(state, t) {
      const route = currentModelRoute(state)
      if (!route) return t('composer.modelFallback')
      const group = state.catalog?.find((provider) => provider.id === route.provider)
      const entry = group?.models?.find((model) => model.id === route.model)
      return entry?.name || route.model
    }

    async function askThread(sessionId, threadId, rawQuestion, userItem, attempt = 0) {
      const state = sessionState(sessionId)
      const thread = state.threads.find((value) => value.id === threadId)
      if (!thread) return
      const question = String(rawQuestion ?? '').trim()
      if (!question || thread.streaming) return
      if (thread.retryTimer) {
        window.clearTimeout(thread.retryTimer)
        thread.retryTimer = null
      }

      // 本线程自己的历史（不含本轮问题），让追问能接上。
      const history = thread.items
        .filter((item) => (item.text && item.text.trim()) || (item.quote && item.quote.trim()))
        .map((item) => ({
          role: item.role,
          text: item.role === 'user' ? fullUserText(item) : item.text
        }))

      const now = Date.now()
      const answer = { role: 'assistant', text: '', reasoning: '', pending: true, at: now }
      const display = userItem ?? { role: 'user', text: question }
      thread.items.push(
        {
          role: 'user',
          text: display.text ?? '',
          ...(display.quote ? { quote: display.quote } : {}),
          at: now
        },
        answer
      )
      thread.streaming = true
      thread.error = null
      thread.truncated = false
      thread.notice = null
      thread.meta = null
      thread.updatedAt = Date.now()
      thread.activity = null
      const controller = new AbortController()
      thread.controller = controller
      notify(sessionId)

      let lastFlush = 0
      const flush = (force) => {
        const now = Date.now()
        if (!force && now - lastFlush < 40) return
        lastFlush = now
        notify(sessionId)
      }

      try {
        const response = await fetch(ROUTE_ASK, {
          method: 'POST',
          cache: 'no-store',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            sessionId,
            question,
            history,
            provider: state.prefs.provider,
            model: state.prefs.model,
            reasoningEffort: requestEffort(state),
            depth: state.prefs.depth,
            roundMaxTokens: requestLimits.roundMaxTokens
          }),
          signal: controller.signal
        })
        if (!response.ok) {
          let message = `请求失败（${response.status}）`
          try {
            const data = await response.json()
            if (data?.error) message = String(data.error)
          } catch {
            /* 非 JSON 错误体就用状态码 */
          }
          throw new Error(message)
        }
        if (!response.body) throw new Error('当前浏览器不支持流式响应')

        const reader = response.body.getReader()
        const decoder = new TextDecoder()
        let buffer = ''
        let streamError = null

        for (;;) {
          const { value, done } = await reader.read()
          if (done) break
          buffer += decoder.decode(value, { stream: true })
          let boundary
          while ((boundary = buffer.indexOf('\n\n')) >= 0) {
            const frame = buffer.slice(0, boundary)
            buffer = buffer.slice(boundary + 2)
            for (const line of frame.split('\n')) {
              if (!line.startsWith('data:')) continue
              const payload = line.slice(5).trim()
              if (!payload) continue
              let event
              try {
                event = JSON.parse(payload)
              } catch {
                continue
              }
              if (event.type === 'meta') {
                thread.meta = {
                  provider: event.provider,
                  model: event.model,
                  inherited: event.inherited,
                  ...(event.answerId ? { answerId: String(event.answerId) } : {})
                }
                if (!state.prefs.provider && !state.prefs.model && !state.prefs.reasoningEffort && event.provider && event.model) {
                  state.route = {
                    provider: String(event.provider),
                    model: String(event.model),
                    reasoningEffort: typeof event.reasoningEffort === 'string' && event.reasoningEffort
                      ? event.reasoningEffort
                      : null
                  }
                }
                notify(sessionId)
              } else if (event.type === 'delta' && typeof event.text === 'string') {
                answer.text += event.text
                flush(false)
              } else if (event.type === 'reasoning' && typeof event.text === 'string') {
                answer.reasoning += event.text
                flush(false)
              } else if (event.type === 'usage' && event.usage) {
                answer.usage = sanitizeUsage(event.usage) ?? answer.usage
                notify(sessionId)
              } else if (event.type === 'limit') {
                // 本轮输出额度用完：底部弹窗问用户要不要追加；允许后本轮不再受上限约束。
                thread.pendingLimit = {
                  answerId: String(event.answerId || ''),
                  partial: Boolean(event.partial),
                  limit: Number(event.limit) || 0,
                  reserve: Number(event.reserve) || 0,
                  usedTokens: Number(event.usedTokens) || 0
                }
                notify(sessionId)
              } else if (event.type === 'tool') {
                thread.activity = event.phase === 'start'
                  ? String(event.label || event.name || '')
                  : null
                notify(sessionId)
              } else if (event.type === 'error') {
                streamError = String(event.message || '模型调用失败')
              } else if (event.type === 'done' && event.truncated) {
                thread.truncated = true
              }
            }
          }
          if (streamError) break
        }

        if (streamError) throw new Error(streamError)
        // 模型把额度花在思考上、且用户没有再追加时，保留已显示的思考过程并提示达到上限，不要删掉整条回答。
        if (!answer.text.trim() && !(thread.truncated && answer.reasoning.trim())) {
          throw new Error('模型没有给出文字回答，请重试或换一个模型')
        }
      } catch (error) {
        const message = String(error?.message ?? error)
        const noContent = /completed response with no content|no content/i.test(message)
          && !/max-tokens|output limit/i.test(message)
        if (!controller.signal.aborted && noContent && !answer.text.trim() && attempt < 5) {
          // 删掉刚加的失败回答和用户消息，10 秒后原样重发，最多再试 5 次。
          const answerIndex = thread.items.indexOf(answer)
          if (answerIndex >= 0) thread.items.splice(answerIndex, 1)
          const last = thread.items[thread.items.length - 1]
          if (last && last.role === 'user') thread.items.pop()
          thread.error = null
          thread.notice = `模型返回空内容，10 秒后重试（${attempt + 1}/5）`
          thread.streaming = false
          thread.controller = null
          thread.activity = null
          thread.updatedAt = Date.now()
          persist(sessionId)
          notify(sessionId)
          thread.retryTimer = window.setTimeout(() => {
            thread.retryTimer = null
            void askThread(sessionId, threadId, question, display, attempt + 1)
          }, 10000)
          return
        }
        if (controller.signal.aborted) {
          answer.stopped = true
        } else {
          thread.error = message
        }
      } finally {
        answer.pending = false
        if (answer.text) answer.text = stripToolMarkup(answer.text)
        if (!answer.text.trim() && thread.error) {
          const index = thread.items.indexOf(answer)
          if (index >= 0) thread.items.splice(index, 1)
        }
        thread.streaming = false
        thread.controller = null
        thread.activity = null
        thread.pendingLimit = null
        thread.updatedAt = Date.now()
        persist(sessionId)
        flush(true)
      }
    }

    function stopThread(sessionId, threadId) {
      const state = sessionState(sessionId)
      state.threads.find((thread) => thread.id === threadId)?.controller?.abort()
    }

    function useSession(sessionId) {
      const [, bump] = React.useReducer((value) => value + 1, 0)
      React.useEffect(() => {
        bump()
        return subscribe(sessionId, bump)
      }, [sessionId])
      return sessionState(sessionId)
    }

    // ── Markdown 渲染（标题 / 列表 / 引用 / 粗斜体 / 行内代码 / 链接 / 代码块）──

    /** 去掉模型误吐到正文里的 DSML 工具调用标记，避免显示原始标记。 */
    function stripToolMarkup(text) {
      let out = String(text ?? '')
      out = out.replace(/<[|｜]{1,2}\s*DSML\s*[|｜]{1,2}[\s\S]*?<\/[|｜]{1,2}\s*DSML\s*[|｜]{1,2}\s*calls\s*>/g, '')
      out = out.replace(/<\/?[|｜]{1,2}\s*DSML\s*[|｜]{1,2}[^>]*>/g, '')
      return out.trim()
    }

    function safeHref(url) {
      const value = String(url ?? '').trim()
      if (/^(https?:|mailto:)/i.test(value)) return value
      if (value.startsWith('#') || value.startsWith('/')) return value
      return '#'
    }

    function renderInline(text, keyPrefix) {
      const value = String(text ?? '')
      const nodes = []
      const pattern = /(`[^`\n]*`|\*\*[^*\n]+\*\*|\*[^*\n]+\*|~~[^~\n]+~~|\[[^\]\n]+\]\([^)\s]+\))/g
      let last = 0
      let match
      let index = 0
      while ((match = pattern.exec(value)) !== null) {
        if (match.index > last) nodes.push(value.slice(last, match.index))
        const token = match[0]
        const key = `${keyPrefix}-i${index}`
        index += 1
        if (token.startsWith('`')) {
          nodes.push(h('code', { key, className: 'dsa-inline-code' }, token.slice(1, -1)))
        } else if (token.startsWith('**')) {
          nodes.push(h('strong', { key }, token.slice(2, -2)))
        } else if (token.startsWith('~~')) {
          nodes.push(h('del', { key }, token.slice(2, -2)))
        } else if (token.startsWith('*')) {
          nodes.push(h('em', { key }, token.slice(1, -1)))
        } else {
          const link = token.match(/^\[([^\]]+)\]\(([^)]+)\)$/)
          if (link) {
            nodes.push(
              h(
                'a',
                { key, href: safeHref(link[2]), target: '_blank', rel: 'noreferrer noopener' },
                link[1]
              )
            )
          } else {
            nodes.push(token)
          }
        }
        last = pattern.lastIndex
      }
      if (last < value.length) nodes.push(value.slice(last))
      return nodes
    }

    /** 拆一行 GFM 表格：去掉首尾竖线，按 | 切分。 */
    function splitTableRow(line) {
      return String(line ?? '')
        .trim()
        .replace(/^\|/, '')
        .replace(/\|$/, '')
        .split('|')
        .map((cell) => cell.trim())
    }

    /** 是否是 GFM 表格的分隔行（|---|、|:--:|、|--:| 等）。 */
    function isTableSeparator(line) {
      const text = String(line ?? '').trim()
      if (!text.includes('|')) return false
      const cells = splitTableRow(text)
      return cells.length > 0 && cells.every((cell) => /^:?-{1,}:?$/.test(cell))
    }

    /** 从 :--- / :---: / ---: 读出列对齐。 */
    function tableAlign(cell) {
      const text = String(cell ?? '')
      if (/^:-+:$/.test(text)) return 'center'
      if (/^-+:$/.test(text)) return 'right'
      return 'left'
    }

    function renderMarkdown(text) {
      const source = String(text ?? '')
      const nodes = []
      let paragraph = []
      let key = 0
      const nextKey = (prefix) => `${prefix}-${key++}`
      const flush = () => {
        if (paragraph.length === 0) return
        nodes.push(
          h('p', { key: nextKey('p') }, renderInline(paragraph.join('\n'), nextKey('pi')))
        )
        paragraph = []
      }

      const parts = source.split('```')
      for (let partIndex = 0; partIndex < parts.length; partIndex += 1) {
        if (partIndex % 2 === 1) {
          flush()
          const body = parts[partIndex]
            .replace(/^[A-Za-z0-9_+-]*\r?\n/, '')
            .replace(/\n$/, '')
          nodes.push(h('pre', { key: nextKey('code'), className: 'dsa-code' }, h('code', null, body)))
          continue
        }

        const lines = parts[partIndex].split('\n')
        for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
          const line = lines[lineIndex]
          if (!line.trim()) {
            flush()
            continue
          }

          const heading = line.match(/^(#{1,6})\s+(.*)$/)
          if (heading) {
            flush()
            const level = heading[1].length
            nodes.push(
              h(
                `h${level}`,
                { key: nextKey('h'), className: `dsa-md-h dsa-md-h${level}` },
                renderInline(heading[2], nextKey('hi'))
              )
            )
            continue
          }

          if (/^\s*([-*_])\1{2,}\s*$/.test(line)) {
            flush()
            nodes.push(h('hr', { key: nextKey('hr'), className: 'dsa-md-hr' }))
            continue
          }

          // GFM 表格：当前行含 | 且下一行是分隔行，才按表格解析。
          if (line.includes('|') && isTableSeparator(lines[lineIndex + 1])) {
            flush()
            const header = splitTableRow(line)
            const aligns = splitTableRow(lines[lineIndex + 1]).map(tableAlign)
            const rows = []
            let cursor = lineIndex + 2
            while (cursor < lines.length && lines[cursor].trim() && lines[cursor].includes('|')) {
              rows.push(splitTableRow(lines[cursor]))
              cursor += 1
            }
            lineIndex = cursor - 1
            nodes.push(
              h(
                'div',
                { key: nextKey('tw'), className: 'dsa-md-table-wrap' },
                h(
                  'table',
                  { className: 'dsa-md-table' },
                  h(
                    'thead',
                    null,
                    h(
                      'tr',
                      null,
                      header.map((cell, index) =>
                        h(
                          'th',
                          {
                            key: nextKey('th'),
                            style: { textAlign: aligns[index] ?? 'left' }
                          },
                          renderInline(cell, nextKey('thi'))
                        )
                      )
                    )
                  ),
                  h(
                    'tbody',
                    null,
                    rows.map((row, rowIndex) =>
                      h(
                        'tr',
                        { key: nextKey('tr') },
                        header.map((_, index) =>
                          h(
                            'td',
                            {
                              key: nextKey('td'),
                              style: { textAlign: aligns[index] ?? 'left' }
                            },
                            renderInline(row[index] ?? '', nextKey('tdi'))
                          )
                        )
                      )
                    )
                  )
                )
              )
            )
            continue
          }

          if (/^\s*>/.test(line)) {
            flush()
            const quote = []
            while (lineIndex < lines.length && /^\s*>/.test(lines[lineIndex])) {
              quote.push(lines[lineIndex].replace(/^\s*>\s?/, ''))
              lineIndex += 1
            }
            lineIndex -= 1
            nodes.push(
              h(
                'blockquote',
                { key: nextKey('q'), className: 'dsa-md-quote' },
                renderInline(quote.join('\n'), nextKey('qi'))
              )
            )
            continue
          }

          const unordered = line.match(/^\s*[-*+]\s+(.*)$/)
          const ordered = line.match(/^\s*\d+[.)]\s+(.*)$/)
          if (unordered || ordered) {
            flush()
            const isOrdered = Boolean(ordered)
            const items = []
            while (lineIndex < lines.length) {
              const item = isOrdered
                ? lines[lineIndex].match(/^\s*\d+[.)]\s+(.*)$/)
                : lines[lineIndex].match(/^\s*[-*+]\s+(.*)$/)
              if (!item) break
              items.push(item[1])
              lineIndex += 1
            }
            lineIndex -= 1
            nodes.push(
              h(
                isOrdered ? 'ol' : 'ul',
                { key: nextKey('list'), className: 'dsa-md-list' },
                items.map((item, itemIndex) =>
                  h(
                    'li',
                    { key: `${nextKey('li')}-${itemIndex}` },
                    renderInline(item, nextKey('lii'))
                  )
                )
              )
            )
            continue
          }

          paragraph.push(line)
        }
        flush()
      }
      return nodes
    }

    // ── 小图标 ──────────────────────────────────────────────────────────────

    function ChatGlyph({ size = 16 }) {
      return h(
        'svg',
        { width: size, height: size, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
        h('path', {
          d: 'M2.3 3.4h11.4a1 1 0 0 1 1 1v6.2a1 1 0 0 1-1 1H7.1l-3.2 2.1v-2.1H2.3a1 1 0 0 1-1-1V4.4a1 1 0 0 1 1-1Z',
          stroke: 'currentColor',
          strokeWidth: 1.2,
          strokeLinejoin: 'round'
        }),
        h('path', {
          d: 'M8 5.3c.95 0 1.6.56 1.6 1.38 0 .64-.38 1.02-.9 1.33-.43.26-.58.47-.58.9',
          stroke: 'currentColor',
          strokeWidth: 1.2,
          strokeLinecap: 'round'
        }),
        h('circle', { cx: 8, cy: 10.1, r: 0.62, fill: 'currentColor' })
      )
    }

    function LockGlyph() {
      return h(
        'svg',
        { width: 12, height: 12, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
        h('rect', { x: 3.4, y: 7, width: 9.2, height: 6.4, rx: 1.6, stroke: 'currentColor', strokeWidth: 1.2 }),
        h('path', { d: 'M5.6 7V5.4a2.4 2.4 0 0 1 4.8 0V7', stroke: 'currentColor', strokeWidth: 1.2, strokeLinecap: 'round' }),
        h('circle', { cx: 8, cy: 10.1, r: 0.8, fill: 'currentColor' })
      )
    }

    function TrashGlyph() {
      return h(
        'svg',
        { width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
        h('path', {
          d: 'M3.2 4.2h9.6M6.2 4.2V3a.8.8 0 0 1 .8-.8h2a.8.8 0 0 1 .8.8v1.2M4.4 4.2l.6 7.6a1.4 1.4 0 0 0 1.4 1.3h3.2a1.4 1.4 0 0 0 1.4-1.3l.6-7.6',
          stroke: 'currentColor',
          strokeWidth: 1.2,
          strokeLinecap: 'round',
          strokeLinejoin: 'round'
        })
      )
    }

    function CopyGlyph() {
      return h(
        'svg',
        { width: 13, height: 13, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
        h('rect', { x: 5.4, y: 5.4, width: 7.2, height: 8.2, rx: 1.4, stroke: 'currentColor', strokeWidth: 1.2 }),
        h('path', { d: 'M10.6 5.4V3.9a1.4 1.4 0 0 0-1.4-1.4H4.8a1.4 1.4 0 0 0-1.4 1.4v5.6a1.4 1.4 0 0 0 1.4 1.4h.6', stroke: 'currentColor', strokeWidth: 1.2, strokeLinecap: 'round' })
      )
    }

    function CheckGlyph() {
      return h(
        'svg',
        { width: 13, height: 13, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
        h('path', { d: 'm3.3 8.4 3.1 3.1 6.3-6.6', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round' })
      )
    }

    function ArrowLeftGlyph() {
      return h(
        'svg',
        { width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
        h('path', {
          d: 'M7 12.5 2.5 8 7 3.5M2.8 8h10.4',
          stroke: 'currentColor',
          strokeWidth: 1.5,
          strokeLinecap: 'round',
          strokeLinejoin: 'round'
        })
      )
    }

    function SendGlyph() {
      return h(
        'svg',
        { width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
        h('path', {
          d: 'M8 12.6V3.4M4.1 7.2 8 3.3l3.9 3.9',
          stroke: 'currentColor',
          strokeWidth: 1.7,
          strokeLinecap: 'round',
          strokeLinejoin: 'round'
        })
      )
    }

    function StopGlyph() {
      return h(
        'svg',
        { width: 12, height: 12, viewBox: '0 0 16 16', 'aria-hidden': true },
        h('rect', { x: 3, y: 3, width: 10, height: 10, rx: 2.5, fill: 'currentColor' })
      )
    }

    // ── 样式 ────────────────────────────────────────────────────────────────

    const CSS = `
      .dsa-root { position: relative; display: flex; flex-direction: column; height: 100%; min-height: 0; background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary); font-size: 13px; line-height: 1.6; }
      .dsa-settings-backdrop { position: absolute; inset: 0; z-index: 30; display: grid; place-items: center; padding: 16px; background: rgb(118 122 130 / 34%); backdrop-filter: blur(2px); }
      .dsa-settings-dialog { width: min(100%, 380px); max-height: 100%; overflow: auto; border-radius: 12px; border: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-overlay); background: color-mix(in srgb, var(--dsw-alias-bg-overlay) 82%, #8a8f98 18%); box-shadow: 0 16px 48px rgb(0 0 0 / 35%); backdrop-filter: blur(14px) saturate(120%); color: var(--dsw-alias-label-primary); padding: 14px; }
      .dsa-settings-title { font-size: 14px; font-weight: 600; }
      .dsa-settings-section { display: flex; align-items: center; gap: 8px; margin-top: 14px; }
      .dsa-settings-section-title { font-size: 11px; font-weight: 600; color: var(--dsw-alias-label-secondary); white-space: nowrap; }
      .dsa-settings-section-line { flex: 1; height: 1px; background: var(--dsw-alias-border-l1); }
      .dsa-settings-row { display: flex; gap: 10px; }
      .dsa-settings-row .dsa-settings-field { flex: 1; min-width: 0; }
      .dsa-settings-field { display: flex; flex-direction: column; gap: 4px; margin-top: 12px; }
      .dsa-settings-label { font-size: 12px; color: var(--dsw-alias-label-primary); }
      .dsa-settings-input { box-sizing: border-box; width: 100%; padding: 7px 9px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 8px; background: color-mix(in srgb, var(--dsw-alias-bg-base) 74%, transparent); color: var(--dsw-alias-label-primary); font: inherit; font-size: 13px; outline: none; }
      .dsa-settings-input:focus { border-color: var(--dsw-alias-brand-primary); }
      .dsa-settings-hint { font-size: 11px; color: var(--dsw-alias-label-secondary); }
      .dsa-settings-actions { display: flex; align-items: center; gap: 8px; margin-top: 14px; }
      .dsa-settings-btn { border: 1px solid var(--dsw-alias-border-l1); background: transparent; color: var(--dsw-alias-label-secondary); border-radius: 7px; padding: 5px 10px; font-size: 12px; cursor: pointer; }
      .dsa-settings-btn:hover { background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); }
      .dsa-settings-btn-primary { border: none; background: var(--dsw-alias-button-info-fill); color: #fff; }
      .dsa-settings-btn-primary:hover { background: var(--dsw-alias-button-info-hover); color: #fff; }
      .dsa-head { flex: none; display: flex; align-items: center; gap: 8px; padding: 10px 12px; border-bottom: 1px solid var(--dsw-alias-border-l1); }
      .dsa-head-title { font-size: 13px; font-weight: 600; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .dsa-head-sub { font-size: 11px; color: var(--dsw-alias-label-secondary); min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .dsa-head-spacer { flex: 1; }
      .dsa-count { display: inline-grid; place-items: center; min-width: 18px; height: 18px; padding: 0 5px; border-radius: 999px; background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-secondary); font-size: 11px; }
      .dsa-icon-btn { flex: none; display: grid; place-items: center; width: 26px; height: 26px; border: none; border-radius: 7px; background: transparent; color: var(--dsw-alias-label-secondary); cursor: pointer; padding: 0; }
      .dsa-icon-btn:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); }
      .dsa-new { flex: none; display: inline-flex; align-items: center; gap: 5px; height: 28px; padding: 0 11px; border: none; border-radius: 999px; background: var(--dsw-alias-button-info-fill); color: #fff; font-size: 12px; cursor: pointer; }
      .dsa-new:hover { background: var(--dsw-alias-button-info-hover); }
      .dsa-list { flex: 1; min-height: 0; overflow-y: auto; padding: 8px 8px 16px; }
      .dsa-list::-webkit-scrollbar { width: 8px; }
      .dsa-list::-webkit-scrollbar-thumb { background: var(--dsw-alias-border-l1); border-radius: 999px; }
      .dsa-item { display: flex; align-items: center; gap: 9px; padding: 8px 9px; border-radius: 9px; cursor: pointer; min-width: 0; }
      .dsa-item:hover { background: var(--dsw-alias-bg-layer-2); }
      .dsa-item-icon { flex: none; color: var(--dsw-alias-label-secondary); display: grid; place-items: center; }
      .dsa-item-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
      .dsa-item-title { font-size: 13px; color: var(--dsw-alias-label-primary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .dsa-item-meta { font-size: 11px; color: var(--dsw-alias-label-secondary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .dsa-item-del { flex: none; display: grid; place-items: center; width: 24px; height: 24px; border: none; border-radius: 6px; background: transparent; color: var(--dsw-alias-label-secondary); cursor: pointer; opacity: 0; padding: 0; }
      .dsa-item:hover .dsa-item-del, .dsa-item-del:focus-visible { opacity: 1; }
      .dsa-item-del:hover { background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-state-error-primary); }
      @media (hover: none) { .dsa-item-del { opacity: .7; } }
      .dsa-empty { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 9px; padding: 28px 18px; text-align: center; }
      .dsa-empty-icon { color: var(--dsw-alias-brand-primary); opacity: .9; }
      .dsa-empty-title { font-size: 14px; font-weight: 600; }
      .dsa-empty-body { color: var(--dsw-alias-label-secondary); max-width: 300px; }
      .dsa-chips { display: flex; flex-wrap: wrap; gap: 8px; justify-content: center; margin-top: 4px; }
      .dsa-chip { border: 1px solid var(--dsw-alias-border-l1); background: transparent; color: var(--dsw-alias-label-secondary); border-radius: 999px; padding: 5px 11px; font-size: 12px; cursor: pointer; }
      .dsa-chip:hover { background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); }
      .dsa-scroll { flex: 1; min-height: 0; overflow-y: auto; overflow-x: hidden; padding: 14px 12px 10px; display: flex; flex-direction: column; gap: 12px; }
      .dsa-scroll::-webkit-scrollbar { width: 8px; }
      .dsa-scroll::-webkit-scrollbar-thumb { background: var(--dsw-alias-border-l1); border-radius: 999px; }
      .dsa-msg { display: flex; flex-direction: column; max-width: 100%; }
      .dsa-msg-meta { display: flex; align-items: center; gap: 6px; margin-top: 2px; color: var(--dsw-alias-label-secondary); font-size: 11px; }
      .dsa-msg-meta-assistant { padding-left: 28px; }
      .dsa-time { padding: 0 3px; opacity: .8; }
      .dsa-copy { display: grid; place-items: center; width: 20px; height: 20px; border: none; border-radius: 5px; background: transparent; color: var(--dsw-alias-label-secondary); cursor: pointer; padding: 0; opacity: .75; transition: opacity .12s ease, background-color .12s ease; }

      .dsa-msg:hover .dsa-copy, .dsa-copy:focus-visible { opacity: 1; }
      .dsa-copy:hover { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); }
      .dsa-usage { display: inline-flex; align-items: center; gap: 3px; padding: 0 6px; border-radius: 999px; background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-secondary); font-size: 10px; line-height: 16px; white-space: nowrap; }
      @media (hover: none) { .dsa-copy { opacity: .9; } }
      .dsa-msg-user { align-items: flex-end; }
      .dsa-msg-user .dsa-msg-meta { width: 100%; justify-content: flex-end; }
      .dsa-bubble { background: var(--dsw-alias-bg-layer-2); border-radius: 13px 13px 5px 13px; padding: 8px 12px; white-space: pre-wrap; word-break: break-word; max-width: 92%; }
      .dsa-bubble .dsa-quote { padding: 0; margin-bottom: 6px; }
      .dsa-quote { display: flex; align-items: flex-start; gap: 6px; padding: 8px 10px 0 12px; color: var(--dsw-alias-state-business-primary); font-size: 13px; line-height: 20px; }
      .dsa-quote-mark { flex: none; width: 16px; height: 16px; display: grid; place-items: center; margin-top: 2px; }
      .dsa-quote-text { flex: 1; min-width: 0; overflow: hidden; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; white-space: pre-wrap; word-break: break-word; }
      .dsa-quote-remove { flex: none; width: 20px; height: 20px; padding: 0; border: none; border-radius: 50%; background: transparent; color: inherit; cursor: pointer; font-size: 14px; line-height: 18px; opacity: .7; }
      .dsa-quote-remove:hover { opacity: 1; background: var(--dsw-alias-interactive-bg-hover); }
      .dsa-answer { display: flex; gap: 8px; align-items: flex-start; }
      .dsa-answer-mark { flex: none; width: 20px; height: 20px; margin-top: 2px; display: grid; place-items: center; border-radius: 999px; background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-brand-primary); }
      .dsa-answer-body { min-width: 0; flex: 1; word-break: break-word; }
      .dsa-md { min-width: 0; }
      .dsa-md p { margin: 0 0 8px; white-space: pre-wrap; }
      .dsa-md p:last-child { margin-bottom: 0; }
      .dsa-md-table-wrap { margin: 6px 0; overflow-x: auto; }
      .dsa-md-table { border-collapse: collapse; font-size: 12px; min-width: 100%; }
      .dsa-md-table th, .dsa-md-table td { border: 1px solid var(--dsw-alias-border-l1); padding: 4px 8px; vertical-align: top; }
      .dsa-md-table th { background: var(--dsw-alias-bg-layer-2); font-weight: 600; white-space: nowrap; }
      .dsa-md-table tbody tr:nth-child(even) td { background: color-mix(in srgb, var(--dsw-alias-bg-layer-2) 45%, transparent); }
      .dsa-md h1, .dsa-md h2, .dsa-md h3, .dsa-md h4, .dsa-md h5, .dsa-md h6 { margin: 12px 0 6px; font-weight: 600; line-height: 1.4; }
      .dsa-md h1 { font-size: 18px; }
      .dsa-md h2 { font-size: 16px; }
      .dsa-md h3 { font-size: 15px; }
      .dsa-md h4, .dsa-md h5, .dsa-md h6 { font-size: 14px; }
      .dsa-md ul, .dsa-md ol { margin: 4px 0 8px; padding-left: 20px; }
      .dsa-md li { margin: 2px 0; white-space: pre-wrap; }
      .dsa-md blockquote { margin: 6px 0; padding: 2px 0 2px 10px; border-left: 2px solid var(--dsw-alias-border-l2); color: var(--dsw-alias-label-secondary); white-space: pre-wrap; }
      .dsa-md a { color: var(--dsw-alias-brand-primary); text-decoration: underline; }
      .dsa-md strong { font-weight: 600; }
      .dsa-md hr { border: 0; border-top: 1px solid var(--dsw-alias-border-l1); margin: 10px 0; }
      .dsa-code { margin: 6px 0; padding: 8px 10px; border-radius: 8px; background: var(--dsw-alias-bg-layer-2); border: 1px solid var(--dsw-alias-border-l1); overflow-x: auto; font-size: 12px; line-height: 1.5; }
      .dsa-code code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; white-space: pre; }
      .dsa-inline-code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; padding: 1px 4px; border-radius: 4px; background: var(--dsw-alias-bg-layer-2); }
      .dsa-dots { display: inline-flex; gap: 3px; align-items: center; height: 22px; color: var(--dsw-alias-label-secondary); }
      .dsa-dots i { width: 4px; height: 4px; border-radius: 999px; background: currentColor; animation: dsa-blink 1.2s infinite ease-in-out; }
      .dsa-dots i:nth-child(2) { animation-delay: .15s; }
      .dsa-dots i:nth-child(3) { animation-delay: .3s; }
      @keyframes dsa-blink { 0%, 60%, 100% { opacity: .25; } 30% { opacity: 1; } }
      .dsa-reasoning { margin: 0 0 8px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 8px; background: var(--dsw-alias-bg-layer-1); overflow: hidden; }
      .dsa-reasoning-head { display: flex; align-items: center; gap: 6px; width: 100%; border: none; background: transparent; color: var(--dsw-alias-label-secondary); padding: 6px 8px; font-size: 11px; cursor: pointer; text-align: left; }
      .dsa-reasoning-head:hover { background: var(--dsw-alias-bg-layer-2); }
      .dsa-reasoning-title { font-weight: 600; }
      .dsa-reasoning-count { flex: 1; opacity: .7; }
      .dsa-reasoning-caret { display: inline-flex; transition: transform .15s; }
      .dsa-reasoning-caret.open { transform: rotate(180deg); }
      .dsa-reasoning-body { border-top: 1px solid var(--dsw-alias-border-l1); padding: 8px; font-size: 11.5px; line-height: 1.6; color: var(--dsw-alias-label-secondary); white-space: pre-wrap; word-break: break-word; max-height: 260px; overflow: auto; }
      .dsa-notice { margin-top: 6px; padding: 0 14px 6px; font-size: 12px; color: var(--dsw-alias-label-secondary); }
      .dsa-truncated { margin-top: 6px; font-size: 11px; color: var(--dsw-alias-label-secondary); }
      .dsa-error { flex: none; color: var(--dsw-alias-state-error-primary); font-size: 12px; padding: 0 14px 6px; }

      /* 输入卡片：对齐 DSH 主输入框的圆角胶囊、无边框输入区、蓝色圆形发送键。 */
      .dsa-card { box-sizing: border-box; position: relative; flex: none; display: flex; flex-direction: column; gap: 6px; margin: 0 12px 12px; padding: 6px; border-radius: var(--dsw-radius-panel, 18px); background: var(--dsw-specific-input-major, var(--dsw-alias-bg-layer-1)); box-shadow: var(--dsw-elevation-soft, 0 1px 2px rgb(0 0 0 / 12%)); }
      .dsa-card::before { content: ''; position: absolute; inset: 0; border-radius: inherit; box-shadow: inset 0 0 0 0.5px var(--dsw-alias-border-l2); pointer-events: none; }
      .dsa-draft { box-sizing: border-box; display: block; width: 100%; min-height: 38px; max-height: 160px; padding: 8px 10px 0; border: none; outline: none; resize: none; background: transparent; color: var(--dsw-alias-label-primary); font-family: var(--dsw-font-family); font-size: 14px; line-height: 24px; caret-color: var(--dsw-alias-state-business-primary); }
      .dsa-draft::placeholder { color: var(--dsw-alias-label-caption, var(--dsw-alias-label-secondary)); }
      .dsa-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 0 4px 0 4px; }
      .dsa-row-left, .dsa-row-right { display: flex; align-items: center; gap: 6px; min-width: 0; }
      .dsa-plus { flex: none; display: grid; place-items: center; width: 28px; height: 28px; border: none; border-radius: 999px; background: var(--dsw-specific-selector, var(--dsw-alias-bg-layer-2)); color: var(--dsw-alias-label-primary); cursor: pointer; padding: 0; }
      .dsa-plus:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover-solid, var(--dsw-alias-bg-layer-2)); }
      .dsa-plus:disabled { opacity: .45; cursor: default; }
      .dsa-ro { display: inline-flex; align-items: center; gap: 5px; height: 28px; padding: 0 8px; border-radius: 8px; color: var(--dsw-alias-label-secondary); font-size: 12px; white-space: nowrap; }
      .dsa-model { min-width: 0; max-width: 170px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--dsw-alias-label-secondary); font-size: 12px; padding: 0 4px; }
      .dsa-send { flex: none; display: grid; place-items: center; width: 34px; height: 34px; border: none; border-radius: 999px; background: var(--dsw-alias-button-info-fill); color: #fff; cursor: pointer; padding: 0; }
      .dsa-send:hover:not(:disabled) { background: var(--dsw-alias-button-info-hover); }
      .dsa-send:disabled { opacity: .4; cursor: default; }
      .dsa-send.dsa-stop { background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); }
      .dsa-send.dsa-stop:hover { background: var(--dsw-alias-border-l1); }
      .dsa-depth-btn { flex: none; border: none; border-radius: 999px; background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-secondary); padding: 3px 7px; font-size: 11px; line-height: 16px; cursor: pointer; white-space: nowrap; }
      .dsa-depth-btn:hover { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); }
      .dsa-model-btn { display: inline-flex; align-items: center; gap: 4px; border: none; background: transparent; color: var(--dsw-alias-label-secondary); font-size: 12px; cursor: pointer; padding: 4px 6px; border-radius: 7px; max-width: 190px; min-width: 0; }
      .dsa-model-btn:hover { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); }
      .dsa-menu { position: absolute; left: 8px; right: 8px; bottom: calc(100% + 8px); max-height: 340px; overflow-y: auto; padding: 6px; background: var(--dsw-alias-bg-overlay); border-radius: 12px; box-shadow: 0 8px 24px rgb(0 0 0 / 28%); z-index: 6; }
      .dsa-menu::before { content: ''; position: absolute; inset: 0; border-radius: inherit; box-shadow: inset 0 0 0 0.5px var(--dsw-alias-border-l1); pointer-events: none; }
      .dsa-menu-title { font-size: 11px; color: var(--dsw-alias-label-secondary); padding: 6px 8px 2px; }
      .dsa-menu-sub { font-size: 11px; color: var(--dsw-alias-label-secondary); padding: 6px 8px 2px; font-weight: 600; }
      .dsa-menu-item { display: flex; align-items: center; gap: 6px; padding: 6px 8px; border-radius: 7px; cursor: pointer; font-size: 12px; min-width: 0; }
      .dsa-menu-item:hover { background: var(--dsw-alias-interactive-bg-hover); }
      .dsa-menu-check { width: 12px; flex: none; color: var(--dsw-alias-brand-primary); }
      .dsa-menu-label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .dsa-menu-hint { flex: none; max-width: 45%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--dsw-alias-label-secondary); font-size: 11px; }
      .dsa-menu-note { padding: 6px 8px; font-size: 11px; color: var(--dsw-alias-label-secondary); }
      .dsa-menu-sep { height: 1px; margin: 6px 6px; background: var(--dsw-alias-border-l1); }
      .dsa-activity { display: flex; align-items: center; gap: 6px; padding: 0 16px 6px; font-size: 11px; color: var(--dsw-alias-label-secondary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .dsa-activity-dot { width: 6px; height: 6px; border-radius: 999px; background: var(--dsw-alias-brand-primary); animation: dsa-blink 1s infinite; }
      .dsa-limit-backdrop { position: absolute; inset: 0; z-index: 35; display: flex; align-items: flex-end; background: rgb(118 122 130 / 30%); }
      .dsa-limit-sheet { width: 100%; padding: 14px 16px 16px; border-radius: 14px 14px 0 0; border-top: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-overlay); box-shadow: 0 -8px 28px rgb(0 0 0 / 26%); }
      .dsa-limit-title { font-size: 13px; font-weight: 600; }
      .dsa-limit-body { margin-top: 5px; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary); }
      .dsa-limit-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 13px; }
      .dsa-limit-btn { border: none; border-radius: 8px; padding: 6px 13px; font-size: 12px; cursor: pointer; background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); }
      .dsa-limit-btn:hover { background: var(--dsw-alias-interactive-bg-hover); }
      .dsa-limit-btn-primary { background: var(--dsw-alias-brand-primary); color: #fff; }
      .dsa-limit-btn-primary:hover { background: var(--dsw-alias-brand-primary); filter: brightness(1.08); }
    `

    // ── 时间 ────────────────────────────────────────────────────────────────

    function relativeTime(timestamp, t) {
      const diff = Date.now() - Number(timestamp || 0)
      const minutes = Math.floor(diff / 60_000)
      if (minutes < 1) return t('time.justNow')
      if (minutes < 60) return t('time.minutesAgo', { n: minutes })
      const hours = Math.floor(minutes / 60)
      if (hours < 24) return t('time.hoursAgo', { n: hours })
      const days = Math.floor(hours / 24)
      if (days < 7) return t('time.daysAgo', { n: days })
      return new Date(Number(timestamp)).toLocaleDateString()
    }

    function formatTokenCount(value) {
      const number = Number(value) || 0
      if (number >= 1_000_000) return `${(number / 1_000_000).toFixed(1)}M`
      if (number >= 10_000) return `${Math.round(number / 1000)}k`
      if (number >= 1_000) return `${(number / 1000).toFixed(1)}k`
      return String(number)
    }

    function sanitizeUsage(value) {
      if (!value || typeof value !== 'object') return undefined
      const out = {}
      for (const key of ['inputTokens', 'outputTokens', 'totalTokens', 'cacheReadTokens', 'cacheWriteTokens', 'reasoningTokens']) {
        const number = Number(value[key])
        if (Number.isFinite(number) && number > 0) out[key] = number
      }
      return Object.keys(out).length > 0 ? out : undefined
    }

    function UsageGlyph() {
      return h(
        'svg',
        { width: 10, height: 10, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
        h('ellipse', { cx: 8, cy: 3.8, rx: 4.6, ry: 1.8, stroke: 'currentColor', strokeWidth: 1.1 }),
        h('path', { d: 'M3.4 3.8v8.4c0 1 2.1 1.8 4.6 1.8s4.6-.8 4.6-1.8V3.8', stroke: 'currentColor', strokeWidth: 1.1 }),
        h('path', { d: 'M3.4 8c0 1 2.1 1.8 4.6 1.8S12.6 9 12.6 8', stroke: 'currentColor', strokeWidth: 1.1 })
      )
    }

    /** 与宿主 formatQuoteText 一致：每行加 >。 */
    function formatQuote(text) {
      return String(text ?? '').replace(/\r\n?/gu, '\n').split('\n').map((line) => `> ${line}`).join('\n')
    }

    /** 一条用户消息的模型可见文本（引文 + 用户追加的话）。 */
    function fullUserText(item) {
      const quote = item.quote ? formatQuote(item.quote) : ''
      return [quote, item.text].filter(Boolean).join('\n\n')
    }

    /** 主对话同款引文：蓝色 + 引号图标，可带移除按钮。 */
    function QuoteBlock({ text, removable, onRemove, t }) {
      return h(
        'div',
        { className: 'dsa-quote' },
        h(
          'span',
          { className: 'dsa-quote-mark', 'aria-hidden': true },
          h(
            'svg',
            { width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none' },
            h('g', { transform: 'translate(6.8 2.4)' },
              h('path', { d: 'M2.8125 0.583008L3.2002 1.16602C2.43912 1.6713 1.88491 2.41238 1.60547 3.25684H2.98926V6.70605H0V4.52148C1.96593e-05 2.70313 0.9109 1.00575 2.42578 0L2.8125 0.583008Z', fill: 'currentColor' }),
              h('path', { d: 'M7.50781 0.583008L7.89551 1.16602C7.13443 1.6713 6.58022 2.41238 6.30078 3.25684H7.68457V6.70605H4.69531V4.52148C4.69533 2.70313 5.60621 1.00575 7.12109 0L7.50781 0.583008Z', fill: 'currentColor' })
            )
          )
        ),
        h('span', { className: 'dsa-quote-text', title: text }, text),
        removable
          ? h(
              'button',
              {
                type: 'button',
                className: 'dsa-quote-remove',
                title: t('quote.remove'),
                'aria-label': t('quote.remove'),
                onClick: onRemove
              },
              '×'
            )
          : null
      )
    }

    /** 消息时间：当天只显示 HH:MM，跨天补 M/D。 */
    function formatStamp(at) {
      const date = new Date(Number(at) || Date.now())
      if (Number.isNaN(date.getTime())) return ''
      const time = date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })
      const now = new Date()
      return date.toDateString() === now.toDateString()
        ? time
        : `${date.getMonth() + 1}/${date.getDate()} ${time}`
    }

    /** 消息复制按钮：复制成功短暂变成对勾。 */
    function CopyButton({ t, text }) {
      const [copied, setCopied] = React.useState(false)
      const timer = React.useRef(null)
      React.useEffect(() => () => {
        if (timer.current) clearTimeout(timer.current)
      }, [])
      const onClick = async () => {
        try {
          await navigator.clipboard.writeText(text)
        } catch {
          return
        }
        setCopied(true)
        if (timer.current) clearTimeout(timer.current)
        timer.current = setTimeout(() => setCopied(false), 1200)
      }
      return h(
        'button',
        {
          type: 'button',
          className: 'dsa-copy',
          title: copied ? t('msg.copied') : t('msg.copy'),
          'aria-label': copied ? t('msg.copied') : t('msg.copy'),
          onClick
        },
        copied ? h(CheckGlyph) : h(CopyGlyph)
      )
    }

    // ── 历史列表 ────────────────────────────────────────────────────────────

    function HistoryView({ t, state, onOpen, onNew, onDelete }) {
      const threads = state.threads.slice().sort((a, b) => b.updatedAt - a.updatedAt)
      const [settingsOpen, setSettingsOpen] = React.useState(false)
      const [titleLimit, setTitleLimit] = React.useState(String(requestLimits.titleMaxTokens))
      const [titleMin, setTitleMin] = React.useState(String(requestLimits.titleMinChars))
      const [titleMax, setTitleMax] = React.useState(String(requestLimits.titleMaxChars))
      const [roundLimit, setRoundLimit] = React.useState(String(requestLimits.roundMaxTokens))

      const openSettings = () => {
        setTitleLimit(String(requestLimits.titleMaxTokens))
        setTitleMin(String(requestLimits.titleMinChars))
        setTitleMax(String(requestLimits.titleMaxChars))
        setRoundLimit(String(requestLimits.roundMaxTokens))
        setSettingsOpen(true)
      }
      const saveSettings = () => {
        saveRequestLimits({
          titleMaxTokens: Number(titleLimit),
          titleMinChars: Number(titleMin),
          titleMaxChars: Number(titleMax),
          roundMaxTokens: Number(roundLimit)
        })
        setSettingsOpen(false)
      }
      const resetSettings = () => {
        setTitleLimit(String(DEFAULT_LIMITS.titleMaxTokens))
        setTitleMin(String(DEFAULT_LIMITS.titleMinChars))
        setTitleMax(String(DEFAULT_LIMITS.titleMaxChars))
        setRoundLimit(String(DEFAULT_LIMITS.roundMaxTokens))
      }

      const settingsDialog = settingsOpen
        ? h(
            'div',
            {
              className: 'dsa-settings-backdrop',
              onClick: () => setSettingsOpen(false)
            },
            h(
              'div',
              { className: 'dsa-settings-dialog', onClick: (event) => event.stopPropagation() },
              h('div', { className: 'dsa-settings-title' }, t('settings.title')),
              h(
                'div',
                { className: 'dsa-settings-section' },
                h('span', { className: 'dsa-settings-section-title' }, t('settings.namingSection')),
                h('span', { className: 'dsa-settings-section-line' })
              ),
              h(
                'label',
                { className: 'dsa-settings-field' },
                h('span', { className: 'dsa-settings-label' }, t('settings.titleLimit')),
                h('input', {
                  className: 'dsa-settings-input',
                  type: 'number',
                  min: 16,
                  max: 2048,
                  step: 1,
                  value: titleLimit,
                  onChange: (event) => setTitleLimit(event.target.value)
                }),
                h('span', { className: 'dsa-settings-hint' }, t('settings.default', { value: DEFAULT_LIMITS.titleMaxTokens }))
              ),
              h(
                'div',
                { className: 'dsa-settings-row' },
                h(
                  'label',
                  { className: 'dsa-settings-field' },
                  h('span', { className: 'dsa-settings-label' }, t('settings.titleMin')),
                  h('input', {
                    className: 'dsa-settings-input',
                    type: 'number',
                    min: 1,
                    max: 12,
                    step: 1,
                    value: titleMin,
                    onChange: (event) => setTitleMin(event.target.value)
                  }),
                  h('span', { className: 'dsa-settings-hint' }, t('settings.default', { value: DEFAULT_LIMITS.titleMinChars }))
                ),
                h(
                  'label',
                  { className: 'dsa-settings-field' },
                  h('span', { className: 'dsa-settings-label' }, t('settings.titleMax')),
                  h('input', {
                    className: 'dsa-settings-input',
                    type: 'number',
                    min: 1,
                    max: 20,
                    step: 1,
                    value: titleMax,
                    onChange: (event) => setTitleMax(event.target.value)
                  }),
                  h('span', { className: 'dsa-settings-hint' }, t('settings.default', { value: DEFAULT_LIMITS.titleMaxChars }))
                )
              ),
              h(
                'div',
                { className: 'dsa-settings-section' },
                h('span', { className: 'dsa-settings-section-title' }, t('settings.toolSection')),
                h('span', { className: 'dsa-settings-section-line' })
              ),
              h(
                'label',
                { className: 'dsa-settings-field' },
                h('span', { className: 'dsa-settings-label' }, t('settings.roundLimit')),
                h('input', {
                  className: 'dsa-settings-input',
                  type: 'number',
                  min: 256,
                  max: 65536,
                  step: 1,
                  value: roundLimit,
                  onChange: (event) => setRoundLimit(event.target.value)
                }),
                h('span', { className: 'dsa-settings-hint' }, t('settings.default', { value: DEFAULT_LIMITS.roundMaxTokens }))
              ),
              h('div', { className: 'dsa-settings-hint' }, t('settings.hint')),
              h(
                'div',
                { className: 'dsa-settings-actions' },
                h(
                  'button',
                  { type: 'button', className: 'dsa-settings-btn', onClick: resetSettings },
                  t('settings.reset')
                ),
                h('span', { className: 'dsa-head-spacer' }),
                h(
                  'button',
                  { type: 'button', className: 'dsa-settings-btn', onClick: () => setSettingsOpen(false) },
                  t('settings.cancel')
                ),
                h(
                  'button',
                  { type: 'button', className: 'dsa-settings-btn dsa-settings-btn-primary', onClick: saveSettings },
                  t('settings.save')
                )
              )
            )
          )
        : null

      const head = h(
        'div',
        { className: 'dsa-head' },
        h('span', { className: 'dsa-head-title' }, t('history.title')),
        threads.length > 0 ? h('span', { className: 'dsa-count' }, threads.length) : null,
        h('span', { className: 'dsa-head-spacer' }),
        h(
          'button',
          { type: 'button', className: 'dsa-new', onClick: onNew },
          h(PlusGlyph, { size: 12 }),
          t('history.new')
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'dsa-icon-btn',
            title: t('settings.title'),
            'aria-label': t('settings.title'),
            onClick: openSettings
          },
          h(GearGlyph)
        )
      )

      if (threads.length === 0) {
        return h(
          'div',
          { className: 'dsa-root' },
          h('style', null, CSS),
          head,
          settingsDialog,
          h(
            'div',
            { className: 'dsa-empty' },
            h('span', { className: 'dsa-empty-icon' }, h(ChatGlyph, { size: 32 })),
            h('div', { className: 'dsa-empty-title' }, t('history.empty.title')),
            h('div', { className: 'dsa-empty-body' }, t('history.empty.body')),
            h(
              'button',
              { type: 'button', className: 'dsa-new', onClick: onNew, style: { marginTop: 4 } },
              h(PlusGlyph, { size: 12 }),
              t('history.empty.action')
            )
          )
        )
      }

      return h(
        'div',
        { className: 'dsa-root' },
        h('style', null, CSS),
        head,
        settingsDialog,
        h(
          'div',
          { className: 'dsa-list' },
          threads.map((thread) =>
            h(
              'div',
              {
                key: thread.id,
                className: 'dsa-item',
                role: 'button',
                tabIndex: 0,
                onClick: () => onOpen(thread.id),
                onKeyDown: (event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault()
                    onOpen(thread.id)
                  }
                }
              },
              h('span', { className: 'dsa-item-icon' }, h(ChatGlyph, { size: 15 })),
              h(
                'span',
                { className: 'dsa-item-main' },
                h('span', { className: 'dsa-item-title' }, thread.title || t('thread.newTitle')),
                h(
                  'span',
                  { className: 'dsa-item-meta' },
                  thread.streaming ? t('history.streaming') : relativeTime(thread.updatedAt, t)
                )
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'dsa-item-del',
                  title: t('history.delete'),
                  'aria-label': t('history.delete'),
                  onClick: (event) => {
                    event.stopPropagation()
                    onDelete(thread.id)
                  },
                  onKeyDown: (event) => event.stopPropagation()
                },
                h(TrashGlyph)
              )
            )
          )
        )
      )
    }

    /** Lucide "settings" 图标（ISC 许可）的路径，按 24×24 画布缩放到当前尺寸。 */
    function GearGlyph({ size = 14 }) {
      return h(
        'svg',
        { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', 'aria-hidden': true },
        h('path', {
          d: 'M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z',
          stroke: 'currentColor',
          strokeWidth: 1.6,
          strokeLinecap: 'round',
          strokeLinejoin: 'round'
        }),
        h('circle', { cx: 12, cy: 12, r: 3, stroke: 'currentColor', strokeWidth: 1.6 })
      )
    }

    function PlusGlyph({ size = 14 }) {
      return h(
        'svg',
        { width: size, height: size, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
        h('path', { d: 'M8 3.2v9.6M3.2 8h9.6', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round' })
      )
    }

    // ── 输入卡片（DSH 主输入框样式）─────────────────────────────────────────

    function ChevronDownGlyph() {
      return h(
        'svg',
        { width: 10, height: 10, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
        h('path', { d: 'm4 6 4 4 4-4', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round' })
      )
    }

    function ChevronUpGlyph() {
      return h(
        'svg',
        { width: 12, height: 12, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
        h('path', { d: 'm4 10 4-4 4 4', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round' })
      )
    }

    function Composer({ t, state, sessionId, draft, setDraft, onSend, onStop, onNew, streaming, canSend, quote, onRemoveQuote, activity, visible, focusQuote, onFocusConsumed }) {
      const inputRef = React.useRef(null)
      const menuRef = React.useRef(null)
      const modelBtnRef = React.useRef(null)
      const depthBtnRef = React.useRef(null)
      const [menuOpen, setMenuOpen] = React.useState(false)

      const route = currentModelRoute(state)
      const label = modelDisplayName(state, t)
      const infoKey = route ? modelInfoKey(route.provider, route.model) : null
      const info = infoKey ? state.modelInfo.get(infoKey) : undefined
      const efforts = info && info.reasoning && Array.isArray(info.reasoning.efforts)
        ? info.reasoning.efforts
        : []
      const effort = currentEffort(state)

      React.useEffect(() => {
        const node = inputRef.current
        if (!node) return
        node.style.height = 'auto'
        node.style.height = `${Math.min(node.scrollHeight, 160)}px`
      }, [draft])

      // 侧问回答结束（streaming: true → false）时不抢焦点：用户可能正在主对话输入框里打字。
      const prevStreaming = React.useRef(streaming)
      React.useEffect(() => {
        const wasStreaming = prevStreaming.current
        prevStreaming.current = streaming
        if (visible === false || streaming) return
        // 刚结束的这一轮不碰焦点
        if (wasStreaming) return
        const node = inputRef.current
        if (!node) return
        // 焦点已在别的输入框/可编辑元素里（主对话输入框等）就不动它
        const active = document.activeElement
        const editing = Boolean(
          active
          && active !== node
          && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.isContentEditable)
        )
        if (editing) return
        node.focus()
      }, [streaming, visible])

      // 用户从主对话点「侧边提问」带引用进来：只聚焦这一次，之后正常流程不再抢焦点。
      React.useEffect(() => {
        if (!focusQuote) return
        inputRef.current?.focus()
        onFocusConsumed?.()
      }, [focusQuote])

      React.useEffect(() => {
        if (!menuOpen) return undefined
        const onPointerDown = (event) => {
          if (modelBtnRef.current && modelBtnRef.current.contains(event.target)) return
          if (depthBtnRef.current && depthBtnRef.current.contains(event.target)) return
          if (menuRef.current && !menuRef.current.contains(event.target)) setMenuOpen(false)
        }
        document.addEventListener('pointerdown', onPointerDown)
        return () => document.removeEventListener('pointerdown', onPointerDown)
      }, [menuOpen])

      const openMenu = () => {
        const next = !menuOpen
        setMenuOpen(next)
        if (next) {
          void ensureCatalog(sessionId)
          void ensureRoute(sessionId, true)
          if (route) void ensureModelInfo(sessionId, route.provider, route.model)
        }
      }

      const onKeyDown = (event) => {
        if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent?.isComposing) {
          event.preventDefault()
          if (!streaming && canSend) onSend()
        }
      }

      const check = (active) => h('span', { className: 'dsa-menu-check' }, active ? '✓' : '')
      const menuItems = []
      menuItems.push(h('div', { key: 'title-model', className: 'dsa-menu-title' }, t('menu.model')))
      menuItems.push(
        h(
          'div',
          {
            key: 'follow',
            className: 'dsa-menu-item',
            onClick: () => {
              followMainModel(sessionId)
              setMenuOpen(false)
            }
          },
          check(!state.prefs.provider),
          h('span', { className: 'dsa-menu-label' }, t('menu.follow')),
          state.route ? h('span', { className: 'dsa-menu-hint' }, routeLabel(state, state.route)) : null
        )
      )

      if (state.catalog) {
        for (const provider of state.catalog) {
          if (!provider.models || provider.models.length === 0) continue
          menuItems.push(
            h('div', { key: `provider-${provider.id}`, className: 'dsa-menu-sub' }, provider.name || provider.id)
          )
          for (const model of provider.models) {
            const active = state.prefs.provider === provider.id && state.prefs.model === model.id
            menuItems.push(
              h(
                'div',
                {
                  key: `model-${provider.id}-${model.id}`,
                  className: 'dsa-menu-item',
                  onClick: () => {
                    selectModel(sessionId, provider.id, model.id)
                    setMenuOpen(false)
                  }
                },
                check(active),
                h('span', { className: 'dsa-menu-label' }, model.name || model.id)
              )
            )
          }
        }
      } else {
        menuItems.push(
          h('div', { key: 'catalog-note', className: 'dsa-menu-note' }, state.catalogLoading ? t('menu.loading') : t('menu.failed'))
        )
      }

      menuItems.push(h('div', { key: 'sep', className: 'dsa-menu-sep' }))
      menuItems.push(h('div', { key: 'title-effort', className: 'dsa-menu-title' }, t('menu.effort')))
      if (!route) {
        menuItems.push(h('div', { key: 'no-route', className: 'dsa-menu-note' }, t('menu.noRoute')))
      } else if (info === undefined) {
        menuItems.push(h('div', { key: 'effort-loading', className: 'dsa-menu-note' }, t('menu.loading')))
      } else {
        menuItems.push(
          h(
            'div',
            {
              key: 'effort-default',
              className: 'dsa-menu-item',
              onClick: () => {
                selectEffort(sessionId, 'default')
                setMenuOpen(false)
              }
            },
            check(!effort),
            h('span', { className: 'dsa-menu-label' }, t('menu.effortDefault'))
          )
        )
        for (const item of efforts) {
          menuItems.push(
            h(
              'div',
              {
                key: `effort-${item.id}`,
                className: 'dsa-menu-item',
                onClick: () => {
                  selectEffort(sessionId, item.id)
                  setMenuOpen(false)
                }
              },
              check(effort === item.id),
              h('span', { className: 'dsa-menu-label' }, item.name || item.id),
              item.description ? h('span', { className: 'dsa-menu-hint' }, item.description) : null
            )
          )
        }
        if (efforts.length === 0) {
          menuItems.push(h('div', { key: 'no-effort', className: 'dsa-menu-note' }, t('menu.noEffort')))
        }
      }

      menuItems.push(h('div', { key: 'sep-depth', className: 'dsa-menu-sep' }))
      menuItems.push(h('div', { key: 'title-depth', className: 'dsa-menu-title' }, t('depth.label')))
      for (const value of ['quick', 'normal', 'careful']) {
        menuItems.push(
          h(
            'div',
            {
              key: `depth-${value}`,
              className: 'dsa-menu-item',
              onClick: () => {
                selectDepth(sessionId, value)
                setMenuOpen(false)
              }
            },
            check(state.prefs.depth === value),
            h('span', { className: 'dsa-menu-label' }, t(`depth.${value}`)),
            h('span', { className: 'dsa-menu-hint' }, t(`depth.${value}.hint`))
          )
        )
      }

      const menu = menuOpen
        ? h('div', { className: 'dsa-menu', ref: menuRef, role: 'menu' }, menuItems)
        : null

      return h(
        React.Fragment,
        null,
        activity
          ? h('div', { className: 'dsa-activity' }, h('span', { className: 'dsa-activity-dot' }), activity)
          : null,
        h(
          'div',
          { className: 'dsa-card' },
          menu,
          quote
            ? h(QuoteBlock, { text: quote, removable: true, onRemove: onRemoveQuote, t })
            : null,
          h('textarea', {
            ref: inputRef,
            className: 'dsa-draft',
            rows: 1,
            value: draft,
            placeholder: t('composer.placeholder'),
            spellCheck: false,
            autoComplete: 'off',
            onChange: (event) => setDraft(event.target.value),
            onKeyDown
          }),
          h(
            'div',
            { className: 'dsa-row' },
            h(
              'div',
              { className: 'dsa-row-left' },
              h(
                'button',
                {
                  type: 'button',
                  className: 'dsa-plus',
                  title: t('composer.new'),
                  'aria-label': t('composer.new'),
                  onClick: onNew
                },
                h(PlusGlyph, { size: 14 })
              ),
              h(
                'span',
                { className: 'dsa-ro', title: t('composer.readonly.tooltip') },
                h(LockGlyph),
                t('composer.readonly')
              )
            ),
            h(
              'div',
              { className: 'dsa-row-right' },
              h(
                'button',
                {
                  ref: depthBtnRef,
                  type: 'button',
                  className: 'dsa-depth-btn',
                  title: t('depth.label'),
                  onClick: openMenu
                },
                t(`depth.${state.prefs.depth}`)
              ),
              h(
                'button',
                {
                  ref: modelBtnRef,
                  type: 'button',
                  className: 'dsa-model-btn',
                  title: route ? `${t('menu.model')}：${routeLabel(state, route)}` : t('menu.model'),
                  'aria-haspopup': 'menu',
                  'aria-expanded': menuOpen,
                  onClick: openMenu
                },
                h('span', { className: 'dsa-model' }, label),
                h(ChevronDownGlyph)
              ),
              streaming
                ? h(
                    'button',
                    {
                      type: 'button',
                      className: 'dsa-send dsa-stop',
                      title: t('composer.stop'),
                      'aria-label': t('composer.stop'),
                      onClick: onStop
                    },
                    h(StopGlyph)
                  )
                : h(
                    'button',
                    {
                      type: 'button',
                      className: 'dsa-send',
                      title: t('composer.send'),
                      'aria-label': t('composer.send'),
                      disabled: !canSend,
                      onClick: onSend
                    },
                    h(SendGlyph)
                  )
            )
          )
        )
      )
    }

    // ── 线程视图 ────────────────────────────────────────────────────────────

    function ReasoningBlock({ t, text, pending }) {
      const [open, setOpen] = React.useState(Boolean(pending))
      const wasPending = React.useRef(Boolean(pending))
      React.useEffect(() => {
        if (wasPending.current && !pending) setOpen(false)
        wasPending.current = Boolean(pending)
      }, [pending])
      if (!text) return null
      return h(
        'div',
        { className: 'dsa-reasoning' },
        h(
          'button',
          {
            type: 'button',
            className: 'dsa-reasoning-head',
            onClick: () => setOpen((value) => !value)
          },
          h('span', { className: 'dsa-reasoning-title' }, pending ? t('reasoning.thinking') : t('reasoning.title')),
          h('span', { className: 'dsa-reasoning-count' }, t('reasoning.count', { count: text.length })),
          h(
            'span',
            { className: open ? 'dsa-reasoning-caret open' : 'dsa-reasoning-caret' },
            h(ChevronDownGlyph)
          )
        ),
        open ? h('div', { className: 'dsa-reasoning-body' }, text) : null
      )
    }

    function ThreadView({ t, state, sessionId, thread, onBack, onDelete, onNew, visible }) {
      const [draft, setDraft] = React.useState('')
      const scrollRef = React.useRef(null)
      const stickRef = React.useRef(true)
      const threadId = thread?.id ?? ''

      React.useEffect(() => {
        setDraft('')
        stickRef.current = true
      }, [threadId])

      React.useEffect(() => {
        const node = scrollRef.current
        if (!node || !stickRef.current) return
        node.scrollTop = node.scrollHeight
      }, [thread?.items.length, thread?.streaming, thread?.items[thread?.items.length - 1]?.text])

      const onScroll = () => {
        const node = scrollRef.current
        if (!node) return
        stickRef.current = node.scrollHeight - node.scrollTop - node.clientHeight < 80
      }

      const send = (text) => {
        const value = String(text ?? draft).trim()
        const quote = thread ? null : state.pendingQuote
        if ((!value && !quote) || thread?.streaming) return
        setDraft('')
        if (thread) {
          void askThread(sessionId, thread.id, value)
          return
        }
        const question = [quote ? formatQuote(quote) : '', value].filter(Boolean).join('\n\n')
        startThread(sessionId, question, titleFrom(quote || value), {
          role: 'user',
          text: value,
          ...(quote ? { quote } : {})
        })
        clearPendingQuote(sessionId)
      }

      const handleNew = () => {
        setDraft('')
        onNew()
      }

      const decideTokenLimit = (allow) => {
        const pending = thread?.pendingLimit
        if (!pending || !pending.answerId) return
        thread.pendingLimit = null
        notify(sessionId)
        void fetch(ROUTE_TOKEN_DECISION, {
          method: 'POST',
          cache: 'no-store',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ answerId: pending.answerId, allow })
        }).catch(() => {
          /* 询问已超时/连接已断：忽略即可 */
        })
      }

      const inherited = thread?.meta?.inherited
      const subtitle = inherited
        ? t('thread.inherited', { count: inherited })
        : t('thread.context')

      const head = h(
        'div',
        { className: 'dsa-head' },
        h(
          'button',
          {
            type: 'button',
            className: 'dsa-icon-btn',
            title: t('thread.back'),
            'aria-label': t('thread.back'),
            onClick: onBack
          },
          h(ArrowLeftGlyph)
        ),
        h(
          'span',
          { style: { display: 'flex', flexDirection: 'column', minWidth: 0, gap: 0 } },
          h('span', { className: 'dsa-head-title' }, thread?.title || t('thread.newTitle')),
          h('span', { className: 'dsa-head-sub' }, subtitle)
        ),
        h('span', { className: 'dsa-head-spacer' }),
        thread
          ? h(
              'button',
              {
                type: 'button',
                className: 'dsa-icon-btn',
                title: t('thread.delete'),
                'aria-label': t('thread.delete'),
                onClick: () => onDelete(thread.id)
              },
              h(TrashGlyph)
            )
          : null
      )

      const items = thread?.items ?? []
      const body =
        items.length === 0
          ? h(
              'div',
              { className: 'dsa-empty' },
              h('span', { className: 'dsa-empty-icon' }, h(ChatGlyph, { size: 32 })),
              h('div', { className: 'dsa-empty-title' }, t('thread.empty.title')),
              h('div', { className: 'dsa-empty-body' }, t('thread.empty.body')),
              h(
                'div',
                { className: 'dsa-chips' },
                h(
                  'button',
                  { type: 'button', className: 'dsa-chip', onClick: () => send(t('thread.example1')) },
                  t('thread.example1')
                ),
                h(
                  'button',
                  { type: 'button', className: 'dsa-chip', onClick: () => send(t('thread.example2')) },
                  t('thread.example2')
                )
              )
            )
          : h(
              'div',
              { className: 'dsa-scroll', ref: scrollRef, onScroll },
              items.map((item, index) => {
                if (item.role === 'user') {
                  return h(
                    'div',
                    { className: 'dsa-msg dsa-msg-user', key: `u-${index}` },
                    h(
                      'div',
                      { className: 'dsa-bubble' },
                      item.quote ? h(QuoteBlock, { text: item.quote, t }) : null,
                      item.text ? h('div', { className: 'dsa-bubble-text' }, item.text) : null
                    ),
                    h(
                      'div',
                      { className: 'dsa-msg-meta' },
                      h(CopyButton, { t, text: fullUserText(item) }),
                      h('span', { className: 'dsa-time' }, formatStamp(item.at))
                    )
                  )
                }
                return h(
                  'div',
                  { className: 'dsa-msg', key: `a-${index}` },
                  h(
                    'div',
                    { className: 'dsa-answer' },
                    h(
                      'span',
                      { className: 'dsa-answer-mark', 'aria-hidden': true },
                      h(ChatGlyph, { size: 12 })
                    ),
                    h(
                      'div',
                      { className: 'dsa-answer-body' },
                      h(ReasoningBlock, { t, text: item.reasoning, pending: Boolean(item.pending) }),
                      item.text
                        ? h('div', { className: 'dsa-md' }, renderMarkdown(stripToolMarkup(item.text)))
                        : item.pending
                          ? h('span', { className: 'dsa-dots' }, h('i'), h('i'), h('i'))
                          : item.stopped
                            ? t('status.stopped')
                            : null,
                      item.pending && item.text
                        ? h('span', { className: 'dsa-dots', style: { marginLeft: 6 } }, h('i'), h('i'), h('i'))
                        : null
                    )
                  ),
                  h(
                    'div',
                    { className: 'dsa-msg-meta dsa-msg-meta-assistant' },
                    item.text ? h(CopyButton, { t, text: stripToolMarkup(item.text) }) : null,
                    item.usage
                      ? h(
                          'span',
                          {
                            className: 'dsa-usage',
                            title: t('msg.usage.title', {
                              input: item.usage.inputTokens ?? 0,
                              output: item.usage.outputTokens ?? 0
                            })
                          },
                          h(UsageGlyph),
                          t('msg.usage', {
                            total: formatTokenCount(
                              item.usage.totalTokens
                                ?? ((item.usage.inputTokens ?? 0) + (item.usage.outputTokens ?? 0))
                            )
                          })
                        )
                      : null,
                    h('span', { className: 'dsa-time' }, formatStamp(item.at))
                  )
                )
              })
            )

      return h(
        'div',
        { className: 'dsa-root' },
        h('style', null, CSS),
        head,
        body,
        thread?.error
          ? h('div', { className: 'dsa-error', role: 'alert' }, `${t('error.label')}: ${thread.error}`)
          : thread?.truncated
            ? h('div', { className: 'dsa-truncated' }, t('msg.truncated'))
            : thread?.notice
              ? h('div', { className: 'dsa-notice' }, thread.notice)
              : null,
        thread?.pendingLimit
          ? h(
              'div',
              { className: 'dsa-limit-backdrop' },
              h(
                'div',
                { className: 'dsa-limit-sheet', onClick: (event) => event.stopPropagation() },
                h('div', { className: 'dsa-limit-title' }, t('limit.title')),
                h(
                  'div',
                  { className: 'dsa-limit-body' },
                  t('limit.body', {
                    used: formatTokenCount(thread.pendingLimit.usedTokens),
                    limit: formatTokenCount(thread.pendingLimit.limit),
                    reserve: formatTokenCount(thread.pendingLimit.reserve)
                  })
                ),
                thread.pendingLimit.partial
                  ? h('div', { className: 'dsa-limit-body' }, t('limit.partial'))
                  : null,
                h(
                  'div',
                  { className: 'dsa-limit-actions' },
                  h(
                    'button',
                    { type: 'button', className: 'dsa-limit-btn', onClick: () => decideTokenLimit(false) },
                    t('limit.decline')
                  ),
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'dsa-limit-btn dsa-limit-btn-primary',
                      onClick: () => decideTokenLimit(true)
                    },
                    t('limit.add')
                  )
                )
              )
            )
          : null,
        h(Composer, {
          t,
          state,
          sessionId,
          draft,
          setDraft,
          onSend: () => send(),
          onStop: () => thread && stopThread(sessionId, thread.id),
          onNew: handleNew,
          streaming: Boolean(thread?.streaming),
          canSend: Boolean(draft.trim() || (!thread && state.pendingQuote)),
          quote: thread ? null : state.pendingQuote,
          onRemoveQuote: () => clearPendingQuote(sessionId),
          activity: thread?.activity,
          visible,
          focusQuote: state.focusQuote,
          onFocusConsumed: () => {
            state.focusQuote = false
          }
        })
      )
    }

    // ── 后台任务页签 ────────────────────────────────────────────────────────

    function JobsGlyph({ size = 16 }) {
      return h(
        'svg',
        { width: size, height: size, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
        h('rect', { x: 2.4, y: 2.4, width: 11.2, height: 11.2, rx: 2, stroke: 'currentColor', strokeWidth: 1.2 }),
        h('path', { d: 'M5 6h6M5 8.4h6M5 10.8h4', stroke: 'currentColor', strokeWidth: 1.2, strokeLinecap: 'round' })
      )
    }

    function firstLine(text, max = 120) {
      const value = String(text ?? '')
      const line = value.split('\n').find((part) => part.trim()) ?? value
      return line.length > max ? `${line.slice(0, max)}…` : line
    }

    function formatDuration(ms) {
      const total = Math.max(0, Math.round(Number(ms) / 1000))
      const hours = Math.floor(total / 3600)
      const minutes = Math.floor((total % 3600) / 60)
      const seconds = total % 60
      if (hours > 0) return `${hours}h ${minutes}m`
      if (minutes > 0) return `${minutes}m ${seconds}s`
      return `${seconds}s`
    }

    function formatCountdown(ms) {
      const total = Math.max(0, Math.ceil(Number(ms) / 1000))
      const hours = Math.floor(total / 3600)
      const minutes = Math.floor((total % 3600) / 60)
      const seconds = total % 60
      return hours > 0
        ? `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
        : `${minutes}:${String(seconds).padStart(2, '0')}`
    }

    function parseDurationMs(text) {
      const source = String(text ?? '')
      let total = 0
      const pattern = /(\d+(?:\.\d+)?)\s*(hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s|小时|分钟|秒)/gi
      let match
      while ((match = pattern.exec(source)) !== null) {
        const unit = match[2].toLowerCase()
        const factor = unit.startsWith('h') || unit === '小时'
          ? 3_600_000
          : unit.startsWith('m') || unit === '分钟'
            ? 60_000
            : 1_000
        total += Number(match[1]) * factor
      }
      if (total === 0) {
        const sleep = source.match(/\bsleep\s+(\d+(?:\.\d+)?)\b/i)
        if (sleep) total = Number(sleep[1]) * 1000
      }
      if (total === 0) {
        const clock = source.match(/\b(\d{1,2}):(\d{2})(?::(\d{2}))?\b/)
        if (clock) {
          total = clock[3] === undefined
            ? (Number(clock[1]) * 60 + Number(clock[2])) * 1000
            : (Number(clock[1]) * 3600 + Number(clock[2]) * 60 + Number(clock[3])) * 1000
        }
      }
      return total
    }

    function jobTimer(job) {
      const text = `${job.label ?? ''} ${job.progress ?? ''} ${job.detail ?? ''}`
      if (!/(timer|countdown|倒计时|\bsleep\s+\d)/i.test(text)) return null
      const duration = parseDurationMs(text)
      if (!duration) return null
      return { duration, deadline: Number(job.startedAt) + duration }
    }

    function looksLikeDownload(job) {
      const label = String(job.label ?? '')
      return /(wget|aria2c?|git\s+clone|pip\s+download)\b/i.test(label)
        || /\bcurl\b[^\n]*\s(?:-o|--output|-O)\b/i.test(label)
    }

    function jobDownload(job, output) {
      const text = `${job.label ?? ''}\n${output ?? ''}`
      const downloadish = looksLikeDownload(job)
        || /(Downloading|下载中?)/i.test(text)
        || (/\d{1,3}(?:\.\d+)?\s*%/.test(text) && /(?:[KMG]i?B\/s|ETA)/i.test(text))
      if (!downloadish) return null
      const percents = [...text.matchAll(/(\d{1,3}(?:\.\d+)?)\s*%/g)]
      const percent = percents.length
        ? Math.min(100, Math.max(0, Number(percents[percents.length - 1][1])))
        : null
      const speed = [...text.matchAll(/(\d+(?:\.\d+)?)\s*([KMG]i?B\/s)/gi)].at(-1)
      const eta = text.match(/(?:ETA|剩余|left)\s*[:：]?\s*([0-9]+(?::[0-9]{2})?(?:\s*[hms])?)/i)
      return {
        percent,
        speed: speed ? `${speed[1]} ${speed[2]}` : null,
        eta: eta ? eta[1] : null
      }
    }

    function jobStatusText(job, t) {
      const status = String(job.status ?? '')
      const key = `jobs.status.${status}`
      const text = t(key)
      return text === key ? status : text
    }

    function jobStatusColor(job, stuck) {
      if (stuck) return 'var(--dsw-alias-state-error-primary)'
      if (job.status === 'running') return 'var(--dsw-alias-state-business-primary)'
      if (job.status === 'stopping') return 'var(--dsw-alias-state-warn-primary)'
      if (job.status === 'completed') return 'var(--dsw-alias-state-success-primary)'
      if (job.status === 'failed') return 'var(--dsw-alias-state-error-primary)'
      return 'var(--dsw-alias-state-idle-primary)'
    }

    const SPLIT_CSS = `
      .dsa-split { display: flex; flex-direction: column; height: 100%; min-height: 0; }
      .dsa-split-top { flex: none; min-height: 0; display: flex; flex-direction: column; }
      .dsa-split-bottom { flex: 1; min-height: 0; overflow: hidden; border-top: 1px solid var(--dsw-alias-border-l1); }
      .dsa-split-handle { flex: none; height: 8px; display: flex; align-items: center; justify-content: center; cursor: row-resize; background: var(--dsw-alias-bg-base); touch-action: none; }
      .dsa-split-grip { width: 36px; height: 2px; border-radius: 999px; background: var(--dsw-alias-border-l2); }
      .dsa-split-handle:hover .dsa-split-grip, .dsa-split-handle:active .dsa-split-grip { background: var(--dsw-alias-brand-primary); }
      .dsa-split-hidden { display: none; }
      .dsa-jobs-collapsed { flex: none; display: flex; align-items: center; gap: 6px; width: 100%; height: 30px; padding: 0 12px; border: none; border-top: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-secondary); font-size: 11px; cursor: pointer; }
      .dsa-jobs-collapsed:hover { background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); }
      .dsa-jobs-collapsed .dsa-count { margin-left: 0; }
      .dsa-jobs-collapsed svg:last-child { margin-left: auto; }
    `

    const JOBS_CSS = `
      .dsa-jobs { position: relative; display: flex; flex-direction: column; height: 100%; min-height: 0; background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary); font-size: 13px; }
      .dsa-jobs-head { flex: none; display: flex; align-items: center; gap: 8px; padding: 10px 12px; border-bottom: 1px solid var(--dsw-alias-border-l1); }
      .dsa-jobs-head .dsa-head-title { font-size: 13px; font-weight: 600; }
      .dsa-jobs-head .dsa-head-spacer { flex: 1; }
      .dsa-jobs-list { flex: 1; min-height: 0; overflow-y: auto; padding: 10px 12px 18px; display: flex; flex-direction: column; gap: 10px; }
      .dsa-jobs-list::-webkit-scrollbar { width: 8px; }
      .dsa-jobs-list::-webkit-scrollbar-thumb { background: var(--dsw-alias-border-l1); border-radius: 999px; }
      .dsa-jobs .dsa-count { display: inline-grid; place-items: center; min-width: 18px; height: 18px; padding: 0 5px; border-radius: 999px; background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-secondary); font-size: 11px; }
      .dsa-jobs .dsa-empty { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 9px; padding: 28px 18px; text-align: center; }
      .dsa-jobs .dsa-empty-icon { color: var(--dsw-alias-brand-primary); opacity: .9; }
      .dsa-jobs .dsa-empty-title { font-size: 14px; font-weight: 600; }
      .dsa-jobs .dsa-icon-btn { display: grid; place-items: center; width: 26px; height: 26px; border: none; border-radius: 7px; background: transparent; color: var(--dsw-alias-label-secondary); cursor: pointer; padding: 0; }
      .dsa-jobs .dsa-icon-btn:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); }
      .dsa-jobs .dsa-icon-btn:disabled { opacity: .35; cursor: default; }
      .dsa-jobs-rename { flex: none; border: none; background: transparent; color: var(--dsw-alias-label-secondary); font-size: 11px; cursor: pointer; padding: 3px 6px; border-radius: 6px; }
      .dsa-jobs-rename:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); }
      .dsa-jobs-rename:disabled { opacity: .4; cursor: default; }
      .dsa-job-card { border: 1px solid var(--dsw-alias-border-l1); border-radius: 12px; padding: 10px 12px; background: var(--dsw-alias-bg-layer-1); }
      .dsa-job-head { display: flex; align-items: center; gap: 8px; min-width: 0; }
      .dsa-job-dot { flex: none; width: 8px; height: 8px; border-radius: 50%; }
      .dsa-job-title { flex: 1; min-width: 0; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .dsa-job-status { flex: none; font-size: 11px; color: var(--dsw-alias-label-secondary); white-space: nowrap; }
      .dsa-job-cmd { margin: 6px 0 0; padding: 6px 8px; border-radius: 7px; background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-secondary); font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 11px; line-height: 1.5; max-height: 66px; overflow: auto; white-space: pre-wrap; word-break: break-word; }
      .dsa-job-detail { margin-top: 6px; font-size: 12px; color: var(--dsw-alias-label-secondary); white-space: pre-wrap; word-break: break-word; }
      .dsa-job-timer, .dsa-job-dl { margin-top: 8px; }
      .dsa-job-timer-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 11px; color: var(--dsw-alias-label-secondary); }
      .dsa-job-bar { margin-top: 4px; height: 6px; border-radius: 999px; background: var(--dsw-alias-bg-layer-2); overflow: hidden; }
      .dsa-job-bar i { display: block; height: 100%; border-radius: inherit; background: var(--dsw-alias-brand-primary); }
      .dsa-job-bar i.dsa-job-indeterminate { width: 35%; animation: dsa-job-slide 1.2s ease-in-out infinite; }
      @keyframes dsa-job-slide { 0% { margin-left: -35%; } 100% { margin-left: 100%; } }
      .dsa-job-dl-meta { margin-top: 4px; font-size: 11px; color: var(--dsw-alias-label-secondary); }
      .dsa-job-alert { margin-top: 8px; padding: 6px 8px; border-radius: 7px; background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 10%, transparent); color: var(--dsw-alias-state-error-primary); font-size: 12px; }
      .dsa-job-meta { margin-top: 8px; font-size: 11px; color: var(--dsw-alias-label-secondary); }
      .dsa-job-actions { display: flex; flex-wrap: wrap; gap: 6px; justify-content: flex-end; margin-top: 8px; }
      .dsa-job-btn { border: 1px solid var(--dsw-alias-border-l1); background: transparent; color: var(--dsw-alias-label-secondary); border-radius: 7px; padding: 4px 9px; font-size: 12px; cursor: pointer; }
      .dsa-job-btn:hover:not(:disabled) { background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); }
      .dsa-job-btn:disabled { opacity: .45; cursor: default; }
      .dsa-job-btn-danger { color: var(--dsw-alias-state-error-primary); border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 35%, transparent); }
      .dsa-job-log { margin: 8px 0 0; padding: 8px; border-radius: 8px; background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 11px; line-height: 1.5; max-height: 240px; overflow: auto; white-space: pre-wrap; word-break: break-word; }
      .dsa-job-backdrop { position: absolute; inset: 0; z-index: 20; background: rgb(0 0 0 / 35%); display: grid; place-items: center; padding: 16px; }
      .dsa-job-dialog { width: min(100%, 420px); max-height: 100%; overflow: auto; border-radius: 12px; background: var(--dsw-alias-bg-overlay); box-shadow: 0 12px 40px rgb(0 0 0 / 35%); padding: 14px; }
      .dsa-job-dialog-title { font-size: 14px; font-weight: 600; }
      .dsa-job-dialog-sub { margin-top: 4px; font-size: 12px; color: var(--dsw-alias-label-secondary); word-break: break-word; }
      .dsa-job-reason { box-sizing: border-box; width: 100%; margin-top: 10px; padding: 8px 10px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 8px; background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); font: inherit; font-size: 13px; resize: vertical; outline: none; }
      .dsa-job-reason:focus { border-color: var(--dsw-alias-brand-primary); }
      .dsa-job-notify-title { margin-top: 12px; font-size: 12px; font-weight: 600; }
      .dsa-job-radio { display: flex; align-items: flex-start; gap: 7px; margin-top: 7px; font-size: 12px; color: var(--dsw-alias-label-secondary); cursor: pointer; }
      .dsa-job-radio input { margin-top: 2px; }
      .dsa-job-dialog-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 14px; }
    `

    function JobsTab({ sessionId, t, useTabInfo, openSideAsk, onCountChange, onCollapse }) {
      const info = useTabInfo()
      const visible = info?.tab?.visible ?? true
      const [jobs, setJobs] = React.useState([])
      const [now, setNow] = React.useState(Date.now())
      const [error, setError] = React.useState(null)
      const [expanded, setExpanded] = React.useState(() => new Set())
      const [outputs, setOutputs] = React.useState(() => new Map())
      const [stopTarget, setStopTarget] = React.useState(null)
      const [reason, setReason] = React.useState('')
      const [notifyMode, setNotifyMode] = React.useState('inject')
      const [busy, setBusy] = React.useState(false)
      const [stopError, setStopError] = React.useState(null)
      const expandedRef = React.useRef(expanded)
      const lastChangeRef = React.useRef(new Map())
      const titleQueueRef = React.useRef([])
      const queuedRef = React.useRef(new Set())
      const attemptedRef = React.useRef(new Set())
      const titleBusyRef = React.useRef(false)
      const [, bumpTitles] = React.useReducer((value) => value + 1, 0)

      React.useEffect(() => {
        expandedRef.current = expanded
      }, [expanded])

      const refreshJobs = React.useCallback(async () => {
        try {
          const response = await fetch(
            `${ROUTE_JOBS}?sessionId=${encodeURIComponent(sessionId)}`,
            { cache: 'no-store' }
          )
          const data = await response.json()
          if (!response.ok || !data?.ok) throw new Error(data?.error || '加载失败')
          const list = Array.isArray(data.jobs) ? data.jobs : []
          setJobs(list)
          onCountChange?.(list.length)
          setError(null)
          return list
        } catch (err) {
          setError(String(err?.message ?? err))
          return []
        }
      }, [sessionId, onCountChange])

      const refreshOutput = React.useCallback(async (jobId) => {
        try {
          const response = await fetch(
            `${ROUTE_JOB_OUTPUT}?sessionId=${encodeURIComponent(sessionId)}&jobId=${encodeURIComponent(jobId)}`,
            { cache: 'no-store' }
          )
          const data = await response.json()
          if (!response.ok || !data?.ok) return
          const text = (data.chunks ?? []).map((chunk) => chunk.text ?? '').join('')
          setOutputs((prev) => {
            const next = new Map(prev)
            next.set(jobId, text)
            return next
          })
        } catch {
          /* 输出读不到就保持旧值 */
        }
      }, [sessionId])

      const pumpTitles = React.useCallback(async () => {
        if (titleBusyRef.current) return
        titleBusyRef.current = true
        try {
          while (titleQueueRef.current.length > 0) {
            const job = titleQueueRef.current.shift()
            if (!job || jobTitles.has(job.id) || attemptedRef.current.has(job.id)) continue
            attemptedRef.current.add(job.id)
            try {
              const response = await fetch(ROUTE_JOB_TITLE, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({
                  sessionId,
                  command: job.label,
                  maxTokens: requestLimits.titleMaxTokens,
                  minChars: requestLimits.titleMinChars,
                  maxChars: requestLimits.titleMaxChars
                })
              })
              const data = await response.json()
              const title = data?.ok && typeof data.title === 'string' ? data.title.trim() : ''
              if (title) {
                jobTitles.set(job.id, title)
                saveJobTitles()
                bumpTitles()
              }
            } catch {
              /* 起名失败就用命令当标题 */
            }
          }
        } finally {
          titleBusyRef.current = false
        }
      }, [sessionId])

      React.useEffect(() => {
        if (!visible) return undefined
        let disposed = false
        let timer
        const tick = async () => {
          const list = await refreshJobs()
          let budget = 20
          for (const job of list) {
            if (budget <= 0) break
            if (jobTitles.has(job.id) || attemptedRef.current.has(job.id) || queuedRef.current.has(job.id)) continue
            queuedRef.current.add(job.id)
            titleQueueRef.current.push(job)
            budget -= 1
          }
          void pumpTitles()
          const ids = new Set(expandedRef.current)
          for (const job of list) {
            if (job.status === 'running' && looksLikeDownload(job)) ids.add(job.id)
          }
          for (const id of ids) await refreshOutput(id)
          if (!disposed) timer = setTimeout(tick, JOBS_POLL_MS)
        }
        void tick()
        const clock = setInterval(() => setNow(Date.now()), 1000)
        return () => {
          disposed = true
          clearTimeout(timer)
          clearInterval(clock)
        }
      }, [visible, refreshJobs, refreshOutput, pumpTitles])

      React.useEffect(() => {
        const at = Date.now()
        for (const job of jobs) {
          const signature = `${job.status}|${job.progress ?? ''}|${job.detail ?? ''}|${job.output?.total ?? 0}`
          const previous = lastChangeRef.current.get(job.id)
          if (!previous || previous.signature !== signature) {
            lastChangeRef.current.set(job.id, { signature, at })
          }
        }
      }, [jobs])

      const toggleLogs = (job) => {
        setExpanded((prev) => {
          const next = new Set(prev)
          if (next.has(job.id)) next.delete(job.id)
          else next.add(job.id)
          return next
        })
        if (!outputs.has(job.id)) void refreshOutput(job.id)
      }

      const quote = (job) => {
        const output = outputs.get(job.id) ?? ''
        const lines = [
          `${t('jobs.quote.title')}：${firstLine(job.label, 160)}`,
          t('jobs.quote.status', { status: jobStatusText(job, t) }),
          t('jobs.quote.command', { command: job.label })
        ]
        const tail = output.slice(-1200)
        if (tail.trim()) lines.push(`${t('jobs.quote.output')}\n${tail}`)
        draftWithQuote(sessionId, lines.join('\n'))
        openSideAsk()
        const state = sessionState(sessionId)
        setTimeout(() => {
          if (state.openIntent === 'thread') state.openIntent = null
        }, 2000)
      }

      const openStop = (job) => {
        setStopTarget(job)
        setReason('')
        setNotifyMode('inject')
        setStopError(null)
      }

      const confirmStop = async () => {
        if (!stopTarget || busy) return
        setBusy(true)
        setStopError(null)
        try {
          const response = await fetch(ROUTE_JOB_STOP, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              sessionId,
              jobId: stopTarget.id,
              reason,
              notify: notifyMode
            })
          })
          const data = await response.json()
          if (!response.ok || !data?.ok) throw new Error(data?.error || t('jobs.stop.failed'))
          setStopTarget(null)
          await refreshJobs()
        } catch (err) {
          setStopError(String(err?.message ?? err))
        } finally {
          setBusy(false)
        }
      }

      const renameAll = () => {
        if (jobs.length === 0) return
        for (const job of jobs) jobTitles.delete(job.id)
        saveJobTitles()
        attemptedRef.current.clear()
        queuedRef.current.clear()
        titleQueueRef.current = []
        for (const job of jobs) {
          queuedRef.current.add(job.id)
          titleQueueRef.current.push(job)
        }
        bumpTitles()
        void pumpTitles()
      }

      const settledJobs = jobs.filter((job) => job.status !== 'running' && job.status !== 'stopping')
      const clearDone = async () => {
        if (settledJobs.length === 0) return
        try {
          const response = await fetch(ROUTE_JOB_CLEAR, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ sessionId })
          })
          const data = await response.json()
          if (!response.ok || !data?.ok) throw new Error(data?.error || '清空失败')
          for (const job of settledJobs) jobTitles.delete(job.id)
          saveJobTitles()
          bumpTitles()
          await refreshJobs()
        } catch (error) {
          setError(String(error?.message ?? error))
        }
      }

      const sorted = jobs.slice().sort((a, b) => {
        const liveA = a.status === 'running' || a.status === 'stopping' ? 0 : 1
        const liveB = b.status === 'running' || b.status === 'stopping' ? 0 : 1
        return liveA - liveB || Number(b.startedAt) - Number(a.startedAt)
      })

      const list = sorted.length === 0
        ? h(
            'div',
            { className: 'dsa-empty' },
            h('span', { className: 'dsa-empty-icon' }, h(JobsGlyph, { size: 30 })),
            h('div', { className: 'dsa-empty-title' }, t('jobs.empty'))
          )
        : sorted.map((job) => {
            const output = outputs.get(job.id) ?? ''
            const timer = jobTimer(job)
            const download = jobDownload(job, output)
            const lastChange = lastChangeRef.current.get(job.id)?.at ?? Number(job.startedAt)
            const stuck = Boolean(timer && job.status === 'running'
              && now > timer.deadline + 5000 && now - lastChange > 5000)
            const remaining = timer ? timer.deadline - now : 0
            const live = job.status === 'running' || job.status === 'stopping'
            const timerRatio = timer
              ? Math.min(100, Math.max(0, ((now - Number(job.startedAt)) / timer.duration) * 100))
              : 0

            const generatedTitle = jobTitles.get(job.id)
            return h(
              'div',
              { key: job.id, className: 'dsa-job-card' },
              h(
                'div',
                { className: 'dsa-job-head' },
                h('span', { className: 'dsa-job-dot', style: { background: jobStatusColor(job, stuck) } }),
                h(
                  'span',
                  {
                    className: 'dsa-job-title',
                    title: generatedTitle ? `${generatedTitle} — ${job.label}` : job.label
                  },
                  generatedTitle || firstLine(job.label, 90)
                ),
                h('span', { className: 'dsa-job-status' }, jobStatusText(job, t))
              ),
              h('pre', { className: 'dsa-job-cmd', title: job.label }, job.label),
              job.progress || job.detail
                ? h('div', { className: 'dsa-job-detail' }, job.progress ?? job.detail)
                : null,
              timer && live
                ? h(
                    'div',
                    { className: 'dsa-job-timer' },
                    h(
                      'div',
                      { className: 'dsa-job-timer-head' },
                      h('span', null, t('jobs.timer')),
                      h(
                        'span',
                        null,
                        remaining >= 0
                          ? t('jobs.remaining', { time: formatCountdown(remaining) })
                          : t('jobs.overdue', { time: formatCountdown(-remaining) })
                      )
                    ),
                    h('div', { className: 'dsa-job-bar' }, h('i', { style: { width: `${timerRatio}%` } }))
                  )
                : null,
              download
                ? h(
                    'div',
                    { className: 'dsa-job-dl' },
                    h(
                      'div',
                      { className: 'dsa-job-bar' },
                      download.percent === null
                        ? h('i', { className: 'dsa-job-indeterminate' })
                        : h('i', { style: { width: `${download.percent}%` } })
                    ),
                    h(
                      'div',
                      { className: 'dsa-job-dl-meta' },
                      download.percent === null
                        ? t('jobs.download.unknown')
                        : `${download.percent}%`,
                      download.speed ? ` · ${download.speed}` : '',
                      download.eta ? ` · ${t('jobs.eta', { eta: download.eta })}` : ''
                    )
                  )
                : null,
              stuck
                ? h('div', { className: 'dsa-job-alert' }, `${t('jobs.stuck')}：${t('jobs.stuck.body')}`)
                : null,
              h(
                'div',
                {
                  className: 'dsa-job-meta',
                  title: `${new Date(Number(job.startedAt)).toLocaleString()}${job.finishedAt ? ` → ${new Date(Number(job.finishedAt)).toLocaleString()}` : ''}`
                },
                `${t('jobs.started', { time: formatStamp(job.startedAt) })} · ${job.finishedAt
                  ? t('jobs.ran', { time: formatDuration(Number(job.finishedAt) - Number(job.startedAt)) })
                  : t('jobs.elapsed', { time: formatDuration(now - Number(job.startedAt)) })}`
              ),
              h(
                'div',
                { className: 'dsa-job-actions' },
                h('button', { type: 'button', className: 'dsa-job-btn', onClick: () => toggleLogs(job) },
                  expanded.has(job.id) ? t('jobs.hideLogs') : t('jobs.logs')),
                h('button', { type: 'button', className: 'dsa-job-btn', onClick: () => quote(job) }, t('jobs.quote')),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'dsa-job-btn dsa-job-btn-danger',
                    disabled: !live,
                    onClick: () => openStop(job)
                  },
                  t('jobs.stop')
                )
              ),
              expanded.has(job.id)
                ? h('pre', { className: 'dsa-job-log' },
                    outputs.has(job.id) ? (output.slice(-20_000) || t('jobs.noOutput')) : t('menu.loading'))
                : null
            )
          })

      const dialog = stopTarget
        ? h(
            'div',
            {
              className: 'dsa-job-backdrop',
              onClick: () => { if (!busy) setStopTarget(null) }
            },
            h(
              'div',
              { className: 'dsa-job-dialog', onClick: (event) => event.stopPropagation() },
              h('div', { className: 'dsa-job-dialog-title' }, t('jobs.stop.title')),
              h('div', { className: 'dsa-job-dialog-sub' }, firstLine(stopTarget.label, 160)),
              h('textarea', {
                className: 'dsa-job-reason',
                rows: 3,
                value: reason,
                placeholder: t('jobs.stop.reasonPlaceholder'),
                onChange: (event) => setReason(event.target.value)
              }),
              h('div', { className: 'dsa-job-notify-title' }, t('jobs.stop.notify')),
              h(
                'label',
                { className: 'dsa-job-radio' },
                h('input', {
                  type: 'radio',
                  name: 'dsa-job-notify',
                  checked: notifyMode === 'inject',
                  onChange: () => setNotifyMode('inject')
                }),
                t('jobs.stop.inject')
              ),
              h(
                'label',
                { className: 'dsa-job-radio' },
                h('input', {
                  type: 'radio',
                  name: 'dsa-job-notify',
                  checked: notifyMode === 'message',
                  onChange: () => setNotifyMode('message')
                }),
                t('jobs.stop.message')
              ),
              stopError ? h('div', { className: 'dsa-job-alert' }, stopError) : null,
              h(
                'div',
                { className: 'dsa-job-dialog-actions' },
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'dsa-job-btn',
                    disabled: busy,
                    onClick: () => setStopTarget(null)
                  },
                  t('jobs.stop.cancel')
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'dsa-job-btn dsa-job-btn-danger',
                    disabled: busy,
                    onClick: confirmStop
                  },
                  t('jobs.stop.confirm')
                )
              )
            )
          )
        : null

      return h(
        'div',
        { className: 'dsa-jobs' },
        h('style', null, JOBS_CSS),
        h(
          'div',
          { className: 'dsa-jobs-head' },
          h('span', { className: 'dsa-head-title' }, t('jobs.title')),
          h('span', { className: 'dsa-count' }, jobs.length),
          h('span', { className: 'dsa-head-spacer' }),
          h(
            'button',
            {
              type: 'button',
              className: 'dsa-icon-btn',
              title: t('jobs.clearDone'),
              'aria-label': t('jobs.clearDone'),
              disabled: settledJobs.length === 0,
              onClick: () => { void clearDone() }
            },
            h(TrashGlyph)
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'dsa-jobs-rename',
              title: t('jobs.rename'),
              disabled: jobs.length === 0,
              onClick: renameAll
            },
            t('jobs.rename')
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'dsa-icon-btn',
              title: t('jobs.refresh'),
              'aria-label': t('jobs.refresh'),
              onClick: () => { void refreshJobs() }
            },
            '↻'
          ),
          onCollapse
            ? h(
                'button',
                {
                  type: 'button',
                  className: 'dsa-icon-btn',
                  title: t('jobs.collapse'),
                  'aria-label': t('jobs.collapse'),
                  onClick: onCollapse
                },
                h(ChevronDownGlyph)
              )
            : null
        ),
        error ? h('div', { className: 'dsa-job-alert', style: { margin: '8px 12px 0' } }, error) : null,
        h('div', { className: 'dsa-jobs-list' }, list),
        dialog
      )
    }

    // ── 页签 ────────────────────────────────────────────────────────────────

    function SideAskTab({ sessionId, t, useTabInfo, openSideAsk }) {
      const info = useTabInfo()
      const visible = info?.tab?.visible ?? true
      const state = useSession(sessionId)
      const activeThread = state.activeId
        ? state.threads.find((thread) => thread.id === state.activeId)
        : undefined

      React.useEffect(() => {
        void ensureRoute(sessionId)
      }, [sessionId])

      // 每次真正挂载（关掉页签再打开、刷新后）都先回到历史列表；
      // 从主对话选中文字点「侧边提问」时会带 openIntent，直接进新线程。
      React.useEffect(() => {
        const state = sessionState(sessionId)
        if (state.openIntent === 'thread') {
          state.openIntent = null
          return
        }
        showHistory(sessionId)
      }, [sessionId])

      const view = state.view === 'thread' && (state.activeId === null || activeThread !== undefined)
        ? 'thread'
        : 'history'

      const [ratio, setRatio] = React.useState(() => {
        const raw = Number(window.localStorage.getItem(SPLIT_STORAGE))
        return Number.isFinite(raw) && raw >= 20 && raw <= 80 ? raw : 58
      })
      const splitRef = React.useRef(null)
      const ratioRef = React.useRef(ratio)
      const draggingRef = React.useRef(false)
      const [jobCount, setJobCount] = React.useState(null)
      const [userCollapsed, setUserCollapsed] = React.useState(false)
      const [manualExpanded, setManualExpanded] = React.useState(false)
      // 一旦展开过后台任务栏，即使任务随后结束/清空也不再自动收起，避免面板闪出闪回。
      const [hadJobs, setHadJobs] = React.useState(false)
      const collapsed = userCollapsed
        || (!manualExpanded && !hadJobs && (jobCount === null || jobCount === 0))
      const onJobCountChange = React.useCallback((count) => {
        setJobCount(count)
        if (count > 0) setHadJobs(true)
      }, [])
      const expandJobs = () => {
        setManualExpanded(true)
        setUserCollapsed(false)
        setRatio(50)
      }
      const collapseJobs = () => {
        setManualExpanded(false)
        setUserCollapsed(true)
      }

      React.useEffect(() => {
        ratioRef.current = ratio
      }, [ratio])

      const onHandleDown = (event) => {
        draggingRef.current = true
        event.currentTarget.setPointerCapture?.(event.pointerId)
        event.preventDefault()
      }
      const onHandleMove = (event) => {
        if (!draggingRef.current || !splitRef.current) return
        const rect = splitRef.current.getBoundingClientRect()
        if (rect.height <= 0) return
        const next = Math.min(80, Math.max(20, ((event.clientY - rect.top) / rect.height) * 100))
        ratioRef.current = next
        setRatio(next)
      }
      const onHandleUp = (event) => {
        if (!draggingRef.current) return
        draggingRef.current = false
        try {
          event.currentTarget.releasePointerCapture?.(event.pointerId)
        } catch {
          /* 指针捕获可能已释放 */
        }
        try {
          window.localStorage.setItem(SPLIT_STORAGE, String(Math.round(ratioRef.current)))
        } catch {
          /* 存不下只影响下次默认比例 */
        }
      }

      const content = view === 'history'
        ? h(HistoryView, {
            t,
            state,
            onOpen: (id) => openThread(sessionId, id),
            onNew: () => newThreadView(sessionId),
            onDelete: (id) => deleteThread(sessionId, id)
          })
        : h(ThreadView, {
            t,
            state,
            sessionId,
            thread: activeThread ?? null,
            onBack: () => showHistory(sessionId),
            onDelete: (id) => deleteThread(sessionId, id),
            onNew: () => newThreadView(sessionId),
            visible
          })

      return h(
        'div',
        { className: 'dsa-split', ref: splitRef },
        h('style', null, SPLIT_CSS),
        h(
          'div',
          {
            className: 'dsa-split-top',
            style: collapsed ? { flex: 1 } : { height: `${ratio}%` }
          },
          content
        ),
        collapsed
          ? null
          : h(
              'div',
              {
                className: 'dsa-split-handle',
                role: 'separator',
                'aria-orientation': 'horizontal',
                'aria-valuenow': Math.round(ratio),
                onPointerDown: onHandleDown,
                onPointerMove: onHandleMove,
                onPointerUp: onHandleUp,
                onPointerCancel: onHandleUp
              },
              h('span', { className: 'dsa-split-grip' })
            ),
        h(
          'div',
          { className: collapsed ? 'dsa-split-bottom dsa-split-hidden' : 'dsa-split-bottom' },
          h(JobsTab, {
            sessionId,
            t,
            useTabInfo,
            openSideAsk,
            onCountChange: onJobCountChange,
            onCollapse: collapseJobs
          })
        ),
        collapsed
          ? h(
              'button',
              {
                type: 'button',
                className: 'dsa-jobs-collapsed',
                title: t('jobs.expand'),
                onClick: expandJobs
              },
              h(JobsGlyph, { size: 13 }),
              h('span', null, t('jobs.title')),
              jobCount ? h('span', { className: 'dsa-count' }, jobCount) : null,
              h(ChevronUpGlyph)
            )
          : null
      )
    }

    // ── 主对话选中文字时的两个动作 ──────────────────────────────────────────
    // 通过 slot priority 覆盖 message-quotes 的 quote 表面，同时保留「引用文本」
    // 原行为，并在旁边加「侧边提问」。

    const SELECTION_CSS = `
      .dsa-sel-actions { display: flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: 6px; }
      .dsa-sel-btn { padding: 5px 10px; border: none; border-radius: 999px; corner-shape: round; background: var(--dsw-alias-button-floating-fill); --dsw-elevation-stroke-color: var(--dsw-alias-border-l3); box-shadow: var(--dsw-elevation-panel); color: var(--dsw-alias-label-primary); font: var(--dsw-font-xs-13); cursor: pointer; white-space: nowrap; }
      .dsa-sel-btn:focus-visible, .dsa-sel-btn:hover { background: var(--dsw-alias-button-floating-hover); }
    `

    function SelectionActions({ dismiss, readText, clearSelection, inputActions, useSession, sideAsk, t }) {
      const enabled = useSession((session) => !session.removed && (session.subagent === null
        || (session.subagent.address.mode === 'continuable' && session.subagent.parentAvailable === true)))

      React.useEffect(() => {
        if (!enabled) dismiss()
      }, [enabled, dismiss])

      if (!enabled) return null

      const quote = () => {
        const text = readText()
        if (text === null) {
          dismiss()
          return
        }
        if (!inputActions.insertQuote(text)) return
        clearSelection()
        dismiss()
      }

      const ask = () => {
        const text = readText()
        if (text === null) {
          dismiss()
          return
        }
        sideAsk(text)
        clearSelection()
        dismiss()
      }

      return h(
        React.Fragment,
        null,
        h('style', null, SELECTION_CSS),
        h(
          'div',
          { className: 'dsa-sel-actions' },
          h(
            'button',
            {
              type: 'button',
              className: 'dsa-sel-btn',
              onPointerDown: (event) => event.preventDefault(),
              onClick: quote
            },
            t('select.quote')
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'dsa-sel-btn',
              onPointerDown: (event) => event.preventDefault(),
              onClick: ask
            },
            t('select.ask')
          )
        )
      )
    }

    // ── 输入框旁的入口按钮 ──────────────────────────────────────────────────

    function SideAskButton({ t, open }) {
      const [hover, setHover] = React.useState(false)
      return h(
        'button',
        {
          type: 'button',
          title: t('open.tooltip'),
          'aria-label': t('open.label'),
          onClick: open,
          onMouseDown: (event) => event.preventDefault(),
          onMouseEnter: () => setHover(true),
          onMouseLeave: () => setHover(false),
          style: {
            display: 'grid',
            placeItems: 'center',
            flex: 'none',
            width: 28,
            height: 28,
            padding: 0,
            border: 'none',
            borderRadius: 999,
            cursor: 'pointer',
            background: hover ? 'var(--dsw-alias-interactive-bg-hover)' : 'transparent',
            color: hover ? 'var(--dsw-alias-label-primary)' : 'var(--dsw-alias-label-secondary)'
          }
        },
        h(ChatGlyph, { size: 16 })
      )
    }

    // ── 客户端插件 ──────────────────────────────────────────────────────────

    return {
      inject: ['slots', 'locale', 'sidebarRight', 'sidebarRightTabs'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh: ZH, en: EN }), 'dsh-side-ask: 文案')
        const t = ctx.locale.bind(NS)

        ctx.effect(
          () =>
            ctx.sidebarRightTabs.register({
              id: TAB_ID,
              kind: KIND,
              keepMounted: true,
              title: () => t('tab.title'),
              guide: [
                {
                  id: 'sideask',
                  order: 40,
                  title: () => t('guide.title'),
                  description: () => t('guide.description'),
                  icon: ChatGlyph
                }
              ]
            }),
          'dsh-side-ask: 右侧边栏页签类型'
        )

        ctx.effect(
          () =>
            ctx.slots.inject('sidebar.right.pane.tab', () =>
              ctx.slots.register(
                {
                  name: 'sidebar.right.pane.tab',
                  key: TAB_ID,
                  locale: NS,
                  inject: (sessionId) => ({
                    openSideAsk: () => ctx.sidebarRight.openTab(KIND)
                  })
                },
                SideAskTab
              )
            ),
          'dsh-side-ask: 右侧边栏页签主体'
        )

        ctx.effect(
          () =>
            ctx.sidebarRightTabs.register({
              id: JOBS_TAB_ID,
              kind: JOBS_KIND,
              keepMounted: true,
              title: () => t('jobs.title')
            }),
          'dsh-side-ask: 后台任务页签类型'
        )

        ctx.effect(
          () =>
            ctx.slots.inject('sidebar.right.pane.tab', () =>
              ctx.slots.register(
                {
                  name: 'sidebar.right.pane.tab',
                  key: JOBS_TAB_ID,
                  locale: NS,
                  inject: (sessionId) => ({
                    openSideAsk: () => ctx.sidebarRight.openTab(KIND)
                  })
                },
                JobsTab
              )
            ),
          'dsh-side-ask: 后台任务页签主体'
        )

        ctx.effect(
          () =>
            ctx.slots.inject('conversation.chat.text-interaction', () =>
              ctx.slots.register(
                {
                  name: 'conversation.chat.text-interaction',
                  key: 'quote',
                  priority: -1,
                  locale: NS,
                  inject: (sessionId) => ({
                    sideAsk: (text) => {
                      if (!String(text ?? '').trim()) return
                      draftWithQuote(sessionId, text)
                      ctx.sidebarRight.openTab(KIND)
                      const state = sessionState(sessionId)
                      // 如果页签已经挂着，openIntent 不会在挂载时被消费，避免它一直留着影响下次重挂。
                      setTimeout(() => {
                        if (state.openIntent === 'thread') state.openIntent = null
                      }, 2000)
                    }
                  })
                },
                SelectionActions
              )
            ),
          'dsh-side-ask: 选中文字动作'
        )

        ctx.effect(
          () =>
            ctx.slots.inject('conversation.input.right', () =>
              ctx.slots.register(
                {
                  name: 'conversation.input.right',
                  id: TAB_ID,
                  order: 20,
                  locale: NS,
                  inject: (sessionId) => ({
                    open: () => {
                      // 先回到历史列表，再展开侧栏：对上“点侧边提问先看历史”。
                      showHistory(sessionId)
                      ctx.sidebarRight.openTab(KIND)
                    }
                  })
                },
                SideAskButton
              )
            ),
          'dsh-side-ask: 输入框入口'
        )
      }
    }
  }
})
