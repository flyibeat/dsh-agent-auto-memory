/**
 * agent-auto-memory-background — run the memory check after the turn closes.
 *
 * The checkpoint schedules a job at agent/turn-stopping; this module runs it
 * after session turn/end, off the user's delivery path. It never steers the
 * agent, never touches the inbox, and stays silent in the conversation.
 */
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { writeSharedMemory, writeSharedMemoryPair } from './memory-store.mjs'
import { writeProjectMemory, revisionOf } from './project-memory-store.mjs'
import { findProjectRoot } from './project-memory-tool.mjs'
import { isMainMemorySession } from './memory-scope.mjs'
import { composeTopic, ensureIndex, keywordsFromTopic, parseBudget, parseIndexRows } from './compose.mjs'

export const name = 'agent-auto-memory-background'

let activeRunner = null

/** Runner installed by the background component; undefined when that row is absent. */
export function backgroundRunner() { return activeRunner }

const NS = 'agent-auto-memory-background'
const BUILD = 'bg-2026-12-12-fix3'

import { receiptEnabled } from './settings-state.mjs'

const RECEIPT_TTL_MS = 24 * 60 * 60 * 1000
const RECEIPT_MAX_PER_SESSION = 12
const RECEIPT_MAX_SESSIONS = 32

const receiptsBySession = new Map()
let receiptsLoaded = false

function receiptsFile() {
  return path.join(dshHome(), 'logs', 'agent-auto-memory-receipts.json')
}

/** Receipts survive a host restart: the queue is mirrored to disk, not just kept in memory. */
function loadReceipts() {
  if (receiptsLoaded) return
  receiptsLoaded = true
  try {
    const parsed = JSON.parse(fs.readFileSync(receiptsFile(), 'utf8'))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return
    const now = Date.now()
    for (const [sessionId, rows] of Object.entries(parsed)) {
      if (!Array.isArray(rows)) continue
      const kept = rows
        .filter((row) => row && typeof row.path === 'string')
        .filter((row) => !Number.isFinite(row.at) || now - row.at <= RECEIPT_TTL_MS)
        .slice(-RECEIPT_MAX_PER_SESSION)
      if (kept.length) receiptsBySession.set(sessionId, kept)
    }
  } catch {
    /* Absent or unreadable: start with an empty queue. */
  }
}

function saveReceipts() {
  try {
    const file = receiptsFile()
    const out = {}
    for (const sessionId of [...receiptsBySession.keys()].slice(-RECEIPT_MAX_SESSIONS)) {
      const rows = receiptsBySession.get(sessionId)
      if (rows && rows.length) out[sessionId] = rows.slice(-RECEIPT_MAX_PER_SESSION)
    }
    if (!Object.keys(out).length) {
      try { fs.unlinkSync(file) } catch { /* already gone */ }
      return
    }
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, JSON.stringify(out, null, 2), 'utf8')
  } catch {
    /* Receipt persistence must never break a turn. */
  }
}

/** Exposed so the checkpoint component can record its own audit lines. */
export function auditEvent(record) { audit(record) }

/** Compact, human-readable summary of one job's writes for the plugin card. */
export function summarizeActions(actions) {
  const parts = (Array.isArray(actions) ? actions : [])
    .filter((action) => action && action.changed !== false)
    .slice(0, 3)
    .map((action) => {
      const name = action.path || action.topic || 'memory'
      const kind = action.created ? '新建' : '更新'
      const bytes = Number.isFinite(action.bytes) ? ' · ' + (action.bytes < 1024 ? action.bytes + ' B' : Math.round(action.bytes / 102.4) / 10 + ' KB') : ''
      return name + '（' + kind + bytes + '）'
    })
  const stamp = new Date().toISOString().slice(5, 16).replace('T', ' ')
  return '后台写入 ' + (parts.length ? parts.join('、') : '（无变化）') + ' · ' + stamp
}

/**
 * Read a Session's queued receipts without consuming them, so a caller can
 * report a skip only when something would actually be lost.
 * @param sessionId - Session whose queue to inspect.
 * @returns the pending receipts, oldest first.
 */
export function peekReceipts(sessionId) {
  loadReceipts()
  const list = receiptsBySession.get(sessionId)
  return list ? list.slice() : []
}

export function takeReceipts(sessionId) {
  loadReceipts()
  const list = receiptsBySession.get(sessionId)
  if (!list || !list.length) return []
  receiptsBySession.delete(sessionId)
  saveReceipts()
  audit({ event: 'receipt-taken', sessionId, count: list.length })
  return list
}

function queueReceipts(sessionId, actions) {
  loadReceipts()
  const list = receiptsBySession.get(sessionId) || []
  const at = Date.now()
  for (const action of actions) {
    if (action.changed === false) continue
    list.push({ path: action.path, operation: action.operation, bytes: action.bytes, at })
  }
  if (list.length > RECEIPT_MAX_PER_SESSION) list.splice(0, list.length - RECEIPT_MAX_PER_SESSION)
  if (list.length) receiptsBySession.set(sessionId, list)
  saveReceipts()
  audit({ event: 'receipt-queued', sessionId, count: list.length })
}
const DEFAULT_MAX_CHARS = 6000
const DEFAULT_MAX_ENTRIES = 4

const FALLBACK_PROMPT = [
  '你是自动记忆后台写入器。只输出一个 JSON 对象，不要解释、不要代码围栏。',
  '判断素材：通用习惯与偏好、可复用的做法、踩过的坑、被用户纠正的判断、被推翻的旧事实。',
  '排除：一次性过程、临时路径、随手可查的常识、已在记忆里的内容、为凑数硬写的内容。',
  '归属：换个项目还成立 -> scope=personal；只对本项目树成立 -> scope=project。',
  '输出：{"skip":true,"reason":"..."} 或 {"entries":[{"scope":"personal","topic":"话题.md","title":"标题","body":"结论 + 为什么 + 怎么做","tags":"关键词1、关键词2"}]}。',
  'topic 只能是单个文件名（.md 结尾），不要带目录。tags 通常 5-10 个，必须是正文里逐字出现的真检索词，不含竖线、反引号、换行。',
  '没有值得记的内容就返回 skip，不要硬写。',
].join('\n')

function dshHome() {
  const value = process.env.DSH_HOME
  return path.resolve(value && value.trim() ? value.trim() : path.join(os.homedir(), '.dsh'))
}

function agentsHome() {
  const value = process.env.DSH_AGENTS_HOME
  return path.resolve(value && value.trim() ? value.trim() : path.join(os.homedir(), '.agents'))
}

function audit(line) {
  try {
    const dir = path.join(dshHome(), 'logs')
    fs.mkdirSync(dir, { recursive: true })
    fs.appendFileSync(path.join(dir, 'agent-auto-memory-background.jsonl'), JSON.stringify({ at: new Date().toISOString(), ns: NS, ...line }) + '\n', 'utf8')
  } catch {
    /* Audit must never break a turn. */
  }
}

async function readTextIfPresent(file) {
  try {
    return await fsp.readFile(file, 'utf8')
  } catch (error) {
    if (error && error.code === 'ENOENT') return undefined
    throw error
  }
}

function messageText(message) {
  const blocks = Array.isArray(message && message.content) ? message.content : []
  return blocks.filter((block) => block && block.type === 'text').map((block) => String(block.text || '')).join('\n').trim()
}

function hasToolCall(message) {
  const blocks = Array.isArray(message && message.content) ? message.content : []
  return blocks.some((block) => block && block.type === 'tool-call')
}

/** Strip a Markdown fence around a JSON object. */
function unfence(text) {
  const trimmed = String(text || '').trim()
  const fenced = trimmed.match(/\x60\x60\x60(?:json)?\s*([\s\S]*?)\x60\x60\x60/)
  if (fenced) return fenced[1].trim()
  const start = trimmed.indexOf('{')
  const end = trimmed.lastIndexOf('}')
  return start >= 0 && end > start ? trimmed.slice(start, end + 1).trim() : trimmed
}

export function parseDecision(text) {
  const body = unfence(text)
  let value
  try {
    value = JSON.parse(body)
  } catch (error) {
    throw new Error('后台模型返回的不是合法 JSON：' + String(error && error.message))
  }
  if (!value || typeof value !== 'object') throw new Error('后台模型返回结构不合法')
  if (value.skip === true) return { skip: true, reason: String(value.reason || '') }
  const entries = Array.isArray(value.entries) ? value.entries : []
  return { skip: false, entries }
}

/** Validate one model-proposed entry into a write plan. */
export function planEntry(entry) {
  if (!entry || typeof entry !== 'object') throw new Error('条目不是对象')
  const title = String(entry.title || '').trim()
  if (!title) throw new Error('条目缺 title')
  const body = String(entry.body || '').trim()
  if (!body) throw new Error('条目缺 body')
  const topic = String(entry.topic || '').trim()
  if (!topic || !topic.endsWith('.md') || topic.includes('/') || topic.includes('\\') || topic.includes('..')) {
    throw new Error('topic 必须是单个 .md 文件名：' + topic)
  }
  const scope = entry.scope === 'project' ? 'project' : 'personal'
  return { scope, topic, title, body, tags: String(entry.tags || '').trim() }
}

/** Write one entry through the existing atomic stores. */
async function applyEntry(plan, context, options) {
  const root = plan.scope === 'project'
    ? findProjectRoot(context.cwd).root
    : agentsHome()
  if (!root) return { error: 'project-root-not-found', topic: plan.topic }
  const relTopic = plan.scope === 'project' ? '.agents/topics/' + plan.topic : 'topics/' + plan.topic
  const target = path.join(root, relTopic)
  const existing = await readTextIfPresent(target)
  const expectedRevision = existing === undefined ? 'absent' : await revisionOf(target)
  const rootFile = path.join(root, 'AGENTS.md')
  const rootText = (await readTextIfPresent(rootFile)) || ''
  const budget = parseBudget(rootText)
  const composed = composeTopic({
    existingText: existing,
    entries: [{ title: plan.title, body: plan.body, tags: plan.tags }],
    scope: plan.scope,
    topicLabel: plan.topic.replace(/\.md$/, ''),
    when: context.when,
    limits: { bytes: budget.longdocKb * 1024, entries: budget.longdocEntries },
  })
  if (!composed.changed) return { topic: plan.topic, skipped: composed.skipped, changed: false }
  const rootRevision = await revisionOf(rootFile)
  let index = null
  if (existing === undefined) {
    const keywords = plan.tags || keywordsFromTopic(composed.text).normalized
    index = ensureIndex(rootText, plan.topic.replace(/\.md$/, ''), plan.topic, keywords, plan.scope === 'project' ? '.agents/topics/' : 'topics/')
  }
  const contentRevision = createHash('sha256').update(composed.text, 'utf8').digest('hex')
  if (options.dryRun) return { topic: plan.topic, dryRun: true, bytes: Buffer.byteLength(composed.text, 'utf8'), revision: contentRevision }
  if (plan.scope === 'project') {
    const result = await writeProjectMemory(root, { path: relTopic, content: composed.text, expectedRevision })
    if (index && index.changed) {
      const indexRevision = rootRevision === 'absent' ? 'absent' : rootRevision
      await writeProjectMemory(root, { path: 'AGENTS.md', content: index.text, expectedRevision: indexRevision })
    }
    return { topic: plan.topic, ...result, indexChanged: Boolean(index && index.changed) }
  }
  if (index && index.changed) {
    const pair = await writeSharedMemoryPair(agentsHome(), {
      topic: { path: relTopic, content: composed.text, expectedRevision },
      index: { path: 'AGENTS.md', content: index.text, expectedRevision: rootRevision },
    })
    return { topic: plan.topic, ...pair.topic, indexChanged: true, index: pair.index }
  }
  const result = await writeSharedMemory(agentsHome(), { path: relTopic, content: composed.text, expectedRevision })
  return { topic: plan.topic, ...result, indexChanged: false }
}

export function createBackgroundRunner(ctx, config = {}) {
  const options = {
    enabled: config.enabled !== false,
    delivery: config.delivery === 'inline' ? 'inline' : 'background',
    receipt: config.receipt === 'none' ? 'none' : 'next-turn',
    promptPath: typeof config.promptPath === 'string' && config.promptPath.trim()
      ? path.resolve(config.promptPath.trim())
      : path.join(dshHome(), 'skills', 'agent-auto-memory', 'references', 'background-extract-prompt.md'),
    maxChars: Number.isInteger(config.maxTranscriptChars) && config.maxTranscriptChars > 0 ? config.maxTranscriptChars : DEFAULT_MAX_CHARS,
    maxEntries: Number.isInteger(config.maxEntries) && config.maxEntries > 0 ? Math.min(config.maxEntries, 8) : DEFAULT_MAX_ENTRIES,
    reasoningEffort: typeof config.reasoningEffort === 'string' && config.reasoningEffort.trim() ? config.reasoningEffort.trim() : undefined,
    fixedModel: config.model && typeof config.model === 'object' && config.model.provider && config.model.model
      ? { provider: String(config.model.provider), model: String(config.model.model) }
      : undefined,
    dryRun: config.dryRun === true,
  }
  const buffers = new Map()
  const pending = new Map()
  const inFlight = new Set()

  function keyOf(sessionId, turn) { return sessionId + '#' + turn }

  function schedule({ session, turn, kind, cwd, model }) {
    if (!options.enabled || options.delivery !== 'background') return false
    if (!isMainMemorySession(session)) return false
    pending.set(keyOf(session.id, turn), { session, turn, kind, cwd, model, when: new Date().toISOString().slice(0, 10) })
    audit({ event: 'scheduled', sessionId: session.id, turn, kind })
    return true
  }

  async function collectDecision(job) {
    const buffer = buffers.get(job.session.id)
    if (!buffer || (!buffer.user.length && !buffer.assistant.length)) return { decision: { skip: true, reason: 'empty-transcript' }, promptHash: '', fallback: false, model: job.model, transcriptChars: 0 }
    const transcript = (buffer.user.map((text) => '用户：' + text).join('\n') + '\n' + buffer.assistant.map((text) => '助手：' + text).join('\n')).trim()
    const sliced = transcript.length > options.maxChars ? transcript.slice(-options.maxChars) : transcript
    const prompts = await readTextIfPresent(options.promptPath)
    const promptBody = prompts && prompts.length ? prompts : FALLBACK_PROMPT
    const promptHash = createHash('sha256').update(promptBody, 'utf8').digest('hex').slice(0, 16)
    const fallback = !(prompts && prompts.length)
    const rootText = (await readTextIfPresent(path.join(agentsHome(), 'AGENTS.md'))) || ''
    const rows = parseIndexRows(rootText).map((row) => ({ topic: row.path, label: row.label, keywords: row.keywords }))
    const model = options.fixedModel || job.model
    if (!model || !model.provider || !model.model) throw new Error('no-model-selection')
    const payload = '会话材料：\n' + sliced + '\n\n现有主题索引：\n' + JSON.stringify(rows) + '\n\n按系统提示输出 JSON。'
    const chunks = []
    for await (const chunk of ctx.llm.stream({
      provider: model.provider,
      model: model.model,
      reasoningEffort: options.reasoningEffort,
      system: promptBody,
      messages: [{ role: 'user', content: [{ type: 'text', text: payload }] }],
      purpose: 'memory-checkpoint',
    })) {
      if (chunk && chunk.type === 'text-delta') chunks.push(chunk.text)
    }
    const text = chunks.join('')
    const decision = parseDecision(text)
    return { decision, promptHash, fallback, model, transcriptChars: sliced.length }
  }

  async function recordLastWrite(report) {
    const summary = summarizeActions(report.actions)
    const settings = ctx.settings
    if (!settings || typeof settings.update !== 'function') {
      audit({ event: 'last-write-skip', reason: 'settings-unavailable' })
      return
    }
    try {
      await settings.update('agent-auto-memory-checkpoint', { lastWrite: summary })
      audit({ event: 'last-write', summary })
    } catch (error) {
      audit({ event: 'last-write-error', error: String(error && error.message) })
    }
  }

  async function runJob(job) {
    const key = keyOf(job.session.id, job.turn)
    if (inFlight.has(key)) return
    inFlight.add(key)
    const started = Date.now()
    const report = { event: 'finished', sessionId: job.session.id, turn: job.turn, kind: job.kind, actions: [], errors: [] }
    try {
      if (!isMainMemorySession(job.session)) throw new Error('subagent-session-denied')
      const collected = await collectDecision(job)
      report.model = collected.model
      report.promptHash = collected.promptHash
      report.fallback = collected.fallback
      report.transcriptChars = collected.transcriptChars
      if (collected.decision.skip) {
        report.outcome = 'no-new'
        report.reason = collected.decision.reason || ''
      } else {
        const plans = collected.decision.entries.slice(0, options.maxEntries).map(planEntry)
        for (const plan of plans) {
          try {
            const result = await applyEntry(plan, { cwd: job.cwd, when: job.when }, options)
            report.actions.push(result)
            if (result.error) report.errors.push(result.error + ':' + plan.topic)
          } catch (error) {
            report.errors.push(String(error && error.message))
          }
        }
        report.outcome = report.actions.some((action) => action.changed !== false) ? 'written' : 'no-new'
      }
    } catch (error) {
      report.outcome = 'error'
      report.errors.push(String(error && error.message))
      ctx.logger?.warn?.('[' + NS + '] job failed: ' + String(error))
    } finally {
      const deliveryOn = options.receipt !== 'none' && receiptEnabled()
      if (report.outcome === 'written' && deliveryOn) queueReceipts(report.sessionId, report.actions)
      report.receipt = deliveryOn
      if (report.outcome === 'written') { try { await recordLastWrite(report) } catch (error) {} }
      report.ms = Date.now() - started
      audit(report)
      inFlight.delete(key)
    }
  }

  ctx.on('session/event', (session, event) => {
    if (!session || !session.id || !event) return
    if (event.type === 'turn/start') {
      buffers.set(session.id, { turn: event.data && event.data.turn, user: [], assistant: [] })
      return
    }
    if (event.type === 'user/message') {
      const buffer = buffers.get(session.id)
      const message = (event.data && event.data.message) || event.data
      if (!buffer || !message || !message.source || message.source.kind !== 'user') return
      const text = messageText(message)
      if (text) buffer.user.push(text)
      return
    }
    if (event.type === 'assistant/message') {
      const buffer = buffers.get(session.id)
      const message = (event.data && event.data.message) || event.data
      if (!buffer || !message || hasToolCall(message)) return
      const text = messageText(message)
      if (text) buffer.assistant.push(text)
      return
    }
    if (event.type === 'turn/end') {
      const turn = event.data && event.data.turn
      const job = pending.get(keyOf(session.id, turn))
      if (!job) return
      pending.delete(keyOf(session.id, turn))
      void runJob(job)
    }
  })

  ctx.on('session/disposed', (session) => {
    if (!session || !session.id) return
    buffers.delete(session.id)
    for (const key of Array.from(pending.keys())) if (key.startsWith(session.id + '#')) pending.delete(key)
  })

  return { schedule, options }
}

export function applyBackground(ctx, config = {}) {
  if (config.enabled === false) return
  const runner = createBackgroundRunner(ctx, config)
  activeRunner = runner
  audit({ event: 'loaded', build: BUILD, delivery: runner.options.delivery, promptPath: runner.options.promptPath })
  ctx.logger?.info?.('[' + NS + '] loaded (delivery=' + runner.options.delivery + ', promptPath=' + runner.options.promptPath + ')')
  return runner
}
