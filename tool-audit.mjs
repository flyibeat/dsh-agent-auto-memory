/**
 * Audit lines for writes made by the dedicated tools rather than the background writer.
 *
 * The panel reads one audit file; without this line an inline write looked exactly like a
 * turn that wrote nothing, which is why a long session appeared never to check in.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const NS = 'agent-auto-memory'

function dshHome() {
  const value = process.env.DSH_HOME
  return path.resolve(value && value.trim() ? value.trim() : path.join(os.homedir(), '.dsh'))
}

/**
 * Append one record for a completed tool write.
 * @param record - event name plus the facts the panel shows; never memory contents.
 */
export function auditToolWrite(record) {
  try {
    const dir = path.join(dshHome(), 'logs')
    fs.mkdirSync(dir, { recursive: true })
    fs.appendFileSync(path.join(dir, 'agent-auto-memory-background.jsonl'),
      JSON.stringify({ at: new Date().toISOString(), ns: NS, ...record }) + '\n', 'utf8')
  } catch {
    /* Audit must never fail a write. */
  }
}
