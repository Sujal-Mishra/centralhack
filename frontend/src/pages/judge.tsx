import { useEffect, useRef, useState } from 'react'
import { api, queries, useAction, useGet, type Criterion } from '../api'
import { Button, Find, has, Notice, Page, Ready, Sure, when } from '../ui'

type Mine = { marks: Record<string, number>; comment: string; saved: boolean; frozen: boolean; admin_at?: string | null }
type Row = { id: string; name: string; code: string | null; done: boolean; statement: string; members: string[]; mine: Mine | null }
type View = { round: string | null; n: number; panel: string | null; room: string; track: string; criteria: Criterion[]; teams: Row[] }

/** All of a judge's teams arrive at once, so going to the next one needs no loading. */
export function Judge() {
  const q = useGet<View>('/judge', 15_000), v = q.data, [at, setAt] = useState<string | null>(null), act = useAction(), flush = useRef(async () => {}), pending = useRef(new Map<string, Promise<void>>()), [find, setFind] = useState('')
  const track = (id: string, p: Promise<void>) => {
    const next = p.then(() => { if (pending.current.get(id) === next) pending.current.delete(id) })
    next.catch(() => {})
    pending.current.set(id, next)
  }
  if (!v) return <Page title="Judging"><Ready q={q} /></Page>
  if (!v.round) return <Page title="Judging"><p>Marks entry is not open. Your teams appear here by themselves when it opens.</p></Page>
  if (!v.panel) return <Page title="Judging"><p>You are not on a panel for {v.round}. Ask an admin.</p></Page>
  const open = v.teams.filter((t) => !t.mine?.saved), loose = v.teams.filter((t) => !t.mine?.frozen).length, team = v.teams.find((t) => t.id === at) ?? open[0] ?? v.teams[0]
  const after = (id: string) => { const i = v.teams.findIndex((t) => t.id === id); return [...v.teams.slice(i + 1), ...v.teams.slice(0, i)].find((t) => !t.mine?.saved) }
  const found = v.teams.filter((t) => has(find, t.name, t.code, t.statement, ...(t.members ?? [])))
  const freeze = () => act.run(async () => { await flush.current(); await Promise.all(pending.current.values()); await api('/judge/freeze', 'PUT'); await queries.invalidateQueries({ queryKey: key }) })
  return (
    <Page title={`${v.round}, ${v.panel}`} wide>
      <p className="dim">{[v.track, v.room].filter(Boolean).join(', ')}. {v.teams.length - open.length} of {v.teams.length} teams saved.</p>
      {v.teams.length === 0 ? <p>No teams have been given to this panel yet.</p> :
        <div className="judging">
          <div className="finder"><Find label="Find a team" hint="Name or code" value={find} set={setFind} />
          {!found.length && <p className="dim">No team matches.</p>}
          <ol className="queue" aria-label="Your teams">{found.map((t) => <li key={t.id}><button type="button" className={t.id === team.id ? 'on' : ''} aria-current={t.id === team.id || undefined} onClick={() => setAt(t.id)}><strong>{t.name}</strong>{t.code && <span className="code">{t.code}</span>}<span>{t.mine?.frozen ? 'Frozen' : t.mine?.saved ? 'Saved' : t.mine ? 'Started' : 'To do'}</span></button></li>)}</ol></div>
          <Sheet key={`${team.id} ${!!team.mine?.frozen}`} v={v} t={team} last={!after(team.id)} flush={flush} track={track} next={() => { const n = after(team.id); if (n) { setAt(n.id); setFind(''); scrollTo(0, 0) } }} />
        </div>}
      {v.teams.length > 0 && <section className="panel"><h2>Finish the round</h2>
        {!loose ? <Notice kind="good">All your marks for {v.round} are frozen.</Notice>
          : open.length ? <p>When every team is saved, freeze all your marks here. Still to save: {open.map((t) => t.name).join(', ')}.</p>
          : <><p>Every team is saved. Check your marks, then freeze them all.</p><Sure quiet={false} label="Freeze all marks" ask={`Freeze your marks for all ${v.teams.length} teams in ${v.round}? After this they can only be changed with the correction password.`} yes="Freeze them all" busy={act.busy} act={freeze} /></>}
        {act.error && <Notice kind="error">{act.error}{act.details.length > 0 && ` Still to save: ${act.details.join(', ')}.`}</Notice>}
      </section>}
    </Page>
  )
}

const key = ['get', '/judge']
const keep = (id: string, mine: Mine) => queries.setQueryData<View>(key, (v) => v && { ...v, teams: v.teams.map((t) => (t.id === id ? { ...t, mine } : t)) })

export function Marks({ criteria, marks, set, disabled }: { criteria: Criterion[]; marks: Record<string, string>; set: (m: Record<string, string>) => void; disabled?: boolean }) {
  const total = Object.values(marks).reduce((a, x) => a + (Number(x) || 0), 0)
  return <>
    <div className="marks">{criteria.map((c) => <label key={c.key}>{c.name}<span><input type="number" inputMode="decimal" name={c.key} min={0} max={c.max} step={0.5} required disabled={disabled} value={marks[c.key] ?? ''} onChange={(e) => set({ ...marks, [c.key]: e.target.value })} /> of {c.max}</span></label>)}</div>
    <p className="total">Total {total} of {criteria.reduce((a, c) => a + c.max, 0)}</p>
  </>
}
export const asText = (m: Record<string, number> = {}) => Object.fromEntries(Object.entries(m).map(([k, x]) => [k, String(x)]))
export const asNumbers = (m: Record<string, string>) => Object.fromEntries(Object.entries(m).filter(([, x]) => x !== '').map(([k, x]) => [k, Number(x)]))

function Sheet({ v, t, last, flush, track, next }: { v: View; t: Row; last: boolean; flush: { current: () => Promise<void> }; track: (id: string, p: Promise<void>) => void; next: () => void }) {
  const [marks, setMarks] = useState(asText(t.mine?.marks)), [comment, setComment] = useState(t.mine?.comment ?? ''), [saved, setSaved] = useState(''), act = useAction()
  const good = (c: Criterion) => { const x = marks[c.key] ?? '', n = Number(x); return x !== '' && n >= 0 && n <= c.max && (n * 2) % 1 === 0 }
  const full = v.criteria.every(good), fine = v.criteria.every((c) => !marks[c.key] || good(c)), frozen = !!t.mine?.frozen
  const now = useRef({ marks, comment, fine, dirty: false, sending: Promise.resolve() })
  now.current.marks = marks; now.current.comment = comment; now.current.fine = fine
  const change = (f: () => void) => { now.current.dirty = true; setSaved(''); f() }
  // A draft is saved shortly after typing stops, and when moving to another team. One at a time, so an older one never wins.
  const draft = () => {
    const c = now.current
    if (!c.dirty || !c.fine) return
    c.dirty = false
    const mine = { marks: asNumbers(c.marks), comment: c.comment, saved: !!t.mine?.saved && v.criteria.every((x) => c.marks[x.key]), frozen: false, admin_at: t.mine?.admin_at }
    keep(t.id, mine)
    const sending = c.sending
      .then(() => api('/judge/score', 'PUT', { team: t.id, marks: mine.marks, comment: mine.comment, save: false }))
      .then(
        () => setSaved(mine.saved ? 'Changes saved' : 'Draft saved'),
        (e: Error) => { c.dirty = true; setSaved(`Not saved: ${e.message}`); throw new Error(`The last change for ${t.name} is not saved yet. Check its marks and try again.`) },
      )
    c.sending = sending.catch(() => {})
    track(t.id, sending)
  }
  const actions = useRef({ draft: () => {}, flush: async () => {} })
  actions.current.draft = draft
  actions.current.flush = async () => {
    draft()
    await now.current.sending
    if (now.current.dirty) throw new Error(`The last change for ${t.name} is not saved yet. Check its marks and try again.`)
  }
  useEffect(() => { if (!now.current.dirty) return; const i = setTimeout(() => actions.current.draft(), 1000); return () => clearTimeout(i) }, [marks, comment])
  useEffect(() => {
    // Before freezing, whatever was typed last has to be stored. Keep a ref so rapid edits never hit a stale closure.
    flush.current = () => actions.current.flush()
    return () => { actions.current.draft(); flush.current = async () => {} }
  }, [])
  // An admin entered marks while this team was open here: show those, or the next save would put the old ones back.
  const seen = useRef(t.mine?.admin_at)
  useEffect(() => {
    const m = t.mine
    if (!m?.admin_at || m.admin_at === seen.current) return
    seen.current = m.admin_at; now.current.dirty = false; setMarks(asText(m.marks)); setComment(m.comment); setSaved('')
  }, [t.mine?.admin_at])
  const save = async () => {
    now.current.dirty = false
    const req = now.current.sending.then(() => api('/judge/score', 'PUT', { team: t.id, marks: asNumbers(marks), comment, save: true })).then(() => {})
    track(t.id, req)
    const ok = await act.run(() => req)
    if (!ok) { now.current.dirty = true; return }
    keep(t.id, { marks: asNumbers(marks), comment, saved: true, frozen: false, admin_at: t.mine?.admin_at }); setSaved('Saved'); next(); queries.invalidateQueries({ queryKey: key })
  }
  return (
    <article className="sheet">
      <h2>{t.name}</h2>{t.code && <p>Team code <strong className="code">{t.code}</strong></p>}
      <p className="dim">{t.statement}</p><p>{t.members?.join(', ')}</p>
      <form className="panel" onSubmit={(e) => e.preventDefault()}>
        {t.mine?.admin_at && <Notice>An admin entered marks here on {when(t.mine.admin_at)}. Check them before you freeze.</Notice>}
        <Marks criteria={v.criteria} marks={marks} set={(m) => change(() => setMarks(m))} disabled={frozen} />
        <label>Comment (optional)<textarea rows={3} maxLength={1000} disabled={frozen} value={comment} onChange={(e) => change(() => setComment(e.target.value))} /></label>
        {!fine && <p className="bad">Each mark must be between 0 and its maximum, in halves.</p>}
        {act.error && <Notice kind="error">{act.error}</Notice>}
        {frozen ? <Correct n={v.n} team={t.id} criteria={v.criteria} mine={t.mine!} /> : <>
          <p className="dim" role="status">{saved}</p>
          <Button busy={act.busy} disabled={!full} onClick={save}>{last ? 'Save marks' : 'Save and go to the next team'}</Button>
          <p className="dim">{full ? 'You can come back and change these until you freeze the round.' : 'Enter every mark to save this team. Until then your draft is kept.'}</p>
        </>}
      </form>
    </article>
  )
}

/** Changes frozen marks. The marks before stay on record beside the new ones. */
export function Correct({ n, team, judge, criteria, mine }: { n: number; team: string; judge?: string; criteria: Criterion[]; mine: Pick<Mine, 'marks' | 'comment'> }) {
  const [open, setOpen] = useState(false), [marks, setMarks] = useState(asText(mine.marks)), [comment, setComment] = useState(mine.comment), [password, setPassword] = useState(''), act = useAction()
  if (!open) return <Button quiet onClick={() => setOpen(true)}>Correct these marks</Button>
  const save = async () => { if (await act.run(() => api('/score/correct', 'PUT', { round: n, team, judge: judge ?? '', marks: asNumbers(marks), comment, password }))) { setOpen(false); await queries.invalidateQueries({ queryKey: ['get'] }) } }
  return (
    <div className="correct">
      <h3>Corrected marks</h3>
      <Marks criteria={criteria} marks={marks} set={setMarks} />
      <label>Comment<textarea rows={2} maxLength={1000} value={comment} onChange={(e) => setComment(e.target.value)} /></label>
      <label>Correction password<input type="password" autoComplete="off" value={password} onChange={(e) => setPassword(e.target.value)} /></label>
      {act.error && <Notice kind="error">{act.error}</Notice>}
      <Button busy={act.busy} disabled={!password} onClick={save}>Save the correction</Button> <Button quiet onClick={() => setOpen(false)}>Cancel</Button>
    </div>
  )
}
