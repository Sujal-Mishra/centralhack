import { useQuery } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { api, useAction, type Content as All, type Contact, type Event } from '../api'
import { Button, fromField, Notice, toField, Waiting, when, Find, has } from '../ui'
import { Admin, fresh } from './admin'
import { Sheet } from './sheet'

type Item = { id: string; published: boolean } & Record<string, unknown>
type Field = { key: string; label: string; type?: 'area' | 'when' | 'track' | 'yes' | 'number'; max?: number; need?: boolean; hint?: string }
type Kind = 'tracks' | 'statements' | 'timeline' | 'faq'

const PARTS: { kind: Kind; title: string; one: string; fields: Field[]; ordered?: boolean; note?: string }[] = [
  { kind: 'tracks', title: 'Tracks', one: 'track', ordered: true, fields: [{ key: 'name', label: 'Name', max: 60, need: true }, { key: 'summary', label: 'Short description', type: 'area', max: 400 }] },
  { kind: 'statements', title: 'Problem statements', one: 'problem statement', ordered: true, note: 'Each one gets its code by itself from the letters of its track, such as AI-01. It keeps that code unless you move it to another track.', fields: [
    { key: 'track_id', label: 'Track', type: 'track', need: true },
    { key: 'title', label: 'Title', max: 160, need: true }, { key: 'body', label: 'Full statement', type: 'area', max: 6000, need: true },
    { key: 'hardware', label: 'Requires hardware', type: 'yes', hint: 'With Yes, teams that qualify Round 0 can ask for the hardware they need.' },
    { key: 'max_teams', label: 'Team cap (optional)', type: 'number', hint: 'Leave blank for no limit on how many teams can pick this statement.' }] },
  { kind: 'timeline', title: 'Timeline', note: 'Round deadlines are added by themselves; set those under Rounds.', one: 'date', fields: [{ key: 'title', label: 'What happens', max: 100, need: true }, { key: 'detail', label: 'Details', type: 'area', max: 400 }, { key: 'starts_at', label: 'Starts (IST)', type: 'when', need: true }, { key: 'ends_at', label: 'Ends (IST), if it has an end', type: 'when' }] },
  { kind: 'faq', title: 'Questions and answers', one: 'question', ordered: true, fields: [{ key: 'question', label: 'Question', max: 200, need: true }, { key: 'answer', label: 'Answer', type: 'area', max: 2000, need: true }] },
]

export function Content() {
  const q = useQuery({ queryKey: ['admin-content'], queryFn: () => api<All>('/admin/content') })
  return (
    <Admin title="Site content">
      <p>Changes show on the site as soon as you save. Anything not marked as shown is a draft that only admins can see.</p>
      {q.error && <Notice kind="error">{q.error.message}</Notice>}
      {q.isPending ? <Waiting /> : q.data && <>
        <EventForm key={JSON.stringify(q.data.event)} event={q.data.event} />
        <Queries key={JSON.stringify(q.data.event.queries)} event={q.data.event} />
        {PARTS.map((p) => <Part key={p.kind} part={p} all={q.data} />)}
      </>}
    </Admin>
  )
}

function EventForm({ event }: { event: Event }) {
  const act = useAction(), [v, set] = useState({ ...event, opens: toField(event.registration_opens_at), closes: toField(event.registration_closes_at) }), [done, setDone] = useState(false)
  const save = async (e: FormEvent) => {
    e.preventDefault(); setDone(false)
    const { opens, closes, ...rest } = v
    if (await act.run(() => api('/admin/event', 'PUT', { ...rest, registration_opens_at: fromField(opens), registration_closes_at: fromField(closes) }))) { setDone(true); fresh() }
  }
  return (
    <form className="panel" onSubmit={save}>
      <h2>Registration and top bar</h2>
      <div className="pair">
        <label>Registration opens (IST)<input type="datetime-local" value={v.opens} onChange={(e) => set({ ...v, opens: e.target.value })} /></label>
        <label>Registration closes (IST)<input type="datetime-local" value={v.closes} onChange={(e) => set({ ...v, closes: e.target.value })} /></label>
        <label>Message while registration is open<input maxLength={300} value={v.open_text} onChange={(e) => set({ ...v, open_text: e.target.value })} /></label>
        <label>Message before it opens and after it closes<input maxLength={300} value={v.closed_text} onChange={(e) => set({ ...v, closed_text: e.target.value })} /></label>
      </div>
      <label>Scrolling top bar text<input maxLength={300} value={v.bar_text} onChange={(e) => set({ ...v, bar_text: e.target.value })} /></label>
      <label className="tick"><input type="checkbox" checked={v.bar_on} onChange={(e) => set({ ...v, bar_on: e.target.checked })} />Show the top bar</label>
      <Button type="submit" busy={act.busy}>Save</Button>
      {act.error && <Notice kind="error">{act.error}</Notice>}
      {done && !act.error && <Notice kind="good">Saved.</Notice>}
    </form>
  )
}

/** The people to ask, at the foot of every page. */
function Queries({ event }: { event: Event }) {
  const act = useAction(), blank = { name: '', phone: '', email: '' }, [list, set] = useState<Contact[]>(event.queries.length ? event.queries : [blank])
  const change = (i: number, c: Partial<Contact>) => set(list.map((x, j) => (j === i ? { ...x, ...c } : x)))
  const same = JSON.stringify(list.filter((x) => x.name || x.phone || x.email)) === JSON.stringify(event.queries)
  const save = async (e: FormEvent) => { e.preventDefault(); if (await act.run(() => api('/admin/event', 'PUT', { ...event, queries: list.filter((x) => x.name || x.phone || x.email) }))) fresh() }
  return (
    <form className="panel" data-form="queries" onSubmit={save}>
      <h2>Queries</h2>
      <p className="dim">Who people can contact. Shown at the foot of every page, below the organising team. Give a phone number, an email address or both.</p>
      {list.map((c, i) => <div className="filters" key={i}>
        <label>Name<input name={`query-name-${i}`} maxLength={80} value={c.name} onChange={(e) => change(i, { name: e.target.value })} /></label>
        <label>Contact number<input name={`query-phone-${i}`} type="tel" maxLength={20} value={c.phone} onChange={(e) => change(i, { phone: e.target.value })} /></label>
        <label>Email<input name={`query-email-${i}`} type="email" maxLength={120} value={c.email} onChange={(e) => change(i, { email: e.target.value })} /></label>
        <Button quiet onClick={() => set(list.filter((_, j) => j !== i))} aria-label={`Remove contact ${i + 1}`}>Remove</Button>
      </div>)}
      {list.length < 6 && <p><Button quiet onClick={() => set([...list, blank])}>Add a contact</Button></p>}
      <Button type="submit" busy={act.busy} disabled={same}>Save the contacts</Button>
      {act.error && <Notice kind="error">{act.error}</Notice>}
    </form>
  )
}

function Part({ part, all }: { part: (typeof PARTS)[number]; all: All }) {
  const { kind, title, one, ordered } = part, list = all[kind] as unknown as Item[]
  const [adding, setAdding] = useState(false), [find, setFind] = useState(''), act = useAction()
  const track = (id: unknown) => all.tracks.find((t) => t.id === id)?.name ?? ''
  const move = (i: number, by: number) => act.run(async () => {
    const ids = list.map((x) => x.id); [ids[i], ids[i + by]] = [ids[i + by], ids[i]]
    await api(`/admin/order/${kind}`, 'PUT', { ids }); await fresh()
  })
  return (
    <section className="panel" data-kind={kind}>
      <h2>{title}</h2>
      {part.note && <p className="dim">{part.note}</p>}
      {kind === 'statements' && <Sheet any={list.length > 0} />}
      {act.error && <Notice kind="error">{act.error}</Notice>}
      {list.length === 0 && <p className="dim">None yet.</p>}
      {list.length > 3 && <Find label={`Find a ${one}`} hint={kind === 'statements' ? 'Code, words or track' : 'Any word'} value={find} set={setFind} />}
      <ul className="rows items">{list.map((x, i) => has(find, ...['code', 'name', 'title', 'question', 'answer', 'body', 'detail'].map((k) => x[k] as string | undefined), kind === 'statements' ? track(x.track_id) : '') && <Row key={x.id} part={part} all={all} item={x}
        name={kind === 'statements' ? `${x.code} ${x.title}` : String(x.name ?? x.title ?? x.question)}
        extra={kind === 'statements' ? track(x.track_id) + (x.hardware ? ', requires hardware' : '') + (x.max_teams ? `, max ${x.max_teams} teams` : '') : kind === 'timeline' ? when(String(x.starts_at)) : ''}
        up={ordered && i > 0 ? () => move(i, -1) : undefined} down={ordered && i < list.length - 1 ? () => move(i, 1) : undefined} busy={act.busy} />)}</ul>
      {kind === 'statements' && all.tracks.length === 0 ? <p className="dim">Add a track first, or send an Excel file.</p> :
        adding ? <ItemForm part={part} all={all} close={() => setAdding(false)} /> : <Button quiet onClick={() => setAdding(true)}>Add a {one}</Button>}
    </section>
  )
}

function Row({ part, all, item, name, extra, up, down, busy }: { part: (typeof PARTS)[number]; all: All; item: Item; name: string; extra: string; up?: () => void; down?: () => void; busy: boolean }) {
  const [edit, setEdit] = useState(false), [sure, setSure] = useState(false), act = useAction()
  const remove = () => act.run(async () => { await api(`/admin/content/${part.kind}/${item.id}`, 'DELETE'); await fresh() })
  return (
    <li>
      <div className="who"><strong>{name}</strong>{extra && <span className="dim">{extra}</span>}</div>
      <span className={item.published ? '' : 'draft'}>{item.published ? 'Shown' : 'Draft'}</span>
      <div className="acts">
        {part.ordered && <><Button quiet busy={busy} disabled={!up} onClick={up} aria-label={`Move ${name} up`}>Up</Button><Button quiet busy={busy} disabled={!down} onClick={down} aria-label={`Move ${name} down`}>Down</Button></>}
        <Button quiet aria-expanded={edit} onClick={() => { setEdit(!edit); setSure(false) }}>Edit</Button>
        <Button quiet onClick={() => setSure(!sure)}>Delete</Button>
      </div>
      {sure && <div className="more"><p>Delete {name}? It cannot be brought back, though its text stays in the activity log.</p><Button busy={act.busy} onClick={remove}>Delete this {part.one}</Button> <Button quiet onClick={() => setSure(false)}>Cancel</Button></div>}
      {act.error && <Notice kind="error">{act.error}</Notice>}
      {edit && <div className="more"><ItemForm part={part} all={all} item={item} close={() => setEdit(false)} /></div>}
    </li>
  )
}

function ItemForm({ part, all, item, close }: { part: (typeof PARTS)[number]; all: All; item?: Item; close: () => void }) {
  const act = useAction()
  const [v, set] = useState<Record<string, string>>(() => Object.fromEntries(part.fields.map((f) => [f.key, f.type === 'when' ? toField(item?.[f.key]) : f.type === 'yes' ? (item?.[f.key] ? 'yes' : 'no') : f.type === 'number' ? (item?.[f.key] == null ? '' : String(item[f.key])) : String(item?.[f.key] ?? (f.type === 'track' ? all.tracks[0].id : ''))])))
  const [published, setPublished] = useState(item?.published ?? true)
  const save = async (e: FormEvent) => {
    e.preventDefault()
    const body = { ...Object.fromEntries(part.fields.map((f) => [f.key, f.type === 'when' ? fromField(v[f.key]) : f.type === 'yes' ? v[f.key] === 'yes' : f.type === 'number' ? (v[f.key].trim() === '' ? null : Number(v[f.key])) : v[f.key]])), published }
    if (await act.run(() => (item ? api(`/admin/content/${part.kind}/${item.id}`, 'PUT', body) : api(`/admin/content/${part.kind}`, 'POST', body)))) { fresh(); close() }
  }
  return (
    <form onSubmit={save} className="item">
      {part.fields.map((f) => {
        const common = { value: v[f.key], required: f.need, name: f.key, onChange: (e: { target: { value: string } }) => set({ ...v, [f.key]: e.target.value }) }
        return <label key={f.key}>{f.label}{f.hint && <span className="dim">{f.hint}</span>}
          {f.type === 'area' ? <textarea rows={f.max! > 1000 ? 8 : 3} maxLength={f.max} {...common} /> : f.type === 'yes' ? <select {...common}><option value="no">No</option><option value="yes">Yes</option></select> : f.type === 'track' ? <select {...common}>{all.tracks.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select>
            : f.type === 'number' ? <input type="number" min={1} max={10000} step={1} placeholder="No limit" {...common} />
            : <input type={f.type === 'when' ? 'datetime-local' : 'text'} maxLength={f.max} {...common} />}</label>
      })}
      <label className="tick"><input type="checkbox" checked={published} onChange={(e) => setPublished(e.target.checked)} />Show on the site</label>
      <Button type="submit" busy={act.busy}>{item ? 'Save' : `Add this ${part.one}`}</Button> <Button quiet onClick={close}>Cancel</Button>
      {act.error && <Notice kind="error">{act.error}</Notice>}
    </form>
  )
}
