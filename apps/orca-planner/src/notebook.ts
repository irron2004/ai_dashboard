import { z } from 'zod'
import { isIPv4 } from 'node:net'
import type { ConnectedProject } from './discover'
import type { Board, ProjectView } from './model'
import { Planner, PlannerError } from './planner'
import type { BoardActions } from './server'
import type { Db } from '@apc/core'

export const notebookConfig = z.object({
  // Only send the notebook's credential over loopback or to a WireGuard-encrypted Tailscale IPv4 address.
  server: z.string().url().refine((value) => {
    const url = new URL(value)
    const [first, second] = url.hostname.split('.').map(Number)
    const tailnet = isIPv4(url.hostname) && first === 100 && second >= 64 && second <= 127
    return url.protocol === 'http:' && !url.username && !url.password && url.pathname === '/' &&
      !url.search && !url.hash && (url.hostname === '127.0.0.1' || tailnet)
  }),
  token: z.string().regex(/^[a-f0-9]{64}$/),
  projectIds: z.array(z.string().min(1)),
})

export function notebookPlanner(local: Planner, db: Db, config: z.infer<typeof notebookConfig>): BoardActions {
  db.exec('CREATE TABLE IF NOT EXISTS notebook_shared_projects (server TEXT, project_id TEXT, PRIMARY KEY (server, project_id))')
  const shared = new Set(config.projectIds)
  for (const row of db.prepare('SELECT project_id FROM notebook_shared_projects WHERE server=?').all(config.server))
    shared.add(String(row.project_id))
  const remember = db.prepare('INSERT OR IGNORE INTO notebook_shared_projects VALUES (?,?)')
  async function remote<T>(path: string, body: unknown): Promise<T> {
    let response
    try {
      response = await fetch(new URL(path, config.server), {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(12000),
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + config.token },
        body: JSON.stringify(body),
      })
    } catch {
      throw new PlannerError('공유 관리표에 연결할 수 없습니다. Tailscale과 데스크톱 연결을 확인하세요.', 503)
    }
    const data = await response.json()
    if (!response.ok) throw new PlannerError(data.error || '공유 관리표 연결 오류', response.status)
    return data as T
  }
  return {
    async board(projects: ConnectedProject[]): Promise<Board> {
      if (!projects.length) return { projects: [], tasks: [] }
      let remoteBoard: Board
      try {
        remoteBoard = await remote<Board>('/board', projects.map((p) => p.id))
        for (const p of remoteBoard.projects) {
          if (!shared.has(p.id)) remember.run(config.server, p.id)
          shared.add(p.id)
        }
      } catch (error) {
        remoteBoard = { projects: [], tasks: [], warnings: [error instanceof Error ? error.message : '공유 관리표 연결 오류'] }
      }
      const localBoard = local.board(projects.filter((p) => !shared.has(p.id)))
      const views = new Map([...localBoard.projects, ...remoteBoard.projects].map((p) => [p.id, p]))
      return {
        projects: projects.map((p): ProjectView => ({
          ...(views.get(p.id) || { file: false, revision: '', warning: '공유 관리표에서 이 프로젝트를 불러올 수 없습니다.' }),
          id: p.id, name: p.name, kind: p.kind, hosts: p.hosts,
          revision: (shared.has(p.id) ? 'shared/' : 'local/') + (views.get(p.id)?.revision || ''),
        })),
        tasks: [...localBoard.tasks, ...remoteBoard.tasks],
        warnings: remoteBoard.warnings,
      }
    },
    async apply(projects, body) {
      const target = z.object({ projectId: z.string(), revision: z.string() }).passthrough().safeParse(body)
      if (!target.success || !projects.some((p) => p.id === target.data.projectId))
        throw new PlannerError('노트북 Orca에 연결된 프로젝트를 찾을 수 없습니다.', 404)
      const isShared = shared.has(target.data.projectId)
      const prefix = isShared ? 'shared/' : 'local/'
      if (!target.data.revision.startsWith(prefix)) throw new PlannerError('저장 위치가 변경되었습니다. 새로고침하세요.')
      const cmd = { ...target.data, revision: target.data.revision.slice(prefix.length) }
      return isShared ? remote<{ pending: boolean }>('/change', cmd) : local.apply(projects, cmd)
    },
  }
}
