/**
 * 侧问 · dsh-side-ask —— 宿主半边
 * ============================================================================
 *
 * 做的事：
 *   1. 提供 POST /dsh-side-ask/rpc/ask（SSE 流式），给右侧边栏的「侧问」页签用；
 *   2. 每次提问都从主对话的 Session 日志重新取上下文（session.deriveMessages()），
 *      所以主对话后来新增的消息也会被读到；
 *   3. 侧问的问答不写回主对话：不 append 任何 Session 事件，主 Agent 完全不受影响；
 *   4. 模型沿用主对话最近一次请求的 provider/model，读不到时退回默认模型。
 *
 * 浏览器半边（client.js）只负责画页签、保存侧问线程、把 SSE 增量贴到界面上。
 */

import { randomUUID } from 'node:crypto'

/** 插件名，与 package.json 的 name 一致。 */
export const name = 'dsh-side-ask'

/** 侧问接口路径。避开 /api（DSH 在那上面挂了鉴权 fence）。 */
const ROUTE_PATH = '/dsh-side-ask/rpc/ask'

/** 只读地告诉侧栏：主对话当前用哪个模型（输入卡片右下角显示）。 */
const SESSION_PATH = '/dsh-side-ask/rpc/session'
const MODELS_PATH = '/dsh-side-ask/rpc/models'
const MODEL_INFO_PATH = '/dsh-side-ask/rpc/model'

/** 本轮 token 用完时，前端用它回话「追加 / 放弃」。 */
const TOKEN_DECISION_PATH = '/dsh-side-ask/rpc/token-decision'
const JOBS_PATH = '/dsh-side-ask/rpc/jobs'
const JOB_OUTPUT_PATH = '/dsh-side-ask/rpc/job-output'
const JOB_STOP_PATH = '/dsh-side-ask/rpc/job-stop'
const JOB_TITLE_PATH = '/dsh-side-ask/rpc/job-title'
const JOB_CLEAR_PATH = '/dsh-side-ask/rpc/job-clear'

/** 请求体上限。 */
const MAX_BODY_BYTES = 256 * 1024

/** 主对话上下文最多带多少字符（按 message 粗算，超出就留最近的消息）。 */
const MAX_CONTEXT_CHARS = 120_000
/** 起名只带最近一小段主对话，避免每个任务都烧掉整段上下文。 */
const NAMING_CONTEXT_CHARS = 12_000

/** 单条工具结果 / 普通文本的截断长度。 */
const TOOL_TEXT_LIMIT = 2_500
const MESSAGE_TEXT_LIMIT = 8_000

/** 侧问回答的 token 上限（每一轮单独计算，不跨轮累计）。 */
const ANSWER_MAX_TOKENS = 8_192

/** 等用户决定「是否追加 token」的最长时间；超时按放弃处理。 */
const TOKEN_DECISION_TIMEOUT_MS = 300_000

/** 一轮回答最多追加几次 token，防止无限续写。 */
const MAX_EXTEND_ROUNDS = 3

/** 在模型没有 tools 可用的轮次附加：明确禁止再用工具格式，避免它把 DSML 标记当正文吐出来。 */
const NO_TOOLS_NOTE = '\n\n【本轮不提供任何工具】不要再尝试调用工具，也不要输出任何工具调用标记（例如 DSML 的 calls / invoke 块）；只根据已有上下文和已经拿到的工具结果，直接用文字回答；信息不足就说明缺什么。'

/** 单次侧问的兜底时限。 */
const REQUEST_TIMEOUT_MS = 300_000

/** 侧问专用的系统提示：明确它是旁注助手，没有工具权限，不接管主对话。 */
const SYSTEM_PROMPT = [
  '你是一个「侧问」助手。用户正在与另一个主助手进行主对话，现在在侧边栏向你追问。',
  '下面按时间顺序给出主对话的消息作为上下文：user / assistant / tool 三种角色，较长的工具输出可能已被截断。',
  '要求：',
  '1. 直接回答用户这次的侧问，不要复述主对话；回答要具体，能引用上下文里的代码、路径、命令时就引用。',
  '2. 你的工具：只读的 list / read / grep / glob；联网的 web_search / web_fetch；查后台任务的 job_list；停后台任务的 job_stop；给主对话发消息的 send_to_main。没有 bash/shell，也没有 ls、cat、git 等命令，不能写文件、不能执行命令。要看目录就用 list，不要去试 bash。回答中用 markdown 链接引用搜索来源的 URL。',
  '3. job_stop 和 send_to_main 会改变主对话/后台任务的状态：只有用户在本轮侧问里明确要求停止某个任务、或明确要求把内容告诉主对话时才调用；调用 job_stop 时必须带用户给出的停止原因，不要把侧问自己的猜测当成原因。job_stop 会立即停止任务并打断主对话当前轮以送达原因；send_to_main 默认不打断主对话，运行中在下一步看到，空闲时开新一轮。其它时候只回答问题，不要擅自停任务或给主对话发指令。',
  '4. 侧问的回答不会自动写入主对话；需要主对话知道时，按上一条用 send_to_main。',
  '5. 默认使用用户提问所用的语言作答。'
].join('\n')

/** 侧边提问的“思考程度”：只改系统提示，不动模型的 reasoningEffort。 */
const DEPTH_PROMPTS = {
  quick: '【思考程度：快速】请尽快给出直接答案；不要展开推理过程，不要自我复核；能一句话说清就不要写两段。',
  normal: '',
  careful: '【思考程度：谨慎】回答前请在内部多次检查：1) 主对话上下文里的关键事实是否引用正确；2) 你的推理链是否有跳步或矛盾；3) 结论是否直接回答了用户的问题。检查过程不要输出，只给最终答案。'
}

/** 判断流式文本开头是不是 DSML 工具调用标记：wait 继续等，leak 确认是，pass 正常文本。 */
function classifyDsmlShield(text) {
  const value = String(text ?? '').replace(/^\s+/, '')
  if (!value) return 'wait'
  const markers = ['<｜｜DSML｜｜', '<｜｜DSML|', '<|DSML|', '<|DSML｜']
  if (markers.some((marker) => marker.startsWith(value) || value.startsWith(marker))) {
    if (markers.some((marker) => marker.startsWith(value))) return 'wait'
    return 'leak'
  }
  return 'pass'
}

/** 某些模型在没有 tools 的轮次仍会把原生工具调用标记（DSML）当正文吐出来；去掉它。 */
function stripLeakedToolMarkup(text) {
  let out = String(text ?? '')
  // 完整 <｜｜DSML｜｜ calls> … </｜｜DSML｜｜ calls> 块
  out = out.replace(/<[|｜]{1,2}\s*DSML\s*[|｜]{1,2}[\s\S]*?<\/[|｜]{1,2}\s*DSML\s*[|｜]{1,2}\s*calls\s*>/g, '')
  // 残留的开/闭标签
  out = out.replace(/<\/?[|｜]{1,2}\s*DSML\s*[|｜]{1,2}[^>]*>/g, '')
  return out.trim()
}

// ── HTTP 小工具 ────────────────────────────────────────────────────────────

function sendJson(res, status, value) {
  const body = JSON.stringify(value)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': String(Buffer.byteLength(body))
  })
  res.end(body)
}

function clampInt(value, min, max, fallback) {
  const number = Math.floor(Number(value))
  if (!Number.isFinite(number)) return fallback
  return Math.min(max, Math.max(min, number))
}

function badRequest(message) {
  const error = new Error(message)
  error.statusCode = 400
  return error
}

function readJsonBody(req, limit = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > limit) {
        reject(badRequest('请求体太大'))
        req.destroy?.()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8')
        resolve(text ? JSON.parse(text) : {})
      } catch {
        reject(badRequest('请求格式不对（需要 JSON）'))
      }
    })
    req.on('error', reject)
  })
}

/** 写一条 SSE 事件。 */
function sseWrite(res, event) {
  try {
    res.write(`data: ${JSON.stringify(event)}\n\n`)
  } catch {
    /* 客户端已断开：让上游的 abort 收尾 */
  }
}

function clip(text, limit) {
  const value = String(text ?? '')
  if (value.length <= limit) return value
  return `${value.slice(0, limit)}\n…[已截断 ${value.length - limit} 字符]`
}

// ── 主对话上下文 ──────────────────────────────────────────────────────────

/** 一条消息的粗略字符开销。 */
function roughCost(row) {
  let cost = 0
  for (const block of row.content) {
    if (block.type === 'text') cost += block.text.length
    else if (block.type === 'tool-call') cost += block.name.length + block.arguments.length + 32
  }
  return cost + 32
}

/**
 * 把一条 Session 消息变成请求消息：丢掉 system/developer 和推理块，
 * 保留文本、工具调用与工具结果（长文本截断）；图片只留占位符。
 */
function normalizeMessage(message, options = {}) {
  const role = message?.role
  if (role !== 'user' && role !== 'assistant' && role !== 'tool') return null
  const blocks = Array.isArray(message.content) ? message.content : []
  const full = options.full === true
  const limit = role === 'tool' ? TOOL_TEXT_LIMIT : MESSAGE_TEXT_LIMIT
  const content = []
  for (const block of blocks) {
    switch (block?.type) {
      case 'text':
        if (block.text) content.push({ type: 'text', text: full ? block.text : clip(block.text, limit) })
        break
      case 'tool-call':
        content.push({
          type: 'tool-call',
          id: block.id,
          name: block.name,
          arguments: full ? block.arguments : clip(block.arguments, 1_500)
        })
        break
      case 'image':
        content.push({ type: 'text', text: '[图片已省略]' })
        break
      default:
        // reasoning / file / tool-addition / tool-removal 不进入侧问上下文
        break
    }
  }
  if (content.length === 0) return null

  if (role === 'tool') {
    return {
      role: 'tool',
      id: message.id,
      content,
      source: message.source,
      toolCallId: message.toolCallId,
      ...(message.isError ? { isError: true } : {})
    }
  }
  if (role === 'assistant') {
    // 不带 replayState：推理块已被丢掉，旧的供应商重放状态反而可能对不上。
    const source = message.source ?? {}
    return {
      role: 'assistant',
      id: message.id,
      content,
      source: { kind: 'model', provider: source.provider, model: source.model }
    }
  }
  return { role: 'user', id: message.id, content, source: message.source }
}

/**
 * 修剪工具调用配对：
 *   - 窗口开头孤立的工具结果（其 assistant tool-call 已被裁掉）删掉；
 *   - 结尾尚未拿到结果的 tool-call 删掉（主对话可能正跑到一半）；
 *   - 找不到对应 tool-call 的孤立工具结果删掉。
 */
function sanitizeToolPairs(rows) {
  const list = rows.slice()

  while (list.length > 0) {
    const first = list[0]
    if (first.role === 'tool') {
      list.shift()
      continue
    }
    if (first.role === 'assistant' && first.content.some((block) => block.type === 'tool-call')) {
      list.shift()
      while (list[0]?.role === 'tool') list.shift()
      continue
    }
    break
  }

  const last = list[list.length - 1]
  if (last?.role === 'assistant' && last.content.some((block) => block.type === 'tool-call')) {
    last.content = last.content.filter((block) => block.type !== 'tool-call')
    if (last.content.length === 0) list.pop()
  }

  const calls = new Set()
  const out = []
  for (const row of list) {
    if (row.role === 'assistant') {
      for (const block of row.content) {
        if (block.type === 'tool-call') calls.add(block.id)
      }
      out.push(row)
    } else if (row.role === 'tool') {
      if (calls.has(row.toolCallId)) out.push(row)
    } else {
      out.push(row)
    }
  }
  return out
}

/** 取主对话最近的上下文，控制在字符预算内。 */
function buildFullContext(session) {
  const rows = []
  for (const message of session.deriveMessages()) {
    const row = normalizeMessage(message, { full: true })
    if (row) rows.push(row)
  }
  return sanitizeToolPairs(rows)
}

function buildContext(session, budget) {
  const rows = []
  for (const message of session.deriveMessages()) {
    const row = normalizeMessage(message)
    if (row) rows.push(row)
  }
  if (rows.length === 0) return []

  // 只按“从尾部往前塞”会在主对话很长时把最后几条用户问题挤掉：
  // 尾部往往是工具结果/当前轮上下文，单条就能吃掉大半预算。
  // 所以先保底选最近几条用户消息和助手回答，再用尾部上下文补满。
  const selected = new Set()
  let used = 0
  const take = (index) => {
    if (index < 0 || index >= rows.length || selected.has(index)) return
    const cost = roughCost(rows[index])
    if (used + cost > budget) return
    selected.add(index)
    used += cost
  }

  const hasText = (row) => Array.isArray(row.content) && row.content.some((block) => block.type === 'text' && block.text)
  const userIndexes = []
  const assistantIndexes = []
  rows.forEach((row, index) => {
    if (!hasText(row)) return
    if (row.role === 'user') userIndexes.push(index)
    else if (row.role === 'assistant') assistantIndexes.push(index)
  })

  // 最新的优先，保证“打开侧边前最后问的那句”一定在；再往前补两条。
  for (const index of userIndexes.slice(-3).reverse()) take(index)
  for (const index of assistantIndexes.slice(-3).reverse()) take(index)

  // 剩余预算按时间倒序补当前轮的工具结果/上下文。
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    if (selected.has(index)) continue
    take(index)
  }

  const picked = [...selected]
    .sort((left, right) => left - right)
    .map((index) => rows[index])
  return sanitizeToolPairs(picked)
}

/** 侧问自己的历史问答（由浏览器半边随请求带上），让同一页签里的追问能接上。 */
function buildSideHistory(history, route) {
  if (!Array.isArray(history)) return []
  const rows = []
  for (const item of history.slice(-20)) {
    if (!item || typeof item.text !== 'string') continue
    const text = item.text.trim()
    if (!text) continue
    if (item.role === 'user') {
      rows.push({ role: 'user', content: [{ type: 'text', text: clip(text, 6_000) }] })
    } else if (item.role === 'assistant') {
      // 侧问历史里的 assistant 需要完整 Message 形状；id 只是占位，不参与路由。
      rows.push({
        role: 'assistant',
        id: randomUUID(),
        content: [{ type: 'text', text: clip(text, 6_000) }],
        source: { kind: 'model', provider: route.provider, model: route.model }
      })
    }
  }
  return rows
}

/** 主对话最近一次请求的 provider/model，读不到就用默认模型。 */
function resolveRoute(ctx, session) {
  try {
    // 主对话当前选中的模型与思考等级（pending 或上一次实际使用）。
    const selection = ctx.get('agents')?.get(session.id)?.model?.current?.()
    if (selection?.provider && selection?.model) {
      return {
        provider: selection.provider,
        model: selection.model,
        ...(selection.reasoningEffort === undefined ? {} : { reasoningEffort: selection.reasoningEffort })
      }
    }
  } catch {
    /* 读不到 agent 的实时选择时退回 set：继续看请求头 */
  }
  try {
    const config = session.requestHeader?.()?.config
    if (config?.provider && config?.model) {
      return {
        provider: config.provider,
        model: config.model,
        ...(config.reasoningEffort === undefined ? {} : { reasoningEffort: config.reasoningEffort })
      }
    }
  } catch {
    /* 没有请求头就继续走默认模型 */
  }
  try {
    const selection = ctx.get('agentDefaultModel')?.currentSelection?.()
    if (selection?.provider && selection?.model) {
      return {
        provider: selection.provider,
        model: selection.model,
        ...(selection.reasoningEffort === undefined ? {} : { reasoningEffort: selection.reasoningEffort })
      }
    }
  } catch {
    /* 默认模型也读不到就返回 undefined */
  }
  return undefined
}

// ── 只读工具（read / grep / glob）────────────────────────────────────────

const MAX_TOOL_ROUNDS = 5
const MAX_TOOL_CALLS = 10
const TOOL_OUTPUT_LIMIT = 24_000
const MAX_WALK_FILES = 4_000
const IGNORED_DIRS = new Set([
  '.git', 'node_modules', 'dist', 'build', '.venv', 'venv', '__pycache__',
  '.next', '.cache', '.turbo', 'target', '.pytest_cache'
])

/** 侧问可用的工具：只有读，没有写/执行。 */
const READ_ONLY_TOOLS = [
  {
    name: 'list',
    description: 'List a directory inside the current workspace (names only, dirs end with /). Use this instead of ls/bash.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Directory path relative to the workspace root or absolute inside it. Default ".".' }
      },
      required: [],
      additionalProperties: false
    }
  },
  {
    name: 'read',
    description: 'Read a UTF-8 text file inside the current workspace (returns numbered lines), or list a directory when path is a directory.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'File or directory path relative to the workspace root. A directory returns its entries.' },
        offset: { type: 'number', description: '1-based first line to return. Default 1.' },
        limit: { type: 'number', description: 'Maximum lines to return. Default 200, max 400.' }
      },
      required: ['path'],
      additionalProperties: false
    }
  },
  {
    name: 'grep',
    description: 'Search text files inside the current workspace with a regular expression. Returns path:line: text.',
    parameters: {
      type: 'object',
      properties: {
        pattern: { type: 'string', description: 'JavaScript regular expression source.' },
        path: { type: 'string', description: 'Directory or file to search, relative to the workspace root.' },
        include: { type: 'string', description: 'Only search files whose relative path matches this glob, e.g. *.ts.' },
        ignore_case: { type: 'boolean', description: 'Case-insensitive search.' },
        max_results: { type: 'number', description: 'Maximum matching lines. Default 100, max 300.' }
      },
      required: ['pattern'],
      additionalProperties: false
    }
  },
  {
    name: 'glob',
    description: 'List files inside the current workspace whose relative path matches a glob pattern.',
    parameters: {
      type: 'object',
      properties: {
        pattern: { type: 'string', description: 'Glob such as **/*.ts or src/*.json.' },
        path: { type: 'string', description: 'Directory to search from, relative to the workspace root.' }
      },
      required: ['pattern'],
      additionalProperties: false
    }
  },
  {
    name: 'web_search',
    description: 'Search the web for current information. Returns a summary and source URLs; cite the URLs in your answer.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search query.' },
        max_results: { type: 'number', description: 'Maximum number of sources. Default 5, max 10.' }
      },
      required: ['query'],
      additionalProperties: false
    }
  },
  {
    name: 'web_fetch',
    description: 'Fetch one HTTP(S) URL and return its decoded text content.',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'The URL to fetch.' }
      },
      required: ['url'],
      additionalProperties: false
    }
  },
  {
    name: 'job_list',
    description: 'List background jobs of the current main conversation session: id, status, title, command and start time.',
    parameters: {
      type: 'object',
      properties: {},
      required: [],
      additionalProperties: false
    }
  },
  {
    name: 'job_stop',
    description: 'Stop one background job of the current session immediately and notify the main conversation with the user-supplied reason. The notification interrupts the main conversation current turn so it is seen right away. Only call when the user explicitly asks to stop that job.',
    parameters: {
      type: 'object',
      properties: {
        jobId: { type: 'string', description: 'Job id from job_list.' },
        reason: { type: 'string', description: 'Why the user wants to stop it; copied to the main conversation.' }
      },
      required: ['jobId', 'reason'],
      additionalProperties: false
    }
  },
  {
    name: 'send_to_main',
    description: 'Send a message, plan or instruction from the user to the main conversation agent. Only call when the user explicitly asks you to tell the main conversation something.',
    parameters: {
      type: 'object',
      properties: {
        message: { type: 'string', description: 'The message to deliver to the main agent.' },
        wake: { type: 'boolean', description: 'Whether the main agent should act on it now. Default true. Use false to only add it to context.' }
      },
      required: ['message'],
      additionalProperties: false
    }
  }
]

/** 当前 Session 的工作区目录。 */
function sessionCwd(ctx, session) {
  try {
    const dir = ctx.get('workingDirectory')?.get(session)
    if (dir) return dir
  } catch {
    /* 继续用 header.cwd */
  }
  return session.header?.cwd
}

/** 解析路径并确认它没有跑出工作区。 */
async function resolveWorkspaceTarget(fs, root, path) {
  const rootTarget = await fs.resolve(root)
  const target = await fs.resolve(path && String(path).trim() ? String(path) : '.', { cwd: root })
  if (!fs.contains(rootTarget, target)) {
    throw new Error(`路径不在工作区内：${path}`)
  }
  return { rootTarget, target }
}

/** 极简 glob → RegExp：支持 *、?、**，够侧问查文件用。 */
function globToRegExp(pattern) {
  let source = String(pattern ?? '').trim().replace(/^\.\//, '').replace(/\\/g, '/')
  if (!source) source = '**'
  let out = ''
  for (let i = 0; i < source.length; i += 1) {
    const char = source[i]
    if (char === '*') {
      if (source[i + 1] === '*') {
        i += 1
        if (source[i + 1] === '/') {
          i += 1
          out += '(?:[^/]+/)*'
        } else {
          out += '.*'
        }
      } else {
        out += '[^/]*'
      }
    } else if (char === '?') {
      out += '[^/]'
    } else {
      out += char.replace(/[.+^${}()|[\]\\]/g, '\\$&')
    }
  }
  return new RegExp(`^${out}$`)
}

/** 递归列出文件（跳过依赖/构建/缓存目录）。 */
async function walkFiles(fs, dirTarget, relPrefix, out, depth) {
  if (out.length >= MAX_WALK_FILES || depth > 12) return
  let entries
  try {
    entries = await fs.listDir(dirTarget)
  } catch {
    return
  }
  for (const entry of entries) {
    const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name
    if (entry.type === 'directory') {
      if (IGNORED_DIRS.has(entry.name)) continue
      await walkFiles(fs, entry.target, rel, out, depth + 1)
    } else if (entry.type === 'file') {
      out.push({ rel, name: entry.name, target: entry.target, size: entry.size })
      if (out.length >= MAX_WALK_FILES) return
    }
  }
}

/** 读取目录：列出直接子项，供模型在只读模式下“看一眼目录里有什么”。 */
async function listDirectory(fs, target, displayPath) {
  let entries
  try {
    entries = await fs.listDir(target)
  } catch (error) {
    throw new Error(`无法读取目录：${displayPath}（${String(error?.message ?? error)}）`)
  }
  const byName = (a, b) => String(a.name).localeCompare(String(b.name))
  const dirs = entries.filter((entry) => entry.type === 'directory').sort(byName)
  const files = entries.filter((entry) => entry.type === 'file').sort(byName)
  const lines = [`目录：${displayPath || '.'}（${entries.length} 项）`]
  for (const entry of dirs) lines.push(`[dir]  ${entry.name}/`)
  for (const entry of files) {
    lines.push(`[file] ${entry.name}${entry.size !== undefined ? `  ${entry.size} B` : ''}`)
  }
  if (entries.length === 0) lines.push('（空目录）')
  lines.push('用 read 读具体文件，或用 glob(pattern:"*", path:"…") 看更深一层。')
  return clip(lines.join('\n'), TOOL_OUTPUT_LIMIT)
}

async function runReadTool(ctx, session, args) {
  const fs = ctx.get('fs')
  if (!fs) throw new Error('宿主缺少 fs 服务')
  const cwd = sessionCwd(ctx, session)
  if (!cwd) throw new Error('不知道当前工作区')
  const path = String(args?.path ?? '')
  if (!path) throw new Error('缺少 path')
  const { target } = await resolveWorkspaceTarget(fs, cwd, path)
  const info = await fs.stat(target)
  if (!info) throw new Error(`文件不存在：${path}`)
  if (info.type === 'directory') return listDirectory(fs, target, path)
  if (info.type !== 'file') throw new Error(`不是文件或目录：${path}`)
  if (info.size !== undefined && info.size > 2_000_000) throw new Error(`文件太大（${info.size} 字节），请用 offset/limit 或 grep 定位`)
  const text = await fs.readText(target)
  const lines = text.split('\n')
  const offset = Math.max(1, Math.floor(Number(args?.offset) || 1))
  const limit = Math.min(400, Math.max(1, Math.floor(Number(args?.limit) || 200)))
  const slice = lines.slice(offset - 1, offset - 1 + limit)
  const body = slice.map((line, index) => `${String(offset + index).padStart(5)}→${line}`).join('\n')
  const suffix = offset - 1 + slice.length < lines.length
    ? `\n…（共 ${lines.length} 行，已读到第 ${offset + slice.length - 1} 行）`
    : ''
  return clip(body, TOOL_OUTPUT_LIMIT) + suffix
}

async function runGrepTool(ctx, session, args) {
  const fs = ctx.get('fs')
  if (!fs) throw new Error('宿主缺少 fs 服务')
  const cwd = sessionCwd(ctx, session)
  if (!cwd) throw new Error('不知道当前工作区')
  let pattern
  try {
    pattern = new RegExp(String(args?.pattern ?? ''), args?.ignore_case ? 'i' : '')
  } catch {
    throw new Error('正则表达式无效')
  }
  if (!String(args?.pattern ?? '')) throw new Error('缺少 pattern')
  const include = args?.include ? globToRegExp(args.include) : null
  const includePlain = Boolean(args?.include) && !String(args.include).includes('/')
  const limit = Math.min(300, Math.max(1, Math.floor(Number(args?.max_results) || 100)))
  const { rootTarget } = await resolveWorkspaceTarget(fs, cwd, args?.path)
  const files = []
  const info = await fs.stat(rootTarget)
  if (info?.type === 'file') {
    files.push({ rel: '', name: '', target: rootTarget })
  } else {
    await walkFiles(fs, rootTarget, '', files, 0)
  }
  const out = []
  const started = Date.now()
  for (const file of files) {
    if (Date.now() - started > 8_000) {
      out.push('…（搜索超过 8 秒，结果不完整）')
      break
    }
    if (include && file.rel) {
      const hit = includePlain ? include.test(file.rel) || include.test(file.name) : include.test(file.rel)
      if (!hit) continue
    }
    if (file.size !== undefined && file.size > 1_000_000) continue
    let text
    try {
      text = await fs.readText(file.target)
    } catch {
      continue
    }
    const lines = text.split('\n')
    for (let index = 0; index < lines.length; index += 1) {
      if (!pattern.test(lines[index])) continue
      out.push(`${file.rel || '<file>'}:${index + 1}: ${clip(lines[index].trim(), 300)}`)
      if (out.length >= limit) return out.join('\n')
    }
  }
  return out.length > 0 ? out.join('\n') : '（没有匹配）'
}

async function runGlobTool(ctx, session, args) {
  const fs = ctx.get('fs')
  if (!fs) throw new Error('宿主缺少 fs 服务')
  const cwd = sessionCwd(ctx, session)
  if (!cwd) throw new Error('不知道当前工作区')
  const matcher = globToRegExp(args?.pattern)
  const plain = !String(args?.pattern ?? '').includes('/')
  const prefix = String(args?.path ?? '').trim().replace(/^\.\//, '').replace(/\/+$/, '')
  const { rootTarget } = await resolveWorkspaceTarget(fs, cwd, args?.path)
  const info = await fs.stat(rootTarget)
  if (info?.type === 'file') {
    return matcher.test('') ? '<file>' : '（没有匹配）'
  }
  const files = []
  await walkFiles(fs, rootTarget, '', files, 0)
  const out = []
  for (const file of files) {
    const candidates = prefix ? [file.rel, `${prefix}/${file.rel}`] : [file.rel]
    const hit = candidates.some((candidate) =>
      plain ? matcher.test(candidate) || matcher.test(file.name) : matcher.test(candidate)
    )
    if (!hit) continue
    out.push(file.rel)
    if (out.length >= 400) break
  }
  return out.length > 0 ? out.join('\n') : '（没有匹配）'
}

/** list 工具：列目录；传文件则退回按文本读取。 */
async function runListTool(ctx, session, args) {
  const fs = ctx.get('fs')
  if (!fs) throw new Error('宿主缺少 fs 服务')
  const cwd = sessionCwd(ctx, session)
  if (!cwd) throw new Error('不知道当前工作区')
  const path = String(args?.path ?? '').trim() || '.'
  const { target } = await resolveWorkspaceTarget(fs, cwd, path)
  const info = await fs.stat(target)
  if (!info) throw new Error(`目录不存在：${path}`)
  if (info.type !== 'directory') return runReadTool(ctx, session, { path, limit: 200 })
  return listDirectory(fs, target, path)
}

/** web_search / web_fetch：走宿主的 ctx.web，模型只拿到整理后的文本。 */
async function runWebTool(ctx, name, args, route) {
  const web = ctx.get('web')
  if (!web) throw new Error('宿主没有启用网页服务（ctx.web）')
  if (name === 'web_search') {
    const query = String(args?.query ?? '').trim()
    if (!query) throw new Error('web_search 需要 query')
    const result = await web.search({
      query,
      maxResults: clampInt(args?.max_results, 1, 10, 5),
      ...(route?.provider ? { llmProvider: route.provider } : {})
    })
    const parts = []
    if (result?.content) parts.push(String(result.content))
    for (const source of result?.sources ?? []) {
      const excerpt = source.summary || source.snippet || ''
      parts.push(`- [${source.title || source.url}](${source.url})${excerpt ? ` — ${excerpt}` : ''}`)
    }
    if (parts.length === 0) parts.push('没有搜索结果。')
    if (result?.truncated) parts.push('（结果已截断，可缩小查询范围。）')
    parts.push('请在回答中用 markdown 链接引用来源 URL。')
    return clip(parts.join('\n\n'), TOOL_OUTPUT_LIMIT)
  }
  const url = String(args?.url ?? '').trim()
  if (!url) throw new Error('web_fetch 需要 url')
  const result = await web.fetch({ url })
  const body = String(result?.body?.content ?? '')
  const head = `URL：${result?.url ?? url}\n状态码：${result?.statusCode ?? '未知'}`
  return clip(`${head}\n\n${body}${result?.truncated ? '\n\n（内容已截断）' : ''}`, TOOL_OUTPUT_LIMIT)
}

/**
 * 把一条消息从侧问投递给主对话。
 * mode:
 *   'inject'    — 只放进上下文，不唤醒（主对话空闲时也不会动）
 *   'auto'      — running 时 steer（下一步看到，不打断）；空闲时 followup 开新一轮
 *   'interrupt' — 先 cancel 当前轮（保留收件箱）再 followup，保证立刻被主对话看到
 */
function deliverToMain(ctx, sessionId, text, mode) {
  const agent = ctx.get('agents')?.get(sessionId)
  if (!agent) throw new Error('主对话不在主机上（可能已关闭或尚未启动）')
  const message = {
    role: 'user',
    id: randomUUID(),
    content: [{ type: 'text', text }],
    source: { kind: 'user' }
  }
  if (mode === 'inject') {
    agent.inject(message)
    return '已加入主对话上下文（不会主动唤醒它）。'
  }
  if (mode === 'interrupt') {
    try {
      // 保留已排队的消息；只中止当前这一轮。
      agent.cancel({ kind: 'user' }, { keepInbox: true })
    } catch {
      /* 空闲时 cancel 可能无效，不影响后面的 followup */
    }
    agent.followup(message)
    return '已打断主对话当前轮并开始新一轮（消息已送达）。'
  }
  if (agent.status === 'running') {
    agent.steer(message)
    return '已发送给主对话，它会在下一步看到。'
  }
  agent.followup(message)
  return '已发送给主对话，它会开始新一轮处理。'
}

/** 侧问里会改变主对话/任务状态的三个工具：job_list / job_stop / send_to_main。 */
async function runActionTool(ctx, session, name, args) {
  const sessionId = session.id
  if (name === 'job_list') {
    const jobs = ctx.get('jobs')
    if (!jobs) throw new Error('宿主缺少 jobs 服务')
    const list = jobs.list(sessionId)
    if (list.length === 0) return '（当前没有后台任务）'
    return clip(
      list.slice(0, 40).map((job) => {
        const label = String(job.label ?? '').split('\n')[0].slice(0, 120)
        const started = Number(job.startedAt) ? new Date(Number(job.startedAt)).toLocaleString() : '未知'
        return [
          `- id=${job.id}`,
          `status=${job.status}`,
          `started=${started}`,
          `label=${label}`
        ].join(' | ')
      }).join('\n') + '\n\n要停止某个任务用 job_stop(jobId, reason)；reason 必须写用户给出的原因。',
      TOOL_OUTPUT_LIMIT
    )
  }

  if (name === 'job_stop') {
    const jobs = ctx.get('jobs')
    if (!jobs) throw new Error('宿主缺少 jobs 服务')
    const jobId = String(args?.jobId ?? '').trim()
    const reason = String(args?.reason ?? '').trim()
    if (!jobId) throw new Error('job_stop 需要 jobId（先用 job_list 查）')
    if (!reason) throw new Error('job_stop 需要 reason（用户要求停止的原因）')
    let job
    try {
      job = jobs.get(jobId, sessionId)
    } catch (error) {
      throw new Error(`找不到该任务：${String(error?.message ?? error)}`)
    }
    const label = String(job.label ?? '').split('\n')[0].slice(0, 160)
    try {
      jobs.kill(jobId, sessionId, reason)
    } catch (error) {
      throw new Error(`停止失败：${String(error?.message ?? error)}`)
    }
    let notified = false
    let delivery = '主对话不在主机上，未通知。'
    try {
      delivery = deliverToMain(
        ctx,
        sessionId,
        [
          '（来自侧边提问）用户在侧边栏主动停止了后台任务，并说明了原因：',
          `任务：${label}`,
          `任务 ID：${jobId}`,
          `停止原因：${reason}`,
          '请根据这个原因调整后续计划；不要重新启动这个任务，除非用户明确要求。'
        ].join('\n'),
        'interrupt'
      )
      notified = true
    } catch {
      notified = false
    }
    return `已停止任务「${label}」（${jobId}）。已通知主对话：${notified ? '是' : '否'}。${delivery}`
  }

  if (name === 'send_to_main') {
    const text = String(args?.message ?? '').trim()
    if (!text) throw new Error('send_to_main 需要 message')
    const wake = args?.wake !== false
    const delivery = deliverToMain(
      ctx,
      sessionId,
      `（来自侧边提问）\n${text}`,
      wake ? 'auto' : 'inject'
    )
    return delivery
  }

  throw new Error(`未知工具：${name}`)
}

/** 执行一次只读/联网工具调用，返回文本结果。 */
async function runReadOnlyTool(ctx, session, call, route) {
  let args
  try {
    args = call.arguments ? JSON.parse(call.arguments) : {}
  } catch {
    throw new Error('工具参数不是合法 JSON')
  }
  if (call.name === 'list') return runListTool(ctx, session, args)
  if (call.name === 'read') return runReadTool(ctx, session, args)
  if (call.name === 'grep') return runGrepTool(ctx, session, args)
  if (call.name === 'glob') return runGlobTool(ctx, session, args)
  if (call.name === 'web_search' || call.name === 'web_fetch') return runWebTool(ctx, call.name, args, route)
  if (call.name === 'job_list' || call.name === 'job_stop' || call.name === 'send_to_main') {
    return runActionTool(ctx, session, call.name, args)
  }
  throw new Error(`未知工具：${call.name}。可用工具是 list、read、grep、glob、web_search、web_fetch、job_list、job_stop、send_to_main。`)
}

function toolLabel(call) {
  let args = {}
  try {
    args = call.arguments ? JSON.parse(call.arguments) : {}
  } catch {
    /* 参数坏掉时只显示工具名 */
  }
  if (call.name === 'read') return `读取 ${args.path ?? ''}`
  if (call.name === 'grep') return `搜索 ${args.pattern ?? ''}`
  if (call.name === 'glob') return `匹配 ${args.pattern ?? ''}`
  if (call.name === 'web_search') return `搜索 ${args.query ?? ''}`
  if (call.name === 'web_fetch') return `抓取 ${args.url ?? ''}`
  if (call.name === 'job_list') return '查看后台任务'
  if (call.name === 'job_stop') return `停止任务 ${args.jobId ?? ''}`
  if (call.name === 'send_to_main') return '发送给主对话'
  return call.name
}

// ── 模型目录 ──────────────────────────────────────────────────────────────

async function handleModels(ctx, req, res) {
  if (req.method !== 'GET') {
    sendJson(res, 405, { ok: false, error: '只接受 GET' })
    return
  }
  const llm = ctx.get('llm')
  if (!llm) {
    sendJson(res, 501, { ok: false, error: '宿主缺少 llm 服务' })
    return
  }
  const providers = []
  for (const provider of llm.listProviders()) {
    let models = []
    try {
      models = await llm.listModels(provider.id)
    } catch {
      /* 单个 provider 取不到就留空 */
    }
    providers.push({
      id: provider.id,
      name: provider.name,
      models: models.map((model) => ({ id: model.id, name: model.name }))
    })
  }
  sendJson(res, 200, { ok: true, providers })
}

async function handleModelInfo(ctx, req, res) {
  if (req.method !== 'GET') {
    sendJson(res, 405, { ok: false, error: '只接受 GET' })
    return
  }
  let url
  try {
    url = new URL(req.url ?? '/', 'http://localhost')
  } catch {
    url = null
  }
  const provider = url?.searchParams.get('provider') ?? ''
  const model = url?.searchParams.get('model') ?? ''
  if (!provider || !model) {
    sendJson(res, 400, { ok: false, error: '缺少 provider / model' })
    return
  }
  const llm = ctx.get('llm')
  if (!llm) {
    sendJson(res, 501, { ok: false, error: '宿主缺少 llm 服务' })
    return
  }
  try {
    const info = await llm.resolveModelInfo(provider, model)
    sendJson(res, 200, {
      ok: true,
      provider,
      model,
      reasoning: info.reasoning ?? null,
      contextWindow: info.context?.contextWindow ?? null,
      inputModalities: info.inputModalities ?? null
    })
  } catch (error) {
    sendJson(res, 400, { ok: false, error: String(error?.message ?? error) })
  }
}

// ── 后台任务 ──────────────────────────────────────────────────────────────

/** 当前 Session 的后台任务列表。 */
function handleJobs(ctx, req, res) {
  if (req.method !== 'GET') {
    sendJson(res, 405, { ok: false, error: '只接受 GET' })
    return
  }
  let url
  try {
    url = new URL(req.url ?? '/', 'http://localhost')
  } catch {
    url = null
  }
  const sessionId = url?.searchParams.get('sessionId') ?? ''
  if (!sessionId) {
    sendJson(res, 400, { ok: false, error: '缺少 sessionId' })
    return
  }
  const jobs = ctx.get('jobs')
  if (!jobs) {
    sendJson(res, 501, { ok: false, error: '宿主缺少 jobs 服务' })
    return
  }
  try {
    const list = jobs.list(sessionId).filter((job) => job.owner === undefined || job.owner === sessionId)
    sendJson(res, 200, { ok: true, jobs: list })
  } catch (error) {
    sendJson(res, 500, { ok: false, error: String(error?.message ?? error) })
  }
}

/** 一个任务的输出尾部；不传 from 时从最近 24KB 开始。 */
function handleJobOutput(ctx, req, res) {
  if (req.method !== 'GET') {
    sendJson(res, 405, { ok: false, error: '只接受 GET' })
    return
  }
  let url
  try {
    url = new URL(req.url ?? '/', 'http://localhost')
  } catch {
    url = null
  }
  const sessionId = url?.searchParams.get('sessionId') ?? ''
  const jobId = url?.searchParams.get('jobId') ?? ''
  if (!sessionId || !jobId) {
    sendJson(res, 400, { ok: false, error: '缺少 sessionId / jobId' })
    return
  }
  const jobs = ctx.get('jobs')
  if (!jobs) {
    sendJson(res, 501, { ok: false, error: '宿主缺少 jobs 服务' })
    return
  }
  try {
    const job = jobs.get(jobId, sessionId)
    const rawFrom = url?.searchParams.get('from')
    const from = rawFrom === null || rawFrom === undefined
      ? Math.max(0, job.output.total - 24_000)
      : Math.max(0, Math.floor(Number(rawFrom) || 0))
    const read = jobs.readAt(jobId, from, sessionId)
    sendJson(res, 200, {
      ok: true,
      job,
      chunks: read.chunks,
      next: read.next,
      lossy: read.lossy
    })
  } catch (error) {
    sendJson(res, 404, { ok: false, error: String(error?.message ?? error) })
  }
}

/** 停止一个任务；可选把原因注入主对话（inject）或作为一条用户消息发给主 Agent（message）。 */
async function handleJobStop(ctx, req, res) {
  if (req.method !== 'POST') {
    sendJson(res, 405, { ok: false, error: '只接受 POST' })
    return
  }
  let body
  try {
    body = await readJsonBody(req)
  } catch (error) {
    sendJson(res, Number(error?.statusCode) || 400, {
      ok: false,
      error: String(error?.message ?? error)
    })
    return
  }
  const sessionId = String(body?.sessionId ?? '')
  const jobId = String(body?.jobId ?? '')
  const reason = String(body?.reason ?? '').trim()
  const notify = body?.notify === 'message' || body?.notify === 'inject' ? body.notify : 'none'
  if (!sessionId || !jobId) {
    sendJson(res, 400, { ok: false, error: '缺少 sessionId / jobId' })
    return
  }
  const jobs = ctx.get('jobs')
  if (!jobs) {
    sendJson(res, 501, { ok: false, error: '宿主缺少 jobs 服务' })
    return
  }

  let job
  try {
    job = jobs.get(jobId, sessionId)
  } catch (error) {
    sendJson(res, 404, { ok: false, error: String(error?.message ?? error) })
    return
  }

  let result
  try {
    result = jobs.kill(jobId, sessionId, reason || undefined)
  } catch (error) {
    sendJson(res, 500, { ok: false, error: String(error?.message ?? error) })
    return
  }

  let notified = false
  if (notify !== 'none') {
    const agent = ctx.get('agents')?.get(sessionId)
    if (agent) {
      const label = String(job.label ?? '').split('\n')[0].slice(0, 160)
      const text = [
        `后台任务「${label}」已被用户停止。`,
        reason ? `停止原因：${reason}` : '停止原因：未填写。'
      ].join('\n')
      const message = {
        role: 'user',
        id: randomUUID(),
        content: [{ type: 'text', text }],
        source: { kind: 'user' }
      }
      try {
        if (notify === 'message') {
          // 用户选择“发消息并让主 Agent 回复”：先停掉当前思考，再把消息排进去。
          try {
            agent.cancel({ kind: 'user' }, { keepInbox: true })
          } catch {
            /* 已经空闲时 cancel 可能无操作 */
          }
          agent.followup(message)
        } else {
          // 只注入上下文：不唤醒主 Agent，下一次请求才会看到。
          agent.inject(message)
        }
        notified = true
      } catch {
        notified = false
      }
    }
  }

  sendJson(res, 200, { ok: true, result, notified, notify })
}

// ── 后台任务标题 ──────────────────────────────────────────────────────────

function cleanJobTitle(text, maxChars = 24) {
  const first = String(text ?? '')
    .trim()
    .split('\n')
    .map((line) => line.trim())
    .find((line) => line.length > 0) ?? ''
  return first
    .replace(/^[\s"'“”‘’`*#\-]+/u, '')
    .replace(/[\s"'“”‘’`*。.!！,，;；:：\-]+$/u, '')
    .replace(/\s+/g, ' ')
    .slice(0, maxChars)
}

/** 让模型用“快速”模式给一个后台任务起默认 6-10 个字的标题。 */
async function handleJobTitle(ctx, req, res) {
  if (req.method !== 'POST') {
    sendJson(res, 405, { ok: false, error: '只接受 POST' })
    return
  }
  let body
  try {
    body = await readJsonBody(req)
  } catch (error) {
    sendJson(res, Number(error?.statusCode) || 400, {
      ok: false,
      error: String(error?.message ?? error)
    })
    return
  }
  const command = String(body?.command ?? '').trim().slice(0, 600)
  const titleMaxTokens = clampInt(body?.maxTokens, 16, 2048, 150)
  const titleMinChars = clampInt(body?.minChars, 1, 12, 6)
  const titleMaxChars = Math.max(titleMinChars, clampInt(body?.maxChars, 1, 20, 10))
  if (!command) {
    sendJson(res, 400, { ok: false, error: '缺少 command' })
    return
  }
  const llm = ctx.get('llm')
  if (!llm) {
    sendJson(res, 501, { ok: false, error: '宿主缺少 llm 服务' })
    return
  }

  const sessionId = String(body?.sessionId ?? '')
  const session = sessionId ? ctx.get('sessions')?.get(sessionId) : undefined
  let route = session ? resolveRoute(ctx, session) : undefined
  if (!route) {
    try {
      const selection = ctx.get('agentDefaultModel')?.currentSelection?.()
      if (selection?.provider && selection?.model) {
        route = { provider: selection.provider, model: selection.model }
      }
    } catch {
      route = undefined
    }
  }
  if (!route) {
    sendJson(res, 409, { ok: false, error: '无法确定模型' })
    return
  }

  let reasoningEffort
  try {
    const info = await llm.resolveModelInfo(route.provider, route.model)
    if (info?.reasoning?.efforts?.some((effort) => effort.id === 'off')) {
      reasoningEffort = 'off'
    }
  } catch {
    reasoningEffort = undefined
  }

  const system = [
    '你是一个命名助手，只负责给后台任务起简短标题。',
    DEPTH_PROMPTS.quick,
    '结合主对话上下文理解这个任务在做什么，但不要复述上下文。',
    `只输出 ${titleMinChars}-${titleMaxChars} 个汉字的标题，不要引号、不要解释、不要标点、不要换行。`
  ].join('\n')

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 20_000)
  req.on('close', () => controller.abort())
  let text = ''
  try {
    for await (const chunk of llm.stream({
      provider: route.provider,
      model: route.model,
      system,
      messages: [{
        role: 'user',
        content: [{
          type: 'text',
          text: (() => {
            let transcript = ''
            if (session) {
              try {
                const lines = []
                for (const message of buildContext(session, NAMING_CONTEXT_CHARS)) {
                  const text = (message.content ?? [])
                    .filter((block) => block.type === 'text')
                    .map((block) => block.text)
                    .join('\n')
                  if (!text) continue
                  const role = message.role === 'user' ? '用户' : message.role === 'assistant' ? '助手' : '工具'
                  lines.push(`【${role}】${text}`)
                }
                transcript = lines.join('\n\n').slice(-NAMING_CONTEXT_CHARS)
              } catch {
                transcript = ''
              }
            }
            return transcript
              ? `主对话上下文：\n${transcript}\n\n后台任务命令：\n${command}\n\n请结合上下文，只输出一个 ${titleMinChars}-${titleMaxChars} 个汉字的标题。`
              : `后台任务命令：\n${command}\n\n只输出一个 ${titleMinChars}-${titleMaxChars} 个汉字的标题。`
          })()
        }]
      }],
      maxTokens: titleMaxTokens,
      ...(reasoningEffort === undefined ? {} : { reasoningEffort }),
      signal: controller.signal,
      ...(session ? { sessionId: session.id } : {}),
      purpose: 'job-title'
    })) {
      if (chunk.type === 'text-delta') {
        text += chunk.text
      } else if (chunk.type === 'finish') {
        const kind = chunk.reason?.kind
        if (kind === 'error' || kind === 'aborted') {
          throw new Error(chunk.reason?.failure?.message || '模型调用失败')
        }
      }
    }
    const title = cleanJobTitle(text, titleMaxChars)
    if (!title) {
      sendJson(res, 502, { ok: false, error: '模型没有给出标题', raw: String(text).slice(0, 200) })
      return
    }
    sendJson(res, 200, { ok: true, title })
  } catch (error) {
    sendJson(res, 500, { ok: false, error: String(error?.message ?? error) })
  } finally {
    clearTimeout(timer)
  }
}

/** 清空当前 Session 已结束的后台任务（完成/停止/失败），运行中的不动。 */
async function handleJobClear(ctx, req, res) {
  if (req.method !== 'POST') {
    sendJson(res, 405, { ok: false, error: '只接受 POST' })
    return
  }
  let body
  try {
    body = await readJsonBody(req)
  } catch (error) {
    sendJson(res, Number(error?.statusCode) || 400, {
      ok: false,
      error: String(error?.message ?? error)
    })
    return
  }
  const sessionId = String(body?.sessionId ?? '')
  if (!sessionId) {
    sendJson(res, 400, { ok: false, error: '缺少 sessionId' })
    return
  }
  const jobs = ctx.get('jobs')
  if (!jobs) {
    sendJson(res, 501, { ok: false, error: '宿主缺少 jobs 服务' })
    return
  }
  let removed = 0
  try {
    for (const job of jobs.list(sessionId)) {
      if (job.status === 'running' || job.status === 'stopping') continue
      try {
        jobs.remove(job.id, sessionId)
        removed += 1
      } catch {
        /* 单个任务删不掉不影响其它 */
      }
    }
  } catch (error) {
    sendJson(res, 500, { ok: false, error: String(error?.message ?? error) })
    return
  }
  sendJson(res, 200, { ok: true, removed })
}

// ── 请求处理 ──────────────────────────────────────────────────────────────

/**
 * 只读查询：侧栏输入卡片显示主对话当前的 provider/model。
 * 读不到就返回 null，由前端退回「与主对话同模型」。
 */
function handleSessionInfo(ctx, req, res) {
  if (req.method !== 'GET') {
    sendJson(res, 405, { ok: false, error: '只接受 GET' })
    return
  }
  let sessionId = ''
  try {
    sessionId = new URL(req.url ?? '/', 'http://localhost').searchParams.get('sessionId') ?? ''
  } catch {
    sessionId = ''
  }
  if (!sessionId) {
    sendJson(res, 400, { ok: false, error: '缺少 sessionId' })
    return
  }
  const session = ctx.get('sessions')?.get(sessionId)
  if (!session) {
    sendJson(res, 404, { ok: false, error: '当前主对话不在主机上（可能已关闭或尚未启动）' })
    return
  }
  const route = resolveRoute(ctx, session)
  sendJson(res, 200, {
    ok: true,
    provider: route?.provider ?? null,
    model: route?.model ?? null,
    reasoningEffort: route?.reasoningEffort ?? null
  })
}

/** 等待用户决定「是否追加 token」的请求：answerId → 结算函数。 */
const tokenWaits = new Map()

/**
 * 本轮输出额度用完时，向前端要一个决定：追加（本轮不再设上限）或放弃。
 * 超时未决定按放弃处理，避免 SSE 连接永久挂着。
 */
function askTokenExtension(res, answerId, info) {
  sseWrite(res, { type: 'limit', answerId, ...info })
  return new Promise((resolve) => {
    const settle = (allow) => {
      clearTimeout(timer)
      tokenWaits.delete(answerId)
      resolve(allow === true)
    }
    const timer = setTimeout(() => settle(false), TOKEN_DECISION_TIMEOUT_MS)
    tokenWaits.set(answerId, settle)
  })
}

async function handleTokenDecision(ctx, req, res) {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, { allow: 'POST,OPTIONS' })
    res.end()
    return
  }
  if (req.method !== 'POST') {
    sendJson(res, 405, { ok: false, error: '只接受 POST' })
    return
  }
  let body
  try {
    body = await readJsonBody(req)
  } catch (error) {
    sendJson(res, Number(error?.statusCode) || 400, { ok: false, error: String(error?.message ?? error) })
    return
  }
  const answerId = String(body?.answerId ?? '')
  const settle = tokenWaits.get(answerId)
  if (!settle) {
    sendJson(res, 404, { ok: false, error: '这次询问已结束或已过期' })
    return
  }
  settle(body?.allow === true)
  sendJson(res, 200, { ok: true })
}

function addUsage(total, usage) {
  if (!usage || typeof usage !== 'object') return
  for (const key of ['inputTokens', 'outputTokens', 'totalTokens', 'cacheReadTokens', 'cacheWriteTokens', 'reasoningTokens']) {
    total[key] = (total[key] ?? 0) + (Number(usage[key]) || 0)
  }
}

async function handleAsk(ctx, req, res) {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, { allow: 'POST,OPTIONS' })
    res.end()
    return
  }
  if (req.method !== 'POST') {
    sendJson(res, 405, { ok: false, error: '侧问只接受 POST' })
    return
  }

  let body
  try {
    body = await readJsonBody(req)
  } catch (error) {
    sendJson(res, Number(error?.statusCode) || 400, {
      ok: false,
      error: String(error?.message ?? error)
    })
    return
  }

  const sessionId = String(body?.sessionId ?? '')
  const question = String(body?.question ?? '').trim()
  if (!sessionId) {
    sendJson(res, 400, { ok: false, error: '缺少 sessionId' })
    return
  }
  if (!question) {
    sendJson(res, 400, { ok: false, error: '问题为空' })
    return
  }

  const sessions = ctx.get('sessions')
  const llm = ctx.get('llm')
  if (!sessions || !llm) {
    sendJson(res, 501, { ok: false, error: '宿主缺少 sessions / llm 服务' })
    return
  }

  const session = sessions.get(sessionId)
  if (!session) {
    sendJson(res, 404, { ok: false, error: '当前主对话不在主机上（可能已关闭或尚未启动）' })
    return
  }

  // 侧栏可以指定模型与思考等级；没指定或无效就跟随主对话。
  let route = null
  if (typeof body?.provider === 'string' && typeof body?.model === 'string' && body.provider && body.model) {
    try {
      const known = llm.listProviders().some((provider) => provider.id === body.provider)
      if (known) route = { provider: body.provider, model: body.model }
    } catch {
      route = null
    }
  }
  let followsMain = false
  if (!route) {
    route = resolveRoute(ctx, session)
    followsMain = true
  }
  if (!route) {
    sendJson(res, 409, { ok: false, error: '无法确定使用的模型' })
    return
  }
  const rawEffort = body?.reasoningEffort
  const effortExplicitDefault = rawEffort === 'default'
  let reasoningEffort = typeof rawEffort === 'string' && rawEffort !== '' && rawEffort !== 'default'
    ? rawEffort
    : undefined
  if (followsMain && !effortExplicitDefault && reasoningEffort === undefined) {
    // 跟随主对话时，思考等级默认也跟随主对话当前的选择。
    reasoningEffort = route.reasoningEffort ?? undefined
  }
  const depth = body?.depth === 'quick' || body?.depth === 'careful' ? body.depth : 'normal'
  const roundMaxTokens = clampInt(body?.roundMaxTokens, 256, 65536, ANSWER_MAX_TOKENS)
  // 不把额度一次用光：先预留一段，在触达预设上限前就停下来询问是否继续，避免思考阶段耗尽额度、拿不到正文。
  const softReserveTokens = Math.max(256, Math.min(4096, Math.floor(roundMaxTokens * 0.15)))
  const softMaxTokens = Math.max(256, roundMaxTokens - softReserveTokens)
  const systemPrompt = `${SYSTEM_PROMPT}${DEPTH_PROMPTS[depth] ? `\n\n${DEPTH_PROMPTS[depth]}` : ''}`

  let context
  let messages
  try {
    context = buildFullContext(session)
    messages = [
      ...context,
      ...buildSideHistory(body?.history, route),
      { role: 'user', content: [{ type: 'text', text: question }] }
    ]
  } catch (error) {
    sendJson(res, 500, { ok: false, error: `读取主对话上下文失败：${String(error?.message ?? error)}` })
    return
  }

  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-store, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no'
  })
  res.flushHeaders?.()
  // 客户端中途断开时 write 会触发 EPIPE；不让它变成未处理的 'error' 事件。
  res.on('error', () => {})

  const answerId = randomUUID()
  sseWrite(res, {
    type: 'meta',
    answerId,
    provider: route.provider,
    model: route.model,
    reasoningEffort: reasoningEffort ?? null,
    depth,
    inherited: context.length
  })

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
  req.on('close', () => {
    controller.abort()
    // 用户在等待弹窗时关掉了面板：把挂起的询问按“放弃”结算，别留死等待。
    tokenWaits.get(answerId)?.(false)
  })

  let finished = false
  let emittedText = false
  let answerText = ''
  let answerReasoning = ''
  let finalTruncated = false
  let usageSeen = false
  let lastFinish = null
  let toolCallCount = 0
  let truncated = false
  let tokenHit = false
  const usageTotals = {
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    reasoningTokens: 0
  }
  const baseMessages = messages.slice()
  const toolFindings = []
  /** 无工具的文字回答：每轮受 roundMaxTokens 限制；达到上限先问用户是否追加，允许后这一轮继续时不再带 maxTokens。 */
  const streamTextWithAsk = async (system, base) => {
    let text = ''
    let reasoning = ''
    let limited = true
    let extendRounds = 0
    for (;;) {
      let finish = null
      const assistantContent = []
      if (reasoning) assistantContent.push({ type: 'reasoning', text: reasoning })
      if (text) assistantContent.push({ type: 'text', text })
      else if (reasoning) {
        assistantContent.push({
          type: 'text',
          text: '（上一轮的思考因输出上限中断，请接着上面的思路直接给出最终回答，不要再重复已经写过的思考。）'
        })
      }
      const streamMessages = assistantContent.length
        ? [
            ...base,
            {
              role: 'assistant',
              id: randomUUID(),
              content: assistantContent,
              source: { kind: 'model', provider: route.provider, model: route.model }
            }
          ]
        : base
      for await (const chunk of llm.stream({
        provider: route.provider,
        model: route.model,
        system,
        messages: streamMessages,
        ...(limited ? { maxTokens: softMaxTokens } : {}),
        ...(reasoningEffort === undefined ? {} : { reasoningEffort }),
        signal: controller.signal,
        sessionId,
        purpose: 'side-ask'
      })) {
        if (chunk.type === 'text-delta') {
          emittedText = true
          text += chunk.text
          sseWrite(res, { type: 'delta', text: chunk.text })
        } else if (chunk.type === 'reasoning-delta' && typeof chunk.text === 'string') {
          reasoning += chunk.text
          sseWrite(res, { type: 'reasoning', text: chunk.text })
        } else if (chunk.type === 'usage') {
          addUsage(usageTotals, chunk.usage)
          usageSeen = true
        } else if (chunk.type === 'finish') {
          lastFinish = chunk.reason
          if (chunk.reason?.kind === 'error' || chunk.reason?.kind === 'aborted') {
            sseWrite(res, { type: 'error', message: chunk.reason.failure?.message || '模型调用失败' })
            finished = true
            return text
          }
          finish = chunk.reason
        }
      }
      if (finished) return text
      if (finish?.kind !== 'max-tokens') return text
      if (extendRounds >= MAX_EXTEND_ROUNDS) {
        if (text) truncated = true
        return text
      }
      const allow = await askTokenExtension(res, answerId, {
        partial: Boolean(text),
        limit: roundMaxTokens,
        reserve: softReserveTokens,
        usedTokens: usageTotals.outputTokens,
        reasoningTokens: usageTotals.reasoningTokens
      })
      if (!allow) {
        if (text || reasoning) {
          truncated = true
        } else {
          sseWrite(res, { type: 'error', message: '本轮输出额度已用完，未追加 token，没有拿到文字。' })
          finished = true
        }
        return text
      }
      extendRounds += 1
      limited = false
    }
  }

  try {
    for (let round = 0; round < MAX_TOOL_ROUNDS; round += 1) {
      const allowTools = round < MAX_TOOL_ROUNDS - 1
      const textParts = []
      const calls = new Map()
      let finish = null
      let roundReasoning = ''
      let shield = ''
      let shieldState = allowTools ? 'open' : 'buffer'
      const roundSystem = allowTools ? systemPrompt : `${systemPrompt}${NO_TOOLS_NOTE}`

      for await (const chunk of llm.stream({
        provider: route.provider,
        model: route.model,
        system: roundSystem,
        messages,
        ...(allowTools ? { tools: READ_ONLY_TOOLS } : {}),
        maxTokens: softMaxTokens,
        ...(reasoningEffort === undefined ? {} : { reasoningEffort }),
        signal: controller.signal,
        sessionId,
        purpose: 'side-ask'
      })) {
        if (chunk.type === 'text-delta') {
          textParts.push(chunk.text)
          if (shieldState === 'pass') {
            emittedText = true
            sseWrite(res, { type: 'delta', text: chunk.text })
          } else if (shieldState === 'buffer') {
            // 最后一轮不提供工具，先攒着，结束前再过滤并一次性显示。
          } else if (shieldState === 'open') {
            shield += chunk.text
            const verdict = classifyDsmlShield(shield)
            if (verdict === 'pass') {
              shieldState = 'pass'
              emittedText = true
              sseWrite(res, { type: 'delta', text: shield })
              shield = ''
            } else if (verdict === 'leak') {
              shieldState = 'leak'
            }
          }
        } else if (chunk.type === 'tool-call-delta' && allowTools) {
          const key = chunk.id || `call-${round}-${calls.size}`
          let call = calls.get(key)
          if (!call) {
            call = { id: key, name: '', arguments: '' }
            calls.set(key, call)
          }
          if (chunk.name) call.name = chunk.name
          call.arguments += chunk.argumentsDelta ?? ''
        } else if (chunk.type === 'reasoning-delta' && typeof chunk.text === 'string') {
          roundReasoning += chunk.text
          sseWrite(res, { type: 'reasoning', text: chunk.text })
        } else if (chunk.type === 'usage') {
          addUsage(usageTotals, chunk.usage)
          usageSeen = true
        } else if (chunk.type === 'finish') {
          finish = chunk.reason
          lastFinish = chunk.reason
          if (finish?.kind === 'error' || finish?.kind === 'aborted') {
            sseWrite(res, {
              type: 'error',
              message: finish.failure?.message || '模型调用失败'
            })
            finished = true
          } else if (finish?.kind === 'max-tokens') {
            if (allowTools) {
              if (calls.size === 0) {
                // 这一轮没调工具：无论是文字还是尚未落字的思考，都按最终回答被截断处理，问用户要不要追加。
                answerText = textParts.join('')
                answerReasoning = roundReasoning
                finalTruncated = true
              } else {
                // 工具调用半途命中上限：停止工具循环，交给下面的“纯回答”兜底（兜底自带追加询问）。
                tokenHit = true
              }
            } else {
              // 最终回答命中本轮上限：先别结束，问用户要不要追加（见下方 while）。
              finalTruncated = true
              answerReasoning = roundReasoning
            }
          }
        }
      }

      if (shieldState === 'open' && shield) {
        // 文本太短还不足以判断；不是 DSML 就正常发出去。
        if (classifyDsmlShield(shield) !== 'leak') {
          emittedText = true
          sseWrite(res, { type: 'delta', text: shield })
        }
        shieldState = 'pass'
      }
      if (finished || tokenHit) break
      if (finalTruncated && allowTools) break
      if (!allowTools) {
        const clean = stripLeakedToolMarkup(textParts.join(''))
        if (clean) {
          emittedText = true
          answerText += clean
          sseWrite(res, { type: 'delta', text: clean })
        } else if (textParts.join('').trim()) {
          // 整轮只有泄露的工具调用标记：不显示它，交给后面的兜底请求重新要文字。
          lastFinish = { kind: 'empty-answer' }
        }
        break
      }
      const usableCalls = [...calls.values()].filter((call) => call.name)
      if (usableCalls.length === 0) break
      toolCallCount += usableCalls.length
      if (toolCallCount >= MAX_TOOL_CALLS) break

      const text = textParts.join('')
      const assistantContent = []
      if (text) assistantContent.push({ type: 'text', text })
      for (const call of usableCalls) {
        assistantContent.push({
          type: 'tool-call',
          id: call.id,
          name: call.name,
          arguments: call.arguments
        })
      }
      messages.push({
        role: 'assistant',
        id: randomUUID(),
        content: assistantContent,
        source: { kind: 'model', provider: route.provider, model: route.model }
      })

      for (const call of usableCalls) {
        const label = toolLabel(call)
        sseWrite(res, { type: 'tool', phase: 'start', name: call.name, label })
        let output
        let isError = false
        try {
          output = await runReadOnlyTool(ctx, session, call, route)
        } catch (error) {
          output = `工具执行失败：${String(error?.message ?? error)}`
          isError = true
        }
        sseWrite(res, { type: 'tool', phase: 'done', name: call.name, label })
        toolFindings.push({ label, output: clip(output, 4_000) })
        messages.push({
          role: 'tool',
          id: randomUUID(),
          content: [{ type: 'text', text: clip(output, TOOL_OUTPUT_LIMIT) }],
          source: { kind: 'tool', callId: call.id },
          toolCallId: call.id,
          ...(isError ? { isError: true } : {})
        })
      }
    }

    // 最终回答命中“每轮输出上限”：先问一句要不要追加，而不是直接截断或报错。
    // 追加后这一轮不再传 maxTokens，等于不受插件设置的上限约束；只影响本轮，
    // 下一轮重新按设置计算（限制是每轮，不是整个侧问对话的累计）。
    let extendRounds = 0
    while (!finished && finalTruncated) {
      finalTruncated = false
      if (extendRounds >= MAX_EXTEND_ROUNDS) {
        truncated = emittedText
        break
      }
      const allow = await askTokenExtension(res, answerId, {
        partial: Boolean(answerText.trim() || answerReasoning.trim()),
        limit: roundMaxTokens,
        reserve: softReserveTokens,
        usedTokens: usageTotals.outputTokens,
        reasoningTokens: usageTotals.reasoningTokens
      })
      if (!allow) {
        if (emittedText || answerText.trim() || answerReasoning.trim()) {
          truncated = true
        } else {
          sseWrite(res, { type: 'error', message: '本轮输出额度已用完，未追加 token，没有拿到文字。' })
          finished = true
        }
        break
      }
      extendRounds += 1
      const continuationContent = []
      if (answerReasoning) continuationContent.push({ type: 'reasoning', text: answerReasoning })
      if (answerText) continuationContent.push({ type: 'text', text: answerText })
      else if (answerReasoning) {
        continuationContent.push({
          type: 'text',
          text: '（上一轮的思考因输出上限中断，请接着上面的思路直接给出最终回答，不要再重复已经写过的思考。）'
        })
      }
      const continuation = continuationContent.length
        ? [
            ...messages,
            {
              role: 'assistant',
              id: randomUUID(),
              content: continuationContent,
              source: { kind: 'model', provider: route.provider, model: route.model }
            }
          ]
        : messages
      for await (const chunk of llm.stream({
        provider: route.provider,
        model: route.model,
        system: `${systemPrompt}${NO_TOOLS_NOTE}`,
        messages: continuation,
        ...(reasoningEffort === undefined ? {} : { reasoningEffort }),
        signal: controller.signal,
        sessionId,
        purpose: 'side-ask'
      })) {
        if (chunk.type === 'text-delta') {
          emittedText = true
          answerText += chunk.text
          sseWrite(res, { type: 'delta', text: chunk.text })
        } else if (chunk.type === 'reasoning-delta' && typeof chunk.text === 'string') {
          answerReasoning += chunk.text
          sseWrite(res, { type: 'reasoning', text: chunk.text })
        } else if (chunk.type === 'usage') {
          addUsage(usageTotals, chunk.usage)
          usageSeen = true
        } else if (chunk.type === 'finish') {
          lastFinish = chunk.reason
          if (chunk.reason?.kind === 'error' || chunk.reason?.kind === 'aborted') {
            sseWrite(res, { type: 'error', message: chunk.reason.failure?.message || '模型调用失败' })
            finished = true
          } else if (chunk.reason?.kind === 'max-tokens') {
            finalTruncated = true
          }
        }
      }
    }

    // 工具轮次用完了（或模型一直只调工具）却还没文字：用一份“纯消息”再要一次回答。
    if (!finished && !emittedText && !truncated) {
      const findings = toolFindings
        .map((entry) => `【${entry.label}】\n${entry.output}`)
        .join('\n\n')
      const finalMessages = findings
        ? [...baseMessages, { role: 'user', content: [{ type: 'text', text: `工具查询结果：\n${findings}` }] }]
        : baseMessages
      await streamTextWithAsk(
        '你是旁注助手。根据主对话上下文和工具查询结果直接回答用户；不要调用任何工具，也不要输出任何工具调用标记（如 DSML）；信息不足就说明缺什么。',
        finalMessages
      )

      // 有些模型在长工具链后仍只“想”不写；用最小提示再救一次，不带主对话全文。
      if (!finished && !emittedText && !truncated) {
        const rescueFindings = toolFindings
          .slice(-4)
          .map((entry) => `【${entry.label}】\n${String(entry.output).slice(0, 2000)}`)
          .join('\n\n')
        const rescueText = [
          `用户问题：\n${question}`,
          rescueFindings ? `最近的工具查询结果：\n${rescueFindings}` : '',
          '请直接给出最终回答。不要调用工具，也不要输出工具调用标记（如 DSML）；如果信息不足，直接说明缺什么。'
        ].filter(Boolean).join('\n\n')
        await streamTextWithAsk(
          '你是旁注助手。只根据下面给出的信息直接回答；不要调用任何工具，也不要输出任何工具调用标记（如 DSML）。',
          [{ role: 'user', content: [{ type: 'text', text: rescueText }] }]
        )
      }
    }

    if (usageSeen) sseWrite(res, { type: 'usage', usage: usageTotals })

    if (truncated) {
      sseWrite(res, { type: 'done', truncated: true })
    } else if (!finished) {
      if (emittedText) sseWrite(res, { type: 'done' })
      else if (toolFindings.length > 0) {
        // 模型始终不吐字时，至少把查到的内容作为文字返回，不让整轮变成纯报错。
        const fallbackText = [
          '模型这次没有给出文字回答。以下是本次查询到的工具结果，供你参考：',
          ...toolFindings
            .slice(-5)
            .map((entry) => `\n【${entry.label}】\n${String(entry.output).slice(0, 2000)}`)
        ].join('\n')
        sseWrite(res, { type: 'delta', text: fallbackText })
        sseWrite(res, { type: 'done' })
      } else {
        const details = [
          `结束原因：${lastFinish?.kind ?? '未知'}`,
          toolCallCount > 0 ? `工具调用：${toolCallCount} 次` : '没有工具调用',
          usageSeen
            ? `tokens：输入 ${usageTotals.inputTokens} / 输出 ${usageTotals.outputTokens} / 推理 ${usageTotals.reasoningTokens}`
            : '没有 token 统计'
        ].join('；')
        sseWrite(res, {
          type: 'error',
          message: lastFinish?.kind === 'max-tokens'
            ? `模型在思考时用完输出上限（max-tokens；${details}）。这次没有拿到文字；可以换一个模型，或调高设置里的输出上限后重试。`
            : `模型没有给出文字回答（${details}）。这不一定是 token 上限；如果输出/推理 tokens 接近上限，可换一个模型或调高设置里的上限。`
        })
      }
    }
  } catch (error) {
    const message = controller.signal.aborted
      ? '侧问已停止或超时'
      : String(error?.message ?? error)
    sseWrite(res, { type: 'error', message })
  } finally {
    clearTimeout(timer)
    res.end()
  }
}

// ── 宿主插件 ──────────────────────────────────────────────────────────────

/**
 * @param ctx 宿主 cordis 上下文
 */
export function apply(ctx) {
  ctx.inject(['webServer'], (scoped) => {
    scoped.effect(
      () => {
        const disposeInfo = scoped.webServer.register({
          kind: 'exact',
          path: SESSION_PATH,
          handler: (req, res) => handleSessionInfo(scoped, req, res)
        })
        const disposeAsk = scoped.webServer.register({
          kind: 'exact',
          path: ROUTE_PATH,
          handler: (req, res) => handleAsk(scoped, req, res)
        })
        const disposeModels = scoped.webServer.register({
          kind: 'exact',
          path: MODELS_PATH,
          handler: (req, res) => handleModels(scoped, req, res)
        })
        const disposeModelInfo = scoped.webServer.register({
          kind: 'exact',
          path: MODEL_INFO_PATH,
          handler: (req, res) => handleModelInfo(scoped, req, res)
        })
        const disposeJobs = scoped.webServer.register({
          kind: 'exact',
          path: JOBS_PATH,
          handler: (req, res) => handleJobs(scoped, req, res)
        })
        const disposeJobOutput = scoped.webServer.register({
          kind: 'exact',
          path: JOB_OUTPUT_PATH,
          handler: (req, res) => handleJobOutput(scoped, req, res)
        })
        const disposeJobStop = scoped.webServer.register({
          kind: 'exact',
          path: JOB_STOP_PATH,
          handler: (req, res) => handleJobStop(scoped, req, res)
        })
        const disposeJobTitle = scoped.webServer.register({
          kind: 'exact',
          path: JOB_TITLE_PATH,
          handler: (req, res) => handleJobTitle(scoped, req, res)
        })
        const disposeJobClear = scoped.webServer.register({
          kind: 'exact',
          path: JOB_CLEAR_PATH,
          handler: (req, res) => handleJobClear(scoped, req, res)
        })
        const disposeTokenDecision = scoped.webServer.register({
          kind: 'exact',
          path: TOKEN_DECISION_PATH,
          handler: (req, res) => handleTokenDecision(scoped, req, res)
        })
        return () => {
          disposeInfo()
          disposeAsk()
          disposeModels()
          disposeModelInfo()
          disposeJobs()
          disposeJobOutput()
          disposeJobStop()
          disposeJobTitle()
          disposeJobClear()
          disposeTokenDecision()
        }
      },
      'dsh-side-ask: 侧问接口'
    )

    scoped.logger?.info?.(`[${name}] 就绪：侧问接口 ${ROUTE_PATH}`)
  })
}
