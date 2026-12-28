import { useState } from 'react'
import { api, refresh, useAction, useGet } from '../api'
import { Button, Find, has, Notice, Ready, Sure, when } from '../ui'
import { Admin } from './admin'
import { useRounds } from './rounds'
import { marked, Scores, SortBy, type By, type Scored } from './scores'

type Win = { track: string | null; rank: number; title: string; team: string }
type Info = { released: string | null; round: number | null; winners: Win[]; teams: ({ id: string; name: string; track_id: string; track: string; statement: string } & Scored)[] }

export function Winners() {
  const q = useGet<Info>('/admin/winners')
  return <Admin title="Winners"><p>Nobody outside this page sees the list until you release it.</p><Ready q={q} />{q.data && <Edit key={JSON.stringify(q.data.winners)} d={q.data} />}</Admin>
}

const TITLES = ['Winner', 'First runner-up', 'Second runner-up']

function Edit({ d }: { d: Info }) {
  const act = useAction(), tracks = useGet<{ tracks: { id: string; name: string }[] }>('/admin/content').data?.tracks ?? [], [list, set] = useState(d.winners), [by, setBy] = useState<By>('average'), [find, setFind] = useState(''), teams = [...d.teams].sort((a, b) => (b[by] ?? -1) - (a[by] ?? -1) || a.name.localeCompare(b.name)), fixed = !!d.released
  const same = JSON.stringify(list) === JSON.stringify(d.winners)
  const change = (w: Win, c: Partial<Win>) => set(list.map((x) => (x === w ? { ...x, ...c } : x)))
  return <>
    <section className="panel"><h2>{d.round === null ? 'No teams yet' : `Teams from Round ${d.round}`}</h2>
      <p className="dim">{d.teams.length ? 'Round ' + d.round + ' is the last round so far, so winners can only be these teams. Scores are the average of the frozen marks. The average over rounds is out of 100.' : 'Teams appear here once a round has some.'}</p>
      {d.teams.some((t) => marked(t) > 1) && <div className="filters"><SortBy by={by} set={setBy} /></div>}
      {teams.length > 3 && <Find label="Find a team" hint="Team, track or problem statement" value={find} set={setFind} />}
      <ol className="finalists">{teams.filter((t) => has(find, t.name, t.track, t.statement)).map((t) => <li key={t.id}><strong>{t.name}</strong><span>{t.track}: {t.statement}</span>{marked(t) ? <Scores t={t} /> : <span>No marks</span>}</li>)}</ol>
    </section>
    {[{ id: null as string | null, name: 'Overall' }, ...tracks].map((t) => {
      const mine = list.filter((w) => w.track === t.id).sort((a, b) => a.rank - b.rank)
      const able = teams.filter((x) => !t.id || x.track_id === t.id)
      const rank = (mine.at(-1)?.rank ?? 0) + 1
      return (
        <section className="panel" key={t.id ?? 'all'} data-award={t.name}>
          <h2>{t.name}</h2>
          {mine.map((w) => <div className="filters" key={w.rank}>
            <label>Team, rank {w.rank}<select disabled={fixed} value={w.team} onChange={(e) => change(w, { team: e.target.value })}><option value="">Choose a team</option>{able.map((x) => <option key={x.id} value={x.id}>{x.name}{x.average !== null ? `, ${x.average} in this round, average ${x.overall}` : ''}</option>)}</select></label>
            <label>Title<input disabled={fixed} required maxLength={60} value={w.title} onChange={(e) => change(w, { title: e.target.value })} /></label>
            {!fixed && w === mine.at(-1) && <Button quiet onClick={() => set(list.filter((x) => x !== w))}>Remove</Button>}
          </div>)}
          {!fixed && <Button quiet onClick={() => set([...list, { track: t.id, rank, title: TITLES[rank - 1] ?? `Rank ${rank}`, team: '' }])}>Add {mine.length ? 'the next place' : 'a winner'}</Button>}
        </section>
      )
    })}
    {act.error && <Notice kind="error">{act.error}</Notice>}
    {fixed ? <><Notice kind="good">Released on {when(d.released!)}. The winners show on the home page.</Notice><Sure label="Hide the winners" ask="Hide the winners again? They disappear from the site, and winner certificates stop downloading." yes="Hide them" busy={act.busy} act={() => act.run(async () => { await api('/admin/winners/released', 'PUT', { released: false }); await refresh() })} /></>
      : <><Button busy={act.busy} disabled={same || list.some((w) => !w.team || !w.title.trim())} onClick={() => act.run(async () => { await api('/admin/winners', 'PUT', list); await refresh() })}>Save the list</Button>{' '}
        {same && list.length > 0 && <Sure label="Release the winners" ask="Release? The winners appear on the home page at once." yes="Release now" busy={act.busy} act={() => act.run(async () => { await api('/admin/winners/released', 'PUT', { released: true }); await refresh() })} />}</>}
  </>
}

export function Exports() {
  const q = useRounds(), file = (what: string, label: string) => <li key={what}><a href={`/api/admin/export/${what}`} download>{label}</a></li>
  return (
    <Admin title="Exports">
      <p>Excel files with what is in the system right now. Each download is noted in the activity log.</p>
      <p><a className="button" href="/api/admin/export/all" download>Export everything</a></p>
      <div className="panel"><h2>Whole event</h2><ul className="plain">{file('registrations', 'Registrations')}{file('winners', 'Winners')}</ul></div>
      <Ready q={q} />
      {q.data?.map((r) => <div className="panel" key={r.n}><h2>{r.name}</h2><ul className="plain">{file(`teams?round=${r.n}`, 'Teams and submissions')}{file(`scores?round=${r.n}`, 'Scores')}{file(`qualifiers?round=${r.n}`, 'Qualifiers: team lead, reg. no., email and phone')}{file(`attendance?round=${r.n}`, 'Attendance sheet')}</ul></div>)}
    </Admin>
  )
}
