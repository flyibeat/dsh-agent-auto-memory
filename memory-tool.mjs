import { homedir } from 'node:os'
import { resolve } from 'node:path'
import { writeSharedMemory, writeSharedMemoryPair } from './memory-store.mjs'
import { assertMainMemoryWriter } from './memory-scope.mjs'
import { auditToolWrite } from './tool-audit.mjs'
import { noteMemoryWrite, queryTopics, manageTopic } from './memory-maintenance.mjs'
import { findProjectRoot, sessionCwdOf } from './project-memory-tool.mjs'

export const inject = ['tools']
let queue = Promise.resolve()

function agentsHome() {
  const configured = process.env.DSH_AGENTS_HOME
  return resolve(configured && configured.trim() ? configured.trim() : resolve(homedir(), '.agents'))
}

/** Session identity for an audit record; the panel filters on it. */
function auditScope(exec) {
  const session = exec && exec.agent && exec.agent.session
  return {
    sessionId: session && typeof session.id === 'string' ? session.id : '',
    ...(session && Number.isSafeInteger(session.turn) ? { turn: session.turn } : {}),
  }
}

function queued(run) {
  const current = queue.then(run, run)
  queue = current.then(() => undefined, () => undefined)
  return current
}

const writeParameters = {
  type: 'object',
  properties: {
    path: { type: 'string' },
    content: { type: 'string' },
    expectedRevision: { type: 'string' },
  },
  required: ['path', 'content', 'expectedRevision'],
  additionalProperties: false,
}

const writeResult = {
  type: 'object',
  properties: {
    path: { type: 'string' }, operation: { type: 'string' }, revision: { type: 'string' },
    bytes: { type: 'integer' }, lineCount: { type: 'integer' }, backup: { type: 'string' },
  },
  required: ['path', 'operation', 'revision', 'bytes', 'lineCount'],
  additionalProperties: false,
}

export function applyMemoryTool(ctx, config = {}) {
  if (config.enabled === false) return
  const disposers = []
  const run = async (args,exec,mutate) => {
    assertMainMemoryWriter(exec)
    const sharedRoot = agentsHome(), cwd = sessionCwdOf(exec)
    const protectedRoot = resolve(process.env.DSH_HOME?.trim() || resolve(homedir(), '.dsh'))
    const scope = args.scope === 'project' ? 'project' : 'personal'
    const root = scope === 'personal' ? sharedRoot : cwd && findProjectRoot(cwd).root
    if (!root) throw new Error('project-root-not-found')
    const opts = { root, scope, sharedRoot, protectedRoot }
    if (mutate) return manageTopic(opts, args.path, args.action)
    const offset = Number.isSafeInteger(args.offset) && args.offset > 0 ? args.offset : 0
    const rows = await queryTopics(opts, { query: args.query, isolated: args.isolated === true, offset, limit:13 })
    if (rows.length === 1 && !offset && args.query?.trim() && !args.isolated) {
      try { await manageTopic(opts,rows[0].path,'use') } catch { return { rows, heatRecorded: false } }
      return { rows, heatRecorded: true }
    }
    return { rows:rows.slice(0,12), nextOffset:rows.length>12 ? offset+12 : null, heatRecorded:false }
  }
  const scopeField = { type:'string', enum:['personal','project'] }
  for (const mutate of [false,true]) {
    disposers.push(ctx.tools.register({
      name: mutate ? 'manage_memory_topic' : 'search_memory_topics',
      description: mutate ? 'Main sessions: record a confirmed topic use, pin/unpin or restore an isolated index entry. Never deletes content. Use an exact path returned by search_memory_topics.'
        : 'Search hot and cold memory topic metadata in the personal or project scope, without opening the files. Use isolated=true to locate recoverable entries. A single matched query records one hit.',
      parameters: { type:'object', additionalProperties:false, required:mutate ? ['scope','path','action'] : ['scope','query'],
        properties: mutate ? {scope:scopeField,path:{type:'string'},action:{type:'string',enum:['use','pin','unpin','restore']}}
          : {scope:scopeField,query:{type:'string'},isolated:{type:'boolean'},offset:{type:'integer',minimum:0}} },
      output: { schema:{ type:'object', properties:mutate ? {path:{type:'string'},action:{type:'string'},pinned:{type:'boolean'}} : {
        rows:{type:'array',items:{type:'object',properties:{scope:{type:'string'},path:{type:'string'},topic:{type:'string'},
          label:{type:'string'},keywords:{type:'string'},tier:{type:'string'},pinned:{type:'boolean'}}}},
        nextOffset:{anyOf:[{type:'integer'},{type:'null'}]},heatRecorded:{type:'boolean'} } },
        render:(_args,value)=>[{type:'text',text:JSON.stringify(value)}] },
      execute:(args,exec)=>run(args,exec,mutate), isConcurrencySafe:()=>false,
    }))
  }
  disposers.push(ctx.tools.register({
    name: config.toolName || 'write_shared_memory',
    description: 'Main sessions only; subagents must return findings to their parent and cannot use this tool. Create or atomically replace one file in the shared agent memory root. Read it first and pass its SHA-256 revision, or pass the literal string absent to create it. Allowed paths are AGENTS.md and topics/<single-name>.md. Updating an existing target retains exactly its immediately previous version with source metadata.',
    parameters: {
      ...writeParameters,
      properties: {
        path: { type: 'string', description: 'AGENTS.md or topics/<single-name>.md relative to the shared memory root.' },
        content: { type: 'string', description: 'Complete UTF-8 content, at most 1 MiB.' },
        expectedRevision: { type: 'string', description: 'Required observed lowercase SHA-256, or the literal string absent for create-only.' },
      },
    },
    output: {
      schema: writeResult,
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(args, exec) {
      assertMainMemoryWriter(exec)
      const root = agentsHome(), coordinate = auditScope(exec)
      const value = await queued(() => writeSharedMemory(root, args))
      noteMemoryWrite(coordinate, 'personal', root, [value.path])
      // The panel shows what the tools wrote, not only what the background writer wrote.
      auditToolWrite({ event: 'inline-write', ...coordinate, tool: 'write_shared_memory', path: value && value.path, bytes: value && value.bytes, operation: value && value.operation })
      return value
    },
    isConcurrencySafe: () => false,
  }))

  disposers.push(ctx.tools.register({
    name: config.batchToolName || 'write_shared_memory_pair',
    description: 'Main sessions only; subagents must return findings to their parent and cannot use this tool. Atomically coordinate one shared topic write with its AGENTS.md index write. Both complete contents and both observed revisions are required. The tool stages and validates both files before commit, keeps a recovery journal, and rolls back a partial pair.',
    parameters: {
      type: 'object',
      properties: {
        topic: {
          ...writeParameters,
          description: 'One topics/<single-name>.md create or update.',
          properties: {
            path: { type: 'string', description: 'topics/<single-name>.md only.' },
            content: { type: 'string', description: 'Complete topic UTF-8 content, at most 1 MiB.' },
            expectedRevision: { type: 'string', description: 'Observed topic revision, or absent for create-only.' },
          },
        },
        index: {
          ...writeParameters,
          description: 'The matching AGENTS.md topic-index update.',
          properties: {
            path: { type: 'string', description: 'Must be AGENTS.md.' },
            content: { type: 'string', description: 'Complete shared-root AGENTS.md UTF-8 content, at most 1 MiB.' },
            expectedRevision: { type: 'string', description: 'Observed AGENTS.md revision.' },
          },
        },
      },
      required: ['topic', 'index'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: { operation: { type: 'string' }, topic: writeResult, index: writeResult },
        required: ['operation', 'topic', 'index'],
        additionalProperties: false,
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(args, exec) {
      assertMainMemoryWriter(exec)
      const root = agentsHome(), coordinate = auditScope(exec)
      const value = await queued(() => writeSharedMemoryPair(root, args))
      noteMemoryWrite(coordinate, 'personal', root, [value.topic.path, value.index.path])
      auditToolWrite({ event: 'inline-write', ...coordinate, tool: 'write_shared_memory_pair',
        path: value.topic.path,
        actions: [value.topic, value.index].map(({ path, operation, bytes }) => ({ path, operation, bytes })) })
      return value
    },
    isConcurrencySafe: () => false,
  }))

  return () => { for (const dispose of disposers.reverse()) { try { dispose?.() } catch {} } }
}
