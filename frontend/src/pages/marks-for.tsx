import { useEffect, useRef, useState } from 'react'
import { api, refresh, useAction, useGet, type Criterion } from '../api'
import { Button, Notice, Ready } from '../ui'
import { asNumbers, asText, Marks } from './judge'

type Kept = { judge_id: string; marks: Record<string, number>; comment: string; frozen: boolean }
type Props = { n: number; team: string; judge: string; title: string; criteria: Criterion[]; close: () => void }

/** An admin enters or changes a judge's marks for one team, until they are frozen. */
export function MarksFor(p: Props) {
  const q = useGet<{ rounds: { n: number; scores: Kept[] }[] }>(`/admin/teams/${p.team}`)
  if (!q.data || q.isFetching && !q.isFetchedAfterMount) return <div className="correct"><h3>{p.title}</h3><Ready q={q} /></div>
  return <Form {...p} was={q.data.rounds.find((r) => r.n === p.n)?.scores.find((s) => s.judge_id === p.judge)} />
}

function Form({ n, team, judge, title, criteria, close, was }: Props & { was?: Kept }) {
  const [marks, setMarks] = useState(asText(was?.marks)), [comment, setComment] = useState(was?.comment ?? ''), act = useAction(), box = useRef<HTMLDivElement>(null)
  useEffect(() => { box.current?.scrollIntoView({ block: 'nearest' }) }, []) // in braces, as newer browsers return a promise here
  const good = criteria.every((c) => { const x = marks[c.key] ?? '', v = Number(x); return x !== '' && v >= 0 && v <= c.max && (v * 2) % 1 === 0 })
  const save = async () => { if (await act.run(() => api(`/admin/rounds/${n}/score`, 'PUT', { team, judge, marks: asNumbers(marks), comment }))) { await refresh(); close() } }
  return (
    <div ref={box} className="correct" data-form="marks-for">
      <h3>{title}</h3>
      <Marks criteria={criteria} marks={marks} set={setMarks} />
      <label>Comment (optional)<textarea rows={2} maxLength={1000} value={comment} onChange={(e) => setComment(e.target.value)} /></label>
      {!good && <p className="dim">Enter every mark, between 0 and its maximum, in halves.</p>}
      {act.error && <Notice kind="error">{act.error}</Notice>}
      <div className="send"><Button busy={act.busy} disabled={!good} onClick={save}>Save these marks</Button> <Button quiet onClick={close}>Cancel</Button></div>
    </div>
  )
}
