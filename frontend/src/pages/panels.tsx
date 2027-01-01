import { useRef, useState, type DragEvent, type FormEvent } from 'react'
import { api, queries, refresh, useAction, useContent, useGet } from '../api'
import { Link } from 'react-router'
import { Button, Find, has, Notice, Ready, RESULT, Sure } from '../ui'
import { Admin } from './admin'
import { Progress, usePick, type RoundInfo } from './rounds'

type Held = 'checking' | 'refused' | null
type Chip = { id: string; name: string; code: string; track_id: string; sent: boolean; wrong: boolean; held: Held; done?: boolean; started?: boolean }
type Seat = { name: string; email: string }
type Panel = { id: string; name: string; room: string; track_id: string; judges: Seat[]; teams: Chip[] }
type Entry = { id: string; name: string; code: string; track: string; state: keyof typeof RESULT; sent: boolean; wrong: boolean; held: Held; panel: string | null; done: boolean; started: boolean }
type Board = { auto: boolean; teams: Entry[]; submitted_only: boolean; no_panel: boolean; checked: boolean; panels: Panel[]; unplaced: Chip[]; judges: { id: string; name: string; email: string }[] }

/** Where a team's submission stands. Each has its own colour, and always the words too. */
const STANDS = { ready: 'Submitted', checking: 'Being checked', wrong: 'Does not match the template', refused: 'Sent, but not accepted', missing: 'Not submitted' }
type Stands = keyof typeof STANDS
const standsOf = (t: { sent: boolean; wrong: boolean; held: Held }): Stands => (t.held === 'checking' ? 'checking' : t.sent ? (t.wrong ? 'wrong' : 'ready') : t.held ?? 'missing')
const ORDER = Object.keys(STANDS) as Stands[]

export function Panels() {
  const { q, round, picker } = usePick()
  return <Admin title="Panels">{picker}<Ready q={q} />{round && <Round key={round.n} r={round} />}</Admin>
}

/** Marks have a page of their own: who has marked which team, and entering, changing or freezing marks for a judge. */
export function MarksPage() {
  const { q, round, picker } = usePick()
  return <Admin title="Marks">{picker}<Ready q={q} />{round && <div key={round.n}><Open r={round} /><Progress n={round.n} open={round.marks_open} criteria={round.criteria} /></div>}</Admin>
}

function Open({ r }: { r: RoundInfo }) {
  return <Notice kind={r.marks_open ? 'good' : 'info'}>{r.marks_open ? `Marks entry is open for ${r.name}.` : r.published_at ? `${r.name} is published, so its marks entry is closed.` : `Marks entry is closed for ${r.name}. Open it to enter, change or freeze marks.`} {!r.published_at && <Link to="/admin/rounds">{r.marks_open ? 'Close it in Rounds' : 'Open it in Rounds'}</Link>}</Notice>
}

const TABS = ['Panels', 'All teams'] as const

function Round({ r }: { r: RoundInfo }) {
  const n = r.n, [tab, go] = useState<(typeof TABS)[number]>('Panels'), done = !!r.published_at
  const path = `/admin/rounds/${n}/panels`, q = useGet<Board>(path, 5_000), act = useAction(), [adding, setAdding] = useState(false), [note, setNote] = useState(''), [find, setFind] = useState('')
  const [held, hold] = useState<Chip | null>(null), [over, setOver] = useState(''), [moveError, setMoveError] = useState(''), moving = useRef({ chain: Promise.resolve(), pending: 0 }), b = q.data
  if (!b) return <Ready q={q} />

  const barred = (t: Chip) => b.submitted_only && !t.sent, apart = (t: Chip) => b.no_panel && t.wrong, ready = b.unplaced.filter((t) => !barred(t) && !apart(t)).length, loose = [...b.unplaced].sort((x, y) => ORDER.indexOf(standsOf(x)) - ORDER.indexOf(standsOf(y)))
  // The board changes at once and serializes moves; if the server refuses, it refreshes and shows the truth.
  const move = (team: Chip, panel: string | null, before: string | null) => {
    if (before === team.id) return
    setMoveError('')
    queries.setQueryData<Board>(['get', path], (x) => {
      if (!x) return x
      const put = (list: Chip[]) => { const rest = list.filter((t) => t.id !== team.id), i = before ? rest.findIndex((t) => t.id === before) : rest.length; return [...rest.slice(0, i), team, ...rest.slice(i)] }, drop = (list: Chip[]) => list.filter((t) => t.id !== team.id)
      return { ...x, unplaced: panel ? drop(x.unplaced) : put(x.unplaced), panels: x.panels.map((p) => ({ ...p, teams: p.id === panel ? put(p.teams) : drop(p.teams) })) }
    })
    moving.current.pending++
    moving.current.chain = moving.current.chain.then(async () => {
      let failed = false
      try {
        await api(`/admin/rounds/${n}/move`, 'PUT', { team: team.id, panel, before })
      } catch (e) {
        failed = true
        setMoveError((e as Error).message)
      } finally {
        moving.current.pending--
        if (moving.current.pending === 0 || failed) await refresh()
      }
    })
  }
  const target = (panel: string | null, before: string | null) => ({
    onDragOver: (e: DragEvent) => { if (held) { e.preventDefault(); e.stopPropagation(); setOver(before ?? panel ?? 'none') } },
    onDrop: (e: DragEvent) => { e.preventDefault(); e.stopPropagation(); setOver(''); if (held) move(held, panel, before); hold(null) },
  })
  const chip = (t: Chip, list: Chip[], i: number, panel: string | null) => (
    <li key={t.id} draggable={!!panel || !barred(t)} className={`chip ${standsOf(t)} ${over === t.id ? 'over' : ''} ${t.done ? 'finished' : ''}`} data-team={t.name} {...target(panel, panel ? t.id : null)}
      onDragStart={(e) => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', t.name); hold(t) }} onDragEnd={() => { hold(null); setOver('') }}>
      <span>{panel && `${i + 1}. `}{t.name} <span className="code">{t.code}</span>{t.done ? ', done' : t.started ? ', started' : ''}{standsOf(t) !== 'ready' && <span className="stands"> ({STANDS[standsOf(t)].toLowerCase()})</span>}</span>
      {(panel || !barred(t)) && <Move t={t} b={b} panel={panel} up={panel && i > 0 ? () => move(t, panel, list[i - 1].id) : undefined} down={panel && i < list.length - 1 ? () => move(t, panel, list[i + 2]?.id ?? null) : undefined} to={(p) => move(t, p, null)} />}
    </li>
  )
  // A search shows the teams that match. When the panel itself matches, all its teams stay.
  const hit = (t: Chip) => has(find, t.name, t.code), whole = (p: Panel) => has(find, p.name, p.room, ...p.judges.flatMap((j) => [j.name, j.email])), shown = b.panels.filter((p) => whole(p) || p.teams.some(hit))
  const share = () => act.run(async () => { const r = await api<{ teams: number; without_panel: number; not_submitted: number }>(`/admin/rounds/${n}/distribute`, 'POST'); setNote(`${r.teams} teams shared out.${r.without_panel ? ` ${r.without_panel} have no panel, because their track has none.` : ''}`); await refresh() })
  const placed = b.panels.reduce((a, p) => a + p.teams.length, 0), sent = b.teams.filter((t) => t.sent).length
  const auto = (on: boolean) => act.run(async () => { const x = await api<{ teams: number; without_panel?: number; taken_off: number }>(`/admin/rounds/${n}/auto`, 'PUT', { on }); setNote(on ? `${x.teams} teams shared out.${x.taken_off ? ` ${x.taken_off} that have not submitted were taken off.` : ''}${x.without_panel ? ` ${x.without_panel} have no panel, because their track has none.` : ''}` : 'Off. Teams keep the panels they have.'); await refresh() })
  const apartOn = (on: boolean) => act.run(async () => { const x = await api<{ teams: number; taken_off: number; unmatched_off: number }>(`/admin/rounds/${n}/apart`, 'PUT', { on }); const off = x.taken_off + x.unmatched_off; setNote(on ? `Teams that do not match the template get no panel.${off ? ` ${off} taken off their panels.` : ''}` : `Off. ${x.teams} more ${x.teams === 1 ? 'team' : 'teams'} shared out.`); await refresh() })
  return <>
    <Open r={r} />
    <dl className="tally">{([['Teams in this round', b.teams.length], ['Submitted', `${sent} of ${b.teams.length}`], ['On a panel', placed], ['Submitted, no panel yet', b.unplaced.filter((t) => t.sent).length]] as const).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
    <div className="chooser" role="group" aria-label="What to show">{TABS.map((x) => <button key={x} type="button" aria-pressed={x === tab} onClick={() => go(x)}>{x === 'All teams' ? `All teams (${b.teams.length})` : x}</button>)}</div>
    {tab === 'All teams' && <Entries list={b.teams} n={n} />}
    {tab === 'Panels' && <>
    <p>Share the teams out evenly, then drag any team to another panel or place. The Move button does the same without dragging.</p>
    {!done && <><p>{(!b.auto || (ready > 0 && b.panels.length > 0)) && <><Button busy={act.busy} disabled={!ready || !b.panels.length} onClick={share}>{ready ? `Share out ${ready} ${ready === 1 ? 'team' : 'teams'}` : 'No teams to share out'}</Button> </>}<Button quiet onClick={() => setAdding(true)}>Add a panel</Button></p>
      <label className="tick"><input name="auto" type="checkbox" checked={b.auto} disabled={act.busy} onChange={(e) => auto(e.target.checked)} />Only teams that have submitted, added to panels by themselves ({sent} submitted, {placed} on a panel)</label>
      <label className="tick"><input name="apart" type="checkbox" checked={b.no_panel} disabled={act.busy || !b.checked} onChange={(e) => apartOn(e.target.checked)} />No panel for teams whose presentation does not match the template</label>
      {!b.checked && <p className="dim">To use this, turn on the template check for {r.name} in <Link to="/admin/rounds">Rounds</Link>.</p>}</>}
    {b.submitted_only && !done && <p className="dim">Only teams that have submitted can go to a panel. {b.auto ? 'A team that submits now joins the panel in its track with the fewest teams by itself. You can still drag it to another.' : 'After you share out, teams that submit later join a panel by themselves.'}</p>}
    {b.no_panel && !done && <p className="dim">Teams that do not match the template stay in the first list, and join a panel once they send one that matches. You can still drag one to a panel. Teams that already have marks keep their panel.</p>}
    {adding && <div className="panel"><Form b={b} n={n} close={() => setAdding(false)} /></div>}
    {(moveError || act.error) && <Notice kind="error">{moveError || act.error}</Notice>}
    {note && <Notice kind="good">{note}</Notice>}
    <Find label="Find on the panels" hint="Team, team code, panel, room or judge" value={find} set={setFind} />
    {find.trim() && !loose.some(hit) && !shown.length && <p className="dim">Nothing matches.</p>}
    <div className="board">
      <section className={over === 'none' ? 'over' : ''} {...target(null, null)}><h2>Without a panel</h2><p className="dim">{b.unplaced.length} {b.unplaced.length === 1 ? 'team' : 'teams'}</p>
        <ul className="key-list">{ORDER.map((s) => [s, loose.filter((t) => standsOf(t) === s).length] as const).filter(([, c]) => c).map(([s, c]) => <li key={s} className={`stand ${s}`}>{STANDS[s]}: {c}</li>)}</ul>
        <ol>{loose.map((t, i) => hit(t) && chip(t, loose, i, null))}</ol></section>
      {shown.map((p) => <section key={p.id} className={over === p.id ? 'over' : ''} {...target(p.id, null)}><Head p={p} b={b} n={n} open={r.marks_open} /><ol>{p.teams.map((t, i) => (whole(p) || hit(t)) && chip(t, p.teams, i, p.id))}</ol></section>)}
    </div></>}
  </>
}

/** Every team of the round, with its code and where it stands. */
function Entries({ list, n }: { list: Entry[]; n: number }) {
  const [find, setFind] = useState(''), [show, setShow] = useState(''), x = find.trim().toUpperCase()
  const tests: Record<string, (t: Entry) => boolean> = { '': () => true, sent: (t) => t.sent, missing: (t) => standsOf(t) === 'missing', wrong: (t) => ['wrong', 'refused'].includes(standsOf(t)), checking: (t) => standsOf(t) === 'checking', loose: (t) => !t.panel }
  const rows = list.filter((t) => tests[show](t) && (!x || t.name.toUpperCase().includes(x) || t.code.includes(x)))
  return <>
    <p>{n ? 'These teams qualified for this round.' : 'Every team that registered is in Round 0.'}</p>
    <div className="filters"><label>Find a team<input type="search" placeholder="Name or code" value={find} onChange={(e) => setFind(e.target.value)} /></label>
      <label>Show<select value={show} onChange={(e) => setShow(e.target.value)}><option value="">All teams</option><option value="sent">Submitted</option><option value="missing">Not submitted</option><option value="wrong">Does not match the template</option><option value="checking">Being checked</option><option value="loose">Without a panel</option></select></label></div>
    {!rows.length ? <p className="dim">No teams to show.</p> : <div className="progress"><div className="scroll" tabIndex={0} role="region" aria-label="All teams of this round"><table><thead><tr>{['Team code', 'Team', 'Track', 'Submission', 'Panel', 'Judging'].map((h) => <th scope="col" key={h}>{h}</th>)}</tr></thead>
      <tbody>{rows.map((t) => <tr key={t.id}><td className="code">{t.code}</td><th scope="row">{t.name}</th><td>{t.track}</td><td><span className={`stand ${standsOf(t)}`}>{STANDS[standsOf(t)]}</span></td><td>{t.panel ?? 'None'}</td><td>{t.state !== 'active' ? RESULT[t.state] : t.done ? 'Done' : t.started ? 'Started' : 'Not started'}</td></tr>)}</tbody></table></div></div>}
  </>
}

function Move({ t, b, panel, up, down, to }: { t: Chip; b: Board; panel: string | null; up?: () => void; down?: () => void; to: (p: string | null) => void }) {
  const [open, setOpen] = useState(false)
  if (!open) return <Button quiet onClick={() => setOpen(true)} aria-label={`Move ${t.name}`}>Move</Button>
  return (
    <div className="mover">
      <label>Panel<select value={panel ?? ''} onChange={(e) => { setOpen(false); to(e.target.value || null) }}><option value="">None</option>{b.panels.map((p) => <option key={p.id} value={p.id}>{p.name}{p.track_id === t.track_id ? '' : ' (other track)'}</option>)}</select></label>
      {panel && <><Button quiet disabled={!up} onClick={up}>Up</Button><Button quiet disabled={!down} onClick={down}>Down</Button></>}
      <Button quiet onClick={() => setOpen(false)}>Close</Button>
    </div>
  )
}

function Head({ p, b, n, open }: { p: Panel; b: Board; n: number; open: boolean }) {
  const [edit, setEdit] = useState(false), act = useAction(), track = useContent().data?.tracks.find((t) => t.id === p.track_id)?.name
  if (edit) return <Form b={b} n={n} p={p} close={() => setEdit(false)} />
  return <>
    <h2>{p.name}</h2>
    <p className="dim">{[track, p.room].filter(Boolean).join(', ')}<br />{p.judges.map((j) => (j.email ? j.name : `${j.name} (no login yet)`)).join(', ') || 'No judges yet'}<br />{p.teams.filter((t) => t.done).length} of {p.teams.length} teams done{open && <><br /><strong className="good">Marks entry open</strong></>}</p>
    <Button quiet onClick={() => setEdit(true)}>Edit</Button> <Sure label="Delete" ask={`Delete ${p.name}? Its teams go back to the first list.`} yes="Delete it" busy={act.busy} act={() => act.run(async () => { await api(`/admin/panels/${p.id}`, 'DELETE'); await refresh() })} />
    {act.error && <Notice kind="error">{act.error}</Notice>}
  </>
}

function Form({ b, n, p, close }: { b: Board; n: number; p?: Panel; close: () => void }) {
  const all = useGet<{ tracks: { id: string; name: string }[] }>('/admin/content').data, tracks = all?.tracks ?? [], act = useAction()
  const [v, set] = useState({ name: p?.name ?? `Panel ${b.panels.length + 1}`, room: p?.room ?? '', track_id: p?.track_id ?? '', judges: p?.judges ?? [{ name: '', email: '' }] as Seat[] })
  const seat = (i: number, c: Partial<Seat>) => set({ ...v, judges: v.judges.map((j, k) => (k === i ? { ...j, ...c } : j)) })
  const free = b.judges.filter((j) => !b.panels.some((x) => x.id !== p?.id && x.judges.some((k) => k.email === j.email)))
  const save = async (e: FormEvent) => { e.preventDefault(); if (await act.run(() => (p ? api(`/admin/panels/${p.id}`, 'PUT', v) : api(`/admin/rounds/${n}/panels`, 'POST', v)))) { await refresh(); close() } }
  return (
    <form onSubmit={save} data-form="panel">
      <div className="pair"><label>Name<input name="panel" required maxLength={40} value={v.name} onChange={(e) => set({ ...v, name: e.target.value })} /></label>
        <label>Room<input name="room" maxLength={60} value={v.room} onChange={(e) => set({ ...v, room: e.target.value })} /></label>
        <label>Track<select name="track" required value={v.track_id} onChange={(e) => set({ ...v, track_id: e.target.value })}><option value="">Choose a track</option>{tracks.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></label></div>
      <fieldset><legend>Judges</legend>
        <p className="dim">Write every judge's name now. The login is the VIT address they sign in with. Add it here now or later; they can enter marks once it is there.</p>
        {v.judges.map((j, i) => <div className="filters" key={i}>
          <label>Judge {i + 1}<input name={`judge-${i}`} required maxLength={80} value={j.name} onChange={(e) => seat(i, { name: e.target.value })} /></label>
          <label>Login, when known<input name={`login-${i}`} type="email" list="logins" autoComplete="off" pattern=".+@(vit|vitstudent)\.ac\.in" title="An address ending in @vit.ac.in or @vitstudent.ac.in" placeholder="name@vit.ac.in" value={j.email} onChange={(e) => seat(i, { email: e.target.value.trim() })} /></label>
          <Button quiet onClick={() => set({ ...v, judges: v.judges.filter((_, k) => k !== i) })} aria-label={`Remove judge ${i + 1}`}>Remove</Button>
        </div>)}
        <datalist id="logins">{free.map((j) => <option key={j.id} value={j.email}>{j.name}</option>)}</datalist>
        {v.judges.length < 20 && <Button quiet onClick={() => set({ ...v, judges: [...v.judges, { name: '', email: '' }] })}>Add another judge</Button>}
      </fieldset>
      <div className="send"><Button type="submit" busy={act.busy}>Save the panel</Button> <Button quiet onClick={close}>Cancel</Button></div>
      {act.error && <Notice kind="error">{act.error}</Notice>}
    </form>
  )
}
