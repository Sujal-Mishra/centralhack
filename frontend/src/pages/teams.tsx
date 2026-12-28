import { useDeferredValue, useMemo, useState } from 'react'
import { api, refresh, useAction, useGet, type Criterion, type Field, type Held, type Member, type State } from '../api'
import { Button, Notice, Ready, RESULT, when } from '../ui'
import { Guarded } from '../guarded'
import { Sent } from '../sent'
import { Admin } from './admin'
import { Correct } from './judge'
import { usePick, type RoundInfo } from './rounds'
import { marked, Scores, SortBy, type By, type Scored } from './scores'
import { Pick } from './team'

type Row = { id: string; name: string; track_id: string; track: string; statement: string; state: State; lead: string; size: number; at: string | null; start: string | null; links: Record<string, string>; marked: number; panel: string | null; judges: number; deck: 'followed' | 'unread' | 'wrong' | null; sent_at: string | null; problems: string[] | null } & Scored

export function Teams() {
  const { q, round, picker } = usePick()
  const [adding, add] = useState(false), [made, setMade] = useState<{ name: string; code: string } | null>(null)
  return <Admin title="Teams">
    {adding ? <AddTeam cancel={() => add(false)} done={(t) => { setMade(t); add(false) }} /> : <p><Button quiet onClick={() => { add(true); setMade(null) }}>Create a team</Button></p>}
    {made && <Notice kind="good">{made.name} was created. Its team code is {made.code}. Members see it when they sign in.</Notice>}
    {picker}<Ready q={q} />{round && <List key={round.n} round={round} />}</Admin>
}

const nobody = { email: '', name: '', reg_no: '', gender: '', phone: '' }

/** Makes a team for students. People who have registered need only their address. */
function AddTeam({ done, cancel }: { done: (t: { name: string; code: string }) => void; cancel: () => void }) {
  const act = useAction(), [name, setName] = useState(''), [st, setSt] = useState(''), [list, set] = useState([nobody, nobody])
  const change = (i: number, c: Partial<typeof nobody>) => set(list.map((m, j) => (j === i ? { ...m, ...c } : m)))
  const save = () => act.run(async () => { const t = await api<{ name: string; code: string }>('/admin/teams', 'POST', { name, statement_id: st, members: list }); await refresh(); done(t) })
  return (
    <form className="panel" data-form="add-team" onSubmit={(e) => { e.preventDefault(); save() }}>
      <h2>Create a team</h2>
      <p>This also works when registration is closed. The first person is the team lead, who still submits Round 0 before its deadline. For anyone who has not registered yet, fill in the registration number, gender and mobile number too.</p>
      <label className="short">Team name<input name="team" required minLength={3} maxLength={40} value={name} onChange={(e) => setName(e.target.value.toUpperCase())} autoComplete="off" /></label>
      <Pick value={st} set={setSt} />
      {list.map((m, i) => <fieldset key={i}><legend>{i ? `Member ${i + 1}` : 'Team lead'}</legend><div className="filters">
        <label>VIT email<input name={`email-${i}`} type="email" required maxLength={120} placeholder="name@vitstudent.ac.in" value={m.email} onChange={(e) => change(i, { email: e.target.value })} /></label>
        <label>Name<input name={`name-${i}`} maxLength={120} value={m.name} onChange={(e) => change(i, { name: e.target.value })} /></label>
        <label>Reg. no.<input name={`reg-${i}`} maxLength={9} pattern="[0-9]{2}[A-Z]{3}[0-9]{4}" title="Like 24BCE1234" value={m.reg_no} onChange={(e) => change(i, { reg_no: e.target.value.toUpperCase() })} /></label>
        <label>Gender<select name={`gender-${i}`} value={m.gender} onChange={(e) => change(i, { gender: e.target.value })}><option value="">Already registered</option><option value="woman">Woman</option><option value="man">Man</option><option value="other">Other</option></select></label>
        <label>Mobile number<input name={`phone-${i}`} type="tel" maxLength={20} value={m.phone} onChange={(e) => change(i, { phone: e.target.value })} /></label>
        {i > 0 && <Button quiet onClick={() => set(list.filter((_, j) => j !== i))} aria-label={`Remove member ${i + 1}`}>Remove</Button>}
      </div></fieldset>)}
      {list.length < 5 && <p><Button quiet onClick={() => set([...list, nobody])}>Add a member</Button></p>}
      {act.error && <Notice kind="error">{act.details[0] && `${act.details[0]}: `}{act.error}</Notice>}
      <Button type="submit" busy={act.busy}>Create the team</Button> <Button quiet onClick={cancel}>Cancel</Button>
    </form>
  )
}

const STEP = 100

/** How the template check of what a team sent stands. */
const CHECK = { matches: ['Matches the template', 'good'], waiting: ['Waiting to be checked', 'draft'], wrong: ['Does not match the template', 'bad'], refused: ['Does not match the template, not accepted', 'bad'], unread: ['Template not checked', 'draft'] } as const
const checkOf = (t: Row): keyof typeof CHECK | null => (t.sent_at ? (t.problems ? 'refused' : 'waiting') : t.deck === 'followed' ? 'matches' : t.deck)

const unmatched = (t: Row) => ['wrong', 'refused'].includes(checkOf(t) ?? '')

function List({ round }: { round: RoundInfo }) {
  const q = useGet<Row[]>(`/admin/rounds/${round.n}/teams`, round.waiting ? 10_000 : undefined), act = useAction()
  const [by, setBy] = useState<By>('average'), [search, setSearch] = useState(''), [track, setTrack] = useState(''), [state, setState] = useState(''), [check, setCheck] = useState(''), [hide, setHide] = useState(false), [sent, setSent] = useState(false), [ticked, tick] = useState<Set<string>>(new Set()), [most, setMost] = useState(STEP), [top, setTop] = useState(10), [each, setEach] = useState(false), [note, setNote] = useState(''), [viewed, view] = useState<Row | null>(null)
  const term = useDeferredValue(search.trim().toUpperCase()), all = q.data ?? []
  const tracks = useMemo(() => [...new Map(all.map((t) => [t.track_id, t.track]))], [all])
  // Best average first; teams without marks follow in the order they submitted.
  const order = useMemo(() => [...all].sort((a, b) => (b[by] ?? -1) - (a[by] ?? -1) || (a.at ?? '9').localeCompare(b.at ?? '9') || a.name.localeCompare(b.name)), [all, by])
  const list = order.filter((t) => (!track || t.track_id === track) && (!state || t.state === state) && (!sent || t.at) && (!check || checkOf(t) === check) && !(hide && unmatched(t)) && (!term || `${t.name} ${t.lead.toUpperCase()} ${t.statement.toUpperCase()}`.includes(term)))
  const pick = () => {
    const chosen: Row[] = [], groups = each ? tracks.map(([id]) => list.filter((t) => t.track_id === id)) : [list]
    let tie = false
    for (const g of groups) { const able = g.filter((t) => t.state !== 'disqualified'); chosen.push(...able.slice(0, top)); const a = able[top - 1], b = able[top]; if (a && b && a[by] !== null && a[by] === b[by]) tie = true }
    tick(new Set(chosen.map((t) => t.id)))
    const odd = chosen.filter(unmatched).length
    setNote(`${chosen.length} teams ticked.${odd ? ` ${odd} of them ${odd === 1 ? 'does' : 'do'} not match the template. Hide those teams above to leave them out.` : ''}${tie ? ' Some teams just below have the same average as the last one ticked. Check them before you qualify anyone.' : ''}`)
  }
  const qualify = (yes: boolean) => act.run(async () => { const r = await api<{ changed: number }>(`/admin/rounds/${round.n}/qualified`, 'PUT', { teams: [...ticked], qualified: yes }); setNote(`${r.changed} ${r.changed === 1 ? 'team' : 'teams'} changed.`); tick(new Set()); await refresh() })
  const flip = (id: string) => { const s = new Set(ticked); if (!s.delete(id)) s.add(id); tick(s) }
  if (!q.data) return <Ready q={q} />
  return <>
    <div className="filters">
      <label>Search<input type="search" maxLength={100} value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Team, lead or problem statement" /></label>
      <label>Track<select value={track} onChange={(e) => setTrack(e.target.value)}><option value="">All tracks</option>{tracks.map(([id, n]) => <option key={id} value={id}>{n}</option>)}</select></label>
      <label>Result<select value={state} onChange={(e) => setState(e.target.value)}><option value="">Any</option>{Object.entries(RESULT).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
      {all.some((t) => marked(t) > 1) && <SortBy by={by} set={setBy} />}
      {all.some(checkOf) && <label>Template check<select name="check" value={check} onChange={(e) => setCheck(e.target.value)}><option value="">Any</option>{Object.entries(CHECK).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}</select></label>}
      <label className="tick"><input type="checkbox" checked={sent} onChange={(e) => setSent(e.target.checked)} />Only teams that submitted</label>
      {all.some(unmatched) && <label className="tick"><input name="hide" type="checkbox" checked={hide} onChange={(e) => { setHide(e.target.checked); if (e.target.checked) { if (check === 'wrong' || check === 'refused') setCheck(''); tick(new Set([...ticked].filter((id) => !all.some((t) => t.id === id && unmatched(t))))) } }} />Hide teams that do not match the template</label>}
    </div>
    <div className="panel strip">
      <label>Top<input type="number" min={1} max={2000} value={top} onChange={(e) => setTop(Math.max(1, e.target.valueAsNumber || 1))} /></label>
      <label>From<select value={each ? 'each' : 'all'} onChange={(e) => setEach(e.target.value === 'each')}><option value="all">the whole list</option><option value="each">each track</option></select></label>
      <Button quiet onClick={pick}>Tick them</Button>
      <Button busy={act.busy} disabled={!ticked.size} onClick={() => qualify(true)}>Qualify {ticked.size || ''}</Button>
      <Button quiet busy={act.busy} disabled={!ticked.size} onClick={() => qualify(false)}>Take back</Button>
    </div>
    {round.waiting > 0 && <div className="notice"><strong>{round.waiting} {round.waiting === 1 ? 'presentation is' : 'presentations are'} waiting to be checked.</strong> The site keeps trying by itself. They count as submitted once they have been checked. <Button quiet busy={act.busy} onClick={() => act.run(async () => { const r = await api<{ checked: number }>(`/admin/rounds/${round.n}/recheck`, 'POST', {}); setNote(r.checked ? `${r.checked} checked.` : 'All of them were tried in the last 30 seconds. Try again shortly.'); await refresh() })}>Check them now</Button></div>}
    {act.error && <Notice kind="error">{act.error}</Notice>}
    {note && <Notice>{note}</Notice>}
    <p className="dim" role="status">{list.length} of {all.length} teams, best {by === 'overall' ? 'average of all rounds' : `score in ${round.name}`} first.{all.some(marked) && ' Scores are the average of the frozen marks. The average over rounds is out of 100.'}</p>
    <ul className="rows teams">{list.slice(0, most).map((t, i) => <TeamRow key={t.id} t={t} place={i + 1} on={ticked.has(t.id)} flip={() => flip(t.id)} view={() => view(t)} />)}</ul>
    {list.length > most && <Button quiet onClick={() => setMost(most + STEP)}>Show more</Button>}
    {viewed && <Submission t={all.find((x) => x.id === viewed.id) ?? viewed} round={round} close={() => view(null)} />}
  </>
}

/** What a team sent for a round. In Round 0 the admin can qualify the team here. */
function Submission({ t, round, close }: { t: Row; round: RoundInfo; close: () => void }) {
  const act = useAction(), q = useGet<Full>(`/admin/teams/${t.id}`), r = q.data?.rounds.find((x) => x.n === round.n), yes = t.state === 'qualified'
  const mark = () => act.run(async () => { await api('/admin/rounds/0/qualified', 'PUT', { teams: [t.id], qualified: !yes }); await refresh() })
  return (
    <Sent team={t.name} about={`${round.name}${t.at ? `, submitted on ${when(t.at)}` : ''}`} fields={round.fields} links={t.links} close={close} top={act.error && <Notice kind="error">{act.error}</Notice>}
      tools={<>{unmatched(t) && <span className="bad">Does not match the template</span>}<span className={`state ${t.state}`}>{RESULT[t.state]}</span>{round.n === 0 && <Button quiet={yes} busy={act.busy} onClick={mark}>{yes ? 'Take back' : 'Mark as qualified'}</Button>}</>}>
      <h3>{t.track}</h3><p>{t.statement}</p>
      <Ready q={q} />
      {r?.description && <><h3>Description</h3><p className="lines">{r.description}</p></>}
      {q.data && <><h3>Members</h3><ul>{q.data.members.map((m) => <li key={m.email}>{m.name || m.email}{m.lead && ' (lead)'}, {m.reg_no}</li>)}</ul></>}
    </Sent>
  )
}

function TeamRow({ t, place, on, flip, view }: { t: Row; place: number; on: boolean; flip: () => void; view: () => void }) {
  const [open, setOpen] = useState(false), check = checkOf(t)
  return (
    <li>
      <label className="tick"><input type="checkbox" checked={on} onChange={flip} aria-label={`Tick ${t.name}`} />{place}</label>
      <div className="who"><strong>{t.name}</strong><span className="dim">{t.lead}, {t.size} {t.size === 1 ? 'member' : 'members'}</span><span className="dim">{t.track}: {t.statement}</span></div>
      <p className="brief">{t.start ? `${t.start}${t.start.length >= 160 ? '...' : ''}` : <span className="dim">{t.at ? 'No description' : t.sent_at ? 'Sent, but not accepted yet' : 'Not submitted'}</span>}</p>
      <div className="who"><span className={`state ${t.state}`}>{RESULT[t.state]}</span><Scores t={t} /><span className="dim">{t.average !== null ? `${t.marked} of ${t.judges || t.marked} judges` : t.panel ?? ''}</span></div>
      <div className="acts">{check && <span className={CHECK[check][1]}>{CHECK[check][0]}</span>}{t.at && <Button onClick={view} aria-label={`View what ${t.name} submitted`}>View</Button>}<Button quiet aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Close' : 'Details'}</Button></div>
      {open && <div className="more"><Detail id={t.id} /></div>}
    </li>
  )
}

type Score = { judge_id: string; judge: string; marks: Record<string, number>; total: number; comment: string; frozen: boolean; earlier: { marks: Record<string, number>; total: number; changed_at: string; changed_by: string }[] }
type Full = { id: string; name: string; statement: string; track: string; members: Member[]; rounds: { n: number; name: string; state: State; fields: Field[]; criteria: Criterion[] | null; description: string | null; links: Record<string, string>; at: string | null; unmatched: string[] | null; waiting: Held | null; scores: Score[] }[] }

function Detail({ id }: { id: string }) {
  const q = useGet<Full>(`/admin/teams/${id}`), t = q.data, name = (c: Criterion[] | null, k: string) => c?.find((x) => x.key === k)?.name ?? k
  if (!t) return <Ready q={q} />
  return <>
    <h3>Members</h3>
    <ul>{t.members.map((m) => <li key={m.email}>{m.name || m.email}{m.lead && ' (lead)'}, {m.reg_no}, <span className="dim">{m.email}{m.phone && `, ${m.phone}`}</span></li>)}</ul>
    {[...t.rounds].reverse().map((r) => <section key={r.n}>
      <h3>{r.name}: {RESULT[r.state]}</h3>
      {r.waiting && <><p>Sent on {when(r.waiting.at)}: {r.waiting.problems ? 'does not match the template, so it was not accepted.' : 'waiting to be checked against the template.'}</p>{r.waiting.problems && <ul>{r.waiting.problems.map((x) => <li key={x}>{x}</li>)}</ul>}<ul className="links">{r.fields.filter((f) => r.waiting!.links[f.key]).map((f) => <li key={f.key}><a href={r.waiting!.links[f.key]} target="_blank" rel="noreferrer">{f.label} (sent)</a></li>)}</ul></>}
      {r.unmatched && <><p>Accepted, but it does not match the template:</p><ul>{r.unmatched.map((x) => <li key={x}>{x}</li>)}</ul></>}
      {r.at ? <p className="dim">Submitted on {when(r.at)}</p> : <p className="dim">Nothing submitted</p>}
      <ul className="links">{r.fields.filter((f) => r.links[f.key]).map((f) => <li key={f.key}><a href={r.links[f.key]} target="_blank" rel="noreferrer">{f.label}</a></li>)}</ul>
      {r.description && <p className="lines">{r.description}</p>}
      {r.scores.map((s) => <div key={s.judge_id} className="score">
        <p><strong>{s.judge}: {s.total}</strong>{!s.frozen && ' (draft)'}. {Object.entries(s.marks).map(([k, v]) => `${name(r.criteria, k)} ${v}`).join(', ')}{s.comment && <><br />{s.comment}</>}</p>
        {s.earlier.map((x, i) => <p key={i} className="dim">Before the correction by {x.changed_by} on {when(x.changed_at)}: {x.total}. {Object.entries(x.marks).map(([k, v]) => `${name(r.criteria, k)} ${v}`).join(', ')}</p>)}
        {s.frozen && r.criteria && <Correct key={s.earlier.length} n={r.n} team={t.id} judge={s.judge_id} criteria={r.criteria} mine={s} />}
      </div>)}
    </section>)}
    <Guarded label="Delete this team" ask={`Delete ${t.name}? Its members can join other teams. You can restore it later under Safety, unless someone has joined another team.`} yes="Delete the team" kind="delete" act={async (secret) => { await api(`/admin/teams/${t.id}/delete`, 'POST', secret); await refresh() }} />
  </>
}
