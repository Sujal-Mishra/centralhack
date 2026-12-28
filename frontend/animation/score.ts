import type { Cue, Sound } from './sound'

/** When each word breaks up and the next one locks, for any pace. Six changes: the logo, then YANTRA, CENTRAL, HACK, VIT, 2027 and the logo again. */
export type Pace = { lead: number; move: number; rest: number }
/** The opening of the site: about 12 seconds. */
export const OPENING: Pace = { lead: 0.5, move: 1.5, rest: 0.36 }
const STEPS = 6

export const length = (p: Pace) => p.lead + STEPS * (p.move + p.rest)

/** Where the picture is at time `t`. It starts and ends on the complete logo. */
export function place(t: number, p: Pace) {
  const each = p.move + p.rest, n = Math.min(STEPS - 1, Math.max(0, Math.floor((t - p.lead) / each)))
  const f = Math.min(1, Math.max(0, (t - p.lead - n * each) / p.move))
  return (((STEPS - 1 + n) % STEPS) + f) / STEPS
}

/** The pieces leave at 16% of a change and are whole again at 86%; the sounds sit on exactly those moments. */
export const change = (start: number, move: number, word: number): Cue[] => [
  { at: start + move * 0.16, kind: 'break', word, long: move * 0.7 },
  { at: start + move * 0.86, kind: 'land', word, long: move },
]
export const cues = (p: Pace) => Array.from({ length: STEPS }, (_, n) => change(p.lead + n * (p.move + p.rest), p.move, n)).flat()

/** Plays cues by the picture's own clock, so sound cannot drift from it, even after a pause or a slow frame. */
export class Follower {
  #next = 0
  constructor(private sound: Sound, private list: Cue[]) {}
  seek(t: number) { const n = this.list.findIndex((c) => c.at > t); this.#next = n < 0 ? this.list.length : n }
  follow(t: number) {
    for (let c; (c = this.list[this.#next]) && c.at <= t + 0.12; this.#next++) if (c.at > t - 0.1) this.sound.play(c, Math.max(0, c.at - t))
  }
}
