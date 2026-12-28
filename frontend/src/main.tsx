import '@fontsource-variable/figtree/wght.css'
import '@fontsource-variable/syne/wght.css'
import { QueryClientProvider } from '@tanstack/react-query'
import { Component, lazy, StrictMode, Suspense, useEffect, useRef, useState, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, Link, Navigate, NavLink, Route, Routes, useLocation, useNavigate } from 'react-router'
import { api, queries, STAFF, useAction, useContent, useMe, type Role } from './api'
import { Logo } from './Logo'
import { Footer } from './Footer'
import { Faq, Home, Missing, Problems, Timeline } from './pages/open'
import { Register, SignIn } from './pages/account'
import { Dashboard, MyTeamPage } from './pages/team'
import { Organisers } from './pages/organisers'
import './style.css'
import { Button, Notice, Page, Waiting } from './ui'

/** Each update of the site renames its files, so a tab opened before one cannot load its next page. It then reloads by
 * itself, once, and gets the new version. */
const page = (load: () => Promise<{ default: () => ReactNode }>) => lazy(() => load().catch((e) => {
  let last = Infinity
  try { last = Number(sessionStorage.getItem('reloaded')); sessionStorage.setItem('reloaded', String(Date.now())) } catch { /* private window */ }
  if (!navigator.onLine || Date.now() - last < 20_000) throw e
  location.reload()
  return new Promise<never>(() => {})
}))
const Judge = page(() => import('./pages/judge').then((m) => ({ default: m.Judge })))
const Display = page(() => import('./pages/display').then((m) => ({ default: m.Display })))
const Overview = page(() => import('./pages/overview').then((m) => ({ default: m.Overview })))
const Rounds = page(() => import('./pages/rounds').then((m) => ({ default: m.Rounds })))
const Teams = page(() => import('./pages/teams').then((m) => ({ default: m.Teams })))
const Marks = page(() => import('./pages/panels').then((m) => ({ default: m.MarksPage })))
const Panels = page(() => import('./pages/panels').then((m) => ({ default: m.Panels })))
const Winners = page(() => import('./pages/winners').then((m) => ({ default: m.Winners })))
const Exports = page(() => import('./pages/winners').then((m) => ({ default: m.Exports })))
const HardwareRequests = page(() => import('./pages/hardware').then((m) => ({ default: m.HardwareRequests })))
const Safety = page(() => import('./pages/safety').then((m) => ({ default: m.Safety })))
const Certificates = page(() => import('./pages/certificates').then((m) => ({ default: m.Certificates })))
const People = page(() => import('./pages/admin').then((m) => ({ default: m.People })))
const Content = page(() => import('./pages/content').then((m) => ({ default: m.Content })))
const Log = page(() => import('./pages/admin').then((m) => ({ default: m.Log })))

/** Hides a page from people it is not for. The server checks again on every request. */
function Only({ role, children }: { role?: Role | Role[]; children: ReactNode }) {
  const me = useMe(), here = useLocation().pathname
  if (me.isPending) return <main id="main"><Waiting /></main>
  if (me.error) return <main id="main"><Notice kind="error">{me.error.message}</Notice></main>
  if (!me.data) return <Navigate to={`/sign-in?next=${here}`} replace />
  if (role && ![role].flat().includes(me.data.role)) return <Page title="No access"><p>This page is only for {[role].flat()[0]}s. If you should have access, ask an admin.</p><Link to="/dashboard">Go to your own page</Link></Page>
  return children
}

class Safe extends Component<{ children: ReactNode }, { broken: boolean }> {
  state = { broken: false }
  static getDerivedStateFromError = () => ({ broken: true })
  render() {
    if (!this.state.broken) return this.props.children
    return <main id="main"><h1>This page could not be shown</h1><p>Reload the page. If it happens again, tell the organisers.</p><Button onClick={() => location.reload()}>Reload</Button></main>
  }
}

function Bar() {
  const me = useMe().data, go = useNavigate(), here = useLocation().pathname, out = useAction()
  const [open, setOpen] = useState(false), event = useContent().data?.event, text = event?.bar_on ? event.bar_text : ''
  useEffect(() => setOpen(false), [here])
  useEffect(() => {
    if (!open) return
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    addEventListener('keydown', esc)
    return () => removeEventListener('keydown', esc)
  }, [open])
  // A closed announcement stays closed until its text changes.
  const [closed, setClosed] = useState(() => localStorage.getItem('announcement'))
  const signOut = () => out.run(async () => { await api('/auth/sign-out', 'POST'); queries.clear(); queries.setQueryData(['me'], null); go('/') })
  return (
    <header className={open ? 'bar opened' : 'bar'}>
      {text && text !== closed && <div className="ticker"><div><p>{text}</p><p aria-hidden="true">{text}</p></div><button type="button" onClick={() => { localStorage.setItem('announcement', text); setClosed(text) }}>Close<span className="hidden"> the announcement</span></button></div>}
      <Link to="/" className="brand" aria-label="Yantra 2027, home"><Logo /></Link>
      <button type="button" className="menu" aria-expanded={open} aria-controls="nav" onClick={() => setOpen(!open)}>{open ? 'Close' : 'Menu'}</button>
      <div id="nav" className={open ? 'open' : ''}>
        <nav aria-label="Main">
          <NavLink to="/" end>Home</NavLink>
          <NavLink to="/problem-statements">Problem Statements</NavLink>
          <NavLink to="/timeline">Timeline</NavLink>
          <NavLink to="/faq">FAQ</NavLink>
          {me && me.role !== 'participant' ? <NavLink to={STAFF[me.role].to}>{STAFF[me.role].name}</NavLink> : <><NavLink to="/dashboard">Dashboard</NavLink><NavLink to="/register">Register</NavLink></>}
        </nav>
        <div className="account">
          {me ? <><span title={me.email}>{me.name || me.email}</span><Button quiet busy={out.busy} onClick={signOut}>Sign out</Button></> : me === null && <Link to="/sign-in">Sign in</Link>}
        </div>
      </div>
      {out.error && <Notice kind="error">{out.error}</Notice>}
    </header>
  )
}

/** A tab left open keeps running the version it was opened with. On coming back to it, this asks whether the site has been
 * updated since; if so, the next page opened is loaded afresh. Judges finish typing first: their page is left alone. */
function useNewest(path: string) {
  const old = useRef(false), before = useRef(path)
  useEffect(() => {
    const own = document.querySelector<HTMLScriptElement>('script[type=module][src*="/assets/"]')?.getAttribute('src')
    let last = Date.now()
    const look = async () => {
      if (!own || old.current || document.hidden || Date.now() - last < 30_000) return
      last = Date.now()
      try { const r = await fetch('/', { cache: 'no-cache' }), page = await r.text(); old.current = r.ok && page.includes('/assets/index-') && !page.includes(own) } catch { /* offline: ask again later */ }
    }
    const often = setInterval(look, 5 * 60_000)
    document.addEventListener('visibilitychange', look); addEventListener('focus', look)
    return () => { clearInterval(often); document.removeEventListener('visibilitychange', look); removeEventListener('focus', look) }
  }, [])
  useEffect(() => { const from = before.current; before.current = path; if (old.current && from !== path && from !== '/judge') location.reload() }, [path])
}

function App() {
  const path = useLocation().pathname; useNewest(path)
  const bare = path === '/display' // the hall screen shows only the panels
  useEffect(() => { scrollTo(0, 0) }, [path]) // braces matter: scrollTo now returns a promise, which React would call
  return (
    <>
      <a className="skip" href="#main">Skip to content</a>
      {!bare && <Bar />}
      <Safe key={path}><Suspense fallback={<main id="main"><Waiting /></main>}>
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="/problem-statements" element={<Problems />} />
          <Route path="/timeline" element={<Timeline />} />
          <Route path="/faq" element={<Faq />} />
          <Route path="/sign-in" element={<SignIn />} />
          <Route path="/register" element={<Only role="participant"><Register /></Only>} />
          <Route path="/dashboard" element={<Only><Dashboard /></Only>} />
          <Route path="/team" element={<Organisers />} />
          <Route path="/my-team" element={<Only role="participant"><MyTeamPage /></Only>} />
          <Route path="/judge" element={<Only role="judge"><Judge /></Only>} />
          <Route path="/display" element={<Only role={['display', 'admin']}><Display /></Only>} />
          {([['rounds', Rounds], ['teams', Teams], ['panels', Panels], ['marks', Marks], ['hardware', HardwareRequests], ['winners', Winners], ['certificates', Certificates], ['exports', Exports], ['safety', Safety]] as const).map(([p, P]) => <Route key={p} path={`/admin/${p}`} element={<Only role="admin"><P /></Only>} />)}
          <Route path="/admin" element={<Only role="admin"><Overview /></Only>} />
          <Route path="/admin/people" element={<Only role="admin"><People /></Only>} />
          <Route path="/admin/content" element={<Only role="admin"><Content /></Only>} />
          <Route path="/admin/log" element={<Only role="admin"><Log /></Only>} />
          <Route path="*" element={<Missing />} />
        </Routes>
      </Suspense></Safe>
      {!bare && <Footer />}
    </>
  )
}

createRoot(document.getElementById('root')!).render(
  <StrictMode><QueryClientProvider client={queries}><BrowserRouter><App /></BrowserRouter></QueryClientProvider></StrictMode>,
)
