import { useState, type FormEvent } from 'react'
import { api, refresh, useAction, useGet } from '../api'
import { Button, Notice, Ready, Sure, when, Find, has } from '../ui'
import { Admin } from './admin'

export function Safety() {
  return <Admin title="Safety"><Password /><Records /><Deleted /></Admin>
}

function Password() {
  const q = useGet<{ password: boolean; recovery_email: string | null; email_ready: boolean }>('/admin/password'), d = q.data
  return (
    <section className="panel"><h2>Correction password</h2>
      <p>Needed to change frozen marks and to delete a team. Share it only with people who may do that.</p>
      <Ready q={q} />
      {d && (d.password ? <Reset email={d.recovery_email!} ready={d.email_ready} /> : <First />)}
    </section>
  )
}

function Two({ v, set }: { v: { a: string; b: string }; set: (v: { a: string; b: string }) => void }) {
  return <><label>New password<span className="dim">At least 10 characters</span><input type="password" name="a" autoComplete="new-password" required minLength={10} maxLength={72} value={v.a} onChange={(e) => set({ ...v, a: e.target.value })} /></label>
    <label>The same again<input type="password" name="b" autoComplete="new-password" required value={v.b} onChange={(e) => set({ ...v, b: e.target.value })} /></label>{v.b && v.a !== v.b && <p className="bad">The two are not the same.</p>}</>
}

function First() {
  const act = useAction(), [email, setEmail] = useState(''), [v, set] = useState({ a: '', b: '' })
  const save = async (e: FormEvent) => { e.preventDefault(); if (await act.run(() => api('/admin/password', 'POST', { email, password: v.a }))) refresh() }
  return (
    <form onSubmit={save} data-form="password">
      <label>Recovery email<span className="dim">Codes to reset the password go here. It can never be changed, so check it.</span><input type="email" name="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></label>
      <Two v={v} set={set} />
      <Button type="submit" busy={act.busy} disabled={v.a !== v.b}>Set both</Button>
      {act.error && <Notice kind="error">{act.error}</Notice>}
    </form>
  )
}

function Reset({ email, ready }: { email: string; ready: boolean }) {
  const act = useAction(), [sent, setSent] = useState(false), [done, setDone] = useState(false), [code, setCode] = useState(''), [v, set] = useState({ a: '', b: '' })
  const send = async () => { setDone(false); if (await act.run(() => api('/admin/password/code', 'POST', { for: 'reset' }))) setSent(true) }
  const save = async (e: FormEvent) => { e.preventDefault(); if (await act.run(() => api('/admin/password', 'PUT', { code, password: v.a }))) { setSent(false); setDone(true); setCode(''); set({ a: '', b: '' }) } }
  return <>
    <Notice kind="good">The password is set. Recovery email: {email}</Notice>
    {!ready && <Notice>Email has not been set up on this server, so the password cannot be reset yet.</Notice>}
    {done && <Notice kind="good">The password has been changed.</Notice>}
    {!sent ? <Button quiet busy={act.busy} disabled={!ready} onClick={send}>Reset it with an emailed code</Button> : (
      <form onSubmit={save} data-form="reset">
        <label>Code from the email<input name="code" inputMode="numeric" autoComplete="one-time-code" required pattern="[0-9]{8}" title="8 digits" maxLength={8} value={code} onChange={(e) => setCode(e.target.value.trim())} /></label>
        <Two v={v} set={set} />
        <Button type="submit" busy={act.busy} disabled={v.a !== v.b}>Change the password</Button> <Button quiet busy={act.busy} onClick={send}>Send another code</Button>
      </form>)}
    {act.error && <Notice kind="error">{act.error}</Notice>}
  </>
}

type LogCheck = { ok: boolean; entries: number; broken_at: number | null }
type RecordsCheck = { scores: number; problems: string[] }

function Records() {
  const act = useAction(), [r, set] = useState<{ log: LogCheck; records: RecordsCheck } | null>(null)
  return (
    <section className="panel"><h2>Check for tampering</h2>
      <p>Compares every frozen mark, qualified team and winner with the sealed activity log. A change made directly in the database shows up here.</p>
      <Button busy={act.busy} onClick={() => act.run(async () => { const [log, records] = await Promise.all([api<LogCheck>('/admin/log/check'), api<RecordsCheck>('/admin/records/check')]); set({ log, records }) })}>Check now</Button>
      {act.error && <Notice kind="error">{act.error}</Notice>}
      {r && (r.log.ok && !r.records.problems.length ? <Notice kind="good">Everything matches: {r.records.scores} frozen marks and {r.log.entries} log entries.</Notice>
        : <Notice kind="error">{!r.log.ok && `The log was altered at entry ${r.log.broken_at}. `}{r.records.problems.length > 0 && `Changed outside the site: ${r.records.problems.join(', ')}.`}</Notice>)}
    </section>
  )
}

function Deleted() {
  const q = useGet<{ id: string; name: string; deleted_at: string }[]>('/admin/deleted-teams'), act = useAction(), [find, setFind] = useState('')
  return (
    <section className="panel"><h2>Deleted teams</h2><Ready q={q} />
      {q.data?.length === 0 && <p className="dim">None.</p>}
      {act.error && <Notice kind="error">{act.error}</Notice>}
      {(q.data?.length ?? 0) > 3 && <Find label="Find a team" hint="Team name" value={find} set={setFind} />}
      <ul className="rows people">{q.data?.filter((t) => has(find, t.name)).map((t) => <li key={t.id}><strong>{t.name}</strong><span className="dim">{when(t.deleted_at)}</span><div className="acts"><Sure label="Restore" ask={`Restore ${t.name} with the same members?`} yes="Restore" busy={act.busy} act={() => act.run(async () => { await api(`/admin/teams/${t.id}/restore`, 'POST'); await refresh() })} /></div></li>)}</ul>
    </section>
  )
}
