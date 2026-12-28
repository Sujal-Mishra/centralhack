// Shows every feature on a local copy full of made-up data, working and refusing, and takes the pictures for the video.
// Run it with tests/show.sh.
import { randomBytes } from 'node:crypto'
import { appendFileSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { browser, OUT, SITE, sleep } from '../chrome.mjs'
import { at, CODE, DECK, JUDGES, marks, people, person, sql, submissions, words } from './seed.mjs'

const PACE = Number(process.env.PACE ?? 1), results = [], home = dirname(OUT)

// ---- the recorder: pictures of whichever browser is on show, and a clock that stops while data is being filled in
const rec = { on: false, b: null, t: 0, from: 0, n: 0, seen: 0, last: '', cap: ['step', '', '', ''] }
const clock = () => rec.t + (rec.on ? (performance.now() - rec.from) / 1000 : 0)
const line = (file, cap = rec.cap, t = clock()) => appendFileSync(join(OUT, 'frames.tsv'), [t.toFixed(3), file, ...cap].join('\t') + '\n')
const grab = async () => {
  const b = rec.b, cap = rec.cap, s = await Promise.race([b.send('Page.captureScreenshot', { format: 'jpeg', quality: 86, captureBeyondViewport: false }), sleep(900).then(() => ({}))]) // a page that is just loading can leave one unanswered
  if (!s.data || b !== rec.b || !rec.on || cap !== rec.cap) return
  rec.seen++
  const key = s.data + cap.join('|'); if (key === rec.last) return
  rec.last = key; const file = `${String(++rec.n).padStart(6, '0')}.jpg`; writeFileSync(join(OUT, file), Buffer.from(s.data, 'base64')); line(file, cap)
}
// Waits until the page as it is now has been taken
const taken = async () => { const n = rec.seen; for (let i = 0; i < 160 && rec.seen < n + 2; i++) await sleep(50); if (rec.seen < n + 2) console.log('FAIL  no picture of', rec.cap[2]); return rec.seen >= n + 2 }
let over = false; const loop = (async () => { while (!over) { if (rec.on && rec.b) await grab().catch(() => {}); await sleep(35) } })()
const play = (b) => { rec.b = b; if (!rec.on) { rec.from = performance.now(); rec.on = true } }
const pause = () => { if (rec.on) { rec.t = clock(); rec.on = false } }
const hold = (s) => sleep(s * 1000 * PACE)

const make = async (name, w, h, mobile) => {
  const b = await browser(name, w, h, mobile)
  await b.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: mobile ? 1.35 : 1.25, mobile })
  // A pointer, so it is clear what is pressed, and a frame round the answer.
  await b.send('Page.addScriptToEvaluateOnNewDocument', { source: `window.__point = (x, y) => { let d = document.getElementById('__p'); if (!d) { d = document.createElement('div'); d.id = '__p'; Object.assign(d.style, { position: 'fixed', zIndex: 2147483647, width: '26px', height: '26px', borderRadius: '50%', border: '3px solid #fff', background: 'rgba(40,110,255,.75)', boxShadow: '0 0 0 2px #06122a', pointerEvents: 'none', transition: 'left .35s, top .35s, transform .15s', left: innerWidth / 2 + 'px', top: innerHeight / 2 + 'px' }) } const box = [...document.querySelectorAll('dialog[open]')].at(-1) ?? document.body; if (d.parentNode !== box) box.append(d); requestAnimationFrame(() => { d.style.left = x - 13 + 'px'; d.style.top = y - 13 + 'px' }) }` })
  const plain = b.run; b.run = (...a) => Promise.race([plain(...a), sleep(20000).then(() => { throw new Error('the page did not answer for 20 seconds') })])
  const point = async (f, ...a) => {
    const p = await b.run(`(...a) => { const e = (${f})(...a); if (!e) return null; const r0 = e.getBoundingClientRect(); if (r0.top < 110 || r0.bottom > innerHeight - 20) e.scrollIntoView({ block: 'center', behavior: 'instant' }); const r = e.getBoundingClientRect(); __point(r.x + Math.min(r.width / 2, 120), r.y + r.height / 2); return true }`, ...a)
    if (!p) throw new Error('nothing to press: ' + JSON.stringify(a)); await sleep(430 * PACE)
    await b.run(`(...a) => { const e = (${f})(...a); if (!e) throw new Error('it went away'); const p = document.getElementById('__p'); if (p) { p.style.transform = 'scale(.6)'; setTimeout(() => { p.style.transform = '' }, 150) } e.click() }`, ...a); await sleep(160 * PACE)
  }
  const pick = (label, scope) => [...document.querySelectorAll(`${scope} button, ${scope} a, ${scope} label, ${scope} summary`)].find((x) => (x.innerText.trim() === label || x.getAttribute('aria-label') === label) && x.offsetParent)
  return Object.assign(b, {
    press: (label, scope = 'body') => point(String(pick), label, scope), tapOn: (sel) => point(String((s) => document.querySelector(s)), sel),
    put: async (sel, v) => { await b.run((s) => { const e = document.querySelector(s); if (!e) throw new Error('no field: ' + s); const r = e.getBoundingClientRect(); if (r.top < 110 || r.bottom > innerHeight - 20) e.scrollIntoView({ block: 'center', behavior: 'instant' }); const q = e.getBoundingClientRect(); __point(q.x + Math.min(q.width / 2, 120), q.y + q.height / 2) }, sel); await sleep(240 * PACE); await b.type(sel, v); await sleep(120 * PACE) },
    // Waits for the words, brings them into view and puts a frame round them.
    find: async (t, kind = 'ok', secs = 12) => { if (!(await b.see(t, secs))) return false; await b.run((t, c) => { let e = document.querySelector('dialog[open]') ?? document.body; if (!e.innerText.includes(t)) e = document.body; for (let more = true; more;) { more = false; for (const x of e.children) if (x.id !== '__p' && x.innerText?.includes(t)) { e = x; more = true; break } } const n = e.closest('.notice, .chip, tr') ?? e; n.scrollIntoView({ block: 'center', behavior: 'instant' }); n.style.outline = `4px solid ${c}`; n.style.outlineOffset = '4px'; setTimeout(() => { n.style.outline = ''; n.style.outlineOffset = '' }, 6000) }, t, kind === 'no' ? '#f2736b' : '#3aa76d'); return true },
    top: (y = 0) => b.run((y) => { scrollTo({ top: y, behavior: 'smooth' }) }, y), slide: async (px, n = 1) => { for (let i = 0; i < n; i++) { await b.run((y) => { scrollBy({ top: y, behavior: 'smooth' }) }, px); await hold(1.1) } },
    option: async (sel, text) => { const v = await b.run((s, t) => [...document.querySelector(s).options].find((o) => o.text.includes(t))?.value, sel, text); if (!v) throw new Error('no option ' + text); await b.put(sel, v) },
  })
}
const say = (kind, who, title, sub = '') => { rec.cap = [kind, who, title, sub] }
// One case: what is done, and the words that prove the answer. A case that does not come out as expected is reported, never hidden.
let part = '', moved = ''
const css = 'body{margin:0;padding:36px 48px;background:#070b16;color:#e8edf6;font:17px/1.4 system-ui}h1{font-size:32px;margin:0 0 6px}p{color:#aab4c6;margin:0 0 20px}table{border-collapse:collapse;width:100%}th{text-align:left;color:#aab4c6;font-weight:500}td,th{padding:9px 14px;border-bottom:1px solid #1c2740;vertical-align:top}.no{color:#ff9d96;font-weight:600}.ok{color:#8fe0b4;font-weight:600}.bad{color:#ffd36b;font-weight:700}h2{margin:30px 0 8px;font-size:21px}.card{height:640px;display:flex;flex-direction:column;justify-content:center;text-align:center}.card h1{font-size:64px}.card p{font-size:26px}'
const page = async (html) => { const f = await card.send('Page.getFrameTree'); await card.send('Page.setDocumentContent', { frameId: f.frameTree.frame.id, html }); await sleep(150) }
let number = 0
const chapter = async (title, sub) => { pause(); part = title; await page(`<style>${css}</style><div class="card"><p>${++number}</p><h1>${title}</h1><p>${sub}</p></div>`); say('step', '', title, sub); play(card); await taken(); await hold(2); pause() }
const show = async (kind, b, who, title, sub, act, proof) => {
  say(kind, who, title, sub); play(b); let ok = false, why = ''
  try { await act(); ok = proof === undefined ? true : typeof proof === 'string' ? await b.find(proof, kind) : !!(await proof()); if (!ok) why = `did not see: ${proof}` } catch (e) { why = e.message.split('\n')[0] }
  if (!(await taken())) { ok = false; why = 'it was not recorded' }
  results.push({ part, kind, who, title, sub, ok, how: 'On screen' }); console.log(ok ? 'ok   ' : 'FAIL ', kind, title, ok ? '' : why)
  if (!ok) { const s = await Promise.race([b.send('Page.captureScreenshot', { format: 'jpeg', quality: 60 }), sleep(3000).then(() => ({}))]); if (s.data) writeFileSync(join(home, `fail-${results.length}.jpg`), Buffer.from(s.data, 'base64')) }
  await hold(kind === 'no' ? 2.6 : 2.0)
}

const pass = 'demo ' + randomBytes(6).toString('hex'), W = 1536, H = 790
const [guest, lead, mate, admin, judge, hall, phone, card] = await Promise.all([['guest', W, H], ['lead', W, H], ['mate', W, H], ['admin', W, H], ['judge', W, H], ['hall', W, H], ['phone', 390, 730, true], ['card', W, H]].map(([n, w, h, m]) => make(n, w, h, !!m)))
const all = [guest, lead, mate, admin, judge, hall, phone, card], step = (n) => admin.run((n) => { const e = [...document.querySelectorAll('.steps button')].find((x) => x.innerText.includes(n)); e.setAttribute('aria-label', 'step ' + n) }, n).then(() => admin.press('step ' + n))
try {
  console.log('filling it up'); const { boss, admins, tracks, teams, students } = await people(); console.log(`${teams} teams, ${students} students`)
  for (const b of [lead, mate, admin, judge, hall, phone]) { await b.go('/faq'); await b.run(() => sessionStorage.setItem('opening', 'seen')) }

  const none = { raw: async (p, m = 'GET', b = {}) => { const r = await fetch(SITE + '/api' + p, { method: m, headers: { 'Content-Type': 'application/json' }, body: m === 'GET' ? undefined : JSON.stringify(b) }); return { status: r.status, d: await r.json().catch(() => ({})) } } }
  const cases = []
  const hit = async (who, name, what, want, p, m, b) => { const { status, d } = await who.raw(p, m, b), ok = [want].flat().includes(status); cases.push({ name, what, status, says: d.message ?? '', ok }); results.push({ part: 'Straight to the server, going round the pages', kind: 'no', who: name, title: what, sub: `${status} ${d.message ?? ''}`, ok, how: 'Request to the server' }); console.log(ok ? 'ok   ' : 'FAIL ', 'server', name, what, status) }
  // ---------------------------------------------------------------- visitors
  await chapter('What visitors see', 'No sign-in needed')
  await show('step', guest, 'Visitor', 'The opening', 'Central Hack 2027 forms and becomes the Yantra logo', async () => { await guest.send('Page.navigate', { url: SITE + '/' }); await sleep(9000) })
  await show('ok', guest, 'Visitor', 'Home page', 'Registration dates, tracks and what to do next', async () => { await guest.slide(560, 3) })
  await show('ok', guest, 'Visitor', 'Problem statements', '12 made-up statements in 4 tracks, opened with one press', async () => { await guest.go('/problem-statements'); await hold(1.2); await guest.tapOn('.card'); await hold(1) }, 'Requires hardware')
  await show('ok', guest, 'Visitor', 'Timeline', 'Every date, in Indian time', async () => { await guest.go('/timeline'); await hold(1); await guest.slide(400) }, 'Finals')
  await show('ok', guest, 'Visitor', 'Questions, organisers and contacts', 'All written by admins', async () => { await guest.go('/faq'); await hold(1.2); await guest.top(9999) }, 'Demo Contact')
  await show('no', guest, 'Visitor', 'Opening the admin page without signing in', 'Sent to the sign-in page instead', async () => { await guest.go('/admin/teams') }, async () => (await guest.path()) === '/sign-in')

  // ---------------------------------------------------------------- registering
  await chapter('Registering and making a team', 'Students sign in, give their details and make or join a team')
  await show('ok', lead, 'Kabir, student', 'Signing in', 'Test sign-in here. On the real site it is Google, VIT accounts only', async () => { await lead.go('/sign-in'); await lead.see('Test accounts'); await lead.put('input[type=email]', 'kabir.test@vitstudent.ac.in'); await lead.press('Sign in as this person') }, 'Registration number')
  await show('no', lead, 'Kabir, student', 'A mobile number that is not Indian', 'Only 10 digits starting with 6, 7, 8 or 9 are accepted', async () => { await lead.put('input[placeholder="24BCE1234"]', '24BCE7001'); await lead.run(() => document.querySelector('input[placeholder="24BCE1234"]').blur()); await lead.press('Man'); await lead.put('input[name=phone]', '+44 20 7946 0958'); await lead.run(() => { const e = document.querySelector('input[name=phone]'); e.focus(); e.blur() }); await lead.press('Save') }, async () => (await lead.path()) === '/register' && (await lead.run(() => !!document.querySelector('.bad, .notice.error, :invalid'))))
  await show('no', lead, 'Kabir, student', 'A registration number someone else has', 'Each one can be used once', async () => { await lead.put('input[name=phone]', '9876501234'); await lead.put('input[placeholder="24BCE1234"]', '24BCE1000'); await lead.press('Save') }, 'already uses this registration number')
  await show('ok', lead, 'Kabir, student', 'Correct details are saved', 'Then a team can be made or joined', async () => { await lead.put('input[placeholder="24BCE1234"]', '24BCE7001'); await lead.press('Save') }, 'Create a team')
  const choose = async (b, form, track, st) => { await b.option(`${form} select`, track); await sleep(150); await b.run((f) => { document.querySelectorAll(f + ' select')[1].id = 'second' }, form); await b.option('#second', st) }
  await show('no', lead, 'Kabir, student', 'A team name that is taken', 'COMET already exists', async () => { await lead.put('input[name=team]', 'comet'); await choose(lead, '[data-form=create]', 'Mobility', 'bus arrival'); await lead.press('Create the team') }, 'Another team already has this name')
  await show('ok', lead, 'Kabir, student', 'The team is made', 'Its name is at the top, and its code is ready to share', async () => { await lead.put('input[name=team]', 'night owls'); await lead.press('Create the team'); await lead.see('Open my team'); await hold(1.5); await lead.go('/my-team') }, 'still needed')
  await pause(); await mate.enter('maya.test@vitstudent.ac.in'); const maya = await person('maya.test@vitstudent.ac.in'); await maya('/me/profile', 'PUT', { name: 'MAYA TEST', gender: 'woman', reg_no: '24BCE7002', phone: '9876501235' }); await mate.go('/my-team')
  const code = (await lead.run(() => document.querySelector('.code-big').innerText)).trim(), full = sql(`select code from app.teams where name = 'ATLAS'`)
  await show('no', mate, 'Maya, student', 'A wrong team code', 'Guessing is also stopped after 10 tries a minute', async () => { await mate.put('input[name=code]', 'ZZZZ2222'); await mate.press('Join the team') }, 'No team has this code')
  await show('no', mate, 'Maya, student', 'A team that is full', 'ATLAS already has 5 members', async () => { await mate.put('input[name=code]', full); await mate.press('Join the team') }, 'already has 5 members')
  await show('ok', mate, 'Maya, student', 'Joining with the right code', 'Every member can see the team code, not only the lead', async () => { await mate.put('input[name=code]', code); await mate.press('Join the team'); await mate.go('/my-team') }, code)

  await pause(); const uma = await person('uma.test@vitstudent.ac.in')
  await hit(uma, 'Student', 'Make a team before giving their details', 409, '/team', 'POST', { name: 'NO DETAILS', statement_id: tracks[0].id })
  await uma('/me/profile', 'PUT', { name: 'UMA TEST', gender: 'woman', reg_no: '24BCE7009', phone: '9876501239' })
  await hit(uma, 'Student', 'A database command as the team code', 404, '/team/join', 'POST', { code: "' OR 1=1 --" })
  await hit(uma, 'Student', 'A web script as the team name', 422, '/team', 'POST', { name: '<script>alert(1)</script>', statement_id: (await boss('/admin/content')).statements[0].id })
  await hit(maya, 'Student', 'Join a second team', 409, '/team/join', 'POST', { code: full })
  await hit(maya, 'Team member', 'Remove the team lead', [403, 409], `/team/members/${sql("select id from app.users where email = 'kabir.test@vitstudent.ac.in'")}`, 'DELETE')

  // ---------------------------------------------------------------- the admin sets up
  await chapter('Setting up', 'Site content, people and rounds, for admins')
  await pause(); await admin.enter('admin.test@vit.ac.in'); await admin.see('Do this next')
  await show('no', mate, 'Maya, student', 'A student opening an admin page', '', async () => { await mate.go('/admin/teams') }, 'No access')
  await show('ok', admin, 'Admin', 'Overview', `${teams + 1} teams and ${students + 2} students, all made up`, async () => { await admin.go('/admin'); await hold(1.5); await admin.slide(420) })
  await show('ok', admin, 'Admin', 'Site content', 'Dates, tracks, problem statements, timeline, FAQ and contacts', async () => { await admin.go('/admin/content'); await hold(1); await admin.slide(600, 2) })
  const bad = join(mkdtempSync(join(tmpdir(), 'yantra-show-')), 'not-really-excel.xlsx'); writeFileSync(bad, 'this is only text')
  await show('no', admin, 'Admin', 'Uploading a file that is not Excel', 'Problem statements can be added in bulk with an .xlsx file', async () => { await admin.run(() => document.querySelector('[data-section=sheet]').scrollIntoView({ block: 'center' })); await admin.file('input[name=sheet]', bad) }, 'could not be read')
  await show('ok', admin, 'Admin', 'A real Excel file is checked first', 'Every change is shown before anything is saved', async () => { await admin.run(async () => { const f = new File([await (await fetch('/api/admin/statements/sheet?now=1')).arrayBuffer()], 'now.xlsx'), d = new DataTransfer(), i = document.querySelector('input[name=sheet]'); d.items.add(f); i.files = d.files; i.dispatchEvent(new Event('change', { bubbles: true })) }) }, 'This file changes nothing')
  await show('ok', admin, 'Admin', 'People', 'Search by name, email, phone or registration number', async () => { await admin.go('/admin/people'); await hold(1); await admin.put('input[type=search]', 'maya'); await admin.see('1 person') }, '24BCE7002')
  await show('no', admin, 'Admin', 'Making a team member a judge', 'They have to leave the team first', async () => { await admin.press('Edit'); await admin.run(() => { document.querySelector('.more select').id = 'role' }); await admin.option('#role', 'Judge'); await admin.press('Save', '.more') }, 'They must leave it before their role can change')
  const field = (d) => new Date(d).toLocaleString('sv-SE', { timeZone: 'Asia/Kolkata' }).slice(0, 16).replace(' ', 'T')
  await show('no', admin, 'Admin', 'A deadline before the opening time', 'Round 0 dates', async () => { await admin.go('/admin/rounds'); await admin.see('Dates and submissions'); await admin.put('input[name=opens]', field(at(-3600))); await admin.put('input[name=closes]', field(at(-7200))); await admin.run(() => document.querySelector('[data-form=settings] [type=submit]').click()) }, () => admin.run(() => !document.querySelector('input[name=closes]').validity.valid))
  await show('ok', admin, 'Admin', 'Round 0 is opened', 'Students can submit until the deadline', async () => { await admin.put('input[name=closes]', field(at(7200))); await admin.run(() => document.querySelector('[data-form=settings] [type=submit]').click()) }, 'Closes ')
  await show('ok', admin, 'Admin', 'The six steps of a round', 'Note, template check, judging criteria, marks entry and results', async () => { for (const s of ['Note for teams', 'Template check', 'Judging criteria']) { await step(s); await hold(1.3) } }, 'Total 100 marks')

  // ---------------------------------------------------------------- submitting
  await chapter('Submitting Round 0', 'What is accepted, and what is not')
  await show('no', mate, 'Maya, student', 'Changing details once Round 0 is open', 'Only an admin can correct them now', async () => { await mate.go('/register') }, 'can no longer be changed here')
  await show('no', lead, 'Kabir, team lead', 'A description that is too short', 'It has to be 100 to 300 words, so Submit stays off', async () => { await lead.go('/dashboard'); await lead.see('Closes in'); await lead.put('textarea[name=description]', 'Our idea is great.') }, async () => (await lead.find('4 words', 'no')) && (await lead.run(() => [...document.querySelectorAll('button')].find((x) => x.innerText === 'Submit').disabled)))
  await show('no', lead, 'Kabir, team lead', 'A link that does not open', 'Links are opened and checked before anything is accepted', async () => { await lead.put('textarea[name=description]', words); await lead.put('input[name=ppt]', 'https://drive.google.com/file/d/not-a-real-file/view'); await lead.press('Submit') }, 'does not open')
  await show('no', lead, 'Kabir, team lead', 'A link to another website', 'Presentations have to be on Google Drive', async () => { await lead.put('input[name=ppt]', 'https://example.com/my-slides'); await lead.press('Submit') }, 'on the right site')
  await show('ok', lead, 'Kabir, team lead', 'Round 0 is submitted', 'With a link that anyone can open', async () => { await lead.put('input[name=ppt]', DECK); await lead.press('Submit') }, 'Submitted on')
  await show('no', guest, 'Tara, student', 'Joining a team that has submitted', 'Submitting locks the team', async () => { pause(); await guest.enter('tara.test@vitstudent.ac.in'); const t = await person('tara.test@vitstudent.ac.in').catch(() => null); await t.raw('/me/profile', 'PUT', { name: 'TARA TEST', gender: 'woman', reg_no: '24BCE7003', phone: '9876501236' }); await guest.go('/my-team'); play(guest); await hold(0.6); await guest.put('input[name=code]', code); await guest.press('Join the team') }, 'The team is locked')
  // The template check
  await pause(); const r0 = (await boss('/admin/rounds'))[0], headings = (await boss(`/admin/files/${r0.template_id}/headings`)).headings
  const check = (on, accept) => boss('/admin/rounds/0/check', 'PUT', { on, template_id: r0.template_id, headings, most: 0, accept })
  await check(true, false)
  await show('no', lead, 'Kabir, team lead', 'A presentation that does not follow the template', 'With the template check on, it is refused and the earlier one still counts', async () => { await lead.go('/dashboard'); await lead.see('Submitted on'); await lead.press('Change the submission'); await lead.press('Submit') }, 'Share the presentation itself')
  await pause(); await check(true, true); await boss('/admin/rounds').catch(() => {}); submissions(); sql(`update app.submissions set deck = 'followed', problems = null where team_id = (select id from app.teams where name = 'NIGHT OWLS'); delete from app.waiting where team_id = (select id from app.teams where name = 'NIGHT OWLS')`)

  // ---------------------------------------------------------------- reviewing
  await chapter('Reviewing the teams', 'What every team sent')
  await show('ok', admin, 'Admin', 'All teams with what they sent', 'Matches the template, does not match, waiting, or not submitted', async () => { await admin.go('/admin/teams'); await hold(1.4); await admin.slide(620, 3) })
  await show('ok', admin, 'Admin', 'Finding a team', 'Search by team, lead or problem statement', async () => { await admin.top(); await admin.put('input[type=search]', 'night'); await hold(0.8) }, 'NIGHT OWLS')
  await show('ok', admin, 'Admin', 'Reading a submission', 'The presentation, description and members on one page', async () => { await admin.press('View what NIGHT OWLS submitted'); await sleep(3500) }, 'KABIR')
  await admin.press('Close', 'dialog.sent').catch(() => {})
  await show('no', admin, 'Admin', 'Making a team with missing details', 'It says who is missing what', async () => { await admin.go('/admin/teams'); await admin.press('Create a team'); await admin.put('[data-form=add-team] input[name=team]', 'late comers'); await choose(admin, '[data-form=add-team]', 'Energy', 'hostels'); await admin.put('input[name=email-0]', 'latea.test@vitstudent.ac.in'); await admin.put('input[name=reg-0]', '24BME7001'); await admin.option('select[name=gender-0]', 'Woman'); await admin.put('input[name=phone-0]', '9876501237'); await admin.put('input[name=email-1]', 'lateb.test@vitstudent.ac.in'); await admin.press('Create the team', '[data-form=add-team]') }, 'This person has not registered yet')
  await show('ok', admin, 'Admin', 'An admin makes a team', 'For people who could not do it themselves', async () => { await admin.put('input[name=reg-1]', '24BME7002'); await admin.option('select[name=gender-1]', 'Man'); await admin.put('input[name=phone-1]', '9876501238'); await admin.press('Create the team', '[data-form=add-team]') }, 'LATE COMERS was created')

  // ---------------------------------------------------------------- panels
  await chapter('Panels', '8 panels, two for each track')
  await pause(); for (let i = 0; i < JUDGES - 1; i++) await boss('/admin/rounds/0/panels', 'POST', { track_id: tracks[i % 4].id, name: `Panel ${i + 1}`, room: `SJT ${401 + i}`, judges: [{ name: `Judge ${i + 1}`, email: `judge${i + 1}.test@vit.ac.in` }] })
  const form = async (login) => { await admin.put('input[name=room]', 'SJT 408'); await admin.option('select[name=track]', 'Farming'); await admin.put('input[name=judge-0]', 'Judge 8'); await admin.put('input[name=login-0]', login); await admin.press('Save the panel') }
  await show('no', admin, 'Admin', 'A judge who is already on another panel', 'One judge can sit on one panel in a round', async () => { await admin.go('/admin/panels'); await admin.see('Without a panel'); await hold(1); await admin.press('Add a panel'); await form('judge1.test@vit.ac.in') }, 'already on another panel')
  await show('ok', admin, 'Admin', 'Panel 8 is added', '8 panels now: two for each of the 4 tracks', async () => { await admin.put('input[name=login-0]', 'judge8.test@vit.ac.in'); await admin.press('Save the panel'); await admin.until(() => !document.querySelector('[data-form=panel]')) }, 'Panel 8')
  await show('ok', admin, 'Admin', 'Teams that submitted join panels by themselves', 'Shared out evenly inside their track. Later ones join when they submit', async () => { await admin.tapOn('input[name=auto]') }, 'teams shared out')
  await show('no', admin, 'Admin', 'No panel for teams that do not match the template', 'They stay in the first list in red. Blue is being checked, yellow has not submitted', async () => { await admin.tapOn('input[name=apart]'); await admin.see('get no panel'); await admin.run(() => document.querySelector('.board').scrollIntoView({ block: 'start' })); await admin.run(() => scrollBy(0, -120)); await hold(1.5) }, async () => (await admin.run(() => !!document.querySelector('.chip.wrong') && !!document.querySelector('.chip.checking') && !!document.querySelector('.chip.missing'))))
  const where = (t) => boss('/admin/rounds/0/panels').then((b) => b.panels.find((p) => p.teams.some((x) => x.name === t))?.name)
  await show('ok', admin, 'Admin', 'Moving a team by dragging', 'NIGHT OWLS goes to the other Mobility panel', async () => { const to = (await where('NIGHT OWLS')) === 'Panel 2' ? 'Panel 6' : 'Panel 2'; await admin.run((t) => { [...document.querySelectorAll('.board > section')].find((s) => s.querySelector('h2')?.innerText === t).id = 'target' }, to); await admin.find('NIGHT OWLS'); await hold(1); await admin.drag('[data-team="NIGHT OWLS"]', '#target'); await sleep(700); moved = to }, async () => (await admin.find('NIGHT OWLS')) && (await where('NIGHT OWLS')) === moved)
  await show('ok', admin, 'Admin', 'All teams of the round in one table', 'Team code, submission, panel and judging', async () => { await admin.top(); await admin.press(`All teams (${teams + 2})`); await hold(1); await admin.slide(500) })

  // ---------------------------------------------------------------- judging
  await chapter('Judging', 'Judges and the hall screen')
  await pause(); await hall.enter('hall.test@vit.ac.in'); await hall.go('/display'); await judge.enter(`judge${moved.slice(-1)}.test@vit.ac.in`)
  await show('no', judge, 'Judge', 'Entering marks before the admin opens marks entry', '', async () => { await judge.go('/judge'); await hold(0.5) }, async () => (await judge.run(() => !document.querySelector('.sheet input:not(:disabled)'))))
  await show('ok', admin, 'Admin', 'Marks entry is opened', 'Judges can start, and the hall screen starts by itself', async () => { await admin.go('/admin/rounds'); await admin.see('Dates and submissions'); await step('Marks entry'); await admin.press('Open marks entry') }, 'judges can enter marks now')
  await show('ok', hall, 'Hall screen', 'The live screen', 'Now, next and after that, for all 8 panels', async () => { await hall.see('Panel 8') }, 'Panel 8')
  const crit = (await boss('/admin/rounds'))[0].criteria
  await show('no', judge, 'Judge', 'A mark above the maximum', `${crit[0].name} is out of ${crit[0].max}`, async () => { await judge.go('/judge'); await judge.see('teams saved'); await hold(1); await judge.put(`input[name=${crit[0].key}]`, '99') }, 'between 0 and its maximum')
  await show('ok', judge, 'Judge', 'Marks are saved', 'A draft is kept while typing, then the next team opens', async () => { for (const c of crit) await judge.put(`input[name=${c.key}]`, String(c.max * 0.9)); await hold(1); await judge.press('Save and go to the next team') }, 'Saved')
  await pause(); const judges = await Promise.all(Array.from({ length: JUDGES }, (_, i) => person(`judge${i + 1}.test@vit.ac.in`))); await Promise.all(judges.map((j, i) => marks(j, crit, i === 0 ? 1 : 0)))
  await show('ok', hall, 'Hall screen', 'It moves on as judges save', 'Without reloading', async () => { await sleep(1500) }, 'All teams done')
  await show('no', judge, 'Judge', 'A judge opening the admin pages', '', async () => { await judge.go('/admin/marks') }, 'No access')

  // ---------------------------------------------------------------- the admin and marks
  await chapter('Admins and marks', 'Entering, changing, freezing and correcting')
  await show('ok', admin, 'Admin', 'The Marks tab', 'Who has marked which team, on every panel', async () => { await admin.go('/admin/marks'); await admin.see('Marks saved'); await hold(1.5); await admin.slide(520, 2) })
  await show('no', admin, 'Admin', 'Freezing before every team has marks', 'It names the team that is still missing', async () => { await admin.top(); await sleep(500); await admin.press('Freeze all marks'); await admin.press('Freeze them all') }, 'Still to save')
  await show('ok', admin, 'Admin', 'Entering marks for a judge', 'The judge sees that an admin did it, and it is in the activity log', async () => { await admin.run(() => { [...document.querySelectorAll('.progress td button')].find((x) => x.innerText.trim() === 'Enter').id = 'enter' }); await admin.tapOn('#enter'); await admin.until(() => !!document.querySelector('[data-form=marks-for] input')); for (const c of crit) await admin.put(`[data-form=marks-for] input[name=${c.key}]`, String(c.max * 0.7)); await hold(0.8); await admin.press('Save these marks') }, async () => admin.until(() => !document.querySelector('[data-form=marks-for]') && !!document.querySelector('.progress table')))
  await show('ok', admin, 'Admin', 'Changing a judge\'s marks', 'Edit works until the marks are frozen', async () => { await admin.run(() => { [...document.querySelectorAll('.progress td button')].find((x) => x.innerText.trim() === 'Edit').id = 'edit' }); await admin.tapOn('#edit'); await admin.until(() => !!document.querySelector('[data-form=marks-for] input')); await admin.put(`[data-form=marks-for] input[name=${crit[0].key}]`, '15'); await hold(0.8); await admin.press('Save these marks') }, async () => admin.until(() => !document.querySelector('[data-form=marks-for]') && !!document.querySelector('.progress table')))
  await show('ok', admin, 'Admin', 'All marks are frozen', 'Edit is gone from here now', async () => { await admin.top(); await sleep(500); await admin.press('Freeze all marks'); await admin.press('Freeze them all') }, 'Every judge has frozen their marks')
  await show('no', judge, 'Judge', 'Changing marks after they are frozen', 'The fields are locked', async () => { await judge.go('/judge'); await judge.see('frozen') }, async () => (await judge.find('frozen', 'no')) && (await judge.run(() => { const l = [...document.querySelectorAll('.sheet input')]; return l.length > 0 && l.every((x) => x.matches(':disabled')) })))
  await show('ok', admin, 'Admin', 'Setting the correction password', 'Needed for frozen marks and for deleting. The recovery email can never be changed', async () => { await admin.go('/admin/safety'); await admin.see('Recovery email'); await admin.put('input[name=email]', 'recovery@example.com'); await admin.put('input[name=a]', pass); await admin.put('input[name=b]', pass); await admin.press('Set both') }, 'r***@example.com')
  const details = async (name) => { await admin.go('/admin/teams'); if (await admin.run(() => document.querySelectorAll('[aria-label=Round] button').length > 0)) await admin.press('Round 0'); await admin.put('input[type=search]', name); await sleep(300); await admin.press('Details'); await admin.see('Members') }
  await show('no', admin, 'Admin', 'Correcting frozen marks with a wrong password', 'Teams, Details, Correct these marks. 10 wrong tries stop it for 15 minutes', async () => { await details('NIGHT OWLS'); await admin.press('Correct these marks'); await admin.put(`.correct input[name=${crit[1].key}]`, '20'); await admin.put('.correct input[type=password]', 'not the password'); await admin.press('Save the correction') }, 'not right')
  await show('ok', admin, 'Admin', 'Correcting them with the right password', 'The old marks stay on record, with who changed them and when', async () => { await admin.put('.correct input[type=password]', pass); await admin.press('Save the correction') }, 'Before the correction by')

  // ---------------------------------------------------------------- results and Round 1
  await chapter('Results, Round 1 and hardware', '')
  await show('no', admin, 'Admin', 'Publishing while marks entry is open', '', async () => { await admin.go('/admin/rounds'); await admin.see('Dates and submissions'); await step('Results'); await admin.press('Publish results'); await admin.press('Publish now') }, async () => admin.run(() => document.querySelector('.panel .notice.error')?.innerText ?? '').then((x) => x && admin.find(x.trim(), 'no')))
  await show('ok', admin, 'Admin', 'Marks entry is closed', '', async () => { await step('Marks entry'); await admin.press('Close marks entry'); await admin.press('Close it') }, 'Open marks entry')
  await show('ok', admin, 'Admin', 'Qualifying the best teams', 'Sorted by score. The top 20 are ticked, or tick them by hand', async () => { await admin.go('/admin/teams'); await admin.see('Tick them'); await admin.run(() => { [...document.querySelectorAll('label')].find((l) => l.innerText.startsWith('Top')).querySelector('input').id = 'most' }); await admin.put('#most', '20'); await admin.press('Tick them'); await hold(1); const n = await admin.run(() => [...document.querySelectorAll('button')].find((x) => /^Qualify \d+/.test(x.innerText)).innerText.trim()); await admin.press(n) }, 'teams changed')
  await pause(); const ids = await boss('/admin/rounds/0/teams'), owl = ids.find((t) => t.name === 'NIGHT OWLS'); if (owl.state !== 'qualified') await boss('/admin/rounds/0/qualified', 'PUT', { teams: [owl.id], qualified: true })
  await boss('/admin/rounds/0/check', 'PUT', { on: false }); sql(`delete from app.waiting`)
  const now0 = (await boss('/admin/rounds'))[0]; await boss('/admin/rounds/0', 'PUT', { name: now0.name, opens_at: now0.opens_at, closes_at: at(1), fields: now0.fields, disqualify_late: false, template_id: now0.template_id }); await sleep(1500)
  await show('ok', admin, 'Admin', 'Results are published', 'Every team sees its own result, and it cannot be undone', async () => { await admin.go('/admin/rounds'); await admin.see('Dates and submissions'); await step('Results'); await admin.press('Publish results'); await hold(0.8); await admin.press('Publish now') }, 'Results published on')
  await show('ok', lead, 'Kabir, team lead', 'The team sees its result', '', async () => { await lead.go('/dashboard') }, 'Qualified')
  await pause(); const out = (await boss('/admin/rounds/0/teams')).find((t) => t.state !== 'qualified' && t.at), outLead = sql(`select u.email from app.teams t join app.users u on u.id = t.lead_id where t.id = '${out.id}'`); await guest.leave(); await guest.enter(outLead); await guest.go('/dashboard')
  await show('ok', guest, 'Another team lead', 'A team that did not qualify is told so', out.name, async () => {}, 'ot qualif')
  await show('ok', admin, 'Admin', 'Round 1 is added', 'It comes with its own criteria. Up to 10 rounds', async () => { await admin.press('Add Round 1'); await admin.until(() => !!document.querySelector('[data-round="1"]')) }, 'Dates and submissions')
  await pause(); await boss('/admin/rounds/1', 'PUT', { name: 'Round 1', opens_at: at(-60), closes_at: at(7200), fields: [{ key: 'code', label: 'Code', kind: 'github', required: true }], disqualify_late: true, template_id: null })
  await lead.go('/dashboard'); await lead.see('subject to availability')
  const item = async (i, n, q) => { await lead.put(`input[name=product-${i}]`, n); await lead.put(`input[name=quantity-${i}]`, q) }
  await show('no', lead, 'Kabir, team lead', 'Asking for the same hardware twice', 'Offered when the problem statement needs it and Round 0 is qualified', async () => { await item(0, 'arduino uno', '2'); await lead.press('Add another product'); await item(1, 'arduino uno', '3'); await lead.press('Send the list') }, 'only once')
  await show('ok', lead, 'Kabir, team lead', 'The hardware list is sent', '', async () => { await item(1, 'jumper wires', '40'); await lead.press('Send the list') }, 'JUMPER WIRES: 40')
  await show('ok', admin, 'Admin', 'Admins see every hardware request', 'With the lead\'s contact, and as an Excel file', async () => { await admin.go('/admin/hardware') }, 'ARDUINO UNO: 2')
  await show('no', lead, 'Kabir, team lead', 'Round 1 with a link that is not GitHub', '', async () => { await lead.go('/dashboard'); await lead.see('Round 1'); await lead.put('input[name=code]', 'https://example.com/code'); await lead.press('Submit') }, 'GitHub for code')
  await show('ok', lead, 'Kabir, team lead', 'Round 1 is submitted', '', async () => { await lead.put('input[name=code]', CODE); await lead.press('Submit') }, async () => (await lead.until(() => [...document.querySelectorAll('.round')].find((x) => x.innerText.includes('Round 1'))?.innerText.includes('Submitted on'))) && (await lead.top(), true))
  await show('no', admin, 'Admin', 'Removing a round that teams have used', 'Refused even with the right password', async () => { await admin.go('/admin/rounds'); await admin.until(() => !!document.querySelector('[data-round="1"]')); await admin.press('Remove Round 1'); await admin.put('.correct input[type=password]', pass); await admin.press('Remove the round') }, 'so it cannot be removed')

  // Round 1 is filled in and judged out of sight
  await pause(); sql(`insert into app.submissions (team_id, round_n, description, links, by_id) select e.team_id, 1, 'Working prototype', '{"code":"${CODE}"}', t.lead_id from app.entries e join app.teams t on t.id = e.team_id where e.round_n = 1 on conflict do nothing`)
  for (let i = 0; i < JUDGES; i++) await admins[1]('/admin/rounds/1/panels', 'POST', { track_id: tracks[i % 4].id, name: `Panel ${i + 1}`, room: `SJT ${401 + i}`, judges: [{ name: `Judge ${i + 1}`, email: `judge${i + 1}.test@vit.ac.in` }] })
  await admins[1]('/admin/rounds/1/auto', 'PUT', { on: true }); await admins[1]('/admin/rounds/1/marks', 'PUT', { open: true }); const c1 = (await boss('/admin/rounds'))[1].criteria; await Promise.all(judges.map((j) => marks(j, c1)))
  await admins[1]('/admin/rounds/1/freeze', 'PUT', { judge: null }); await admins[1]('/admin/rounds/1/marks', 'PUT', { open: false })
  const best = (await boss('/admin/rounds/1/teams')).sort((a, b) => b.average - a.average).slice(0, 10); await admins[1]('/admin/rounds/1/qualified', 'PUT', { teams: best.map((t) => t.id), qualified: true })
  await admins[1]('/admin/rounds/1', 'PUT', { name: 'Round 1', opens_at: at(-60), closes_at: at(1), fields: [{ key: 'code', label: 'Code', kind: 'github', required: true }], disqualify_late: true, template_id: null }); await sleep(1500); await admins[1]('/admin/rounds/1/publish', 'POST')
  await show('ok', admin, 'Admin', 'Scores of both rounds and the average', 'Round 1 was filled in and judged between scenes', async () => { await admin.go('/admin/teams'); await admin.see('Average'); await hold(1); await admin.slide(560) })

  // ---------------------------------------------------------------- the end of the event
  await chapter('Winners, certificates and files', '')
  await show('ok', admin, 'Admin', 'Choosing the winners', 'Only teams from the last round can be picked', async () => { await admin.go('/admin/winners'); await admin.see('Overall'); await hold(1); for (const [i, t] of best.slice(0, 3).entries()) { await admin.press(i ? 'Add the next place' : 'Add a winner', '[data-award=Overall]'); await admin.run((i) => { document.querySelectorAll('[data-award=Overall] select')[i].id = 'win' + i }, i); await admin.put('#win' + i, t.id) } await admin.press('Save the list') }, 'Release the winners')
  await show('ok', admin, 'Admin', 'The winners are released', '', async () => { await admin.press('Release the winners'); await admin.press('Release now') }, 'Released on')
  await show('ok', phone, 'Visitor on a phone', 'Winners on the home page', 'The whole site works on phones too', async () => { await phone.go('/'); await phone.see(best[0].name) }, best[0].name)
  await pause(); const winLead = sql(`select u.email from app.teams t join app.users u on u.id = t.lead_id where t.id = '${best[0].id}'`)
  await show('ok', admin, 'Admin', 'Certificates', 'Drag any field, use your own design, then release them', async () => { await admin.go('/admin/certificates'); await admin.until(() => document.querySelector('.paper img')?.naturalWidth > 0); await sleep(600); await admin.run(() => document.querySelector('.paper').scrollIntoView({ block: 'center' })); await hold(1.5) })
  await pause(); for (const k of ['participation', 'winner']) await admins[2](`/admin/certificates/${k}/released`, 'PUT', { released: true }); await phone.enter(winLead); await phone.go('/dashboard')
  await show('ok', phone, 'Winner on a phone', 'Downloading certificates', 'Winners get both: winner and participation', async () => {}, 'Your certificates')
  await show('ok', admin, 'Admin', 'Everything as Excel files', '', async () => { await admin.go('/admin/exports'); await hold(1); await admin.slide(400) }, 'Export everything')

  // ---------------------------------------------------------------- safety
  await chapter('Safety', 'Deleting, restoring and finding changes made behind the site')
  await show('no', admin, 'Admin', 'Deleting a team with a wrong password', '', async () => { await details('LATE COMERS'); await admin.press('Delete this team'); await admin.put('.correct input[type=password]', 'not the password'); await admin.press('Delete the team') }, 'not right')
  await show('ok', admin, 'Admin', 'Deleting it with the right one', 'It can be restored later under Safety', async () => { await admin.put('.correct input[type=password]', pass); await admin.press('Delete the team'); await sleep(800); await admin.go('/admin/safety') }, 'LATE COMERS')
  await show('ok', admin, 'Admin', 'Restoring it', '', async () => { await admin.press('Restore'); await admin.press('Restore', '.acts') }, async () => { for (let i = 0; i < 40; i++) { if (sql(`select count(*) from app.teams where name = 'LATE COMERS' and deleted_at is null`) === '1') return true; await sleep(150) } })
  await show('ok', admin, 'Admin', 'The check for tampering', 'Compares every frozen mark, result and winner with the sealed log', async () => { await admin.press('Check now') }, 'Everything matches')
  await pause(); const victim = sql(`select team_id || ' ' || judge_id || ' ' || total from app.scores where round_n = 1 limit 1`).split(' ')
  await show('no', admin, 'Admin', 'A mark changed straight in the database', 'Done on purpose here, going round the site. The check finds it', async () => { sql(`update app.scores set total = total + 5 where round_n = 1 and team_id = '${victim[0]}' and judge_id = '${victim[1]}'`); await admin.press('Check now') }, 'Changed outside the site')
  sql(`update app.scores set total = ${victim[2]} where round_n = 1 and team_id = '${victim[0]}' and judge_id = '${victim[1]}'`)
  await show('ok', admin, 'Admin', 'The activity log', 'Who did what, and when. Nobody can edit it', async () => { await admin.go('/admin/log'); await hold(1); await admin.slide(500, 2) })

  // ---------------------------------------------------------------- straight to the server
  await chapter('Straight to the server', 'Trying to go round the pages'); part = 'Straight to the server, going round the pages'
  const stu = maya, jud = judges[0], hal = await person('hall.test@vit.ac.in'), other = best.at(-1).id
  for (const [p, what] of [['/admin/people', 'Read the list of people'], ['/admin/rounds/0/teams', 'Read every submission'], ['/admin/export/all', 'Download the Excel files'], ['/admin/log', 'Read the activity log'], ['/admin/rounds/0/progress', 'Read the marks']]) { await hit(none, 'Not signed in', what, 401, p); await hit(stu, 'Student', what, 403, p); await hit(jud, 'Judge', what, 403, p); await hit(hal, 'Hall screen', what, 403, p) }
  await hit(stu, 'Student', 'Make themselves an admin', 403, '/admin/people/role', 'PUT', { email: 'maya.test@vitstudent.ac.in', role: 'admin' })
  await hit(stu, 'Student', 'Mark their own team as qualified', 403, '/admin/rounds/0/qualified', 'PUT', { teams: [owl.id], qualified: true })
  await hit(stu, 'Student', 'Give marks', 403, '/judge/score', 'PUT', { team: owl.id, marks: {}, save: true })
  await hit(stu, 'Team member', 'Replace the team code, which only the lead can', [403, 409], '/team/code', 'POST')
  await hit(stu, 'Student', 'Submit after the deadline', [403, 409], '/team/rounds/0', 'PUT', { description: words, links: { ppt: DECK } })
  await hit(jud, 'Judge', 'Mark a team after judging closed', [403, 409], '/judge/score', 'PUT', { team: other, marks: Object.fromEntries(c1.map((c) => [c.key, 1])), save: true })
  await hit(jud, 'Judge', 'Publish the results', 403, '/admin/rounds/1/publish', 'POST')
  await hit(boss, 'Admin', 'Change the default admin', 409, `/admin/people/${sql('select id from app.users where is_default_admin')}/blocked`, 'PUT', { blocked: true })
  await hit(boss, 'Admin', 'Change a published result', 409, '/admin/rounds/0/qualified', 'PUT', { teams: [owl.id], qualified: false })
  await hit(boss, 'Admin', 'Delete a track that teams use', 409, `/admin/content/tracks/${tracks[0].id}`, 'DELETE')
  await hit(boss, 'Admin', 'Add an outside email as a judge', [403, 422], '/admin/people/role', 'PUT', { email: 'someone@gmail.com', role: 'judge' })
  await hit(boss, 'Admin', 'Remove Round 0', [400, 409, 422], '/admin/rounds/0', 'DELETE', { password: pass, code: '' })
  const guesses = []; for (let i = 0; i < 14; i++) guesses.push((await (await person('tara.test@vitstudent.ac.in')).raw('/team/join', 'POST', { code: `QQQQ22${String(i).padStart(2, '3').replace(/[01]/g, '4')}` })).status)
  const slowed = guesses.includes(429); cases.push({ name: 'Student', what: 'Guess team codes again and again', status: 429, says: 'Stopped after 10 tries in a minute', ok: slowed }); results.push({ part, kind: 'no', who: 'Student', title: 'Guess team codes again and again', sub: guesses.join(' '), ok: slowed, how: 'Request to the server' }); console.log(slowed ? 'ok   ' : 'FAIL ', 'guessing', guesses.join())
  const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c])
  await page(`<style>${css}</style><h1>Asking the server directly, without the pages</h1><p>${cases.length} attempts that should all be refused.</p><table><tr><th>Who</th><th>What they tried</th><th>Answer</th><th></th></tr>${cases.map((c) => `<tr><td>${c.name}</td><td>${esc(c.what)}</td><td class="${c.ok ? 'no' : 'bad'}">${c.status}</td><td>${esc(c.says)}</td></tr>`).join('')}</table>`)
  await show('no', card, 'Straight to the server', `${cases.length} attempts to go round the pages`, 'Every one is refused by the server itself', async () => { await hold(2.5); await card.slide(560, 4) }, async () => cases.every((c) => c.ok))
  pause(); const good = results.filter((r) => r.ok), said = (k) => results.filter((r) => r.kind === k && r.ok).length
  await page(`<style>${css}.big{display:flex;gap:28px;margin:60px 0}.big div{flex:1;background:#0d1426;border:1px solid #1c2740;padding:34px}.big b{display:block;font-size:64px}</style><h1>What was shown</h1><p>${teams + 2} teams and ${students + 4} students, all made up, on one computer.</p><div class="big"><div><b class="ok">${said('ok')}</b>things that work</div><div><b class="no">${said('no')}</b>things refused, as they should be</div><div><b>${results.length - good.length}</b>came out differently than expected</div></div>`)
  await show('step', card, '', 'The end', 'The demo copy stays open to try', async () => { await hold(2) })
  // The same list as a page to read
  writeFileSync(join(home, 'all-cases.html'), `<!DOCTYPE html><meta charset="utf-8"><title>Yantra demo: every case</title><style>${css}</style><h1>Yantra Central Hack 2027: every case shown</h1><p>${teams + 2} made-up teams on a local copy. ${good.length} of ${results.length} came out as expected.</p>${[...new Set(results.map((r) => r.part))].map((p) => `<h2>${esc(p)}</h2><table><tr><th>Who</th><th>Case</th><th>Should</th><th>Result</th></tr>${results.filter((r) => r.part === p && r.title !== 'The end').map((r) => `<tr><td>${esc(r.who)}</td><td>${esc(r.title)}<br><span style="color:#aab4c6">${esc(r.sub)}</span></td><td class="${r.kind === 'no' ? 'no' : 'ok'}">${r.kind === 'no' ? 'Be refused' : 'Work'}</td><td class="${r.ok ? 'ok' : 'bad'}">${r.ok ? 'As expected' : 'NOT as expected'}</td></tr>`).join('')}</table>`).join('')}`)
  writeFileSync(join(home, 'demo-accounts.txt'), `Local demo only: ${SITE}\nSign in under Test accounts, on the Sign in page.\n\nAdmin: admin.test@vit.ac.in\nJudges: judge1.test@vit.ac.in to judge${JUDGES}.test@vit.ac.in\nHall screen: hall.test@vit.ac.in\nTeam lead: kabir.test@vitstudent.ac.in\n\nCorrection password of this demo: ${pass}\n`)
} catch (e) { console.log('FAIL  stopped', e.stack); results.push({ ok: false }) } finally {
  pause(); over = true; await loop; line(`${String(rec.n).padStart(6, '0')}.jpg`); all.forEach((b) => b.close())
}
for (const b of all) { const odd = b.errors.filter((e) => !/status of (4\d\d)/.test(e)); if (odd.length) { console.log('browser error', odd[0]) } }
const wrong = results.filter((r) => !r.ok).length; console.log(`${results.length - wrong} of ${results.length} as expected, ${Math.round(rec.t)} seconds recorded`); process.exit(wrong ? 1 : 0)
