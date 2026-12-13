import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// A tool write must be attributable to a Session, or the panel cannot show it.
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'amem-toolaudit-'))
process.env.DSH_HOME = home
process.env.DSH_AGENTS_HOME = path.join(home, 'agents')
fs.mkdirSync(process.env.DSH_AGENTS_HOME, { recursive: true })

const { applyMemoryTool } = await import('./memory-tool.mjs')
const { applyProjectMemoryTool } = await import('./project-memory-tool.mjs')

const audit = path.join(home, 'logs', 'agent-auto-memory-background.jsonl')
function rows() {
  if (!fs.existsSync(audit)) return []
  return fs.readFileSync(audit, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line))
}

function register(ctx, apply, config) {
  const tools = new Map()
  apply({ tools: { register(tool) { tools.set(tool.name, tool); return () => {} } } }, config || {})
  return tools
}

const session = { id: 'session-audit', header: { id: 'session-audit' } }
const exec = { agent: { session } }

const sharedTools = register({}, applyMemoryTool, {})
const write = sharedTools.get('write_shared_memory')
const result = await write.execute({ path: 'topics/probe.md', content: '# probe\n', expectedRevision: 'absent' }, exec)
assert.equal(result.path, 'topics/probe.md')

const afterShared = rows().filter((row) => row.event === 'inline-write')
assert.equal(afterShared.length, 1, 'one inline-write record')
assert.equal(afterShared[0].sessionId, 'session-audit', 'the record names its Session, or the panel drops it')
assert.equal(afterShared[0].tool, 'write_shared_memory')
assert.equal(afterShared[0].path, 'topics/probe.md')
assert.equal(typeof afterShared[0].bytes, 'number')

const projectRoot = path.join(home, 'project')
fs.mkdirSync(path.join(projectRoot, '.agents', 'topics'), { recursive: true })
const projectTools = register({}, applyProjectMemoryTool, { projectRoot })
const writeProject = projectTools.get('write_project_memory')
// A create, not an overwrite: 'absent' is the CAS token for a file that must not exist yet.
const projectValue = await writeProject.execute({ path: '.agents/topics/probe.md', content: '# probe\n', expectedRevision: 'absent' }, exec)
assert.equal(projectValue.path, '.agents/topics/probe.md')

const projectRows = rows().filter((row) => row.event === 'inline-write' && row.tool === 'write_project_memory')
assert.equal(projectRows.length, 1, 'the project write is recorded too')
assert.equal(projectRows[0].sessionId, 'session-audit')

const pair = sharedTools.get('write_shared_memory_pair')
await pair.execute({
  topic: { path: 'topics/pair.md', content: '# pair\n', expectedRevision: 'absent' },
  index: { path: 'AGENTS.md', content: '# index\n', expectedRevision: 'absent' },
}, exec)
const { readSessionWrites } = await import('./writes-route.mjs')
const record = readSessionWrites(session.id).find(r => r.via === 'write_shared_memory_pair')
assert.deepEqual(record.actions.map(a => a.path), ['topics/pair.md', 'AGENTS.md'])
assert.ok(record.actions.every(a => a.operation === 'create' && a.bytes > 0))

test('an audit record never carries memory contents', () => {
  for (const row of rows()) {
    assert.equal(Object.hasOwn(row, 'content'), false, 'contents stay out of the audit')
  }
})

function test(name, body) { body(); console.log('ok - ' + name) }
console.log('tool audit tests passed')
