import React, { useEffect, useRef, useState } from 'react'
import type { Change } from './planner'
import { priorities, stageNames, type Board, type Item, type Priority, type Stage } from './model'
export type Dialog =
  { mode: 'task'; task?: Item; projectId: string; due?: string } | { mode: 'review'; projectId: string }
export type Submit = (change: Change) => Promise<{ pending: boolean }>

export function Editor({
  dialog,
  board,
  submit,
  close,
  review,
}: {
  dialog: Dialog
  board: Board
  submit: Submit
  close: () => void
  review: (id: string) => void
}) {
  const task = dialog.mode === 'task' ? dialog.task : undefined
  const [pid, setPid] = useState(task?.projectId || dialog.projectId)
  const [title, setTitle] = useState(task?.title || '')
  const [stage, setStage] = useState<Stage>(task?.status || 'todo')
  const [priority, setPriority] = useState<Priority>(task?.priority || 'medium')
  const [due, setDue] = useState(task?.due || (dialog.mode === 'task' && dialog.due) || '')
  const [start, setStart] = useState(task?.plan?.start || '')
  const [end, setEnd] = useState(task?.plan?.end || '')
  const [tab, setTab] = useState<'task' | 'plan'>('task')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    ref.current?.showModal()
  }, [])
  const p = board.projects.find((p) => p.id === pid)
  async function save(cmd: Change) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const result = await submit(cmd)
      if (result.pending) review(cmd.projectId)
      else close()
    } catch (e) {
      setError(e instanceof Error ? e.message : '저장 실패')
    } finally {
      setBusy(false)
    }
  }
  const base = { projectId: pid, revision: p?.revision || '' }
  const managed = task?.file ?? p?.file
  const pending = p?.pending
  return (
    <dialog
      ref={ref}
      className="drawer"
      aria-label="작업 상세"
      onCancel={(e) => {
        e.preventDefault()
        if (!busy) close()
      }}
    >
      <header>
        <h2>{dialog.mode === 'review' ? '파일 변경 검토' : task ? '할 일 상세' : '할 일 추가'}</h2>
        <button aria-label="닫기" onClick={close} disabled={busy}>
          ×
        </button>
      </header>
      {dialog.mode === 'review' ? (
        <section>
          <p>{p?.name} · next.yml</p>
          {pending ? (
            <>
              <ul className="changes">
                {pending.changes.map((line, i) => (
                  <li key={i}>{line}</li>
                ))}
              </ul>
              {pending.needsDesktop ? (
                <p>이 제안은 기존 대시보드에서 검토할 수 있습니다.</p>
              ) : (
                <>
                  {pending.conflict && (
                    <p>원본 파일이 변경되었습니다. 제안을 취소하고 최신 내용에서 다시 편집하세요.</p>
                  )}
                  <div className="actions">
                    <button
                      disabled={busy}
                      onClick={() => save({ ...base, action: 'discard', hash: pending.hash })}
                    >
                      제안 취소
                    </button>
                    <button
                      className="primary"
                      disabled={busy || pending.conflict}
                      onClick={() => save({ ...base, action: 'approve', hash: pending.hash })}
                    >
                      next.yml에 반영
                    </button>
                  </div>
                </>
              )}
            </>
          ) : (
            <p>검토할 변경이 없습니다.</p>
          )}
        </section>
      ) : (
        <>
          {task && (
            <div className="seg">
              <button
                aria-pressed={tab === 'task'}
                onClick={() => {
                  setTab('task')
                  setError('')
                }}
              >
                작업 정보
              </button>
              <button
                aria-pressed={tab === 'plan'}
                onClick={() => {
                  setTab('plan')
                  setError('')
                }}
              >
                예정 기간
              </button>
            </div>
          )}
          {tab === 'plan' && task ? (
            <form
              onSubmit={(e) => {
                e.preventDefault()
                void save({
                  ...base,
                  id: task.id,
                  action: 'plan',
                  plan: start ? { start, end: end || start } : null,
                })
              }}
            >
              <h3>{task.title}</h3>
              <label>
                시작일
                <input
                  type="date"
                  value={start}
                  onChange={(e) => {
                    setStart(e.target.value)
                    if (!e.target.value || end < e.target.value) setEnd(e.target.value)
                  }}
                />
              </label>
              <label>
                종료일
                <input
                  type="date"
                  value={end}
                  min={start}
                  disabled={!start}
                  onChange={(e) => setEnd(e.target.value)}
                />
              </label>
              <p className="hint">예정 기간은 이 기기의 일정표에 저장됩니다.</p>
              <button className="primary" disabled={busy}>
                예정 기간 저장
              </button>
            </form>
          ) : (
            <form
              onSubmit={(e) => {
                e.preventDefault()
                if (p && title.trim())
                  void save({ ...base, action: 'save', id: task?.id, title, status: stage, priority, due })
              }}
            >
              <label>
                프로젝트
                <select required value={pid} onChange={(e) => setPid(e.target.value)} disabled={!!task}>
                  <option value="">프로젝트 선택</option>
                  {board.projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                할 일
                <input
                  autoFocus
                  maxLength={1000}
                  required
                  value={title}
                  placeholder="무엇을 해야 하나요?"
                  onChange={(e) => setTitle(e.target.value)}
                />
              </label>
              <div className="pair">
                <label>
                  진행 상태
                  <select value={stage} onChange={(e) => setStage(e.target.value as Stage)}>
                    {Object.entries(stageNames)
                      .filter(([s]) =>
                        task?.status === 'blocked' ? s === 'blocked' || s === 'done' : s !== 'blocked',
                      )
                      .map(([s, l]) => (
                        <option key={s} value={s}>
                          {l}
                        </option>
                      ))}
                  </select>
                </label>
                <label>
                  우선순위
                  <select value={priority} onChange={(e) => setPriority(e.target.value as Priority)}>
                    {Object.entries(priorities).map(([s, l]) => (
                      <option key={s} value={s}>
                        {l}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <label>
                마감일
                <input type="date" value={due} onChange={(e) => setDue(e.target.value)} />
              </label>
              {task?.note && <p className="note">{task.note}</p>}
              {p?.warning && <p role="alert">{p.warning}</p>}
              {p && (
                <p className="hint">
                  {managed
                    ? '이 프로젝트는 next.yml에서 작업을 관리합니다. 변경 내용을 검토한 후 파일에 반영하세요.'
                    : '이 프로젝트의 할 일은 이 기기에 저장됩니다.'}
                </p>
              )}
              {managed && pending ? (
                <button type="button" onClick={() => review(pid)}>
                  대기 중인 변경 검토
                </button>
              ) : (
                <div className="actions">
                  {task && (
                    <button type="button" className="danger" disabled={busy} onClick={() => setDeleting(true)}>
                      삭제
                    </button>
                  )}
                  <button className="primary" disabled={busy || !pid || !title.trim() || !!p?.warning}>
                    {busy ? '저장 중…' : managed ? '변경 검토' : '저장'}
                  </button>
                </div>
              )}
              {deleting && (
                <div className="confirm">
                  이 할 일을 삭제할까요?
                  <button type="button" disabled={busy} onClick={() => setDeleting(false)}>
                    취소
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => save({ ...base, id: task!.id, action: 'delete' })}
                  >
                    삭제 확인
                  </button>
                </div>
              )}
            </form>
          )}
        </>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </dialog>
  )
}
