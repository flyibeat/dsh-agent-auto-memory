/**
 * 离线单测：回执队列落盘。宿主重启后内存队列会清空，回执必须能从磁盘读回来。
 * 运行：node test-receipts-persist.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'amem-receipt-'))
process.env.DSH_HOME = path.join(temp, 'dsh')
process.env.DSH_AGENTS_HOME = path.join(temp, 'agents')
fs.mkdirSync(path.join(process.env.DSH_HOME, 'logs'), { recursive: true })
fs.mkdirSync(process.env.DSH_AGENTS_HOME, { recursive: true })

const receiptsFile = path.join(process.env.DSH_HOME, 'logs', 'agent-auto-memory-receipts.json')

// 1) 队列里没有东西时，磁盘上也不该留文件。
const fresh = await import('./background.mjs?case=fresh')
assert.deepEqual(fresh.takeReceipts('s1'), [], 'empty queue')
assert.equal(fs.existsSync(receiptsFile), false, 'no file for empty queue')

// 2) 模拟宿主重启：上一个进程写下的回执，新进程必须读得到。
fs.writeFileSync(receiptsFile, JSON.stringify({
  s1: [{ path: 'topics/通用经验-主.md', operation: 'update', bytes: 128, at: Date.now() }],
}), 'utf8')
const restarted = await import('./background.mjs?case=restarted')
const restored = restarted.takeReceipts('s1')
assert.equal(restored.length, 1, 'receipt restored after restart')
assert.equal(restored[0].path, 'topics/通用经验-主.md', 'path restored')
assert.equal(fs.existsSync(receiptsFile), false, 'file cleared after take')

// 3) 过期条目（超过 24 小时）不再回执，避免重启后翻出陈年旧账。
fs.writeFileSync(receiptsFile, JSON.stringify({
  s2: [{ path: 'topics/旧账.md', operation: 'update', bytes: 1, at: Date.now() - 25 * 60 * 60 * 1000 }],
  s3: [{ path: 'topics/新账.md', operation: 'update', bytes: 2, at: Date.now() }],
}), 'utf8')
const ttl = await import('./background.mjs?case=ttl')
assert.deepEqual(ttl.takeReceipts('s2'), [], 'stale receipt dropped')
assert.equal(ttl.takeReceipts('s3').length, 1, 'fresh receipt kept')

// 4) 审计里必须留下 receipt-taken，便于事后核对回执是否真被消费。
const log = fs.readFileSync(path.join(process.env.DSH_HOME, 'logs', 'agent-auto-memory-background.jsonl'), 'utf8')
  .trim().split('\n').map((line) => JSON.parse(line))
assert.ok(log.some((row) => row.event === 'receipt-taken' && row.count === 1), 'receipt-taken audited')

console.log('receipts persist tests passed')
