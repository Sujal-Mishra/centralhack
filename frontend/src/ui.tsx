import { useEffect, useState, type ButtonHTMLAttributes, type ReactNode } from 'react'
import { now } from './api'
import vitLarge from './assets/vit-1400.webp'
import vit from './assets/vit-700.webp'

export function Button({ busy, quiet, className = '', ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { busy?: boolean; quiet?: boolean }) {
  return <button type="button" {...rest} className={`button ${quiet ? 'quiet' : ''} ${className}`} disabled={busy || rest.disabled} aria-busy={busy || undefined} />
}

export const Notice = ({ kind = 'info', children }: { kind?: 'info' | 'error' | 'good'; children: ReactNode }) =>
  <p className={`notice ${kind}`} role={kind === 'error' ? 'alert' : 'status'}>{children}</p>

export const Vit = () => (
  <div className="vit">
    <img src={vit} srcSet={`${vit} 700w, ${vitLarge} 1400w`} sizes="300px" width={300} height={89} alt="VIT, Vellore Institute of Technology" />
    <p>Office of Students Welfare</p>
  </div>
)

// Dates are always typed and shown in Indian time, wherever the computer thinks it is.
export const toField = (s: unknown) => (s ? new Date(s as string).toLocaleString('sv-SE', { timeZone: 'Asia/Kolkata' }).slice(0, 16).replace(' ', 'T') : '')
export const fromField = (s: string) => (s ? `${s}:00+05:30` : null)

export const RESULT = { active: 'In progress', qualified: 'Qualified', not_qualified: 'Not qualified', disqualified: 'Disqualified' }

/** Waits for a read, and says what went wrong if it failed. */
export const Ready = ({ q }: { q: { error: Error | null; isPending: boolean } }) => (q.error ? <Notice kind="error">{q.error.message}</Notice> : q.isPending ? <Waiting /> : null)

/** A button that asks once more before doing something that matters. */
export function Sure({ label, ask, yes, act, busy, quiet = true }: { label: string; ask: ReactNode; yes: string; act: () => unknown; busy?: boolean; quiet?: boolean }) {
  const [open, setOpen] = useState(false)
  if (!open) return <Button quiet={quiet} onClick={() => setOpen(true)}>{label}</Button>
  return <div className="sure"><p>{ask}</p><Button busy={busy} onClick={async () => { await act(); setOpen(false) }}>{yes}</Button> <Button quiet onClick={() => setOpen(false)}>Cancel</Button></div>
}

/** A search box over a list that is already on the page, and the test for each row. */
export const Find = ({ value, set, hint, label = 'Search' }: { value: string; set: (s: string) => void; hint: string; label?: string }) =>
  <div className="filters"><label>{label}<input type="search" name="find" maxLength={100} placeholder={hint} value={value} onChange={(e) => set(e.target.value)} /></label></div>
export const has = (find: string, ...texts: (string | null | undefined)[]) => { const x = find.trim().toUpperCase(); return !x || texts.some((t) => t?.toUpperCase().includes(x)) }

export const Waiting = () => <p className="dim waiting" role="status">Loading</p>

export const when = (s: string) => new Date(s).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' })

/** The time, renewed every second. */
export function useNow() {
  const [t, set] = useState(now)
  useEffect(() => { const i = setInterval(() => set(now()), 1000); return () => clearInterval(i) }, [])
  return t
}

const two = (n: number) => String(n).padStart(2, '0')
/** Time left until `to`. Screen readers get the date instead, as a changing number would keep interrupting. */
export function Countdown({ to, big }: { to: string; big?: boolean }) {
  const s = Math.max(0, Math.floor((Date.parse(to) - useNow()) / 1000)), d = Math.floor(s / 86400)
  const parts: [string, string][] = [[String(d), d === 1 ? 'day' : 'days'], [two(Math.floor(s / 3600) % 24), 'hours'], [two(Math.floor(s / 60) % 60), 'min'], [two(s % 60), 'sec']]
  return (
    <time dateTime={to} className={big ? 'count big' : 'count'} title={when(to)}>
      <span className="hidden">{when(to)}</span>
      <span aria-hidden="true">{parts.map(([n, l]) => <span key={l}><b>{n}</b> {l}</span>)}</span>
    </time>
  )
}

export function Page({ title, children, wide }: { title: string; children: ReactNode; wide?: boolean }) {
  useEffect(() => { document.title = `${title} | Yantra 2027` }, [title])
  return <main id="main" className={wide ? 'wide' : ''}><h1>{title}</h1>{children}</main>
}
