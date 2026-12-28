import { useState, type FormEvent } from 'react'
import { api, refresh, useAction, type Team } from '../api'
import { Button, Notice, when } from '../ui'

type Line = { name: string; quantity: string }
const blank: Line = { name: '', quantity: '1' }

/** What a team asks for, once it has qualified Round 0 with a problem statement that needs hardware. */
export function Hardware({ h, lead }: { h: NonNullable<Team['hardware']>; lead: boolean }) {
  const act = useAction(), [edit, setEdit] = useState(!h.at), [list, set] = useState<Line[]>(h.items.length ? h.items.map((x) => ({ name: x.name, quantity: String(x.quantity) })) : [blank])
  const change = (i: number, c: Partial<Line>) => set(list.map((x, j) => (j === i ? { ...x, ...c } : x)))
  const send = (items: Line[]) => act.run(async () => { await api('/team/hardware', 'PUT', { items: items.map((x) => ({ name: x.name, quantity: Number(x.quantity) })) }); await refresh(); setEdit(false) })
  return (
    <section className="panel" data-section="hardware">
      <h2>Hardware</h2>
      {!h.open ? <p>Your problem statement needs hardware. Once your team qualifies Round 0, your team lead can ask for it here.</p> : <>
        <Notice>Hardware is subject to availability.</Notice>
        {h.at && !edit && <>
          <p>Asked for on {when(h.at)}:</p>
          <ul className="plain">{h.items.map((x) => <li key={x.name}>{x.name}: {x.quantity}</li>)}</ul>
          {lead && <Button quiet onClick={() => setEdit(true)}>Change the list</Button>}
        </>}
        {!lead && !h.at && <p className="dim">Your team lead can ask for the hardware your team needs.</p>}
        {lead && edit && <form onSubmit={(e: FormEvent) => { e.preventDefault(); send(list) }}>
          {list.map((x, i) => <div className="filters" key={i}>
            <label>Product name<input name={`product-${i}`} required minLength={2} maxLength={80} value={x.name} onChange={(e) => change(i, { name: e.target.value.toUpperCase() })} placeholder="ARDUINO UNO" autoComplete="off" autoCapitalize="characters" /></label>
            <label>Quantity<input name={`quantity-${i}`} type="number" inputMode="numeric" required min={1} max={999} step={1} value={x.quantity} onChange={(e) => change(i, { quantity: e.target.value })} /></label>
            {list.length > 1 && <Button quiet onClick={() => set(list.filter((_, j) => j !== i))} aria-label={`Remove product ${i + 1}`}>Remove</Button>}
          </div>)}
          {list.length < 30 && <p><Button quiet onClick={() => set([...list, blank])}>Add another product</Button></p>}
          <Button type="submit" busy={act.busy}>{h.at ? 'Save the list' : 'Send the list'}</Button>
          {h.at && <> <Button quiet busy={act.busy} onClick={() => send([])}>Take the request back</Button> <Button quiet onClick={() => { setEdit(false); set(h.items.map((x) => ({ name: x.name, quantity: String(x.quantity) }))) }}>Cancel</Button></>}
        </form>}
        {act.error && <Notice kind="error">{act.details[0] && `${act.details[0]}: `}{act.error}</Notice>}
      </>}
    </section>
  )
}
