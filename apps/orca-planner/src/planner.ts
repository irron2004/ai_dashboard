import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { Db } from '@apc/core'
import { migratePm, NextYmlStore, TaskCommandService, TaskStore } from '@apc/pm'
import { ProjectSchema, type Project, type Task } from '@apc/shared'
import type { ConnectedProject } from './discover'
import { priorities, stageNames, type Board, type Item, type Pending, type Plan, type ProjectView } from './model'

const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((value) => {
    const date = new Date(value + 'T00:00:00Z')
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
  }, 'invalid date')
const base = z.object({ projectId: z.string(), revision: z.string() })
const change = z.discriminatedUnion('action', [
  base.extend({
    action: z.literal('save'),
    id: z.string().optional(),
    title: z
      .string()
      .trim()
      .min(1)
      .max(1000)
      .regex(/^[^\r\n]+$/),
    status: z.enum(['todo', 'doing', 'done', 'blocked']),
    priority: z.enum(['high', 'medium', 'low']),
    due: z.union([day, z.literal('')]),
  }),
  base.extend({
    action: z.literal('plan'),
    id: z.string(),
    plan: z
      .object({ start: day, end: day })
      .refine((v) => v.start <= v.end)
      .nullable(),
  }),
  base.extend({ action: z.enum(['approve', 'discard']), hash: z.string() }),
  base.extend({ action: z.literal('delete'), id: z.string() }),
])
export type Change = z.infer<typeof change>
export class PlannerError extends Error {
  constructor(
    message: string,
    readonly status = 409,
  ) {
    super(message)
  }
}
function item(task: Task, file: boolean): Item {
  const status =
    task.status === 'done'
      ? 'done'
      : task.blockedBy.length
        ? 'blocked'
        : task.status === 'in_progress'
          ? 'doing'
          : 'todo'
  return {
    id: task.id,
    projectId: task.projectId,
    title: task.title,
    priority: task.priority,
    status,
    due: task.dueDate || '',
    note: task.acceptanceCriteria.join('\n'),
    file,
  }
}
function describe(t: Item) {
  return [t.title, stageNames[t.status], priorities[t.priority], t.due || '마감 미지정'].join(' · ')
}
function differences(before: Item[], after: Item[]): string[] {
  const original = new Map(before.map((t) => [t.id, t]))
  const changes: string[] = []
  for (const t of after) {
    const prior = original.get(t.id)
    if (!prior) changes.push('추가 · ' + describe(t))
    else if (describe(prior) !== describe(t)) changes.push(describe(prior) + ' → ' + describe(t))
    original.delete(t.id)
  }
  for (const t of original.values()) changes.push('삭제 · ' + describe(t))
  return changes
}
export class Planner {
  private readonly registry = new Map<string, Project>()
  private readonly files = new NextYmlStore(this.registry)
  private readonly local: TaskStore
  private readonly commands: TaskCommandService
  constructor(private readonly db: Db) {
    migratePm(db)
    db.exec(`CREATE TABLE IF NOT EXISTS planner_dates(task_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, start TEXT NOT NULL, end TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS planner_dates_project ON planner_dates(project_id);
      CREATE TABLE IF NOT EXISTS planner_proposals(project_id TEXT PRIMARY KEY, hash TEXT NOT NULL)`)
    this.local = new TaskStore(db)
    this.commands = new TaskCommandService(this.local, (id) => this.registry.has(id))
  }
  private read(p: ConnectedProject) {
    this.registry.set(
      p.id,
      ProjectSchema.parse({ id: p.id, name: p.name, status: 'active', projectType: 'git', repoPaths: p.paths }),
    )
    const tasks = this.local.listByProject(p.id).map((t) => item(t, false))
    const view: ProjectView = { id: p.id, name: p.name, kind: p.kind, hosts: p.hosts, file: false, revision: '' }
    let fileHash = ''
    try {
      const snap = this.files.readProject(p.id)
      if (snap.managed) {
        view.file = true
        fileHash = snap.canonicalHash
        const canonical = snap.tasks.map((t) => item(t, true))
        tasks.push(...canonical)
        if (snap.proposalError) view.warning = 'next.proposal.yml을 읽을 수 없습니다. 대시보드에서 확인하세요.'
        if (snap.proposal) {
          const { proposalHash: hash, conflict } = snap.proposal
          const owned =
            this.db.prepare('SELECT hash FROM planner_proposals WHERE project_id=?').get(p.id)?.hash === hash
          const pending: Pending = {
            hash,
            conflict,
            needsDesktop: !owned || !!snap.proposal.noteConversions.length,
            changes: differences(
              canonical,
              snap.proposal.tasks.map((t) => item(t, true)),
            ),
          }
          view.pending = pending
        }
      }
    } catch {
      view.warning = 'next.yml을 불러올 수 없습니다. 파일 형식과 프로젝트 경로를 확인하세요.'
    }
    const plans = this.db.prepare('SELECT task_id, start, end FROM planner_dates WHERE project_id=?').all(p.id)
    const byId = new Map(
      plans.map((row) => [row.task_id, { start: String(row.start), end: String(row.end) } satisfies Plan]),
    )
    for (const t of tasks) t.plan = byId.get(t.id)
    view.revision = createHash('sha256')
      .update(JSON.stringify([fileHash, view.pending?.hash, tasks]))
      .digest('hex')
    return { view, tasks }
  }
  board(projects: ConnectedProject[]): Board {
    const rows = projects.map((p) => this.read(p))
    return { projects: rows.map((r) => r.view), tasks: rows.flatMap((r) => r.tasks) }
  }
  apply(projects: ConnectedProject[], value: unknown) {
    const parsed = change.safeParse(value)
    if (!parsed.success) throw new PlannerError('제목, 상태, 날짜와 예정 기간을 확인하세요.', 400)
    const cmd = parsed.data
    const p = projects.find((p) => p.id === cmd.projectId)
    if (!p) throw new PlannerError('Orca에 연결된 프로젝트를 찾지 못했습니다.', 404)
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = this.mutate(p, cmd)
      this.db.exec('COMMIT')
      return result
    } catch (err) {
      this.db.exec('ROLLBACK')
      throw err
    }
  }
  private mutate(p: ConnectedProject, cmd: Change) {
    const { view, tasks } = this.read(p)
    if (view.revision !== cmd.revision)
      throw new PlannerError('다른 변경이 있습니다. 최신 내용을 확인하고 다시 편집하세요.')
    if (view.warning) throw new PlannerError(view.warning)
    if ('hash' in cmd) {
      if (!view.pending || view.pending.needsDesktop || view.pending.hash !== cmd.hash)
        throw new PlannerError('제안이 변경되었습니다.')
      const result = this.files[cmd.action](p.id, cmd.hash)
      if (!result.ok) throw new PlannerError('파일 변경을 반영하지 못했습니다 · ' + result.reason)
      this.db.prepare('DELETE FROM planner_proposals WHERE project_id=?').run(p.id)
      if (cmd.action === 'approve') {
        const keep = new Set(result.tasks.map((t) => t.id))
        for (const t of tasks)
          if (t.file && !keep.has(t.id)) this.db.prepare('DELETE FROM planner_dates WHERE task_id=?').run(t.id)
      }
      return { pending: false }
    }
    const existing = tasks.find((t) => t.id === cmd.id)
    if (cmd.id !== undefined && !existing) throw new PlannerError('할 일을 찾지 못했습니다.', 404)
    if (cmd.action === 'plan') {
      if (cmd.plan)
        this.db
          .prepare(
            'INSERT INTO planner_dates VALUES(?,?,?,?) ON CONFLICT(task_id) DO UPDATE SET start=excluded.start,end=excluded.end',
          )
          .run(cmd.id, p.id, cmd.plan.start, cmd.plan.end)
      else this.db.prepare('DELETE FROM planner_dates WHERE task_id=?').run(cmd.id)
      return { pending: false }
    }
    const file = existing?.file ?? view.file
    if (file && view.pending) throw new PlannerError('이 프로젝트에 검토할 변경이 있습니다.')
    if (
      cmd.action === 'save' &&
      ((cmd.status === 'blocked' && existing?.status !== 'blocked') ||
        (existing?.status === 'blocked' && !['done', 'blocked'].includes(cmd.status)))
    )
      throw new PlannerError('차단된 작업은 의존성을 해소하거나 완료할 수 있습니다.')
    const input =
      cmd.action === 'save'
        ? {
            title: cmd.title,
            status:
              cmd.status === 'doing'
                ? ('in_progress' as const)
                : cmd.status === 'done'
                  ? ('done' as const)
                  : ('todo' as const),
            priority: cmd.priority,
            dueDate: cmd.due || undefined,
          }
        : undefined
    if (file) {
      const result = !input
        ? this.files.deleteTask(p.id, existing!.id)
        : existing
          ? this.files.updateTask(p.id, { ...input, taskId: existing.id })
          : this.files.createTask(p.id, input)
      if (!result.ok) throw new PlannerError('파일 변경 제안을 저장하지 못했습니다 · ' + result.reason)
      this.db.prepare('INSERT OR REPLACE INTO planner_proposals VALUES(?,?)').run(p.id, result.proposalHash)
      return { pending: true }
    }
    const result = !input
      ? this.commands.delete({ projectId: p.id, taskId: existing!.id })
      : existing
        ? this.commands.update({ ...input, projectId: p.id, taskId: existing.id })
        : this.commands.create({ projectId: p.id, ...input })
    if (!result.ok) throw new PlannerError('저장하지 못했습니다 · ' + result.reason)
    if (!input) this.db.prepare('DELETE FROM planner_dates WHERE task_id=?').run(existing!.id)
    return { pending: false }
  }
}
