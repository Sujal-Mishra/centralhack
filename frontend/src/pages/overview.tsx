import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router'
import { api, now, useGet, type Content } from '../api'
import { Ready, when } from '../ui'
import { Admin } from './admin'
import { useRounds } from './rounds'

type Job = { what: string; how: string; to: string; done: boolean }

/** What has been done, what to do next and what can wait, worked out from what is saved. */
export function Overview() {
  const rounds = useRounds(), content = useQuery({ queryKey: ['admin-content'], queryFn: () => api<Content>('/admin/content') })
  const password = useGet<{ password: boolean }>('/admin/password'), winners = useGet<{ released: string | null }>('/admin/winners'), certificates = useGet<{ released_at: string | null }[]>('/admin/certificates')
  const c = content.data, list = rounds.data
  if (!c || !list || !password.data || !winners.data || !certificates.data) return <Admin title="Overview"><Ready q={[rounds, content, password, winners, certificates].find((q) => q.error) ?? { error: null, isPending: true }} /></Admin>
  const r = list.find((x) => !x.published_at) ?? list.at(-1)!, closed = !!r.closes_at && Date.parse(r.closes_at) <= now()
  const jobs: Job[] = [
    { what: 'Set the registration dates', how: 'Teams can only be formed between them.', to: 'content', done: !!c.event.registration_opens_at && !!c.event.registration_closes_at },
    { what: 'Publish the tracks and problem statements', how: 'Teams choose one when they are created.', to: 'content', done: c.tracks.some((t) => t.published) && c.statements.some((s) => s.published) },
    { what: 'Set the correction password', how: 'Needed later to fix frozen marks or delete a team.', to: 'safety', done: password.data.password },
    { what: `Set the dates of ${r.name}`, how: 'Teams can submit between them.', to: 'rounds', done: !!r.closes_at },
    ...(r.n > 0 ? [
      { what: `Write the judging criteria of ${r.name}`, how: 'Judges give marks for each one.', to: 'rounds', done: !!r.criteria },
      { what: 'Put judges and teams into panels', how: 'Make panels, then share the teams out.', to: 'panels', done: r.marks_open || r.rubric_used || !!r.published_at },
      { what: 'Open marks entry', how: 'Judges can start, and the hall screen comes on.', to: 'rounds', done: r.marks_open || r.rubric_used || !!r.published_at },
    ] : []),
    { what: `Pick the teams that qualify in ${r.name}`, how: closed ? 'The deadline has passed.' : 'Best after the deadline.', to: 'teams', done: r.qualified > 0 },
    { what: `Publish the results of ${r.name}`, how: 'Every team sees its result at once.', to: 'rounds', done: !!r.published_at },
    { what: 'Choose and release the winners', how: 'They appear on the home page.', to: 'winners', done: !!winners.data.released },
    { what: 'Release the certificates', how: 'People download theirs from their dashboard.', to: 'certificates', done: certificates.data.every((x) => x.released_at) },
  ]
  const next = jobs.findIndex((j) => !j.done)
  return (
    <Admin title="Overview">
      <dl className="tally"><div><dt>Now</dt><dd>{r.name}</dd></div><div><dt>Teams</dt><dd>{r.teams}</dd></div><div><dt>Submitted</dt><dd>{r.submitted}</dd></div><div><dt>Qualified</dt><dd>{r.qualified}</dd></div></dl>
      {r.closes_at && <p>{r.name} {closed ? 'closed' : 'closes'} on {when(r.closes_at)}.</p>}
      <h2>What to do</h2>
      <ol className="jobs">{jobs.map((j, i) => <li key={j.what} className={j.done ? 'done' : i === next ? 'now' : ''}>
        <Link to={`/admin/${j.to}`}><b aria-hidden="true">{i + 1}</b><span><strong>{j.what}</strong><span>{j.how}</span></span><em>{j.done ? 'Done' : i === next ? 'Do this next' : 'Later'}</em></Link>
      </li>)}</ol>
      <p><Link to="/display">Open the live screen for the hall</Link></p>
    </Admin>
  )
}
