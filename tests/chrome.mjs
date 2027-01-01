// Drives Google Chrome for the browser tests.
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export const SITE = process.env.SITE ?? 'http://localhost:3300', OUT = process.argv[2] ?? mkdtempSync(join(tmpdir(), 'yantra-shots-'))
mkdirSync(OUT, { recursive: true })
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
export const result = { bad: 0 }
export const check = (what, ok, extra = '') => { console.log(ok ? 'ok   ' : 'FAIL ', what, ok ? '' : extra); if (!ok) result.bad++ }

function chromeBin() {
  if (process.env.CHROME_BIN) return process.env.CHROME_BIN
  const fixed = [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  ]
  for (const p of fixed) if (existsSync(p)) return p
  const sep = process.platform === 'win32' ? ';' : ':'
  const names = process.platform === 'win32' ? ['chrome.exe'] : ['google-chrome', 'chromium', 'chromium-browser', 'chrome']
  for (const dir of (process.env.PATH ?? '').split(sep)) {
    for (const n of names) { const p = join(dir, n); if (dir && existsSync(p)) return p }
  }
  throw new Error('Chrome/Chromium binary not found; set CHROME_BIN')
}

export async function browser(name, width, height, mobile) {
  // Chrome picks a free port itself and writes it down, so tests running side by side never share a browser.
  const home = mkdtempSync(join(tmpdir(), 'ychr-'))
  const chrome = spawn(chromeBin(), ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${home}`, '--no-first-run', '--autoplay-policy=document-user-activation-required', '--enable-gpu', ...(process.platform === 'darwin' ? ['--use-angle=metal'] : []), 'about:blank'], { stdio: 'ignore' })
  let list; for (let i = 0; i < 60 && !list; i++) { try { list = await (await fetch(`http://127.0.0.1:${readFileSync(join(home, 'DevToolsActivePort'), 'utf8').split('\n')[0]}/json`)).json() } catch { await sleep(200) } }
  const ws = new WebSocket(list.find((x) => x.type === 'page').webSocketDebuggerUrl); await new Promise((r) => { ws.onopen = r })
  let n = 0; const wait = {}, errors = []
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id) wait[m.id]?.(m.result ?? m); else if (m.method === 'Runtime.exceptionThrown' || (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') || (m.method === 'Log.entryAdded' && m.params.entry.level === 'error')) errors.push(JSON.stringify(m.params).slice(0, 300)) }
  const send = (method, params = {}) => new Promise((r) => { wait[++n] = r; ws.send(JSON.stringify({ id: n, method, params })) })
  for (const d of ['Runtime', 'Log', 'Page']) await send(d + '.enable')
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile })
  const run = async (f, ...args) => { const r = await send('Runtime.evaluate', { expression: `(${f})(...${JSON.stringify(args)})`, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description); return r.result?.value }
  const text = () => run(() => document.body.innerText)
  const see = async (t, seconds = 5) => { for (let i = 0; i < seconds * 10; i++) { if ((await text())?.includes(t)) return true; await sleep(100) } return false }
  const b = {
    errors, run, see, text, send,
    go: async (path) => { await send('Page.navigate', { url: SITE + path }); for (let i = 0; i < 50; i++) { await sleep(100); if (await run(() => document.readyState === 'complete' && !!document.querySelector('h1') && !document.querySelector('.waiting:not(.speaker)'))) break } },
    until: async (f, ...a) => { for (let i = 0; i < 80; i++) { if (await run(f, ...a)) return true; await sleep(100) } return false },
    // A real press, which is what lets a browser play sound.
    tap: async (sel) => { const p = await run((s) => { const r = document.querySelector(s).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } }, sel); for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, ...p, button: 'left', clickCount: 1 }); await sleep(200) },
    // Chooses a file from disk, as a person would.
    file: async (sel, path) => { const d = await send('DOM.getDocument'), n = await send('DOM.querySelector', { nodeId: d.root.nodeId, selector: sel }); await send('DOM.setFileInputFiles', { nodeId: n.nodeId, files: [path] }) },
    key: async (text) => send('Input.insertText', { text }),
    // Makes some files fail to load, as they do once an update has renamed them.
    block: async (urls) => { await send('Network.enable'); await send('Network.setCacheDisabled', { cacheDisabled: true }); await send('Network.setBlockedURLs', { urls }) },
    drag: (from, to) => run((a, b) => { const f = document.querySelector(a), t = document.querySelector(b), dataTransfer = new DataTransfer(); f.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer })); return new Promise((r) => setTimeout(() => { t.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer })); t.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer })); f.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer })); r() }, 100)) }, from, to),
    pull: async (sel, dx, dy) => { const p = await run((s) => { const e = document.querySelector(s); e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } }, sel); await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...p, button: 'left', clickCount: 1 }); for (let i = 1; i <= 5; i++) await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x + (dx * i) / 5, y: p.y + (dy * i) / 5, button: 'left', buttons: 1 }); await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p.x + dx, y: p.y + dy, button: 'left' }) },
    path: () => run(() => location.pathname),
    click: (label) => run((l) => { const e = [...document.querySelectorAll('button, a, label')].find((x) => x.innerText.trim() === l && x.offsetParent); if (!e) throw new Error('nothing to click: ' + l); e.click() }, label),
    type: (sel, value) => run((s, v) => { const e = document.querySelector(s), d = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e), 'value'); d.set.call(e, v); e.dispatchEvent(new Event(e.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })) }, sel, value),
    shot: async (page) => {
      await sleep(250)
      const s = await send('Page.captureScreenshot', { format: 'jpeg', quality: 80, captureBeyondViewport: false }); writeFileSync(join(OUT, `${name}-${page}.jpg`), Buffer.from(s.data, 'base64'))
      const over = await run(() => document.documentElement.scrollWidth - innerWidth)
      check(`${name} ${page}: fits the screen`, over <= 0, `${over}px too wide`)
      if (mobile) { const small = await run(() => [...document.querySelectorAll('button, a.button, nav a, input:not([type=radio]), select')].filter((e) => e.offsetParent && e.type !== 'checkbox' && e.getBoundingClientRect().height < 43).map((e) => e.outerHTML.slice(0, 80))); check(`${name} ${page}: easy to tap`, small.length === 0, small.join(' ')) }
    },
    enter: async (email) => { await b.go('/sign-in'); await b.see('Test accounts'); await b.type('input[type=email]', email); await b.click('Sign in as this person'); for (let i = 0; i < 50 && (await b.path()) === '/sign-in'; i++) await sleep(100) },
    leave: () => run(() => fetch('/api/auth/sign-out', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }).then((r) => r.status)),
    close: () => { ws.close(); chrome.kill() },
  }
  return b
}
