import { readFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import {
  assertPhysicalDirectory, assertPreparedCurrent, atomicWriteAuxiliary, backupDescriptor, backupPrepared,
  commitPrepared, contentRevision, discardPrepared, MAX_CONTENT_BYTES, prepareAtomicMemoryWrite,
  readJsonIfPresent, regularOrAbsent, removeIfPresent, restoreSnapshot, revisionOf, REVISION,
  snapshotPrepared, supportDirectory,
} from './atomic-memory-store.mjs'

export const MAX_BATCH_FILES = 64
const queues = new Map()
const keyOf = (p) => process.platform === 'win32' ? resolve(p).toLowerCase() : resolve(p)
const samePath = (a, b) => typeof a === 'string' && keyOf(a) === keyOf(b)
export function batchJournal(root) { return join(supportDirectory(root), 'memory-batch-transaction.json') }

/** Single writes, pairs and maintenance must not share backup/journal slots concurrently. */
export async function withMemoryRoot(root, run) {
  const physical = resolve(root)
  const key = keyOf(physical)
  const job = (queues.get(key) || Promise.resolve()).then(() => run(physical))
  const tail = job.then(() => {}, () => {})
  queues.set(key, tail)
  try { return await job } finally { if (queues.get(key) === tail) queues.delete(key) }
}

/** Bind content and revision to one read from an allowlisted, physical location. */
export async function readMemorySnapshot(options) {
  const root = await assertPhysicalDirectory(options.root, options.rootLabel)
  try { await assertPhysicalDirectory(join(root, ...options.parentSegments), options.parentLabel) } catch (error) {
    if (error?.code === 'ENOENT') return { expectedRevision: 'absent' }
    throw error
  }
  const stat = await regularOrAbsent(options.expectedTarget)
  if (!stat) return { expectedRevision: 'absent' }
  if (stat.size > MAX_CONTENT_BYTES) throw new Error('memory snapshot exceeds 1 MiB limit')
  const bytes = await readFile(options.expectedTarget)
  const content = bytes.toString('utf8')
  if (bytes.length > MAX_CONTENT_BYTES || !bytes.equals(Buffer.from(content, 'utf8'))) throw new Error('memory snapshot is too large or not lossless UTF-8')
  return { content, expectedRevision: contentRevision(content) }
}

/** Called with the root queue held. Re-derive paths; never trust a journal to authorize writes. */
export async function recoverMemoryBatch(root, optionsFor) {
  const journal = await readJsonIfPresent(batchJournal(root))
  if (!journal) return false
  if (journal.version !== 1 || !samePath(journal.root, root) || !Array.isArray(journal.files) ||
      !journal.files.length || journal.files.length > MAX_BATCH_FILES) throw new Error('invalid memory batch journal')
  const targets = new Set()
  const files = []
  for (const row of journal.files) {
    const opts = optionsFor({ path: row.relativePath })
    const key = keyOf(opts.expectedTarget)
    if (targets.has(key) || !samePath(row.target, opts.expectedTarget) || !REVISION.test(row.newRevision) ||
        (row.previousRevision !== 'absent' && !REVISION.test(row.previousRevision))) throw new Error('invalid memory batch target or revision')
    targets.add(key)
    await assertPhysicalDirectory(dirname(opts.expectedTarget), opts.parentLabel)
    await regularOrAbsent(opts.expectedTarget)
    const current = await revisionOf(opts.expectedTarget)
    if (current !== row.previousRevision && current !== row.newRevision) {
      throw new Error('cannot recover memory batch: unexpected revision for ' + row.relativePath)
    }
    files.push({ ...row, target: opts.expectedTarget, current })
  }
  if (!files.every(row => row.current === row.newRevision)) {
    const committed = files.filter(row => row.current !== row.previousRevision)
    for (const row of committed) {
      if (row.previousRevision === 'absent') continue
      const backup = backupDescriptor(root, row.relativePath).file
      await regularOrAbsent(backup)
      if (row.backup !== backup || await revisionOf(backup) !== row.previousRevision) throw new Error('unverified memory batch backup for ' + row.relativePath)
    }
    for (const row of committed.reverse()) await restoreSnapshot(row)
  }
  await removeIfPresent(batchJournal(root))
  return true
}

/** Stage every file and its immediately previous revision before changing a live file. */
export async function writeMemoryBatch(root, requests, optionsFor) {
  if (!requests.length || requests.length > MAX_BATCH_FILES) throw new Error('memory batch file count out of bounds')
  const options = requests.map(optionsFor)
  if (new Set(options.map(opts => keyOf(opts.expectedTarget))).size !== options.length) throw new Error('duplicate target in memory batch')
  const prepared = []
  try {
    for (const opts of options) prepared.push(await prepareAtomicMemoryWrite(opts))
    for (const item of prepared) await backupPrepared(item)
    for (const item of prepared) await assertPreparedCurrent(item)
    const journal = { version: 1, root, files: prepared.map(snapshotPrepared) }
    await atomicWriteAuxiliary(batchJournal(root), Buffer.from(JSON.stringify(journal) + '\n', 'utf8'))
    const results = []
    try {
      for (const item of prepared) results.push(await commitPrepared(item, { backup: false }))
    } catch (error) {
      await recoverMemoryBatch(root, optionsFor)
      throw error
    }
    // All revisions have committed; the next access can verify and clear a remaining journal.
    await removeIfPresent(batchJournal(root)).catch(() => {})
    return results
  } finally {
    for (const item of prepared) await discardPrepared(item)
  }
}
