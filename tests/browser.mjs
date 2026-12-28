// Walks through every page in a real browser as each kind of user, on desktop and phone sizes.
//   node tests/browser.mjs [folder for screenshots]
// Needs the local site running and Google Chrome. Each run makes new test students.
import { browser, check, OUT, result, sleep } from './chrome.mjs'

const id = Date.now().toString(36), digits = String(Date.now() % 10000).padStart(4, '0')

async function walk(name, width, height, mobile, letters) {
  const b = await browser(name, width, height, mobile), student = `s${id}${letters.toLowerCase()}.test@vitstudent.ac.in`, reg = `24${letters}${digits}`
  try {
    for (const [path, page, words] of [['/', 'home', 'Skip'], ['/problem-statements', 'problems', 'Problem Statements'], ['/timeline', 'timeline', 'Timeline'], ['/team', 'organisers', 'Meet the team behind Yantra'], ['/faq', 'faq', 'FAQ'], ['/nowhere', 'missing', 'Page not found'], ['/sign-in?problem=not_vit', 'refused', 'not a VIT account']]) { await b.go(path); check(`${name} ${page}`, await b.see(words)); await b.shot(page) }
    // The opening starts by itself, takes its music from the first tap, can be muted or skipped, and is not shown twice.
    const again = () => b.run(() => sessionStorage.clear()).then(() => b.go('/')), done = () => b.until(() => !document.querySelector('.opening') && !!document.querySelector('.live')), over = async () => (await done()) || done(), held = () => b.until(() => !!document.querySelector('.speaker.waiting'))
    await again(); check(`${name}: the opening plays by itself and ends`, await held() && await over()); await b.shot('rest')
    await b.go('/'); await b.until(() => !!document.querySelector('.live')); check(`${name}: it does not play twice`, !(await b.run(() => !!document.querySelector('.skipper'))))
    await again(); const ready = await held(); await b.run(() => { window.sound = []; const real = AudioContext.prototype.resume; AudioContext.prototype.resume = function () { const t = performance.now(); return real.call(this).then(() => { window.sound.push(`started after ${Math.round(performance.now() - t)} ms`) }) } }); await b.tap('.stage'); check(`${name}: a tap anywhere brings the music`, await b.until(() => !!document.querySelector('.speaker.on')), JSON.stringify([ready, await b.run(() => [window.sound, document.querySelector('.hero')?.className, document.querySelector('.speaker')?.className])]))
    // A phone whose sound takes 2 seconds to start, longer than the picture waits, still gets its music from the first tap.
    await again(); await held(); await b.run(() => { const real = AudioContext.prototype.resume; AudioContext.prototype.resume = function () { return new Promise((r) => setTimeout(r, 2000)).then(() => real.call(this)) } }); await b.tap('.stage'); check(`${name}: a slow phone gets the music too`, await b.until(() => !!document.querySelector('.speaker.on')))
    await over(); await sleep(3500); check(`${name}: no speaker once the music is over`, !(await b.run(() => !!document.querySelector('.speaker'))))
    await again(); await held(); await b.click('Skip'); check(`${name}: Skip shows the page`, await over())
    await again(); await held(); await b.tap('.speaker'); check(`${name}: the speaker brings it too`, await b.until(() => !!document.querySelector('.speaker.on')))
    await b.tap('.speaker'); check(`${name}: another tap mutes it`, await b.until(() => localStorage.getItem('sound') === 'off')); await over()
    await again(); check(`${name}: mute is remembered`, await b.until(() => !!document.querySelector('.speaker.off'))); await b.run(() => { localStorage.clear(); sessionStorage.setItem('opening', 'seen') })
    if (mobile) { await b.go('/'); await b.click('Menu'); await b.shot('menu') }
    await b.go('/admin/people'); check(`${name}: visitors are sent to sign in`, (await b.path()) === '/sign-in')
    await b.go('/register'); check(`${name}: registering asks for sign-in first`, (await b.path()) === '/sign-in')

    await b.enter(student); await b.see('Registration number'); check(`${name}: a new student goes to Register`, (await b.path()) === '/register')
    await b.type('input[placeholder="24BCE1234"]', '24b1'); await b.shot('register')
    check(`${name}: Save waits for a full form`, await b.run(() => [...document.querySelectorAll('button')].find((x) => x.innerText === 'Save').disabled))
    await b.type('input[name=name]', 'asha 2'); await b.type('input[placeholder="24BCE1234"]', reg.toLowerCase()); await b.click('Woman'); await b.type('input[name=phone]', '98765'); await sleep(100); check(`${name}: Save waits for a mobile number`, await b.run(() => [...document.querySelectorAll('button')].find((x) => x.innerText === 'Save').disabled)); await b.type('input[name=phone]', '+91 98765 43210'); await sleep(100); check(`${name}: Save waits for a proper name`, await b.run(() => [...document.querySelectorAll('button')].find((x) => x.innerText === 'Save').disabled)); await b.type('input[name=name]', 'asha rao'); await sleep(100); await b.shot('register-full'); await b.click('Save')
    check(`${name}: details are saved`, await b.see('Your details')); check(`${name}: reg. no. is shown in capitals`, (await b.text()).includes(reg)); check(`${name}: so is the name`, (await b.text()).includes('ASHA RAO')); await b.shot('dashboard')
    await b.go('/admin/people'); check(`${name}: a student cannot open Admin`, await b.see('No access'))
    check(`${name}: nor fetch it`, (await b.run(() => fetch('/api/admin/people').then((r) => r.status))) === 403)
    check(`${name}: scripts cannot read the session`, !(await b.run(() => document.cookie)).includes('yantra'))
    check(`${name}: nothing private is kept in the browser`, (await b.run(() => [...Object.keys(localStorage), ...Object.keys(sessionStorage)].filter((k) => !['sound', 'opening', 'announcement'].includes(k)).length)) === 0)
    await b.leave()

    await b.enter('admin.test@vit.ac.in'); await b.go('/admin/people'); check(`${name}: admin sees people`, await b.see('admin.test@vit.ac.in'))
    await b.type('input[type=search]', reg); check(`${name}: search finds the student`, await b.see('1 person')); await b.click('Edit'); await b.type('.more input[name=name]', 'asha r. rao'); await b.type('.more input[name=phone]', '90000 00007'); await sleep(100); await b.shot('people'); await b.run(() => document.querySelector('.more [type=submit]').click()); check(`${name}: an admin corrects their details`, await b.see('ASHA R. RAO') && await b.see('9000000007'))
    await b.type('input[placeholder="name@vit.ac.in"]', `j${id}${letters.toLowerCase()}@vit.ac.in`); await b.click('Give role'); check(`${name}: a judge is added`, await b.see('can now sign in as judge'))
    // An admin adds a track and a statement; visitors see them, but not a draft.
    const T = `Zed ${id}${letters}`
    const add = async (kind, fields, draft) => { await b.run((k) => { [...document.querySelectorAll(`[data-kind=${k}] button`)].find((x) => x.innerText.startsWith('Add a')).click() }, kind); await sleep(150); for (const [k, v] of Object.entries(fields)) await b.type(`[data-kind=${kind}] .item [name=${k}]`, v); if (draft) await b.run((k) => document.querySelector(`[data-kind=${k}] .item input[type=checkbox]`).click(), kind); await b.run((k) => document.querySelector(`[data-kind=${k}] .item [type=submit]`).click(), kind); return b.until((k) => !document.querySelector(`[data-kind=${k}] .item`), kind) }
    await b.go('/admin/content'); await b.see('Questions and answers'); check(`${name}: a track is added`, await add('tracks', { name: T, summary: 'About it' })); await b.see(T)
    const track = await b.run((t) => fetch('/api/admin/content').then((r) => r.json()).then((c) => c.tracks.find((x) => x.name === t).id), T)
    check(`${name}: a statement is added`, await add('statements', { track_id: track, title: `Shown ${T}`, body: 'Line one\nLine two' })); check(`${name}: a draft is added`, await add('statements', { track_id: track, title: `Draft ${T}`, body: 'x' }, true))
    check(`${name}: a date is added`, await add('timeline', { title: `Date ${T}`, starts_at: '2027-03-01T10:00' })); await b.shot('content')
    const code = await b.run((t) => fetch('/api/admin/content').then((r) => r.json()).then((c) => c.statements.find((x) => x.title === `Shown ${t}`).code), T); check(`${name}: its code comes from the track`, new RegExp(`^Z${id[0].toUpperCase()}-\\d\\d+$`).test(code), code)
    // The page takes an Excel file, shows what it changes, and saves only then. The file is the one the page itself gives.
    await b.go('/admin/content'); await b.see('Add many with Excel'); await b.run(async () => { const f = new File([await (await fetch('/api/admin/statements/sheet?now=1')).arrayBuffer()], 'now.xlsx'), d = new DataTransfer(), i = document.querySelector('input[name=sheet]'); d.items.add(f); i.files = d.files; i.dispatchEvent(new Event('change', { bubbles: true })) })
    check(`${name}: an Excel file is read back and changes nothing`, await b.see('This file changes nothing')); await b.run(() => document.querySelector('.sheet').scrollIntoView()); await b.shot('sheet')
    await b.go('/problem-statements'); check(`${name}: visitors see the statement`, await b.see(`Shown ${T}`)); check(`${name}: but not the draft`, !(await b.text()).includes(`Draft ${T}`)); await b.shot('cards')
    await b.run((c) => [...document.querySelectorAll('.card')].find((x) => x.innerText.includes(c)).click(), code); check(`${name}: it opens in full`, await b.until(() => document.querySelector('dialog')?.innerText.includes('Line two'))); await b.shot('reader')
    await b.run(() => document.querySelector('.rail button:last-child').click()); await sleep(200); check(`${name}: one track shows its own statements`, await b.run(() => document.querySelectorAll('.card').length === 1)); await b.shot('one-track')
    await b.go('/timeline'); check(`${name}: the date shows in Indian time`, await b.see('1 Mar 2027, 10:00')); await b.shot('dates')
    await b.run(async (t) => { const c = await (await fetch('/api/admin/content')).json(), del = (k, x) => fetch(`/api/admin/content/${k}/${x.id}`, { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: '{}' }); for (const k of ['statements', 'timeline', 'tracks']) for (const x of c[k].filter((x) => (x.name ?? x.title).includes(t))) await del(k, x) }, T)
    await b.go('/problem-statements'); check(`${name}: deleting removes it`, !(await b.text()).includes(T))
    for (const p of ['rounds', 'teams', 'panels', 'marks', 'hardware', 'winners', 'certificates', 'exports', 'safety']) { await b.go('/admin/' + p); check(`${name}: admin ${p} opens`, !(await b.text()).includes('could not be shown') && !(await b.run(() => !!document.querySelector('.notice.error')))); await b.shot('admin-' + p) }
    await b.go('/admin/log'); check(`${name}: it is in the log`, await b.see(`j${id}${letters.toLowerCase()}@vit.ac.in`)); await b.go('/admin/safety'); await b.see('Check for tampering'); await b.click('Check now'); check(`${name}: the log is intact`, await b.see('Everything matches')); await b.go('/admin/log'); await b.see(`j${id}`); await b.shot('log')
    await b.leave()
    for (const r of ['judge', 'display']) { await b.enter(r + '.test@vit.ac.in'); check(`${name}: ${r} signs in`, await b.see(r === 'judge' ? 'Judging' : 'Get ready')); await b.leave() }
    // Two refusals above are expected to show in the console; anything else is a fault.
    const odd = b.errors.filter((e) => !e.includes('status of 403') && !e.includes('status of 401')); check(`${name}: no errors in the browser`, odd.length === 0, odd.join('\n'))
  } catch (e) { check(`${name}: finished`, false, `${e.message}\n${await b.path()}\n${await b.text()}\n${b.errors.join('\n')}`); await b.shot('stopped') } finally { b.close() }
}
await Promise.all([walk('desktop', 1280, 800, false, 'BCE'), walk('phone', 375, 720, true, 'BIT')])
console.log(result.bad ? `${result.bad} failed` : 'All passed', OUT); process.exit(result.bad ? 1 : 0)
