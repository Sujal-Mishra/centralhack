import { Follower, change } from './score'
import { createStage } from '../src/stage/scene'
import { Speaker } from './sound'

// The full-length animation as one file, with sound. It loops: YANTRA, CENTRAL, HACK, VIT, 2027, the complete logo.
const HOLD = 2.8, MOVE = 4.6, EACH = HOLD + MOVE, LONGER = 1.8, WORDS = 6, TOTAL = EACH * WORDS + LONGER, FORM = 2.1
const canvas = document.querySelector('canvas')!, still = matchMedia('(prefers-reduced-motion: reduce)').matches
const pause = document.querySelector<HTMLButtonElement>('.pause')!, mute = document.querySelector<HTMLButtonElement>('.speaker')!
let t = -HOLD, playing = !still, drag: number | null = null

const speaker = new Speaker(true, (on) => { mute.setAttribute('aria-pressed', String(on)); mute.setAttribute('aria-label', on ? 'Mute' : 'Turn sound on') })
speaker.sound?.bed(1)
// YANTRA first comes together from loose pieces, which locks at the end of FORM. Then each change follows its hold.
const list = Array.from({ length: WORDS }, (_, n) => change(HOLD + n * EACH + (n === WORDS - 1 ? LONGER : 0), MOVE, (n + 1) % WORDS))
  .flat().concat([{ at: -HOLD + FORM * 0.9, kind: 'land', word: 0, long: FORM }]).sort((a, b) => a.at - b.at)
const follower = speaker.sound && new Follower(speaker.sound, list)
const mod = (v: number) => ((v % TOTAL) + TOTAL) % TOTAL
function draw(wrap: boolean) {
  const at = Math.max(0, t), n = Math.min(WORDS - 1, Math.floor(at / EACH)), f = Math.max(0, at - n * EACH - HOLD - (n === WORDS - 1 ? LONGER : 0)) / MOVE
  stage.progress((n + f) / WORDS, wrap)
}
const move = (by: number) => { if (still) return; const next = Math.max(0, t) + by; t = mod(next); draw(next !== t); follower?.seek(t) }

let stage: ReturnType<typeof createStage>
try {
  stage = createStage(canvas, {
    still, assemble: true,
    tick: (dt) => { if (!playing || drag !== null) return; t += dt; const wrap = t >= TOTAL; if (wrap) { t -= TOTAL; follower?.seek(t) } draw(true); follower?.follow(t) },
  })
  if (still) { stage.progress((WORDS - 1) / WORDS, true); pause.hidden = mute.hidden = true }
  stage.play(true)
  addEventListener('wheel', (e) => move(e.deltaY * 0.004), { passive: true })
  canvas.addEventListener('pointerdown', (e) => { if (e.pointerType !== 'mouse') drag = e.clientY })
  addEventListener('pointermove', (e) => { if (drag !== null) { move((drag - e.clientY) * 0.02); drag = e.clientY } })
  for (const end of ['pointerup', 'pointercancel']) addEventListener(end, () => { drag = null })
  pause.onclick = () => { playing = !playing; stage.play(playing); if (!playing) speaker.sound?.bed(0, 0.5); pause.textContent = playing ? 'Pause' : 'Play' }
  mute.onclick = () => speaker.press()
} catch {
  document.body.classList.add('flat'); pause.hidden = mute.hidden = true
}
