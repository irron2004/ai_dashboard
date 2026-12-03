import { fork, spawn } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('.', import.meta.url))
const data = process.env.ORCA_PLANNER_DATA || join(process.env.LOCALAPPDATA, 'OrcaProjectPlanner')
const port = Number(process.env.ORCA_PLANNER_PORT || 4382)
if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('Invalid planner port')
const url = 'http://127.0.0.1:' + port
mkdirSync(data, { recursive: true })
const connection = join(root, 'notebook.json')

async function running() {
  try {
    const res = await fetch(url + '/api/health', { signal: AbortSignal.timeout(1500), redirect: 'error' })
    return res.ok && (await res.json()).service === 'orca-project-planner'
  } catch {
    return false
  }
}
function openBoard() {
  console.log('프로젝트 관리표  ' + url)
  const browser = spawn('rundll32.exe', ['url.dll,FileProtocolHandler', url], { stdio: 'ignore', detached: true })
  browser.on('error', () => console.error('브라우저 주소창에 위 주소를 입력하세요.'))
  browser.unref()
}
if (await running()) {
  openBoard()
} else {
  const child = fork(join(root, 'server', 'planner.mjs'), ['--notebook'], {
    cwd: root,
    env: { ...process.env, ORCA_PLANNER_DATA: data, ORCA_PLANNER_PORT: String(port),
      ...(existsSync(connection) ? { ORCA_PLANNER_CONNECTION: connection } : {}) },
    stdio: ['inherit', 'inherit', 'inherit', 'ipc'],
  })
  let ready = false
  child.on('message', (message) => {
    if (message !== 'planner-ready') return
    ready = true
    console.log('이 창을 닫으면 관리표 서버가 종료됩니다.')
    openBoard()
  })
  child.on('exit', async (code) => {
    if (!ready && await running()) openBoard()
    else process.exitCode = code ?? 1
  })
  process.on('exit', () => { if (child.exitCode === null) child.kill() })
}
