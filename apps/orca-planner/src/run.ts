import { mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { openDb } from '@apc/core'
import { discovery } from './discover'
import { Planner } from './planner'
import { plannerServer } from './server'

const dir =
  process.env.ORCA_PLANNER_DATA ||
  join(process.env.XDG_DATA_HOME || join(homedir(), '.local/share'), 'orca-project-planner')
mkdirSync(dir, { recursive: true, mode: 0o700 })
const db = openDb(join(dir, 'planner.sqlite'))
const port = Number(process.env.ORCA_PLANNER_PORT || 4381)
const server = plannerServer(
  new Planner(db),
  await discovery(dir),
  fileURLToPath(new URL('../dist/', import.meta.url)),
)
server.listen(port, '127.0.0.1', () => console.log('Orca 프로젝트 관리  http://127.0.0.1:' + port))
for (const signal of ['SIGTERM', 'SIGINT'])
  process.once(signal, () =>
    server.close(() => {
      db.close()
      process.exit(0)
    }),
  )
