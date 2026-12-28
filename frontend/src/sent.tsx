import { useEffect, useRef, type ReactNode } from 'react'
import type { Field } from './api'
import { Button } from './ui'

/** Google's own page for showing a file inside another page. */
const preview = (link: string) => { const folder = link.match(/^https:\/\/drive\.google\.com\/drive\/(?:u\/\d+\/)?folders\/([\w-]+)/); if (folder) return `https://drive.google.com/embeddedfolderview?id=${folder[1]}#list`; const m = link.match(/^https:\/\/(docs\.google\.com\/(?:presentation|document|spreadsheets)|drive\.google\.com\/file)\/d\/([\w-]+)/); return m && `https://${m[1]}/d/${m[2]}/preview` }

/** What a team sent, over the page. Closing it leaves the page where it was. */
export function Sent({ team, about, fields, links, tools, top, close, children }: { team: string; about: string; fields: Field[]; links: Record<string, string>; tools?: ReactNode; top?: ReactNode; close: () => void; children: ReactNode }) {
  const box = useRef<HTMLDialogElement>(null), given = fields.filter((f) => links[f.key]), show = given.map((f) => preview(links[f.key])).find(Boolean)
  useEffect(() => { const y = scrollY; box.current?.showModal(); return () => scrollTo({ top: y, behavior: 'instant' }) }, [])
  return (
    <dialog ref={box} className="sent" onClose={close} onClick={(e) => { if (e.target === box.current) box.current.close() }} aria-labelledby="sent">
      <div>
        <header>
          <div><h2 id="sent">{team}</h2><p className="dim">{about}</p></div>
          {tools}
          <Button quiet onClick={() => box.current?.close()}>Close</Button>
        </header>
        {top}
        <div className="look">
          {show ? <iframe key={show} src={show} title={`Presentation of ${team}`} sandbox="allow-scripts allow-same-origin allow-popups" referrerPolicy="no-referrer" /> : <p className="dim">{given.length ? "These links can't be shown here. Open them in a new tab." : 'No links were sent.'}</p>}
          <div>
            {given.length > 0 && <><h3>Links</h3><ul className="links">{given.map((f) => <li key={f.key}><a href={links[f.key]} target="_blank" rel="noreferrer">{f.label}</a></li>)}</ul></>}
            {children}
          </div>
        </div>
      </div>
    </dialog>
  )
}
