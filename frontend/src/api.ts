import { QueryClient, useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import type { Note } from './note'

export type Role = 'participant' | 'judge' | 'display' | 'admin'
/** Where each staff role works. The dashboard is for participants. */
export const STAFF = { judge: { to: '/judge', name: 'Judging', open: 'Open judging' }, display: { to: '/display', name: 'Live screen', open: 'Open the live screen' }, admin: { to: '/admin', name: 'Admin', open: 'Open the admin panel' } } as const
export type Me = { name: string; email: string; role: Role; gender: string | null; reg_no: string | null; phone: string | null; suggested_reg_no: string; profile_locked: boolean }
export type Person = { id: string; email: string; name: string; role: Role; gender: string | null; reg_no: string | null; phone: string | null; default_admin: boolean; blocked: boolean; signed_in_at: string | null }
export type Entry = { id: number; at: string; actor: string; action: string; target: string; detail: Record<string, unknown> }
/** Someone to ask, shown in the footer. */
export type Contact = { name: string; phone: string; email: string }
export type Event = { registration_opens_at: string | null; registration_closes_at: string | null; open_text: string; closed_text: string; bar_text: string; bar_on: boolean; queries: Contact[] }
export type Track = { id: string; name: string; /** What its logo shows and its problem statement codes start with. */ letters: string; summary: string; published: boolean }
export type Statement = { id: string; track_id: string; code: string; title: string; body: string; published: boolean; hardware: boolean; max_teams?: number | null }
export type Moment = { id: string; title: string; detail: string; starts_at: string; ends_at: string | null; published: boolean }
export type Question = { id: string; question: string; answer: string; published: boolean }
export type RoundDates = { n: number; name: string; opens_at: string; closes_at: string }
export type Award = { track: string | null; rank: number; title: string; team: string }
export type Field = { key: string; label: string; kind: 'drive' | 'github' | 'link'; required: boolean }
export type Criterion = { key: string; name: string; max: number }
export type State = 'active' | 'qualified' | 'not_qualified' | 'disqualified'
export type Item = { name: string; quantity: number }
export type Member = { id: string; name: string; email: string; reg_no: string; /** Only on the admin pages. */ phone?: string | null; lead: boolean; me: boolean }
/** Something sent that is not accepted yet: still to be checked, or with the reasons it does not match. */
export type Held = { description: string; links: Record<string, string>; at: string; problems: string[] | null }
export type TeamRound = { n: number; name: string; opens_at: string | null; closes_at: string | null; fields: Field[]; disqualify_late: boolean; template: boolean; note: Note | null; deck: { slides: string[]; most: number; accept: boolean; field: string } | null; state: State; submission: { description: string; links: Record<string, string>; at: string } | null; matches: boolean; unmatched: string[] | null; waiting: Held | null }
export type Team = { name: string; code: string; locked: boolean; lead: boolean; track: string; statement_id: string; statement: string; has_woman: boolean; members: Member[]; rounds: TeamRound[]; /** Null when the problem statement needs none. */ hardware: { open: boolean; items: Item[]; at: string | null } | null }
export type MyTeam = { registration_open: boolean; team: Team | null }
export type Content = { rounds: RoundDates[]; winners: Award[]; event: Event; tracks: Track[]; statements: Statement[]; timeline: Moment[]; faq: Question[] }

/** The server's clock minus this device's, so countdowns are right even when the device's clock is not. */
let skew = 0
export const now = () => Date.now() + skew

export class Problem extends Error {
  constructor(public code: string, message: string, public details: string[] = []) { super(message) }
}

export async function api<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  let r: Response
  try {
    r = await fetch('/api' + path, method === 'GET' ? {} : { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) })
  } catch {
    throw new Problem('offline', 'Could not reach the site. Check your connection and try again.')
  }
  const date = Date.parse(r.headers.get('date') ?? '')
  if (date && Math.abs(date - Date.now()) > 5000) skew = date - Date.now(); else skew = 0
  const data = await r.json().catch(() => null)
  if (!r.ok) {
    if (r.status === 401) queries.setQueryData(['me'], null) // signed out elsewhere, or the session ended
    throw new Problem(data?.code ?? 'internal', data?.message ?? 'Something went wrong. Try again in a moment.', data?.details)
  }
  return data as T
}

export const queries = new QueryClient({ defaultOptions: { queries: { staleTime: 30_000, retry: (n, e) => n < 2 && ['offline', 'internal'].includes((e as Problem).code) } } })

export const useMe = () => useQuery({ queryKey: ['me'], queryFn: () => api<Me | null>('/me') })

/** Round deadlines are set once, in Rounds, and join the other dates here. */
const withRounds = (c: Content): Content => ({ ...c, timeline: [...c.timeline, ...c.rounds.map((r) => ({ id: `round-${r.n}`, title: `${r.name} submissions`, detail: '', starts_at: r.opens_at, ends_at: r.closes_at, published: true }))].sort((a, b) => Date.parse(a.starts_at) - Date.parse(b.starts_at)) })
export const useContent = () => useQuery({ queryKey: ['content'], queryFn: () => api<Content>('/content'), refetchInterval: 300_000, select: withRounds })
export const useGet = <T,>(path: string, every?: number) => useQuery({ queryKey: ['get', path], queryFn: () => api<T>(path), refetchInterval: every })
export const refresh = () => Promise.all([queries.invalidateQueries({ queryKey: ['get'] }), queries.invalidateQueries({ queryKey: ['content'] }), queries.invalidateQueries({ queryKey: ['log'] })])

/** Sends a file as it is. */
export async function send<T>(path: string, file: Blob): Promise<T> {
  const r = await fetch('/api' + path, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file }).catch(() => null)
  const data = await r?.json().catch(() => null)
  if (!r?.ok) throw new Problem(data?.code ?? 'offline', data?.message ?? (r?.status === 413 ? 'The file is too large for this server. Make it smaller and try again.' : 'The file could not be sent. Try again.'))
  return data as T
}
/** Stores a file and returns its id. */
export const upload = async (file: Blob, name: string) => (await send<{ id: string }>(`/admin/files?${new URLSearchParams({ name })}`, file)).id

/** Runs one change at a time and keeps its error for the page to show. */
export function useAction() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [details, setDetails] = useState<string[]>([])
  const run = async (f: () => Promise<unknown>) => {
    if (busy) return false
    setBusy(true); setError(''); setDetails([])
    try { await f(); return true } catch (e) { setError((e as Error).message); if (e instanceof Problem) setDetails(e.details); return false } finally { setBusy(false) }
  }
  return { busy, error, details, run }
}
