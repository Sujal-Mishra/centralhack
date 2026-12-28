import { ASSISTANTS, DIRECTOR } from '../people'
import { Page } from '../ui'

const photos = import.meta.glob<string>('../assets/team/*.{jpg,jpeg,png,webp}', { eager: true, query: '?url', import: 'default' })
const photo = (name: string) => Object.entries(photos).find(([path]) => path.split('/').pop()!.replace(/\.\w+$/, '') === name)?.[1]

type One = typeof DIRECTOR

const initials = (name: string) => name.split(/\s+/).filter((w) => !w.endsWith('.')).slice(0, 2).map((w) => w[0]).join('')

function Card({ p, big }: { p: One; big?: boolean }) {
  const src = photo(p.photo)
  return (
    <figure className={big ? 'face big' : 'face'}>
      <div className="frame">{src ? <img src={src} alt="" loading="lazy" width={600} height={750} /> : <span aria-hidden="true">{p.name ? initials(p.name) : 'Photo'}</span>}</div>
      <figcaption><strong>{p.name || 'Name to be added'}</strong><span>{p.role}</span></figcaption>
    </figure>
  )
}

export function Organisers() {
  return (
    <Page title="Meet the team behind Yantra" wide>
      <p>Yantra Central Hack is run by the Office of Students Welfare at VIT Vellore.</p>
      <section aria-label="Director"><Card p={DIRECTOR} big /></section>
      <section><h2>Assistant Directors</h2><ul className="faces">{ASSISTANTS.map((p) => <li key={p.photo}><Card p={p} /></li>)}</ul></section>
    </Page>
  )
}
