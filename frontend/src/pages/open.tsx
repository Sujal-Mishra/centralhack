import { useEffect, useId, useRef, useState, type CSSProperties, type PointerEvent } from 'react'
import { Link, useLocation, useNavigate } from 'react-router'
import { useContent, useMe, type Event, type Moment, type Question, type Statement, type Track } from '../api'
import { Countdown, Notice, Page, useNow, Waiting, when, Find, has } from '../ui'
import { Hero } from './hero'

// ---- Registration and dates ---------------------------------------------------

type State = 'unset' | 'soon' | 'open' | 'closed'
function registration(e: Event, t: number): State {
  if (!e.registration_opens_at) return 'unset'
  if (t < Date.parse(e.registration_opens_at)) return 'soon'
  return e.registration_closes_at && t >= Date.parse(e.registration_closes_at) ? 'closed' : 'open'
}

function Registration({ event }: { event: Event }) {
  const state = registration(event, useNow()), me = useMe().data
  const heading = { unset: 'Registration dates are coming', soon: 'Registration opens in', open: event.registration_closes_at ? 'Registration closes in' : 'Registration is open', closed: 'Registration is closed' }[state]
  const to = state === 'soon' ? event.registration_opens_at : state === 'open' ? event.registration_closes_at : null
  const note = state === 'open' ? event.open_text : event.closed_text
  return (
    <section className="registration">
      <h2>{heading}</h2>
      {to && <Countdown to={to} big />}
      {note && <p>{note}</p>}
      {state === 'open' && !me && <Link className="button" to="/register">Register</Link>}
    </section>
  )
}

/** The date to look at now: one that is running, otherwise the next to come. */
const upcoming = (list: Moment[], t: number) => list.find((m) => m.ends_at && Date.parse(m.starts_at) <= t && t < Date.parse(m.ends_at)) ?? list.find((m) => Date.parse(m.starts_at) > t)

export function Next() {
  const list = useContent().data?.timeline ?? [], t = useNow(), m = upcoming(list, t)
  if (!m) return null
  const running = Date.parse(m.starts_at) <= t
  return <div className="panel"><h2>{m.title}</h2><p className="dim">{running ? 'Ends in' : 'Starts in'}</p><Countdown to={running ? m.ends_at! : m.starts_at} /><p>{m.detail}</p><Link to="/timeline">See all dates</Link></div>
}

// ---- Home ---------------------------------------------------------------------

export function Home() {
  const q = useContent(), c = q.data, t = useNow()
  useEffect(() => { document.title = 'Yantra Central Hack 2027' }, [])
  const closed = !!c && registration(c.event, t) === 'closed'
  return (
    <main id="main" className="home">
      <Hero closed={closed} />
      <section className="theme"><h2>Engineering the Intelligent Future</h2></section>
      {q.error && <Notice kind="error">{q.error.message}</Notice>}
      {c && <>
        <Registration event={c.event} />
        {c.winners.length > 0 && <section>
          <h2>Winners</h2>
          <ol className="awards">{c.winners.map((w) => <li key={`${w.track} ${w.rank}`}><span className="dim">{w.track ?? 'Overall'}</span><strong>{w.team}</strong><span>{w.title}</span></li>)}</ol>
        </section>}
        {c.tracks.length > 0 && <section>
          <h2>Pick a track</h2>
          <ul className="tracks">{c.tracks.map((x) => <li key={x.id}><Link to={`/problem-statements#${x.id}`}><Emblem letters={x.letters} /><strong>{x.name}</strong></Link></li>)}</ul>
        </section>}
      </>}
    </main>
  )
}

export function Faq() {
  const q = useContent(), list = q.data?.faq, [find, setFind] = useState(''), found = list?.filter((x) => has(find, x.question, x.answer)) ?? []
  return (
    <Page title="FAQ">
      {q.error ? <Notice kind="error">{q.error.message}</Notice> : !list ? <Waiting /> : list.length === 0 ? <p>There are no questions here yet.</p>
        : <>{list.length > 3 && <Find label="Find a question" hint="Any word" value={find} set={setFind} />}{!found.length && <p className="dim">No question matches.</p>}
          <div className="faq">{found.map((x: Question) => <details key={x.id}><summary>{x.question}</summary><p className="lines">{x.answer}</p></details>)}</div></>}
    </Page>
  )
}

// ---- Problem statements ---------------------------------------------------------

/** The logo of a track: its letters in metal, inside a ring that turns when pointed at. */
function Emblem({ letters }: { letters: string }) {
  // The typeface is wide, W and M most of all, so the size comes from the letters themselves.
  const id = useId(), wide = [...letters].reduce((w, c) => w + (c === 'I' ? 0.5 : c === 'W' ? 1.8 : c === 'M' ? 1.5 : /\d/.test(c) ? 0.7 : 1.25), 0), size = Math.min(44, 66 / wide)
  return (
    <svg className="emblem" viewBox="-50 -50 100 100" aria-hidden="true">
      <defs>
        <linearGradient id={`${id}a`} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#fff" /><stop offset=".45" stopColor="#c3ccd8" /><stop offset=".55" stopColor="#8d99ab" /><stop offset="1" stopColor="#e3e8ef" /></linearGradient>
        <linearGradient id={`${id}b`} x1="1" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#d5dce6" /><stop offset="1" stopColor="#3f4a5c" /></linearGradient>
      </defs>
      <circle r="41" fill="#0a0f1a" stroke={`url(#${id}b)`} strokeWidth="1.2" />
      <circle className="rotor" r="46.5" fill="none" stroke={`url(#${id}b)`} strokeWidth="4" strokeDasharray="80.4 17" />
      <text y=".36em" textAnchor="middle" fontSize={size.toFixed(1)} fill={`url(#${id}a)`}>{letters}</text>
    </svg>
  )
}

/** Tilts a card towards the pointer. Only the two angles change, so nothing is laid out again. */
function tilt(e: PointerEvent<HTMLElement>) {
  if (e.pointerType !== 'mouse') return
  const r = e.currentTarget.getBoundingClientRect(), x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height, s = e.currentTarget.style
  s.setProperty('--ry', `${(x - 0.5) * 16}deg`); s.setProperty('--rx', `${(0.5 - y) * 14}deg`); s.setProperty('--x', `${x * 100}%`)
}
const level = (e: PointerEvent<HTMLElement>) => { for (const p of ['--rx', '--ry', '--x']) e.currentTarget.style.removeProperty(p) }

export function Problems() {
  const q = useContent(), c = q.data, hash = useLocation().hash.slice(1), go = useNavigate(), [shown, show] = useState<Statement | null>(null), [search, setSearch] = useState('')
  if (!c) return <Page title="Problem Statements">{q.error ? <Notice kind="error">{q.error.message}</Notice> : <Waiting />}</Page>
  const track: Track | undefined = c.tracks.find((x) => x.id === hash), term = search.trim().toLowerCase()
  const name = (id: string) => c.tracks.find((x) => x.id === id)?.name ?? '', of = (id: string) => c.statements.filter((s) => s.track_id === id).length
  const list = c.statements.filter((s) => (!track || s.track_id === track.id) && (!term || `${s.code} ${s.title} ${s.body}`.toLowerCase().includes(term)))
  const pick = (id: string) => go({ hash: id }, { replace: true, preventScrollReset: true })
  if (c.tracks.length === 0) return <Page title="Problem Statements"><p>Tracks and their problem statements have not been published yet. They will appear here as soon as they are.</p></Page>
  return (
    <Page title="Problem Statements" wide>
      <div className="explore">
        <div className="rail" role="group" aria-label="Track">
          <button type="button" aria-pressed={!track} onClick={() => pick('')}><span>All tracks</span><b>{c.statements.length}</b></button>
          {c.tracks.map((x) => <button key={x.id} type="button" aria-pressed={x === track} onClick={() => pick(x.id)}><Emblem letters={x.letters} /><span>{x.name}</span><b>{of(x.id)}</b></button>)}
        </div>
        <div>
          {track && <div className="lead"><Emblem letters={track.letters} /><div><h2>{track.name}</h2>{track.summary && <p>{track.summary}</p>}</div></div>}
          <label className="hunt"><span className="hidden">Search the problem statements</span><input type="search" value={search} onChange={(e) => setSearch(e.target.value)} maxLength={100} placeholder="Search by code or words" /></label>
          {list.length === 0 && <p className="dim" role="status">{term ? 'Nothing matches that search.' : 'The problem statements for this track have not been published yet.'}</p>}
          <ul className="cards">{list.map((s) => <li key={s.id}>
            <button type="button" className="card" onClick={() => show(s)} onPointerMove={tilt} onPointerLeave={level}>
              <span className="code">{s.code}</span><strong>{s.title}</strong><span className="start">{s.body}</span><span className="foot">{name(s.track_id)}<span className="open">Read</span></span>
            </button>
          </li>)}</ul>
        </div>
      </div>
      {shown && <Reader s={shown} track={name(shown.track_id)} close={() => show(null)} />}
    </Page>
  )
}

function Reader({ s, track, close }: { s: Statement; track: string; close: () => void }) {
  const box = useRef<HTMLDialogElement>(null)
  useEffect(() => { box.current?.showModal() }, [])
  return (
    <dialog ref={box} onClose={close} onClick={(e) => { if (e.target === box.current) box.current.close() }} aria-labelledby="reading">
      <div>
        <p className="dim">{s.code}, {track}</p>
        <h2 id="reading">{s.title}</h2>
        <p className="lines">{s.body}</p>
        {s.hardware && <p><strong>Requires hardware.</strong> Teams that qualify Round 0 can ask for what they need, subject to availability.</p>}
        <button type="button" className="button" onClick={() => box.current?.close()}>Close</button>
      </div>
    </dialog>
  )
}

// ---- Timeline -------------------------------------------------------------------

export function Timeline() {
  const q = useContent(), list = q.data?.timeline, t = useNow()
  if (!list) return <Page title="Timeline">{q.error ? <Notice kind="error">{q.error.message}</Notice> : <Waiting />}</Page>
  const next = upcoming(list, t)
  return (
    <Page title="Timeline" wide>
      {list.length === 0 && <p>The dates have not been published yet. They will appear here as soon as they are.</p>}
      {list.length > 0 && <p className="dim">All times are Indian Standard Time.</p>}
      <ol className="path">{list.map((m, i) => {
        const start = Date.parse(m.starts_at), end = Date.parse(m.ends_at ?? m.starts_at), after = list[i + 1] && Date.parse(list[i + 1].starts_at)
        const lit = !after ? 0 : t <= start ? 0 : after <= start ? 1 : Math.min(1, (t - start) / (after - start)), state = end <= t ? 'Done' : start <= t ? 'Happening now' : m === next ? 'Next' : ''
        return (
          <li key={m.id} className={`${start <= t ? 'reached' : ''} ${m === next ? 'next' : ''}`} style={{ '--lit': lit.toFixed(4) } as CSSProperties} aria-current={m === next ? 'step' : undefined}>
            <span className="node" aria-hidden="true" />
            <div className="stop">
              {state && <span className={`stamp ${state === 'Done' ? 'over' : ''}`}>{state}</span>}
              <h2>{m.title}</h2>
              <time dateTime={m.starts_at}>{when(m.starts_at)}{m.ends_at && ` to ${when(m.ends_at)}`}</time>
              {m.detail && <p>{m.detail}</p>}
              {m === next && <p className="left">{start <= t ? 'Ends in ' : 'Starts in '}<Countdown to={start <= t ? m.ends_at! : m.starts_at} /></p>}
            </div>
          </li>
        )
      })}</ol>
    </Page>
  )
}

export const Missing = () => <Page title="Page not found"><p>Check the address, or <Link to="/">go to the home page</Link>.</p></Page>
