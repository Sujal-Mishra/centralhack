import { useState } from 'react'
import { send, useAction } from '../api'
import { Button, Notice } from '../ui'
import { fresh } from './admin'

type Line = { row: number; track: string; code: string; title: string; published: boolean; hardware: boolean; what: 'new' | 'changed' | 'same'; moved: boolean; wrong: string[] }
type Plan = { tracks: { id: string; name: string; published: boolean }[]; statements: Line[] }

const PATH = '/admin/statements/sheet', count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`
const says = (x: Line) => (x.what === 'same' ? 'No change' : `${x.what === 'new' ? 'New' : x.moved ? 'Moves to this track and gets a new code' : 'Changed'}, ${x.published ? 'shown' : 'draft'}${x.hardware ? ', requires hardware' : ''}`)

/** Problem statements and their tracks from an Excel file: what would change is shown first, and saved only on a second press. */
export function Sheet({ any }: { any: boolean }) {
  const act = useAction(), [file, setFile] = useState<File>(), [plan, setPlan] = useState<Plan>(), [done, setDone] = useState('')
  const clear = () => { setFile(undefined); setPlan(undefined) }
  // A copy is kept, so what is saved is what was checked even if the file is edited meanwhile.
  const check = (picked?: File) => { clear(); setDone(''); if (picked) act.run(async () => { const f = new File([await picked.arrayBuffer()], picked.name); setPlan(await send<Plan>(PATH, f)); setFile(f) }) }
  const wrong = plan?.statements.filter((x) => x.wrong.length) ?? [], made = plan?.tracks.filter((t) => !t.id) ?? [], edited = plan?.tracks.filter((t) => t.id) ?? []
  const added = plan?.statements.filter((x) => x.what === 'new').length ?? 0, changed = plan?.statements.filter((x) => x.what === 'changed').length ?? 0
  const words = [made.length && count(made.length, 'new track'), edited.length && `${count(edited.length, 'track description')} changed`, added && count(added, 'new problem statement'), changed && `${count(changed, 'problem statement')} changed`].filter(Boolean).join(', ')
  const save = () => act.run(async () => { await send(`${PATH}?save=1`, file!); await fresh(); setDone(`Saved: ${words}.`); clear() })
  return (
    <div className="sheet" data-section="sheet">
      <h3>Add many with Excel</h3>
      <p className="dim">One problem statement in each row, with its track in the first column. New tracks are made for you. Nothing is saved until you have seen the changes, and nothing is ever deleted.</p>
      <p className="send"><a className="button quiet" href={`/api${PATH}`} download>Download the template</a>{any && <> <a className="button quiet" href={`/api${PATH}?now=1`} download>Download what is here now</a></>}</p>
      <label className="file">Upload the filled-in file<span className="dim">Excel, .xlsx, up to 500 problem statements</span><input type="file" name="sheet" accept=".xlsx" disabled={act.busy} onClick={(e) => { e.currentTarget.value = '' }} onChange={(e) => check(e.target.files?.[0])} /></label>
      {act.error && <Notice kind="error">{act.error}</Notice>}
      {done && <Notice kind="good">{done}</Notice>}
      {plan && <>
        {wrong.length > 0 ? <Notice kind="error">{count(wrong.length, 'row')} {wrong.length === 1 ? 'needs' : 'need'} correcting. Correct them in the file, save it and choose it again. Nothing has been saved.</Notice>
          : <Notice>{words ? `Ready to save: ${words}.` : 'This file changes nothing.'}</Notice>}
        {made.length > 0 && <p>New tracks: {made.map((t) => `${t.name}${t.published ? '' : ' (draft)'}`).join(', ')}. If one of these is a spelling mistake, correct it in the file first.</p>}
        <div className="scroll" tabIndex={0} role="region" aria-label="What the file changes"><table>
          <thead><tr><th scope="col">Row</th><th scope="col">Track</th><th scope="col">Problem statement</th><th scope="col">Result</th></tr></thead>
          <tbody>{[...wrong, ...plan.statements.filter((x) => !x.wrong.length)].map((x) => <tr key={x.row}><td>{x.row}</td><td>{x.track}</td><td>{x.code} {x.title}</td><td className={x.wrong.length ? 'bad' : x.what === 'same' ? 'dim' : ''}>{x.wrong.length ? x.wrong.join(' ') : says(x)}</td></tr>)}</tbody>
        </table></div>
        <p className="send">{!wrong.length && words && <Button busy={act.busy} onClick={save}>Save these changes</Button>} <Button quiet onClick={clear}>Cancel</Button></p>
      </>}
    </div>
  )
}
