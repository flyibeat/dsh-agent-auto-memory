import assert from 'node:assert/strict'
import { buildEntry, composeTopic, ensureIndex, keywordsFromTopic, parseBudget, splitEntries, validateKeywords } from './compose.mjs'

const when = '2026-12-12'
const entry = buildEntry('标题', '正文第一行\n\n正文第二行', '标签1,标签2', when)
assert.ok(entry.startsWith('## 标题（' + when + '）\n\n正文第一行'))

const doc = '# 主题\n\n> 说明\n\n## 旧条目（2026-12-01）\n\n旧正文\n'
const composed = composeTopic({
  existingText: doc,
  entries: [{ title: '新条目', body: '新正文' }],
  scope: 'personal',
  topicLabel: '主题',
  when,
  limits: { bytes: 51200, entries: 40 },
})
assert.equal(composed.changed, true)
assert.ok(composed.text.indexOf('## 新条目') < composed.text.indexOf('## 旧条目'))
assert.ok(composed.text.startsWith('# 主题'))

const dup = composeTopic({
  existingText: doc,
  entries: [{ title: '旧条目', body: '旧正文' }],
  scope: 'personal',
  topicLabel: '主题',
  when,
  limits: { bytes: 51200, entries: 40 },
})
assert.equal(dup.changed, false)
assert.equal(dup.skipped.length, 1)

const kw = keywordsFromTopic('## 旧条目（2026-12-01）\n\n正文包含 自动记忆 与 checkpoint 两个词\n')
assert.deepEqual(kw.items.length > 0, true)

const root = '# 根\n\n## 主题索引\n\n| 主题 | 文件 | 关键词 |\n|---|---|---|\n| 甲 | \x60topics/甲.md\x60 | 甲 |\n'
const added = ensureIndex(root, '乙', '乙.md', '乙、丙', 'topics/')
assert.equal(added.changed, true)
assert.ok(added.text.includes('\x60topics/乙.md\x60'))
const again = ensureIndex(added.text, '乙', '乙.md', '乙、丙', 'topics/')
assert.equal(again.changed, false)
const formatted = root.replaceAll('\n', '\r\n') + '\r\n~~~md\r\n| 示例 | \x60topics/丙.md\x60 | 丙 |\r\n~~~\r\n'
const afterFormatted = ensureIndex(formatted, '丙', '丙.md', '丙')
assert.equal(afterFormatted.changed, true, 'an index example in a fenced block is not a registration')
assert.equal(afterFormatted.text.replace('| 丙 | \x60topics/丙.md\x60 | 丙 |\r\n', ''), formatted)

assert.throws(() => validateKeywords('甲|乙'), /表格破坏符号/)
assert.throws(() => validateKeywords('一、二、三、四、五、六、七、八、九、十、十一'), /超过上限/)
const budget = parseBudget('> 记忆预算：root-kb=30 longdoc-kb=50 longdoc-entries=40')
assert.deepEqual(budget, { rootKb: 30, longdocKb: 50, longdocEntries: 40 })
const parsed = splitEntries(doc)
assert.equal(parsed.length, 1)
console.log('compose tests passed')
