export type Stage = 'todo' | 'doing' | 'blocked' | 'done'
export type Priority = 'low' | 'medium' | 'high'
export interface Plan {
  start: string
  end: string
}
export interface Item {
  id: string
  projectId: string
  title: string
  status: Stage
  priority: Priority
  due: string
  note: string
  file: boolean
  plan?: Plan
}
export interface Pending {
  hash: string
  changes: string[]
  conflict: boolean
  needsDesktop: boolean
}
export interface ProjectView {
  id: string
  name: string
  kind: 'git' | 'folder'
  file: boolean
  revision: string
  hosts?: string[]
  warning?: string
  pending?: Pending
}
export interface Board {
  warnings?: string[]
  projects: ProjectView[]
  tasks: Item[]
}

export const stageNames: Record<Stage, string> = {
  todo: '할 일',
  doing: '진행 중',
  blocked: '차단됨',
  done: '완료',
}
export const priorities: Record<Priority, string> = { high: '높음', medium: '보통', low: '낮음' }

export function dateKey(date: Date): string {
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
  ].join('-')
}
