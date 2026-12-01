import React, { useCallback, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Calendar } from './Calendar'
import { Editor, type Dialog } from './Editor'
import { dateKey, priorities, stageNames, type Board, type Item, type Stage } from './model'
import type { Change } from './planner'
import './style.css'

const palette = ['#8260ba', '#338b81', '#b06b47', '#5b7cb6', '#a65783', '#65824b']
function color(id: string) {
  let hash = 0
  for (const ch of id) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0
  return palette[hash % palette.length]
}
async function request<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(
    path,
    body === undefined
      ? {}
      : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) },
  )
  const result = await response.json()
  if (!response.ok) throw new Error(result.error || '요청을 처리하지 못했습니다.')
  return result
}
function App() {
  const [board, setBoard] = useState<Board>({ projects: [], tasks: [] })
  const [scope, setScope] = useState('')
  const [mode, setMode] = useState<'목록' | '칸반' | '일정표'>('목록')
  const [filter, setFilter] = useState('open')
  const [query, setQuery] = useState('')
  const [mobileNav, setMobileNav] = useState(false)
  const [limit, setLimit] = useState(30)
  const [error, setError] = useState('')
  const [sync, setSync] = useState<Date>()
  const [busy, setBusy] = useState(false)
  const [dialog, setDialog] = useState<Dialog>()
  const [snapshot, setSnapshot] = useState(board)
  const seq = useRef(0)
  const refresh = useCallback(async () => {
    const id = ++seq.current
    setBusy(true)
    try {
      const data = await request<Board>('/api/board')
      if (id === seq.current) {
        setBoard(data)
        setSync(new Date())
        setError('')
        setScope((current) => (data.projects.some((p) => p.id === current) ? current : ''))
      }
      return data
    } catch (e) {
      if (id === seq.current) setError(e instanceof Error ? e.message : '연결 오류')
      throw e
    } finally {
      if (id === seq.current) setBusy(false)
    }
  }, [])
  useEffect(() => {
    void refresh().catch(() => {})
    const interval = window.setInterval(() => {
      if (!document.hidden) void refresh().catch(() => {})
    }, 60000)
    return () => clearInterval(interval)
  }, [refresh])
  const dragged = useRef<{ item: Item; revision: string }>()
  const latest = useRef(board)
  latest.current = board
  async function submit(cmd: Change) {
    const result = await request<{ pending: boolean }>('/api/change', cmd)
    try {
      latest.current = await refresh()
    } catch {
      throw new Error('변경은 저장됐습니다. 창을 닫고 새로고침해 결과를 확인하세요.')
    }
    return result
  }
  function show(next: Dialog) {
    setSnapshot(latest.current)
    setDialog(next)
  }
  function edit(t: Item) {
    show({ mode: 'task', projectId: t.projectId, task: t })
  }
  async function move(stage: Stage) {
    const moving = dragged.current
    dragged.current = undefined
    if (!moving || moving.item.status === stage) return
    const t = moving.item
    try {
      const result = await submit({
        action: 'save',
        projectId: t.projectId,
        id: t.id,
        revision: moving.revision,
        title: t.title,
        status: stage,
        priority: t.priority,
        due: t.due,
      })
      if (result.pending) show({ mode: 'review', projectId: t.projectId })
    } catch (e) {
      setError(e instanceof Error ? e.message : '이동하지 못했습니다.')
    }
  }
  function select(id: string) {
    setScope(id)
    setLimit(30)
    setMobileNav(false)
  }
  const datestr = dateKey(new Date())
  const project = board.projects.find((p) => p.id === scope)
  const ids = new Map(board.projects.map((p) => [p.id, p.name]))
  const projectName = (t: Item) => ids.get(t.projectId) || t.projectId
  const scoped = board.tasks.filter((t) => !scope || t.projectId === scope)
  const open = scoped.filter((t) => t.status !== 'done')
  const overdue = (t: Item) => t.status !== 'done' && !!t.due && t.due < datestr
  const matches = scoped.filter((t) =>
    (t.title + ' ' + projectName(t)).toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()),
  )
  const visible = matches.filter(
    (t) =>
      filter === 'all' ||
      (filter === 'open' ? t.status !== 'done' : filter === 'late' ? overdue(t) : t.status === filter),
  )
  // At equal urgency, alternate projects so a large backlog cannot occupy the whole first page.
  const positions = new Map<string, number>()
  const filtered = visible
    .map((task) => {
      const group = JSON.stringify([task.projectId, task.status === 'done', task.due, task.priority])
      const position = positions.get(group) || 0
      positions.set(group, position + 1)
      return { task, position }
    })
    .sort(
      (a, b) =>
        Number(a.task.status === 'done') - Number(b.task.status === 'done') ||
        (a.task.due || '9999').localeCompare(b.task.due || '9999') ||
        ['high', 'medium', 'low'].indexOf(a.task.priority) - ['high', 'medium', 'low'].indexOf(b.task.priority) ||
        a.position - b.position,
    )
    .map((row) => row.task)
  const counts = new Map<string, number>()
  for (const t of board.tasks) if (t.status !== 'done') counts.set(t.projectId, (counts.get(t.projectId) || 0) + 1)
  function newTask(due?: string) {
    show({ mode: 'task', projectId: scope || (board.projects.length === 1 ? board.projects[0].id : ''), due })
  }
  function projectChip(t: Item) {
    return (
      <span className="projectchip">
        <i style={{ background: color(t.projectId) }} />
        {projectName(t)}
      </span>
    )
  }
  const modeIcon = { 목록: '☷', 칸반: '▥', 일정표: '▦' }
  return (
    <div className="shell">
      <aside className={mobileNav ? 'rail opened' : 'rail'}>
        <div className="brand">
          <span className="mark">
            <i />
            <i />
            <i />
          </span>
          Orca <b>Planner</b>
          <button className="railclose" onClick={() => setMobileNav(false)}>
            닫기
          </button>
        </div>
        <nav aria-label="프로젝트 선택">
          <button className={'all ' + (!scope ? 'on' : '')} onClick={() => select('')}>
            <span className="gridicon">⊞</span>전체 프로젝트<span className="count">{board.projects.length}</span>
          </button>
          <div className="railhead">연결된 프로젝트</div>
          {board.projects.map((p) => (
            <button
              key={p.id}
              title={[p.name, ...(p.hosts || [])].join(' · ')}
              className={'projectlink ' + (scope === p.id ? 'on' : '')}
              onClick={() => select(p.id)}
            >
              <i style={{ background: color(p.id) }} />
              <span>{p.name}</span>
              <small>{counts.get(p.id) || 0}</small>
            </button>
          ))}
        </nav>
        <div className="connection">
          <i className={error ? 'off' : ''} />
          {error ? '연결 확인 필요' : sync ? 'Orca 연결됨' : '연결 중'}
        </div>
      </aside>
      <main>
        <div className="topbar">
          <button className="navopen" onClick={() => setMobileNav(true)}>
            ☰ 프로젝트
          </button>
          <span>워크스페이스</span>
          <span className="slash">/</span>
          <b>프로젝트 관리</b>
          <button
            className="refresh"
            onClick={() => void refresh().catch(() => {})}
            disabled={busy}
            aria-label="프로젝트 새로고침"
          >
            ↻{' '}
            <span>
              {busy
                ? '동기화 중'
                : sync
                  ? sync.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' }) + ' 동기화'
                  : '새로고침'}
            </span>
          </button>
        </div>
        <div className="canvas">
          <div className="heading">
            <div>
              <p className="dateline">
                {new Date().toLocaleDateString('ko-KR', {
                  year: 'numeric',
                  month: 'long',
                  day: 'numeric',
                  weekday: 'long',
                })}
              </p>
              <h1>{project?.name || '전체 프로젝트'}</h1>
            </div>
            <button className="primary add" disabled={!board.projects.length} onClick={() => newTask()}>
              <b>＋</b> 할 일 추가
            </button>
          </div>
          {error && (
            <p role="alert" className="error">
              {error}
              {sync && ' · 마지막으로 불러온 내용을 표시합니다.'}
            </p>
          )}
          {board.warnings?.map((warning) => (
            <p className="notice" role="status" key={warning}>
              {warning}
            </p>
          ))}
          <div className="metrics">
            {[
              { name: '미완료', n: open.length, icon: '☷', key: 'open' },
              { name: '진행 중', n: scoped.filter((t) => t.status === 'doing').length, icon: '◐', key: 'doing' },
              { name: '기한 초과', n: scoped.filter(overdue).length, icon: '◷', key: 'late' },
              { name: '완료', n: scoped.length - open.length, icon: '✓', key: 'done' },
            ].map((m) => (
              <button
                key={m.key}
                className={'metric ' + m.key}
                onClick={() => {
                  setFilter(m.key)
                  setMode('목록')
                  setLimit(30)
                }}
              >
                <div>
                  <span>{m.name}</span>
                  <b>{m.n}</b>
                </div>
                <i>{m.icon}</i>
              </button>
            ))}
          </div>
          {board.projects
            .filter((p) => (!scope || p.id === scope) && (p.warning || p.pending))
            .map((p) => (
              <div className="notice" key={p.id}>
                <b>{p.name}</b> {p.warning || '검토할 파일 변경이 있습니다.'}{' '}
                {p.pending && <button onClick={() => show({ mode: 'review', projectId: p.id })}>변경 검토</button>}
              </div>
            ))}
          <section className="surface">
            <div className="toolbar">
              <div className="tabs" role="group" aria-label="보기 방식">
                {(['목록', '칸반', '일정표'] as const).map((m) => (
                  <button
                    key={m}
                    aria-pressed={mode === m}
                    onClick={() => {
                      setMode(m)
                      setLimit(30)
                      if (m === '칸반' || m === '일정표') setFilter('all')
                    }}
                  >
                    <span>{modeIcon[m]}</span>
                    {m}
                  </button>
                ))}
              </div>
              <div className="filters">
                <input
                  type="search"
                  aria-label="작업 검색"
                  placeholder="작업 검색"
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value)
                    setLimit(30)
                  }}
                />
                <select
                  aria-label="상태 필터"
                  value={filter}
                  onChange={(e) => {
                    setFilter(e.target.value)
                    setLimit(30)
                  }}
                >
                  <option value="all">모든 상태</option>
                  <option value="open">미완료</option>
                  <option value="late">기한 초과</option>
                  {Object.entries(stageNames).map(([s, l]) => (
                    <option value={s} key={s}>
                      {l}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            {mode === '일정표' ? (
              <Calendar tasks={filtered} label={projectName} open={edit} add={newTask} />
            ) : mode === '칸반' ? (
              <div className="kanban">
                {(Object.keys(stageNames) as Stage[]).map((s) => {
                  const lane = filtered.filter((t) => t.status === s)
                  return (
                    <section
                      key={s}
                      onDragOver={(e) => {
                        if (dragged.current && s !== 'blocked') e.preventDefault()
                      }}
                      onDrop={(e) => {
                        e.preventDefault()
                        void move(s)
                      }}
                    >
                      <h3>
                        <span className={'dot ' + s} />
                        {stageNames[s]} <small>{lane.length}</small>
                      </h3>
                      {lane.slice(0, limit).map((t) => (
                        <button
                          key={t.id}
                          className="card"
                          draggable
                          onDragStart={(e) => {
                            const p = board.projects.find((p) => p.id === t.projectId)
                            if (!p) return
                            dragged.current = { item: t, revision: p.revision }
                            e.dataTransfer.setData('text/plain', t.id)
                            e.dataTransfer.effectAllowed = 'move'
                          }}
                          onDragEnd={() => {
                            dragged.current = undefined
                          }}
                          onClick={() => edit(t)}
                        >
                          {projectChip(t)}
                          <strong>{t.title}</strong>
                          <small>
                            {priorities[t.priority]}
                            {t.due ? ' · ' + t.due : ''}
                          </small>
                        </button>
                      ))}
                      {!lane.length && <p className="emptylane">작업 없음</p>}
                      {lane.length > limit && <button onClick={() => setLimit((n) => n + 30)}>더 보기</button>}
                    </section>
                  )
                })}
              </div>
            ) : (
              <>
                <div className="table">
                  <div className="row labels">
                    <span>할 일</span>
                    <span>프로젝트</span>
                    <span>진행 상태</span>
                    <span>우선순위</span>
                    <span>마감일</span>
                  </div>
                  {filtered.slice(0, limit).map((t) => (
                    <button className="row taskrow" key={t.id} onClick={() => edit(t)}>
                      <strong>{t.title}</strong>
                      {projectChip(t)}
                      <span>
                        <span className={'stage ' + t.status}>
                          <i className={'dot ' + t.status} />
                          {stageNames[t.status]}
                        </span>
                      </span>
                      <span className={'priority ' + t.priority}>{priorities[t.priority]}</span>
                      <span className={overdue(t) ? 'lateDate' : 'duedate'}>{t.due || '—'}</span>
                    </button>
                  ))}
                </div>
                {!filtered.length && (
                  <div className="empty">
                    <b>{busy && !sync ? '프로젝트를 불러오는 중…' : '표시할 할 일이 없습니다'}</b>
                    <p>
                      {query
                        ? '검색어나 상태 필터를 변경해 보세요.'
                        : '프로젝트를 선택해 새 할 일을 추가할 수 있습니다.'}
                    </p>
                  </div>
                )}
                <footer>
                  <span>
                    {Math.min(limit, filtered.length)} / {filtered.length}개 표시
                  </span>
                  {filtered.length > limit && <button onClick={() => setLimit((n) => n + 30)}>더 보기 ↓</button>}
                </footer>
              </>
            )}
          </section>
        </div>
      </main>
      {dialog && (
        <Editor
          key={dialog.mode + (dialog.mode === 'task' ? dialog.task?.id || 'new' : dialog.projectId)}
          dialog={dialog}
          board={snapshot}
          submit={submit}
          close={() => setDialog(undefined)}
          review={(id) => show({ mode: 'review', projectId: id })}
        />
      )}
    </div>
  )
}
createRoot(document.getElementById('root')!).render(<App />)
