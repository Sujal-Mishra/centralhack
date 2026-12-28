import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import { STAFF, useMe } from '../api'
import wide from '../assets/logo-wide.webp'
import { Vit } from '../ui'

/** Small notes the browser keeps: whether the opening was seen this session, and whether sound is off. */
const recall = (s: () => Storage, k: string) => { try { return s().getItem(k) } catch { return null } }
const note = (s: () => Storage, k: string, v: string) => { try { s().setItem(k, v) } catch { /* private window */ } }
const moves = () => !matchMedia('(prefers-reduced-motion: reduce)').matches
const unseen = () => moves() && scrollY < 40 && recall(() => sessionStorage, 'opening') !== 'seen'
const TAPPED = 1200 // how long a slow phone may take to start sound after a tap, in milliseconds

/** The opening. Loose pieces form Central Hack 2027, which breaks up and becomes the Yantra logo, to music; after that the logo follows the scroll. A still of the logo stands in wherever the 3D cannot run. */
export function Hero({ closed }: { closed: boolean }) {
  const me = useMe().data, staff = me && me.role !== 'participant' ? STAFF[me.role] : null
  const area = useRef<HTMLElement>(null), canvas = useRef<HTMLCanvasElement>(null), act = useRef({ skip: () => {}, speaker: () => {} })
  const [live, setLive] = useState(false), [opening, setOpening] = useState(unseen), [sound, setSound] = useState<'none' | 'waiting' | 'on' | 'off'>('none')

  useEffect(() => {
    if (!moves()) return
    let gone = false, late = false, end = () => {}
    // On a slow connection, show the page rather than keep people waiting for the opening.
    const patience = setTimeout(() => { late = true; setOpening(false) }, 4000)
    const start = async () => {
      const [{ createStage }, { Speaker }, { place, REST, TOTAL }] = await Promise.all([import('../stage/scene'), import('../stage/sound'), import('../stage/score')])
      clearTimeout(patience)
      if (gone) return
      const first = !late && unseen(), voice = first ? new Speaker(recall(() => localStorage, 'sound') !== 'off') : null
      let state: 'starting' | 'playing' | 'done' = first ? 'starting' : 'done', t = 0, fading: ReturnType<typeof setTimeout> | undefined
      const scroll = () => { const r = area.current!; return Math.min(1, Math.max(0, scrollY / Math.max(1, r.offsetHeight - innerHeight))) }
      const quiet = () => { setSound('none'); voice?.close() }
      /** Plays from the top, with sound if the browser allows it by now. Without a tap it rarely does, so that wait is short. */
      const play = async (most = 300) => {
        state = 'starting'
        const heard = await voice!.start(most)
        if (gone || (state as string) === 'done') return
        t = 0; state = 'playing'; setSound(heard ? 'on' : voice!.on ? 'waiting' : 'off')
      }
      const finish = (jump: boolean) => {
        if (state === 'done') return
        const whole = t >= TOTAL
        state = 'done'; setOpening(false); note(() => sessionStorage, 'opening', 'seen')
        // Let the last chord ring out, then switch everything off.
        if (whole && voice!.playing) fading = setTimeout(quiet, 3200); else quiet()
        stage.progress(REST + scroll() * (1 - REST), jump)
      }
      /** Playing while the browser holds sound back: the first tap starts it again, with music. */
      const unheard = () => state === 'playing' && voice!.on && !voice!.playing
      const tap = (e: Event) => {
        const on = e.target as Element | null
        if (!unheard() || on?.closest?.('a, button')) return
        if (e instanceof KeyboardEvent) { if (['Tab', 'Escape', 'Shift', 'Control', 'Alt', 'Meta'].includes(e.key) || e.metaKey || e.ctrlKey || e.altKey) return; if (e.key === ' ') e.preventDefault() }
        play(TAPPED)
      }
      const moved = () => { if (state !== 'done') { if (scrollY > 40) finish(false) } else stage.progress(REST + scroll() * (1 - REST)) }
      end = () => voice?.close()
      const stage = createStage(canvas.current!, {
        taken: () => { const box = area.current!.querySelector('.stage')!.getBoundingClientRect(), y = (s: string) => area.current!.querySelector(s)!.getBoundingClientRect(); return [y('.vit').bottom - box.top, box.bottom - y('.call .button').top - 45] }, ready: () => setLive(true),
        tick: (dt) => {
          if (state === 'done') return
          if (state !== 'playing') return stage.progress(place(0), true)
          if (voice!.late) return void play()
          t = Math.max(t, voice!.time ?? t + dt)
          if (t >= TOTAL) finish(true); else stage.progress(place(t), true)
        },
      })
      stage.progress(first ? place(0) : REST, true); stage.play(true); setOpening(first)
      addEventListener('scroll', moved, { passive: true }); for (const e of ['pointerup', 'keydown']) addEventListener(e, tap)
      act.current = {
        skip: () => finish(true),
        speaker: () => {
          if (voice!.playing) voice!.mute(true)
          else { voice!.mute(false); if (state === 'playing' && voice!.time === null) play(TAPPED) }
          note(() => localStorage, 'sound', voice!.on ? 'on' : 'off'); setSound(voice!.on ? 'on' : 'off')
        },
      }
      end = () => { removeEventListener('scroll', moved); for (const e of ['pointerup', 'keydown']) removeEventListener(e, tap); stage.dispose(); clearTimeout(fading); voice?.close() }
      if (!first) return moved()
      moved(); if ((state as string) !== 'done') await play()
    }
    // Let the page itself settle first. If the 3D cannot start here, the still stays.
    const wait = setTimeout(() => start().catch(() => { end(); end = () => {}; setOpening(false); setSound('none') }), 60)
    return () => { gone = true; clearTimeout(wait); clearTimeout(patience); end(); act.current = { skip: () => {}, speaker: () => {} } }
  }, [])

  return (
    <section ref={area} className={`hero ${live ? 'live' : ''} ${opening ? 'opening' : ''}`}>
      <div className="stage">
        <canvas ref={canvas} aria-hidden="true" />
        <h1><img src={wide} width={1920} height={1080} fetchPriority="high" alt="Yantra, VIT Central Hack 2027. Ideas worth building." /></h1>
        <Vit />
        <div className="call">
          <Link className="button" to={staff ? staff.to : me ? '/dashboard' : closed ? '/sign-in' : '/register'}>{staff ? staff.open : me ? 'Go to your dashboard' : closed ? 'Sign in' : 'Register'}</Link>
        </div>
        {opening && <button type="button" className="button quiet skipper" onClick={() => act.current.skip()}>Skip</button>}
      </div>
      {sound !== 'none' && <button type="button" className={`speaker ${sound}`} onClick={() => act.current.speaker()} aria-pressed={sound === 'on'} aria-label="Sound" title={sound === 'on' ? 'Turn sound off' : 'Turn sound on'}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M3 9h4l5-4v14l-5-4H3z" />{sound === 'off' ? <path d="M16 9.5l5 5M21 9.5l-5 5" /> : <path className="waves" d="M15.5 9a4.2 4.2 0 0 1 0 6M18 6.5a7.8 7.8 0 0 1 0 11" />}</svg>
      </button>}
    </section>
  )
}
