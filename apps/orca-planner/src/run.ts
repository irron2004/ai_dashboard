import { mkdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { openDb } from '@apc/core'
import { discovery } from './discover'
import { Planner } from './planner'
import { plannerServer, sharedServer } from './server'
import { notebookConfig, notebookPlanner } from './notebook'

const dir =
  process.env.ORCA_PLANNER_DATA ||
  join(process.env.XDG_DATA_HOME || join(homedir(), '.local/share'), 'orca-project-planner')
mkdirSync(dir, { recursive: true, mode: 0o700 })
const db = openDb(join(dir, 'planner.sqlite'))
const port = Number(process.env.ORCA_PLANNER_PORT || 4381)
const notebook = process.argv.includes('--notebook')
const list = await discovery(dir, notebook)
const planner = new Planner(db)
const connection = notebook && process.env.ORCA_PLANNER_CONNECTION
const server = plannerServer(
  connection ? notebookPlanner(planner, db, notebookConfig.parse(JSON.parse(readFileSync(connection, 'utf8')))) : planner,
  list,
  fileURLToPath(new URL('../dist/', import.meta.url)),
)
server.listen(port, '127.0.0.1', () => {
  console.log('Orca 프로젝트 관리  http://127.0.0.1:' + port)
  process.send?.('planner-ready')
})
const servers = [server]
if (!notebook && process.env.ORCA_PLANNER_SHARE_KEY_FILE) {
  const peer = sharedServer(planner, list, readFileSync(process.env.ORCA_PLANNER_SHARE_KEY_FILE, 'utf8').trim())
  peer.listen(Number(process.env.ORCA_PLANNER_SHARE_PORT || 14384), '127.0.0.1')
  servers.push(peer)
}
for (const signal of ['SIGTERM', 'SIGINT'])
  process.once(signal, async () => {
    await Promise.all(servers.map((s) => new Promise<void>((done) => s.close(() => done()))))
    db.close()
    process.exit(0)
  })
