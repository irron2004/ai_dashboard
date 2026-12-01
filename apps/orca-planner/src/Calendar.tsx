import React, { useState } from 'react'
import { dateKey, type Item } from './model'

export function Calendar({
  tasks,
  label,
  open,
  add,
}: {
  tasks: Item[]
  label: (t: Item) => string
  open: (t: Item) => void
  add: (date: string) => void
}) {
  const [anchor, setAnchor] = useState(() => new Date())
  const [week, setWeek] = useState(true)
  const [expanded, setExpanded] = useState('')
  const [moreUnscheduled, setMoreUnscheduled] = useState(6)
  const today = dateKey(new Date())
  const first = new Date(anchor.getFullYear(), anchor.getMonth(), week ? anchor.getDate() : 1)
  first.setDate(first.getDate() - ((first.getDay() + 6) % 7))
  const lastDay = new Date(anchor.getFullYear(), anchor.getMonth() + 1, 0)
  const cells = week
    ? 7
    : Math.ceil(
        (((new Date(anchor.getFullYear(), anchor.getMonth(), 1).getDay() + 6) % 7) + lastDay.getDate()) / 7,
      ) * 7
  const dates = Array.from(
    { length: cells },
    (_, i) => new Date(first.getFullYear(), first.getMonth(), first.getDate() + i),
  )
  const undated = tasks.filter((t) => !t.due && !t.plan && t.status !== 'done')
  const shift = (n: number) =>
    setAnchor(
      week
        ? new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate() + n * 7)
        : new Date(anchor.getFullYear(), anchor.getMonth() + n, 1),
    )
  const format = (d: Date) => d.getMonth() + 1 + '월 ' + d.getDate() + '일'
  return (
    <div className="calendar">
      <div className="caltools">
        <strong>
          {week
            ? first.getFullYear() + '년 ' + format(first) + ' – ' + format(dates[6])
            : anchor.getFullYear() + '년 ' + (anchor.getMonth() + 1) + '월'}
        </strong>
        <div>
          <button aria-label="이전 기간" onClick={() => shift(-1)}>
            ‹
          </button>
          <button onClick={() => setAnchor(new Date())}>오늘</button>
          <button aria-label="다음 기간" onClick={() => shift(1)}>
            ›
          </button>
          <button aria-pressed={week} onClick={() => setWeek(true)}>
            주간
          </button>
          <button aria-pressed={!week} onClick={() => setWeek(false)}>
            월간
          </button>
        </div>
      </div>
      <div className={'calgrid ' + (week ? 'week' : '')}>
        {['월', '화', '수', '목', '금', '토', '일'].map((d) => (
          <b key={d}>{d}</b>
        ))}
        {dates.map((date) => {
          const day = dateKey(date)
          const events = tasks.filter((t) => t.due === day || (t.plan && t.plan.start <= day && day <= t.plan.end))
          const limit = expanded === day ? Infinity : week ? 8 : 3
          return (
            <div key={day} className={'day ' + (date.getMonth() !== anchor.getMonth() && !week ? 'mutedDay' : '')}>
              <button
                className={'dayNumber ' + (day === today ? 'today' : '')}
                onClick={() => add(day)}
                aria-label={day + ' 할 일 추가'}
              >
                {date.getDate()}
              </button>
              {events.slice(0, limit).map((t) => (
                <button
                  key={t.id}
                  className={'event ' + (t.due === day ? 'deadline' : '')}
                  onClick={() => open(t)}
                >
                  <small>
                    {t.due === day ? '마감' : '예정'} · {label(t)}
                  </small>
                  {t.title}
                </button>
              ))}
              {events.length > limit && (
                <button onClick={() => setExpanded(day)}>+{events.length - limit}개 더 보기</button>
              )}
            </div>
          )
        })}
      </div>
      <section className="unscheduled">
        <h3>
          일정 미지정 <small>{undated.length}</small>
        </h3>
        {undated.slice(0, moreUnscheduled).map((t) => (
          <button key={t.id} onClick={() => open(t)}>
            <span>{t.title}</span>
            <small>{label(t)}</small>
          </button>
        ))}
        {!undated.length && <p>미지정 작업이 없습니다.</p>}
        {moreUnscheduled < undated.length && (
          <button onClick={() => setMoreUnscheduled((n) => n + 15)}>더 보기</button>
        )}
      </section>
    </div>
  )
}
