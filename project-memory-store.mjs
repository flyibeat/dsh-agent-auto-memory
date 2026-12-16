import { basename, join } from 'node:path'
import { assertPhysicalDirectory, commitPrepared, discardPrepared, prepareAtomicMemoryWrite, revisionOf } from './atomic-memory-store.mjs'
import { readMemorySnapshot, recoverMemoryBatch, withMemoryRoot, writeMemoryBatch } from './memory-transaction.mjs'

const TOPIC = /^\.agents[\/]topics[\/][^\/]+\.md$/u
const INVALID_WINDOWS_NAME = /[\u0000-\u001f<>:"|?*]/u
const RESERVED_WINDOWS_NAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/iu

export function validateProjectPath(relativePath) {
  if (relativePath === 'AGENTS.md') return relativePath
  if (typeof relativePath !== 'string' || !TOPIC.test(relativePath) || relativePath.includes('..') || relativePath.includes('\\')) throw new Error('path must be AGENTS.md or .agents/topics/<single-name>.md')
  const normalized = relativePath.replaceAll('\\', '/')
  const name = basename(normalized)
  if (name === '.md' || INVALID_WINDOWS_NAME.test(name) || RESERVED_WINDOWS_NAME.test(name) || /[. ]$/u.test(name)) {
    throw new Error('topic filename is not portable or safe on Windows')
  }
  return normalized
}

function optionsFor(physicalRoot, request) {
  const relativePath = validateProjectPath(request?.path)
  const parentSegments = relativePath === 'AGENTS.md' ? [] : ['.agents', 'topics']
  return {
    root: physicalRoot,
    rootLabel: 'project root',
    parentSegments,
    parentLabel: relativePath === 'AGENTS.md' ? 'project root' : 'topics directory',
    relativePath,
    expectedTarget: join(physicalRoot, ...parentSegments, basename(relativePath)),
    request,
  }
}

export function withProjectMemoryStore(root, run) {
  return withMemoryRoot(root, async (physical) => {
    await assertPhysicalDirectory(physical, 'project root')
    // Only the internal batch planner can address catalog pages; public entry points validate first.
    const opts = request => {
      const rel = request?.path
      const prefix = '.agents/.amem-index/'
      if (typeof rel === 'string' && rel.startsWith(prefix) && /^(?:page-\d+\.json|original\.md)$/.test(rel.slice(prefix.length))) {
        return { root: physical, rootLabel: 'project memory root', parentSegments: prefix.slice(0, -1).split('/'),
          parentLabel: 'internal memory catalog', relativePath: rel, expectedTarget: join(physical, rel), request }
      }
      return optionsFor(physical, request)
    }
    await recoverMemoryBatch(physical, opts)
    return run({
      read: path => readMemorySnapshot(opts({ path })),
      write: async requests => {
        if (requests.length !== 1) return (await writeMemoryBatch(physical, requests, opts)).map(result => ({ ...result, root: physical }))
        const prepared = await prepareAtomicMemoryWrite(opts(requests[0]))
        try { return [{ ...(await commitPrepared(prepared)), root: physical }] } finally { await discardPrepared(prepared) }
      },
    })
  })
}

export async function writeProjectMemory(root, request) {
  validateProjectPath(request?.path)
  return withProjectMemoryStore(root, async store => (await store.write([request]))[0])
}

export { revisionOf }
