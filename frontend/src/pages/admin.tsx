import { keepPreviousData, useInfiniteQuery } from '@tanstack/react-query'
import { useDeferredValue, useState, type FormEvent, type ReactNode } from 'react'
import { Link, NavLink } from 'react-router'
import { api, queries, useAction, useMe, type Entry, type Person, type Role } from '../api'
import { GROUPS, noteFor } from '../sections'
import { Button, Notice, Page, Waiting, when } from '../ui'

const ROLES: [Role, string][] = [['participant', 'Participant'], ['judge', 'Judge'], ['display', 'Display screen'], ['admin', 'Admin']]
export const fresh = () => Promise.all([queries.invalidateQueries({ queryKey: ['people'] }), queries.invalidateQueries({ queryKey: ['log'] }), queries.invalidateQueries({ queryKey: ['content'] }), queries.invalidateQueries({ queryKey: ['admin-content'] }), queries.invalidateQueries({ queryKey: ['get'] })])

export const Admin = ({ title, children }: { title: string; children: ReactNode }) => (
  <div className="office">
    <nav className="side" aria-label="Admin">
      <NavLink to="/admin" end>Overview</NavLink>
      {GROUPS.map((g) => <div key={g.name} role="group" aria-label={g.name}><p>{g.name}</p>{g.pages.map(([to, name]) => <NavLink key={to} to={`/admin/${to}`}>{name}</NavLink>)}</div>)}
    </nav>
    <Page title={title} wide>{noteFor(title) && <p className="about">{noteFor(title)}</p>}{children}</Page>
  </div>
)

export function People() {
  const [search, setSearch] = useState(''), [role, setRole] = useState('')
  const term = useDeferredValue(search.trim())
  const list = useInfiniteQuery({
    queryKey: ['people', term, role], initialPageParam: '', placeholderData: keepPreviousData,
    queryFn: ({ pageParam }) => api<{ people: Person[]; total: number }>(`/admin/people?${new URLSearchParams({ search: term, role, after: pageParam })}`),
    getNextPageParam: (last) => (last.people.length === 50 ? last.people.at(-1)!.email : undefined),
  })
  const people = list.data?.pages.flatMap((p) => p.people) ?? []
  return (
    <Admin title="People">
      <AddStaff />
      <div className="filters">
        <label>Search<input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Name, email, phone or registration number" maxLength={100} /></label>
        <label>Role<select value={role} onChange={(e) => setRole(e.target.value)}><option value="">Everyone</option>{ROLES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
      </div>
      {list.error && <Notice kind="error">{list.error.message}</Notice>}
      {list.isPending ? <Waiting /> : <>
        <p className="dim" role="status">{list.data?.pages[0].total === 1 ? '1 person' : `${list.data?.pages[0].total ?? 0} people`}</p>
        <ul className="rows">{people.map((p) => <PersonRow key={p.id} p={p} />)}</ul>
        {list.hasNextPage && <Button quiet busy={list.isFetchingNextPage} onClick={() => list.fetchNextPage()}>Show more</Button>}
      </>}
    </Admin>
  )
}

function AddStaff() {
  const act = useAction(), [email, setEmail] = useState(''), [role, setRole] = useState<Role>('judge'), [done, setDone] = useState('')
  const add = async (e: FormEvent) => {
    e.preventDefault(); setDone('')
    if (await act.run(() => api('/admin/people/role', 'PUT', { email, role }))) { setDone(`${email} can now sign in as ${ROLES.find((r) => r[0] === role)![1].toLowerCase()}.`); setEmail(''); fresh() }
  }
  return (
    <form className="panel" onSubmit={add}>
      <h2>Give someone a staff role</h2>
      <div className="filters">
        <label>VIT email<input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@vit.ac.in" /></label>
        <label>Role<select value={role} onChange={(e) => setRole(e.target.value as Role)}>{ROLES.slice(1).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
        <Button type="submit" busy={act.busy}>Give role</Button>
      </div>
      {act.error && <Notice kind="error">{act.error}</Notice>}
      {done && <Notice kind="good">{done}</Notice>}
    </form>
  )
}

function PersonRow({ p }: { p: Person }) {
  const me = useMe().data, act = useAction()
  const [edit, setEdit] = useState<{ role: Role; name: string; reg_no: string; gender: string; phone: string } | null>(null), [sure, setSure] = useState(false), [alone, setAlone] = useState('')
  const fixed = p.default_admin || p.email === me?.email, student = p.email.endsWith('@vitstudent.ac.in')
  const save = async (e: FormEvent) => {
    e.preventDefault(); setAlone('')
    const { role, ...details } = edit!
    const ok = await act.run(async () => {
      if (p.role === 'participant' && (Object.keys(details) as (keyof typeof details)[]).some((k) => details[k] !== (p[k] ?? ''))) setAlone((await api<{ no_woman: string | null }>(`/admin/people/${p.id}/details`, 'PUT', details)).no_woman ?? '')
      if (role !== p.role) await api('/admin/people/role', 'PUT', { email: p.email, role })
    })
    fresh()
    if (ok) setEdit(null)
  }
  const block = async () => { if (await act.run(() => api(`/admin/people/${p.id}/blocked`, 'PUT', { blocked: !p.blocked }))) { setSure(false); fresh() } }
  return (
    <li>
      <div className="who"><strong>{p.name || p.email}</strong>{p.name && <span className="dim">{p.email}</span>}{p.phone && <span className="dim">{p.phone}</span>}</div>
      <span>{p.reg_no ?? <span className="dim">{p.role === 'participant' ? 'No reg. no. yet' : ''}</span>}</span>
      <span className={`role ${p.role}`}>{p.default_admin ? 'Default admin' : ROLES.find((r) => r[0] === p.role)![1]}{p.blocked && ', blocked'}</span>
      <span className="dim">{p.signed_in_at ? when(p.signed_in_at) : 'Never signed in'}</span>
      <div className="acts">{fixed ? <span className="dim">{p.default_admin ? 'Cannot be changed' : 'You'}</span> : <>
        <Button quiet onClick={() => { setEdit(edit ? null : { role: p.role, name: p.name, reg_no: p.reg_no ?? '', gender: p.gender ?? '', phone: p.phone ?? '' }); setSure(false) }} aria-expanded={!!edit}>Edit</Button>
        <Button quiet busy={act.busy} onClick={() => (p.blocked ? block() : setSure(!sure))}>{p.blocked ? 'Unblock' : 'Block'}</Button></>}
      </div>
      {edit && <form className="filters more" onSubmit={save}>
        <label>Role<select value={edit.role} onChange={(e) => setEdit({ ...edit, role: e.target.value as Role })}>{ROLES.filter(([v]) => student || v !== 'participant').map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
        {p.role === 'participant' && <>
          <label>Name<input name="name" value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value.toUpperCase() })} maxLength={80} required={!!p.name} /></label>
          <label>Registration number<input name="reg" value={edit.reg_no} onChange={(e) => setEdit({ ...edit, reg_no: e.target.value.toUpperCase() })} pattern="[0-9]{2}[A-Z]{3}[0-9]{4}" title="Like 24BCE1234" maxLength={9} required={!!p.reg_no} /></label>
          <label>Gender<select name="gender" value={edit.gender} onChange={(e) => setEdit({ ...edit, gender: e.target.value })} required={!!p.gender}>{!p.gender && <option value="">Not given yet</option>}<option value="woman">Woman</option><option value="man">Man</option><option value="other">Other</option></select></label>
          <label>Mobile number<input name="phone" type="tel" value={edit.phone} onChange={(e) => setEdit({ ...edit, phone: e.target.value })} maxLength={20} required={!!p.phone} /></label></>}
        <Button type="submit" busy={act.busy}>Save</Button>
      </form>}
      {sure && <div className="more"><p>Block {p.email}? They will be signed out now and cannot sign in until you unblock them.</p><Button busy={act.busy} onClick={block}>Block this account</Button> <Button quiet onClick={() => setSure(false)}>Cancel</Button></div>}
      {alone && <Notice>Saved. Team {alone} now has no woman in it, and every team needs at least one.</Notice>}
      {act.error && <Notice kind="error">{act.error}</Notice>}
    </li>
  )
}

const label = (r: unknown) => ROLES.find((x) => x[0] === r)?.[1].toLowerCase()
function changed(e: Entry) {
  const a = (e.detail.from ?? {}) as Record<string, unknown>, b = (e.detail.to ?? {}) as Record<string, unknown>
  return Object.keys(b).filter((k) => a[k] !== b[k]).map((k) => (k === 'published' || k === 'bar_on' ? (b[k] ? 'now shown' : 'now hidden') : k.replaceAll('_', ' '))).join(', ') || 'nothing'
}
const plural = (e: Entry, one: string) => `${e.detail.teams} ${one}${e.detail.teams === 1 ? '' : 's'}`
function describe(e: Entry) {
  switch (e.action) {
    case 'role.set': return e.detail.from == null ? `Added as ${label(e.detail.to)}` : `Role changed from ${label(e.detail.from)} to ${label(e.detail.to)}`
    case 'access.blocked': return 'Account blocked'
    case 'access.restored': return 'Account unblocked'
    case 'details.changed': { const a = e.detail.from as Record<string, string | null>, b = e.detail.to as Record<string, string | null>; return Object.keys(b).filter((k) => a[k] !== b[k]).map((k) => `${{ name: 'Name', gender: 'Gender', reg_no: 'Registration number', phone: 'Mobile number' }[k]} changed from ${a[k] || 'none'} to ${b[k]}`).join('. ') }
    case 'reg_no.changed': return `Registration number changed from ${e.detail.from ?? 'none'} to ${e.detail.to}`
    case 'default_admin.set': return 'Set as the default admin'
    case 'event.saved': return `Registration dates and top bar: ${changed(e)}`
    case 'round.added': return 'Round added'
    case 'round.removed': return 'Round removed'
    case 'round.note': return e.detail.note ? 'Note for teams saved' : 'Note for teams removed'
    case 'team.added': return `Team created by an admin, with ${(e.detail.members as string[]).join(', ')}`
    case 'round.ready_made': return 'Ready-made templates and judging criteria added'
    case 'round.changed': return `Round changed: ${changed(e)}`
    case 'round.template_check': return `Round ${e.target} template check ${e.detail.after ? 'on or changed' : 'off'}`
    case 'round.late': return `Disqualified for missing the deadline: ${plural(e, 'team')}`
    case 'round.qualifiers': return `Qualified teams changed, now ${(e.detail.teams as unknown[]).length}`
    case 'round.published': return 'Results published'
    case 'rubric.saved': return 'Judging criteria saved'
    case 'marks.opened': return 'Marks entry opened'
    case 'marks.closed': return 'Marks entry closed'
    case 'score.frozen': return `Marks frozen, total ${e.detail.total}`
    case 'score.corrected': return `Frozen marks corrected, from ${(e.detail.from as { total: number }).total} to ${e.detail.total}`
    case 'panel.saved': return 'Panel saved'
    case 'panel.deleted': return 'Panel deleted'
    case 'score.entered': return `Marks entered for ${e.detail.judge}: ${e.detail.from ? `${(e.detail.from as { total: number }).total} to ` : ''}${e.detail.total}`
    case 'panels.auto': return e.detail.on ? 'Teams join panels by themselves when they submit' : 'Teams no longer join panels by themselves'
    case 'panels.unmatched': return e.detail.on ? 'Teams that do not match the template get no panel' : 'Teams that do not match the template can have a panel again'
    case 'panel.left': return `Its new presentation does not match, so it left ${e.detail.from}`
    case 'panels.distributed': return `Teams shared out to panels: ${plural(e, 'team')}`
    case 'panels.not_submitted': return `Taken off their panels, not submitted: ${plural(e, 'team')}`
    case 'panel.joined': return `Submitted, so it joined ${e.detail.to} by itself`
    case 'team.moved': return `Team moved to ${e.detail.to}`
    case 'team.deleted': return 'Team deleted'
    case 'team.restored': return 'Team restored'
    case 'winners.saved': return 'List of winners saved'
    case 'winners.released': return 'Winners released'
    case 'winners.hidden': return 'Winners hidden'
    case 'certificate.saved': return 'Certificate design saved'
    case 'certificate.released': return 'Certificates released'
    case 'certificate.hidden': return 'Certificates hidden'
    case 'password.set': return 'Password and recovery email set'
    case 'password.reset': return 'Password reset with an emailed code'
    case 'code.sent': return 'Code emailed'
    case 'file.added': return 'File uploaded'
    case 'export.made': return e.target.includes('certificates') ? 'Certificates downloaded' : 'Excel file downloaded'
    default: {
      const [kind, what] = e.action.split('.'), one = { tracks: 'Track', statements: 'Problem statement', timeline: 'Timeline date', faq: 'Question' }[kind]
      return one ? (what === 'reordered' ? `${one} order changed` : what === 'changed' ? `${one} changed: ${changed(e)}` : `${one} ${what}`) : e.action
    }
  }
}

export function Log() {
  const [find, setFind] = useState(''), term = useDeferredValue(find.trim())
  const list = useInfiniteQuery({
    queryKey: ['log', term], placeholderData: keepPreviousData, initialPageParam: '', queryFn: ({ pageParam }) => api<{ entries: Entry[] }>(`/admin/log?before=${pageParam}&search=${encodeURIComponent(term)}`),
    getNextPageParam: (last) => (last.entries.length === 50 ? String(last.entries.at(-1)!.id) : undefined),
  })
  const entries = list.data?.pages.flatMap((p) => p.entries) ?? []
  return (
    <Admin title="Activity log">
      <p>Every admin action is kept here and cannot be edited. Each entry is sealed to the one before it, so a change made behind the site's back shows up in <Link to="/admin/safety">Check for tampering</Link>, under Safety.</p>
      <div className="filters"><label>Search the whole log<input type="search" name="find" maxLength={100} placeholder="Team, person or email" value={find} onChange={(e) => setFind(e.target.value)} /></label></div>
      {list.error && <Notice kind="error">{list.error.message}</Notice>}
      {list.isPending ? <Waiting /> : entries.length === 0 ? <p className="dim">{term ? 'Nothing matches.' : 'Nothing has been logged yet.'}</p> :
        <ol className="rows log">{entries.map((e) => <li key={e.id}><time dateTime={e.at} className="dim">{when(e.at)}</time><div className="who"><strong>{describe(e)}</strong><span>{e.target}</span></div><span className="dim">{e.actor === 'installer' ? 'Automatic' : `By ${e.actor}`}</span></li>)}</ol>}
      {list.hasNextPage && <Button quiet busy={list.isFetchingNextPage} onClick={() => list.fetchNextPage()}>Show more</Button>}
    </Admin>
  )
}
