/**
 * Main-session-only memory checkpoint. Regular checks use real user turns;
 * explicit memory/closing signals and write failures bypass the interval.
 * State is a pure host projection of committed events, including PTC results.
 * Resume replays it; ordinary forks ignore the inherited prefix.
 */
import { randomUUID, createHash } from 'node:crypto';
import { z } from 'zod';
import { isMainMemorySession } from './memory-scope.mjs';
import { deliveryMode, receiptEnabled } from './settings-state.mjs';
import { auditEvent, backgroundRunner, peekReceipts, takeReceipts } from './background.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const NS = 'agent-auto-memory-checkpoint';

/** 常规提醒：只在「该沉淀却没沉淀」时出现。 */
const DEFAULT_REASON =
  '记忆沉淀检查：仅主会话执行。先判断自上次检查以来（含本轮）是否产生了值得沉淀的内容——通用习惯与偏好、可复用的知识点或做法、' +
  '踩过的坑、被用户纠正的判断、用户说「记住」的结论、被推翻的旧事实。有则落盘；确实没有，' +
  '回一句「本轮无新记忆」，不要为应付检查硬写。\n\n' +
  '落盘前先对照你的自动记忆技能：在技能目录里按 description 找描述「自动记忆 / 记忆沉淀 / 记忆分流」' +
  '的那一个（技能名可能变，按能力认、别按名字认），加载它并按其中的工具判据执行。要点：' +
  '共享根（AGENTS.md、topics/*.md）用 write_shared_memory（若可用），' +
  '项目根（AGENTS.md、.agents/topics/*.md）用 write_project_memory（若可用），两者都零提权；' +
  '禁止 bash/python 直写、禁止提权，判据是目标路径形态而不是手顺。';

/** 强提醒：检测到本轮用命令通道碰了记忆文件。 */
const SUSPICIOUS_REASON =
  '通道检查（硬错误）：本轮你在 bash/pwsh/python 命令里碰了记忆文件路径（.agents / topics / AGENTS.md）。\n\n' +
  '写记忆**不要**走命令通道：\n' +
  '- `$DSH_AGENTS_HOME/AGENTS.md`、`topics/<单个>.md` → `write_shared_memory`\n' +
  '- `<项目根>/AGENTS.md`、`<项目根>/.agents/topics/<单个>.md` → `write_project_memory`\n' +
  '- 两者都在宿主进程里直接调 Node fs，**不参与沙箱可写根判定，零提权、不弹审批**。\n\n' +
  '用 bash/python 直写会撞上 `PermissionError` / `file access denied`，再去提权会被审批拦下，' +
  '而且 Windows 子进程根本不吃额外可写根。\n\n' +
  '如果刚才那条命令确实只是**读**这些路径（grep/cat/ls/stat），忽略本提醒即可；' +
  '如果是写，请立刻改用上面的专用工具重做，别把「我的脚本失败了」当成「文件写不了」。';

/**
 * 会改变外部状态的工具 = 「干了活」。
 * 纯读取（read/grep/glob/ls）刻意不算：读一圈但没结论的轮次不该被催着写记忆。
 */
const MUTATING_TOOLS = new Set([
  'write', 'edit', 'create', 'delete', 'move', 'copy', 'rename',
  'bash', 'ops_bash', 'shell', 'exec', 'run', 'pwsh', 'powershell',
  'apply_patch', 'str_replace', 'multi_edit', 'patch',
  'notebook_edit', 'update_file',
]);

/** 走命令通道的工具：需要检查参数里有没有碰记忆文件。 */
const COMMAND_TOOLS = new Set([
  'bash', 'ops_bash', 'shell', 'exec', 'run', 'pwsh', 'powershell',
]);

/** 记忆写入专用工具：调用只记 attempt，settled success 才算已尽责。 */
const MEMORY_TOOLS = new Set(['write_shared_memory', 'write_shared_memory_pair', 'write_project_memory']);

const CHECKPOINT_MODES = new Set(['strict', 'trigger-aware', 'manual']);
const DEFAULT_MODE = 'strict';
const DEFAULT_MAX_REMEMBERED = 256;
const DEFAULT_AUDIT_HISTORY_LIMIT = 100;
const DEFAULT_TRIGGER_WORDS = [
  '记住', '记一下', '记到记忆', '别忘', '以后', '下次', '不要再', '别再', '纠正', '更正',
  'remember', "don't forget", 'do not forget', 'from now on', 'next time',
];

function escapeRegExp(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function triggerPattern(words) {
  const list = Array.isArray(words) && words.length > 0 ? words : DEFAULT_TRIGGER_WORDS;
  const clean = list.map((item) => String(item || '').trim()).filter(Boolean);
  return clean.length > 0 ? new RegExp(clean.map(escapeRegExp).join('|'), 'i') : null;
}

function messageText(message) {
  const parts = Array.isArray(message?.content) ? message.content : [];
  return parts.filter((item) => item?.type === 'text').map((item) => String(item.text || '')).join('\n');
}

/** 记忆文件路径特征。 */
const MEMORY_PATH_RE = /(\.agents[\\/]|\.agents\b|topics[\\/]|AGENTS\.md)/i;

/** 命令里的写意图特征（读操作不会命中，避免误报）。 */
const WRITE_HINT_RE = new RegExp(
  [
    '>>?\\s*\\S',                       // 重定向
    'Set-Content', 'Out-File', 'Add-Content',
    'write_text', 'write_bytes', 'writelines', '\\.write\\s*\\(',
    'open\\s*\\([^)]*[\'"][wax]',        // open(..., 'w')
    '\\bcp\\b', '\\bmv\\b', '\\brm\\b', '\\bmkdir\\b', '\\btouch\\b',
    'Remove-Item', 'Move-Item', 'Copy-Item', 'New-Item',
    '\\btee\\b', '\\bdd\\b',
    'os\\.rename', 'shutil\\.', 'os\\.remove',
  ].join('|'),
  'i',
);

/**
 * 从命令文本里提取「真正会被写入的路径」。
 *
 * 为什么不能只看「文本里出现过记忆路径」：`echo "见 ~/.agents/topics/x.md" > /dev/null`
 * 和 `grep -n foo ~/.agents/topics/x.md > /tmp/o.txt` 都会同时命中「路径特征 + 重定向」，
 * 但它们的写入目标是 /dev/null 与 /tmp/o.txt。误报多了，提醒就会被忽略——
 * 那正好抵消这个检测存在的意义。所以按目标而不是按出现位置判定。
 */
function writeTargets(text) {
  const out = [];
  const push = (p) => {
    if (!p) return;
    const clean = String(p).trim().replace(/^["'`]|["'`]$/g, '');
    if (clean) out.push(clean);
  };

  // 重定向目标：> X / >> X（排除 2>&1 这类 fd 复制）
  for (const m of text.matchAll(/>>?\s*([^\s;&|)"'`]+)/g)) {
    const t = m[1];
    if (/^&\d+$/.test(t)) continue;
    push(t);
  }

  // PowerShell 写文件 cmdlet 的目标
  for (const m of text.matchAll(
    /(?:Set-Content|Out-File|Add-Content|New-Item|Copy-Item|Move-Item|Remove-Item)\b([^;&|]*)/gi,
  )) {
    const seg = m[1];
    const named = seg.match(/-Path\s+("[^"]+"|'[^']+'|\S+)/i);
    if (named) push(named[1]);
    else {
      const pos = seg.trim().split(/\s+/).filter((x) => x && !x.startsWith('-'));
      if (pos.length) push(pos[0]);
    }
  }

  // cp / mv / copy / move：目标取最后一个非选项参数
  for (const m of text.matchAll(/\b(?:cp|mv|copy|move|robocopy)\b([^;&|]*)/gi)) {
    const parts = m[1].trim().split(/\s+/).filter((x) => x && !x.startsWith('-'));
    if (parts.length) push(parts[parts.length - 1]);
  }

  // Python 写模式 open('path', 'w')
  for (const m of text.matchAll(/open\s*\(\s*["']([^"']+)["']\s*,\s*["'][wax]/g)) {
    push(m[1]);
  }

  // 目录类命令：rm -rf X / mkdir X / touch X
  for (const m of text.matchAll(/\b(?:rm|mkdir|touch|del|rmdir)\b([^;&|]*)/gi)) {
    const parts = m[1].trim().split(/\s+/).filter((x) => x && !x.startsWith('-'));
    for (const p of parts) push(p);
  }

  return out;
}

/** 本轮是否「用命令通道写记忆文件」。 */
function looksLikeMemoryWriteViaCommand(toolName, args) {
  const n = String(toolName || '').toLowerCase();
  if (!COMMAND_TOOLS.has(n)) return false;
  const text = argText(args);
  if (!text) return false;
  if (!MEMORY_PATH_RE.test(text)) return false;
  if (!WRITE_HINT_RE.test(text)) return false;

  const targets = writeTargets(text);
  if (targets.length > 0) {
    // 有可解析的写入目标：只有目标本身落在记忆路径上才算
    return targets.some((t) => MEMORY_PATH_RE.test(t));
  }
  // 解析不出目标时保守放行（宁可多提醒一次，也不漏掉真实直写）
  return true;
}

function todayStr() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** 标记文件（仅作审计/统计用，不再是「一天一次」的闸门）。 */
function markerPaths() {
  const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
  const dir = path.join(home, 'logs');
  return {
    dir,
    file: path.join(dir, 'agent-auto-memory-checkpoint-last.json'),
    history: path.join(dir, 'agent-auto-memory-checkpoint-history.json'),
  };
}

/** 记一条审计痕迹；last 供快速体检，history 有界保留；失败不影响功能。 */
function markPrompted(kind, mode, historyLimit) {
  try {
    const { dir, file, history } = markerPaths();
    fs.mkdirSync(dir, { recursive: true });
    const entry = { date: todayStr(), at: new Date().toISOString(), kind, mode };
    fs.writeFileSync(file, JSON.stringify(entry, null, 2), 'utf8');
    if (historyLimit > 0) {
      let rows = [];
      try {
        const value = JSON.parse(fs.readFileSync(history, 'utf8'));
        if (Array.isArray(value)) rows = value;
      } catch {
        /* Missing or corrupt history starts a fresh bounded ledger. */
      }
      rows.push(entry);
      if (rows.length > historyLimit) rows = rows.slice(-historyLimit);
      fs.writeFileSync(history, JSON.stringify(rows, null, 2), 'utf8');
    }
    return true;
  } catch {
    return false;
  }
}

/** 工具名是否属于「改变状态」那一类。 */
function isMutating(toolName) {
  if (!toolName) return false;
  const n = String(toolName).toLowerCase();
  if (MUTATING_TOOLS.has(n)) return true;
  // 兜底：名字里带这些词也算（覆盖 MCP / 自定义工具）
  return /(^|[_-])(write|edit|create|delete|remove|move|copy|patch|exec|bash|shell|run)([_-]|$)/.test(n);
}

/** 参数统一成可检索的文本。 */
function argText(args) {
  if (args == null) return '';
  if (typeof args === 'string') return args;
  try {
    return JSON.stringify(args);
  } catch {
    return '';
  }
}

/** Pure, replayable state. No message bodies or new log files are retained. */
export function checkpointOptions(config = {}) {
  return {
    mode: CHECKPOINT_MODES.has(config.mode) ? config.mode : DEFAULT_MODE,
    interval: Number.isInteger(config.minUserTurns) && config.minUserTurns > 0
      ? Math.min(config.minUserTurns, 100) : 3,
    detectSuspicious: config.detectSuspicious !== false,
    delivery: deliveryMode(config),
    triggers: triggerPattern(config.triggerWords),
  };
}

const URGENT = /记住|记一下|记到记忆|别忘|\bremember\b|\bdon't forget\b|\bdo not forget\b/i;
const CLOSING = /(?:^|[\s，。！？；：、,.!?;:])(?:好了|谢谢|就这样|定了|收工|先到这|先到这里)(?=$|[\s，。！？；：、,.!?;:])/;
const MAX_PENDING = 256;

const stateSchema = z.object({
  main: z.boolean(), ownFrom: z.number().int().nonnegative(), turn: z.number().int(),
  userTurns: z.number().int().nonnegative(), counted: z.boolean(),
  pendingSignal: z.boolean(), wroteMemory: z.boolean(), urgent: z.boolean(),
  checking: z.boolean(), checkReply: z.boolean(), noNewMemory: z.boolean(),
  suspiciousWrite: z.boolean(),
  pendingCalls: z.array(z.object({ id: z.string(), target: z.string() })),
  failedTargets: z.array(z.string()),
});

function initialState(header, ownFrom) {
  return {
    main: Boolean(header?.id && header.origin === undefined),
    ownFrom: Number.isSafeInteger(ownFrom) && ownFrom >= 0 ? ownFrom : 0,
    turn: -1, userTurns: 0, counted: false, pendingSignal: false,
    wroteMemory: false, urgent: false, checking: false, checkReply: false,
    noNewMemory: false, suspiciousWrite: false, pendingCalls: [], failedTargets: [],
  };
}

function clearCycle(state) {
  return { ...state, userTurns: 0, pendingSignal: false };
}

function inlineCheckOutcome(state, event) {
  if (!state?.checking || state.turn !== event.data?.turn || event.data.reason?.kind !== 'completed') return undefined;
  if (state.failedTargets.length) return 'error';
  if (!state.checkReply || state.pendingCalls.length || (!state.wroteMemory && !state.noNewMemory)) return 'incomplete';
  return state.wroteMemory ? 'written' : 'no-new';
}

function memoryTarget(name, args) {
  // Native tool/call stores JSON text; PTC dispatch may carry parsed arguments.
  if (typeof args === 'string') { try { args = JSON.parse(args); } catch { args = null; } }
  // Only paths, never memory contents, enter the host's projection cache.
  return JSON.stringify([name, args?.path ?? null, args?.topic?.path ?? null, args?.index?.path ?? null]);
}

function observeCall(state, name, args, id, options) {
  if (typeof name !== 'string') return state;
  const n = name.toLowerCase();
  const memory = MEMORY_TOOLS.has(n);
  const work = isMutating(n) || memory;
  const suspicious = options.detectSuspicious && looksLikeMemoryWriteViaCommand(n, args);
  if (!work && !suspicious) return state;
  const next = { ...state, pendingSignal: state.pendingSignal || work,
    suspiciousWrite: state.suspiciousWrite || suspicious };
  if (memory && id != null) {
    const key = String(id);
    next.pendingCalls = state.pendingCalls.filter((call) => call.id !== key)
      .concat({ id: key, target: memoryTarget(n, args) }).slice(-MAX_PENDING);
  }
  return next;
}

function observeResult(state, id, isError) {
  if (id == null) return state;
  const call = state.pendingCalls.find((entry) => entry.id === String(id));
  if (!call) return state;
  const next = { ...state, pendingCalls: state.pendingCalls.filter((entry) => entry !== call) };
  if (isError) {
    next.failedTargets = [...new Set([...state.failedTargets, call.target])].slice(-MAX_PENDING);
    return next;
  }
  next.wroteMemory = true;
  // A success for a different file must not hide a failed write.
  next.failedTargets = state.failedTargets.filter((target) => target !== call.target);
  return next.failedTargets.length === 0 ? clearCycle(next) : next;
}

export function createCheckpointDefinition(config = {}) {
  const options = checkpointOptions(config);
  // Invalidate cached folds when configurable observation semantics change.
  const signature = JSON.stringify([3, options.mode, config.triggerWords ?? null, options.detectSuspicious]);
  const stateVersion = Number.parseInt(createHash('sha256').update(signature).digest('hex').slice(0, 7), 16);
  return {
    key: NS, stateVersion, stateSchema, init: initialState,
    apply(state, event) {
      if (!state.main || !Number.isSafeInteger(event?.seq) || event.seq < state.ownFrom) return state;
      const data = event.data;
      switch (event.type) {
        case 'turn/start': {
          if (!Number.isSafeInteger(data?.turn) || data.turn === state.turn) return state;
          return { ...state, turn: data.turn, counted: false, wroteMemory: false,
            urgent: false, checking: false, checkReply: false, noNewMemory: false,
            suspiciousWrite: false, pendingCalls: [], failedTargets: [] };
        }
        case 'user/message': {
          const message = data?.message || data;
          const kind = message?.source?.kind;
          if (kind === NS) return { ...state, checking: true, checkReply: false };
          // Plugin notices, automatic continuations and child messages do not count.
          if (kind !== 'user' || state.turn < 0) return state;
          const text = messageText(message);
          return { ...state, counted: true,
            userTurns: state.counted ? state.userTurns : Math.min(state.userTurns + 1, 100),
            urgent: state.urgent || URGENT.test(text) || CLOSING.test(text),
            pendingSignal: state.pendingSignal || (options.mode === 'trigger-aware' && Boolean(options.triggers?.test(text))) };
        }
        case 'tool/call':
          return observeCall(state, data?.name, data?.arguments, data?.callId, options);
        case 'tool/result': {
          const message = data?.message;
          // Current DSH stores toolCallId/isError on the tool-role message.
          if (message?.toolCallId != null) return observeResult(state, message.toolCallId, message.isError === true);
          // Retain compatibility with older block-shaped results on replay.
          const blocks = message?.content;
          if (!Array.isArray(blocks)) return state;
          let next = state;
          for (const block of blocks) if (block?.type === 'tool-result') {
            next = observeResult(next, block.toolCallId, block.isError === true);
          }
          return next;
        }
        case 'tool/ptc-dispatch': {
          const next = observeCall(state, data?.name, data?.arguments, data?.subCallId, options);
          return observeResult(next, data?.subCallId, data?.isError === true);
        }
        case 'assistant/message': {
          if (!state.checking) return state;
          const message = data?.message || data;
          const text = messageText(message).trim();
          if (!text || data?.interrupted || message?.content?.some?.((block) => block?.type === 'tool-call')) return state;
          const noNewMemory = /^本轮无新记忆[。.!！]?$/.test(text);
          return { ...state, checkReply: true, noNewMemory };
        }
        case 'turn/end': {
          const outcome = inlineCheckOutcome(state, event);
          if (outcome === 'written' || outcome === 'no-new') return clearCycle(state);
          return state;
        }
        default: return state;
      }
    },
  };
}

export function checkpointDecision(state, config = {}) {
  if (!state?.main || state.turn < 0 || state.checking) return null;
  if (state.suspiciousWrite) return 'suspicious';
  if (state.failedTargets.length > 0) return 'failed';
  if (state.wroteMemory || state.noNewMemory || state.pendingCalls.length > 0) return null;
  const options = checkpointOptions(config);
  if (options.mode === 'manual' || !state.counted) return null;
  if (state.urgent) return 'explicit';
  return state.pendingSignal && state.userTurns >= options.interval ? 'routine' : null;
}

export async function applyCheckpoint(ctx, config = {}) {
  if (config.enabled === false) return;
  const options = checkpointOptions(config);
  const auditHistoryLimit = Number.isInteger(config.auditHistoryLimit) && config.auditHistoryLimit >= 0
    ? Math.min(config.auditHistoryLimit, 1000) : DEFAULT_AUDIT_HISTORY_LIMIT;
  const maxRemembered = Number.isInteger(config.maxRemembered) && config.maxRemembered > 0
    ? Math.min(config.maxRemembered, 10000) : DEFAULT_MAX_REMEMBERED;
  // Required injection: never silently fall back to a non-replayable counter.
  const handle = await ctx.sessionProjections.register(createCheckpointDefinition(config));
  const reminded = new Set();
  const scheduledTurns = new Map();
  const agentHandles = new Map();
  // One check-done audit line per (session, turn), so a reload cannot duplicate it.
  const reported = new Set();
  // Receipts are delivered on turn/start, which can happen before any turn stops
  // in this process; register the handle at creation so the first turn is covered.
  ctx.on('agent/created', ({ agent }) => {
    if (agent && agent.session && agent.session.id) agentHandles.set(agent.session.id, agent);
  });
  ctx.on('session/disposed', (session) => {
    for (const key of reminded) if (key.startsWith(session.id + '#')) reminded.delete(key);
    agentHandles.delete(session.id);
  });
  ctx.on('agent/turn-stopping', async ({ agent, turn }) => {
    if (!isMainMemorySession(agent?.session)) return;
    agentHandles.set(agent.session.id, agent);
    const key = agent.session.id + '#' + turn;
    if (reminded.has(key)) return;
    try {
      const state = handle.stateOf(agent.session);
      const kind = checkpointDecision(state, config);
      if (!kind || state.turn !== turn) return;
      reminded.add(key);
      while (reminded.size > maxRemembered) reminded.delete(reminded.values().next().value);
      // Read at dispatch, not plugin startup: the selector is a volatile host setting.
      if (deliveryMode(config) === 'background') {
        const last = scheduledTurns.get(agent.session.id);
        const urgent = kind === 'explicit' || kind === 'failed' || kind === 'suspicious';
        if (!urgent && last != null && turn - last < options.interval) return;
        const runner = backgroundRunner();
        const model = agent.model && typeof agent.model.current === 'function' ? agent.model.current() : undefined;
        const scheduled = runner?.schedule({ session: agent.session, turn, kind, cwd: agent.session.header?.cwd, model,
          notify: () => receiptEnabled(config) });
        if (scheduled) {
          scheduledTurns.set(agent.session.id, turn);
          markPrompted(kind, options.mode, auditHistoryLimit);
        } else {
          // A missing worker must never turn a background request into a chat instruction.
          auditEvent({ event: 'finished', sessionId: agent.session.id, turn, kind, outcome: 'skipped',
            reasonCode: 'background-unavailable', actions: [], receipt: false });
        }
        return;
      }
      const text = kind === 'suspicious' ? (config.suspiciousReason || SUSPICIOUS_REASON)
        : kind === 'failed' ? '记忆沉淀检查：本轮专用记忆工具写入失败，不能当作已沉淀。先核对失败目标与 revision；能安全重试则重试，不能则明确说明未写入，不绕过权限或换通道。'
        : (config.reason || DEFAULT_REASON);
      await agent.steer({ id: randomUUID(), role: 'user', content: [{ type: 'text', text }], source: { kind: NS } });
      markPrompted(kind, options.mode, auditHistoryLimit);
    } catch (error) {
      ctx.logger?.warn?.('[' + NS + '] turn-stopping check failed: ' + String(error));
    }
  });
  // A finished check leaves a trace even when it concluded there was nothing to record.
  ctx.on('session/event', (session, event) => {
    if (event?.type === 'turn/end' && isMainMemorySession(session)) {
      try {
        const state = handle.stateOf(session);
        const outcome = inlineCheckOutcome(state, event);
        const key = session.id + '#' + event.data?.turn;
        if (outcome && !reported.has(key)) {
          reported.add(key);
          while (reported.size > maxRemembered) reported.delete(reported.values().next().value);
          auditEvent({ event: 'check-done', sessionId: session.id, turn: state.turn, outcome, decision: 'inline-check' });
        }
      } catch {}
    }
    if (!event || event.type !== 'turn/start') return;
    // Nothing queued means nothing to deliver: stay silent instead of auditing a skip.
    if (!isMainMemorySession(session) || !peekReceipts(session.id).length) return;
    // A persisted notice from an earlier mode must not be injected after opting out.
    const canNotify = () => receiptEnabled(config) && backgroundRunner()?.options.receipt !== 'none';
    if (!canNotify()) { takeReceipts(session.id); return; }
    const agent = agentHandles.get(session.id);
    if (!agent) { auditEvent({ event: 'receipt-skip', reason: 'no-agent', sessionId: session.id }); return }
    if (typeof agent.inject !== 'function') { auditEvent({ event: 'receipt-skip', reason: 'no-inject', sessionId: session.id }); return }
    // Deliver after the append that is dispatching this event returns: a splice
    // inside the append would re-enter Session.append, throw, and be swallowed.
    const deliver = () => {
      const live = agentHandles.get(session.id);
      if (!live || typeof live.inject !== 'function') return;
      const receipts = takeReceipts(session.id);
      if (!receipts.length || !canNotify()) return;
      const shown = receipts.slice(0, 6).map((r) => r.path + '（' + (r.operation === 'create' ? '新建' : '更新') + '，' + r.bytes + ' 字节）').join('；');
      const more = receipts.length > 6 ? '等 ' + receipts.length + ' 个文件' : '';
      const text = '后台自动记忆已在上一轮结束时写入：' + shown + more + '。请在本轮回答开头用一句话告知用户（形如「已后台记入：…」），不要展开记忆正文，也不要重复写入这些内容。';
      const id = randomUUID();
      try {
        live.inject({ id, role: 'user', content: [{ type: 'text', text }], source: { kind: NS + '-receipt' } });
        auditEvent({ event: 'receipt-injected', sessionId: session.id, count: receipts.length });
      } catch (error) {
        auditEvent({ event: 'receipt-inject-error', sessionId: session.id, count: receipts.length, error: String(error) });
        ctx.logger?.warn?.('[' + NS + '] receipt inject failed: ' + String(error));
      }
    };
    if (typeof setImmediate === 'function') setImmediate(deliver); else Promise.resolve().then(deliver);
  });
  ctx.logger?.info?.('[' + NS + '] loaded (main-only, mode=' + options.mode + ', minUserTurns=' + options.interval + ')');
}
