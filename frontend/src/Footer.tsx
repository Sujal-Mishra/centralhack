import { Link } from 'react-router'
import { useContent } from './api'
import { Vit } from './ui'

/** The people to ask are set by admins, under Site content. The Director and Assistant Directors, with photos, are in people.ts. */
export function Footer() {
  const list = useContent().data?.event.queries ?? []
  return (
    <footer>
      <Vit />
      <div>
        <section><h2>Organising team</h2><Link to="/team">Meet the team behind Yantra</Link></section>
        {list.length > 0 && <section><h2>Queries</h2>
          <ul>{list.map((p, i) => <li key={i}>
            <strong>{p.name}</strong>
            {p.phone && <a href={`tel:${p.phone.replace(/[^+0-9]/g, '')}`}>{p.phone}</a>}
            {p.email && <a href={`mailto:${p.email}`}>{p.email}</a>}
          </li>)}</ul>
        </section>}
      </div>
      <p className="line">Yantra Central Hack 2027, VIT Vellore.</p>
    </footer>
  )
}
