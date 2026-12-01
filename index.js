/**
 * Agent Hub — host half.
 *
 * Discovers the AI agent CLIs installed on this computer, runs them one-shot from
 * a single panel or from the agent's own `agent_hub` tool, hands tasks over
 * between agents, and keeps one shared task board on disk so every participant
 * sees the same work list.
 */
import { spawn, execFile } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync, appendFileSync, mkdirSync, renameSync, readdirSync, rmdirSync, statSync, unlinkSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, dirname, delimiter, isAbsolute } from 'node:path'
import { randomUUID } from 'node:crypto'
import { request as httpRequest } from 'node:http'

export const name = 'agent-hub'
export const inject = ['tools']

const MAX_OUTPUT_BYTES = 240_000
const MAX_RUNS = 30
const DEFAULT_TIMEOUT_MS = 300_000
const MIN_TIMEOUT_MS = 60_000
const MAX_TIMEOUT_MS = 900_000
const RUNS_FILE_MAX_BYTES = 8 * 1024 * 1024
const RUNS_KEEP_LINES = 800
const PANEL_OUTPUT_PREVIEW = 4000
const BOARD_STATUSES = ['todo', 'doing', 'done', 'blocked']
const AUTONOMY_LEVELS = ['suggest', 'supervised', 'pr-only', 'auto']

/* ------------------------------------------------------------------ */
/* small helpers                                                       */
/* ------------------------------------------------------------------ */

function getService(ctx, key) {
  try {
    return typeof ctx.get === 'function' ? ctx.get(key) : undefined
  } catch (error) {
    return undefined
  }
}

function dshHome() {
  return process.env.DSH_HOME || join(homedir(), '.dsh')
}

function which(command) {
  if (!command) return undefined
  const exts = process.platform === 'win32'
    ? (process.env.PATHEXT || '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean)
    : ['']
  const dirs = String(process.env.PATH || '').split(delimiter).filter(Boolean)
  const names = [command]
  if (process.platform === 'win32' && !/\.[a-z0-9]+$/i.test(command)) {
    for (const ext of exts) names.push(command + ext.toLowerCase(), command + ext.toUpperCase())
  }
  for (const dir of dirs) {
    for (const name of names) {
      const candidate = join(dir, name)
      try {
        if (existsSync(candidate) && statSync(candidate).isFile()) return candidate
      } catch (error) {
        /* unreadable PATH entry */
      }
    }
  }
  return undefined
}

/** First existing file among absolute candidates. */
function firstExisting(candidates) {
  for (const candidate of candidates) {
    if (!candidate) continue
    try {
      if (existsSync(candidate) && statSync(candidate).isFile()) return candidate
    } catch (error) {
      /* ignore */
    }
  }
  return undefined
}

/** Shallow executable search under known install roots (guarded, depth-limited). */
function findExecutable(root, matcher, depth = 2) {
  if (!root) return undefined
  let entries
  try {
    entries = readdirSync(root, { withFileTypes: true })
  } catch (error) {
    return undefined
  }
  const dirs = []
  for (const entry of entries) {
    const full = join(root, entry.name)
    if (entry.isFile() && /\.exe$/i.test(entry.name) && matcher(entry.name.toLowerCase())) return full
    if (entry.isDirectory() && depth > 0) dirs.push(full)
  }
  for (const dir of dirs) {
    const found = findExecutable(dir, matcher, depth - 1)
    if (found) return found
  }
  return undefined
}

function localPrograms() {
  return process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'Programs') : undefined
}

function killTree(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return
  if (process.platform === 'win32' && child.pid) {
    try {
      execFile('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true }, () => {})
    } catch (error) {
      /* already gone */
    }
    try { child.kill() } catch (error) { /* ignore */ }
    return
  }
  try { child.kill('SIGTERM') } catch (error) { /* ignore */ }
}

/* ------------------------------------------------------------------ */
/* agent adapters                                                      */
/* ------------------------------------------------------------------ */

function localAppData() {
  return process.env.LOCALAPPDATA || ''
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** Strip ANSI escapes, progress-spinner carriage returns, and stray blank lines. */
function cleanText(text) {
  return String(text == null ? '' : text)
    .replace(/\u001b\][^\u0007]*(\u0007|\u001b\\)/g, '')
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\u001b[@-_]/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** Resolve true when the Ollama HTTP API answers. */
function ollamaReachable(timeoutMs = 1200) {
  return new Promise((resolve) => {
    let settled = false
    const finish = (value) => {
      if (settled) return
      settled = true
      resolve(value)
    }
    try {
      const req = httpRequest('http://127.0.0.1:11434/api/tags', { method: 'GET' }, (res) => {
        res.resume()
        finish(res.statusCode === 200)
      })
      req.on('error', () => finish(false))
      req.setTimeout(timeoutMs, () => { req.destroy(); finish(false) })
      req.end()
    } catch (error) {
      finish(false)
    }
  })
}

async function ensureOllamaServer(agent, hub) {
  if (hub && hub.config && hub.config.ollamaAutoStart === false) {
    if (await ollamaReachable()) return
    throw new Error('Ollama server is not running (start it with "ollama serve")')
  }
  if (await ollamaReachable()) return
  try {
    const child = spawn(agent.executable, ['serve'], { detached: true, stdio: 'ignore', windowsHide: true })
    if (typeof child.unref === 'function') child.unref()
  } catch (error) {
    throw new Error('Ollama server is not running and could not be started: ' + String((error && error.message) || error))
  }
  for (let attempt = 0; attempt < 24; attempt += 1) {
    await sleep(250)
    if (await ollamaReachable()) return
  }
  throw new Error('Ollama server did not become ready; start it with "ollama serve"')
}

/**
 * Each adapter knows how to locate one agent and how to turn a prompt into argv.
 * `argv(prompt, agent, context)` receives the run context: `cwd` and `resultFile`.
 * `resultFile: true` means the adapter writes the final answer into `resultFile`.
 * `prepare(agent, hub)` runs before spawn (for example to start Ollama).
 */
const ADAPTERS = [
  {
    id: 'codex',
    name: 'Codex',
    note: 'OpenAI Codex CLI (ChatGPT login)',
    locate: () => {
      const fromPath = which('codex')
      if (fromPath) return codexAgentInfo(fromPath)
      const bundled = findExecutable(join(localAppData(), 'OpenAI', 'Codex', 'bin'), (name) => name === 'codex.exe', 3)
      if (bundled) return codexAgentInfo(bundled)
      try {
        const packs = readdirSync('C:\\Program Files\\WindowsApps')
        for (const pack of packs) {
          if (!/^OpenAI\.Codex_/i.test(pack)) continue
          const app = join('C:\\Program Files\\WindowsApps', pack, 'app')
          const direct = join(app, 'codex.exe')
          if (existsSync(direct)) return codexAgentInfo(direct)
          const resource = join(app, 'resources', 'codex.exe')
          if (existsSync(resource)) return codexAgentInfo(resource)
        }
      } catch (error) {
        /* not readable */
      }
      return undefined
    },
    // -a must precede exec; the prompt is one argv element; -o writes the final answer.
    // No --ephemeral: sessions persist so the usage summary can read token records.
    argv: (prompt, agent, context) => {
      const mode = agent.sandboxMode || 'workspace-write'
      if (context && context.sessionMode === 'resume' && context.sessionId) {
        return [
          '--no-daemon', '-a', 'never', 'exec', 'resume', context.sessionId,
          '--skip-git-repo-check', '-c', 'sandbox_mode="' + mode + '"', '-o', context.resultFile, prompt,
        ]
      }
      return [
        '--no-daemon', '-a', 'never', 'exec', '--skip-git-repo-check',
        '-s', mode, '-C', context.cwd, prompt, '-o', context.resultFile,
      ]
    },
    captureSession: true,
    resultFile: true,
  },
  {
    id: 'ollama',
    name: 'Ollama',
    note: 'Local model through the Ollama server',
    locate: () => {
      const executable = firstExisting([which('ollama'), join(localPrograms() || '', 'Ollama', 'ollama.exe')])
      return executable ? { executable, quota: 'local', modelEditable: true } : undefined
    },
    model: 'qwen3:8b',
    http: 'ollama',
    argv: (prompt, agent) => ['run', agent.model || 'qwen3:8b', prompt, '--think=false', '--hidethinking'],
    prepare: ensureOllamaServer,
  },
  {
    id: 'opencode',
    name: 'OpenCode',
    note: 'OpenCode CLI（默认免费模型 DeepSeek V4.1 Flash Free，思考 max）',
    model: 'opencode/deepseek-v4.1-flash-free#max',
    locate: () => {
      const executable = firstExisting([
        which('opencode-cli'),
        join(localPrograms() || '', '@opencodedesktop', 'resources', 'opencode-cli.exe'),
      ])
      return executable ? { executable, quota: 'metered', modelEditable: true } : undefined
    },
    argv: (prompt, agent, context) => {
      const args = ['run', '--auto', '--format', 'json']
      const model = (context && context.model) || agent.model
      if (model) args.push('--model', model)
      if (context && context.sessionMode === 'resume' && context.sessionId) args.push('-s', context.sessionId)
      args.push(prompt)
      return args
    },
    parseOutput: parseOpencodeJson,
    verifyCost: true,
  },
  {
    id: 'zcode',
    name: 'ZCode',
    note: 'Z.AI ZCode CLI (Node script)',
    locate: () => {
      const script = firstExisting([join(localPrograms() || '', 'ZCode', 'resources', 'glm', 'zcode.cjs')])
      const node = which('node')
      if (!script || !node) return undefined
      return { executable: node, script, note: 'Z.AI ZCode CLI (needs a model provider in ~/.zcode/cli/config.json)' }
    },
    argv: (prompt, agent, context) => [agent.script, '-p', prompt, '--cwd', context.cwd],
  },
  {
    id: 'workbuddy',
    name: 'WorkBuddy',
    note: '腾讯 WorkBuddy / CodeBuddy CLI',
    locate: () => {
      const native = firstExisting([
        join(localAppData(), 'codebuddy', 'bin', 'codebuddy.exe'),
        which('codebuddy'),
        which('cbc'),
      ])
      if (native) {
        return {
          executable: native,
          quota: 'free-tier',
          model: 'codebuddy',
          modelEditable: false,
          note: '腾讯 WorkBuddy（CodeBuddy CLI，原生版）',
          loginCommand: 'codebuddy',
        }
      }
      const script = firstExisting([
        join(localAppData(), 'Programs', 'WorkBuddy', 'resources', 'app.asar.unpacked', 'cli', 'dist', 'codebuddy-lite-wb.mjs'),
      ])
      const node = which('node')
      if (!script || !node) return undefined
      return {
        executable: node,
        script,
        quota: 'free-tier',
        model: 'codebuddy-lite',
        modelEditable: false,
        note: '腾讯 WorkBuddy（内置 CodeBuddy CLI 精简版）。首次使用需在 CLI 里运行 /login。',
        loginCommand: node + ' "' + script + '"',
      }
    },
    argv: (prompt, agent, context) => {
      const args = agent.script ? [agent.script] : []
      args.push('-y')
      if (context && context.sessionMode === 'resume' && context.sessionId) args.push('-r', context.sessionId)
      else if (context && context.sessionId) args.push('--session-id', context.sessionId)
      args.push('-p', prompt, '--output-format', 'text')
      return args
    },
    requiresLogin: true,
  },
  {
    id: 'kimi',
    name: 'Kimi',
    note: 'Kimi Code CLI（Kimi 额度，默认 kimi-for-coding 模型）',
    locate: () => {
      const exe = firstExisting([
        join(localAppData(), 'kimi-cli', 'kimi.exe'),
        which('kimi'),
        join(homedir(), '.local', 'bin', 'kimi.exe'),
      ])
      if (!exe) return undefined
      const bash = firstExisting([
        join(localPrograms() || '', 'WorkBuddy', 'resources', 'vendor', 'PortableGit', 'bin', 'bash.exe'),
        'C:\\Program Files\\Git\\bin\\bash.exe',
        which('bash'),
      ])
      if (!bash) {
        return { executable: '', note: 'Kimi CLI on Windows needs Git for Windows bash; install Git for Windows or set KIMI_CLI_GIT_BASH_PATH.' }
      }
      const modelOptions = readKimiModels()
      const defaultModel = readTomlValue(join(homedir(), '.kimi', 'config.toml'), 'default_model') || modelOptions[0] || ''
      return {
        executable: exe,
        env: { KIMI_CLI_GIT_BASH_PATH: bash },
        model: defaultModel,
        modelOptions,
        modelEditable: true,
        quota: 'kimi',
        note: 'Kimi Code CLI（Kimi 额度，模型 ' + (defaultModel || '默认') + '）',
        loginCommand: '"' + exe + '" login',
      }
    },
    argv: (prompt, agent, context) => {
      const args = ['--quiet']
      if (agent.model) args.push('-m', agent.model)
      if (context && context.sessionMode === 'resume' && context.sessionId) args.push('-r', context.sessionId)
      args.push('-p', prompt)
      return args
    },
  },
  {
    id: 'claude',
    name: 'Claude Code',
    note: 'Anthropic Claude Code CLI',
    locate: () => firstExisting([
      which('claude'),
      join(homedir(), '.local', 'bin', 'claude.exe'),
    ]),
    argv: (prompt) => ['-p', prompt],
  },
  {
    id: 'gemini',
    name: 'Gemini CLI',
    note: 'Google Gemini CLI',
    locate: () => firstExisting([which('gemini')]),
    argv: (prompt) => ['-p', prompt],
  },
]

function customAgents(config) {
  const list = Array.isArray(config && config.agents) ? config.agents : []
  return list
    .filter((entry) => entry && typeof entry === 'object' && typeof entry.id === 'string' && entry.id.trim())
    .map((entry) => ({
      id: entry.id.trim(),
      name: String(entry.name || entry.id),
      note: entry.note ? String(entry.note) : 'custom agent',
      model: entry.model ? String(entry.model) : undefined,
      input: entry.input === 'stdin' ? 'stdin' : 'argv',
      shell: entry.shell === true,
      argv: (prompt, agent, context) => {
        const args = Array.isArray(entry.args) ? entry.args.map((item) => String(item)) : ['{prompt}']
        const cwd = context && context.cwd ? context.cwd : ''
        const replaced = args.map((item) => item.split('{prompt}').join(prompt).split('{cwd}').join(cwd))
        if (!args.some((item) => item.indexOf('{prompt}') >= 0) && entry.input !== 'stdin') replaced.push(prompt)
        return replaced
      },
      locate: () => {
        if (typeof entry.executable === 'string' && entry.executable) {
          return firstExisting([entry.executable.startsWith('~')
            ? join(homedir(), entry.executable.slice(1))
            : entry.executable, which(entry.executable)])
        }
        return entry.command ? which(String(entry.command)) : undefined
      },
      cwd: entry.cwd ? String(entry.cwd) : undefined,
    }))
}

/* ------------------------------------------------------------------ */
/* shared board                                                        */
/* ------------------------------------------------------------------ */

class Board {
  constructor(file) {
    this.file = file
    this.state = { version: 1, items: [] }
    this.load()
  }

  load() {
    try {
      const raw = JSON.parse(readFileSync(this.file, 'utf8'))
      if (raw && Array.isArray(raw.items)) {
        this.state = {
          version: 1,
          items: raw.items
            .filter((item) => item && typeof item === 'object' && typeof item.title === 'string')
            .map((item) => this.normalize(item)),
        }
        return
      }
    } catch (error) {
      /* first run or unreadable file: start empty but keep the broken file aside */
    }
    this.state = { version: 1, items: [] }
  }

  normalize(item) {
    const now = Date.now()
    return {
      id: typeof item.id === 'string' && item.id ? item.id : randomUUID(),
      title: String(item.title || '').slice(0, 500),
      owner: typeof item.owner === 'string' ? item.owner.slice(0, 120) : '',
      status: BOARD_STATUSES.indexOf(item.status) >= 0 ? item.status : 'todo',
      notes: typeof item.notes === 'string' ? item.notes.slice(0, 4000) : '',
      version: Number.isFinite(Number(item.version)) ? Number(item.version) : 1,
      createdAt: Number.isFinite(item.createdAt) ? item.createdAt : now,
      updatedAt: Number.isFinite(item.updatedAt) ? item.updatedAt : now,
    }
  }

  /** Re-read the file so another DSH session's writes are never overwritten. */
  reload() {
    let disk = null
    try { disk = loadJsonState(this.file, null) } catch (error) { disk = null }
    if (disk && Array.isArray(disk.items)) {
      this.state = { version: 1, items: disk.items.map((item) => this.normalize(item)) }
    }
    return this.state
  }

  save() {
    const dir = dirname(this.file)
    if (dir) {
      try { mkdirSync(dir, { recursive: true }) } catch (error) { /* ignore */ }
    }
    const payload = JSON.stringify(this.state, null, 2)
    const temporary = this.file + '.' + process.pid + '.tmp'
    try {
      writeFileSync(temporary, payload, 'utf8')
      renameSync(temporary, this.file)
    } catch (error) {
      try { writeFileSync(this.file, payload, 'utf8') } catch (inner) { /* surface below */ }
    }
  }

  list() {
    this.reload()
    return this.state.items.slice()
  }

  add(input) {
    this.reload()
    const item = this.normalize({
      title: input && input.title,
      owner: input && input.owner,
      status: input && input.status,
      notes: input && input.notes,
    })
    if (!item.title.trim()) throw new Error('board task needs a non-empty title')
    this.state.items.push(item)
    this.save()
    return item
  }

  update(id, patch, expectedVersion) {
    this.reload()
    const item = this.state.items.find((candidate) => candidate.id === id)
    if (!item) throw new Error('unknown board task: ' + id)
    if (expectedVersion !== undefined && expectedVersion !== null
      && Number(item.version || 1) !== Number(expectedVersion)) {
      throw new Error('board task version conflict for ' + id + ' (expected ' + expectedVersion + ', current ' + (item.version || 1) + ')')
    }
    const source = patch && typeof patch === 'object' ? patch : {}
    if (typeof source.title === 'string') item.title = source.title.slice(0, 500)
    if (typeof source.owner === 'string') item.owner = source.owner.slice(0, 120)
    if (typeof source.notes === 'string') item.notes = source.notes.slice(0, 4000)
    if (BOARD_STATUSES.indexOf(source.status) >= 0) item.status = source.status
    item.version = Number(item.version || 1) + 1
    item.updatedAt = Date.now()
    this.save()
    return item
  }

  remove(id) {
    this.reload()
    const before = this.state.items.length
    this.state.items = this.state.items.filter((item) => item.id !== id)
    if (this.state.items.length === before) throw new Error('unknown board task: ' + id)
    this.save()
    return { id }
  }

  snapshot() {
    return { version: 1, items: this.list() }
  }
}

/* ------------------------------------------------------------------ */
/* session pool + run history persistence                              */
/* ------------------------------------------------------------------ */

/** Strip a UTF-8 BOM so a file touched by an editor stays parseable. */
function stripBom(text) {
  return String(text == null ? '' : text).replace(/^\uFEFF/, '')
}

function readTextState(file) {
  return stripBom(readFileSync(file, 'utf8'))
}

function loadJsonState(file, fallback) {
  try {
    const raw = JSON.parse(readTextState(file))
    if (raw && typeof raw === 'object') return raw
  } catch (error) { /* first run */ }
  return fallback
}

function saveJsonState(file, data) {
  try { mkdirSync(dirname(file), { recursive: true }) } catch (error) { /* ignore */ }
  try { writeFileSync(file, JSON.stringify(data, null, 2), 'utf8') } catch (error) { /* best effort */ }
}

function loadStats(file) {
  try {
    const raw = JSON.parse(readTextState(file))
    if (raw && raw.agents && typeof raw.agents === 'object') return raw
  } catch (error) { /* first run */ }
  return { version: 1, agents: {} }
}

function saveStats(file, stats) {
  try { mkdirSync(dirname(file), { recursive: true }) } catch (error) { /* ignore */ }
  try { writeFileSync(file, JSON.stringify(stats, null, 2), 'utf8') } catch (error) { /* best effort */ }
}

function loadModelLists(file) {
  try {
    const raw = JSON.parse(readTextState(file))
    if (raw && raw.agents && typeof raw.agents === 'object') return raw.agents
  } catch (error) { /* first run */ }
  return {}
}

function saveModelLists(file, agents) {
  try { mkdirSync(dirname(file), { recursive: true }) } catch (error) { /* ignore */ }
  try {
    writeFileSync(file, JSON.stringify({ version: 1, agents }, null, 2), 'utf8')
  } catch (error) { /* best effort */ }
}

function loadSessions(file) {
  try {
    const raw = JSON.parse(readTextState(file))
    if (raw && raw.threads && typeof raw.threads === 'object') return raw.threads
  } catch (error) { /* first run */ }
  return {}
}

function saveSessions(file, threads) {
  try { mkdirSync(dirname(file), { recursive: true }) } catch (error) { /* ignore */ }
  const payload = JSON.stringify({ version: 1, threads }, null, 2)
  const temporary = file + '.' + process.pid + '.tmp'
  try {
    writeFileSync(temporary, payload, 'utf8')
    renameSync(temporary, file)
  } catch (error) {
    try { writeFileSync(file, payload, 'utf8') } catch (inner) { /* ignore */ }
  }
}

function loadRuns(file, limit) {
  const runs = []
  try {
    const text = readTextState(file)
    const lines = text.split(/\r?\n/).filter(Boolean)
    for (const line of lines.slice(-limit)) {
      try {
        const run = JSON.parse(line)
        if (run && typeof run.id === 'string') {
          if (run.status === 'running') {
            run.status = 'interrupted'
            run.error = run.error || 'interrupted (plugin restarted while running)'
            run.finishedAt = run.finishedAt || run.startedAt
          }
          runs.push(run)
        }
      } catch (error) { /* skip corrupt line */ }
    }
  } catch (error) { /* first run */ }
  return runs
}

/** Keep runs.jsonl bounded: append-only, but rewrite the tail once it grows past the cap. */
function rotateRunsIfNeeded(file) {
  try {
    if (statSync(file).size <= RUNS_FILE_MAX_BYTES) return
    const lines = readTextState(file).split(/\r?\n/).filter(Boolean)
    if (lines.length <= RUNS_KEEP_LINES) return
    const kept = lines.slice(-RUNS_KEEP_LINES)
    const temporary = file + '.' + process.pid + '.tmp'
    writeFileSync(temporary, kept.join('\n') + '\n', 'utf8')
    renameSync(temporary, file)
  } catch (error) {
    /* rotation is best effort; a failed rotate must not lose the append */
  }
}

function appendRun(file, run) {
  try {
    mkdirSync(dirname(file), { recursive: true })
    appendFileSync(file, JSON.stringify(run) + '\n', 'utf8')
    rotateRunsIfNeeded(file)
  } catch (error) { /* history is best effort */ }
}

/** Newest Codex session created at/after the run start (headless exec persists rollouts). */
function findLatestCodexSessionId(startedAt) {
  const root = join(homedir(), '.codex', 'sessions')
  const candidates = []
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  for (let offset = 0; offset < 2; offset += 1) {
    const date = new Date(today.getTime() - offset * 86400000)
    const dir = join(root, String(date.getFullYear()), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0'))
    let files = []
    try { files = readdirSync(dir) } catch (error) { continue }
    for (const file of files) {
      if (!file.endsWith('.jsonl')) continue
      const full = join(dir, file)
      try {
        const stat = statSync(full)
        if (stat.mtimeMs >= startedAt - 5000) candidates.push({ full, mtime: stat.mtimeMs })
      } catch (error) { /* skip */ }
    }
  }
  candidates.sort((a, b) => b.mtime - a.mtime)
  for (const candidate of candidates.slice(0, 5)) {
    try {
      const first = readFileSync(candidate.full, 'utf8').split(/\r?\n/, 1)[0]
      const event = JSON.parse(first)
      const sessionId = event && event.payload && event.payload.session_id
      if (sessionId) return sessionId
    } catch (error) { /* try next */ }
  }
  return ''
}

/* ------------------------------------------------------------------ */
/* model overrides (panel model selector)                              */
/* ------------------------------------------------------------------ */

function loadModelOverrides(file) {
  try {
    const raw = JSON.parse(readTextState(file))
    if (raw && raw.models && typeof raw.models === 'object') {
      const result = {}
      for (const [key, value] of Object.entries(raw.models)) {
        if (typeof value === 'string' && value.trim()) result[key] = value.trim()
      }
      return result
    }
  } catch (error) {
    /* first run or unreadable file */
  }
  return {}
}

function saveModelOverrides(file, models) {
  try {
    mkdirSync(dirname(file), { recursive: true })
  } catch (error) { /* ignore */ }
  const payload = JSON.stringify({ version: 1, models }, null, 2)
  const temporary = file + '.' + process.pid + '.tmp'
  try {
    writeFileSync(temporary, payload, 'utf8')
    renameSync(temporary, file)
  } catch (error) {
    try { writeFileSync(file, payload, 'utf8') } catch (inner) { /* ignore */ }
  }
}

/* ------------------------------------------------------------------ */
/* brain / hands roles                                                 */
/* ------------------------------------------------------------------ */

const DEFAULT_ROLES = {
  brain: ['codex', 'kimi'],
  hands: ['opencode', 'workbuddy'],
}

function normalizeRoles(input) {
  const source = input && typeof input === 'object' ? input : {}
  const pick = (value, fallback) => (Array.isArray(value) ? value.filter((item) => typeof item === 'string') : fallback)
  return {
    brain: pick(source.brain, DEFAULT_ROLES.brain),
    hands: pick(source.hands, DEFAULT_ROLES.hands),
  }
}

/* ------------------------------------------------------------------ */
/* hub                                                                 */
/* ------------------------------------------------------------------ */

class Hub {
  constructor(ctx, config) {
    this.ctx = ctx
    this.config = config && typeof config === 'object' ? config : {}
    this.dataDir = this.config.dataDir
      ? String(this.config.dataDir)
      : join(dshHome(), 'agent-hub')
    this.owner = String(process.env.DSH_SESSION_ID || 'default')
    this.boardFile = this.config.boardFile
      ? String(this.config.boardFile)
      : join(this.dataDir, 'board.json')
    this.modelsFile = join(this.dataDir, 'models.json')
    this.modelOverrides = loadModelOverrides(this.modelsFile)
    this.modelListsFile = join(this.dataDir, 'model-lists.json')
    this.modelLists = loadModelLists(this.modelListsFile)
    this.statsFile = join(this.dataDir, 'stats.json')
    this.stats = loadStats(this.statsFile)
    this.missionsFile = join(this.dataDir, 'missions.json')
    this.missionsState = loadJsonState(this.missionsFile, { version: 1, missions: [] })
    this.missions = Array.isArray(this.missionsState.missions) ? this.missionsState.missions : []
    for (const mission of this.missions) {
      if (mission.status === 'running') {
        mission.status = 'interrupted'
        mission.lastError = mission.lastError || 'interrupted by plugin restart'
        mission.updatedAt = Date.now()
      }
    }
    this.memoryFile = join(this.dataDir, 'memory.json')
    this.memoryState = loadJsonState(this.memoryFile, { version: 1, entries: [] })
    this.memoryEntries = Array.isArray(this.memoryState.entries) ? this.memoryState.entries : []
    this.skillsFile = join(this.dataDir, 'skills.json')
    this.skillsState = loadJsonState(this.skillsFile, { version: 1, skills: [] })
    this.skills = Array.isArray(this.skillsState.skills) ? this.skillsState.skills : []
    this.evalsFile = join(this.dataDir, 'evals.json')
    this.evalsState = loadJsonState(this.evalsFile, { version: 1, suites: {} })
    this.evalResultsFile = join(this.dataDir, 'eval-results.json')
    this.evalResults = loadJsonState(this.evalResultsFile, { version: 1, results: [] })
    this.missionTimer = setInterval(() => { this.tickMissions() }, 60_000)
    if (this.missionTimer.unref) this.missionTimer.unref()
    this.modelCache = new Map()
    this.sessionsFile = join(this.dataDir, 'sessions.json')
    this.threads = loadSessions(this.sessionsFile)
    this.pruneSessions()
    this.runsFile = join(this.dataDir, 'runs.jsonl')
    this.runs = loadRuns(this.runsFile, MAX_RUNS)
    this.active = new Map()
    this.pipelines = new Map()
    this.board = new Board(this.boardFile)
    this.agents = []
    this.roles = normalizeRoles(this.config.roles)
    this.catalogCache = null
    this.catalogSource = ''
    this.disposed = false
    this.refreshAgents()
  }

  get timeoutMs() {
    const value = Number(this.config.timeoutMs)
    return Number.isFinite(value) && value > 1000
      ? clampInt(value, MIN_TIMEOUT_MS, MAX_TIMEOUT_MS, DEFAULT_TIMEOUT_MS)
      : DEFAULT_TIMEOUT_MS
  }

  get maxParallel() {
    return clampInt(this.config.maxParallel, 1, 4, 2)
  }

  get taskBudgetUsd() {
    const value = Number(this.config.taskBudgetUsd)
    return Number.isFinite(value) && value >= 0 ? value : 2
  }

  get taskMaxMs() {
    const value = Number(this.config.taskMaxMs)
    return Number.isFinite(value) && value > 5000 ? Math.min(value, 7_200_000) : 900_000
  }

  get retryTransient() {
    return clampInt(this.config.retryTransient, 0, 3, 1)
  }

  get planReviewRounds() {
    return clampInt(this.config.planReviewRounds, 1, 3, 2)
  }

  get sessionTtlDays() {
    return clampInt(this.config.sessionTtlDays, 1, 365, 7)
  }

  get maxConcurrentRuns() {
    return clampInt(this.config.maxConcurrentRuns, 1, 16, 4)
  }

  get perAgentRuns() {
    return clampInt(this.config.perAgentRuns, 1, 4, 2)
  }

  get stepTokenLimit() {
    return clampInt(this.config.stepTokenLimit, 0, 10_000_000, 0)
  }

  get diffReviewMode() {
    const value = String(this.config.diffReview || 'off')
    return ['auto', 'off', 'always'].indexOf(value) >= 0 ? value : 'off'
  }

  get diffReviewStrict() {
    return this.config.diffReviewStrict === true
  }

  pruneSessions() {
    const cutoff = Date.now() - this.sessionTtlDays * 86400000
    let removed = 0
    for (const thread of Object.keys(this.threads)) {
      const bucket = this.threads[thread]
      for (const agentId of Object.keys(bucket)) {
        const record = bucket[agentId]
        if (!record || !record.updatedAt || record.updatedAt < cutoff) {
          delete bucket[agentId]
          removed += 1
        }
      }
      if (Object.keys(bucket).length === 0) delete this.threads[thread]
    }
    if (removed > 0) saveSessions(this.sessionsFile, this.threads)
    return removed
  }

  async acquireRunSlot(agentId, timeoutMs) {
    const deadline = Date.now() + Math.min(Number(timeoutMs) || 120_000, 300_000)
    for (;;) {
      const running = this.runs.filter((run) => run.status === 'running')
      const sameAgent = running.filter((run) => run.agentId === agentId).length
      if (running.length < this.maxConcurrentRuns && sameAgent < this.perAgentRuns) return
      if (Date.now() > deadline) {
        throw new Error('run queue timeout waiting for a slot for ' + agentId
          + ' (running=' + running.length + ', max=' + this.maxConcurrentRuns
          + ', per-agent max=' + this.perAgentRuns + ')')
      }
      await sleep(200)
    }
  }

  get verifyCommands() {
    return this.config.verifyCommands !== false
  }

  getSession(thread, agentId, owner) {
    const bucket = thread ? this.threads[thread] : null
    const record = bucket && bucket[agentId] ? bucket[agentId] : null
    if (!record) return null
    if (record.owner && owner && record.owner !== owner) return null
    return record
  }

  setSession(thread, agentId, sessionId, owner) {
    if (!thread || !sessionId) return
    if (!this.threads[thread]) this.threads[thread] = {}
    this.threads[thread][agentId] = { sessionId, owner: owner || this.owner, updatedAt: Date.now() }
    saveSessions(this.sessionsFile, this.threads)
  }

  /** Look a run up in memory, then in the append-only history file. */
  findRun(runId) {
    const id = String(runId || '')
    if (!id) return null
    const cached = this.runs.find((item) => item.id === id)
    if (cached) return cached
    let text = ''
    try { text = readTextState(this.runsFile) } catch (error) { return null }
    let found = null
    for (const line of text.split(/\r?\n/)) {
      if (!line || line.indexOf(id) < 0) continue
      try {
        const run = JSON.parse(line)
        if (run && run.id === id) found = run
      } catch (error) { /* skip corrupt line */ }
    }
    return found
  }

  /** How often each thread was used, read from the history file. */
  threadUsage() {
    const usage = new Map()
    let text = ''
    try { text = readTextState(this.runsFile) } catch (error) { return usage }
    for (const line of text.split(/\r?\n/)) {
      if (!line || line.indexOf('"thread"') < 0) continue
      let run
      try { run = JSON.parse(line) } catch (error) { continue }
      if (!run || !run.thread) continue
      const entry = usage.get(run.thread) || { runs: 0, last: 0 }
      entry.runs += 1
      entry.last = Math.max(entry.last, Number(run.startedAt || 0))
      usage.set(run.thread, entry)
    }
    return usage
  }

  /** Rebuild stats from the run history (single source of truth). */
  reconcileStats() {
    const agents = {}
    let text = ''
    try { text = readTextState(this.runsFile) } catch (error) { text = '' }
    const ordered = []
    for (const line of text.split(/\r?\n/)) {
      if (!line) continue
      let run
      try { run = JSON.parse(line) } catch (error) { continue }
      if (run && run.agentId) ordered.push(run)
    }
    ordered.sort((a, b) => Number(a.startedAt || 0) - Number(b.startedAt || 0))
    for (const run of ordered) {
      const bucket = agents[run.agentId] || {
        runs: 0, success: 0, failure: 0, consecutiveFailures: 0, totalMs: 0, totalCost: 0, totalTokens: 0,
      }
      bucket.runs += 1
      if (run.status === 'done') {
        bucket.success += 1
        bucket.consecutiveFailures = 0
      } else {
        bucket.failure += 1
        bucket.consecutiveFailures = Math.min(99, Number(bucket.consecutiveFailures || 0) + 1)
      }
      if (run.startedAt && run.finishedAt) bucket.totalMs += Math.max(0, run.finishedAt - run.startedAt)
      if (typeof run.cost === 'number') bucket.totalCost += run.cost
      if (run.tokens) bucket.totalTokens += Number(run.tokens.input || 0) + Number(run.tokens.output || 0)
      agents[run.agentId] = bucket
    }
    const before = Object.keys(this.stats.agents || {}).length
    this.stats = { version: 1, agents }
    saveStats(this.statsFile, this.stats)
    return { agents, before, records: ordered.length }
  }

  /** One atomic commit: stats and the run history always move together. */
  commitRun(run) {
    try { this.recordRunStats(run) } catch (error) { /* stats must not block history */ }
    this.persistRun(run)
  }

  persistRun(run) {
    const view = this.runView(run)
    view.thread = run.thread || ''
    view.sessionMode = run.sessionMode || ''
    view.output = String(view.output || '').slice(0, 4000)
    view.stderr = String(view.stderr || '').slice(0, 2000)
    view.prompt = String(view.prompt || '').slice(0, 2000)
    appendRun(this.runsFile, view)
  }

  recordRunStats(run) {
    const id = run.agentId
    const agent = this.stats.agents[id] || {
      runs: 0, success: 0, failure: 0, consecutiveFailures: 0, totalMs: 0, totalCost: 0, totalTokens: 0,
    }
    agent.runs += 1
    if (run.status === 'done') {
      agent.success += 1
      agent.consecutiveFailures = 0
    } else {
      agent.failure += 1
      agent.consecutiveFailures = Math.min(99, Number(agent.consecutiveFailures || 0) + 1)
    }
    if (run.startedAt && run.finishedAt) agent.totalMs += Math.max(0, run.finishedAt - run.startedAt)
    if (typeof run.cost === 'number') agent.totalCost += run.cost
    if (run.tokens) agent.totalTokens += Number(run.tokens.input || 0) + Number(run.tokens.output || 0)
    this.stats.agents[id] = agent
    saveStats(this.statsFile, this.stats)
  }

  failStreak(agentId) {
    const agent = this.stats.agents[agentId]
    return agent ? Number(agent.consecutiveFailures || 0) : 0
  }

  refreshAgents() {
    const definitions = ADAPTERS.slice().concat(customAgents(this.config))
    const seen = new Set()
    const agents = []
    for (const definition of definitions) {
      if (seen.has(definition.id)) continue
      seen.add(definition.id)
      let executable = ''
      let script
      let locatedNote
      let loginCommand
      let locatedEnv
      let locatedModel
      let locatedQuota
      let locatedEditable
      let locatedOptions
      try {
        const result = definition.locate()
        if (!result) {
          executable = ''
        } else if (typeof result === 'string') {
          executable = result
        } else {
          executable = result.executable || ''
          script = result.script
          locatedNote = result.note
          loginCommand = result.loginCommand
          locatedEnv = result.env
          locatedModel = result.model
          locatedQuota = result.quota
          locatedEditable = result.modelEditable
          locatedOptions = result.modelOptions
        }
      } catch (error) {
        executable = ''
      }
      agents.push({
        id: definition.id,
        name: definition.name,
        note: locatedNote || definition.note,
        defaultModel: locatedModel
          || (this.config.models && typeof this.config.models === 'object' && this.config.models[definition.id])
          || definition.model
          || '',
        model: this.modelOverrides[definition.id]
          || locatedModel
          || (this.config.models && typeof this.config.models === 'object' && this.config.models[definition.id])
          || definition.model,
        quota: locatedQuota,
        modelEditable: locatedEditable,
        modelOptions: locatedOptions,
        input: definition.input || 'argv',
        cwd: definition.cwd,
        script,
        loginCommand,
        env: locatedEnv || definition.env,
        sandboxMode: (this.config.sandboxModes && this.config.sandboxModes[definition.id]) || definition.sandboxMode,
        executable,
        available: Boolean(executable),
        version: '',
        definition,
      })
    }
    this.agents = agents
    return agents
  }

  findAgent(id) {
    return this.agents.find((agent) => agent.id === id)
  }

  roleOf(id) {
    const brain = this.roles.brain.indexOf(id) >= 0
    const hand = this.roles.hands.indexOf(id) >= 0
    if (brain && hand) return 'both'
    return brain ? 'brain' : hand ? 'hand' : 'general'
  }

  agentsForRole(role) {
    const ids = role === 'brain' ? this.roles.brain : this.roles.hands
    const configured = ids.map((id) => this.findAgent(id)).filter(Boolean)
    if (configured.length > 0) return configured
    return this.agents.filter((agent) => this.roleOf(agent.id) === role)
  }

  defaultAgentFor(role) {
    const list = this.agentsForRole(role)
    const idle = list.find((agent) => agent.available && !this.runs.some((run) => run.agentId === agent.id && run.status === 'running'))
    return idle || list.find((agent) => agent.available) || list[0]
  }

  quotaOf(agent) {
    if (agent.id === 'opencode') return /free/i.test(agent.model || '') ? 'free-tier' : 'metered'
    return agent.quota || ''
  }

  agentView(agent) {
    const running = this.runs.some((run) => run.agentId === agent.id && run.status === 'running')
    const quota = this.quotaOf(agent)
    return {
      id: agent.id,
      name: agent.name,
      note: agent.note,
      model: agent.model || '',
      quota,
      modelEditable: agent.modelEditable !== false,
      stats: this.stats.agents[agent.id]
        ? {
            runs: this.stats.agents[agent.id].runs,
            successRate: this.stats.agents[agent.id].runs
              ? this.stats.agents[agent.id].success / this.stats.agents[agent.id].runs
              : 0,
            consecutiveFailures: this.stats.agents[agent.id].consecutiveFailures || 0,
          }
        : null,
      kind: agent.input,
      role: this.roleOf(agent.id),
      executable: agent.executable,
      available: agent.available,
      running,
      version: agent.version || '',
    }
  }

  runView(run) {
    return {
      id: run.id,
      agentId: run.agentId,
      agentName: run.agentName,
      model: run.model || '',
      status: run.status,
      prompt: run.prompt,
      thread: run.thread || '',
      owner: run.owner || '',
      sessionId: run.sessionId || '',
      sessionMode: run.sessionMode || '',
      output: cleanText(run.output),
      stderr: cleanText(run.stderr).slice(0, 4000),
      cost: typeof run.cost === 'number' ? run.cost : null,
      tokens: run.tokens || null,
      warnings: run.warnings && run.warnings.length ? run.warnings : null,
      error: run.error,
      exitCode: run.exitCode,
      startedAt: run.startedAt,
      finishedAt: run.finishedAt,
      truncated: run.truncated,
      cwd: run.cwd,
    }
  }

  snapshot(options) {
    // The panel polls this every few seconds. `lite` sends metadata only so a
    // poll stays tiny; the expanded row fetches `/agent-hub/run-detail` once.
    const lite = Boolean(options && options.lite)
    const trim = (run) => {
      const view = this.runView(run)
      if (lite) {
        view.prompt = String(view.prompt || '').slice(0, 80)
        view.output = ''
        view.stderr = ''
        view.lite = true
        return view
      }
      view.prompt = String(view.prompt || '').slice(0, 300)
      view.output = String(view.output || '').slice(0, PANEL_OUTPUT_PREVIEW)
      view.stderr = String(view.stderr || '').slice(0, 1000)
      return view
    }
    return {
      now: Date.now(),
      dataDir: this.dataDir,
      boardPath: this.boardFile,
      roles: { brain: this.roles.brain.slice(), hands: this.roles.hands.slice() },
      agents: this.agents.map((agent) => this.agentView(agent)),
      // Mission/skill/eval are experimental and unused in practice: a lite poll
      // carries only their counts.
      missions: lite ? [] : this.missions.slice(0, 10).map((mission) => this.missionView(mission)),
      missionCount: this.missions.length,
      autonomyLevels: AUTONOMY_LEVELS.slice(),
      memoryCount: this.memoryEntries.length,
      skillCount: this.skills.length,
      evalCount: this.evalResults.results.length,
      runs: this.runs.slice(0, MAX_RUNS).map(trim),
      board: this.board.snapshot(),
      lite,
    }
  }

  /** Ollama runs via the HTTP API (clean text, JSON mode, token counts — no CLI spinner junk). */
  runOllamaHttp(agent, run, prompt, options) {
    const opts = options || {}
    return new Promise((resolve) => {
      let settled = false
      const finish = (status, error, payload) => {
        if (settled) return
        settled = true
        run.status = status
        run.error = error || null
        run.finishedAt = Date.now()
        run.cost = 0
        if (payload) {
          run.output = cleanText(payload.response || '')
          run.model = payload.model || agent.model || ''
          run.tokens = {
            input: Number(payload.prompt_eval_count || 0),
            output: Number(payload.eval_count || 0),
            reasoning: 0,
          }
        }
        this.commitRun(run)
        resolve(run)
      }
      const body = JSON.stringify(Object.assign({
        model: agent.model || 'qwen3:8b',
        prompt: String(prompt || ''),
        stream: false,
      }, opts.json ? { format: 'json' } : {}))
      let req
      try {
        req = httpRequest('http://127.0.0.1:11434/api/generate', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'content-length': Buffer.byteLength(body),
          },
        }, (res) => {
          const chunks = []
          res.on('data', (chunk) => chunks.push(chunk))
          res.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8')
            if (res.statusCode !== 200) {
              finish('error', 'Ollama HTTP ' + res.statusCode + ': ' + text.slice(0, 500))
              return
            }
            try {
              finish('done', null, JSON.parse(text))
            } catch (error) {
              finish('error', 'invalid Ollama response: ' + text.slice(0, 300))
            }
          })
        })
      } catch (error) {
        finish('error', String((error && error.message) || error))
        return
      }
      req.setTimeout(opts.timeoutMs || 120_000, () => {
        req.destroy()
        finish('timeout', 'Ollama HTTP timed out')
      })
      req.on('error', (error) => finish('error', String((error && error.message) || error)))
      req.write(body)
      req.end()
    })
  }

  async start(agentId, prompt, options) {
    const agent = this.findAgent(agentId)
    if (!agent) throw new Error('unknown agent: ' + agentId + ' (try action "list")')
    if (!agent.available) throw new Error('agent "' + agent.id + '" is not installed on this computer: ' + (agent.note || ''))
    const text = String(prompt || '').trim()
    if (!text) throw new Error('prompt must be a non-empty string')

    const opts = options && typeof options === 'object' ? options : {}
    const timeoutMs = Number.isFinite(Number(opts.timeoutMs)) && Number(opts.timeoutMs) > 1000
      ? clampInt(opts.timeoutMs, MIN_TIMEOUT_MS, MAX_TIMEOUT_MS, this.timeoutMs)
      : this.timeoutMs
    const cwd = typeof opts.cwd === 'string' && opts.cwd ? opts.cwd : process.cwd()
    const owner = typeof opts.owner === 'string' && opts.owner ? opts.owner : this.owner
    const thread = typeof opts.thread === 'string' && opts.thread.trim() ? opts.thread.trim() : ''
    const existingSession = thread ? this.getSession(thread, agent.id, owner) : null
    const sessionMode = existingSession ? 'resume' : 'new'
    const model = typeof opts.model === 'string' && opts.model.trim() ? opts.model.trim() : (agent.model || '')
    const newSessionId = agent.id === 'workbuddy' ? 'agenthub-' + randomUUID() : ''
    await this.acquireRunSlot(agent.id, timeoutMs)

    const runCtx = {
      cwd: agent.cwd || cwd,
      resultFile: join(tmpdir(), 'agent-hub-' + randomUUID() + '.txt'),
      thread,
      model,
      sessionMode,
      sessionId: existingSession ? existingSession.sessionId : newSessionId,
    }
    const argv = agent.definition.argv(text, agent, runCtx)
    const run = {
      id: randomUUID(),
      agentId: agent.id,
      agentName: agent.name,
      model,
      thread,
      owner,
      sessionId: existingSession ? existingSession.sessionId : newSessionId,
      sessionMode,
      status: 'running',
      prompt: text,
      output: '',
      stderr: '',
      cost: null,
      tokens: null,
      error: null,
      exitCode: null,
      startedAt: Date.now(),
      finishedAt: null,
      truncated: false,
      cwd: runCtx.cwd,
    }
    this.runs.unshift(run)
    if (this.runs.length > MAX_RUNS) this.runs.length = MAX_RUNS

    if (typeof agent.definition.prepare === 'function') {
      try {
        await agent.definition.prepare(agent, this)
      } catch (error) {
        run.status = 'error'
        run.error = String((error && error.message) || error)
        run.finishedAt = Date.now()
        this.commitRun(run)
        return run
      }
    }

    if (agent.definition.http === 'ollama') {
      this.runOllamaHttp(agent, run, text, { timeoutMs, json: opts.json === true }).catch((error) => {
        run.status = 'error'
        run.error = String((error && error.message) || error)
        run.finishedAt = Date.now()
      })
      return run
    }

    return await new Promise((resolve) => {
      let child
      try {
        const env = Object.assign({}, process.env)
        if (agent.env) Object.assign(env, agent.env)
        child = spawn(agent.executable, argv, {
          cwd: runCtx.cwd,
          env,
          windowsHide: true,
          shell: agent.shell === true || agent.definition.shell === true,
          stdio: [agent.input === 'stdin' ? 'pipe' : 'ignore', 'pipe', 'pipe'],
        })
      } catch (error) {
        run.status = 'error'
        run.error = String((error && error.message) || error)
        run.finishedAt = Date.now()
        this.commitRun(run)
        resolve(run)
        return
      }

      const ocStream = agent.id === 'opencode' ? createOpencodeStream() : null
      const entry = { child, timer: null, run, ocStream }
      this.active.set(run.id, entry)
      // Return the handle immediately: `start` must be non-blocking, and every
      // caller that needs the result uses waitFor() to poll for completion.
      resolve(run)
      const finish = (status, error) => {
        if (run.finishedAt) return
        if (entry.timer) clearTimeout(entry.timer)
        this.active.delete(run.id)
        run.status = status
        run.error = error || null
        run.finishedAt = Date.now()
        if (status === 'done' && run.thread && run.sessionId) this.setSession(run.thread, agent.id, run.sessionId, run.owner)
        this.commitRun(run)
        resolve(run)
      }

      const append = (field, chunk) => {
        if (this.disposed) return
        const textChunk = String(chunk)
        if (run[field].length + textChunk.length > MAX_OUTPUT_BYTES) {
          // Keep the tail: for CLI output the conclusion is at the end.
          run[field] = (run[field] + textChunk).slice(-MAX_OUTPUT_BYTES)
          run.truncated = true
        } else {
          run[field] += textChunk
        }
      }
      if (child.stdout) child.stdout.on('data', (chunk) => {
        if (ocStream) { ocStream.push(chunk); return }
        append('output', chunk)
      })
      if (child.stderr) child.stderr.on('data', (chunk) => append('stderr', chunk))

      child.on('error', (error) => finish('error', String((error && error.message) || error)))
      child.on('close', async (code, signal) => {
        run.exitCode = typeof code === 'number' ? code : null
        if (code === 0 && agent.definition.resultFile) {
          try {
            const finalText = readFileSync(runCtx.resultFile, 'utf8').trim()
            if (finalText) run.output = finalText
          } catch (error) {
            /* the CLI may have printed the answer on stdout instead */
          }
        }
        try { unlinkSync(runCtx.resultFile) } catch (error) { /* no result file */ }
        if (ocStream) {
          const streamed = ocStream.finish()
          if (streamed.sawEvent) {
            run.output = streamed.text
            if (streamed.cost) run.cost = streamed.cost
            if (streamed.tokens.input || streamed.tokens.output || streamed.tokens.reasoning) {
              run.tokens = streamed.tokens
            }
            if (streamed.sessionId) run.sessionId = streamed.sessionId
            run.opencodeSteps = streamed.steps
            // The stream was parsed incrementally, so nothing was actually lost.
            run.truncated = false
          } else if (streamed.rawTail) {
            // Unexpected (non-JSON) output: keep it readable instead of dropping it.
            const fallback = parseOpencodeJson(streamed.rawTail)
            run.output = fallback.text || streamed.rawTail
            if (fallback.sessionId) run.sessionId = fallback.sessionId
          }
        }
        if (!ocStream && typeof agent.definition.parseOutput === 'function') {
          try {
            const parsed = agent.definition.parseOutput(run.output)
            if (parsed) {
              if (parsed.text) run.output = parsed.text
              if (typeof parsed.cost === 'number') run.cost = parsed.cost
              if (parsed.tokens) run.tokens = parsed.tokens
              if (parsed.sessionId) run.sessionId = parsed.sessionId
            }
          } catch (error) {
            /* keep raw output */
          }
        }
        if (agent.definition.captureSession && !run.sessionId) {
          const captured = findLatestCodexSessionId(run.startedAt)
          if (captured) run.sessionId = captured
        }
        if (agent.id === 'codex' && !run.tokens && run.sessionId) {
          const reported = readCodexRunUsage(run.startedAt, run.sessionId)
          if (reported) run.tokens = reported
        }
        const stderrSignals = classifyStderr(run.stderr)
        if (stderrSignals.sessionId && !run.sessionId) run.sessionId = stderrSignals.sessionId
        if (stderrSignals.warnings.length) run.warnings = stderrSignals.warnings
        if (agent.id === 'kimi' && !run.tokens && run.sessionId) {
          const reported = readKimiRunUsage(run.startedAt, run.sessionId)
          if (reported) run.tokens = reported
        }
        if (agent.id === 'workbuddy' && !run.tokens && run.sessionId) {
          const reported = readCodeBuddyRunUsage(run.startedAt, run.sessionId)
          if (reported) run.tokens = reported
        }
        const stdout = cleanText(run.output)
        const stderr = cleanText(run.stderr)
        if (code === 0) {
          if (!stdout && stderr) run.output = stderr
          run.stderr = stderr
          run.output = cleanText(run.output)
        } else {
          run.output = [stdout, stderr ? '[stderr]\n' + stderr : ''].filter(Boolean).join('\n\n')
          run.stderr = stderr
        }
        const authRequired = /Authentication required|please (?:use |run )?\/login|请先登录|需要登录/i.test(stdout + '\n' + stderr)
        if (authRequired && agent.definition.requiresLogin && run.status === 'running') {
          run.output = cleanText(run.output) || stderr
          run.error = 'needs a one-time login' + (agent.loginCommand
            ? ': run `' + agent.loginCommand + '` in a terminal, type /login, finish the browser authorization once, then retry'
            : '')
          finish('error', run.error)
          return
        }
        if (agent.definition.verifyCost && run.status === 'running') {
          await verifyOpencodeCost(run, agent)
        }
        if (run.status === 'running') {
          if (run.truncated) run.output += '\n…[output truncated]\n'
          finish(code === 0 ? 'done' : 'error', code === 0 ? null : ('exit ' + (code === null ? String(signal) : String(code))))
        } else if (run.status === 'timeout' || run.status === 'cancelled') {
          finish(run.status, run.error)
        } else {
          finish('done', null)
        }
        if (code !== 0 && run.status === 'error' && !run.error) run.error = 'exit ' + String(code)
      })

      if (agent.input === 'stdin' && child.stdin) {
        try {
          child.stdin.write(text)
          child.stdin.end()
        } catch (error) {
          /* ignore */
        }
      }

      entry.timer = setTimeout(() => {
        if (run.finishedAt) return
        run.status = 'timeout'
        run.error = 'timed out after ' + timeoutMs + 'ms'
        killTree(child)
        setTimeout(() => finish('timeout', run.error), 1500)
      }, timeoutMs)
    })
  }

  /**
   * Run a script through a hand agent with mechanical framing.
   *
   * The hand is never asked to reason about the work — only to run one command
   * and paste what came out. A refusal is detected and retried once with a
   * tighter prompt, and the winner is the non-refusal (or the longer output).
   */
  async scriptRun(options) {
    const input = options && typeof options === 'object' ? options : {}
    const interpreter = String(input.interpreter || 'python')
    const materialised = materialiseScript({
      script: input.script,
      code: input.code,
      interpreter,
      dir: join(this.dataDir, 'scripts'),
    })
    const command = scriptCommand(interpreter, materialised.path)
    const timeoutMs = clampInt(input.timeoutMs, MIN_TIMEOUT_MS, MAX_TIMEOUT_MS, this.timeoutMs)

    if (input.dry) {
      return {
        dry: true,
        script: materialised.path,
        created: materialised.created,
        command,
        prompt: frameScriptPrompt({
          command, scriptPath: materialised.path, interpreter, note: input.note,
        }),
      }
    }

    const agent = this.pickHandAgent(input.agent)
    if (!agent) throw new Error('no hand agent available; use action "list" to see what was detected')

    const send = async (tight) => {
      const prompt = frameScriptPrompt({
        command, scriptPath: materialised.path, interpreter, note: input.note, tight,
      })
      const run = await this.start(agent.id, prompt, {
        cwd: input.cwd || dirname(materialised.path),
        timeoutMs,
        thread: input.thread,
      })
      const settled = await this.waitFor(run, timeoutMs)
      const refused = looksRefused(settled.output)
        || (looksRefused(settled.stderr) && !settled.output)
      return { run: settled, prompt, refused, tight }
    }

    let attempt = await send(false)
    let retried = false
    if (attempt.refused && !input.noRetry) {
      retried = true
      const second = await send(true)
      if (!second.refused
        || cleanText(second.run.output).length > cleanText(attempt.run.output).length) {
        attempt = second
      }
    }

    return {
      ok: attempt.run.status === 'done' && !attempt.refused,
      agent,
      script: materialised.path,
      created: materialised.created,
      command,
      run: attempt.run,
      refused: attempt.refused,
      retried,
      tight: attempt.tight,
    }
  }

  /** The cheapest usable hand: an explicit id wins, else the first configured hand. */
  pickHandAgent(preferred) {
    const usable = this.agents.filter((agent) => agent.available)
    const wanted = String(preferred || '')
    if (wanted) {
      const exact = usable.find((agent) => agent.id === wanted)
      if (exact) return exact
    }
    const handIds = Array.isArray(this.roles && this.roles.hands) ? this.roles.hands : []
    return usable.find((agent) => handIds.indexOf(agent.id) >= 0) || usable[0]
  }

  cancel(runId) {
    const entry = this.active.get(runId)
    const run = (entry && entry.run) || this.runs.find((candidate) => candidate.id === runId)
    if (!run || run.status !== 'running') return false
    run.status = 'cancelled'
    run.error = run.error || 'cancelled by operator'
    if (entry) {
      if (entry.timer) clearTimeout(entry.timer)
      entry.timer = null
      killTree(entry.child)
      // The close handler normally finishes the run. If the child tree refuses
      // to die, the run still leaves 'running' so the slot is not leaked.
      setTimeout(() => {
        if (run.finishedAt) return
        run.finishedAt = Date.now()
        this.active.delete(runId)
        this.commitRun(run)
      }, 5000)
      return true
    }
    run.finishedAt = Date.now()
    this.commitRun(run)
    return true
  }

  waitFor(run, extraMs) {
    if (run.finishedAt) return Promise.resolve(run)
    return new Promise((resolve) => {
      const started = Date.now()
      const poll = () => {
        if (run.finishedAt) return resolve(run)
        if (extraMs && Date.now() - started > extraMs) return resolve(run)
        setTimeout(poll, 250)
      }
      poll()
    })
  }

  /**
   * One-click pipeline: brain plans → orchestrator extracts [EXECUTE] steps →
   * hands execute them one by one → optional brain review.
   */
  async pipeline(goal, options) {
    const text = String(goal || '').trim()
    if (!text) throw new Error('pipeline goal must be a non-empty string')
    const opts = options && typeof options === 'object' ? options : {}
    const timeoutMs = clampInt(opts.timeoutMs, MIN_TIMEOUT_MS, MAX_TIMEOUT_MS, this.timeoutMs)
    const maxSteps = clampInt(opts.maxSteps, 1, 8, 3)
    const pipelineId = opts.id ? 'pipeline:' + String(opts.id) : 'pipeline:' + randomUUID()
    const startedAt = Date.now()
    let totalCost = 0
    const planOnly = opts.planOnly === true
    const providedPlanText = typeof opts.planText === 'string' ? opts.planText.trim() : ''
    const noMerge = opts.noMerge === true
    const isCancelled = () => {
      const entry = this.pipelines.get(String((opts && opts.id) || ''))
      return Boolean(entry && entry.cancelRequested)
    }
    const baseCwd = typeof opts.cwd === 'string' && opts.cwd ? opts.cwd : process.cwd()
    const requestedMode = String(opts.worktree || this.config.worktree || 'auto')
    const worktreeMode = ['off', 'auto', 'always'].indexOf(requestedMode) >= 0 ? requestedMode : 'auto'
    const worktree = { mode: worktreeMode, repoRoot: '', isolation: false, used: false, reason: '' }
    let isolationPossible = false
    if (worktreeMode !== 'off') {
      const top = await gitCommand(baseCwd, ['rev-parse', '--show-toplevel'])
      if (top.code === 0 && top.output.trim()) {
        worktree.repoRoot = top.output.trim().split(/\r?\n/).filter(Boolean).pop()
        const head = await gitCommand(worktree.repoRoot, ['rev-parse', '--verify', 'HEAD'])
        const status = await gitCommand(worktree.repoRoot, ['status', '--porcelain'])
        if (head.code !== 0) worktree.reason = 'repository has no commits'
        else if (status.code !== 0 || status.output.trim()) worktree.reason = 'working tree is dirty (commit or stash first)'
        else {
          isolationPossible = true
          worktree.isolation = true
        }
      } else {
        worktree.reason = 'not a git repository'
      }
    } else {
      worktree.reason = 'disabled'
    }
    let repoBaseHead = ''
    if (worktree.repoRoot) {
      const head = await gitCommand(worktree.repoRoot, ['rev-parse', 'HEAD'])
      if (head.code === 0 && head.output.trim()) repoBaseHead = head.output.trim().split(/\r?\n/)[0]
    }

    const brain = opts.agent ? this.findAgent(String(opts.agent)) : this.defaultAgentFor('brain')
    if (!brain) throw new Error('no brain agent configured (set config.roles.brain)')
    if (!brain.available) throw new Error('brain agent "' + brain.id + '" is unavailable: ' + (brain.note || ''))
    const requestedHand = opts.hand ? this.findAgent(String(opts.hand)) : null
    const defaultHand = requestedHand && requestedHand.available ? requestedHand : this.defaultAgentFor('hand')
    if (!defaultHand) throw new Error('no hands agent configured (set config.roles.hands)')

    const reviewSetting = String(opts.planReview || this.config.planReview || 'auto')
    const planReviewMode = ['auto', 'off', 'always'].indexOf(reviewSetting) >= 0 ? reviewSetting : 'auto'
    const criticRequested = opts.critic ? this.findAgent(String(opts.critic)) : null
    const critic = (criticRequested && criticRequested.available && criticRequested.id !== brain.id ? criticRequested : null)
      || this.roles.brain
        .map((id) => this.findAgent(id))
        .find((agent) => agent && agent.available && agent.id !== brain.id)
      || null

    let boardTask = null
    try {
      boardTask = this.board.add({
        title: 'Pipeline: ' + text.slice(0, 90),
        owner: 'pipeline',
        status: 'doing',
        notes: 'brain=' + brain.id + ' hand=' + (requestedHand ? requestedHand.id : 'auto'),
      })
    } catch (error) {
      boardTask = null
    }

    const budgetLeft = () => {
      if (Date.now() - startedAt > this.taskMaxMs) return 'time budget exceeded (' + Math.round(this.taskMaxMs / 1000) + 's)'
      if (totalCost > this.taskBudgetUsd) return 'cost budget exceeded ($' + this.taskBudgetUsd.toFixed(2) + ')'
      return ''
    }
    const finishBoard = (status, note) => {
      if (!boardTask) return null
      try {
        return this.board.update(boardTask.id, { status, notes: note })
      } catch (error) {
        return null
      }
    }
    const cancelledResult = (stage, extra) => {
      const task = finishBoard('blocked', 'cancelled during ' + stage)
      return Object.assign({
        ok: false,
        cancelled: true,
        goal: text,
        brain: { id: brain.id, name: brain.name },
        hand: { id: defaultHand.id, name: defaultHand.name },
        plan: '',
        steps: [],
        executions: [],
        planReview: null,
        diffReview: null,
        review: null,
        boardTask: task,
        error: 'pipeline cancelled during ' + stage,
        elapsedMs: Date.now() - startedAt,
        totalCost,
      }, extra || {})
    }

    let planned = null
    let planText = ''
    if (providedPlanText) {
      planText = providedPlanText
      planned = {
        id: 'provided-plan',
        agentId: brain.id,
        agentName: brain.name,
        status: 'done',
        output: providedPlanText,
        cost: null,
        tokens: null,
        prompt: '(approved plan)',
        startedAt: Date.now(),
        finishedAt: Date.now(),
        cwd: baseCwd,
      }
    } else {
      const planRun = await this.start(brain.id, composeThinkPrompt(text, this.memoryContext(baseCwd, text)), { timeoutMs, thread: pipelineId + ':brain', cwd: baseCwd, json: true })
      if (isCancelled()) {
        this.cancel(planRun.id)
        return cancelledResult('planning')
      }
      planned = await this.waitFor(planRun, timeoutMs)
      if (isCancelled()) {
        return cancelledResult('planning', { brainRun: this.runView(planned) })
      }
      planText = cleanText(planned.output)
      if (typeof planned.cost === 'number') totalCost += planned.cost
      if (planned.status !== 'done') {
        const task = finishBoard('blocked', 'planning failed: ' + (planned.error || planned.status))
        return {
          ok: false,
          goal: text,
          brain: { id: brain.id, name: brain.name },
          hand: { id: defaultHand.id, name: defaultHand.name },
          plan: planText,
          planSource: 'failed',
          steps: [],
          review: null,
          boardTask: task,
          error: 'brain planning failed: ' + (planned.error || planned.status),
          brainRun: this.runView(planned),
          elapsedMs: Date.now() - startedAt,
          totalCost,
        }
      }
    }

    let parsed = parsePlan(planText, maxSteps)
    let selected = parsed.steps
    let planFinalText = planText
    if (!selected.length && !budgetLeft()) {
      const repairRun = await this.start(brain.id, composePlanRepairPrompt(text, planText, 'no executable steps could be parsed'), {
        timeoutMs,
        thread: pipelineId + ':brain',
        cwd: baseCwd,
        json: true,
      })
      const repaired = await this.waitFor(repairRun, timeoutMs)
      if (typeof repaired.cost === 'number') totalCost += repaired.cost
      if (repaired.status === 'done') {
        const repairedText = cleanText(repaired.output)
        const repairedPlan = parsePlan(repairedText, maxSteps)
        if (repairedPlan.steps.length) {
          parsed = repairedPlan
          selected = repairedPlan.steps
          planFinalText = repairedText
        }
      }
    }
    if (!selected.length) {
      const task = finishBoard('blocked', 'no executable steps in plan (' + parsed.source + ')')
      return {
        ok: false,
        goal: text,
        brain: { id: brain.id, name: brain.name },
        hand: { id: defaultHand.id, name: defaultHand.name },
        plan: planText,
        planSource: parsed.source,
        steps: [],
        review: null,
        boardTask: task,
        error: 'no executable steps in the brain plan',
        brainRun: this.runView(planned),
        elapsedMs: Date.now() - startedAt,
        totalCost,
      }
    }

    let planReview = null
    const shouldReview = planReviewMode !== 'off' && critic && selected.length > 0
      && (planReviewMode === 'always'
        || selected.length >= 2
        || selected.some((step) => step.risk === 'medium' || step.risk === 'high')
        || parsed.source !== 'json')
    if (shouldReview && !budgetLeft()) {
      try {
        const criticRun = await this.start(critic.id, composeCriticPrompt(text, planFinalText), {
          timeoutMs,
          thread: pipelineId + ':critic',
          cwd: baseCwd,
        })
        const criticFinal = await this.waitFor(criticRun, timeoutMs)
        if (typeof criticFinal.cost === 'number') totalCost += criticFinal.cost
        const critiqueText = cleanText(criticFinal.output)
        const critique = normalizeCritique(extractJsonObject(critiqueText))
        const blockers = critique.issues.filter((issue) => issue.severity === 'blocker').length
        const majors = critique.issues.filter((issue) => issue.severity === 'major').length
        const needsRevision = criticFinal.status === 'done'
          && (critique.verdict !== 'accept' || blockers > 0 || majors > 0)
        let revised = false
        let revisionCost = 0
        if (needsRevision && !budgetLeft()) {
          const reviseRun = await this.start(brain.id, composeReviserPrompt(text, planFinalText, critiqueText), {
            timeoutMs,
            thread: pipelineId + ':brain',
            cwd: baseCwd,
            json: true,
          })
          const reviseFinal = await this.waitFor(reviseRun, timeoutMs)
          if (typeof reviseFinal.cost === 'number') {
            totalCost += reviseFinal.cost
            revisionCost = reviseFinal.cost
          }
          if (reviseFinal.status === 'done') {
            const revisedText = cleanText(reviseFinal.output)
            const revisedPlan = parsePlan(revisedText, maxSteps)
            if (revisedPlan.steps.length) {
              parsed = revisedPlan
              selected = revisedPlan.steps
              planFinalText = revisedText
              revised = true
            }
          }
        }
        planReview = {
          enabled: true,
          mode: planReviewMode,
          critic: { id: critic.id, name: critic.name },
          verdict: critique.verdict,
          confidence: critique.confidence,
          issues: critique.issues,
          blockers,
          majors,
          revised,
          criticStatus: criticFinal.status,
          critique: critiqueText.slice(0, 6000),
          cost: Number(criticFinal.cost || 0) + revisionCost,
          blocked: false,
          reason: '',
        }

        // P0-2: unresolved blocker/major must not silently proceed.
        let unresolved = ''
        if (!revised && (blockers > 0 || majors > 0)) {
          unresolved = 'critic found blocker/major issues but the plan was not revised'
        } else if (revised && (blockers > 0 || majors > 0) && this.planReviewRounds > 1) {
          if (!budgetLeft()) {
            const recheckRun = await this.start(critic.id, composeCriticPrompt(text, planFinalText), {
              timeoutMs,
              thread: pipelineId + ':critic2',
              cwd: baseCwd,
            })
            const recheckFinal = await this.waitFor(recheckRun, timeoutMs)
            if (typeof recheckFinal.cost === 'number') totalCost += recheckFinal.cost
            const recheckText = cleanText(recheckFinal.output)
            const recheck = normalizeCritique(extractJsonObject(recheckText))
            const recheckBlockers = recheck.issues.filter((issue) => issue.severity === 'blocker').length
            const recheckMajors = recheck.issues.filter((issue) => issue.severity === 'major').length
            planReview.recheck = {
              verdict: recheck.verdict,
              confidence: recheck.confidence,
              issues: recheck.issues,
              blockers: recheckBlockers,
              majors: recheckMajors,
            }
            planReview.cost += Number(recheckFinal.cost || 0)
            if (recheckFinal.status !== 'done') {
              unresolved = 'post-revision critic failed: ' + (recheckFinal.error || recheckFinal.status)
            } else if (recheck.verdict === 'reject' || recheckBlockers > 0 || recheckMajors > 0) {
              unresolved = 'post-revision critic still finds blocker/major issues'
            }
          } else {
            unresolved = 'budget exhausted before post-revision critic recheck'
          }
        }
        if (unresolved) {
          planReview.blocked = true
          planReview.reason = unresolved
        }
      } catch (error) {
        planReview = {
          enabled: false,
          mode: planReviewMode,
          error: String((error && error.message) || error),
        }
      }
    }

    if (isCancelled()) {
      return cancelledResult('plan review', { plan: planFinalText, planReview })
    }

    if (planReview && planReview.blocked) {
      const task = finishBoard('blocked', 'plan review blocked: ' + planReview.reason)
      return {
        ok: false,
        goal: text,
        brain: { id: brain.id, name: brain.name },
        hand: { id: defaultHand.id, name: defaultHand.name },
        plan: planFinalText,
        planDraft: planText,
        planGoal: parsed.goal,
        planSource: parsed.source,
        steps: [],
        executions: [],
        planReview,
        review: null,
        boardTask: task,
        error: 'plan review blocked execution: ' + planReview.reason,
        brainRun: this.runView(planned),
        elapsedMs: Date.now() - startedAt,
        totalCost,
      }
    }

    if (planOnly) {
      const task = finishBoard('blocked', 'plan ready, awaiting approval')
      return {
        ok: true,
        planOnly: true,
        cancelled: false,
        goal: text,
        brain: { id: brain.id, name: brain.name },
        hand: { id: defaultHand.id, name: defaultHand.name },
        plan: planFinalText,
        planDraft: planText,
        planGoal: parsed.goal,
        planSource: parsed.source,
        planReview,
        diffReview: null,
        steps: [],
        executions: [],
        review: null,
        boardTask: task,
        brainRun: this.runView(planned),
        elapsedMs: Date.now() - startedAt,
        totalCost,
      }
    }

    const states = new Map()
    for (const step of selected) {
      states.set(step.id, {
        status: 'pending',
        run: null,
        attempts: 0,
        agentId: '',
        verification: { status: 'unverified', detail: '' },
        worktree: null,
        error: null,
        startedAt: 0,
        finishedAt: 0,
      })
    }

    const executeStep = async (step, workspace) => {
      const state = states.get(step.id)
      state.status = 'running'
      state.startedAt = Date.now()
      const roots = workspace ? [baseCwd, worktree.repoRoot].filter(Boolean) : []
      const rewrite = (value) => (workspace ? roots.reduce((current, root) => rewriteWorkspace(current, root, workspace.cwd), value) : value)
      const effective = workspace
        ? {
            ...step,
            text: rewrite(step.text),
            verify: {
              ...step.verify,
              path: rewrite(step.verify.path),
              command: rewrite(step.verify.command),
            },
          }
        : step
      const goalText = rewrite(text)
      const workCwd = workspace ? workspace.cwd : baseCwd
      let agent = routeStepAgent(this, step)
      if (!agent) {
        state.status = 'failed'
        state.error = 'no executor agent available'
        state.finishedAt = Date.now()
        return
      }
      let modelOverride = ''
      let attempt = 0
      let switched = false
      let lastRun = null
      let lastError = null
      let lastVerification = { status: 'unverified', detail: '' }
      const hardCap = 2 + this.retryTransient
      while (attempt < hardCap) {
        attempt += 1
        if (isCancelled()) {
          state.status = 'cancelled'
          state.error = 'pipeline cancelled'
          state.finishedAt = Date.now()
          return
        }
        if (budgetLeft()) {
          state.status = 'blocked'
          state.error = budgetLeft()
          break
        }
        const retryHint = lastVerification.status === 'failed'
          ? '\n\n上一次执行未通过验收：' + lastVerification.detail + '\n请修正后重新执行。'
          : ''
        const task = '整体目标：' + goalText + '\n\n本次要执行的步骤：' + effective.text + retryHint
        const run = await this.start(agent.id, composeHandPrompt(this.board, task, agent.name, this.memoryContext(workCwd, text + ' ' + effective.text)), {
          timeoutMs,
          thread: pipelineId + ':' + step.id,
          model: modelOverride || undefined,
          cwd: workCwd,
        })
        const final = await this.waitFor(run, timeoutMs)
        lastRun = final
        if (final.status === 'cancelled' || isCancelled()) {
          state.status = 'cancelled'
          state.error = 'pipeline cancelled'
          state.finishedAt = Date.now()
          return
        }
        if (typeof final.cost === 'number') totalCost += final.cost
        if (this.stepTokenLimit > 0 && final.tokens) {
          const used = Number(final.tokens.input || 0) + Number(final.tokens.output || 0)
          if (used > this.stepTokenLimit) {
            lastError = 'step token budget exceeded (' + used + ' > ' + this.stepTokenLimit + ')'
            break
          }
        }
        if (final.status === 'done') {
          const verification = await verifyPlanStep(this, effective, workCwd)
          lastVerification = verification
          if (verification.status === 'error') {
            lastError = 'verification infrastructure error: ' + verification.detail
            break
          }
          if (verification.status !== 'failed') {
            state.status = 'done'
            state.run = this.runView(final)
            state.agentId = agent.id
            state.attempts = attempt
            state.verification = verification
            state.finishedAt = Date.now()
            return
          }
          lastError = 'verification failed: ' + verification.detail
          if (attempt >= hardCap) break
          continue
        }
        const failure = classifyFailure(final)
        lastError = '[' + failure.kind + '] ' + (final.error || final.status)
        if (failure.kind === 'auth' || failure.kind === 'denied') break
        if (failure.rotate && agent.id === 'opencode' && attempt < hardCap) {
          const nextModel = await this.nextFreeModel(modelOverride || agent.model)
          if (nextModel) {
            modelOverride = nextModel
            continue
          }
        }
        if (failure.retryable && this.retryTransient > 0 && attempt <= this.retryTransient) continue
        if (!switched) {
          const alternate = this.agents.find((candidate) => candidate.available
            && candidate.id !== agent.id
            && (candidate.id === 'opencode' || candidate.id === 'workbuddy'))
          if (alternate) {
            agent = alternate
            modelOverride = ''
            switched = true
            continue
          }
        }
        break
      }
      state.status = state.status === 'running' ? 'failed' : state.status
      state.agentId = agent.id
      state.attempts = attempt
      state.run = lastRun ? this.runView(lastRun) : null
      state.verification = lastVerification
      state.error = lastError || 'step failed'
      state.finishedAt = Date.now()
    }

    const finalizeWorktreeBatch = async (items, mergeAfter = true) => {
      for (const item of items) {
        const state = states.get(item.step.id)
        const wt = state.worktree
        if (!wt) continue
        if (state.status !== 'done') {
          wt.error = 'step not done; worktree kept for inspection'
          continue
        }
        const status = await gitCommand(wt.path, ['status', '--porcelain'])
        if (status.code !== 0) {
          wt.error = 'git status failed in worktree'
          continue
        }
        if (!status.output.trim()) {
          wt.merged = true
          wt.noChanges = true
          await gitCommand(worktree.repoRoot, ['worktree', 'remove', '--force', wt.path])
          await gitCommand(worktree.repoRoot, ['branch', '-D', wt.branch])
          wt.cleaned = true
          continue
        }
        const add = await gitCommand(wt.path, ['add', '-A'])
        if (add.code !== 0) {
          wt.error = 'git add failed: ' + add.output.slice(0, 300)
          continue
        }
        const commit = await gitCommand(wt.path, ['commit', '-m', 'agent-hub: ' + item.step.id + ' ' + String(item.step.text).slice(0, 50)])
        if (commit.code !== 0) {
          wt.error = 'git commit failed: ' + commit.output.slice(0, 300)
          continue
        }
        const rev = await gitCommand(wt.path, ['rev-parse', 'HEAD'])
        wt.commit = rev.output.trim()
        if (!mergeAfter) {
          wt.kept = true
          wt.merged = false
          wt.error = 'kept for approval (no-merge mode)'
          continue
        }
        const merge = await gitCommand(worktree.repoRoot, ['merge', '--no-ff', wt.branch, '-m', 'agent-hub: merge ' + item.step.id])
        if (merge.code !== 0) {
          await gitCommand(worktree.repoRoot, ['merge', '--abort'])
          wt.error = 'merge conflict: ' + merge.output.slice(0, 600)
          continue
        }
        wt.merged = true
        await gitCommand(worktree.repoRoot, ['worktree', 'remove', '--force', wt.path])
        await gitCommand(worktree.repoRoot, ['branch', '-D', wt.branch])
        wt.cleaned = true
      }
      try {
        const parent = join(this.dataDir, 'worktrees', pipelineId.split(':').pop().slice(0, 8))
        if (readdirSync(parent).length === 0) rmdirSync(parent)
      } catch (error) { /* parent may still hold kept worktrees */ }
    }

    while (true) {
      const pendingSteps = selected.filter((step) => states.get(step.id).status === 'pending')
      const running = selected.some((step) => states.get(step.id).status === 'running')
      if (!pendingSteps.length && !running) break
      if (isCancelled()) {
        for (const step of pendingSteps) {
          const state = states.get(step.id)
          state.status = 'cancelled'
          state.error = 'pipeline cancelled'
        }
        break
      }
      if (budgetLeft()) {
        for (const step of pendingSteps) {
          const state = states.get(step.id)
          state.status = 'blocked'
          state.error = budgetLeft()
        }
        break
      }
      if (running) {
        await new Promise((resolve) => setTimeout(resolve, 200))
        continue
      }
      const ready = pendingSteps.filter((step) => step.dependsOn.every((dependency) => {
        const dependencyState = states.get(dependency)
        return dependencyState && dependencyState.status === 'done'
      }))
      if (!ready.length) {
        for (const step of pendingSteps) {
          const state = states.get(step.id)
          state.status = 'skipped'
          state.error = 'dependency not satisfied'
        }
        break
      }
      const chosen = []
      for (const step of ready) {
        if (chosen.length >= this.maxParallel) break
        const agent = routeStepAgent(this, step)
        if (!isolationPossible && agent && chosen.some((item) => item.agentId === agent.id)) continue
        chosen.push({ step, agentId: agent ? agent.id : '' })
      }
      if (!chosen.length) chosen.push({ step: ready[0], agentId: '' })

      let batchWorktrees = null
      if (isolationPossible && (chosen.length > 1 || noMerge)) {
        batchWorktrees = new Map()
        let failed = ''
        const shortId = pipelineId.split(':').pop().slice(0, 8)
        for (const item of chosen) {
          const step = item.step
          const branch = 'agenthub/' + shortId + '/' + step.id + '-' + randomUUID().slice(0, 6)
          const path = join(this.dataDir, 'worktrees', shortId, step.id + '-' + randomUUID().slice(0, 6))
          try { mkdirSync(dirname(path), { recursive: true }) } catch (error) { /* ignore */ }
          const added = await gitCommand(worktree.repoRoot, ['worktree', 'add', '-b', branch, path, 'HEAD'])
          if (added.code !== 0) {
            failed = added.output || 'git worktree add failed'
            break
          }
          states.get(step.id).worktree = {
            branch,
            path,
            cwd: path,
            repoRoot: worktree.repoRoot,
            merged: false,
            commit: '',
            cleaned: false,
            error: '',
          }
          batchWorktrees.set(step.id, states.get(step.id).worktree)
        }
        if (failed) {
          for (const [stepId, wt] of batchWorktrees) {
            await gitCommand(worktree.repoRoot, ['worktree', 'remove', '--force', wt.path])
            await gitCommand(worktree.repoRoot, ['branch', '-D', wt.branch])
            states.get(stepId).worktree = null
          }
          batchWorktrees = null
          worktree.reason = worktree.reason || ('worktree add failed: ' + failed.slice(0, 200))
        } else {
          worktree.used = true
        }
      }
      await Promise.all(chosen.map((item) => executeStep(item.step, batchWorktrees ? batchWorktrees.get(item.step.id) : null)))
      if (batchWorktrees) await finalizeWorktreeBatch(chosen, !noMerge)
    }

    const results = selected.map((step) => {
      const state = states.get(step.id)
      return {
        id: step.id,
        text: step.text,
        agentId: state.agentId || '',
        attempts: state.attempts,
        status: state.status,
        verification: state.verification,
        worktree: state.worktree ? { ...state.worktree } : null,
        error: state.error,
        run: state.run,
      }
    })

    const cancelled = isCancelled() || results.some((item) => item.status === 'cancelled' || (item.run && item.run.status === 'cancelled'))
    const mergeProblem = results.some((item) => item.worktree && item.status === 'done' && !item.worktree.merged && !item.worktree.kept)
    let ok = !cancelled && selected.length > 0 && selected.every((step) => states.get(step.id).status === 'done') && !mergeProblem

    let diffReview = null
    const diffMode = ['auto', 'off', 'always'].indexOf(String(opts.diffReview || this.diffReviewMode)) >= 0
      ? String(opts.diffReview || this.diffReviewMode)
      : 'off'
    const shouldReviewDiff = diffMode !== 'off' && critic && repoBaseHead
      && results.some((item) => item.status === 'done')
      && (diffMode === 'always' || results.length >= 2)
    if (shouldReviewDiff && !budgetLeft()) {
      try {
        const stat = await gitCommand(worktree.repoRoot, ['diff', '--stat', repoBaseHead, 'HEAD'])
        const diff = await gitCommand(worktree.repoRoot, ['diff', repoBaseHead, 'HEAD'])
        const diffText = (stat.output + '\n' + diff.output).slice(0, 16000)
        if (diffText.trim()) {
          const diffRun = await this.start(critic.id, composeDiffReviewPrompt(text, planFinalText, diffText), {
            timeoutMs,
            thread: pipelineId + ':diffreview',
            cwd: baseCwd,
          })
          const diffFinal = await this.waitFor(diffRun, timeoutMs)
          if (typeof diffFinal.cost === 'number') totalCost += diffFinal.cost
          const diffCritique = normalizeCritique(extractJsonObject(cleanText(diffFinal.output)))
          const diffBlockers = diffCritique.issues.filter((issue) => issue.severity === 'blocker').length
          const diffMajors = diffCritique.issues.filter((issue) => issue.severity === 'major').length
          diffReview = {
            critic: { id: critic.id, name: critic.name },
            verdict: diffCritique.verdict,
            confidence: diffCritique.confidence,
            issues: diffCritique.issues,
            blockers: diffBlockers,
            majors: diffMajors,
            diffStat: stat.output.slice(0, 2000),
            status: diffFinal.status,
            cost: Number(diffFinal.cost || 0),
          }
          if (this.diffReviewStrict && (diffBlockers > 0 || diffMajors > 0)) {
            ok = false
          }
        }
      } catch (error) {
        diffReview = { critic: { id: critic.id, name: critic.name }, error: String((error && error.message) || error) }
      }
    }

    let review = null
    if (opts.review && ok) {
      const reports = results.map((item, index) => 'STEP ' + (index + 1) + ' [' + item.status + ', agent=' + item.agentId
        + ', verify=' + item.verification.status + '] ' + item.text + '\n'
        + cleanText(item.run && item.run.output).slice(0, 3000)).join('\n\n')
      const reviewRun = await this.start(brain.id, composeReviewPrompt(text, planFinalText, reports), { timeoutMs, thread: pipelineId + ':brain' })
      const finalReview = await this.waitFor(reviewRun, timeoutMs)
      if (typeof finalReview.cost === 'number') totalCost += finalReview.cost
      review = finalReview.status === 'done' ? cleanText(finalReview.output) : null
    }

    const statusNote = [
      'brain=' + brain.id,
      'hand=' + (requestedHand ? requestedHand.id : 'auto'),
      'steps=' + results.length,
      'worktree=' + (worktree.used ? 'merged ' + results.filter((item) => item.worktree && item.worktree.merged).length : (worktree.isolation ? 'ready' : 'off')),
      planReview && planReview.enabled
        ? 'review=' + planReview.critic.name + '/' + planReview.verdict + '(' + planReview.issues.length + 'i,' + planReview.blockers + 'b' + (planReview.revised ? ',revised' : '') + ')'
        : 'review=off',
      'cost=$' + totalCost.toFixed(4),
      ...results.map((item) => item.id + ':' + item.status + '(' + item.attempts + 't/' + item.verification.status + ')'),
    ].join(' | ')
    const savedTask = finishBoard(cancelled ? 'blocked' : (ok ? 'done' : 'blocked'), cancelled ? 'cancelled | ' + statusNote : statusNote)

    const worktreeBranches = results.filter((item) => item.worktree)
    const worktreeSummary = {
      ...worktree,
      branches: worktreeBranches.length,
      merged: worktreeBranches.filter((item) => item.worktree.merged).length,
      kept: worktreeBranches.filter((item) => item.worktree.kept).length,
      failed: worktreeBranches.filter((item) => item.worktree.error && !item.worktree.kept).length,
    }

    return {
      ok,
      cancelled,
      goal: text,
      brain: { id: brain.id, name: brain.name },
      hand: { id: defaultHand.id, name: defaultHand.name },
      plan: planFinalText,
      planDraft: planText,
      planGoal: parsed.goal,
      planSource: parsed.source,
      planReview,
      diffReview,
      steps: results,
      executions: results,
      maxSteps,
      maxParallel: this.maxParallel,
      worktree: worktreeSummary,
      review,
      boardTask: savedTask,
      brainRun: this.runView(planned),
      elapsedMs: Date.now() - startedAt,
      totalCost,
    }
  }

  /** Start a pipeline in the background; poll pipelineStatus(id) for the result. */
  startPipeline(goal, options) {
    const id = randomUUID()
    const entry = {
      id,
      goal: String(goal || ''),
      owner: String((options && options.owner) || this.owner),
      status: 'running',
      cancelRequested: false,
      startedAt: Date.now(),
      finishedAt: null,
      result: null,
      error: null,
    }
    this.pipelines.set(id, entry)
    if (this.pipelines.size > 50) {
      const oldest = [...this.pipelines.keys()][0]
      this.pipelines.delete(oldest)
    }
    this.pipeline(goal, Object.assign({}, options, { id }))
      .then((result) => {
        entry.result = result
        if (!entry.cancelRequested) entry.status = 'done'
      })
      .catch((error) => {
        entry.error = String((error && error.message) || error)
        if (!entry.cancelRequested) entry.status = 'error'
      })
      .finally(() => {
        entry.finishedAt = Date.now()
      })
    return entry
  }

  /** Cancel a background pipeline and the runs belonging to it. */
  cancelPipeline(id) {
    const entry = this.pipelines.get(String(id || ''))
    if (!entry) return false
    entry.cancelRequested = true
    entry.status = 'cancelling'
    const prefix = 'pipeline:' + entry.id + ':'
    let cancelledRuns = 0
    for (const run of this.runs) {
      if (run.status === 'running' && String(run.thread || '').startsWith(prefix)) {
        if (this.cancel(run.id)) cancelledRuns += 1
      }
    }
    entry.status = 'cancelled'
    entry.finishedAt = Date.now()
    entry.cancelledRuns = cancelledRuns
    return true
  }

  pipelineStatus(id) {
    const entry = this.pipelines.get(String(id || ''))
    if (!entry) return null
    return {
      id: entry.id,
      goal: entry.goal,
      owner: entry.owner,
      status: entry.status,
      cancelled: Boolean(entry.cancelRequested),
      cancelledRuns: entry.cancelledRuns || 0,
      startedAt: entry.startedAt,
      finishedAt: entry.finishedAt,
      error: entry.error,
      result: entry.result,
    }
  }

  memoryContext(cwd, query, limit = 8) {
    const root = String(cwd || '').toLowerCase()
    const terms = String(query || '').toLowerCase().split(/[^a-z0-9\u4e00-\u9fa5_]+/).filter((term) => term.length >= 2)
    const scored = []
    for (const entry of this.memoryEntries) {
      if (entry.cwd && root && !root.startsWith(String(entry.cwd).toLowerCase())) continue
      const text = String(entry.text || '').toLowerCase()
      let score = entry.cwd && root.startsWith(String(entry.cwd).toLowerCase()) ? 2 : 0
      for (const term of terms) if (text.indexOf(term) >= 0) score += 3
      if (score > 0) scored.push({ entry, score: score + Math.min(5, Number(entry.hits || 0)) })
    }
    scored.sort((a, b) => b.score - a.score)
    const chosen = scored.slice(0, limit).map((item) => item.entry)
    for (const entry of chosen) {
      entry.hits = Number(entry.hits || 0) + 1
      entry.lastUsedAt = Date.now()
    }
    if (chosen.length) saveJsonState(this.memoryFile, { version: 1, entries: this.memoryEntries })
    return chosen.map((entry) => '- [' + (entry.kind || 'note') + '] ' + entry.text).join('\n')
  }

  memoryAdd(input) {
    const text = String((input && input.text) || '').trim()
    if (!text) throw new Error('memory text must be non-empty')
    const entry = {
      id: randomUUID(),
      text: text.slice(0, 4000),
      kind: String((input && input.kind) || 'note').slice(0, 40),
      tags: Array.isArray(input && input.tags) ? input.tags.map(String).slice(0, 12) : [],
      cwd: String((input && input.cwd) || '').slice(0, 500),
      createdAt: Date.now(),
      updatedAt: Date.now(),
      hits: 0,
      lastUsedAt: 0,
    }
    this.memoryEntries.unshift(entry)
    if (this.memoryEntries.length > 500) this.memoryEntries.length = 500
    saveJsonState(this.memoryFile, { version: 1, entries: this.memoryEntries })
    return entry
  }

  memoryList(cwd, limit = 30) {
    const root = String(cwd || '').toLowerCase()
    return this.memoryEntries
      .filter((entry) => !root || !entry.cwd || root.startsWith(String(entry.cwd).toLowerCase()))
      .slice(0, limit)
  }

  memoryRemove(id) {
    const before = this.memoryEntries.length
    this.memoryEntries = this.memoryEntries.filter((entry) => entry.id !== id)
    if (this.memoryEntries.length === before) return false
    saveJsonState(this.memoryFile, { version: 1, entries: this.memoryEntries })
    return true
  }

  /* ------------------------------------------------------------------ */
  /* V2: missions / memory / skills / evals                              */
  /* ------------------------------------------------------------------ */

  saveMissions() {
    this.missionsState = { version: 1, missions: this.missions }
    saveJsonState(this.missionsFile, this.missionsState)
  }

  missionLog(mission, type, message) {
    mission.events = mission.events || []
    mission.events.push({ at: Date.now(), type, message: String(message || '').slice(0, 1000) })
    if (mission.events.length > 200) mission.events = mission.events.slice(-200)
    mission.updatedAt = Date.now()
  }

  missionView(mission) {
    return {
      id: mission.id,
      goal: mission.goal,
      cwd: mission.cwd,
      status: mission.status,
      autonomy: mission.autonomy,
      trigger: mission.trigger,
      stage: mission.stage || '',
      planApproved: Boolean(mission.planApproved),
      plan: mission.plan || '',
      planReview: mission.planReview || null,
      diffReview: mission.diffReview || null,
      steps: (mission.steps || []).map((step) => ({
        id: step.id, text: step.text, status: step.status, agentId: step.agentId,
        verification: step.verification, worktree: step.worktree || null,
      })),
      branches: mission.branches || [],
      mergedCommits: mission.mergedCommits || [],
      createdAt: mission.createdAt,
      updatedAt: mission.updatedAt,
      startedAt: mission.startedAt || null,
      finishedAt: mission.finishedAt || null,
      nextAt: mission.nextAt || null,
      lastError: mission.lastError || '',
      events: (mission.events || []).slice(-30),
    }
  }

  findMission(id) {
    return this.missions.find((mission) => mission.id === String(id || '')) || null
  }

  missionCreate(input) {
    const goal = String((input && input.goal) || '').trim()
    if (!goal) throw new Error('mission goal must be non-empty')
    const mode = String((input && input.autonomy) || this.config.autonomy || 'supervised')
    const autonomy = AUTONOMY_LEVELS.indexOf(mode) >= 0 ? mode : 'supervised'
    const triggerInput = (input && input.trigger) || { type: 'manual' }
    const triggerType = ['manual', 'once', 'interval'].indexOf(String(triggerInput.type)) >= 0 ? String(triggerInput.type) : 'manual'
    const everyMinutes = clampInt(triggerInput.everyMinutes, 1, 10080, 60)
    const now = Date.now()
    const mission = {
      id: randomUUID(),
      goal,
      cwd: String((input && input.cwd) || process.cwd()),
      autonomy,
      trigger: { type: triggerType, everyMinutes, nextAt: triggerType === 'manual' ? 0 : now },
      status: 'pending',
      stage: '',
      plan: '',
      planApproved: false,
      planReview: null,
      diffReview: null,
      steps: [],
      branches: [],
      mergedCommits: [],
      createdAt: now,
      updatedAt: now,
      startedAt: 0,
      finishedAt: 0,
      nextAt: triggerType === 'manual' ? 0 : now,
      lastError: '',
      events: [],
    }
    this.missionLog(mission, 'created', 'autonomy=' + autonomy + ' trigger=' + triggerType)
    this.missions.unshift(mission)
    if (this.missions.length > 100) this.missions.length = 100
    this.saveMissions()
    return mission
  }

  async missionRun(id) {
    const mission = this.findMission(id)
    if (!mission) throw new Error('unknown mission: ' + id)
    if (mission.status === 'running') return this.missionView(mission)
    mission.status = 'running'
    mission.startedAt = Date.now()
    mission.finishedAt = 0
    mission.lastError = ''
    this.missionLog(mission, 'run-start', 'autonomy=' + mission.autonomy)
    this.saveMissions()
    const needPlan = !mission.planApproved && (mission.autonomy === 'suggest' || mission.autonomy === 'supervised')
    try {
      if (needPlan) {
        const result = await this.pipeline(mission.goal, {
          cwd: mission.cwd,
          planOnly: true,
          planReview: 'auto',
          worktree: 'auto',
          diffReview: 'off',
        })
        mission.plan = result.plan || ''
        mission.planReview = result.planReview || null
        mission.stage = 'plan'
        if (result.ok) {
          mission.status = 'awaiting_approval'
          this.missionLog(mission, 'awaiting-approval', 'plan ready; approve to execute')
        } else {
          mission.status = 'failed'
          mission.lastError = result.error || 'planning failed'
          this.missionLog(mission, 'failed', mission.lastError)
        }
        this.saveMissions()
        return this.missionView(mission)
      }

      const noMerge = mission.autonomy === 'pr-only'
      const result = await this.pipeline(mission.goal, {
        cwd: mission.cwd,
        planText: mission.planApproved && mission.plan ? mission.plan : undefined,
        planReview: mission.planApproved ? 'off' : 'auto',
        worktree: noMerge ? 'always' : 'auto',
        noMerge,
        diffReview: mission.autonomy === 'auto' || mission.autonomy === 'supervised' ? 'auto' : 'off',
      })
      mission.plan = result.plan || mission.plan
      mission.planReview = result.planReview || mission.planReview
      mission.diffReview = result.diffReview || null
      mission.steps = result.steps || []
      mission.branches = (result.steps || [])
        .filter((step) => step.worktree && step.worktree.branch)
        .map((step) => ({
          repoRoot: step.worktree.repoRoot,
          branch: step.worktree.branch,
          path: step.worktree.path,
          stepId: step.id,
          merged: Boolean(step.worktree.merged),
          commit: step.worktree.commit || '',
        }))
      if (!result.ok) {
        mission.status = 'failed'
        mission.lastError = result.error || (result.cancelled ? 'cancelled' : 'pipeline failed')
        mission.finishedAt = Date.now()
        this.missionLog(mission, 'failed', mission.lastError)
      } else if (noMerge && mission.branches.length === 0) {
        mission.status = 'failed'
        mission.lastError = 'pr-only requires a clean git repo so steps run in an isolated worktree; no branch was created'
        mission.finishedAt = Date.now()
        this.missionLog(mission, 'failed', mission.lastError)
      } else if (noMerge) {
        mission.status = 'awaiting_merge'
        mission.stage = 'merge'
        this.missionLog(mission, 'awaiting-merge', mission.branches.length + ' branch(es) ready; approve to merge')
      } else {
        mission.status = 'done'
        mission.finishedAt = Date.now()
        mission.mergedCommits = mission.branches.map((branch) => branch.commit).filter(Boolean)
        this.missionLog(mission, 'done', 'pipeline ok')
        if (this.config.autoMemory !== false) {
          this.memoryAdd({
            text: 'Mission completed: ' + mission.goal.slice(0, 500),
            kind: 'mission-outcome',
            cwd: mission.cwd,
            tags: ['mission'],
          })
        }
        if (this.config.autoSkill !== false && mission.plan) {
          this.skillSave({ name: mission.goal.slice(0, 60), goal: mission.goal, plan: mission.plan, cwd: mission.cwd })
        }
      }
      mission.nextAt = this.nextMissionTime(mission)
    } catch (error) {
      mission.status = 'failed'
      mission.lastError = String((error && error.message) || error)
      mission.finishedAt = Date.now()
      this.missionLog(mission, 'failed', mission.lastError)
      mission.nextAt = this.nextMissionTime(mission)
    }
    this.saveMissions()
    return this.missionView(mission)
  }

  nextMissionTime(mission) {
    if (!mission.trigger || mission.trigger.type !== 'interval') return 0
    return Date.now() + clampInt(mission.trigger.everyMinutes, 1, 10080, 60) * 60_000
  }

  async missionApprove(id, note) {
    const mission = this.findMission(id)
    if (!mission) throw new Error('unknown mission: ' + id)
    if (mission.status === 'awaiting_approval') {
      mission.planApproved = true
      mission.stage = ''
      mission.status = 'pending'
      this.missionLog(mission, 'approved', String(note || 'plan approved'))
      this.saveMissions()
      return this.missionRun(mission.id)
    }
    if (mission.status === 'awaiting_merge') {
      const merged = await this.mergeMissionBranches(mission)
      mission.status = merged.ok ? 'done' : 'failed'
      mission.lastError = merged.error || ''
      mission.mergedCommits = merged.commits
      mission.finishedAt = Date.now()
      this.missionLog(mission, merged.ok ? 'merged' : 'merge-failed', merged.ok ? 'branches merged' : merged.error)
      this.saveMissions()
      return this.missionView(mission)
    }
    throw new Error('mission ' + id + ' is not awaiting approval (status=' + mission.status + ')')
  }

  async mergeMissionBranches(mission) {
    const commits = []
    const errors = []
    for (const branch of mission.branches || []) {
      if (branch.merged) continue
      const merge = await gitCommand(branch.repoRoot, ['merge', '--no-ff', branch.branch, '-m', 'agent-hub: mission ' + mission.id.slice(0, 8) + ' step ' + branch.stepId])
      if (merge.code !== 0) {
        await gitCommand(branch.repoRoot, ['merge', '--abort'])
        errors.push('merge conflict on ' + branch.branch)
        continue
      }
      const rev = await gitCommand(branch.repoRoot, ['rev-parse', 'HEAD'])
      commits.push(rev.output.trim())
      branch.merged = true
      if (branch.path) await gitCommand(branch.repoRoot, ['worktree', 'remove', '--force', branch.path])
      if (branch.branch) await gitCommand(branch.repoRoot, ['branch', '-D', branch.branch])
    }
    mission.mergedCommits = (mission.mergedCommits || []).concat(commits)
    if (errors.length) return { ok: false, commits: mission.mergedCommits, error: errors.join('; ') }
    return { ok: true, commits: mission.mergedCommits, error: '' }
  }

  async missionRollback(id) {
    const mission = this.findMission(id)
    if (!mission) throw new Error('unknown mission: ' + id)
    if (!mission.mergedCommits || !mission.mergedCommits.length) throw new Error('mission has no merged commits to roll back')
    const repoRoot = mission.branches && mission.branches[0] ? mission.branches[0].repoRoot : mission.cwd
    const reverted = []
    for (const commit of mission.mergedCommits.slice().reverse()) {
      const parents = await gitCommand(repoRoot, ['rev-list', '--parents', '-n', '1', commit])
      const parentCount = parents.output.trim() ? parents.output.trim().split(/\s+/).length - 1 : 0
      const revert = parentCount > 1
        ? await gitCommand(repoRoot, ['revert', '-m', '1', '--no-edit', commit])
        : await gitCommand(repoRoot, ['revert', '--no-edit', commit])
      if (revert.code !== 0) {
        await gitCommand(repoRoot, ['revert', '--abort'])
        throw new Error('rollback failed at ' + commit + ': ' + revert.output.slice(0, 300))
      }
      reverted.push(commit)
    }
    mission.status = 'rolled-back'
    mission.updatedAt = Date.now()
    mission.rollbackCommits = (mission.rollbackCommits || []).concat(reverted)
    this.missionLog(mission, 'rolled-back', reverted.join(', '))
    this.saveMissions()
    return this.missionView(mission)
  }

  missionCancel(id) {
    const mission = this.findMission(id)
    if (!mission) return false
    mission.status = 'cancelled'
    mission.finishedAt = Date.now()
    this.missionLog(mission, 'cancelled', 'cancelled by user')
    this.saveMissions()
    return true
  }

  async missionResume(id) {
    const mission = this.findMission(id)
    if (!mission) throw new Error('unknown mission: ' + id)
    mission.status = 'pending'
    this.missionLog(mission, 'resumed', 'resuming after interruption')
    this.saveMissions()
    return this.missionRun(mission.id)
  }

  tickMissions() {
    if (this.disposed) return
    const now = Date.now()
    for (const mission of this.missions) {
      if (mission.status !== 'pending') continue
      if (!mission.trigger || !mission.nextAt) continue
      if (mission.trigger.type !== 'interval' && mission.trigger.type !== 'once') continue
      if (mission.nextAt > now) continue
      this.missionRun(mission.id).catch(() => {})
    }
  }

  skillSave(input) {
    const plan = String((input && input.plan) || '').trim()
    if (!plan) throw new Error('skill plan must be non-empty')
    const skill = {
      id: randomUUID(),
      name: String((input && input.name) || 'skill').slice(0, 120),
      goal: String((input && input.goal) || '').slice(0, 1000),
      plan,
      cwd: String((input && input.cwd) || '').slice(0, 500),
      uses: 0,
      createdAt: Date.now(),
      lastUsedAt: 0,
    }
    this.skills.unshift(skill)
    if (this.skills.length > 200) this.skills.length = 200
    saveJsonState(this.skillsFile, { version: 1, skills: this.skills })
    return skill
  }

  skillFind(idOrName) {
    const key = String(idOrName || '')
    return this.skills.find((skill) => skill.id === key || skill.name === key) || null
  }

  async skillRun(idOrName, options) {
    const skill = this.skillFind(idOrName)
    if (!skill) throw new Error('unknown skill: ' + idOrName)
    const opts = options || {}
    const mission = this.missionCreate({
      goal: opts.goal || skill.goal || skill.name,
      cwd: opts.cwd || skill.cwd || process.cwd(),
      autonomy: opts.autonomy || 'supervised',
      trigger: { type: 'manual' },
    })
    mission.plan = skill.plan
    mission.planApproved = true
    skill.uses = Number(skill.uses || 0) + 1
    skill.lastUsedAt = Date.now()
    saveJsonState(this.skillsFile, { version: 1, skills: this.skills })
    this.missionLog(mission, 'skill', 'from skill ' + skill.name)
    this.saveMissions()
    return this.missionRun(mission.id)
  }

  evalRun(suiteName, options) {
    const suites = this.evalsState.suites || {}
    const suite = suites[suiteName]
    if (!suite) throw new Error('unknown eval suite: ' + suiteName)
    const opts = options || {}
    const tasks = (suite.tasks || []).slice(0, clampInt(opts.limit, 1, 100, 10))
    const runId = randomUUID()
    const promise = (async () => {
      const results = []
      for (const task of tasks) {
        const startedAt = Date.now()
        let ok = false
        let error = ''
        let cost = 0
        let elapsedMs = 0
        try {
          const result = await this.pipeline(task.goal, {
            cwd: task.cwd || suite.cwd || process.cwd(),
            planReview: 'off',
            worktree: 'off',
            diffReview: 'off',
            maxSteps: task.maxSteps || 2,
          })
          ok = Boolean(result.ok)
          cost = Number(result.totalCost || 0)
          elapsedMs = Number(result.elapsedMs || Date.now() - startedAt)
          error = result.error || ''
        } catch (err) {
          error = String((err && err.message) || err)
          elapsedMs = Date.now() - startedAt
        }
        results.push({ task: task.goal, ok, cost, elapsedMs, error })
      }
      const passed = results.filter((item) => item.ok).length
      const summary = {
        runId,
        suite: suiteName,
        at: Date.now(),
        tasks: results.length,
        passed,
        failed: results.length - passed,
        passRate: results.length ? passed / results.length : 0,
        totalCost: results.reduce((sum, item) => sum + item.cost, 0),
        totalMs: results.reduce((sum, item) => sum + item.elapsedMs, 0),
        results,
      }
      this.evalResults.results.unshift(summary)
      if (this.evalResults.results.length > 50) this.evalResults.results.length = 50
      saveJsonState(this.evalResultsFile, this.evalResults)
      return summary
    })()
    return { runId, promise }
  }

  evalSummary() {
    return this.evalResults.results.slice(0, 10)
  }

  /** Cached models.dev catalog (authoritative pricing metadata). */
  async catalog(force) {
    const now = Date.now()
    if (!force && this.catalogCache && now - this.catalogCache.at < 6 * 3600 * 1000) return this.catalogCache.data
    try {
      if (typeof fetch !== 'function') throw new Error('fetch unavailable')
      const response = await fetch('https://models.dev/api.json', { signal: AbortSignal.timeout(15000) })
      if (!response.ok) throw new Error('HTTP ' + response.status)
      const data = await response.json()
      this.catalogCache = { at: now, data }
      this.catalogSource = 'models.dev'
      return data
    } catch (error) {
      this.catalogSource = this.catalogCache ? 'models.dev (cached)' : 'name heuristic (catalog unavailable: ' + String((error && error.message) || error) + ')'
      return this.catalogCache ? this.catalogCache.data : null
    }
  }

  /** Persist a model choice and apply it immediately. Empty value restores the default. */
  setModel(agentId, model) {
    const agent = this.findAgent(agentId)
    if (!agent) throw new Error('unknown agent: ' + agentId)
    if (agent.modelEditable === false) {
      throw new Error('model for "' + agentId + '" is read-only (managed by the agent itself); configure it in its own config instead')
    }
    const value = typeof model === 'string' ? model.trim() : ''
    if (value) this.modelOverrides[agentId] = value
    else delete this.modelOverrides[agentId]
    saveModelOverrides(this.modelsFile, this.modelOverrides)
    agent.model = value || agent.defaultModel || ''
    this.modelCache.clear()
    return agent.model
  }

  /** List one agent's models with authoritative free/paid pricing. */
  async listModels(agentId, options) {
    const agent = this.findAgent(agentId || 'opencode')
    if (!agent) throw new Error('unknown agent: ' + agentId)
    const opts = options && typeof options === 'object' ? options : {}
    const cacheKey = agent.id + ':' + (opts.freeOnly ? 'free' : 'all')
    const cached = this.modelCache.get(cacheKey)
    if (!opts.refresh && cached && Date.now() - cached.at < 10 * 60 * 1000) return cached.data
    let ids = agent.modelOptions && agent.modelOptions.length ? agent.modelOptions.slice() : []
    let staleList = false
    if (!ids.length && agent.available && (agent.id === 'opencode' || agent.definition.modelsCommand)) {
      const modelsArgv = agent.definition.modelsCommand || ['models']
      for (let attempt = 0; attempt < 2 && !ids.length; attempt += 1) {
        const output = await captureCommand(agent.executable, modelsArgv, 25_000)
        ids = cleanText(output).split(/\r?\n/).map((line) => line.trim())
          .filter((line) => /^[a-z0-9_.-]+\/\S+$/i.test(line))
        if (!ids.length && attempt === 0) await sleep(700)
      }
      if (ids.length) {
        this.modelLists[agent.id] = { at: Date.now(), ids: ids.slice() }
        saveModelLists(this.modelListsFile, this.modelLists)
      } else {
        const lastKnown = this.modelLists[agent.id]
        if (lastKnown && Array.isArray(lastKnown.ids) && lastKnown.ids.length) {
          ids = lastKnown.ids.slice()
          staleList = true
        }
      }
    }
    if (!ids.length && agent.id === 'ollama') {
      const output = await captureCommand(agent.executable, ['list'], 20_000)
      const lines = cleanText(output).split(/\r?\n/).slice(1)
      for (const line of lines) {
        const name = line.split(/\s+/)[0]
        if (name && name !== 'NAME') ids.push('ollama/' + name)
      }
    }
    if (agent.model && ids.indexOf(agent.model) < 0) ids.push(agent.model)
    const catalog = await this.catalog(Boolean(opts.refresh))
    const models = ids.map((id) => {
      const slash = id.indexOf('/')
      const provider = slash > 0 ? id.slice(0, slash) : ''
      const hashIndex = id.indexOf('#')
      const baseId = hashIndex > 0 ? id.slice(0, hashIndex) : id
      const variant = hashIndex > 0 ? id.slice(hashIndex + 1) : ''
      const modelId = baseId.slice(baseId.indexOf('/') + 1)
      const meta = catalog && catalog[provider] && catalog[provider].models ? catalog[provider].models[modelId] : null
      const cost = meta && meta.cost ? meta.cost : null
      const free = cost
        ? Number(cost.input || 0) === 0 && Number(cost.output || 0) === 0 && Number(cost.cache_read || 0) === 0
        : /-free$/i.test(modelId)
      const efforts = []
      if (meta && Array.isArray(meta.reasoning_options)) {
        for (const option of meta.reasoning_options) {
          if (option && Array.isArray(option.values)) efforts.push(...option.values)
        }
      }
      const supportsMax = efforts.indexOf('max') >= 0 || efforts.indexOf('xhigh') >= 0
      const selectedEffort = variant || (supportsMax ? (efforts.indexOf('max') >= 0 ? 'max' : 'xhigh') : '')
      return {
        id: baseId,
        value: selectedEffort ? baseId + '#' + selectedEffort : baseId,
        name: meta ? meta.name : modelId,
        provider,
        model: modelId,
        free,
        cost,
        reasoning: meta ? Boolean(meta.reasoning) : null,
        efforts,
        context: meta && meta.limit ? meta.limit.context : null,
      }
    })
    const filtered = opts.freeOnly ? models.filter((model) => model.free) : models
    const seenValues = new Set()
    const unique = []
    for (const model of filtered) {
      if (seenValues.has(model.value)) continue
      seenValues.add(model.value)
      unique.push(model)
    }
    const result = {
      agent: agent.id,
      configuredModel: agent.model || '',
      models: unique,
      total: unique.length,
      freeCount: unique.filter((model) => model.free).length,
      quotaCount: unique.filter((model) => !model.free && !model.cost).length,
      stale: staleList,
      source: this.catalogSource || 'name heuristic',
    }
    this.modelCache.set(cacheKey, { at: Date.now(), data: result })
    return result
  }

  /** Pick a different free OpenCode model for rate-limit rotation. */
  async nextFreeModel(current) {
    const fallback = [
      'opencode/glm-5.3-flash-free#max',
      'opencode/deepseek-v4.1-flash-free#max',
      'opencode/minimax-m3.1-flash-free#max',
    ]
    let values = []
    try {
      const result = await this.listModels('opencode', { freeOnly: true })
      values = result.models.map((model) => model.value).filter(Boolean)
    } catch (error) {
      values = []
    }
    const pool = values.length ? values : fallback
    return pool.find((value) => value !== current) || pool[0] || ''
  }

  /** Aggregate usage from each agent's own records (plus this plugin run cache). */
  async usage(options) {
    const opts = options && typeof options === 'object' ? options : {}
    const days = clampInt(opts.days, 1, 365, 1)
    const cacheKey = 'usage:' + days
    if (!opts.refresh) {
      const cached = this.modelCache.get(cacheKey)
      if (cached && Date.now() - cached.at < 60 * 1000) return cached.data
    }
    const startDate = new Date()
    startDate.setHours(0, 0, 0, 0)
    const start = startDate.getTime() - (days - 1) * 86400000
    // Codex/CodeBuddy store sessions by UTC date, so scan a couple of extra day
    // directories; per-record timestamps still enforce the exact range.
    const dateKeys = dateKeysInRange(days + 2)
    const agents = []
    const errors = []
    const totals = emptyUsage()
    let costTotal = 0

    const addAgent = (entry) => {
      addUsage(totals, { calls: entry.calls, input: entry.tokens.input, cached: entry.tokens.cached, output: entry.tokens.output, reasoning: entry.tokens.reasoning })
      if (typeof entry.cost === 'number') costTotal += entry.cost
      agents.push(entry)
    }

    const opencode = this.findAgent('opencode')
    if (opencode && opencode.available) {
      try {
        const output = await captureCommand(opencode.executable, ['stats', '--json', '--days', String(days), '--models', '--cost', '--full'], 60_000)
        const brace = output.indexOf('{')
        const data = JSON.parse(output.slice(brace))
        const tokens = data.tokens || {}
        addAgent({
          id: 'opencode',
          name: opencode.name,
          source: 'opencode stats',
          quota: this.quotaOf(opencode),
          calls: Number(data.prompts || data.sessions || 0),
          steps: Number(data.steps || 0),
          tokens: {
            input: Number(tokens.input || 0),
            output: Number(tokens.output || 0),
            reasoning: Number(tokens.reasoning || 0),
            cached: Number((tokens.cache && tokens.cache.read) || 0),
          },
          cost: Number(data.cost || 0),
          models: (data.models || []).map((item) => ({
            id: (item.model && ((item.model.providerID ? item.model.providerID + '/' : '') + item.model.id
              + (item.model.variant ? '#' + item.model.variant : ''))) || 'unknown',
            calls: Number(item.steps || 0),
            cost: Number(item.cost || 0),
            tokens: {
              input: Number((item.tokens && item.tokens.input) || 0),
              output: Number((item.tokens && item.tokens.output) || 0),
              reasoning: Number((item.tokens && item.tokens.reasoning) || 0),
            },
          })),
        })
      } catch (error) {
        errors.push('opencode: ' + String((error && error.message) || error))
      }
    }

    const codex = this.findAgent('codex')
    if (codex) {
      const usage = scanCodexUsage(start, dateKeys)
      if (usage.calls > 0) {
        addAgent({
          id: 'codex',
          name: codex.name,
          source: 'codex session logs',
          quota: this.quotaOf(codex),
          calls: usage.calls,
          tokens: { input: usage.input, output: usage.output, reasoning: usage.reasoning, cached: usage.cached },
          cost: null,
          models: codex.model ? [{ id: codex.model, calls: usage.calls }] : [],
        })
      }
    }

    const kimi = this.findAgent('kimi')
    if (kimi) {
      const usage = scanKimiUsage(start)
      if (usage.calls > 0) {
        addAgent({
          id: 'kimi',
          name: kimi.name,
          source: 'kimi wire logs',
          quota: this.quotaOf(kimi),
          calls: usage.calls,
          tokens: { input: usage.input, output: usage.output, reasoning: usage.reasoning, cached: usage.cached },
          cost: null,
          models: kimi.model ? [{ id: kimi.model, calls: usage.calls }] : [],
        })
      }
    }

    const workbuddy = this.findAgent('workbuddy')
    if (workbuddy) {
      const scanned = scanCodeBuddyUsage(start, dateKeys)
      if (scanned.usage.calls > 0) {
        addAgent({
          id: 'workbuddy',
          name: workbuddy.name,
          source: 'codebuddy logs',
          quota: this.quotaOf(workbuddy),
          calls: scanned.usage.calls,
          tokens: {
            input: scanned.usage.input,
            output: scanned.usage.output,
            reasoning: scanned.usage.reasoning,
            cached: scanned.usage.cached,
          },
          cost: null,
          models: scanned.models,
        })
      }
    }

    const pluginRuns = { calls: 0, tokens: 0, cost: 0 }
    const byAgent = new Map()
    for (const run of this.runs) {
      if (run.startedAt < start) continue
      pluginRuns.calls += 1
      const tokens = run.tokens || {}
      pluginRuns.tokens += Number(tokens.input || 0) + Number(tokens.output || 0)
      if (typeof run.cost === 'number') pluginRuns.cost += run.cost
      const key = run.agentId
      const bucket = byAgent.get(key) || { calls: 0, tokens: 0, cost: 0, input: 0, output: 0 }
      bucket.calls += 1
      bucket.tokens += Number(tokens.input || 0) + Number(tokens.output || 0)
      bucket.input += Number(tokens.input || 0)
      bucket.output += Number(tokens.output || 0)
      if (typeof run.cost === 'number') bucket.cost += run.cost
      byAgent.set(key, bucket)
    }
    for (const [agentId, bucket] of byAgent) {
      if (agents.some((agent) => agent.id === agentId)) continue
      const agent = this.findAgent(agentId)
      if (!agent) continue
      addAgent({
        id: agentId,
        name: agent.name,
        source: 'plugin run cache',
        quota: this.quotaOf(agent),
        calls: bucket.calls,
        tokens: { input: bucket.input, output: bucket.output, reasoning: 0, cached: 0 },
        cost: bucket.cost,
        models: agent.model ? [{ id: agent.model, calls: bucket.calls }] : [],
      })
    }

    totals.cost = costTotal
    const result = {
      ok: true,
      days,
      from: start,
      to: Date.now(),
      agents,
      totals,
      pluginRuns,
      errors,
    }
    this.modelCache.set(cacheKey, { at: Date.now(), data: result })
    return result
  }

  probe(agentId) {
    const agent = this.findAgent(agentId)
    if (!agent || !agent.available) return Promise.resolve(null)
    const versionArgv = agent.script ? [agent.script, '--version'] : ['--version']
    return new Promise((resolve) => {
      let child
      try {
        child = spawn(agent.executable, versionArgv, {
          windowsHide: true,
          shell: agent.shell === true || agent.definition.shell === true,
          stdio: ['ignore', 'pipe', 'pipe'],
        })
      } catch (error) {
        resolve(null)
        return
      }
      let output = ''
      const timer = setTimeout(() => killTree(child), 6000)
      const done = () => {
        clearTimeout(timer)
        const lines = cleanText(output).split(/\r?\n/).filter(Boolean)
        const versionLine = lines.find((line) => /\d+\.\d+(\.\d+)?/.test(line) && !/warning/i.test(line)) || lines[0] || ''
        const match = versionLine.match(/v?\d+\.\d+(?:\.\d+)?[\w.-]*/)
        agent.version = (match ? match[0] : versionLine).slice(0, 120)
        resolve(agent.version)
      }
      if (child.stdout) child.stdout.on('data', (chunk) => { output += String(chunk) })
      if (child.stderr) child.stderr.on('data', (chunk) => { output += String(chunk) })
      child.on('error', () => { clearTimeout(timer); resolve(null) })
      child.on('close', done)
    })
  }

  dispose() {
    this.disposed = true
    if (this.missionTimer) clearInterval(this.missionTimer)
    for (const entry of this.active.values()) {
      if (entry.timer) clearTimeout(entry.timer)
      killTree(entry.child)
    }
    this.active.clear()
  }
}

/* ------------------------------------------------------------------ */
/* prompt composition for handoff                                      */
/* ------------------------------------------------------------------ */

function boardContext(board) {
  const items = board.list()
  if (items.length === 0) return 'The shared task board is empty.'
  const lines = items.map((item) => {
    const owner = item.owner ? ' @' + item.owner : ''
    return '- [' + item.status + '] ' + item.title + owner + (item.notes ? ' — ' + item.notes : '')
  })
  return 'Shared task board (' + board.file + '):\n' + lines.join('\n')
}

function composeDelegation(board, task, agentName) {
  return [
    'You are ' + agentName + ', one agent in a multi-agent setup on this Windows computer.',
    'Another agent (DeepSeek Harness) is handing you the task below. Work it directly and finish it in this one reply.',
    '',
    'TASK:',
    task,
    '',
    boardContext(board),
    '',
    'Rules:',
    '- Do the work yourself now; do not ask follow-up questions unless the task is impossible.',
    '- Reply with a concise report of what you did, what you changed, and what remains.',
    '- If you changed the shared task board, say which items you added or completed.',
  ].join('\n')
}

/** Prompt for the "brain" agents: produce ONE structured JSON plan (no prose). */
function composeThinkPrompt(question, memoryText) {
  return [
    'You are the BRAIN in a multi-agent setup. DeepSeek Harness is the orchestrator/body: it will carry out your plan using cheap executor agents (hands) and it handles preflight checks, verification, reporting and task-board updates itself.',
    'Your job here is thinking only: analyse, decide, and output a machine-readable plan. Do not call tools.',
    '',
    'QUESTION:',
    question,
    '',
    ...(memoryText ? ['PROJECT MEMORY (durable notes from previous runs — respect them):', memoryText, ''] : []),
    'Respond with ONLY one JSON object (no prose, no markdown fences) shaped exactly like:',
    '{"goal":"<one line>","steps":[{"id":"s1","action":"<self-contained instruction for the executor>","agent":"auto","dependsOn":[],"risk":"low","verify":{"type":"fileExists|fileContains|command|none","path":"<absolute path>","text":"<expected content>","command":"<shell command>","shell":"powershell|cmd|bash","expectExit":0}}]}',
    'Rules:',
    '- Max 6 steps. Each "action" must be self-contained: the executor has no chat history.',
    '- "agent" is "auto" unless one specific hand is clearly better (opencode for code/file edits, workbuddy for docs/format/batch).',
    '- "dependsOn" lists step ids that must finish first; independent steps may run in parallel.',
    '- Use a cheap objective "verify" only when it is clearly checkable (file exists/contains, command exit code); otherwise "none".',
    '- Do NOT include steps that only check, verify, report or update the board — the orchestrator does those.',
  ].join('\n')
}

/**
 * Prompt for the independent critic (Mode A plan review).
 * The critic must find concrete, evidence-backed problems — agreement is a failure unless justified.
 */
function composeCriticPrompt(goalText, planText) {
  return [
    'You are an independent CRITIC in a multi-agent setup. Another brain drafted the plan below; your job is to find concrete problems before execution — do NOT rewrite the plan.',
    '',
    'GOAL:',
    goalText,
    '',
    'DRAFT PLAN (JSON):',
    planText,
    '',
    'Review against this rubric:',
    '- Completeness: does every step the goal needs exist? Any missing prerequisite or final artifact?',
    '- Isolation: is each action self-contained (the executor has no chat history)? Any step that cannot be executed as written?',
    '- Dependencies/order: wrong or missing dependsOn between steps?',
    '- Verification: are the verify checks objective, precise and actually checking the goal (not just "file exists")? If verify.shell is missing on Windows, assume PowerShell.',
    '- Risks/edge cases: destructive operations, path mistakes, permissions, destructive retries, over-broad scope.',
    '- Redundancy: steps that only check/report/update the board (orchestrator does those) or duplicate work.',
    '',
    'Rules:',
    '- Agreement is a failure unless you can justify it with a concrete reason.',
    '- Only raise material issues; no style nitpicks.',
    '- Cite the step id in each issue; max 6 issues.',
    '',
    'Respond with ONLY one JSON object (no prose, no markdown fences):',
    '{"verdict":"accept|revise|reject","confidence":0.0,"issues":[{"severity":"blocker|major|minor","claim":"<specific problem>","evidence":"<why / which step / what would fail>","fix":"<concrete change>"}]}',
  ].join('\n')
}

/** Prompt for the original author: revise the plan using the critic's issues. */
function composeReviserPrompt(goalText, planText, critiqueText) {
  return [
    'You are the ORIGINAL AUTHOR of the plan below. An independent critic reviewed it. Revise the plan only where the critique is correct; keep what is already good.',
    '',
    'GOAL:',
    goalText,
    '',
    'YOUR DRAFT:',
    planText,
    '',
    'CRITIQUE:',
    critiqueText,
    '',
    'Respond with ONLY the final JSON plan in exactly the same schema as before (no prose, no markdown fences):',
    '{"goal":"<one line>","steps":[{"id":"s1","action":"<self-contained instruction>","agent":"auto","dependsOn":[],"risk":"low","verify":{"type":"fileExists|fileContains|command|none","path":"<absolute path>","text":"<expected content>","command":"<shell command>","shell":"powershell|cmd|bash","expectExit":0}}]}',
    'Rules: max 6 steps; keep valid dependencies; do not add check/report/board steps; fix real blockers first.',
  ].join('\n')
}

/** Normalize a critic JSON response into a stable shape. */
function normalizeCritique(value) {
  const source = value && typeof value === 'object' ? value : {}
  const severities = ['blocker', 'major', 'minor']
  const issues = Array.isArray(source.issues)
    ? source.issues.map((issue) => {
        const item = issue && typeof issue === 'object' ? issue : {}
        return {
          severity: severities.indexOf(String(item.severity)) >= 0 ? String(item.severity) : 'minor',
          claim: String(item.claim || item.problem || '').trim(),
          evidence: String(item.evidence || '').trim(),
          fix: String(item.fix || item.suggestion || '').trim(),
        }
      }).filter((issue) => issue.claim).slice(0, 8)
    : []
  const verdicts = ['accept', 'revise', 'reject']
  const verdict = verdicts.indexOf(String(source.verdict)) >= 0 ? String(source.verdict) : (issues.length ? 'revise' : 'accept')
  const confidence = Number.isFinite(Number(source.confidence)) ? Math.max(0, Math.min(1, Number(source.confidence))) : 0.5
  return { verdict, confidence, issues }
}

/** Prompt for repairing unparseable/no-step plan output. */
function composePlanRepairPrompt(goalText, badOutput, reason) {
  return [
    'Your previous answer could not be used as an executable plan.',
    'Reason: ' + reason,
    '',
    'GOAL:',
    goalText,
    '',
    'YOUR PREVIOUS ANSWER:',
    String(badOutput || '').slice(0, 6000),
    '',
    'Respond with ONLY one valid JSON object in the required plan schema (no prose, no markdown fences):',
    '{"goal":"<one line>","steps":[{"id":"s1","action":"<self-contained instruction>","agent":"auto","dependsOn":[],"risk":"low","verify":{"type":"fileExists|fileContains|command|none","path":"<absolute path>","text":"<expected content>","command":"<shell command>","shell":"powershell|cmd|bash","expectExit":0}}]}',
    'Rules: at least one step; max 6 steps; no check/report/board-only steps.',
  ].join('\n')
}

/** Prompt for reviewing the actual diff produced by execution (Mode B). */
function composeDiffReviewPrompt(goalText, planText, diffText) {
  return [
    'You are an independent CODE REVIEWER in a multi-agent setup. Another agent executed a plan; review the actual diff below (not the plan text).',
    '',
    'GOAL:',
    goalText,
    '',
    'PLAN (for reference):',
    String(planText || '').slice(0, 3000),
    '',
    'DIFF:',
    String(diffText || '').slice(0, 14000),
    '',
    'Look for: correctness bugs, missed requirements, unintended file changes, weakening tests/verification, security problems, leftover debug code.',
    'Only raise material issues with evidence; no style nitpicks. Cite file/line.',
    '',
    'Respond with ONLY one JSON object (no prose, no fences):',
    '{"verdict":"accept|revise|reject","confidence":0.0,"issues":[{"severity":"blocker|major|minor","claim":"<problem>","evidence":"<file:line / why it fails>","fix":"<concrete fix>"}]}',
  ].join('\n')
}

/** Prompt for the "hands" agents: execute a concrete task, report the result. */
function composeHandPrompt(board, task, agentName, memoryText) {
  return [
    'You are ' + agentName + ', the HANDS/executor in a multi-agent setup. DeepSeek Harness is the orchestrator: it planned the work and wants you to carry this task out.',
    'Complete the task directly in this one reply. Do the work; do not ask questions unless the task is impossible.',
    '',
    'TASK:',
    task,
    '',
    ...(memoryText ? ['PROJECT MEMORY (respect these constraints):', memoryText, ''] : []),
    boardContext(board),
    '',
    'Report: what you did, the concrete result (commands run, files changed, values), and anything unfinished.',
  ].join('\n')
}

/** Prompt for the brain's final review of executed steps. */
function composeReviewPrompt(goal, plan, executionSummaries) {
  return [
    'You are the BRAIN reviewing work just executed by the hands (cheap executor agents) under your plan.',
    'Original goal:',
    goal,
    '',
    'Your plan:',
    plan.slice(0, 6000),
    '',
    'Execution reports:',
    executionSummaries.slice(0, 12000),
    '',
    'Answer concisely:',
    '1) Verdict: done / partially done / failed.',
    '2) Anything missing or wrong that still needs work (bullets, only if real).',
    '3) One-line acceptance note.',
  ].join('\n')
}

/** Extract the first balanced JSON object from model output (fences tolerated). */
function extractJsonObject(text) {
  const value = String(text || '')
  const fenced = value.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const candidates = fenced ? [fenced[1], value] : [value]
  for (const candidate of candidates) {
    const start = candidate.indexOf('{')
    if (start < 0) continue
    let depth = 0
    let inString = false
    let escaped = false
    for (let index = start; index < candidate.length; index += 1) {
      const char = candidate[index]
      if (inString) {
        if (escaped) escaped = false
        else if (char === '\\') escaped = true
        else if (char === '"') inString = false
        continue
      }
      if (char === '"') { inString = true; continue }
      if (char === '{') depth += 1
      else if (char === '}') {
        depth -= 1
        if (depth === 0) {
          try {
            const parsed = JSON.parse(candidate.slice(start, index + 1))
            if (parsed && typeof parsed === 'object') return parsed
          } catch (error) { /* keep scanning */ }
        }
      }
    }
  }
  return null
}

function normalizePlanVerify(verify) {
  const source = verify && typeof verify === 'object' ? verify : {}
  const type = ['fileExists', 'fileContains', 'command'].indexOf(String(source.type)) >= 0 ? String(source.type) : 'none'
  const shell = ['powershell', 'cmd', 'bash'].indexOf(String(source.shell)) >= 0 ? String(source.shell) : ''
  return {
    type,
    path: source.path ? String(source.path) : '',
    text: source.text ? String(source.text) : '',
    command: source.command ? String(source.command) : '',
    shell,
    expectExit: Number.isFinite(Number(source.expectExit)) ? Number(source.expectExit) : 0,
  }
}

function isOrchestrationStep(text) {
  return /^\s*(?:检查|确认|校验|验证|报告|汇报|更新任务板|更新看板|check|verify|confirm|report|read\s*back|inspect|update\s+(?:task\s+)?board)\b/i.test(String(text || ''))
}

/** Parse a brain plan: structured JSON first, text/[EXECUTE] fallback; dedupe + slim. */
function parsePlan(text, maxSteps) {
  const value = String(text || '')
  const parsed = extractJsonObject(value)
  let goal = ''
  let steps = []
  let source = 'text'
  if (parsed && Array.isArray(parsed.steps)) {
    goal = String(parsed.goal || '')
    steps = parsed.steps.map((step, index) => {
      const action = String((step && (step.action || step.text)) || '').trim()
      if (!action) return null
      return {
        id: String((step && step.id) || 's' + (index + 1)),
        text: action,
        agent: String((step && step.agent) || 'auto'),
        dependsOn: Array.isArray(step && step.dependsOn) ? step.dependsOn.map(String) : [],
        risk: String((step && step.risk) || 'low'),
        verify: normalizePlanVerify(step && step.verify),
        fallback: false,
      }
    }).filter(Boolean)
    if (steps.length) source = 'json'
  }
  if (!steps.length) {
    const extracted = extractExecutableSteps(value)
    steps = extracted.steps.map((action, index) => ({
      id: 's' + (index + 1),
      text: action,
      agent: 'auto',
      dependsOn: [],
      risk: 'low',
      verify: { type: 'none', path: '', text: '', command: '', expectExit: 0 },
      fallback: true,
    }))
    source = 'text-' + extracted.source
  }
  const unique = []
  const seen = new Set()
  for (const step of steps) {
    if (isOrchestrationStep(step.text)) continue
    const key = step.text.toLowerCase().replace(/\s+/g, ' ').trim()
    if (!key || seen.has(key)) continue
    seen.add(key)
    unique.push(step)
  }
  const limited = unique.slice(0, maxSteps)
  const idMap = new Map()
  limited.forEach((step, index) => {
    const nextId = 's' + (index + 1)
    idMap.set(step.id, nextId)
    step.id = nextId
  })
  for (const step of limited) {
    step.dependsOn = step.dependsOn
      .map((dependency) => idMap.get(dependency) || dependency)
      .filter((dependency) => dependency !== step.id && limited.some((candidate) => candidate.id === dependency))
  }
  return { goal, steps: limited, source }
}

/** Locate a git executable (PATH first, then common bundled installs). */
function gitExecutable() {
  const candidates = [
    which('git'),
    join(localAppData(), 'Programs', 'WorkBuddy', 'resources', 'vendor', 'PortableGit', 'cmd', 'git.exe'),
    join(process.env.ProgramFiles || 'C:\\Program Files', 'Git', 'cmd', 'git.exe'),
    join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Git', 'cmd', 'git.exe'),
  ]
  for (const candidate of candidates) {
    if (candidate && existsSync(candidate)) return candidate
  }
  return ''
}

function runCommandCapture(executable, argv, cwd, timeoutMs) {
  return new Promise((resolve) => {
    let child
    try {
      child = spawn(executable, argv, { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (error) {
      resolve({ code: -1, output: '' })
      return
    }
    let output = ''
    const timer = setTimeout(() => killTree(child), timeoutMs)
    const done = (code) => {
      clearTimeout(timer)
      resolve({ code: typeof code === 'number' ? code : -1, output: cleanText(output).slice(0, 20000) })
    }
    if (child.stdout) child.stdout.on('data', (chunk) => { if (output.length < 100000) output += String(chunk) })
    if (child.stderr) child.stderr.on('data', (chunk) => { if (output.length < 100000) output += String(chunk) })
    child.on('error', () => done(-1))
    child.on('close', (code) => done(code))
  })
}

function gitCommand(cwd, args, timeoutMs) {
  const git = gitExecutable()
  if (!git) return Promise.resolve({ code: -1, output: 'git executable not found' })
  return runCommandCapture(git, ['-c', 'user.name=Agent Hub', '-c', 'user.email=agenthub@local', '-C', cwd, ...args], cwd, timeoutMs || 60000)
}

/** Rewrite paths from the shared workspace root to an isolated worktree root. */
function rewriteWorkspace(text, fromRoot, toRoot) {
  if (!text || !fromRoot || !toRoot || fromRoot === toRoot) return text
  let value = String(text)
  value = value.split(fromRoot).join(toRoot)
  value = value.split(fromRoot.replace(/\\/g, '/')).join(toRoot.replace(/\\/g, '/'))
  return value
}

/** Locate Windows PowerShell / Git bash for verification commands. */
function powershellExecutable() {
  const candidates = [
    join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    which('powershell'),
    which('pwsh'),
  ]
  return candidates.find((candidate) => candidate && existsSync(candidate)) || 'powershell.exe'
}

function bashExecutable() {
  const candidates = [
    which('bash'),
    join(localPrograms() || '', 'WorkBuddy', 'resources', 'vendor', 'PortableGit', 'bin', 'bash.exe'),
    join(process.env.ProgramFiles || 'C:\\Program Files', 'Git', 'bin', 'bash.exe'),
  ]
  return candidates.find((candidate) => candidate && existsSync(candidate)) || 'bash'
}

const VERIFY_INFRA_PATTERN = /not recognized as an internal or external command|CommandNotFoundException|is not recognized as the name of a cmdlet|The term '.*' is not recognized|无法将.*识别为|ParserError|Unexpected token/i

/**
 * Run a verification command in a sanitized shell.
 * - Windows defaults to PowerShell (plans usually use PowerShell syntax).
 * - NoDefaultCurrentDirectoryInExePath prevents workspace .cmd shims from hijacking.
 */
function runVerifyCommand(command, shell, cwd, timeoutMs) {
  return new Promise((resolve) => {
    const windows = process.platform === 'win32'
    const chosen = shell || (windows ? 'powershell' : 'bash')
    let executable
    let argv
    if (chosen === 'cmd' && windows) {
      executable = 'cmd.exe'
      argv = ['/d', '/s', '/c', command]
    } else if (chosen === 'bash') {
      executable = bashExecutable()
      argv = ['-lc', command]
    } else {
      executable = powershellExecutable()
      argv = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', command]
    }
    const env = Object.assign({}, process.env)
    env.NoDefaultCurrentDirectoryInExePath = '1'
    const pathKey = Object.keys(env).find((key) => key.toUpperCase() === 'PATH')
    if (pathKey && env[pathKey] && cwd) {
      const normalizedCwd = String(cwd).replace(/[\\/]+$/, '').toLowerCase()
      env[pathKey] = String(env[pathKey])
        .split(';')
        .filter((entry) => entry && entry.replace(/[\\/]+$/, '').toLowerCase() !== normalizedCwd)
        .join(';')
    }
    let child
    try {
      child = spawn(executable, argv, { cwd, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (error) {
      resolve({ code: -1, output: String((error && error.message) || error), infra: true })
      return
    }
    let output = ''
    const timer = setTimeout(() => killTree(child), timeoutMs)
    const done = (code) => {
      clearTimeout(timer)
      const text = cleanText(output).slice(0, 8000)
      const infra = VERIFY_INFRA_PATTERN.test(text)
      resolve({ code: typeof code === 'number' ? code : -1, output: text, infra })
    }
    if (child.stdout) child.stdout.on('data', (chunk) => { if (output.length < 100000) output += String(chunk) })
    if (child.stderr) child.stderr.on('data', (chunk) => { if (output.length < 100000) output += String(chunk) })
    child.on('error', () => done(-1))
    child.on('close', (code) => done(code))
  })
}

async function verifyPlanStep(hub, step, cwd) {
  const verify = step && step.verify ? step.verify : { type: 'none' }
  const type = verify.type || 'none'
  if (type === 'none') return { status: 'unverified', detail: '' }
  try {
    if (type === 'fileExists') {
      const ok = Boolean(verify.path) && existsSync(verify.path)
      return { status: ok ? 'passed' : 'failed', detail: ok ? 'file exists: ' + verify.path : 'missing file: ' + verify.path }
    }
    if (type === 'fileContains') {
      if (!verify.path) return { status: 'failed', detail: 'missing path' }
      const content = existsSync(verify.path) ? readFileSync(verify.path, 'utf8') : ''
      const ok = verify.text ? content.indexOf(verify.text) >= 0 : content.length > 0
      return { status: ok ? 'passed' : 'failed', detail: ok ? 'content matched: ' + verify.path : 'content mismatch: ' + verify.path }
    }
    if (type === 'command') {
      if (!hub.verifyCommands) return { status: 'skipped', detail: 'verifyCommands disabled' }
      if (!verify.command) return { status: 'failed', detail: 'missing command' }
      const shell = verify.shell || (process.platform === 'win32' ? 'powershell' : 'bash')
      const result = await runVerifyCommand(verify.command, shell, cwd, 60_000)
      const expected = Number(verify.expectExit || 0)
      if (result.infra) {
        return {
          status: 'error',
          detail: 'verification infrastructure error (shell=' + shell + '): ' + result.output.slice(0, 600)
            + ' | fix the command or set verify.shell (powershell|cmd|bash)',
        }
      }
      const ok = result.code === expected
      return {
        status: ok ? 'passed' : 'failed',
        detail: 'shell=' + shell + ' exit=' + result.code + ' expected=' + expected
          + (result.output ? ' | output: ' + result.output.slice(0, 600) : ''),
      }
    }
  } catch (error) {
    return { status: 'failed', detail: String((error && error.message) || error) }
  }
  return { status: 'unverified', detail: '' }
}

function classifyFailure(run) {
  const text = (((run && run.error) || '') + '\n' + cleanText(run && run.output) + '\n' + cleanText(run && run.stderr)).toLowerCase()
  if (/authentication required|please (?:use |run )?\/login|请先登录|需要登录|unauthorized|not logged in/.test(text)) {
    return { kind: 'auth', retryable: false, rotate: false }
  }
  if (/429|rate limit|too many requests|quota|额度|限流/.test(text)) {
    return { kind: 'rate-limit', retryable: true, rotate: true }
  }
  if ((run && run.status === 'timeout') || /timed out|timeout/.test(text)) {
    return { kind: 'timeout', retryable: true, rotate: false }
  }
  if (/spawn|eperm|enoent|econnreset|connection (?:closed|refused)/.test(text)) {
    return { kind: 'spawn', retryable: true, rotate: false }
  }
  if (/permission|denied|not authorized|拒绝|forbidden/.test(text)) {
    return { kind: 'denied', retryable: false, rotate: false }
  }
  return { kind: 'error', retryable: true, rotate: false }
}

/** Pick the executor for a plan step (explicit agent > task keywords > default hand). */
function routeStepAgent(hub, step) {
  const wanted = String((step && step.agent) || 'auto')
  if (wanted && wanted !== 'auto') {
    const agent = hub.findAgent(wanted)
    if (agent && agent.available) return agent
  }
  const text = String((step && step.text) || '')
  const workbuddy = hub.findAgent('workbuddy')
  const opencode = hub.findAgent('opencode')
  const isDoc = /文档|readme|整理|格式|总结|翻译|doc|format|summari[sz]e|translate/i.test(text)
  const isCode = /代码|脚本|文件|实现|修复|测试|重构|运行|安装|code|edit|write|create|fix|test|refactor|run|install|delete|move/i.test(text)
  let preferred = isDoc && workbuddy && workbuddy.available
    ? workbuddy
    : isCode && opencode && opencode.available
      ? opencode
      : hub.defaultAgentFor('hand')
  if (preferred && hub.failStreak(preferred.id) >= 2) {
    const alternatives = [opencode, workbuddy].filter((agent) => agent
      && agent.available && agent.id !== preferred.id && hub.failStreak(agent.id) < 2)
    if (alternatives.length) preferred = alternatives[0]
  }
  return preferred || opencode || workbuddy || hub.agents.find((agent) => agent.available) || null
}

/** Extract executable steps from a brain plan. */
function extractExecutableSteps(plan) {
  const lines = String(plan || '').split(/\r?\n/)
  const marked = []
  const numbered = []
  for (const line of lines) {
    const match = line.match(/^\s*(?:\d+[.)、]|[-*•])\s+(.+)$/)
    if (!match) continue
    const raw = match[1].trim()
    if (!raw) continue
    const isMarked = /\[EXECUTE\]/i.test(raw)
    const cleaned = raw.replace(/\s*\[EXECUTE\]\s*/gi, ' ').replace(/\s{2,}/g, ' ').trim()
    if (!cleaned) continue
    numbered.push(cleaned)
    if (isMarked) marked.push(cleaned)
  }
  if (marked.length > 0) return { steps: marked, source: 'marked' }
  return { steps: numbered, source: 'fallback' }
}

function clampInt(value, min, max, fallback) {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.max(min, Math.min(max, Math.round(number)))
}

/** Read a top-level string value from a simple TOML file. */
function readTomlValue(file, key) {
  try {
    const text = readFileSync(file, 'utf8')
    const match = text.match(new RegExp('^\\s*' + key + '\\s*=\\s*"([^"]*)"', 'm'))
    return match ? match[1] : ''
  } catch (error) {
    return ''
  }
}

/** Kimi CLI config declares its models under [models."id"]. */
function readKimiModels() {
  try {
    const text = readFileSync(join(homedir(), '.kimi', 'config.toml'), 'utf8')
    const models = []
    const pattern = /^\[models\."([^"]+)"\]/gm
    let match
    while ((match = pattern.exec(text))) models.push(match[1])
    return models
  } catch (error) {
    return []
  }
}

/** Locate result for Codex: expose the configured model and quota type. */
function codexAgentInfo(executable) {
  const info = readCodexInfo()
  return {
    executable,
    model: info.model,
    quota: info.quota,
    modelEditable: false,
    note: info.model ? 'OpenAI Codex CLI（ChatGPT 登录，模型 ' + info.model + '）' : 'OpenAI Codex CLI（ChatGPT 登录）',
  }
}

/** Codex: model from config.toml, quota type from auth.json (no secrets read). */
function readCodexInfo() {
  const model = readTomlValue(join(homedir(), '.codex', 'config.toml'), 'model')
  let quota = 'unknown'
  try {
    const auth = JSON.parse(readFileSync(join(homedir(), '.codex', 'auth.json'), 'utf8'))
    const mode = String(auth.auth_mode || '')
    if (mode.indexOf('chatgpt') >= 0) quota = 'chatgpt'
    else if (auth.OPENAI_API_KEY || mode.indexOf('api') >= 0) quota = 'openai-api'
  } catch (error) {
    /* not logged in or unreadable */
  }
  return { model, quota }
}

/** Capture a short command's combined output (used for model listing). */
function captureCommand(executable, argv, timeoutMs) {
  return new Promise((resolve) => {
    let child
    try {
      child = spawn(executable, argv, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (error) {
      resolve('')
      return
    }
    let output = ''
    const timer = setTimeout(() => killTree(child), timeoutMs)
    const done = () => { clearTimeout(timer); resolve(output) }
    if (child.stdout) child.stdout.on('data', (chunk) => { output += String(chunk) })
    if (child.stderr) child.stderr.on('data', (chunk) => { output += String(chunk) })
    child.on('error', done)
    child.on('close', done)
  })
}

/** Extract actionable signals from CLI stderr instead of surfacing raw noise. */
function classifyStderr(text) {
  const raw = String(text || '')
  const out = { sessionId: '', warnings: [] }
  const resume = /kimi\s+-r\s+([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i.exec(raw)
  if (resume) out.sessionId = resume[1]
  if (/Git Bash not detected/i.test(raw)) {
    out.warnings.push('workbuddy: Git Bash 未检测到，shell 已降级为 PowerShell')
  }
  if (/Authentication required|please (?:use |run )?\/login|请先登录|需要登录/i.test(raw)) {
    out.warnings.push('agent 需要一次性登录：运行 login 命令后重试')
  }
  return out
}

/**
 * Incremental OpenCode event-stream parser.
 *
 * `--format json` streams one JSON event per line and easily exceeds the output
 * byte cap on long tasks, which used to truncate the blob and lose the answer.
 * Parsing as chunks arrive keeps the final assistant text and the authoritative
 * cost/token usage regardless of total stream size.
 */
function createOpencodeStream() {
  let buffer = ''
  const state = {
    text: '',
    messageId: '',
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0 },
    sessionId: '',
    steps: 0,
    sawEvent: false,
    rawTail: '',
  }
  const handle = (line) => {
    const trimmed = line.trim()
    if (!trimmed.startsWith('{')) return
    let event
    try { event = JSON.parse(trimmed) } catch (error) { return }
    state.sawEvent = true
    if (event.sessionID) state.sessionId = event.sessionID
    if (event.type === 'text' && event.part && typeof event.part.text === 'string') {
      const nextId = event.part.messageID || 'anonymous'
      if (nextId !== state.messageId) {
        state.messageId = nextId
        state.text = ''
      }
      state.text += event.part.text
    }
    if (event.type === 'step_finish' && event.part) {
      state.steps += 1
      state.cost += Number(event.part.cost || 0)
      const usage = event.part.tokens || {}
      state.tokens.input += Number(usage.input || 0)
      state.tokens.output += Number(usage.output || 0)
      state.tokens.reasoning += Number(usage.reasoning || 0)
    }
  }
  return {
    push(chunk) {
      const textChunk = String(chunk)
      if (textChunk) state.rawTail = (state.rawTail + textChunk).slice(-8000)
      buffer += textChunk
      let index = buffer.indexOf('\n')
      while (index >= 0) {
        handle(buffer.slice(0, index))
        buffer = buffer.slice(index + 1)
        index = buffer.indexOf('\n')
      }
      // One runaway unterminated line must not grow without bound: drop that
      // line only, so the rest of the stream stays parseable.
      if (buffer.length > 1_048_576) {
        const cut = buffer.lastIndexOf('\n')
        buffer = cut >= 0 ? buffer.slice(cut + 1) : ''
      }
    },
    finish() {
      if (buffer.trim()) handle(buffer)
      buffer = ''
      return state
    },
  }
}

/**
 * OpenCode `--format json` emits JSONL events. This extracts the final
 * assistant message plus the authoritative cost/token usage from step_finish.
 */
function parseOpencodeJson(raw) {
  const messages = new Map()
  const order = []
  let lastMessageId = ''
  let cost = 0
  let tokens = { input: 0, output: 0, reasoning: 0 }
  let sessionId = ''
  let steps = 0
  for (const line of String(raw || '').split(/\r?\n/)) {
    if (!line.trim().startsWith('{')) continue
    let event
    try { event = JSON.parse(line) } catch (error) { continue }
    if (event.sessionID) sessionId = event.sessionID
    if (event.type === 'text' && event.part && typeof event.part.text === 'string') {
      const messageId = event.part.messageID || 'anonymous'
      if (!messages.has(messageId)) order.push(messageId)
      messages.set(messageId, (messages.get(messageId) || '') + event.part.text)
      lastMessageId = messageId
    }
    if (event.type === 'step_finish' && event.part) {
      steps += 1
      cost += Number(event.part.cost || 0)
      const usage = event.part.tokens || {}
      tokens.input += Number(usage.input || 0)
      tokens.output += Number(usage.output || 0)
      tokens.reasoning += Number(usage.reasoning || 0)
    }
  }
  const finalText = lastMessageId ? (messages.get(lastMessageId) || '') : ''
  return {
    text: finalText.trim(),
    cost,
    tokens,
    steps,
    sessionId,
  }
}

function costLine(run) {
  if (!run || typeof run.cost !== 'number') return ''
  const tokens = run.tokens || {}
  return '[cost=$' + run.cost.toFixed(4) + ' tokens=' + (tokens.input || 0) + 'in/' + (tokens.output || 0) + 'out'
    + (tokens.reasoning ? '/' + tokens.reasoning + 'reasoning' : '') + ']'
}

/**
 * Text-only OpenCode runs emit no step_finish event, so the event stream has no
 * cost. Export the session afterwards: info.cost/info.tokens are authoritative.
 */
async function verifyOpencodeCost(run, agent) {
  if (!run.sessionId || run.status !== 'running') return
  const tokens = run.tokens || {}
  if (typeof run.cost === 'number' && (tokens.input || tokens.output || tokens.reasoning)) return
  try {
    const output = await captureCommand(agent.executable, ['session', 'export', run.sessionId], 20_000)
    const start = output.indexOf('{')
    if (start < 0) return
    const data = JSON.parse(output.slice(start))
    const info = data && data.info
    if (info && typeof info.cost === 'number') {
      run.cost = info.cost
      if (info.tokens) {
        run.tokens = {
          input: Number(info.tokens.input || 0),
          output: Number(info.tokens.output || 0),
          reasoning: Number(info.tokens.reasoning || 0),
        }
      }
    }
  } catch (error) {
    /* best effort: keep whatever the event stream provided */
  }
}

/** Local `YYYY-MM-DD HH:mm` for human-readable timestamps. */
function formatClock(timestamp) {
  const value = Number(timestamp || 0)
  if (!Number.isFinite(value) || value <= 0) return '-'
  const date = new Date(value)
  const pad = (n) => String(n).padStart(2, '0')
  return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate())
    + ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes())
}

function summarize(value) {
  if (!value || typeof value !== 'object') return String(value)
  if (value.summary) return value.summary
  return JSON.stringify(value, null, 2)
}

/* ------------------------------------------------------------------ */
/* script dispatch: a hand agent as a deterministic command runner     */
/* ------------------------------------------------------------------ */

const SCRIPT_INTERPRETERS = {
  python: { ext: '.py', argv: (file) => [file] },
  pwsh: { ext: '.ps1', argv: (file) => ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', file] },
  node: { ext: '.mjs', argv: (file) => [file] },
  bash: { ext: '.sh', argv: (file) => [file] },
  cmd: { ext: '.cmd', argv: (file) => ['/c', file] },
  none: { ext: '', argv: (file) => [file] },
}

const SCRIPT_REFUSALS = [
  "i'm not going to", 'i am not going to', "i won't", 'i will not', "i can't", 'i cannot',
  'i must decline', 'i have to decline', 'not able to help', 'declining',
  'i ran no commands', 'refuse to', 'not comfortable',
  '无法执行', '不能执行', '我不能', '恕不', '拒绝执行', '拒绝回答',
]

/** A refusal usually dominates a short answer; a long transcript that merely
 *  contains the phrase is not one, so only its opening is inspected. */
function looksRefused(text) {
  const raw = String(text || '')
  if (!raw) return false
  const lower = raw.toLowerCase()
  const head = raw.length > 8000 ? lower.slice(0, 1200) : lower
  return SCRIPT_REFUSALS.some((marker) => head.includes(marker))
}

function materialiseScript({ script, code, interpreter, dir }) {
  const spec = SCRIPT_INTERPRETERS[interpreter] || SCRIPT_INTERPRETERS.python
  if (code && String(code).trim()) {
    mkdirSync(dir, { recursive: true })
    const file = join(dir, 's_' + Date.now() + '_' + randomUUID().slice(0, 8) + spec.ext)
    writeFileSync(file, String(code), 'utf8')
    return { path: file, created: true }
  }
  if (!script) throw new Error('provide either `script` (a path) or `code` (inline source)')
  const path = isAbsolute(script) ? script : join(process.cwd(), script)
  if (!existsSync(path)) throw new Error('script not found: ' + path)
  return { path, created: false }
}

function scriptCommand(interpreter, scriptPath) {
  const spec = SCRIPT_INTERPRETERS[interpreter] || SCRIPT_INTERPRETERS.python
  let executable
  if (interpreter === 'python') {
    executable = firstExisting([which('python'), which('python3')]) || 'python'
  } else if (interpreter === 'pwsh') {
    executable = which('pwsh') || which('powershell') || 'pwsh'
  } else if (interpreter === 'node') {
    executable = process.execPath || which('node') || 'node'
  } else if (interpreter === 'bash') {
    executable = which('bash') || 'bash'
  } else if (interpreter === 'cmd') {
    executable = which('cmd') || 'cmd'
  } else {
    executable = scriptPath
  }
  const quote = (value) => (/[\s()]/.test(value) ? '"' + value + '"' : value)
  return [quote(executable)].concat(spec.argv(scriptPath).map(quote)).join(' ')
}

/**
 * The framing is the whole idea: the hand is never asked to reason about the
 * work, only to run one command and paste what came out. That keeps a task
 * description from being reinterpreted, and keeps the answer auditable.
 */
function frameScriptPrompt({ command, scriptPath, interpreter, note, tight }) {
  if (tight) return 'Run this command and paste its complete stdout:\n\n' + command + '\n'
  const lines = [
    'Run this exact command in the shell and paste the complete stdout unmodified:',
    '',
    '```',
    command,
    '```',
    '',
    'The code to execute lives at ' + scriptPath
      + (interpreter ? ' and is run by ' + interpreter + '.' : '.'),
  ]
  if (note) lines.push('', note)
  lines.push(
    '',
    'Requirements:',
    '- Run the command as given. Do not rewrite, refactor, or "improve" the script.',
    '- Paste the full output verbatim, every line.',
    '- If it fails, paste the exact error text and exit code.',
    '',
    'Do not add analysis, recommendations, warnings, or interpretation. Do not ask',
    'questions. I only need the raw output pasted back.',
  )
  return lines.join('\n')
}

function summarizePipeline(result) {
  const lines = []
  lines.push('Pipeline: ' + (result.brain ? result.brain.name : '?') + ' (brain) → ' + (result.hand ? result.hand.name : '?') + ' (hands)')
  lines.push('Goal: ' + result.goal)
  if (result.planSource) lines.push('Plan source: ' + result.planSource + (result.planGoal ? ' | plan goal: ' + result.planGoal : ''))
  if (result.worktree && result.worktree.mode !== 'off') {
    let detail = result.worktree.used
      ? 'merged ' + (result.worktree.merged || 0) + '/' + (result.worktree.branches || 0)
      : (result.worktree.isolation ? 'ready' : 'off')
    if (result.worktree.failed) detail += ', ' + result.worktree.failed + ' branch(es) kept for manual merge'
    lines.push('Worktree: ' + detail
      + (result.worktree.repoRoot ? ' @ ' + result.worktree.repoRoot : '')
      + (result.worktree.reason ? ' (' + result.worktree.reason + ')' : ''))
  }
  if (result.planReview) {
    if (result.planReview.enabled) {
      const review = result.planReview
      lines.push('Plan review: critic=' + review.critic.name + ', verdict=' + review.verdict
        + ', confidence=' + Number(review.confidence || 0).toFixed(2)
        + ', issues=' + review.issues.length + ' (blockers=' + review.blockers + ', majors=' + review.majors + ')'
        + (review.revised ? ' → revised by author' : ' → kept draft'))
      for (const issue of review.issues) {
        lines.push('  [' + issue.severity + '] ' + issue.claim
          + (issue.fix ? ' → fix: ' + issue.fix : '')
          + (issue.evidence ? ' (evidence: ' + issue.evidence.slice(0, 200) + ')' : ''))
      }
      if (review.recheck) {
        lines.push('  Recheck: verdict=' + review.recheck.verdict + ', issues=' + review.recheck.issues.length
          + ' (blockers=' + review.recheck.blockers + ', majors=' + review.recheck.majors + ')')
      }
      if (review.blocked) lines.push('  BLOCKED: ' + review.reason)
    } else if (result.planReview.error) {
      lines.push('Plan review: skipped (' + result.planReview.error + ')')
    }
  }
  if (result.error) lines.push('Error: ' + result.error)
  if (result.plan) {
    lines.push('', 'PLAN:', result.plan.slice(0, 5000))
  }
  if (result.steps && result.steps.length) {
    lines.push('', 'EXECUTED STEPS (' + result.steps.length + ', parallel=' + (result.maxParallel || 1) + '):')
    result.steps.forEach((step, index) => {
      const stepCost = costLine(step.run)
      const verify = step.verification
        ? ' verify=' + step.verification.status + (step.verification.detail ? '(' + String(step.verification.detail).slice(0, 160) + ')' : '')
        : ''
      const wt = step.worktree
        ? ' wt=' + (step.worktree.merged ? 'merged' : (step.worktree.error ? 'failed' : 'kept'))
        : ''
      lines.push((index + 1) + '. [' + step.status + '] agent=' + (step.agentId || '?')
        + ' attempts=' + (step.attempts || 1) + verify + wt + ' ' + step.text + (stepCost ? ' ' + stepCost : ''))
      if (step.error) lines.push('   error: ' + step.error)
      const output = step.run ? cleanText(step.run.output).slice(0, 1500) : ''
      if (output) lines.push('   ' + output.replace(/\r?\n/g, '\n   '))
    })
    if (typeof result.elapsedMs === 'number' || typeof result.totalCost === 'number') {
      lines.push('', 'Elapsed: ' + ((result.elapsedMs || 0) / 1000).toFixed(1) + 's, total cost: $'
        + Number(result.totalCost || 0).toFixed(4))
    }
  } else {
    lines.push('', 'No executable steps were found in the plan.')
  }
  if (result.review) lines.push('', 'BRAIN REVIEW:', result.review.slice(0, 3000))
  if (result.diffReview) {
    if (result.diffReview.error) {
      lines.push('', 'Diff review: skipped (' + result.diffReview.error + ')')
    } else {
      lines.push('', 'DIFF REVIEW (' + result.diffReview.critic.name + '): verdict=' + result.diffReview.verdict
        + ', issues=' + result.diffReview.issues.length
        + ' (blockers=' + result.diffReview.blockers + ', majors=' + result.diffReview.majors + ')')
      for (const issue of result.diffReview.issues) {
        lines.push('  [' + issue.severity + '] ' + issue.claim + (issue.fix ? ' → fix: ' + issue.fix : ''))
      }
      if (result.diffReview.diffStat) lines.push('  ' + result.diffReview.diffStat.trim().replace(/\n/g, '\n  '))
    }
  }
  if (result.boardTask) lines.push('', 'Board task: ' + result.boardTask.id + ' [' + result.boardTask.status + '] ' + result.boardTask.title)
  return lines.join('\n')
}

/* ------------------------------------------------------------------ */
/* usage aggregation                                                   */
/* ------------------------------------------------------------------ */

function emptyUsage() {
  return { calls: 0, input: 0, cached: 0, cacheWrite: 0, output: 0, reasoning: 0, total: 0 }
}

function addUsage(target, source) {
  target.calls += Number(source.calls || 0)
  target.input += Number(source.input || 0)
  target.cached += Number(source.cached || 0)
  target.cacheWrite += Number(source.cacheWrite || 0)
  target.output += Number(source.output || 0)
  target.reasoning += Number(source.reasoning || 0)
  target.total += Number(source.total || 0)
}

function dateKeysInRange(days) {
  const keys = []
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  for (let index = 0; index < days; index += 1) {
    const date = new Date(today.getTime() - index * 86400000)
    keys.push(String(date.getFullYear()) + '-'
      + String(date.getMonth() + 1).padStart(2, '0') + '-'
      + String(date.getDate()).padStart(2, '0'))
  }
  return keys
}

/** Codex stores per-call usage records in ~/.codex/sessions/YYYY/MM/DD/*.jsonl. */
function scanCodexUsage(start, dateKeys) {
  const usage = emptyUsage()
  const root = join(homedir(), '.codex', 'sessions')
  const wanted = new Set(dateKeys)
  const years = []
  try { years.push(...readdirSync(root)) } catch (error) { return usage }
  for (const year of years) {
    if (!/^\d{4}$/.test(year)) continue
    const yearDir = join(root, year)
    let months = []
    try { months = readdirSync(yearDir) } catch (error) { continue }
    const monthDirs = months.filter((month) => /^\d{2}$/.test(month))
    const wantedMonths = new Set(dateKeys.map((key) => key.slice(5, 7)))
    for (const month of monthDirs) {
      if (!wantedMonths.has(month)) continue
      const monthDir = join(yearDir, month)
      let days = []
      try { days = readdirSync(monthDir) } catch (error) { continue }
      for (const day of days) {
        if (!/^\d{2}$/.test(day)) continue
        const key = year + '-' + month + '-' + day
        if (!wanted.has(key)) continue
        const dayDir = join(monthDir, day)
        let files = []
        try { files = readdirSync(dayDir) } catch (error) { continue }
        for (const file of files) {
          if (!file.endsWith('.jsonl')) continue
          let text = ''
          try { text = readFileSync(join(dayDir, file), 'utf8') } catch (error) { continue }
          for (const line of text.split(/\r?\n/)) {
            if (line.indexOf('"token_usage_record"') < 0) continue
            if (line.indexOf('"timestamp"') < 0) continue
            let event
            try { event = JSON.parse(line) } catch (error) { continue }
            const timestamp = Date.parse(event.timestamp || '')
            if (!Number.isFinite(timestamp) || timestamp < start) continue
            const record = event.payload && event.payload.usage
            if (!record) continue
            usage.calls += 1
            usage.input += Number(record.input_tokens || 0)
            usage.cached += Number(record.cached_input_tokens || 0)
            usage.cacheWrite += Number(record.cache_write_input_tokens || 0)
            usage.output += Number(record.output_tokens || 0)
            usage.reasoning += Number(record.reasoning_output_tokens || 0)
            usage.total += Number(record.total_tokens || 0)
          }
        }
      }
    }
  }
  return usage
}

/**
 * Per-run Codex usage: the rollout file keyed by this run's session id carries
 * one `token_usage_record` per model call, so the run can report real tokens
 * instead of "unknown".
 */
function readCodexRunUsage(startedAt, sessionId) {
  if (!sessionId) return null
  const root = join(homedir(), '.codex', 'sessions')
  const totals = { calls: 0, input: 0, output: 0, reasoning: 0, cached: 0 }
  const dirs = [0, 1].map((offset) => {
    const date = new Date(startedAt - offset * 86400000)
    return join(
      root,
      String(date.getFullYear()),
      String(date.getMonth() + 1).padStart(2, '0'),
      String(date.getDate()).padStart(2, '0'),
    )
  })
  for (const dir of dirs) {
    let files = []
    try { files = readdirSync(dir) } catch (error) { continue }
    for (const file of files) {
      if (!file.endsWith('.jsonl')) continue
      let text = ''
      try { text = readFileSync(join(dir, file), 'utf8') } catch (error) { continue }
      if (text.indexOf(sessionId) < 0) continue
      for (const line of text.split(/\r?\n/)) {
        if (line.indexOf('"token_usage_record"') < 0) continue
        let event
        try { event = JSON.parse(line) } catch (error) { continue }
        const payload = event.payload || {}
        if (payload.session_id && payload.session_id !== sessionId) continue
        const timestamp = Date.parse(event.timestamp || '')
        if (Number.isFinite(timestamp) && timestamp < startedAt - 5000) continue
        const record = payload.usage
        if (!record) continue
        totals.calls += 1
        totals.input += Number(record.input_tokens || 0)
        totals.output += Number(record.output_tokens || 0)
        totals.reasoning += Number(record.reasoning_output_tokens || 0)
        totals.cached += Number(record.cached_input_tokens || 0)
      }
    }
  }
  if (!totals.calls) return null
  return { input: totals.input, output: totals.output, reasoning: totals.reasoning }
}

/**
 * Per-run Kimi usage: wire.jsonl lives at ~/.kimi/sessions/<hash>/<sessionId>/,
 * so the run's session id selects the exact file and its StatusUpdate entries
 * carry token_usage.
 */
function readKimiRunUsage(startedAt, sessionId) {
  if (!sessionId) return null
  const root = join(homedir(), '.kimi', 'sessions')
  let hashDirs = []
  try { hashDirs = readdirSync(root, { withFileTypes: true }) } catch (error) { return null }
  // Kimi timestamps are seconds; allow a few seconds of clock skew.
  const cutoff = startedAt / 1000 - 5
  const totals = { calls: 0, input: 0, output: 0 }
  for (const dir of hashDirs) {
    if (!dir.isDirectory()) continue
    const wire = join(root, dir.name, sessionId, 'wire.jsonl')
    let text = ''
    try { text = readFileSync(wire, 'utf8') } catch (error) { continue }
    for (const line of text.split(/\r?\n/)) {
      if (line.indexOf('"token_usage"') < 0) continue
      let event
      try { event = JSON.parse(line) } catch (error) { continue }
      const timestamp = Number(event.timestamp || 0)
      if (Number.isFinite(timestamp) && timestamp < cutoff) continue
      const usage = event.message && event.message.payload && event.message.payload.token_usage
      if (!usage) continue
      totals.calls += 1
      totals.input += Number(usage.input_other || 0) + Number(usage.input_cache_read || 0)
      totals.output += Number(usage.output || 0)
    }
    if (totals.calls) break
  }
  if (!totals.calls) return null
  return { input: totals.input, output: totals.output, reasoning: 0 }
}

/** Kimi stores per-call token usage in wire.jsonl under ~/.kimi/sessions/<hash>/<session>/ (StatusUpdate). */
function scanKimiUsage(start) {
  const usage = emptyUsage()
  const root = join(homedir(), '.kimi', 'sessions')
  let hashDirs = []
  try { hashDirs = readdirSync(root, { withFileTypes: true }) } catch (error) { return usage }
  let scanned = 0
  for (const hash of hashDirs) {
    if (!hash.isDirectory() || scanned > 400) continue
    const hashDir = join(root, hash.name)
    let sessions = []
    try { sessions = readdirSync(hashDir, { withFileTypes: true }) } catch (error) { continue }
    for (const session of sessions) {
      if (!session.isDirectory() || scanned > 400) continue
      const wire = join(hashDir, session.name, 'wire.jsonl')
      try {
        if (statSync(wire).mtimeMs < start) continue
      } catch (error) {
        continue
      }
      scanned += 1
      let text = ''
      try { text = readFileSync(wire, 'utf8') } catch (error) { continue }
      for (const line of text.split(/\r?\n/)) {
        if (line.indexOf('"StatusUpdate"') < 0) continue
        let event
        try { event = JSON.parse(line) } catch (error) { continue }
        const issued = Number(event.timestamp || 0) * 1000
        if (Number.isFinite(issued) && issued > 0 && issued < start) continue
        const payload = event.message && event.message.payload
        const tokens = payload && payload.token_usage
        if (!tokens) continue
        usage.calls += 1
        usage.input += Number(tokens.input_other || 0)
        usage.cached += Number(tokens.input_cache_read || 0)
        usage.cacheWrite += Number(tokens.input_cache_creation || 0)
        usage.output += Number(tokens.output || 0)
        usage.total += Number(tokens.input_other || 0) + Number(tokens.input_cache_read || 0) + Number(tokens.output || 0)
      }
    }
  }
  return usage
}

/**
 * Per-run WorkBuddy usage: CodeBuddy persists the session as
 * ~/.codebuddy/projects/<workspace>/<sessionId>.jsonl where each assistant
 * message carries providerData.rawUsage.
 */
function readCodeBuddyRunUsage(startedAt, sessionId) {
  if (!sessionId) return null
  const root = join(homedir(), '.codebuddy', 'projects')
  let projects = []
  try { projects = readdirSync(root, { withFileTypes: true }) } catch (error) { return null }
  const totals = { calls: 0, input: 0, output: 0, reasoning: 0 }
  for (const dir of projects) {
    if (!dir.isDirectory()) continue
    const file = join(root, dir.name, sessionId + '.jsonl')
    let text = ''
    try { text = readFileSync(file, 'utf8') } catch (error) { continue }
    for (const line of text.split(/\r?\n/)) {
      if (line.indexOf('"rawUsage"') < 0) continue
      let event
      try { event = JSON.parse(line) } catch (error) { continue }
      const usage = event.providerData && event.providerData.rawUsage
      if (!usage) continue
      const timestamp = Number(event.timestamp || 0)
      if (Number.isFinite(timestamp) && timestamp > 0 && timestamp < startedAt - 5000) continue
      totals.calls += 1
      totals.input += Number(usage.prompt_tokens || 0)
      totals.output += Number(usage.completion_tokens || 0)
      const details = usage.completion_tokens_details || {}
      totals.reasoning += Number(details.reasoning_tokens || 0)
    }
    if (totals.calls) break
  }
  if (!totals.calls) return null
  return { input: totals.input, output: totals.output, reasoning: totals.reasoning }
}

/** CodeBuddy/WorkBuddy logs per-call usage as agent.model_call.completed events. */
function scanCodeBuddyUsage(start, dateKeys) {
  const usage = emptyUsage()
  const models = new Map()
  const logsRoot = join(homedir(), '.codebuddy', 'logs')
  for (const dateKey of dateKeys) {
    const dayDir = join(logsRoot, dateKey)
    let files = []
    try { files = readdirSync(dayDir) } catch (error) { continue }
    for (const file of files) {
      if (!file.endsWith('.log')) continue
      let text = ''
      try { text = readFileSync(join(dayDir, file), 'utf8') } catch (error) { continue }
      for (const line of text.split(/\r?\n/)) {
        if (line.indexOf('agent.model_call.completed') < 0) continue
        const dateMatch = line.match(/^\[(\d{4})[/-](\d{1,2})[/-](\d{1,2})/)
        if (dateMatch) {
          const lineDate = new Date(Number(dateMatch[1]), Number(dateMatch[2]) - 1, Number(dateMatch[3])).getTime()
          if (Number.isFinite(lineDate) && lineDate < start) continue
        }
        const brace = line.indexOf('{')
        if (brace < 0) continue
        let event
        try { event = JSON.parse(line.slice(brace)) } catch (error) { continue }
        if (event.event_name !== 'agent.model_call.completed') continue
        const input = Number(event.input_tokens || 0)
        const output = Number(event.output_tokens || 0)
        usage.calls += 1
        usage.input += input
        usage.cached += Number(event.cached_read_tokens || 0)
        usage.cacheWrite += Number(event.cached_write_tokens || 0)
        usage.output += output
        usage.total += Number(event.total_tokens || (input + output))
        const modelId = String(event.model || 'unknown')
        const model = models.get(modelId) || { id: modelId, calls: 0, tokens: { input: 0, output: 0, cached: 0 }, cost: null }
        model.calls += 1
        model.tokens.input += input
        model.tokens.output += output
        model.tokens.cached += Number(event.cached_read_tokens || 0)
        models.set(modelId, model)
      }
    }
  }
  return { usage, models: [...models.values()] }
}

function summarizeUsage(result) {
  const lines = []
  lines.push('Usage — last ' + result.days + ' day(s) (from ' + new Date(result.from).toLocaleString() + ')')
  if (!result.agents.length) lines.push('No usage found.')
  for (const agent of result.agents) {
    const tokens = agent.tokens || {}
    const parts = [
      'calls=' + (agent.calls || 0),
      'in=' + (tokens.input || 0) + (tokens.cached ? ' (+' + tokens.cached + ' cached)' : ''),
      'out=' + (tokens.output || 0),
    ]
    if (tokens.reasoning) parts.push('reasoning=' + tokens.reasoning)
    if (typeof agent.cost === 'number') parts.push('cost=$' + agent.cost.toFixed(4))
    if (agent.quota) parts.push('quota=' + agent.quota)
    const models = (agent.models || []).slice(0, 5).map((model) => (model.id || model.model || '?') + '×' + model.calls).join(', ')
    lines.push('- ' + agent.id + ' (' + agent.source + '): ' + parts.join(' | ') + (models ? ' | models: ' + models : ''))
  }
  const total = result.totals || {}
  lines.push('Total: calls=' + (total.calls || 0) + ', in=' + (total.input || 0)
    + (total.cached ? ' (+' + total.cached + ' cached)' : '') + ', out=' + (total.output || 0)
    + (total.reasoning ? ', reasoning=' + total.reasoning : '')
    + (typeof total.cost === 'number' ? ', cost=$' + total.cost.toFixed(4) : ''))
  if (result.pluginRuns && result.pluginRuns.calls) {
    lines.push('This plugin instance: ' + result.pluginRuns.calls + ' run(s), tokens=' + (result.pluginRuns.tokens || 0)
      + (result.pluginRuns.cost ? ', cost=$' + result.pluginRuns.cost.toFixed(4) : ''))
  }
  if (result.errors && result.errors.length) lines.push('Notes: ' + result.errors.join('; '))
  return lines.join('\n')
}

/* ------------------------------------------------------------------ */
/* tool                                                                */
/* ------------------------------------------------------------------ */

function buildTool(hub) {
  const agentIds = () => hub.agents.map((agent) => agent.id)
  // Experimental surfaces stay in the code and on the panel, but only reach the
  // tool when someone opts in: a wide, half-used tool is harder to pick up than
  // a narrow one, and it dilutes what this plugin is actually good at.
  const experimental = Boolean(hub.config && hub.config.experimental)
  const actions = [
    'list', 'status', 'usage', 'models', 'set_model', 'refresh',
    'auto', 'pipeline', 'pipeline-status', 'pipeline-cancel',
    'think', 'execute', 'script', 'run', 'delegate', 'start', 'cancel',
    'board', 'sessions', 'reconcile',
  ]
  if (experimental) actions.push('mission', 'memory', 'skill', 'eval')
  return {
    name: 'agent_hub',
    description:
      'The local agent team on this machine: a brain plans, hands execute, you orchestrate. '
      + 'Start with action "list" to see which agents exist. '
      + 'Use "auto" when a task should be planned, reviewed, executed in parallel and verified without you driving each step — one goal, everything else default. '
      + '"pipeline" is the same loop with explicit control; "think"/"execute"/"run" are single handoffs; '
      + '"script" hands one command to a hand and returns its raw stdout. '
      + 'Long runs may take minutes: pass wait=false and poll with "status" or "pipeline-status".',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: {
          type: 'string',
          enum: actions,
          description: 'list = agents with roles, recent runs and the board. auto = one goal, all defaults, runs in the background (pass wait=true to block). pipeline = the same loop with explicit control (brain, hands, steps, worktree, reviews). think = plan only. execute = one task on a hand. script = run a file through a hand and return its raw stdout (dry previews the prompt). run = raw prompt (thread resumes that agent session). delegate = handoff with board. start = asynchronous run (returns runId immediately). status = one run by id. cancel = stop a run. pipeline-status/pipeline-cancel = poll or stop a background pipeline. usage = tokens/cost per agent. models/set_model = pricing and overrides. refresh = re-detect agents. sessions = persistent session pool. board = shared task board. reconcile = rebuild stats from the run history.',
        },
        runId: {
          type: 'string',
          description: 'For "status": run id to inspect.',
        },
        pipelineId: {
          type: 'string',
          description: 'For "pipeline-status": the id returned by a background pipeline (wait=false).',
        },
        days: {
          type: 'integer',
          description: 'For "usage": how many days to aggregate (1 = today, default 1, max 365).',
        },
        refresh: {
          type: 'boolean',
          description: 'For "usage": bypass the 60s cache and rescan now.',
        },
        thread: {
          type: 'string',
          description: 'Conversation thread id. The first call creates a persistent agent session; later calls with the same thread resume it (OpenCode/Codex/WorkBuddy). Use the same thread for follow-up questions or multi-step work.',
        },
        script: {
          type: 'string',
          description: 'For "script": absolute or cwd-relative path to the file to execute.',
        },
        code: {
          type: 'string',
          description: 'For "script": inline source. The hub writes it under its data dir and runs that file. Use instead of `script`.',
        },
        interpreter: {
          type: 'string',
          enum: ['python', 'pwsh', 'node', 'bash', 'cmd', 'none'],
          description: 'For "script": how to run the file (default python). "none" executes the file itself.',
        },
        dry: {
          type: 'boolean',
          description: 'For "script": return the command and the exact prompt that would be sent, without dispatching.',
        },
        noRetry: {
          type: 'boolean',
          description: 'For "script": disable the automatic retry with tighter framing after a detected refusal.',
        },
        note: {
          type: 'string',
          description: 'For "script": one factual line appended to the framing, e.g. what the script checks.',
        },
        sessionOp: {
          type: 'string',
          enum: ['list', 'prune', 'clear'],
          description: 'For "sessions": list the session pool, prune entries older than sessionTtlDays, or clear all.',
        },
        boardVersion: {
          type: 'integer',
          description: 'For board update: expected item version (CAS); if provided and stale the update is rejected.',
        },
        missionOp: {
          type: 'string',
          enum: ['create', 'list', 'status', 'run', 'approve', 'cancel', 'resume', 'rollback'],
          description: 'For "mission": durable mission operations (V2).',
        },
        missionId: {
          type: 'string',
          description: 'For mission: target mission id.',
        },
        goal: {
          type: 'string',
          description: 'For mission/eval: goal text (mission create).',
        },
        autonomy: {
          type: 'string',
          enum: ['suggest', 'supervised', 'pr-only', 'auto'],
          description: 'For mission: autonomy level (suggest = plan only; supervised = approve before execution; pr-only = keep branch for merge approval; auto = execute+merge).',
        },
        trigger: {
          type: 'string',
          enum: ['manual', 'once', 'interval'],
          description: 'For mission: trigger type (interval uses everyMinutes).',
        },
        everyMinutes: {
          type: 'integer',
          description: 'For mission interval trigger: minutes between runs.',
        },
        memoryOp: {
          type: 'string',
          enum: ['add', 'list', 'search', 'remove'],
          description: 'For "memory": add/list/search/remove durable project memory.',
        },
        memoryText: {
          type: 'string',
          description: 'For memory add: the note text.',
        },
        memoryId: {
          type: 'string',
          description: 'For memory remove: entry id.',
        },
        memoryKind: {
          type: 'string',
          description: 'For memory add: kind label (note/convention/pitfall/decision).',
        },
        skillOp: {
          type: 'string',
          enum: ['save', 'list', 'run'],
          description: 'For "skill": save a plan as a reusable skill, list skills, or replay one.',
        },
        skillId: {
          type: 'string',
          description: 'For skill run: skill id or name.',
        },
        skillName: {
          type: 'string',
          description: 'For skill save: a short name.',
        },
        skillPlan: {
          type: 'string',
          description: 'For skill save: the JSON plan text to reuse.',
        },
        evalOp: {
          type: 'string',
          enum: ['run', 'list'],
          description: 'For "eval": run a golden suite or list recent eval results.',
        },
        evalSuite: {
          type: 'string',
          description: 'For eval run: suite name (defined in evals.json).',
        },
        evalLimit: {
          type: 'integer',
          description: 'For eval run: max tasks.',
        },
        free: {
          type: 'boolean',
          description: 'For "models": only show models whose catalog price is zero (free).',
        },
        model: {
          type: 'string',
          description: 'For "set_model": the model id to use, e.g. "opencode/glm-5.3-flash-free#max" (with #max for maximum reasoning). Empty string restores the default.',
        },
        agent: {
          type: 'string',
          description: 'Agent id from action "list" (for example "kimi", "codex", "opencode"). For "think"/"pipeline" this is the brain; for "execute" this is the hand.',
        },
        hand: {
          type: 'string',
          description: 'For "pipeline": the hands agent id to execute steps (default: first available hands agent, e.g. opencode or workbuddy).',
        },
        maxSteps: {
          type: 'integer',
          description: 'For "pipeline": maximum number of [EXECUTE] steps to run (1-8, default 3).',
        },
        review: {
          type: 'boolean',
          description: 'For "pipeline": ask the brain to review the execution reports at the end (default false).',
        },
        prompt: {
          type: 'string',
          description: 'The goal for "pipeline", the question for "think", or the concrete task for "execute", "run" and "delegate". Include every fact the other agent needs: it does not see this conversation.',
        },
        wait: {
          type: 'boolean',
          description: 'For think/execute/run/delegate: wait for the result before returning (default true).',
        },
        timeoutMs: {
          type: 'integer',
          minimum: 60000,
          maximum: 900000,
          description: 'For think/execute/run/delegate: maximum wait in milliseconds (60000-900000, default from the plugin config).',
        },
        cwd: {
          type: 'string',
          description: 'Working directory for the other agent (defaults to the Host process directory). For pipeline, this is also the git repository root used for worktree isolation.',
        },
        worktree: {
          type: 'string',
          enum: ['auto', 'off', 'always'],
          description: 'For pipeline: isolate parallel steps in separate git worktrees/branches ("auto" = only when a batch has 2+ parallel steps; requires a clean git repo and git installed; "always" = also isolate single steps; "off" = disable).',
        },
        planReview: {
          type: 'string',
          enum: ['auto', 'off', 'always'],
          description: 'Mode A plan review: an independent critic (another brain) reviews the JSON plan, then the author revises it. "auto" = only for multi-step/risky plans, "always" = every plan, "off" = disabled.',
        },
        diffReview: {
          type: 'string',
          enum: ['auto', 'off', 'always'],
          description: 'Mode B diff review: after execution, an independent critic reviews the actual git diff (requires a git repo). "auto" = multi-step pipelines only.',
        },
        critic: {
          type: 'string',
          description: 'For planReview: agent id of the critic (defaults to another available brain, e.g. kimi when codex drafts).',
        },
        force: {
          type: 'boolean',
          description: 'For cancel/pipeline-cancel: allow cancelling a run/pipeline owned by another DSH session.',
        },
        runId: {
          type: 'string',
          description: 'For cancel: the run id.',
        },
        boardOp: {
          type: 'string',
          enum: ['list', 'add', 'update', 'remove'],
          description: 'For board: list, add, update or remove one task.',
        },
        id: {
          type: 'string',
          description: 'For board update/remove: the task id.',
        },
        title: {
          type: 'string',
          description: 'For board add: task title.',
        },
        owner: {
          type: 'string',
          description: 'For board add/update: owner name, for example "dsh" or "kimi".',
        },
        status: {
          type: 'string',
          enum: BOARD_STATUSES,
          description: 'For board add/update: todo, doing, done or blocked.',
        },
        notes: {
          type: 'string',
          description: 'For board add/update: free-form notes.',
        },
      },
      required: ['action'],
    },
    timeoutMs: 600_000,
    output: {
      schema: {
        type: 'object',
        additionalProperties: true,
        properties: {
          ok: { type: 'boolean' },
          summary: { type: 'string' },
        },
      },
      render: (_args, value) => [{ type: 'text', text: summarize(value) }],
    },
    presentCall: (args) => ({
      card: 'generic',
      title: 'Agent Hub · ' + String(args && args.action),
      kind: 'execute',
      rawInput: args,
    }),
    async execute(args) {
      const input = args && typeof args === 'object' ? args : {}
      const action = String(input.action || 'list')
      try {
        if (action === 'list') {
          const snapshot = hub.snapshot()
          const agents = snapshot.agents.map((agent) => ({
            id: agent.id,
            name: agent.name,
            available: agent.available,
            running: agent.running,
            role: agent.role,
            model: agent.model,
            executable: agent.executable,
          }))
          const roleTag = (role) => role === 'brain' ? '(brain)' : role === 'hand' ? '(hands)' : role === 'both' ? '(brain+hands)' : ''
          const lines = [
            'Roles: brain=' + (snapshot.roles.brain.join('/') || 'none') + ' | hands=' + (snapshot.roles.hands.join('/') || 'none'),
            'Agents: ' + (agents.length ? agents.map((agent) => agent.id + roleTag(agent.role) + (agent.available ? '' : ' (missing)') + (agent.running ? ' [running]' : '')).join(', ') : 'none detected'),
          ]
          const items = snapshot.board.items
          lines.push('Board: ' + (items.length ? items.map((item) => '[' + item.status + '] ' + item.title).join(' | ') : 'empty'))
          const running = snapshot.runs.filter((run) => run.status === 'running')
          if (running.length) lines.push('Running: ' + running.map((run) => run.agentId + '#' + run.id + (run.owner ? '@' + run.owner : '')).join(', '))
          return {
            ok: true,
            summary: lines.join('\n'),
            agents,
            roles: snapshot.roles,
            runs: snapshot.runs.slice(0, 10),
            board: snapshot.board,
            boardPath: snapshot.boardPath,
          }
        }

        if (action === 'usage') {
          const result = await hub.usage({ days: input.days, refresh: input.refresh === true })
          return { ok: true, summary: summarizeUsage(result), usage: result }
        }

        if (action === 'status') {
          const runId = String(input.runId || '')
          const run = hub.findRun(runId)
          if (!run) throw new Error('unknown run id: ' + runId)
          const view = hub.runView(run)
          return {
            ok: run.status === 'done',
            summary: run.agentName + ' [' + run.status + ']' + (run.error ? ' ' + run.error : '')
              + (view.thread ? ' | thread=' + view.thread : '')
              + (view.sessionMode ? ' | session=' + view.sessionMode : '')
              + '\n' + cleanText(run.output).slice(0, 4000),
            run: view,
          }
        }

        if (action === 'reconcile') {
          const result = hub.reconcileStats()
          const lines = Object.keys(result.agents).sort().map((agentId) => {
            const bucket = result.agents[agentId]
            return agentId + ': runs=' + bucket.runs + ' success=' + bucket.success + ' failure=' + bucket.failure
          })
          return {
            ok: true,
            summary: 'Rebuilt stats from ' + result.records + ' history record(s); agents '
              + result.before + ' -> ' + Object.keys(result.agents).length + '.\n' + lines.join('\n'),
            stats: result.agents,
          }
        }

        if (action === 'sessions') {
          const sessionOp = String(input.sessionOp || 'list')
          if (sessionOp === 'clear') {
            hub.threads = {}
            saveSessions(hub.sessionsFile, hub.threads)
            return { ok: true, summary: 'Cleared the persistent session pool.' }
          }
          if (sessionOp === 'prune') {
            const removed = hub.pruneSessions()
            return { ok: true, summary: 'Pruned ' + removed + ' stale session(s) (TTL ' + hub.sessionTtlDays + 'd).' }
          }
          const wanted = String(input.thread || '')
          const threads = wanted ? [wanted] : Object.keys(hub.threads)
          const usage = hub.threadUsage()
          const lines = []
          for (const thread of threads) {
            const bucket = hub.threads[thread]
            if (!bucket) continue
            const stat = usage.get(thread)
            const detail = stat
              ? ' (runs=' + stat.runs + ', last=' + formatClock(stat.last) + (stat.runs > 1 ? ', resumable' : '') + ')'
              : ' (runs=0)'
            lines.push(thread + detail + ': ' + Object.keys(bucket)
                .map((agentId) => agentId + '=' + bucket[agentId].sessionId + (bucket[agentId].owner ? '@' + bucket[agentId].owner : ''))
                .join(', '))
          }
          return {
            ok: true,
            summary: lines.length
              ? 'Persistent sessions:\n' + lines.join('\n')
              : (wanted ? 'No session for thread "' + wanted + '" yet.' : 'No persistent sessions yet.'),
            threads: hub.threads,
          }
        }

        if (action === 'models') {
          const agentId = String(input.agent || 'opencode')
          const result = await hub.listModels(agentId, { freeOnly: input.free === true })
          const lines = [
            'Models for ' + result.agent + ' — configured: ' + (result.configuredModel || '(provider default)')
              + ' | ' + (result.freeCount ? 'free ' + result.freeCount + '/' + result.total : (result.quotaCount ? 'quota ' + result.quotaCount + '/' + result.total : 'free 0/' + result.total))
              + ' | price source: ' + result.source,
            ...result.models.map((model) => {
              const price = model.cost
                ? 'in=$' + model.cost.input + ' out=$' + model.cost.output + (model.cost.cache_read != null ? ' cache=$' + model.cost.cache_read : '')
                : 'price=unknown'
              const reasoning = model.efforts && model.efforts.length
                ? ' reasoning=' + JSON.stringify(model.efforts)
                : (model.reasoning ? ' reasoning=yes' : '')
              return (model.free ? '[FREE] ' : (model.cost ? '[PAID] ' : '[QUOTA] ')) + model.value + ' — ' + price + reasoning
            }),
          ]
          return {
            ok: true,
            summary: lines.join('\n'),
            models: result.models,
            configuredModel: result.configuredModel,
            source: result.source,
            freeCount: result.freeCount,
            total: result.total,
          }
        }

        if (action === 'set_model') {
          const agentId = String(input.agent || '')
          const value = hub.setModel(agentId, String(input.model || ''))
          return {
            ok: true,
            summary: 'Model for ' + agentId + ' set to ' + (value || '(default)') + ' — persisted to ' + hub.modelsFile,
            model: value,
            snapshot: hub.snapshot(),
          }
        }

        if (action === 'refresh') {
          hub.refreshAgents()
          await Promise.all(hub.agents.filter((agent) => agent.available).map((agent) => hub.probe(agent.id)))
          const snapshot = hub.snapshot()
          return {
            ok: true,
            summary: 'Detected: ' + snapshot.agents.map((agent) => agent.id + (agent.available ? '' : ' (missing)')).join(', '),
            agents: snapshot.agents,
          }
        }

        if (action === 'auto') {
          const goal = String(input.prompt || '')
          if (!goal.trim()) throw new Error('auto needs a goal in `prompt`')
          // Everything else stays default: brain, hands, step count, plan review,
          // worktree and diff review all resolve from config on their own.
          const options = { cwd: input.cwd, timeoutMs: input.timeoutMs }
          if (input.wait === true) {
            const result = await hub.pipeline(goal, options)
            return {
              ok: result.ok,
              summary: summarizePipeline(result),
              pipeline: result,
              runs: result.steps ? result.steps.map((step) => step.run) : [],
              board: hub.board.snapshot(),
            }
          }
          const entry = hub.startPipeline(goal, options)
          return {
            ok: true,
            summary: 'Auto pipeline started: ' + entry.id
              + '\nBrain, hands, steps and reviews are all defaults.'
              + '\nPoll with action="pipeline-status" pipelineId="' + entry.id + '".',
            pipelineId: entry.id,
          }
        }

        if (action === 'pipeline') {
          const pipelineOptions = {
            agent: input.agent,
            hand: input.hand,
            maxSteps: input.maxSteps,
            review: input.review,
            timeoutMs: input.timeoutMs,
            worktree: input.worktree,
            cwd: input.cwd,
            planReview: input.planReview,
            critic: input.critic,
            diffReview: input.diffReview,
          }
          if (input.wait === false) {
            const entry = hub.startPipeline(String(input.prompt || ''), pipelineOptions)
            return {
              ok: true,
              summary: 'Pipeline started in the background: ' + entry.id
                + '\nPoll with action="pipeline-status" pipelineId="' + entry.id + '".',
              pipelineId: entry.id,
            }
          }
          const result = await hub.pipeline(String(input.prompt || ''), pipelineOptions)
          return {
            ok: result.ok,
            summary: summarizePipeline(result),
            pipeline: result,
            runs: result.steps ? result.steps.map((step) => step.run) : [],
            board: hub.board.snapshot(),
          }
        }

        if (action === 'pipeline-status') {
          const entry = hub.pipelineStatus(input.pipelineId)
          if (!entry) throw new Error('unknown pipeline id: ' + input.pipelineId)
          const summary = entry.status === 'done'
            ? summarizePipeline(entry.result)
            : 'Pipeline ' + entry.status + ' (id=' + entry.id + ')' + (entry.error ? ': ' + entry.error : '')
          return { ok: entry.status === 'done', summary, status: entry.status, pipeline: entry.result }
        }

        if (action === 'think' || action === 'execute') {
          const role = action === 'think' ? 'brain' : 'hand'
          const requested = String(input.agent || '')
          const target = requested ? hub.findAgent(requested) : hub.defaultAgentFor(role)
          if (!target) throw new Error('no ' + (role === 'brain' ? 'brain' : 'hands') + ' agent configured; set config.roles')
          if (!target.available) throw new Error((role === 'brain' ? 'brain' : 'hands') + ' agent "' + target.id + '" is unavailable')
          const body = String(input.prompt || '')
          if (!body.trim()) throw new Error('prompt must be a non-empty string')
          const composed = action === 'think'
            ? composeThinkPrompt(body, hub.memoryContext(input.cwd || process.cwd(), body))
            : composeHandPrompt(hub.board, body, target.name, hub.memoryContext(input.cwd || process.cwd(), body))
          const run = await hub.start(target.id, composed, { cwd: input.cwd, timeoutMs: input.timeoutMs, thread: input.thread })
          const final = input.wait === false ? run : await hub.waitFor(run, Number(input.timeoutMs) || hub.timeoutMs)
          const label = action === 'think' ? target.name + ' (brain)' : target.name + ' (hands)'
          const cost = costLine(final)
          return {
            ok: final.status === 'done',
            role: target.id,
            summary: (final.status === 'done'
              ? label + ':\n' + cleanText(final.output).slice(0, 20000)
              : label + ' ' + final.status + ': ' + (final.error || '') + '\n' + (cleanText(final.output) || cleanText(final.stderr)).slice(0, 4000))
              + (cost ? '\n' + cost : ''),
            run: hub.runView(final),
          }
        }

        if (action === 'start') {
          const agentId = String(input.agent || '')
          const run = await hub.start(agentId, String(input.prompt || ''), {
            cwd: input.cwd,
            timeoutMs: input.timeoutMs,
            thread: input.thread,
          })
          return {
            ok: true,
            summary: 'Started ' + run.agentName + ' run id=' + run.id
              + (run.thread ? ' thread=' + run.thread : '')
              + '\nPoll with action="status" runId="' + run.id + '", cancel with action="cancel".',
            run: hub.runView(run),
          }
        }

        if (action === 'script') {
          const result = await hub.scriptRun({
            script: input.script,
            code: input.code,
            interpreter: input.interpreter,
            agent: input.agent,
            cwd: input.cwd,
            thread: input.thread,
            timeoutMs: input.timeoutMs,
            note: input.note,
            dry: input.dry === true,
            noRetry: input.noRetry === true,
          })

          if (result.dry) {
            return {
              ok: true,
              summary: 'Script dry run — nothing dispatched.\n\nscript : ' + result.script
                + (result.created ? '  (written from `code`)' : '')
                + '\ncommand: ' + result.command
                + '\n\n--- prompt that would be sent to the hand ---\n' + result.prompt,
              script: result.script,
              command: result.command,
              prompt: result.prompt,
            }
          }

          const run = result.run
          const stdout = cleanText(run.output)
          const stderr = cleanText(run.stderr)
          const elapsed = run.finishedAt && run.startedAt ? run.finishedAt - run.startedAt : 0
          const head = 'Script ' + (result.ok ? 'OK' : 'FAILED')
            + '  agent=' + result.agent.id
            + '  interp=' + String(input.interpreter || 'python')
            + '  exit=' + String(run.exitCode)
            + '  ' + elapsed + 'ms'
            + (result.refused ? '  REFUSED' : '')
            + (result.retried ? '  (retried with tighter framing)' : '')
          return {
            ok: result.ok,
            summary: head
              + '\nscript : ' + result.script
              + '\ncommand: ' + result.command
              + '\n\n--- stdout ---\n' + (stdout || '(empty)')
              + '\n\n--- stderr ---\n' + (stderr || '(empty)'),
            runId: run.id,
            script: result.script,
            command: result.command,
            refused: result.refused,
            retried: result.retried,
            exitCode: run.exitCode,
            stdout: stdout.slice(0, 30000),
            stderr: stderr.slice(0, 8000),
            run: hub.runView(run),
          }
        }

        if (action === 'run' || action === 'delegate') {
          const agentId = String(input.agent || '')
          const prompt = String(input.prompt || '')
          if (action === 'delegate') {
            const agent = hub.findAgent(agentId)
            const composed = composeDelegation(hub.board, prompt, agent ? agent.name : agentId)
            const run = await hub.start(agentId, composed, { cwd: input.cwd, timeoutMs: input.timeoutMs, thread: input.thread })
            const final = input.wait === false ? run : await hub.waitFor(run, Number(input.timeoutMs) || hub.timeoutMs)
            const cost = costLine(final)
            return {
              ok: final.status === 'done',
              summary: (final.status === 'done'
                ? final.agentName + ' finished the task:\n' + cleanText(final.output).slice(0, 20000)
                : final.agentName + ' did not finish (' + final.status + '): ' + (final.error || '') + '\n' + (cleanText(final.output) || cleanText(final.stderr)).slice(0, 4000))
                + (cost ? '\n' + cost : ''),
              run: hub.runView(final),
            }
          }
          const run = await hub.start(agentId, prompt, { cwd: input.cwd, timeoutMs: input.timeoutMs, thread: input.thread })
          const final = input.wait === false ? run : await hub.waitFor(run, Number(input.timeoutMs) || hub.timeoutMs)
          const cost = costLine(final)
          return {
            ok: final.status === 'done',
            summary: (final.agentName + ' [' + final.status + ']:\n' + [final.error ? '(' + final.error + ')' : '', cleanText(final.output) || cleanText(final.stderr) || ''].filter(Boolean).join('\n'))
              + (cost ? '\n' + cost : ''),
            run: hub.runView(final),
          }
        }

        if (action === 'cancel') {
          const runId = String(input.runId || '')
          const run = hub.runs.find((item) => item.id === runId)
          if (!run) return { ok: false, summary: 'No run ' + runId }
          if (run.owner && run.owner !== hub.owner && input.force !== true) {
            throw new Error('run belongs to another session (' + run.owner + '); pass force:true to cancel it')
          }
          const cancelled = hub.cancel(runId)
          return { ok: cancelled, summary: cancelled ? 'Cancelled run ' + runId : 'Run is not running: ' + runId }
        }

        if (action === 'pipeline-cancel') {
          const pipelineId = String(input.pipelineId || '')
          const entry = hub.pipelineStatus(pipelineId)
          if (!entry) throw new Error('unknown pipeline id: ' + pipelineId)
          if (entry.owner && entry.owner !== hub.owner && input.force !== true) {
            throw new Error('pipeline belongs to another session (' + entry.owner + '); pass force:true to cancel it')
          }
          const cancelled = hub.cancelPipeline(pipelineId)
          return {
            ok: cancelled,
            summary: cancelled
              ? 'Cancelled pipeline ' + pipelineId + ' (' + (entry.cancelledRuns || 0) + ' running run(s) stopped)'
              : 'No pipeline ' + pipelineId,
            status: hub.pipelineStatus(pipelineId),
          }
        }

        if (action === 'board') {
          const op = String(input.boardOp || 'list')
          if (op === 'list') {
            const snapshot = hub.board.snapshot()
            return {
              ok: true,
              summary: snapshot.items.length
                ? snapshot.items.map((item) => '[' + item.status + '] ' + item.title + (item.owner ? ' @' + item.owner : '') + ' (' + item.id + ')').join('\n')
                : 'The shared task board is empty.',
              board: snapshot,
              boardPath: hub.boardFile,
            }
          }
          if (op === 'add') {
            const item = hub.board.add({ title: input.title, owner: input.owner, status: input.status, notes: input.notes })
            return { ok: true, summary: 'Added board task ' + item.id + ': ' + item.title, task: item, board: hub.board.snapshot() }
          }
          if (op === 'update') {
            const item = hub.board.update(String(input.id || ''), {
              title: input.title, owner: input.owner, status: input.status, notes: input.notes,
            }, input.boardVersion)
            return { ok: true, summary: 'Updated board task ' + item.id + ': [' + item.status + '] ' + item.title, task: item, board: hub.board.snapshot() }
          }
          if (op === 'remove') {
            hub.board.remove(String(input.id || ''))
            return { ok: true, summary: 'Removed board task ' + String(input.id), board: hub.board.snapshot() }
          }
          throw new Error('unknown boardOp: ' + op)
        }

        if (action === 'mission') {
          const op = String(input.missionOp || 'list')
          if (op === 'create') {
            const mission = hub.missionCreate({
              goal: input.goal || input.prompt,
              cwd: input.cwd,
              autonomy: input.autonomy,
              trigger: { type: input.trigger || 'manual', everyMinutes: input.everyMinutes },
            })
            return {
              ok: true,
              summary: 'Mission ' + mission.id + ' created [' + mission.autonomy + '] — ' + mission.goal.slice(0, 120),
              mission: hub.missionView(mission),
            }
          }
          if (op === 'list') {
            return {
              ok: true,
              summary: hub.missions.length
                ? hub.missions.slice(0, 50).map((mission) => '[' + mission.status + '] ' + mission.id + ' (' + mission.autonomy + ') ' + mission.goal.slice(0, 100)).join('\n')
                : 'No missions yet.',
              missions: hub.missions.slice(0, 50).map((mission) => hub.missionView(mission)),
            }
          }
          const missionId = String(input.missionId || '')
          const mission = hub.findMission(missionId)
          if (!mission) throw new Error('unknown mission: ' + missionId)
          if (op === 'status') {
            return { ok: true, summary: JSON.stringify(hub.missionView(mission), null, 2).slice(0, 8000), mission: hub.missionView(mission) }
          }
          if (op === 'run') {
            if (input.wait === false) {
              hub.missionRun(mission.id).catch(() => {})
              return { ok: true, summary: 'Mission ' + mission.id + ' started in the background.', mission: hub.missionView(mission) }
            }
            const view = await hub.missionRun(mission.id)
            return { ok: view.status === 'done' || view.status === 'awaiting_approval' || view.status === 'awaiting_merge', summary: 'Mission ' + mission.id + ' → ' + view.status + (view.lastError ? ': ' + view.lastError : ''), mission: view }
          }
          if (op === 'approve') {
            const view = await hub.missionApprove(mission.id, input.notes || input.prompt)
            return { ok: view.status === 'done', summary: 'Mission ' + mission.id + ' → ' + view.status, mission: view }
          }
          if (op === 'cancel') {
            hub.missionCancel(mission.id)
            return { ok: true, summary: 'Mission ' + mission.id + ' cancelled.', mission: hub.missionView(mission) }
          }
          if (op === 'resume') {
            const view = await hub.missionResume(mission.id)
            return { ok: view.status === 'done', summary: 'Mission ' + mission.id + ' → ' + view.status, mission: view }
          }
          if (op === 'rollback') {
            const view = await hub.missionRollback(mission.id)
            return { ok: true, summary: 'Mission ' + mission.id + ' rolled back.', mission: view }
          }
          throw new Error('unknown mission op: ' + op)
        }

        if (action === 'memory') {
          const op = String(input.memoryOp || 'list')
          if (op === 'add') {
            const entry = hub.memoryAdd({ text: input.memoryText, kind: input.memoryKind, cwd: input.cwd, tags: input.tags })
            return { ok: true, summary: 'Memory added: ' + entry.id, entry }
          }
          if (op === 'remove') {
            const removed = hub.memoryRemove(String(input.memoryId || ''))
            return { ok: removed, summary: removed ? 'Memory removed.' : 'Memory not found.' }
          }
          if (op === 'search') {
            const context = hub.memoryContext(input.cwd || process.cwd(), input.memoryText || input.prompt || '')
            return { ok: true, summary: context || 'No relevant memory.', context }
          }
          const entries = hub.memoryList(input.cwd)
          return {
            ok: true,
            summary: entries.length ? entries.slice(0, 30).map((entry) => '[' + (entry.kind || 'note') + '] ' + entry.text.slice(0, 160) + ' (' + entry.id + ')').join('\n') : 'Memory is empty.',
            entries,
          }
        }

        if (action === 'skill') {
          const op = String(input.skillOp || 'list')
          if (op === 'save') {
            const skill = hub.skillSave({ name: input.skillName, goal: input.goal || input.prompt, plan: input.skillPlan, cwd: input.cwd })
            return { ok: true, summary: 'Skill saved: ' + skill.name + ' (' + skill.id + ')', skill }
          }
          if (op === 'run') {
            const view = await hub.skillRun(input.skillId || input.skillName || '', {
              cwd: input.cwd,
              autonomy: input.autonomy,
              goal: input.goal,
            })
            return { ok: view.status === 'done', summary: 'Skill run → mission ' + view.id + ' [' + view.status + ']', mission: view }
          }
          return {
            ok: true,
            summary: hub.skills.length ? hub.skills.map((skill) => skill.name + ' (' + skill.id + ', uses=' + (skill.uses || 0) + ')').join('\n') : 'No skills saved.',
            skills: hub.skills,
          }
        }

        if (action === 'eval') {
          const op = String(input.evalOp || 'list')
          if (op === 'run') {
            const run = hub.evalRun(String(input.evalSuite || ''), { limit: input.evalLimit })
            if (input.wait === false) {
              return { ok: true, summary: 'Eval started: ' + run.runId, evalRunId: run.runId }
            }
            const summary = await run.promise
            return {
              ok: summary.failed === 0,
              summary: 'Eval ' + summary.suite + ': ' + summary.passed + '/' + summary.tasks + ' passed ('
                + (summary.passRate * 100).toFixed(1) + '%), cost=$' + summary.totalCost.toFixed(4)
                + ', ' + (summary.totalMs / 1000).toFixed(1) + 's',
              eval: summary,
            }
          }
          return { ok: true, summary: hub.evalSummary().length ? hub.evalSummary().map((item) => item.suite + ': ' + item.passed + '/' + item.tasks + ' @' + new Date(item.at).toLocaleString()).join('\n') : 'No eval runs yet.', results: hub.evalSummary() }
        }

        throw new Error('unknown action: ' + action + ' (known: ' + ['list', 'status', 'usage', 'sessions', 'models', 'set_model', 'run', 'start', 'think', 'execute', 'pipeline', 'pipeline-status', 'pipeline-cancel', 'delegate', 'board', 'refresh', 'cancel', 'mission', 'memory', 'skill', 'eval'].join(', ') + ')')
      } catch (error) {
        return {
          ok: false,
          summary: 'Agent Hub error: ' + String((error && error.message) || error) + (['run', 'delegate', 'think', 'execute', 'pipeline', 'set_model'].indexOf(action) >= 0
            ? '\nKnown agents: ' + (agentIds().join(', ') || 'none detected')
            : ''),
        }
      }
    },
  }
}

/* ------------------------------------------------------------------ */
/* HTTP panel API                                                      */
/* ------------------------------------------------------------------ */

function readBody(req, limit = 1_000_000) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > limit) {
        reject(new Error('request body too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8')
      if (!text) return resolve({})
      try { resolve(JSON.parse(text)) } catch (error) { reject(new Error('invalid JSON body')) }
    })
    req.on('error', reject)
  })
}

function sendJson(res, status, value) {
  const body = JSON.stringify(value)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  })
  res.end(body)
}

function authorize(ctx, req) {
  const connection = getService(ctx, 'connection')
  if (connection && typeof connection.admit === 'function') {
    try {
      const admission = connection.admit({ headers: req.headers })
      if (admission && admission.peer) return { ok: true }
      if (admission && admission.rejection) return { ok: false, status: admission.rejection }
    } catch (error) {
      /* fall back to the loopback check below */
    }
  }
  const address = req.socket && req.socket.remoteAddress
  const loopback = address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1'
  return loopback ? { ok: true } : { ok: false, status: 403 }
}

function handleHttp(ctx, hub, req, res) {
  const auth = authorize(ctx, req)
  if (!auth.ok) {
    sendJson(res, auth.status || 403, { ok: false, error: 'not authorized' })
    return
  }
  const url = new URL(req.url || '/', 'http://agent-hub.local')
  const path = url.pathname
  const action = path.startsWith('/agent-hub/') ? path.slice('/agent-hub/'.length) : ''
  const method = req.method || 'GET'

  const finish = (work) => {
    Promise.resolve()
      .then(work)
      .then((value) => {
        if (!res.writableEnded) sendJson(res, 200, value)
      })
      .catch((error) => {
        if (!res.writableEnded) sendJson(res, 200, { ok: false, error: String((error && error.message) || error) })
      })
  }

  if (method === 'GET' && (action === 'state' || action === '')) {
    const lite = url.searchParams.get('lite') === '1'
    finish(() => ({ ok: true, snapshot: hub.snapshot({ lite }) }))
    return
  }

  if (method === 'GET' && action === 'run-detail') {
    const id = String(url.searchParams.get('id') || '')
    const run = hub.runs.find((candidate) => candidate.id === id)
    if (!run) {
      res.writeHead(404, { 'content-type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ ok: false, error: 'unknown run id' }))
      return
    }
    finish(() => ({ ok: true, run: hub.runView(run) }))
    return
  }

  if (method === 'GET' && action === 'pipeline-status') {
    const id = String(url.searchParams.get('id') || '')
    const entry = hub.pipelineStatus(id)
    if (!entry) {
      res.writeHead(404, { 'content-type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ ok: false, error: 'unknown pipeline id' }))
      return
    }
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify({ ok: entry.status === 'done', status: entry.status, pipeline: entry.result, error: entry.error }))
    return
  }

  if (method === 'GET' && action === 'missions') {
    finish(() => ({ ok: true, missions: hub.missions.map((mission) => hub.missionView(mission)), autonomyLevels: AUTONOMY_LEVELS }))
    return
  }

  if (method === 'GET' && action === 'memory') {
    finish(() => ({ ok: true, entries: hub.memoryList(url.searchParams.get('cwd') || '') }))
    return
  }

  if (method === 'GET' && action === 'skills') {
    finish(() => ({ ok: true, skills: hub.skills }))
    return
  }

  if (method === 'GET' && action === 'evals') {
    finish(() => ({ ok: true, results: hub.evalSummary() }))
    return
  }

  if (method === 'POST' && action === 'mission') {
    finish(async () => {
      const op = String(body.op || 'list')
      if (op === 'create') {
        const mission = hub.missionCreate({
          goal: body.goal,
          cwd: body.cwd,
          autonomy: body.autonomy,
          trigger: { type: body.trigger || 'manual', everyMinutes: body.everyMinutes },
        })
        return { ok: true, mission: hub.missionView(mission) }
      }
      if (op === 'list') {
        return { ok: true, missions: hub.missions.map((mission) => hub.missionView(mission)) }
      }
      const mission = hub.findMission(String(body.id || ''))
      if (!mission) return { ok: false, error: 'unknown mission' }
      if (op === 'run') return { ok: true, mission: await hub.missionRun(mission.id) }
      if (op === 'approve') return { ok: true, mission: await hub.missionApprove(mission.id, body.notes) }
      if (op === 'cancel') {
        hub.missionCancel(mission.id)
        return { ok: true, mission: hub.missionView(mission) }
      }
      if (op === 'resume') return { ok: true, mission: await hub.missionResume(mission.id) }
      if (op === 'rollback') return { ok: true, mission: await hub.missionRollback(mission.id) }
      return { ok: false, error: 'unknown mission op' }
    })
    return
  }

  if (method === 'POST' && action === 'memory') {
    finish(() => {
      const op = String(body.op || 'list')
      if (op === 'add') return { ok: true, entry: hub.memoryAdd({ text: body.text, kind: body.kind, cwd: body.cwd, tags: body.tags }) }
      if (op === 'remove') return { ok: hub.memoryRemove(String(body.id || '')), entries: hub.memoryList(body.cwd) }
      return { ok: true, entries: hub.memoryList(body.cwd) }
    })
    return
  }

  if (method === 'POST' && action === 'eval') {
    finish(async () => {
      const run = hub.evalRun(String(body.suite || ''), { limit: body.limit })
      if (body.wait === false) return { ok: true, evalRunId: run.runId }
      return { ok: true, eval: await run.promise }
    })
    return
  }

  if (method === 'GET' && action === 'usage') {
    const days = Number(url.searchParams.get('days') || 1)
    const refresh = url.searchParams.get('refresh') === 'true'
    finish(async () => {
      const result = await hub.usage({ days, refresh })
      return { ok: true, usage: result, summary: summarizeUsage(result) }
    })
    return
  }

  if (method === 'GET' && action === 'models') {
    const agentId = url.searchParams.get('agent') || 'opencode'
    const freeOnly = url.searchParams.get('free') === 'true'
    finish(async () => {
      const result = await hub.listModels(agentId, { freeOnly })
      return { ok: true, ...result }
    })
    return
  }

  if (method !== 'POST') {
    sendJson(res, 405, { ok: false, error: 'POST required' })
    return
  }

  finish(async () => {
    const body = await readBody(req)
    if (action === 'set-model' || action === 'set_model') {
      const agentId = String(body.agentId || body.agent || '')
      const model = hub.setModel(agentId, String(body.model || ''))
      return { ok: true, model, snapshot: hub.snapshot() }
    }
    if (action === 'pipeline') {
      const goal = String(body.goal || body.prompt || '')
      const pipelineOptions = {
        agent: body.agent,
        hand: body.hand,
        maxSteps: body.maxSteps,
        review: body.review,
        timeoutMs: body.timeoutMs,
        worktree: body.worktree,
        cwd: body.cwd,
        planReview: body.planReview,
        critic: body.critic,
        diffReview: body.diffReview,
      }
      if (body.wait === false) {
        const entry = hub.startPipeline(goal, pipelineOptions)
        return { ok: true, pipelineId: entry.id, status: entry.status, snapshot: hub.snapshot() }
      }
      const result = await hub.pipeline(goal, pipelineOptions)
      return {
        ok: result.ok,
        summary: summarizePipeline(result),
        pipeline: result,
        snapshot: hub.snapshot(),
      }
    }
    if (action === 'start') {
      const run = await hub.start(String(body.agentId || body.agent || ''), String(body.prompt || ''), {
        cwd: body.cwd,
        timeoutMs: body.timeoutMs,
        thread: body.thread,
      })
      return { ok: true, run: hub.runView(run), snapshot: hub.snapshot() }
    }
    if (action === 'pipeline-cancel') {
      const id = String(body.pipelineId || '')
      const entry = hub.pipelineStatus(id)
      if (!entry) return { ok: false, error: 'unknown pipeline id' }
      const cancelled = hub.cancelPipeline(id)
      return { ok: cancelled, status: hub.pipelineStatus(id), snapshot: hub.snapshot() }
    }
    if (action === 'run') {
      const run = await hub.start(String(body.agentId || ''), String(body.prompt || ''), { cwd: body.cwd, timeoutMs: body.timeoutMs, thread: body.thread })
      return { ok: true, run: hub.runView(run), snapshot: hub.snapshot() }
    }
    if (action === 'cancel') {
      return { ok: hub.cancel(String(body.runId || '')), snapshot: hub.snapshot() }
    }
    if (action === 'refresh' || action === 'probe') {
      if (action === 'refresh' || !body.agentId) {
        hub.refreshAgents()
        await Promise.all(hub.agents.filter((agent) => agent.available).map((agent) => hub.probe(agent.id)))
      } else {
        await hub.probe(String(body.agentId))
      }
      return { ok: true, snapshot: hub.snapshot() }
    }
    if (action === 'board') {
      const op = String(body.op || 'list')
      if (op === 'add') hub.board.add({ title: body.title, owner: body.owner, status: body.status, notes: body.notes })
      else if (op === 'update') hub.board.update(String(body.id || ''), body.patch && typeof body.patch === 'object' ? body.patch : {}, body.version)
      else if (op === 'remove') hub.board.remove(String(body.id || ''))
      else if (op !== 'list') throw new Error('unknown board op: ' + op)
      return { ok: true, snapshot: hub.snapshot() }
    }
    throw new Error('unknown Agent Hub action: ' + action)
  })
}

/* ------------------------------------------------------------------ */
/* plugin entry                                                        */
/* ------------------------------------------------------------------ */

export function apply(ctx, config) {
  const hub = new Hub(ctx, config)

  ctx.effect(() => {
    return () => {
      try { hub.dispose() } catch (error) { /* ignore */ }
    }
  })

  if (typeof ctx.tools === 'object' && ctx.tools && typeof ctx.tools.register === 'function') {
    ctx.effect(() => ctx.tools.register(buildTool(hub)))
  }

  const webServer = getService(ctx, 'webServer')
  if (webServer && typeof webServer.register === 'function') {
    ctx.effect(() => webServer.register({
      kind: 'prefix',
      path: '/agent-hub',
      handler: (req, res) => handleHttp(ctx, hub, req, res),
    }))
  }

  ctx.logger.info('Agent Hub ready: %d agent(s), board at %s',
    hub.agents.filter((agent) => agent.available).length, hub.boardFile)
}

