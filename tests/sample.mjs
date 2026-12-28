// Fills the local test site with clearly marked sample content, or takes it away again.
//   node tests/sample.mjs          add it
//   node tests/sample.mjs remove   remove everything marked SAMPLE
// It signs in with the test admin, which only exists in the local test build.
const SITE = process.env.SITE ?? 'http://localhost:3300'
const signIn = await fetch(SITE + '/api/auth/test', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'admin.test@vit.ac.in', name: 'Test Admin' }) })
if (!signIn.ok) throw new Error('This is not the local test site.')
const Cookie = signIn.headers.getSetCookie()[0].split(';')[0]
const api = async (path, method = 'GET', body = {}) => {
  const r = await fetch(SITE + '/api' + path, { method, headers: { Cookie, 'Content-Type': 'application/json' }, body: method === 'GET' ? undefined : JSON.stringify(body) }), d = await r.json()
  if (!r.ok) throw new Error(`${path}: ${d.message}`)
  return d
}
const load = () => api('/admin/content'), marked = (x) => (x.name ?? x.title ?? x.question).startsWith('SAMPLE')
const old = await load()
for (const kind of ['statements', 'tracks', 'timeline', 'faq']) for (const x of old[kind].filter(marked)) await api(`/admin/content/${kind}/${x.id}`, 'DELETE')
const day = (n) => new Date(Math.floor(Date.now() / 3600e3) * 3600e3 + n * 86400e3).toISOString()
if (process.argv[2] === 'remove') {
  if (old.event.bar_text.startsWith('SAMPLE')) await api('/admin/event', 'PUT', { registration_opens_at: null, registration_closes_at: null, open_text: '', closed_text: '', bar_text: '', bar_on: false, queries: [] })
  console.log('Sample content removed.')
} else {
  await api('/admin/event', 'PUT', { registration_opens_at: day(-3), registration_closes_at: day(12), open_text: 'SAMPLE: message while registration is open.', closed_text: '', bar_text: 'SAMPLE: this line scrolls above the menu. Admins write it and switch it on or off.', bar_on: true, queries: [1, 2].map((n) => ({ name: `SAMPLE name ${n}`, phone: '00000 00000', email: 'sample@example.com' })) })
  const about = 'Sample text. The real description comes from the organisers.'
  for (let i = 1; i <= 5; i++) await api('/admin/content/tracks', 'POST', { name: `SAMPLE track ${i}`, summary: about, published: true })
  let n = 0
  for (const t of (await load()).tracks.filter(marked)) for (let i = 1; i <= 3; i++) await api('/admin/content/statements', 'POST', { track_id: t.id, title: `SAMPLE problem statement ${++n}`, body: `${about}\n\nIt can run to several paragraphs, and opens in full when the card is pressed.`, published: true })
  for (const [title, from, to] of [['registration opens', -3], ['idea submission', 2, 5], ['Round 1', 14, 15], ['Round 2', 21], ['final', 30, 31]]) await api('/admin/content/timeline', 'POST', { title: `SAMPLE ${title}`, detail: about, starts_at: day(from), ends_at: to ? day(to) : null, published: true })
  for (const q of ['who can take part?', 'how large is a team?', 'what do we submit first?']) await api('/admin/content/faq', 'POST', { question: `SAMPLE ${q}`, answer: about, published: true })
  console.log('Sample content added. Run with "remove" to take it away.')
}
await api('/auth/sign-out', 'POST')
