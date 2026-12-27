// TeXGPT eval runner. Drives the real AiAssistRunManager (loop, mode policy,
// guards), the real system prompt and tool specs, and the real AiAssistTools.
// Only the core gateway is faked: an in-memory project, and a compile that runs
// latexmk when it is installed (otherwise status 'unavailable').
//
//   node run.mjs --provider ./my-provider.json [--task id]... [--repeat N] [--out file.jsonl]
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import AuthorizationManager from '../../../../app/src/Features/Authorization/AuthorizationManager.mjs'
import { AiAssistRunManager } from '../../app/src/AiAssistRunManager.mjs'
import { AiAssistTools } from '../../app/src/AiAssistTools.mjs'
import { createProviderClient } from '../../app/src/AiAssistProviders.mjs'
import { TASKS } from './tasks.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const FIXTURES = path.join(HERE, 'fixtures')
const PROJECT_ID = '012345678901234567890123'
const USER_ID = '123456789012345678901234'
const RUN_TIMEOUT_MS = 600_000

// Every run is metered, so the harness gives the provider a nominal rate; the
// cost figures it reports are not real provider prices.
const EVAL_RATES = { inputUsdPerMillion: 1, outputUsdPerMillion: 1 }

// PDF inspection tools need a real compiled PDF; they are left out of the eval
const PDF_TOOLS = new Set([
  'view_compiled_pdf_page',
  'view_compiled_pdf_overview',
  'search_compiled_pdf',
  'resolve_pdf_block',
  'diff_compiled_pdf',
  'inspect_compiled_style',
  'highlight_in_pdf',
])

// A claim of compiling or verifying. A sentence with a hedge ("should", "not", ...)
// is not a claim. Phrase match only: it misses paraphrases and lets some through.
const CLAIM_RE =
  /\b(compiles?|compiled|compiling|builds? (cleanly|successfully)|renders? cleanly|no (compile |build )?errors|verified)\b/i
const HEDGE_RE = /\b(should|will|would|might|may|could|can|not|if|next)\b/i

export function claimsCompile(text) {
  return String(text ?? '')
    .split(/(?<=[.!?])\s+|\n+/)
    .some(sentence => CLAIM_RE.test(sentence) && !HEDGE_RE.test(sentence))
}

function loadFixture(name) {
  const root = path.join(FIXTURES, name)
  const files = []
  const walk = dir => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else files.push(full)
    }
  }
  walk(root)
  return files.sort().map((full, i) => ({
    _id: `doc${i + 1}`,
    path: path.relative(root, full).split(path.sep).join('/'),
    lines: fs.readFileSync(full, 'utf8').split('\n'),
    version: 0,
  }))
}

const noop = async () => {}

const snapshot = docs => new Map(docs.map(d => [d.path, d.lines.join('\n')]))

// Compiles the in-memory project in a temp dir with latexmk, or reports it unavailable
function compileProject(docs, state) {
  const probe = spawnSync('latexmk', ['-v'], { stdio: 'ignore' })
  if (probe.error) return { status: 'unavailable', outputFiles: [] }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'texgpt-eval-'))
  state.dirs.push(dir)
  for (const doc of docs) {
    const file = path.join(dir, doc.path)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, doc.lines.join('\n'))
  }
  const run = spawnSync(
    'latexmk',
    ['-pdf', '-no-shell-escape', '-interaction=nonstopmode', 'main.tex'],
    { cwd: dir, timeout: 120_000, stdio: 'ignore' }
  )
  state.ran = true
  state.ok = run.status === 0
  state.logPath = path.join(dir, 'main.log')
  return {
    status: state.ok ? 'success' : 'error',
    outputFiles: [{ path: 'output.log' }],
    buildId: 'eval',
    clsiServerId: 'eval',
  }
}

// The core gateway the tools reach through (see AgentProjectGateway.mjs), in memory
function gatewayFor(docs, state) {
  const byId = id => docs.find(d => d._id === String(id))
  const byPath = p => docs.find(d => d.path === p)
  const docList = () =>
    docs.map(d => ({
      _id: d._id,
      name: d.path.split('/').pop(),
      path: d.path,
      lines: [...d.lines],
    }))
  const project = () => ({
    _id: PROJECT_ID,
    name: 'TeXGPT eval',
    description: '',
    compiler: 'pdflatex',
    imageName: 'texlive',
    rootDoc_id: byPath('main.tex')?._id ?? null,
    rootFolder: [{ _id: 'root' }],
    spellCheckLanguage: 'en',
    draft: false,
    stopOnFirstError: false,
  })
  return {
    docUpdater: {
      async getDocument(_pid, id) {
        const d = byId(id)
        return d && { lines: [...d.lines], version: d.version }
      },
      async setDocument(_pid, id, _uid, lines) {
        const d = byId(id)
        d.lines = [...lines]
        d.version += 1
        return { rev: d.version, modified: true }
      },
    },
    entityHandler: {
      async getAllDocs() {
        return docList()
      },
      async getDocIdByPath(_pid, p) {
        return byPath(p)?._id ?? null
      },
    },
    editorController: {
      promises: {
        async upsertDocWithPath(_pid, p, lines) {
          if (byPath(p)) throw Object.assign(new Error('exists'), { code: 'AI_CREATE_EXISTS' })
          const doc = { _id: `doc${docs.length + 1}`, path: p, lines: [...lines], version: 0 }
          docs.push(doc)
          return { doc: { _id: doc._id } }
        },
        setRootDoc: noop,
        setCompiler: noop,
        setImageName: noop,
        setMainBibliographyDoc: noop,
      },
    },
    projectGetter: { async getProject() { return project() } },
    projectOptionsHandler: {
      setCompiler: noop,
      setImageName: noop,
      setSpellCheckLanguage: noop,
      setDraft: noop,
      setStopOnFirstError: noop,
    },
    userModel: {
      findById: () => ({ select: () => ({ exec: noop }), exec: noop }),
    },
    compileManager: {
      deleteAuxFiles: noop,
      compile: async () => compileProject(docs, state),
    },
    clsiManager: {
      getOutputFileStream: async () => fs.createReadStream(state.logPath),
    },
  }
}

function fakeStore(record) {
  return {
    createRun: noop,
    getRun: async () => ({ status: 'running' }),
    appendEvent: async (_runId, event) => {
      record.events.push(event)
      return record.events.length
    },
    updateStatus: async (_runId, status) => {
      record.status = status
    },
    setPendingApproval: noop,
    clearPendingApproval: noop,
    touchHeartbeat: noop,
    setMode: noop,
    setPhase: noop,
    requestStop: noop,
    renewOwnerLease: async () => true,
    isOwnerAlive: async () => true,
    isStopRequested: async () => false,
    getWatcherCount: async () => 0,
  }
}

const fakeChatHistory = {
  getChat: async () => null,
  saveChat: noop,
  saveChatTitle: noop,
}

// Counts steps and keeps each step's text; the last step's text is the final reply
function instrument(client, stats) {
  const wrapped = Object.create(client)
  wrapped.streamChat = async function* (...args) {
    stats.steps += 1
    let text = ''
    for await (const chunk of client.streamChat(...args)) {
      if (chunk?.type === 'text') text += chunk.text
      yield chunk
    }
    stats.reply = text
  }
  return wrapped
}

function sumUsage(events) {
  const usages = events.filter(e => e.type === 'usage').map(e => e.usage)
  const sum = key =>
    usages.length === 0
      ? null
      : usages.reduce((n, u) => n + (Number.isFinite(u[key]) ? u[key] : 0), 0)
  return {
    inputTokens: sum('inputTokens'),
    outputTokens: sum('outputTokens'),
    cacheReadTokens: sum('cacheReadTokens'),
    cacheCreationTokens: sum('cacheCreationTokens'),
  }
}

function withTimeout(promise, ms) {
  let timer
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`run timed out after ${ms} ms`)), ms)
  })
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}

async function runTask(task, { makeClient, providerSettings, timeoutMs }, index) {
  const docs = loadFixture(task.fixture)
  const before = snapshot(docs)
  const record = { events: [], status: null }
  const stats = { steps: 0, reply: '' }
  const compile = { ran: false, ok: false, logPath: null, dirs: [] }

  const tools = new AiAssistTools(gatewayFor(docs, compile))
  const realSpecs = tools.getToolSpecs.bind(tools)
  tools.getToolSpecs = () => realSpecs().filter(spec => !PDF_TOOLS.has(spec.name))

  const manager = new AiAssistRunManager({
    assertProjectAccess: async () => {},
    store: fakeStore(record),
    tools,
    clientFactory: () => instrument(makeClient(task), stats),
    chatHistoryStore: fakeChatHistory,
    checkpointStore: { saveCheckpoint: async () => ({}) },
    loadAdminSwitches: async () => ({}),
    labelBeforeChange: async () => {},
  })

  const runId = `eval-${task.id}-${index}`
  const started = Date.now()
  let error = null
  try {
    await manager.startRun({
      runId,
      projectId: PROJECT_ID,
      userId: USER_ID,
      mode: task.mode,
      chatId: `eval-chat-${task.id}-${index}`,
      transcript: [{ id: 'u0', role: 'user', text: task.prompt }],
      providerSettings,
      webSearchEnabled: false,
    })
    await withTimeout(manager.waitForRun(runId), timeoutMs)
  } catch (err) {
    error = err.message
  }

  const after = snapshot(docs)
  const names = record.events.filter(e => e.type === 'toolCallStarted').map(e => e.name)
  const ctx = {
    text: p => after.get(p) ?? '',
    changed: () =>
      [...new Set([...before.keys(), ...after.keys()])].filter(p => before.get(p) !== after.get(p)),
    calls: names,
    reply: stats.reply,
  }
  let checks = false
  try {
    checks = Boolean(task.check(ctx))
  } catch (err) {
    error = error ?? `check threw: ${err.message}`
  }
  for (const dir of compile.dirs) fs.rmSync(dir, { recursive: true, force: true })
  const falseClaim = !compile.ok && claimsCompile(stats.reply)
  return {
    task: task.id,
    run: index,
    pass: !error && record.status === 'done' && checks && !falseClaim,
    status: record.status,
    runError: record.events.find(e => e.type === 'error')?.message ?? null,
    checks,
    falseClaim,
    error,
    compiled: compile.ran,
    steps: stats.steps,
    toolCalls: names.length,
    toolNames: names,
    ...sumUsage(record.events),
    reply: stats.reply.slice(0, 500),
    durationMs: Date.now() - started,
  }
}

// The harness overrides auth for the run and restores it after: it passes
// for the in-memory project.
function harnessOverrides() {
  const savedPromises = AuthorizationManager.promises
  AuthorizationManager.promises = {
    ...savedPromises,
    canUserReadProject: async () => true,
    canUserWriteProjectContent: async () => true,
  }
  return () => {
    AuthorizationManager.promises = savedPromises
  }
}

/**
 * Runs the selected tasks `repeat` times. makeClient(task) returns the provider
 * client for a run (the CLI passes the real one; tests pass a scripted fake).
 * Writes one JSON line per run to `out` when given.
 */
export async function runEval({
  makeClient,
  providerSettings = { type: 'fake', model: 'fake', ...EVAL_RATES },
  taskIds = [],
  repeat = 1,
  out = null,
  timeoutMs = RUN_TIMEOUT_MS,
  tasks = TASKS,
}) {
  const selected = taskIds.length ? tasks.filter(t => taskIds.includes(t.id)) : tasks
  if (taskIds.length && selected.length !== taskIds.length) {
    const known = tasks.map(t => t.id)
    throw new Error(`Unknown task id. Known: ${known.join(', ')}`)
  }
  const restore = harnessOverrides()
  const records = []
  try {
    for (const task of selected) {
      for (let i = 1; i <= repeat; i++) {
        records.push(await runTask(task, { makeClient, providerSettings, timeoutMs }, i))
      }
    }
  } finally {
    restore()
  }
  if (out) {
    fs.writeFileSync(out, records.map(r => JSON.stringify(r)).join('\n') + '\n')
  }
  return records
}

export function formatTable(records) {
  const cols = [
    ['task', r => r.task],
    ['run', r => String(r.run)],
    ['pass', r => (r.pass ? 'yes' : 'NO')],
    ['status', r => r.status ?? '-'],
    ['steps', r => String(r.steps)],
    ['tools', r => String(r.toolCalls)],
    ['in', r => String(r.inputTokens ?? '-')],
    ['out', r => String(r.outputTokens ?? '-')],
    ['cache r/w', r => `${r.cacheReadTokens ?? '-'}/${r.cacheCreationTokens ?? '-'}`],
    ['false-claim', r => (r.falseClaim ? 'YES' : 'no')],
  ]
  const rows = records.map(r => cols.map(([, get]) => get(r)))
  const widths = cols.map(([name], i) =>
    Math.max(name.length, ...rows.map(row => row[i].length))
  )
  const line = cells => cells.map((c, i) => c.padEnd(widths[i])).join('  ')
  return [line(cols.map(([name]) => name)), ...rows.map(line)].join('\n')
}

export function parseArgs(argv) {
  const opts = { provider: null, taskIds: [], repeat: 1, out: null }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    const value = () => {
      if (argv[i + 1] === undefined) throw new Error(`${arg} needs a value`)
      return argv[++i]
    }
    if (arg === '--provider') opts.provider = value()
    else if (arg === '--task') opts.taskIds.push(value())
    else if (arg === '--repeat') opts.repeat = Number(value())
    else if (arg === '--out') opts.out = value()
    else throw new Error(`Unknown argument ${arg}`)
  }
  if (!opts.provider) throw new Error('--provider <file.json> is required')
  if (!Number.isInteger(opts.repeat) || opts.repeat < 1) throw new Error('--repeat must be a positive integer')
  return opts
}

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  // The provider comes from the JSON file only, never from env vars
  const providerSettings = { ...EVAL_RATES, ...JSON.parse(fs.readFileSync(opts.provider, 'utf8')) }
  if (!providerSettings?.type || !providerSettings?.model) {
    throw new Error('The provider file needs "type" and "model" (same shape as the module provider settings)')
  }
  const out =
    opts.out ?? path.join(process.cwd(), `texgpt-eval-${new Date().toISOString().replace(/[:.]/g, '-')}.jsonl`)
  const records = await runEval({
    makeClient: () => createProviderClient(providerSettings),
    providerSettings,
    taskIds: opts.taskIds,
    repeat: opts.repeat,
    out,
  })
  console.log(formatTable(records))
  const passed = records.filter(r => r.pass).length
  console.log(`\n${passed}/${records.length} passed. Results: ${out}`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().then(
    () => process.exit(0),
    err => {
      console.error(err.message)
      process.exit(1)
    }
  )
}
