import { useQuery } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { Link } from 'react-router'
import { api, now, refresh, upload, useAction, useGet, type Criterion, type Field } from '../api'
import { Button, fromField, Notice, Ready, Sure, toField, when, Find, has } from '../ui'
import { Guarded } from '../guarded'
import { MarksFor } from './marks-for'
import { NoteEditor, NoteView, type Note } from '../note'
import { Admin } from './admin'

export type RoundInfo = { n: number; name: string; opens_at: string | null; closes_at: string | null; fields: Field[]; disqualify_late: boolean; submitted_only: boolean; auto_panels: boolean; note: Note | null; template_id: string | null; template: string | null; deck_check: { slides: { name: string }[]; most: number; accept?: boolean } | null; marks_open: boolean; published_at: string | null; criteria: Criterion[] | null; rubric_used: boolean; teams: number; submitted: number; waiting: number; qualified: number }
export const useRounds = () => useGet<RoundInfo[]>('/admin/rounds', 30_000)

/** Which round an admin page is about. Starts at the one with marks entry open, or else the latest one that has teams. */
export function usePick() {
  const q = useRounds(), [n, set] = useState<number | null>(null), list = q.data ?? []
  const round = list.find((r) => r.n === n) ?? list.find((r) => r.marks_open) ?? [...list].reverse().find((r) => r.teams > 0) ?? list[0]
  const picker = list.length > 1 && <div className="chooser" role="group" aria-label="Round">{list.map((r) => <button key={r.n} type="button" aria-pressed={r === round} onClick={() => set(r.n)}>{r.name}{r.marks_open && ' (marks entry open)'}</button>)}</div>
  return { q, round, picker }
}

type Cell = { state: 'started' | 'saved' | 'frozen'; total: number }
type PanelProgress = { id: string; name: string; room: string; track: string; judges: { id: string | null; name: string }[]; teams: { id: string; name: string; done: boolean; marks: Record<string, Cell> }[] }
const STATE = { started: 'Started', saved: 'Saved', frozen: 'Frozen' }

/** Who has marked which team, kept up to date while marks entry is open. */
export function Progress({ n, open, criteria }: { n: number; open: boolean; criteria: Criterion[] | null }) {
  const [edit, setEdit] = useState<{ team: string; judge: string; name: string; who: string } | null>(null), act = useAction(), [find, setFind] = useState('')
  const freeze = (judge: string | null) => act.run(async () => { await api(`/admin/rounds/${n}/freeze`, 'PUT', { judge }); setEdit(null); await refresh() })
  const q = useGet<PanelProgress[]>(`/admin/rounds/${n}/progress`, open ? 5_000 : undefined), list = q.data
  if (!list) return <Ready q={q} />
  if (!list.length) return <p className="dim">There are no panels yet.</p>
  const cells = list.flatMap((p) => p.teams.flatMap((t) => p.judges.map((j) => j.id ? t.marks[j.id]?.state : undefined))), count = (...s: string[]) => cells.filter((c) => c && s.includes(c)).length
  const whole = (p: PanelProgress) => has(find, p.name, p.room, p.track, ...p.judges.map((j) => j.name)), shown = list.filter((p) => whole(p) || p.teams.some((t) => has(find, t.name)))
  const waiting = list.flatMap((p) => p.judges.filter((j) => p.teams.some((t) => !j.id || t.marks[j.id]?.state !== 'frozen')).map((j) => j.name))
  return <div className="progress">
    {open && <p>You can enter or change marks for a judge here until that judge freezes them. The judge sees that an admin did it, and it is in the activity log. You can also freeze marks for a judge once every team on the panel is saved.</p>}
    {act.error && <Notice kind="error">{act.error}{act.details.length > 0 && ` Still to save: ${act.details.join(', ')}.`}</Notice>}
    {open && cells.length > 0 && waiting.length > 0 && <Sure label="Freeze all marks" ask="Freeze the marks of every judge in this round? After this they can only be changed with the correction password." yes="Freeze them all" busy={act.busy} act={() => freeze(null)} />}
    {edit && criteria && <MarksFor key={`${edit.team} ${edit.judge}`} n={n} team={edit.team} judge={edit.judge} title={`${edit.name}, marks of ${edit.who}`} criteria={criteria} close={() => setEdit(null)} />}
    <dl className="tally"><div><dt>Teams done</dt><dd>{list.reduce((a, p) => a + p.teams.filter((t) => t.done).length, 0)} of {list.reduce((a, p) => a + p.teams.length, 0)}</dd></div><div><dt>Marks saved</dt><dd>{count('saved', 'frozen')} of {cells.length}</dd></div><div><dt>Marks frozen</dt><dd>{count('frozen')} of {cells.length}</dd></div></dl>
    {cells.length > 0 && (waiting.length ? <p>Not frozen yet: {waiting.join(', ')}.</p> : <Notice kind="good">Every judge has frozen their marks.</Notice>)}
    <Find label="Find on this page" hint="Team, judge, panel or room" value={find} set={setFind} />
    {!shown.length && <p className="dim">Nothing matches.</p>}
    {shown.map((p) => <section key={p.id}><h4>{p.name}</h4><p className="dim">{[p.track, p.room].filter(Boolean).join(', ')}</p>
      {!p.teams.length ? <p>No teams yet.</p> : <div className="scroll" tabIndex={0} role="region" aria-label={`Marks of ${p.name}`}><table><thead><tr><th scope="col">Team</th>{p.judges.map((j, i) => <th scope="col" key={i}>{j.name}{!j.id && <span className="dim"> (no login yet)</span>}{open && j.id && p.teams.some((t) => t.marks[j.id!]?.state !== 'frozen') && p.teams.every((t) => ['saved', 'frozen'].includes(t.marks[j.id!]?.state ?? '')) && <Sure label={`Freeze for ${j.name}`} ask={`Freeze the marks of ${j.name}?`} yes="Freeze" busy={act.busy} act={() => freeze(j.id)} />}</th>)}</tr></thead>
        <tbody>{p.teams.filter((t) => whole(p) || has(find, t.name)).map((t) => <tr key={t.id}><th scope="row">{t.name}</th>{p.judges.map((j, i) => { const c = j.id ? t.marks[j.id] : undefined; return <td key={i} className={c?.state}>{c ? `${STATE[c.state]}, ${c.total}` : 'Not started'}{open && criteria && j.id && c?.state !== 'frozen' && <> <Button quiet aria-label={`${c ? 'Edit' : 'Enter'} marks of ${j.name} for ${t.name}`} onClick={() => setEdit({ team: t.id, judge: j.id!, name: t.name, who: j.name })}>{c ? 'Edit' : 'Enter'}</Button></>}</td> })}</tr>)}</tbody></table></div>}
    </section>)}
  </div>
}

const STEPS = ['Dates and submissions', 'Note for teams', 'Template check', 'Judging criteria', 'Marks entry', 'Results'] as const

export function Rounds() {
  const q = useRounds(), act = useAction(), list = q.data ?? [], last = list.at(-1), [n, pick] = useState<number | null>(null)
  const r = list.find((x) => x.n === n) ?? list.find((x) => !x.published_at) ?? last
  const add = () => act.run(async () => { const to = last!.n + 1; await api('/admin/rounds', 'POST', { name: `Round ${to}` }); await refresh(); pick(to) })
  return (
    <Admin title="Rounds">
      <Ready q={q} />
      {r && <div className="strip"><div className="chooser" role="group" aria-label="Round">{list.map((x) => <button key={x.n} type="button" aria-pressed={x === r} onClick={() => pick(x.n)}>{x.name}</button>)}</div>
        {last && last.n < 9 && <Button quiet busy={act.busy} onClick={add}>Add Round {last.n + 1}</Button>}</div>}
      {act.error && <Notice kind="error">{act.error}</Notice>}
      {r && <Round key={r.n} r={r} />}
      {last && last.n > 0 && r === last && !last.published_at && <Guarded key={`remove ${last.n}`} label={`Remove ${last.name}`} ask={`Remove ${last.name}? Its dates, note, criteria and panels are deleted, and this cannot be undone. Teams stay qualified in the round before.`} yes="Remove the round" kind="round" act={async (secret) => { await api(`/admin/rounds/${last.n}`, 'DELETE', secret); pick(null); await refresh() }} />}
    </Admin>
  )
}

function Round({ r }: { r: RoundInfo }) {
  const act = useAction(), [step, go] = useState<(typeof STEPS)[number]>(STEPS[0]), [noted, setNoted] = useState(false), send = (path: string, method: string, body?: unknown) => act.run(async () => { await api(`/admin/rounds/${r.n}/${path}`, method, body); await refresh() })
  const other = useRounds().data?.find((x) => x.n !== r.n && (x.marks_open || (x.n < r.n && !x.published_at)))
  const over = !!r.closes_at && Date.parse(r.closes_at) <= now(), done = !!r.published_at
  const state: Record<string, string> = { 'Dates and submissions': r.closes_at ? `${over ? 'Closed' : 'Closes'} ${when(r.closes_at)}` : 'Not set', 'Note for teams': r.note ? 'Added' : 'None', 'Template check': r.deck_check ? (r.deck_check.accept ? 'On, accepts all' : 'On') : 'Off', 'Judging criteria': r.criteria ? `${r.criteria.length} saved` : 'Not set', 'Marks entry': r.marks_open ? 'Open' : 'Closed', Results: done ? 'Published' : 'Not published' }
  return (
    <section data-round={r.n}>
      <p>{r.teams} teams, {r.submitted} submitted, {r.waiting > 0 && `${r.waiting} waiting to be checked, `}{r.qualified} qualified. <Link to="/admin/teams">Open the teams</Link></p>
      {done && <Notice>Results published on {when(r.published_at!)}. This round is finished, so its settings no longer change.</Notice>}
      <div className="steps" role="group" aria-label="Parts of this round">{STEPS.map((s, i) => <button key={s} type="button" aria-pressed={s === step} onClick={() => go(s)}><strong>{i + 1}. {s}</strong><span>{state[s]}</span></button>)}</div>
      <div className="panel">
        {act.error && <Notice kind="error">{act.error}</Notice>}
        {step === STEPS[0] && (done ? <p>Teams could submit from {when(r.opens_at!)} to {when(r.closes_at!)}.</p> : <Settings key={JSON.stringify([r.name, r.opens_at, r.closes_at, r.fields, r.template_id, r.disqualify_late])} r={r} />)}
        {step === 'Note for teams' && <><h3>Note for teams</h3>{done ? (r.note ? <NoteView note={r.note} /> : <p>There was no note.</p>) : <>
          <p>Teams see this above the form while the round is open. Select some text, then press a button to format it. To remove the note, clear it and save.</p>
          <NoteEditor value={r.note} label={`Note for teams in ${r.name}`} busy={act.busy} save={async (note) => { setNoted(false); if (await send('note', 'PUT', { note })) setNoted(true) }} />
          {noted && !act.error && <Notice kind="good">Saved.</Notice>}</>}</>}
        {step === 'Template check' && (done ? <p>{r.deck_check ? 'The check was on.' : 'The check was off.'}</p> : <DeckCheck key={`${r.template_id} ${JSON.stringify(r.deck_check)}`} r={r} />)}
        {step === 'Judging criteria' && <Rubric key={JSON.stringify(r.criteria)} r={r} />}
        {step === 'Marks entry' && <><h3>Marks entry</h3>
          <p>{r.marks_open ? 'Open: judges can enter marks now.' : done ? 'Closed.' : 'Closed. Save the criteria and make the panels first. When it opens, judges can start and the hall screen shows which team is next.'} See, enter and freeze marks on the <Link to="/admin/marks">Marks</Link> page.</p>
          {r.marks_open ? <Sure label="Close marks entry" ask="Close marks entry? Judges cannot enter, change or freeze marks after this. Only frozen marks count in the averages, so check the Marks page first. You can open it again." yes="Close it" busy={act.busy} act={() => send('marks', 'PUT', { open: false })} />
            : !done && <>{other && <Notice>{other.marks_open ? `Marks entry is open for ${other.name}. Close it and publish ${other.name} first.` : `Publish the results of ${other.name} first.`} Marks entry opens for one round at a time.</Notice>}<Button busy={act.busy} disabled={!!other} onClick={() => send('marks', 'PUT', { open: true })}>Open marks entry</Button></>}</>}
        {step === 'Results' && <><h3>Results</h3>
          <p>{done ? `${r.qualified} teams qualified.` : 'First pick the qualified teams on the Teams page. Then publish, and every team sees its result.'}</p>
          {!done && <Sure quiet={false} label="Publish results" ask={`Publish? ${r.qualified} teams are marked as qualified. Everyone else is told they did not qualify. This cannot be undone.`} yes="Publish now" busy={act.busy} act={() => send('publish', 'POST')} />}</>}
      </div>
    </section>
  )
}

const KINDS: [Field['kind'], string][] = [['drive', 'Google Drive link'], ['github', 'GitHub link'], ['link', 'Any other link']]
const fresh = (used: string[]) => { let i = 1; while (used.includes(`f${i}`)) i++; return `f${i}` }

function Settings({ r }: { r: RoundInfo }) {
  const act = useAction(), [done, setDone] = useState(false), [v, set] = useState({ name: r.name, opens: toField(r.opens_at), closes: toField(r.closes_at), fields: r.fields, disqualify_late: r.disqualify_late, template_id: r.template_id, template: r.template })
  const field = (i: number, change: Partial<Field>) => set({ ...v, fields: v.fields.map((f, j) => (j === i ? { ...f, ...change } : f)) })
  const fixed = (f: Field) => r.n === 0 && f.key === 'ppt'
  const save = async (e: FormEvent) => {
    e.preventDefault(); setDone(false)
    if (await act.run(() => api(`/admin/rounds/${r.n}`, 'PUT', { name: v.name, opens_at: fromField(v.opens), closes_at: fromField(v.closes), fields: v.fields, disqualify_late: v.disqualify_late, template_id: v.template_id }))) { setDone(true); refresh() }
  }
  const send = (file?: File) => file && act.run(async () => { const id = await upload(file, file.name); set((x) => ({ ...x, template_id: id, template: file.name })) })
  return (
    <form onSubmit={save} data-form="settings">
      <h3>Dates and submissions</h3>
      <div className="pair">
        <label>Name<input required maxLength={60} value={v.name} onChange={(e) => set({ ...v, name: e.target.value })} /></label>
        <label>Opens (IST)<input name="opens" type="datetime-local" required={!!v.closes} value={v.opens} onChange={(e) => set({ ...v, opens: e.target.value })} /></label>
        <label>Deadline (IST)<input name="closes" type="datetime-local" required={!!v.opens} min={v.opens} value={v.closes} onChange={(e) => set({ ...v, closes: e.target.value })} /></label>
      </div>
      <label className="tick"><input type="checkbox" checked={v.disqualify_late} onChange={(e) => set({ ...v, disqualify_late: e.target.checked })} />Disqualify teams that miss the deadline</label>
      <fieldset><legend>What teams submit</legend>
        {v.fields.map((f, i) => <div className="filters" key={f.key}>
          <label>Name<input required maxLength={60} value={f.label} onChange={(e) => field(i, { label: e.target.value })} /></label>
          <label>Kind<select disabled={fixed(f)} value={f.kind} onChange={(e) => field(i, { kind: e.target.value as Field['kind'] })}>{KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
          <label className="tick"><input type="checkbox" disabled={fixed(f)} checked={f.required} onChange={(e) => field(i, { required: e.target.checked })} />Required</label>
          {!fixed(f) && <Button quiet onClick={() => set({ ...v, fields: v.fields.filter((_, j) => j !== i) })} aria-label={`Remove ${f.label}`}>Remove</Button>}
        </div>)}
        {v.fields.length < 10 && <Button quiet onClick={() => set({ ...v, fields: [...v.fields, { key: fresh(v.fields.map((f) => f.key)), label: '', kind: 'link', required: true }] })}>Add a link</Button>}
      </fieldset>
      <label className="file">Presentation template{v.template && <span className="dim">Now: {v.template}</span>}<input type="file" accept=".pptx,.pdf" disabled={act.busy} onChange={(e) => send(e.target.files?.[0])} /></label>
      <Button type="submit" busy={act.busy}>Save</Button>
      {act.error && <Notice kind="error">{act.error}</Notice>}
      {done && !act.error && <Notice kind="good">Saved.</Notice>}
    </form>
  )
}

/** Chooses which slides of the template every presentation must have. */
function DeckCheck({ r }: { r: RoundInfo }) {
  const act = useAction(), own = !!r.template?.endsWith('.pptx'), q = useQuery({ queryKey: ['headings', r.template_id], queryFn: () => api<{ slides: number; headings: string[] }>(`/admin/files/${r.template_id}/headings`), enabled: own, staleTime: Infinity, retry: false })
  const [chosen, choose] = useState<string[] | null>(r.deck_check?.slides.map((s) => s.name) ?? null), [most, setMost] = useState(r.deck_check?.most ?? 0), [accept, setAccept] = useState(!!r.deck_check?.accept), all = q.data?.headings ?? [], now = q.data ? (chosen === null ? all : chosen.filter((h) => all.includes(h))) : (chosen ?? all)
  const save = (on: boolean) => act.run(async () => { await api(`/admin/rounds/${r.n}/check`, 'PUT', on ? { on, template_id: r.template_id, headings: now, most, accept } : { on }); await refresh() })
  return (
    <form data-form="deck" onSubmit={(e) => { e.preventDefault(); save(true) }}>
      <h3>Template check</h3>
      <p>{r.deck_check ? r.deck_check.accept ? 'On. Every presentation is checked. Those that do not match are accepted, and marked.' : 'On. A submission is accepted only when its presentation has every slide ticked here, filled in. If Google does not answer, it waits and is checked again by itself.' : own ? 'Off. When it is on, a submission is accepted only when its presentation has every slide ticked here, filled in.' : 'Save a .pptx template above first. The site can then check each presentation against it.'}</p>
      {own && q.error && <Notice kind="error">{q.error.message}</Notice>}
      {q.data && <>
        <fieldset><legend>Slides that must be there</legend>{all.map((h) => <label key={h} className="tick"><input type="checkbox" checked={now.includes(h)} onChange={(e) => choose(all.filter((x) => (x === h ? e.target.checked : now.includes(x))))} />{h}</label>)}</fieldset>
        <label className="short">Most slides allowed (optional)<input type="number" min={1} max={200} placeholder="No limit" value={most || ''} onChange={(e) => setMost(e.target.valueAsNumber || 0)} /></label>
        <p className="dim">Extra slides are fine. A heading can be anywhere on its slide and look different, but its words must stay the same.</p>
        <label className="tick"><input name="accept" type="checkbox" checked={accept} onChange={(e) => setAccept(e.target.checked)} />Accept presentations that do not match, and mark them</label>
        {accept && <p className="dim">They count as submitted, and keep the status "Does not match the template" for you and the team. A PDF, a folder or any other file in Google Drive is accepted too, with the same status. A private or broken link is still refused. You can keep these teams off the panels on the Panels page.{!r.deck_check?.accept && ' When you save, the ones refused so far in this round are checked again and accepted.'}</p>}
        <Button type="submit" busy={act.busy} disabled={!now.length}>{r.deck_check ? 'Save the check' : 'Turn the check on'}</Button>
      </>}
      {r.deck_check && <Button quiet busy={act.busy} onClick={() => save(false)}>Turn it off</Button>}
      {act.error && <Notice kind="error">{act.error}</Notice>}
    </form>
  )
}

function Rubric({ r }: { r: RoundInfo }) {
  const act = useAction(), [list, set] = useState<Criterion[]>(r.criteria ?? [{ key: 'c1', name: '', max: 10 }]), fixed = r.rubric_used || !!r.published_at
  const change = (i: number, c: Partial<Criterion>) => set(list.map((x, j) => (j === i ? { ...x, ...c } : x)))
  const next = () => { let i = 1; while (list.some((c) => c.key === `c${i}`)) i++; return `c${i}` }
  return (
    <form data-form="rubric" onSubmit={(e) => { e.preventDefault(); act.run(async () => { await api(`/admin/rounds/${r.n}/rubric`, 'PUT', list); await refresh() }) }}>
      <h3>Judging criteria</h3>
      <p className="dim">Only judges and admins see these.{r.rubric_used && ' Marking has started, so they no longer change.'}</p>
      {list.map((c, i) => <div className="filters" key={c.key}>
        <label>Criterion<input required maxLength={100} disabled={fixed} value={c.name} onChange={(e) => change(i, { name: e.target.value })} /></label>
        <label>Marks<input type="number" required min={1} max={100} disabled={fixed} value={c.max || ''} onChange={(e) => { const v = e.target.valueAsNumber; change(i, { max: Number.isNaN(v) ? 0 : v }) }} /></label>
        {!fixed && list.length > 1 && <Button quiet onClick={() => set(list.filter((_, j) => j !== i))} aria-label={`Remove ${c.name || 'criterion'}`}>Remove</Button>}
      </div>)}
      <p>Total {list.reduce((a, c) => a + (c.max || 0), 0)} marks</p>
      {!fixed && <>{list.length < 12 && <Button quiet onClick={() => set([...list, { key: next(), name: '', max: 10 }])}>Add a criterion</Button>} <Button type="submit" busy={act.busy}>Save the criteria</Button></>}
      {act.error && <Notice kind="error">{act.error}</Notice>}
    </form>
  )
}
