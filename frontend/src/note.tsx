import { useEffect, useRef, useState } from 'react'
import { Button } from './ui'

// A formatted note is kept as lines of text with marks on them, never as HTML.
type Size = 's' | 'l' | 'x'
type Piece = { t: string; b?: true; u?: true; z?: Size }
export type Note = { li?: true; s: Piece[] }[]

/** Neighbouring list lines belong to one list. */
const groups = (note: Note) => note.reduce<Note[]>((all, line) => { const last = all.at(-1); if (line.li && last?.[0].li) last.push(line); else all.push([line]); return all }, [])

export function NoteView({ note }: { note: Note }) {
  const words = (s: Piece[]) => s.map((p, i) => { let e = <>{p.t}</>; if (p.u) e = <u>{e}</u>; if (p.b) e = <strong>{e}</strong>; return <span key={i} className={p.z && `size-${p.z}`}>{e}</span> })
  return <div className="note">{groups(note).map((g, i) => (g[0].li ? <ul key={i}>{g.map((l, j) => <li key={j}>{words(l.s)}</li>)}</ul> : <p key={i}>{g[0].s.length ? words(g[0].s) : <br />}</p>))}</div>
}

// The browser's own editing marks sizes 1 to 7 on <font>.
const FONT: Record<Size, string> = { s: '2', l: '5', x: '6' }, SIZE: Record<string, Size | undefined> = { 2: 's', 5: 'l', 6: 'x' }

function fill(box: HTMLElement, note: Note) {
  const line = (s: Piece[], into: HTMLElement) => {
    for (const p of s) {
      let at: HTMLElement = into
      const wrap = (tag: string) => { const e = document.createElement(tag); at.append(e); at = e; return e }
      if (p.z) wrap('font').setAttribute('size', FONT[p.z]); if (p.b) wrap('b'); if (p.u) wrap('u')
      at.append(p.t)
    }
    if (!s.length) into.append(document.createElement('br'))
  }
  box.replaceChildren(...groups(note).map((g) => { const e = document.createElement(g[0].li ? 'ul' : 'div'); if (g[0].li) for (const l of g) { const i = document.createElement('li'); line(l.s, i); e.append(i) } else line(g[0].s, e); return e }))
}

/** Reads the editor back. Anything it does not know is kept as plain text. */
function read(box: HTMLElement): Note {
  const out: Note = []
  let now: Note[number] | null = null
  const end = () => { if (now) out.push(now); now = null }
  const walk = (node: Node, m: Omit<Piece, 't'>, li: boolean) => {
    if (node instanceof Text) {
      const t = node.data.replace(/[\n\r\t\u00a0]/g, ' ').replace(/\u200b/g, '')
      if (!t) return
      now ??= li ? { li: true, s: [] } : { s: [] }
      const last = now.s.at(-1)
      if (last && last.b === m.b && last.u === m.u && last.z === m.z) last.t += t; else now.s.push({ t, ...m })
    } else if (node instanceof HTMLElement) {
      const tag = node.tagName
      if (tag === 'BR') { if (now) end(); else if (!li) out.push({ s: [] }); return }
      const block = ['DIV', 'P', 'LI', 'UL', 'OL'].includes(tag), next = { ...m }
      if (tag === 'B' || tag === 'STRONG') next.b = true
      if (tag === 'U') next.u = true
      if (tag === 'FONT' && node.getAttribute('size')) { const z = SIZE[node.getAttribute('size')!]; if (z) next.z = z; else delete next.z }
      if (block) end()
      node.childNodes.forEach((c) => walk(c, next, li || tag === 'LI'))
      if (block) end()
    }
  }
  box.childNodes.forEach((c) => walk(c, {}, false)); end()
  while (out.length && !out.at(-1)!.s.some((p) => p.t.trim())) out.pop()
  return out
}

/** A small editor: bold, underline, bullet points and four sizes. Pasted text comes in plain. */
export function NoteEditor({ value, label, busy, save }: { value: Note | null; label: string; busy: boolean; save: (note: Note | null) => void }) {
  const box = useRef<HTMLDivElement>(null), [on, setOn] = useState<Record<string, boolean>>({}), [length, setLength] = useState(0)
  const measure = () => setLength(box.current!.innerText.trim().length)
  useEffect(() => {
    fill(box.current!, value ?? []); measure()
    document.execCommand('defaultParagraphSeparator', false, 'div')
    const look = () => { if (box.current?.contains(getSelection()?.anchorNode ?? null)) setOn(Object.fromEntries(['bold', 'underline', 'insertUnorderedList'].map((c) => [c, document.queryCommandState(c)]))) }
    document.addEventListener('selectionchange', look)
    return () => document.removeEventListener('selectionchange', look)
  }, [value])
  const run = (command: string, arg?: string) => { box.current!.focus(); document.execCommand('styleWithCSS', false, 'false'); document.execCommand(command, false, arg); measure() }
  const tool = (name: string, command: string, arg?: string) => <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => run(command, arg)} aria-pressed={arg ? undefined : !!on[command]}>{name}</button>
  return <>
    <div className="chooser tools" role="group" aria-label="Formatting">
      {tool('Bold', 'bold')}{tool('Underline', 'underline')}{tool('Bullet points', 'insertUnorderedList')}
      {tool('Small', 'fontSize', FONT.s)}{tool('Normal', 'fontSize', '3')}{tool('Large', 'fontSize', FONT.l)}{tool('Extra large', 'fontSize', FONT.x)}
    </div>
    <div ref={box} className="note editor" contentEditable suppressContentEditableWarning role="textbox" aria-multiline="true" aria-label={label} onInput={measure}
      onPaste={(e) => { e.preventDefault(); document.execCommand('insertText', false, e.clipboardData.getData('text/plain')) }} onDrop={(e) => e.preventDefault()} />
    <p className={length > 5000 ? 'bad' : 'dim'}>{length} of 5,000 characters</p>
    <Button busy={busy} disabled={length > 5000} onClick={() => { const n = read(box.current!); save(n.length ? n : null) }}>Save the note</Button>
  </>
}
