import { resolve } from 'node:path'
import { homedir } from 'node:os'
import { rollbackIndex } from './memory-maintenance.mjs'

const [scope, location, mode] = process.argv.slice(2)
if (!['personal','project'].includes(scope) || !location || !['--preview','--apply'].includes(mode)) {
  throw new Error('Usage: node rollback-index.mjs personal|project ROOT --preview|--apply (stop the writer first)')
}
const root = resolve(location)
const sharedRoot = scope === 'personal' ? root : resolve(process.env.DSH_AGENTS_HOME || resolve(homedir(),'.agents'))
const protectedRoot = resolve(process.env.DSH_HOME || resolve(homedir(),'.dsh'))
console.log(JSON.stringify(await rollbackIndex({ scope, root, sharedRoot, protectedRoot }, mode === '--apply')))
