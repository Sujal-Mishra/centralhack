import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { Logo } from '../Logo'

type Panel = { name: string; room: string; track: string; total: number; done: number; last: string | null; queue: string[] }
type View = { round: string | null; panels: Panel[] }

/** The hall screen. The server sends the panels whenever they change; the browser reconnects by itself. */
export function Display() {
  const [view, setView] = useState<View | null>(null), [lost, setLost] = useState(false)
  useEffect(() => {
    document.title = 'Live screen | Yantra 2027'
    let live: EventSource, again: ReturnType<typeof setTimeout>
    const open = () => {
      live = new EventSource('/api/live')
      live.onmessage = (e) => { setView(JSON.parse(e.data)); setLost(false) }
      live.onopen = () => setLost(false)
      live.onerror = () => { setLost(true); if (live.readyState === EventSource.CLOSED) again = setTimeout(open, 3000) }
    }
    open()
    return () => { live.close(); clearTimeout(again) }
  }, [])
  return (
    <main id="main" className="wall">
      <header><Logo /><h1>{view?.round ?? 'Judging'}{view?.round && <small> Marks entry open</small>}</h1>
        <p className="key"><span className="now">Now</span><span className="ready">Get ready</span><span className="later">After that</span></p>
        <Link to="/">Leave</Link></header>
      {lost && <p className="lost" role="alert">Connection lost. Trying again.</p>}
      {view && !view.round && <p className="idle">Judging has not started. This screen changes by itself when it does.</p>}
      <ul>{view?.panels.map((p) => (
        <li key={p.name}>
          <h2>{p.name}</h2><p className="where">{[p.room, p.track].filter(Boolean).join(', ')}</p>
          {p.queue.length === 0 ? <p className="finished">{p.total ? 'All teams done' : 'No teams yet'}</p> :
            <ol>{p.queue.map((t, i) => <li key={t} className={['now', 'ready'][i] ?? 'later'}><span className="hidden">{['Now: ', 'Get ready: '][i] ?? 'After that: '}</span>{t}</li>)}</ol>}
          <p className="done">{p.last && <>Last: {p.last}. </>}{p.done} of {p.total} done</p>
          <progress max={p.total || 1} value={p.done} aria-label={`${p.name} progress`} />
        </li>
      ))}</ul>
    </main>
  )
}
