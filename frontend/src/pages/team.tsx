import { useEffect, useState, type FormEvent } from 'react'
import { Link, Navigate, NavLink } from 'react-router'
import { api, now, refresh, STAFF, useAction, useContent, useGet, useMe, type MyTeam, type Team, type TeamRound, type Held } from '../api'
import { Button, Countdown, Notice, Page, Ready, RESULT, Sure, useNow, Waiting, when } from '../ui'
import { NoteView } from '../note'
import { Next } from './open'
import { Hardware } from './hardware-form'

const useTeam = () => useGet<MyTeam>('/team', 60_000)
const Tabs = () => <nav className="tabs" aria-label="Your pages"><NavLink to="/dashboard">Dashboard</NavLink><NavLink to="/my-team">My team</NavLink></nav>

export function Dashboard() {
  const me = useMe().data
  if (!me) return <Waiting />
  if (me.role !== 'participant') return <Navigate to={STAFF[me.role].to} replace />
  if (!me.reg_no || !me.phone) return <Navigate to="/register" replace />
  return <Student name={me.name || me.email} reg={me.reg_no} locked={me.profile_locked} />
}

function Student({ name, reg, locked }: { name: string; reg: string; locked: boolean }) {
  const q = useTeam(), team = q.data?.team
  return (
    <Page title={name} wide={!!q.data && !team}>
      <Tabs />
      <Ready q={q} />
      {q.data && !team && <NoTeam open={q.data.registration_open} />}
      {team && <div className="panel" data-section="team"><h2>Team {team.name}</h2><p>{team.members.length} {team.members.length === 1 ? 'member' : 'members'}. {team.track}: {team.statement}</p><Link to="/my-team">Open my team</Link></div>}
      {team && [...team.rounds].reverse().map((r) => <Round key={r.n} r={r} team={team} />)}
      {team?.hardware && <Hardware key={team.hardware.at} h={team.hardware} lead={team.lead} />}
      <Certificates />
      <Next />
      <div className="panel"><h2>Your details</h2><dl><dt>Name</dt><dd>{name}</dd><dt>Registration number</dt><dd>{reg}</dd></dl><Link to="/register">{locked ? 'View' : 'Edit'}</Link></div>
    </Page>
  )
}

function Certificates() {
  const q = useGet<{ id: string; kind: string; data: { title?: string; track?: string } }[]>('/me/certificates')
  if (!q.data?.length) return null
  return <div className="panel"><h2>Your certificates</h2><ul className="plain">{q.data.map((c) => <li key={c.id}><a className="button" href={`/api/me/certificates/${c.id}`} download>{c.kind === 'winner' ? `${c.data.title}, ${c.data.track}` : 'Participation'}</a></li>)}</ul></div>
}

// ---- making or joining a team

function NoTeam({ open }: { open: boolean }) {
  const [side, setSide] = useState<'create' | 'join'>('create')
  if (!open) return <div className="panel"><h2>Your team</h2><p>Teams can be created and joined while registration is open. The dates are on the <Link to="/">home page</Link>.</p></div>
  return (
    <div className="either" data-show={side}>
      <div className="chooser" role="group" aria-label="What do you want to do?">
        <button type="button" aria-pressed={side === 'create'} onClick={() => setSide('create')}>Create a team</button>
        <button type="button" aria-pressed={side === 'join'} onClick={() => setSide('join')}>Join a team</button>
      </div>
      <Create /><Join />
    </div>
  )
}

export function Pick({ value, set }: { value: string; set: (id: string) => void }) {
  const c = useContent().data, [track, setTrack] = useState('')
  if (!c) return <Waiting />
  const chosen = c.statements.find((s) => s.id === value), t = track || chosen?.track_id || ''
  return <>
    <label>Track<select required value={t} onChange={(e) => { setTrack(e.target.value); set('') }}><option value="">Choose a track</option>{c.tracks.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
    <label>Problem statement<select required disabled={!t} value={value} onChange={(e) => set(e.target.value)}><option value="">Choose a problem statement</option>{c.statements.filter((s) => s.track_id === t).map((s) => <option key={s.id} value={s.id}>{s.code} {s.title}</option>)}</select></label>
  </>
}

function Create() {
  const act = useAction(), [name, setName] = useState(''), [st, setSt] = useState('')
  const save = async (e: FormEvent) => { e.preventDefault(); if (await act.run(() => api('/team', 'POST', { name, statement_id: st }))) refresh() }
  return (
    <form className="panel" onSubmit={save} data-form="create">
      <h2>Create a team</h2>
      <p>You will be the team lead. Your teammates join with the code you get next.</p>
      <label>Team name<input name="team" required minLength={3} maxLength={40} value={name} onChange={(e) => setName(e.target.value.toUpperCase())} autoComplete="off" autoCapitalize="characters" /></label>
      <Pick value={st} set={setSt} />
      <Button type="submit" busy={act.busy}>Create the team</Button>
      {act.error && <Notice kind="error">{act.error}</Notice>}
    </form>
  )
}

function Join() {
  const act = useAction(), [code, setCode] = useState('')
  const save = async (e: FormEvent) => { e.preventDefault(); if (await act.run(() => api('/team/join', 'POST', { code }))) refresh() }
  return (
    <form className="panel" onSubmit={save} data-form="join">
      <h2>Join a team</h2>
      <p>Ask the team lead for the code. It has 8 letters and digits.</p>
      <label>Team code<input name="code" required minLength={8} maxLength={8} value={code} onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))} autoComplete="off" autoCapitalize="characters" spellCheck={false} /></label>
      <Button type="submit" busy={act.busy}>Join the team</Button>
      {act.error && <Notice kind="error">{act.error}</Notice>}
    </form>
  )
}

// ---- the team

export function MyTeamPage() {
  const q = useTeam(), me = useMe().data
  if (me && (!me.reg_no || !me.phone)) return <Navigate to="/register" replace />
  return <Page title={q.data?.team?.name ?? 'My team'}><Tabs /><Ready q={q} />{q.data && (q.data.team ? <Mine t={q.data.team} /> : <NoTeam open={q.data.registration_open} />)}</Page>
}

function Mine({ t }: { t: Team }) {
  const act = useAction(), [copied, setCopied] = useState(false), [st, setSt] = useState<string | null>(null)
  const go = (path: string, method = 'POST', body?: unknown) => act.run(async () => { await api(path, method, body); await refresh() })
  const free = !t.locked
  return <>
    {t.locked ? <Notice>The team is locked, so members, track and problem statement can no longer change.</Notice>
      : <ul className="needs">
        <li className={t.members.length >= 2 ? 'met' : ''}>2 to 5 members: {t.members.length} now</li>
        <li className={t.has_woman ? 'met' : ''}>At least one woman{t.has_woman ? '' : ': still needed'}</li>
      </ul>}
    {act.error && <Notice kind="error">{act.error}</Notice>}
    <div className="panel"><h2>Team code</h2>
      <p className="code-big">{t.code}</p>
      <Button onClick={async () => { await navigator.clipboard.writeText(t.code).catch(() => {}); setCopied(true) }}>{copied ? 'Copied' : 'Copy the code'}</Button>{' '}
      {t.lead && free && <Sure label="Replace the code" ask="Replace the code? The old one stops working at once. Current members stay." yes="Replace it" busy={act.busy} act={() => go('/team/code')} />}
    </div>
    <div className="panel"><h2>Members</h2>
      <ul className="rows people">{t.members.map((m) => <li key={m.id}><div className="who"><strong>{m.name || m.email}{m.me && ' (you)'}</strong><span className="dim">{m.email}</span></div><span>{m.reg_no}</span>
        <div className="acts">{m.lead ? <span className="dim">Team lead</span> : t.lead && free && <Sure label="Remove" ask={`Remove ${m.name || m.email} from the team? They can join again with the code unless you replace it.`} yes="Remove" busy={act.busy} act={() => go(`/team/members/${m.id}`, 'DELETE')} />}</div></li>)}</ul>
      {free && (!t.lead || t.members.length === 1) && <Sure label={t.lead ? 'Close this team' : 'Leave this team'} ask={t.lead ? 'Close the team? Its name becomes free for others.' : 'Leave the team? You need the code to come back.'} yes={t.lead ? 'Close it' : 'Leave'} busy={act.busy} act={() => go('/team/leave')} />}
    </div>
    <div className="panel"><h2>Problem statement</h2><p><span className="dim">{t.track}</span><br />{t.statement}</p>
      {t.lead && free && (st === null ? <Button quiet onClick={() => setSt(t.statement_id)}>Change it</Button> :
        <form onSubmit={async (e) => { e.preventDefault(); if (await go('/team/statement', 'PUT', { statement_id: st })) setSt(null) }}><Pick value={st} set={setSt} /><Button type="submit" busy={act.busy}>Save</Button> <Button quiet onClick={() => setSt(null)}>Cancel</Button></form>)}
    </div>
    <p><Link to="/dashboard">Go to submissions and results</Link></p>
  </>
}

// ---- one round: its deadline, the form or what was sent, and the result

const HINT = { drive: 'A Google Drive link that anyone can open', github: 'A public GitHub repository', link: 'A link starting with https://' }
const count = (s: string) => s.trim().split(/\s+/).filter(Boolean).length

function Round({ r, team }: { r: TeamRound; team: Team }) {
  const t = useNow(), opens = r.opens_at ? Date.parse(r.opens_at) : Infinity, closes = r.closes_at ? Date.parse(r.closes_at) : Infinity
  const open = t >= opens && t < closes && r.state === 'active', [edit, setEdit] = useState(false), held = r.waiting, checking = !!held && !held.problems
  // Asks for the check again while it is waiting, and shows the answer as soon as there is one.
  useEffect(() => {
    if (!checking) return
    const i = setInterval(async () => { if (team.lead) await api(`/team/rounds/${r.n}/recheck`, 'POST', {}).catch(() => {}); refresh() }, 15_000 + Math.random() * 10_000)
    return () => clearInterval(i)
  }, [checking, team.lead, r.n])
  return (
    <section className={`panel round ${r.state}`} data-round={r.n}>
      <h2>{r.name}</h2>
      {r.state !== 'active' ? <p className="result">{RESULT[r.state]}</p>
        : opens === Infinity ? <p>The dates have not been set yet.</p>
        : t < opens ? <p>Opens in <Countdown to={r.opens_at!} /></p>
        : open ? <p>Closes in <Countdown to={r.closes_at!} />, on {when(r.closes_at!)}.{r.disqualify_late && !r.submission && !held && <strong> Teams that miss it are disqualified.</strong>}</p>
        : <p>Closed on {when(r.closes_at!)}. The result will show here once it is published.</p>}
      {checking && !edit && <>
        <Notice><strong>Sent, waiting to be checked.</strong> We have what you sent on {when(held.at)}. It is accepted once it has been checked against the template, with the time you sent it. You do not need to send it again or keep this page open.{r.submission && ' Until then your earlier submission below stays.'}</Notice>
        {open && team.lead && !r.submission && <Button quiet onClick={() => setEdit(true)}>Send a different one</Button>}
      </>}
      {held?.problems && !(open && team.lead && (!r.submission || edit)) && <Refused held={held} kept={!!r.submission} />}
      {open && r.note && <aside aria-label="Note from the organisers"><NoteView note={r.note} /></aside>}
      {r.template && <p><a href={`/api/rounds/${r.n}/template`} download>Download the presentation template</a>. Your presentation {r.deck?.accept ? 'should' : 'must'} follow it.</p>}
      {open && r.deck && team.lead && <details><summary>Slides your presentation must have</summary><ol>{r.deck.slides.map((s) => <li key={s}>{s}</li>)}</ol><p>Keep the words of each heading as they are in the template. You can move or restyle them, and {r.deck.most ? `use up to ${r.deck.most} slides` : 'add more slides'}. {r.deck.accept ? 'You can also share a PDF or a folder. Anything that does not match the template is accepted, but marked as not matching.' : 'Your submission is accepted only if it matches.'}</p></details>}
      {r.submission && !edit && <>
        <Notice kind="good">Submitted on {when(r.submission.at)}.{r.matches && ' It matches the template.'}</Notice>
        {r.unmatched && <div className="notice"><strong>Does not match the template.</strong> It was accepted, and the organisers see this too.{open && ' You can still fix it and submit again.'}<Wrong list={r.unmatched} /></div>}
        <ul className="plain">{r.fields.filter((f) => r.submission!.links[f.key]).map((f) => <li key={f.key}>{f.label}: <a href={r.submission!.links[f.key]} target="_blank" rel="noreferrer">View</a></li>)}</ul>
        {r.submission.description && <details><summary>Description</summary><p className="lines">{r.submission.description}</p></details>}
        {open && team.lead && <Button quiet onClick={() => setEdit(true)}>Change the submission</Button>}
      </>}
      {open && ((!r.submission && !checking) || edit) && (team.lead ? <Send r={r} team={team} done={() => setEdit(false)} cancel={edit} /> : <p className="dim">Only your team lead can submit.</p>)}
    </section>
  )
}

const Refused = ({ held, kept }: { held: Held; kept: boolean }) => <div className="notice error" role="alert"><strong>Not accepted.</strong> What you sent on {when(held.at)} does not match the template.{kept && ' Your earlier submission still counts.'}<Wrong list={held.problems!} /></div>
const Wrong = ({ list }: { list: string[] }) => <ul>{list.map((p) => <li key={p}>{p}</li>)}</ul>

/** Checks the shared presentation against the template as soon as its link is pasted. Nothing is submitted. */
function TryDeck({ n, link, start }: { n: number; link: string; start: string }) {
  const [seen, setSeen] = useState<{ link: string; read: boolean; busy?: boolean; accept: boolean; problems: string[]; error?: string } | null>(null), [asked, ask] = useState(''), now = seen?.link === link ? seen : null
  const check = async (link: string) => {
    ask(link)
    const r = await api<{ read: boolean; busy?: boolean; accept: boolean; problems: string[] }>(`/team/rounds/${n}/check`, 'POST', { link }).catch((e: Error) => ({ read: true, busy: false, accept: false, problems: [], error: e.message }))
    setSeen({ link, ...r }); ask((x) => (x === link ? '' : x))
  }
  useEffect(() => {
    if (link === start || !/^https:\/\/(docs|drive)\.google\.com\/.{10}/.test(link)) return
    const i = setTimeout(() => check(link), 700)
    return () => clearTimeout(i)
  }, [link])
  const busy = !!link && asked === link
  return <div aria-live="polite">
    {busy ? <p className="dim">Checking your presentation against the template...</p>
      : !now ? link && <Button quiet onClick={() => check(link)}>Check it against the template</Button>
      : <>{now.error ? <Notice kind="error">{now.error}</Notice>
        : !now.read ? <Notice>{now.busy ? 'Many teams are sending at the moment.' : 'Google did not answer in time, so it could not be checked yet.'} You can submit it now: it is checked against the template by itself, and the result shows here.</Notice>
        : now.problems.length ? <div className="notice error"><strong>Does not match the template.</strong> {now.accept ? 'You can still submit it, but it will be marked as not matching.' : 'Fix these before you submit:'}<Wrong list={now.problems} /></div>
        : <Notice kind="good">Matches the template.</Notice>}
        <Button quiet onClick={() => check(link)}>Check again</Button></>}
  </div>
}

function Send({ r, team, done, cancel }: { r: TeamRound; team: Team; done: () => void; cancel: boolean }) {
  const act = useAction(), was = r.waiting ?? r.submission, [text, setText] = useState(was?.description ?? ''), [links, setLinks] = useState<Record<string, string>>(was?.links ?? {})
  const words = count(text), first = r.n === 0, wrong = first && (words < 100 || words > 300)
  const dirty = text !== (was?.description ?? '') || r.fields.some((f) => (links[f.key] ?? '') !== (was?.links[f.key] ?? ''))
  useEffect(() => {
    if (!dirty) return
    const stay = (e: BeforeUnloadEvent) => e.preventDefault()
    addEventListener('beforeunload', stay)
    return () => removeEventListener('beforeunload', stay)
  }, [dirty])
  const save = async (e: FormEvent) => { e.preventDefault(); if (await act.run(() => api(`/team/rounds/${r.n}`, 'PUT', { description: text, links }))) { await refresh(); done() } else if (r.deck) refresh() }
  const short = first && !team.locked && (team.members.length < 2 ? 'Your team needs at least 2 members first.' : team.members.length > 5 ? 'Your team can have at most 5 members.' : !team.has_woman ? 'Your team needs at least one woman first.' : '')
  return (
    <form onSubmit={save}>
      {r.fields.map((f) => <label key={f.key}>{f.label}{!f.required && ' (optional)'}<span className="dim">{HINT[f.kind]}</span><input type="url" name={f.key} required={f.required} maxLength={500} value={links[f.key] ?? ''} onChange={(e) => setLinks({ ...links, [f.key]: e.target.value })} placeholder="https://" /></label>)}
      {r.deck && <TryDeck n={r.n} link={(links[r.deck.field] ?? '').trim()} start={(r.waiting ?? r.submission)?.links[r.deck.field] ?? ''} />}
      <label>Description{!first && ' (optional)'}<span className="dim">{first ? 'Your solution or the problem, in 100 to 300 words' : 'Anything the organisers should know'}</span><textarea name="description" rows={first ? 10 : 5} maxLength={6000} required={first} value={text} onChange={(e) => setText(e.target.value)} aria-describedby={`words-${r.n}`} /></label>
      <p id={`words-${r.n}`} className={wrong && words ? 'bad' : 'dim'}>{words} {words === 1 ? 'word' : 'words'}</p>
      {short && <Notice>{short} <Link to="/my-team">Open my team</Link></Notice>}
      {first && !team.locked && !short && <Notice>Submitting locks your team. You can still change this submission until the deadline, but not the members.</Notice>}
      {act.error && <div className="notice error" role="alert">{act.error}{act.details.length > 0 && <Wrong list={act.details} />}</div>}
      {!act.error && !act.busy && r.waiting?.problems && <Refused held={r.waiting} kept={!!r.submission} />}
      {act.busy && r.deck && <p className="dim" role="status">Checking your presentation against the template. This can take a few seconds.</p>}
      <Button type="submit" busy={act.busy} disabled={wrong || !!short || now() >= Date.parse(r.closes_at!)}>Submit</Button>{cancel && <> <Button quiet onClick={done}>Cancel</Button></>}
    </form>
  )
}
