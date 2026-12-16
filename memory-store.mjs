import { basename, join, resolve } from 'node:path'
import {
  assertPhysicalDirectory, commitPrepared, discardPrepared, prepareAtomicMemoryWrite,
  readJsonIfPresent, removeIfPresent, restoreSnapshot, revisionOf, supportDirectory,
} from './atomic-memory-store.mjs'
import { readMemorySnapshot, recoverMemoryBatch, withMemoryRoot, writeMemoryBatch } from './memory-transaction.mjs'

const TOPIC = /^topics[\/][^\/]+\.md$/u
const INVALID_WINDOWS_NAME = /[\u0000-\u001f<>:"|?*]/u
const RESERVED_WINDOWS_NAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/iu

export function validateMemoryPath(relativePath) {
  if (relativePath === 'AGENTS.md') return relativePath
  if (typeof relativePath !== 'string' || !TOPIC.test(relativePath) || relativePath.includes('..') || relativePath.includes('\\')) throw new Error('path must be AGENTS.md or topics/<single-name>.md')
  const normalized = relativePath.replaceAll('\\', '/')
  const name = basename(normalized)
  if (name === '.md' || INVALID_WINDOWS_NAME.test(name) || RESERVED_WINDOWS_NAME.test(name) || /[. ]$/u.test(name)) {
    throw new Error('topic filename is not portable or safe on Windows')
  }
  return normalized
}

function optionsFor(root, relativePath, request) {
  const physicalRoot = resolve(root)
  const parentSegments = relativePath === 'AGENTS.md' ? [] : ['topics']
  const expectedTarget = relativePath === 'AGENTS.md'
    ? join(physicalRoot, 'AGENTS.md')
    : join(physicalRoot, 'topics', basename(relativePath))
  return {
    root: physicalRoot,
    rootLabel: 'shared memory root',
    parentSegments,
    parentLabel: relativePath === 'AGENTS.md' ? 'shared memory root' : 'topics directory',
    relativePath,
    expectedTarget,
    request,
  }
}

function journalPath(root) {
  return join(supportDirectory(root), 'shared-pair-transaction.json')
}

export async function recoverSharedMemoryPair(root) {
  const file = journalPath(root)
  const journal = await readJsonIfPresent(file)
  if (!journal) return false
  if (journal.version !== 1 || resolve(journal.root) !== resolve(root) || !journal.topic || !journal.index) {
    throw new Error('invalid shared-memory transaction journal: ' + file)
  }
  const topicCurrent = await revisionOf(journal.topic.target)
  const indexCurrent = await revisionOf(journal.index.target)
  const topicNew = topicCurrent === journal.topic.newRevision
  const indexNew = indexCurrent === journal.index.newRevision
  const topicOld = topicCurrent === journal.topic.previousRevision
  const indexOld = indexCurrent === journal.index.previousRevision
  if (topicNew && indexOld) await restoreSnapshot(journal.topic)
  else if (topicOld && indexNew) await restoreSnapshot(journal.index)
  else if (!(topicOld && indexOld) && !(topicNew && indexNew)) {
    throw new Error('cannot recover shared-memory transaction with unexpected revisions')
  }
  await removeIfPresent(file)
  return true
}

/** Internal, allowlisted access for a single root; no new writable tool is exposed. */
export function withSharedMemoryStore(root, run) {
  return withMemoryRoot(root, async (physical) => {
    await assertPhysicalDirectory(physical, 'shared memory root')
    // Only the internal batch planner can address catalog pages; public entry points validate first.
    const opts = request => {
      const rel = request?.path
      const prefix = '.amem-index/'
      if (typeof rel === 'string' && rel.startsWith(prefix) && /^(?:page-\d+\.json|original\.md)$/.test(rel.slice(prefix.length))) {
        return { root: physical, rootLabel: 'shared memory root', parentSegments: prefix.slice(0, -1).split('/'),
          parentLabel: 'internal memory catalog', relativePath: rel, expectedTarget: join(physical, rel), request }
      }
      return optionsFor(physical, validateMemoryPath(request?.path), request)
    }
    await recoverSharedMemoryPair(physical)
    await recoverMemoryBatch(physical, opts)
    return run({
      read: path => readMemorySnapshot(opts({ path })),
      write: async requests => {
        if (requests.length !== 1) return writeMemoryBatch(physical, requests, opts)
        const prepared = await prepareAtomicMemoryWrite(opts(requests[0]))
        try { return [await commitPrepared(prepared)] } finally { await discardPrepared(prepared) }
      },
    })
  })
}

export async function writeSharedMemory(root, request) {
  validateMemoryPath(request?.path)
  return withSharedMemoryStore(root, async store => (await store.write([request]))[0])
}

export async function writeSharedMemoryPair(root, request) {
  if (!request || typeof request !== 'object') throw new Error('request must contain topic and index writes')
  if (validateMemoryPath(request.topic?.path) === 'AGENTS.md') throw new Error('topic.path must be topics/<single-name>.md')
  if (request.index?.path !== 'AGENTS.md') throw new Error('index.path must be AGENTS.md')
  return withSharedMemoryStore(root, async store => {
    const [topic, index] = await store.write([request.topic, request.index])
    return { operation: 'pair-update', topic, index }
  })
}

export { revisionOf }
