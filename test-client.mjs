import assert from 'node:assert/strict'
let spec
globalThis.window = { __ModuleLoader__: { load: (s) => { spec = s } } }
await import('./client.js')
assert.ok(spec && spec.id === 'dsh-agent-auto-memory', 'loader id')
const react = { createElement: (t, p, ...c) => ({ t, p, c }), useState: () => [0, () => {}], useEffect: () => {} }
const ex = spec.factory((name) => { if (name === 'react') return react; throw new Error('unexpected require ' + name) })
assert.equal(ex.name, 'agent-auto-memory-client')
assert.deepEqual(ex.inject, ['slots', 'configForms', 'remote', 'remote.models'])
const registered = []
let removeGuide
const form = { getSnapshot: () => ({ status: 'ready', value: { receipt: true } }), subscribe: () => () => {}, set: () => true }
const catalog = { groups: [{ id: 'provider', models: [{ id: 'family/m', reasoning: { efforts: [{ id: 'high' }] } }] }] }
// Desktop Remote methods return RemoteResult, not the bare value returned by the Host service.
let response = { ok: true, value: catalog }
const mutations = []
const background = { ...form, mutate: async (...args) => { mutations.push(args); return args[1] === 12 } }
const ctx = {
  slots: {
    spec: (n) => (n === 'plugins.bundle.config' ? {} : undefined),
    register: (s, c) => { registered.push([s, c]); return () => {} },
    inject: (n, fn) => {
      if (n === 'plugins.bundle.settings') {
        removeGuide = fn()
        return removeGuide
      }
      return ['conversation.session.panel.section', 'plugins.detail.section'].includes(n) ? fn() : () => {}
    },
  },
  remote: { models: { catalog: async () => response } },
  configForms: { get: ns => ({ 'agent-auto-memory-checkpoint': form, 'agent-auto-memory-background': background })[ns] },
}
ex.apply(ctx)
const card = registered.find(([spec]) => spec.name === 'plugins.bundle.config')
assert.ok(card, 'settings card registered')
assert.equal(card[0].key, 'dsh-agent-auto-memory')
assert.equal(typeof card[1], 'function', 'card component')
const binding = card[0].inject()
assert.equal(binding.checkpoint, form)
assert.equal(binding.background, background)
assert.deepEqual(await binding.load(), catalog, 'unwrap the successful models/catalog result')
response = { ok: false, error: { message: 'sensitive diagnostic' }, value: catalog }
await assert.rejects(binding.load(), /catalog-request-failed/)
response = { ok: true, value: {} }
await assert.rejects(binding.load(), /catalog-format/)
response = { ok: true, value: { groups: [{ id: 'broken', models: null }] } }
await assert.rejects(binding.load(), /catalog-format/)
response = { ok: true, value: { groups: [], failures: [{ id: 'offline' }] } }
assert.equal((await binding.load()).failures.length, 1)
response = { ok: true, value: { groups: [], failures: [] } }
assert.deepEqual((await binding.load()).groups, [])
response = { ok: true, value: { ...catalog, failures: [{ id: 'partial' }] } }
const retry = await binding.load()
assert.equal(retry.groups[0].models[0].id, 'family/m')
assert.equal(retry.groups[0].models[0].reasoning.efforts[0].id, 'high')
assert.equal(retry.failures.length, 1)
response = catalog
assert.deepEqual(await binding.load(), catalog, 'accept a direct catalog on an unwrapped host')
assert.equal(await binding.chooseModel(JSON.stringify(['provider', 'family/m']), 12), true)
assert.deepEqual(mutations[0], [[
  { op: 'set', path: ['model'], value: { provider: 'provider', model: 'family/m' } },
  { op: 'set', path: ['reasoningEffort'], value: '' },
], 12])
assert.equal(await binding.chooseModel('', 13), false, 'stale write refusal must reach the caller')
assert.deepEqual(mutations[1][0][0].value, { provider: '', model: '' })
const panel = registered.find(([spec]) => spec.name === 'conversation.session.panel.section')
assert.ok(panel, 'session panel section registered')
assert.equal(panel[0].id, 'agent-auto-memory-writes')
assert.equal(panel[0].label(), '记忆写入')
assert.equal(typeof panel[1], 'function', 'panel component')
// Smoke-render the section with a stub React so a mistake in the view throws here.
const rendered = panel[1]({ sessionId: 'session-smoke' })
assert.ok(rendered === null || typeof rendered === 'object', 'section renders without a session-less throw')
const empty = panel[1]({})
assert.equal(empty, null, 'section renders nothing without a session')
react.useState = () => [{ status: 'ready', records: [
  { kind: 'check', outcome: 'pending', chunksChecked: 2, actions: [] },
  { kind: 'maintenance', outcome: 'optimized', actions: [{ path: 'topics/续卷.md', operation: 'create' }] },
  { kind: 'maintenance', outcome: 'maintenance-blocked', target: 'AGENTS.md', actions: [] },
] }, () => {}]
const states = JSON.stringify(panel[1]({ sessionId: 'session-states' }))
assert.match(states, /已检查 2 块，剩余待续查/)
assert.match(states, /记忆超限，已整理：续卷.md/)
assert.match(states, /无法安全整理，原文未强行压缩/)
assert.doesNotMatch(states, /本轮无需记忆/)
react.useState = () => [{ status:'ready', records:[{ kind:'routine', outcome:'partial', writtenEntries:2, pendingCount:1,
  actions:[{path:'topics/成功.md'}], failures:[{topic:'未写.md',scope:'project',code:'no-safe-root-blocks'}] }] },()=>{}]
const partial = JSON.stringify(panel[1]({ sessionId:'partial' }))
assert.match(partial,/已写入 2 条.*成功.md.*待补写 1 条.*项目.*未写.md.*没有可安全下沉的段落/)
assert.doesNotMatch(partial,/其余失败/)
assert.doesNotMatch(partial, /输入缓存命中率/)
const stats = { requests: 3, measured: 2, readTokens: 9, measuredInputTokens: 100 }
const modelStats = { ...stats, provider: 'provider', model: 'sample' }
const overview = { total: stats, latest: { ...modelStats, requests: 1, measured: 0, readTokens: 0, measuredInputTokens: 0 }, models: [modelStats] }
const statsRows = [{ kind: 'check', outcome: 'unchanged', cacheSummary: overview, cache: { ...stats, readTokens: 0 } }]
react.useState = () => [{ status:'ready', records:statsRows }, () => {}]
const info = JSON.stringify(panel[1]({sessionId:'usage'}))
assert.match(info, /输入缓存命中率.*本会话.*最近请求.*未知.*累计.*9%/)
assert.match(info, /provider\/sample.*可计算请求 2\/3/)
assert.match(info, /本次检查.*命中率 0%/)
assert.doesNotMatch(info, /NaN|Infinity/)
const history = registered.find(([slot]) => slot.name === 'plugins.detail.section')
assert.equal(history[0].id, 'agent-auto-memory-writes-history')
assert.equal(history[1]({ subject: { kind: 'bundle', pkg: { name: 'unrelated-plugin' } } }), null)
assert.equal(typeof history[1]({ subject: { kind: 'bundle', pkg: { name: 'dsh-agent-auto-memory' } } }).t, 'function')
const pages = history[1]({ subject: { pkg: { name: spec.id } } })
react.useState = init => [init === null ? {before:null, attempt:0, records:statsRows, cacheSummary:overview, next:null} : init, () => {}]
assert.match(JSON.stringify(pages.t(pages.p)), /全部会话.*未知.*累计.*9%/)
// These exercise the registered component and its real save handlers, not a second UI implementation.
const checkpointPage = registered.find(([slot]) => slot.name === 'plugins.row.config')
assert.equal(checkpointPage[0].key, 'dsh-agent-auto-memory#agent-auto-memory-checkpoint')
assert.equal(checkpointPage[0].inject().compact, true)
const selection = { status: 'ready', value: { delivery: 'background', receipt: false }, revision: 8, writable: true }
const backgroundView = { status: 'ready', value: {}, revision: 2, writable: true }
const live = [{ moduleName: 'dsh-agent-auto-memory/checkpoint', enabled: true, fiberPhase: 'active' },
  { moduleName: 'dsh-agent-auto-memory/background', enabled: true, fiberPhase: 'active' }]
ctx.remote.pluginManager = { listPlugins: async () => ({ ok: true, value: live }) }
assert.deepEqual(await binding.parts(), { check: true, worker: true })
live[1].enabled = false
assert.deepEqual(await binding.parts(), { check: true, worker: false })
ctx.remote.pluginManager.listPlugins = async () => ({ ok: false })
await assert.rejects(binding.parts(), /unavailable/)
const saved = []
form.getSnapshot = () => selection
background.getSnapshot = () => backgroundView
form.mutate = async (ops, revision) => { saved.push([ops, revision]); return revision === 8 }
react.useSyncExternalStore = (_, get) => get()
react.useCallback = fn => fn
let feedback
react.useState = initial => [initial, result => { if (result?.text) feedback = result }]
function find(tree, name) {
  if (!tree || typeof tree !== 'object') return
  if (tree.t === name) return tree
  for (const child of tree.c || []) { const match = find(child, name); if (match) return match }
}
function controls(status = { check: true, worker: true }) {
  const tree = card[1](binding)
  const mode = tree.c[0]
  const initial = react.useState
  react.useState = value => [value === null ? status : value, () => {}]
  const ui = mode.t(mode.p)
  react.useState = initial
  return { select: find(ui, 'select'), notice: find(ui, 'input'), text: JSON.stringify(ui), tree }
}
const page = controls()
assert.match(page.text, /当前生效：后台执行/)
assert.equal(page.select.p.value, 'background')
assert.match(page.text, /后台执行（默认）/)
assert.match(page.text, /主会话执行（插入检查指令）/)
assert.equal(page.notice.p.checked, false)
assert.equal(page.select.p.disabled, false)
// The Host places bundle.settings after all forms, immediately before its component switches.
const partsSlot = registered.find(([slot]) => slot.name === 'plugins.bundle.settings')
assert.ok(partsSlot, 'component guide registered before the switches')
const subject = { kind: 'bundle', pkg: { name: spec.id } }
assert.equal(partsSlot[1]({ subject: { kind: 'bundle', pkg: { name: 'other' } } }), null)
assert.equal(partsSlot[1]({ subject: { ...subject, kind: 'row' } }), null)
const guide = partsSlot[1]({ subject })
const legend = guide.t(guide.p)
assert.equal(legend.t, 'section')
assert.equal(find(legend, 'strong').c[0], '六个组件分别做什么？')
const legendContent = JSON.stringify(legend)
assert.doesNotMatch(legendContent, /"t":"(?:details|summary|button)"/)
for (const key of ['插件入口', '后台提取与写入', '轮末检查', '共享记忆写入', '项目记忆写入', '工作区授权']) {
  assert.ok(legendContent.includes(key), key)
}
assert.equal(find(page.tree, guide.t), undefined, 'no duplicate guide in the form')
assert.equal(find(card[1](checkpointPage[0].inject()), guide.t), undefined, 'no guide on the compact row page')
await page.select.p.onChange({ target: { value: 'inline' } })
assert.deepEqual(saved.pop(), [[{ op: 'set', path: ['delivery'], value: 'inline' }], 8])
assert.match(feedback.text, /已保存/)
await page.notice.p.onChange({ target: { checked: true } })
assert.deepEqual(saved.pop(), [[{ op: 'set', path: ['receipt'], value: true }], 8])
assert.match(controls({ check: true, worker: false }).text, /后台未运行/)
assert.match(controls({ check: false, worker: true }).text, /轮末检查/)
assert.match(controls({}).text, /未能确认/)
const advanced = page.tree.c[2]
const controlsTree = advanced.t(advanced.p)
assert.deepEqual(controlsTree.c.map(group => group.t), Array(4).fill('details'))
assert.match(JSON.stringify(controlsTree), /检查条件与频率/)
const strategy = find(controlsTree, 'select')
await strategy.p.onChange({ target: { value: 'trigger-aware' } })
assert.deepEqual(saved.pop(), [[{ op: 'set', path: ['mode'], value: 'trigger-aware' }], 8])
const limits = controlsTree.c[1]
const preview = find(limits, 'input')
await preview.p.onChange({ target: { checked: true } })
assert.deepEqual(mutations.at(-1), [[{ op: 'set', path: ['dryRun'], value: true }], 2])
const idSwitch = limits.c[1].c.find(item => item?.t === 'label' && item.c.includes('使用独立的后台会话 ID'))
assert.ok(idSwitch)
assert.equal(find(idSwitch, 'input').p.checked, true)
await find(idSwitch, 'input').p.onChange({ target: { checked: false } })
assert.deepEqual(mutations.at(-1), [[{ op: 'set', path: ['stableSessionId'], value: false }], 2])
assert.match(JSON.stringify(controlsTree), /记忆整理与索引/)
assert.match(JSON.stringify(controlsTree), /记录与诊断/)
// Without the Host's pre-switch slot the guide stays at the end, even after optional fields.
removeGuide()
selection.value.lastWrite = 'example'
const fallback = () => card[1](card[0].inject()).c.filter(Boolean)
const withLastWrite = fallback()
assert.equal(withLastWrite.filter(item => item.t === guide.t).length, 1)
assert.equal(withLastWrite.at(-1).t, guide.t)
assert.match(JSON.stringify(withLastWrite.at(-2)), /最近写入：example/)
assert.equal(find(card[1](checkpointPage[0].inject()), guide.t), undefined)
selection.value.delivery = 'inline'
assert.equal(fallback().at(-1).t, guide.t)
const inline = controls({ check: true, worker: false })
assert.match(inline.text, /当前生效：主会话执行/)
assert.equal(inline.notice, undefined)
assert.equal(inline.select.p.value, 'inline')
selection.revision = 9
await controls().select.p.onChange({ target: { value: 'background' } })
assert.ok(feedback.error && /未保存/.test(feedback.text), 'revision conflict is not a success')
assert.deepEqual(saved.pop(), [[{ op: 'set', path: ['delivery'], value: 'background' }], 9])
selection.writable = false
assert.equal(controls().select.p.disabled, true)
selection.status = 'loading'
assert.equal(controls().select.p.value, '')
selection.status = 'unavailable'
assert.equal(controls().select.p.disabled, true)
assert.match(controls().text, /执行方式不可用/)
for (const id of ['', '/checkpoint', '/background', '/writer', '/project-writer', '/workspace-grant']) {
  for (const lang of ['zh', 'en']) {
    const { default: { meta } } = await import('dsh-agent-auto-memory' + id + '/locale/' + lang + '.json', { with: { type: 'json' } })
    assert.ok(meta.title && meta.description)
    if (lang === 'zh') assert.match(meta.description, /[一-龥]/)
  }
}
console.log('client tests passed')
