import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { api, refresh, upload, useAction, useGet } from '../api'
import { Button, Notice, Ready, Sure, when } from '../ui'
import { Admin } from './admin'

type Kind = 'participation' | 'winner'
type Mark = { field: string; text: string; x: number; y: number; w: number; size: number; font: string; bold: boolean; italic: boolean; underline: boolean; color: string; align: 'left' | 'center' | 'right' }
type Design = { kind: Kind; fields: Mark[]; background_id: string | null; released_at: string | null }

const FIELDS: [string, string, string][] = [['name', 'Name', 'Participant Name'], ['reg_no', 'Registration number', '24BCE1234'], ['team', 'Team name', 'TEAM NAME'], ['track', 'Track', 'Track name'], ['statement', 'Problem statement', 'Problem statement'], ['title', 'Award title', 'Winner'], ['rank', 'Rank', '1'], ['text', 'Your own text', '']]
const FONTS = [['playfair', 'Playfair Display'], ['montserrat', 'Montserrat'], ['lora', 'Lora'], ['archivo', 'Archivo'], ['greatvibes', 'Great Vibes']]
const sample = (m: Mark) => (m.field === 'text' ? m.text || 'Your own text' : FIELDS.find((f) => f[0] === m.field)![2])
const face = (m: Mark) => `${m.font}-r${m.font === 'greatvibes' ? '' : (m.bold ? 'b' : '') + (m.italic ? 'i' : '')}`
const round = (n: number) => Math.round(n * 10) / 10, clamp = (n: number, a: number, b: number) => round(Math.min(b, Math.max(a, n)))

export function Certificates() {
  const q = useGet<Design[]>('/admin/certificates'), [kind, setKind] = useState<Kind>('participation'), d = q.data?.find((x) => x.kind === kind)
  return (
    <Admin title="Certificates">
      <div className="chooser" role="group" aria-label="Certificate">{(['participation', 'winner'] as const).map((k) => <button key={k} type="button" aria-pressed={k === kind} onClick={() => setKind(k)}>{k === 'winner' ? 'Winners' : 'Participation'}</button>)}</div>
      <p>{kind === 'winner' ? 'For the teams on the released list of winners. They get this as well as the participation certificate.' : 'For everyone in a team that qualified in Round 0, winners included. You can release it early: each person then gets theirs as soon as the Round 0 results are published.'} Drag a field to move it. Drag its corner to resize it, or its side to change how wide it may get. A long name shrinks to fit that width.</p>
      <Ready q={q} />
      <Download key={kind} kind={kind} />
      {d && <Editor key={kind + JSON.stringify([d.fields, d.background_id])} d={d} />}
    </Admin>
  )
}

const PACK = 200 // people in one download, as in backend/certificates.go

/** Everyone who has earned this certificate: all in one PDF, a ZIP with a PDF for each, or one at a time. */
function Download({ kind }: { kind: Kind }) {
  const base = `/admin/certificates/${kind}`, q = useGet<{ id: string; name: string; team: string }[]>(`${base}/people`), [find, setFind] = useState('')
  const people = q.data ?? [], words = find.trim().toLowerCase(), shown = people.filter((p) => `${p.name} ${p.team}`.toLowerCase().includes(words))
  const parts = Array.from({ length: Math.ceil(people.length / PACK) }, (_, i) => i + 1)
  const label = (what: string, n: number) => (parts.length === 1 ? what : `${what}, ${(n - 1) * PACK + 1} to ${Math.min(n * PACK, people.length)}`)
  return (
    <section className="panel" data-section="download">
      <h2>Download certificates</h2>
      <Ready q={q} />
      {q.data && (people.length === 0 ? <p className="dim">{kind === 'winner' ? 'People appear here once the winners are saved.' : 'People appear here once teams have qualified in Round 0.'}</p> : <>
        <p>{people.length} {people.length === 1 ? 'certificate' : 'certificates'}, made with the saved design. You can download them before you release them.</p>
        {parts.map((n) => <p className="send" key={n}><a className="button" href={`/api${base}/download/merged?part=${n}`} download>{label('One merged PDF', n)}</a> <a className="button" href={`/api${base}/download/zip?part=${n}`} download>{label('ZIP of separate PDFs', n)}</a></p>)}
        <label>Find one person<input type="search" value={find} onChange={(e) => setFind(e.target.value)} placeholder="Name or team" /></label>
        {words && <ul className="holders">{shown.slice(0, 20).map((p) => <li key={p.id}><span><strong>{p.name}</strong> {p.team}</span><a href={`/api${base}/people/${p.id}`} download>Download PDF</a></li>)}</ul>}
        {words && shown.length !== Math.min(shown.length, 20) && <p className="dim">Showing 20 of {shown.length}. Type more to narrow it down.</p>}
        {words && shown.length === 0 && <p className="dim">Nobody matches.</p>}
      </>)}
    </section>
  )
}

/** Loads the same font files the PDFs are made with. */
const asked = new Map<string, Promise<unknown>>()
function useFonts(names: string[]) {
  const [, redraw] = useState(0), all = [...new Set(names)].sort().join()
  useEffect(() => {
    for (const n of all.split(',')) {
      if (!asked.has(n)) asked.set(n, new FontFace(`c-${n}`, `url(/api/admin/fonts/${n})`).load().then((f) => document.fonts.add(f)).catch(() => asked.delete(n)))
      asked.get(n)!.then(() => redraw((x) => x + 1))
    }
  }, [all])
}
const pen = document.createElement('canvas').getContext('2d')!

/** Turns the first page of a PDF into a picture, here in the browser. */
async function firstPage(file: File): Promise<Blob> {
  const pdf = await import('pdfjs-dist'), worker = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default
  pdf.GlobalWorkerOptions.workerSrc = worker
  const doc = await pdf.getDocument({ data: await file.arrayBuffer() }).promise, page = await doc.getPage(1), one = page.getViewport({ scale: 1 })
  const viewport = page.getViewport({ scale: 2600 / Math.max(one.width, one.height) }), canvas = document.createElement('canvas')
  canvas.width = Math.round(viewport.width); canvas.height = Math.round(viewport.height)
  await page.render({ canvas, viewport }).promise
  return new Promise((done, no) => canvas.toBlob((b) => (b ? done(b) : no(new Error('The PDF could not be read.'))), 'image/jpeg', 0.95))
}

function Editor({ d }: { d: Design }) {
  const act = useAction(), [fields, set] = useState(d.fields), [back, setBack] = useState(d.background_id), [src, setSrc] = useState(`/api/admin/certificates/${d.kind}/background?${d.background_id ?? 'own'}`), [at, setAt] = useState(0), [shape, setShape] = useState(297 / 210)
  const box = useRef<HTMLDivElement>(null), grip = useRef<{ i: number; how: 'move' | 'size' | 'wide'; x: number; y: number; was: Mark } | null>(null), m = fields[at]
  useFonts(fields.map(face))
  const change = (i: number, c: Partial<Mark>) => set((l) => l.map((x, j) => (j === i ? { ...x, ...c } : x)))
  const same = JSON.stringify([fields, back]) === JSON.stringify([d.fields, d.background_id])

  const down = (i: number, how: 'move' | 'size' | 'wide') => (e: PointerEvent) => { e.stopPropagation(); setAt(i); grip.current = { i, how, x: e.clientX, y: e.clientY, was: fields[i] }; (e.currentTarget as Element).setPointerCapture(e.pointerId) }
  const drag = (e: PointerEvent) => {
    const g = grip.current, r = box.current?.getBoundingClientRect()
    if (!g || !r) return
    const dx = ((e.clientX - g.x) / r.width) * 100, dy = ((e.clientY - g.y) / r.height) * 100
    if (g.how === 'move') change(g.i, { x: clamp(g.was.x + dx, 0, 100), y: clamp(g.was.y + dy, 0, 100) })
    else if (g.how === 'wide') change(g.i, { w: clamp(g.was.w + dx * 2, 2, 100) })
    else change(g.i, { size: clamp(g.was.size + dy * 1.5, 1, 30) })
  }
  const keys = (i: number) => (e: KeyboardEvent) => {
    const step = e.shiftKey ? 2 : 0.2, f = fields[i], to = { ArrowLeft: { x: f.x - step }, ArrowRight: { x: f.x + step }, ArrowUp: { y: f.y - step }, ArrowDown: { y: f.y + step } }[e.key] as { x?: number; y?: number } | undefined
    if (to) { e.preventDefault(); change(i, { x: clamp(to.x ?? f.x, 0, 100), y: clamp(to.y ?? f.y, 0, 100) }) }
  }
  const background = (file?: File) => file && act.run(async () => {
    const pdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name), b = pdf ? await firstPage(file) : file, id = await upload(b, pdf ? file.name.replace(/pdf$/i, 'jpg') : file.name)
    setBack(id); setSrc(await new Promise<string>((done) => { const r = new FileReader(); r.onload = () => done(r.result as string); r.readAsDataURL(b) }))
  })
  const save = () => act.run(async () => { await api(`/admin/certificates/${d.kind}`, 'PUT', { background_id: back, fields }); await refresh() })
  const add = (field: string) => { set([...fields, { field, text: '', x: 50, y: 50, w: 50, size: 4, font: 'montserrat', bold: false, italic: false, underline: false, color: '#141a26', align: 'center' }]); setAt(fields.length) }

  return (
    <div className="designer">
      <div>
        <div className="paper" ref={box} style={{ aspectRatio: shape }} onPointerMove={drag} onPointerUp={() => { grip.current = null }} onPointerCancel={() => { grip.current = null }}>
          <img src={src} alt="" draggable={false} onLoad={(e) => setShape(e.currentTarget.naturalWidth / e.currentTarget.naturalHeight)} />
          {fields.map((f, i) => {
            const text = sample(f), family = `c-${face(f)}`
            pen.font = `100px "${family}"`
            const natural = ((pen.measureText(text).width / 100) * f.size) / shape, size = f.size * Math.min(1, f.w / (natural || 1)) // shrinks as the PDF does
            return (
              <div key={i} role="button" tabIndex={0} aria-label={`${text}. Arrow keys move it.`} aria-pressed={i === at} className={i === at ? 'mark on' : 'mark'} onPointerDown={down(i, 'move')} onFocus={() => setAt(i)} onKeyDown={keys(i)}
                style={{ left: `${f.x}%`, top: `${f.y}%`, width: `${f.w}%`, fontSize: `${size}cqh`, fontFamily: `"${family}"`, color: f.color, textAlign: f.align, textDecoration: f.underline ? 'underline' : 'none' }}>
                {text}{i === at && <><i className="wide" onPointerDown={down(i, 'wide')} /><i className="size" onPointerDown={down(i, 'size')} /></>}
              </div>
            )
          })}
        </div>
        <div className="filters"><label className="file">Background<span className="dim">A picture or a PDF, up to 15 MB (about 4.5 MB on Vercel)</span><input type="file" accept="image/png,image/jpeg,application/pdf" disabled={act.busy} onClick={(e) => { e.currentTarget.value = '' }} onChange={(e) => background(e.target.files?.[0])} /></label>
          {back && <Button quiet onClick={() => { setBack(null); setSrc(`/api/admin/certificates/${d.kind}/background?own`); if (d.background_id) act.run(async () => { await api(`/admin/certificates/${d.kind}`, 'PUT', { background_id: null, fields }); await refresh() }) }}>Use the built-in design</Button>}</div>
      </div>
      <div className="panel">
        <label>Add a field<select value="" onChange={(e) => e.target.value && add(e.target.value)}><option value="">Choose one</option>{FIELDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
        <label>Selected field<select value={at} onChange={(e) => setAt(Number(e.target.value))}>{fields.map((f, i) => <option key={i} value={i}>{i + 1}. {f.field === 'text' ? sample(f).slice(0, 30) : FIELDS.find((x) => x[0] === f.field)![1]}</option>)}</select></label>
        {m && <>
          {m.field === 'text' && <label>Text<input maxLength={200} value={m.text} onChange={(e) => change(at, { text: e.target.value })} /></label>}
          <label>Font<select value={m.font} onChange={(e) => change(at, { font: e.target.value })}>{FONTS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
          <div className="choices">{([['bold', 'Bold'], ['italic', 'Slanted'], ['underline', 'Underlined']] as const).map(([k, l]) => <label key={k}><input type="checkbox" disabled={m.font === 'greatvibes' && k !== 'underline'} checked={m[k]} onChange={(e) => change(at, { [k]: e.target.checked })} />{l}</label>)}</div>
          <div className="pair small">
            <label>Size<input type="number" min={1} max={30} step={0.1} value={m.size} onChange={(e) => change(at, { size: clamp(e.target.valueAsNumber || 1, 1, 30) })} /></label>
            <label>Width<input type="number" min={2} max={100} step={0.5} value={m.w} onChange={(e) => change(at, { w: clamp(e.target.valueAsNumber || 2, 2, 100) })} /></label>
            <label>Colour<input type="color" value={m.color} onChange={(e) => change(at, { color: e.target.value })} /></label>
            <label>Align<select value={m.align} onChange={(e) => change(at, { align: e.target.value as Mark['align'] })}><option value="left">Left</option><option value="center">Centre</option><option value="right">Right</option></select></label>
          </div>
          {fields.length > 1 && <Button quiet onClick={() => { set(fields.filter((_, j) => j !== at)); setAt(Math.max(0, at - 1)) }}>Remove this field</Button>}
        </>}
        <hr />
        <Button busy={act.busy} disabled={same} onClick={save}>Save the design</Button>
        {same && <p><a href={`/api/admin/certificates/${d.kind}/sample`} download>Download a sample PDF</a></p>}
        {act.error && <Notice kind="error">{act.error}</Notice>}
        <h2>Release</h2>
        <p>{d.released_at ? `Released on ${when(d.released_at)}. People can download theirs from their dashboard.` : 'Not released. Nobody can download these yet.'}</p>
        <Sure label={d.released_at ? 'Hide the certificates' : 'Release the certificates'} ask={d.released_at ? 'Hide them? They stop downloading at once.' : `Release the saved design?${same ? '' : ' Your unsaved changes are not included.'}`} yes={d.released_at ? 'Hide them' : 'Release now'} busy={act.busy} act={() => act.run(async () => { await api(`/admin/certificates/${d.kind}/released`, 'PUT', { released: !d.released_at }); await refresh() })} />
      </div>
    </div>
  )
}
