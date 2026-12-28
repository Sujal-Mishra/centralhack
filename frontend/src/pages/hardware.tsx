import { useDeferredValue, useState } from 'react'
import { useGet, type Item } from '../api'
import { Ready, when } from '../ui'
import { Admin } from './admin'

type Row = { id: string; name: string; track: string; statement: string; lead: string; email: string; phone: string | null; items: Item[]; at: string | null }

export function HardwareRequests() {
  const q = useGet<Row[]>('/admin/hardware', 60_000), [search, setSearch] = useState(''), term = useDeferredValue(search.trim().toUpperCase())
  const all = q.data ?? [], asked = all.filter((t) => t.at), rest = all.filter((t) => !t.at)
  const list = asked.filter((t) => !term || `${t.name} ${t.lead} ${t.items.map((x) => x.name).join(' ')}`.toUpperCase().includes(term))
  return (
    <Admin title="Hardware">
      <Ready q={q} />
      {q.data && <>
        <p>To let teams ask, set <strong>Requires hardware</strong> to Yes on a problem statement, under Site content. Team leads see the form on their dashboard once their team has qualified Round 0.</p>
        {asked.length > 0 && <><p><a className="button" href="/api/admin/export/hardware" download>Download in Excel</a></p>
          <div className="filters"><label>Search<input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Team, team lead or product" maxLength={100} /></label></div></>}
        <p className="dim" role="status">{asked.length} {asked.length === 1 ? 'team has' : 'teams have'} asked for hardware{rest.length > 0 && `, ${rest.length} not yet`}.</p>
        <ul className="rows hardware">{list.map((t) => <li key={t.id}>
          <div className="who"><strong>{t.name}</strong><span className="dim">{t.track}: {t.statement}</span><span className="dim">Last changed {when(t.at!)}</span></div>
          <ul className="plain">{t.items.map((x) => <li key={x.name}>{x.name}: {x.quantity}</li>)}</ul>
          <div className="who"><span>{t.lead}</span><span className="dim">{t.email}</span><span className="dim">{t.phone}</span></div>
        </li>)}</ul>
        {rest.length > 0 && <details><summary>Teams that can ask but have not</summary><ul>{rest.map((t) => <li key={t.id}>{t.name}, {t.lead}, <span className="dim">{t.email}{t.phone && `, ${t.phone}`}</span></li>)}</ul></details>}
      </>}
    </Admin>
  )
}
