import { afterEach, beforeEach, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDb, type Db } from '@apc/core'
import { Planner } from './planner'
import type { ConnectedProject } from './discover'
import { plannerServer, sharedServer } from './server'
import { notebookPlanner } from './notebook'

let dir: string, db: Db, planner: Planner, projects: ConnectedProject[]
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'planner-test-'))
  projects = [
    { id: 'folder:one', name: 'Same name', kind: 'folder', paths: [dir] },
    { id: 'git:two', name: 'Same name', kind: 'git', paths: [] },
  ]
  db = openDb(join(dir, 'data.sqlite'))
  planner = new Planner(db)
})
afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})
function view() {
  return planner.board(projects)
}
function apply(fields: object) {
  return planner.apply(projects, { projectId: projects[0].id, revision: view().projects[0].revision, ...fields })
}
const newTask = { action: 'save', title: '테스트 작업', status: 'doing', due: '2026-12-10', priority: 'high' }
const file = 'project: sample\nstatus: active\nupdated: "2026-12-01"\ntasks: []\n'

it('uses notebook membership and routes shared and notebook-only edits to their own stores', async () => {
  const peer = sharedServer(planner, async () => ({ projects, warnings: [] }), 'a'.repeat(64))
  await new Promise<void>((ok) => peer.listen(0, '127.0.0.1', ok))
  const address = peer.address()
  if (!address || typeof address === 'string') throw Error('port')
  const server = 'http://127.0.0.1:' + address.port
  const notebookDb = openDb(':memory:')
  const notebookLocal = new Planner(notebookDb)
  const notebookProjects = [{ ...projects[1], id: 'notebook-only' }, { ...projects[0], name: 'Notebook name' }]
  const notebook = notebookPlanner(notebookLocal, notebookDb, { server, token: 'a'.repeat(64), projectIds: [] })
  try {
    expect((await fetch(server + '/board', { method: 'POST' })).status).toBe(401)
    const first = await notebook.board(notebookProjects)
    expect(first.projects.map((p) => p.id)).toEqual(notebookProjects.map((p) => p.id))
    for (const p of first.projects)
      await notebook.apply(notebookProjects, { ...newTask, projectId: p.id, revision: p.revision })
    expect(view().tasks.map((t) => t.projectId)).toEqual([projects[0].id])
    expect(notebookLocal.board(notebookProjects).tasks.map((t) => t.projectId)).toEqual(['notebook-only'])
    const updated = await notebook.board(notebookProjects)
    expect(updated.projects[1].name).toBe('Notebook name')
    expect(updated.tasks).toHaveLength(2)
    await expect(notebook.apply(notebookProjects, { ...newTask, projectId: projects[1].id, revision: '' })).rejects.toThrow(/노트북 Orca/)
    await new Promise<void>((done) => peer.close(() => done()))
    const offline = await notebook.board(notebookProjects)
    expect(offline.projects[1].warning).toBeTruthy()
    expect(offline.tasks.map((t) => t.projectId)).toEqual(['notebook-only'])
    await expect(notebook.apply(notebookProjects, { ...newTask, projectId: projects[0].id, revision: updated.projects[1].revision })).rejects.toThrow()
  } finally {
    if (peer.listening) await new Promise<void>((done) => peer.close(() => done()))
    notebookDb.close()
  }
})

it('keeps folder tasks, independent work dates and stable project IDs across restarts', () => {
  apply(newTask)
  const [task] = view().tasks
  const rev = view().projects[0].revision
  apply({ action: 'plan', id: task.id, plan: { start: '2026-12-01', end: '2026-12-03' } })
  expect(() => apply({ ...newTask, id: task.id, revision: rev })).toThrow(/다른 변경/)
  db.close()
  db = openDb(join(dir, 'data.sqlite'))
  planner = new Planner(db)
  projects[0].name = 'Renamed'
  expect(view().tasks[0]).toMatchObject({
    id: task.id,
    projectId: 'folder:one',
    due: '2026-12-10',
    plan: { end: '2026-12-03' },
  })
  apply({ ...newTask, id: task.id, status: 'done' })
  expect(view().tasks[0].status).toBe('done')
  expect(() => apply({ ...newTask, due: '2026-02-30' })).toThrow()
  expect(() => apply({ action: 'plan', id: task.id, plan: { start: '2026-12-04', end: '2026-12-01' } })).toThrow()
  apply({ action: 'delete', id: task.id })
  expect(view().tasks).toHaveLength(0)
})
it('applies only the reviewed file proposal, preserving existing local tasks', () => {
  apply(newTask)
  const path = join(dir, 'next.yml')
  writeFileSync(path, file)
  expect(apply({ ...newTask, title: '파일 작업' }).pending).toBe(true)
  expect(readFileSync(path, 'utf8')).toBe(file)
  const pending = view().projects[0].pending!
  expect(pending.changes).toHaveLength(1)
  expect(() => apply({ action: 'approve', hash: 'stale' })).toThrow()
  apply({ action: 'approve', hash: pending.hash })
  expect(view().tasks.map((t) => t.title)).toEqual(['테스트 작업', '파일 작업'])
  const fileTask = view().tasks.find((t) => t.file)!
  apply({ action: 'delete', id: fileTask.id })
  writeFileSync(path, readFileSync(path, 'utf8') + '\n# outside change\n')
  expect(view().projects[0].pending?.conflict).toBe(true)
  expect(() => apply({ action: 'approve', hash: view().projects[0].pending!.hash })).toThrow()
  apply({ action: 'discard', hash: view().projects[0].pending!.hash })
  expect(view().tasks).toHaveLength(2)
})
it('rejects edits from another origin and accepts same-origin requests', async () => {
  const server = plannerServer(planner, async () => ({ projects, warnings: [] }), dir)
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok))
  try {
    const address = server.address()
    if (!address || typeof address === 'string') throw Error('port')
    const origin = 'http://127.0.0.1:' + address.port
    const payload = JSON.stringify({
      ...newTask,
      projectId: projects[0].id,
      revision: view().projects[0].revision,
    })
    for (const [from, status] of [
      ['http://example.invalid', 403],
      [origin, 200],
    ] as const) {
      const res = await fetch(origin + '/api/change', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: from },
        body: payload,
      })
      expect(res.status).toBe(status)
    }
    const result = await (await fetch(origin + '/api/board')).json()
    expect(result.projects).toHaveLength(2)
    expect(result.tasks).toHaveLength(1)
  } finally {
    await new Promise<void>((done) => server.close(() => done()))
  }
})
