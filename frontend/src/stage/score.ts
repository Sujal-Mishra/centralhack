/** The opening in seconds. Loose pieces race in and are CENTRAL HACK 2027 at FORMED; from BREAK those words break up and race again, with the music from RUSH, and are the whole logo at LAND. The page takes over at TOTAL while the last chord rings on. */
export const FORMED = 1.8, RUSH = 4.6, LAND = RUSH + 2.4, TOTAL = LAND + 0.35
const BREAK = 2.9
/** The complete logo: two of the three steps through the words. */
export const REST = 2 / 3
const clamp = (v: number) => Math.min(1, Math.max(0, v))
/** The last 0.12 of a step: a word locking together at `to`. */
const lock = (t: number, to: number) => 0.12 * clamp((t - to) / 0.3)

/** Where the picture is at time `t`: loose pieces at 0, the first words, the complete logo from LAND on. */
export const place = (t: number) => (0.42 + 0.46 * clamp(t / FORMED) ** 1.5 + lock(t, FORMED) + 0.88 * clamp((t - BREAK) / (LAND - BREAK)) ** 1.15 + lock(t, LAND)) / 3
