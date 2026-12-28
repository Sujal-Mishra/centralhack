// The made-up event for the recording. Nothing here is a real person, and it only ever goes to the local show copy.
import { execSync } from 'node:child_process'

export const SITE = process.env.SITE
if (!/^http:\/\/localhost:\d+$/.test(SITE ?? '')) throw new Error('This only runs on a local copy.')
export const at = (s) => new Date(Date.now() + s * 1000).toISOString()
export const sql = (q) => execSync(`docker exec -i yantra2027-show-db-1 sh -c 'psql -qAt -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'`, { input: q }).toString().trim()

/** Someone signed in with a test account. `raw` gives the status and the answer, also when it is refused. */
export async function person(email, name = email.split('.')[0].toUpperCase()) {
  const r = await fetch(SITE + '/api/auth/test', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, name }) })
  const Cookie = r.headers.getSetCookie()[0].split(';')[0]
  const raw = async (path, method = 'GET', body = {}) => { const x = await fetch(SITE + '/api' + path, { method, headers: { Cookie, 'Content-Type': 'application/json' }, body: method === 'GET' ? undefined : JSON.stringify(body) }), t = await x.text(); let d; try { d = JSON.parse(t) } catch { d = {} } return { status: x.status, d } }
  const ask = async (...a) => { const { status, d } = await raw(...a); if (status >= 300) throw new Error(`${a[1] ?? 'GET'} ${a[0]}: ${status} ${d.message}`); return d }
  return Object.assign(ask, { raw })
}

export const DECK = 'https://docs.google.com/spreadsheets/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms/edit', CODE = 'https://github.com/torvalds/linux'
export const words = Array(9).fill('Many people here lose hours every week to a problem that a small, cheap and reliable tool could solve for them.').join(' ')

const TRACKS = {
  Health: ['Keep medicines in stock at small clinics', 'Remind patients to finish their treatment', 'Share hospital bed availability'],
  Mobility: ['Make bus arrival times reliable', 'Find a parking place near the campus', 'Safer walking routes at night'],
  Energy: ['Cut wasted power in hostels', 'Predict solar output for a day', 'Find faults in street lights'],
  Farming: ['Warn farmers of crop disease', 'Fair prices at the local market', 'Use less water in small farms'],
}
const FIRST = 'ANIKA ROHAN MEERA VIKRAM DIVYA KARTHIK SNEHA ADITYA POOJA NIKHIL KAVYA SURESH NEHA VARUN ISHA PRANAV LAKSHMI TARUN RIYA MANOJ'.split(' '), LAST = 'RAO IYER SHAH NAIR REDDY MENON DAS PILLAI GUPTA VERMA'.split(' ')
const TEAMS = 'COMET NOVA QUASAR ZENITH ORBIT PULSAR NEBULA ECLIPSE AURORA VERTEX CIPHER MATRIX VECTOR PHOENIX TITAN FALCON MERCURY SATURN ATLAS COSMOS PIXEL QUANTUM RADAR SIGNAL TURBO ULTRA VORTEX WAVE XENON YOTTA'.split(' ').flatMap((n) => [n, `${n} TWO`])
export const JUDGES = 8

/** Tracks, statements, dates, FAQ, contacts, judges and 60 teams with 2 to 5 members. Round 0 is still closed. */
export async function people() {
  const boss = await person('admin.test@vit.ac.in', 'DEMO ADMIN')
  await boss('/admin/event', 'PUT', { registration_opens_at: at(-86400), registration_closes_at: at(5 * 86400), open_text: 'Form a team of 2 to 5, with at least one woman.', closed_text: '', bar_text: 'DEMO: every person and team here is made up. This copy runs on one computer only.', bar_on: true, queries: [{ name: 'Demo Contact', phone: '98765 43210', email: 'contact@example.com' }] })
  for (const [name] of Object.entries(TRACKS)) await boss('/admin/content/tracks', 'POST', { name, summary: `Demo track about ${name.toLowerCase()}.`, published: true })
  const { tracks } = await boss('/admin/content'); let k = 0
  for (const t of tracks) for (const [i, title] of TRACKS[t.name].entries()) await boss('/admin/content/statements', 'POST', { track_id: t.id, code: `PS-${String(++k).padStart(2, '0')}`, title, body: 'Demo text. Describe who is affected, what happens today, and build something people could use within a month.', published: true, hardware: i === 0 })
  for (const [title, from, to] of [['Registration', -86400, 5 * 86400], ['Orientation', 6 * 86400], ['Finals', 20 * 86400, 21 * 86400]]) await boss('/admin/content/timeline', 'POST', { title, detail: 'Demo date.', starts_at: at(from), ends_at: to ? at(to) : null, published: true })
  for (const [question, answer] of [['Who can take part?', 'Any VIT student with a VIT email address.'], ['How large is a team?', 'Two to five members, with at least one woman.'], ['What do we submit first?', 'A presentation on Google Drive and a description of 100 to 300 words.']]) await boss('/admin/content/faq', 'POST', { question, answer, published: true })
  for (const n of [2, 3]) await boss('/admin/people/role', 'PUT', { email: `admin${n}.test@vit.ac.in`, role: 'admin' })
  const admins = [boss, await person('admin2.test@vit.ac.in'), await person('admin3.test@vit.ac.in')]
  for (let i = 1; i <= JUDGES + 1; i++) await admins[1]('/admin/people/role', 'PUT', { email: `judge${i}.test@vit.ac.in`, role: 'judge' })
  await admins[1]('/admin/people/role', 'PUT', { email: 'hall.test@vit.ac.in', role: 'display' })
  const { statements } = await boss('/admin/content'); let n = 0
  // Changes are limited to 60 a minute for each person, so three admins share the work.
  await Promise.all(admins.map(async (a, w) => {
    for (const [i, name] of TEAMS.entries()) {
      if (i % 3 !== w) continue
      const size = name === 'ATLAS' ? 5 : 2 + (i % 4)
      const members = Array.from({ length: size }, (_, j) => { const id = i * 5 + j, first = FIRST[(id * 7 + j) % 20]; return { email: `s${id}.test@vitstudent.ac.in`, name: `${first} ${LAST[(id * 3 + i) % 10]}`, reg_no: `24${['BCE', 'BIT', 'BEC', 'BME'][i % 4]}${String(1000 + id)}`, gender: j === 0 ? 'woman' : ['man', 'woman', 'man', 'other'][j - 1], phone: `9${String(800000000 + id * 137)}` } })
      await a('/admin/teams', 'POST', { name, statement_id: statements[i % 12].id, members }); n += size
    }
  }))
  return { boss, admins, tracks, statements, teams: TEAMS.length, students: n }
}

/** What the teams sent for Round 0: most match the template, 4 do not, 2 are still being checked, and 5 sent nothing. */
export function submissions() {
  sql(`with t as (select x.id, x.lead_id, row_number() over (order by x.created_at, x.name) i from app.teams x where x.deleted_at is null and x.name not in ('ATLAS', 'NIGHT OWLS'))
    insert into app.submissions (team_id, round_n, description, links, by_id, at, deck, problems)
    select id, 0, '${words}', jsonb_build_object('ppt', '${DECK}'), lead_id, now() - i * interval '3 minutes', case when i % 14 = 0 then 'wrong' else 'followed' end, case when i % 14 = 0 then '["The slide \\"Feasibility and risks\\" is missing.", "The slide \\"References\\" is empty."]'::jsonb end
    from t where i > 6 on conflict do nothing;
    with t as (select x.id, x.lead_id, row_number() over (order by x.created_at, x.name) i from app.teams x where x.deleted_at is null and x.name not in ('ATLAS', 'NIGHT OWLS'))
    insert into app.waiting (round_n, team_id, description, links, by_id, at, tried_at) select 0, id, '${words}', jsonb_build_object('ppt', '${DECK}'), lead_id, now(), now() + interval '3 hours' from t where i <= 2;
    update app.teams set locked_at = now() where locked_at is null and (id in (select team_id from app.submissions) or id in (select team_id from app.waiting));`)
}

/** Every mark a judge still has to give, at a believable level. */
export async function marks(judge, criteria, skip = 0) {
  const v = await judge('/judge')
  for (const [k, t] of (v.teams ?? []).slice(0, skip ? -skip : undefined).entries()) if (!t.mine?.frozen && !t.mine?.saved) await judge('/judge/score', 'PUT', { team: t.id, marks: Object.fromEntries(criteria.map((c, q) => [c.key, Math.round(c.max * (0.94 - ((k * 7 + q * 3 + t.name.length * 5) % 17) * 0.025) * 2) / 2])), comment: 'Demo marks', save: true })
}
