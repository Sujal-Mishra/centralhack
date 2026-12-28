import { CAPTION } from './caption'

export type Point = readonly [number, number]
export type Part = { points: Point[]; holes?: Point[][] }
export type Glyph = { width: number; parts: Part[] }

/** One line of the logo. `small` uses the font's second set of letters, `caption` spaces those out. */
export type Row = { text: string; fit?: boolean; style?: 'small' | 'caption'; /** Lines to stack on the left, with `text` as tall as all of them on the right. */ beside?: Row[] }
/** What the metal builds, one entry after another. */
export type Words = Row[][]
export type Placed = { parts: Part[]; scale: number; row: number }

/** A set of letters: the gap between them, and closer pairs such as the overhanging T and A. */
export type Font = { glyphs: Record<string, Glyph>; gap: number; space?: number; pairs?: Record<string, number>; smooth?: boolean; /** Slim rings behind the letters in place of gears. */ plain?: boolean; small?: Font; caption?: Font }

/** Places rows of letters around the origin. A `fit` row is scaled to the width of the first row. */
export function layout(rows: Row[], base: Font): { letters: Placed[]; width: number; height: number } {
  const after = (font: Font, text: string, i: number) => (text[i] === ' ' ? (font.space ?? 5) : font.glyphs[text[i]].width + font.gap + (font.pairs?.[text.slice(i, i + 2)] ?? 0))
  const fonts = rows.map((r) => (r.style && base[r.style]) || base)
  const measure = (r: Row, n: number) => [...r.text].reduce((w, _, i) => w + after(fonts[n], r.text, i), -fonts[n].gap)
  const main = Math.max(...rows.map((r, n) => (r.fit || r.beside ? 0 : measure(r, n))))
  // Beside a stack of lines, the text on the right shrinks until both are equally tall.
  const LINE = 1.5, SIDE = 3.4
  const width = (r: Row) => { const f = (r.style && base[r.style]) || base; return [...r.text].reduce((w, _, i) => w + after(f, r.text, i), -f.gap) }
  const share = (r: Row, n: number) => { const each = r.beside!.reduce((s, l) => s + 10 / width(l), 0), gaps = LINE * (r.beside!.length - 1); return ((main - SIDE) * each + gaps) / (10 + measure(r, n) * each) }
  const sizes = rows.map((r, n) => (r.beside ? share(r, n) : r.fit ? main / measure(r, n) : 1))
  const height = sizes.reduce((h, s, i) => h + 10 * s + (i ? 2.6 : 0), 0)
  const letters: Placed[] = []
  let top = height / 2
  rows.forEach((r, n) => {
    const s = sizes[n], w = measure(r, n) * s, font = fonts[n]
    let x = -w / 2
    if (r.beside) {
      x = main / 2 - w
      const room = main - SIDE - w
      let y = top
      for (const l of r.beside) {
        const k = room / width(l), line = layout([{ ...l, fit: false }], base)
        const move = ([a, b]: Point): Point => [-main / 2 + room / 2 + a * k, y - 5 * k + b * k]
        for (const g of line.letters) letters.push({ row: n, scale: k, parts: g.parts.map((p) => ({ points: p.points.map(move), holes: p.holes?.map((h) => h.map(move)) })) })
        y -= 10 * k + LINE
      }
    }
    ;[...r.text].forEach((c, i) => {
      if (c === ' ') { x += (font.space ?? 5) * s; return }
      const move = ([a, b]: Point): Point => [x + a * s, top - 10 * s + b * s]
      letters.push({ row: n, scale: s, parts: font.glyphs[c].parts.map((p) => ({ points: p.points.map(move), holes: p.holes?.map((h) => h.map(move)) })) })
      x += after(font, r.text, i) * s
    })
    top -= 10 * s + 2.6
  })
  return { letters, width: main, height }
}

// Solid angular blocks on the 10-unit-high grid, opened only by narrow wedges.
// A small `a` is the closing A of YANTRA.

const one = (width: number, points: Point[], ...holes: Point[][]): Glyph => ({ width, parts: [{ points, holes }] })

const SLABS: Record<string, Glyph> = {
  Y: one(12.4, [[0, 10], [4.6, 10], [6.4, 6.6], [8.6, 10], [12.9, 10], [8.5, 3.2], [8.5, 0], [4.1, 0], [4.1, 3.2]]),
  A: one(12.8, [[0, 0], [5.2, 10], [8.4, 10], [12.8, 0], [8.4, 0], [6.7, 3.9], [4.7, 0]]),
  a: one(13, [[0, 0], [6, 10], [11.4, 10], [13, 0], [8.7, 0], [8.1, 2.5], [6.2, 2.5], [4.7, 0]], [[6.6, 4.5], [8.2, 7.6], [9.6, 7.6], [9.1, 4.5]]),
  N: one(11.6, [[0, 0], [0, 10], [4.4, 10], [7.6, 5.2], [7.6, 10], [11.6, 12.4], [11.6, 0], [7.2, 0], [4, 4.8], [4, 0]]),
  T: one(12, [[0, 10], [12, 10], [10.5, 6.8], [8.1, 6.8], [8.1, 0], [3.9, 0], [3.9, 6.8], [1.5, 6.8]]),
  R: one(12, [[0, 0], [0, 10], [8.4, 10], [11.4, 7.6], [11.4, 5.4], [9, 3.7], [12.4, 0], [7.4, 0], [5.4, 2.6], [4.2, 2.6], [4.2, 0]], [[4.2, 5.7], [5.3, 7.3], [8.1, 7.3], [7, 5.7]]),
  V: one(12.4, [[0, 10], [4.4, 10], [6.3, 4.4], [8.2, 10], [12.4, 10], [8.3, 0], [4.1, 0]]),
  I: one(4.2, [[0, 0], [0, 10], [4.2, 10], [4.2, 0]]),
  C: one(10.6, [[2.8, 0], [0, 2.8], [0, 7.2], [2.8, 10], [10.6, 10], [8.9, 6.4], [4.4, 6.4], [4.4, 3.6], [8.9, 3.6], [10.6, 0]]),
  E: one(10, [[0, 0], [0, 10], [10, 10], [8.7, 7.2], [4.2, 7.2], [4.2, 6.2], [8.2, 6.2], [8.2, 3.8], [4.2, 3.8], [4.2, 2.8], [8.7, 2.8], [10, 0]]),
  L: one(9.6, [[0, 0], [0, 10], [4.2, 10], [4.2, 3.4], [8, 3.4], [9.6, 0]]),
  H: one(11.4, [[0, 0], [0, 10], [4.2, 10], [4.2, 6.4], [7.2, 6.4], [7.2, 10], [11.4, 10], [11.4, 0], [7.2, 0], [7.2, 3.4], [4.2, 3.4], [4.2, 0]]),
  K: one(11.8, [[0, 0], [0, 10], [4.2, 10], [4.2, 6.4], [6.9, 10], [11.8, 10], [7.9, 5], [11.8, 0], [6.9, 0], [4.2, 3.6], [4.2, 0]]),
  '2': one(10.4, [[0, 0], [0, 3], [6.1, 6.3], [6.1, 7], [1.5, 7], [0, 10], [7.8, 10], [10.4, 7.8], [10.4, 5.4], [6.4, 3.1], [8.9, 3.1], [10.4, 0]]),
  '0': one(11, [[2.6, 0], [0, 2.6], [0, 7.4], [2.6, 10], [8.4, 10], [11, 7.4], [11, 2.6], [8.4, 0]], [[4.1, 3], [4.1, 5.4], [6.9, 7], [6.9, 4.6]]),
  '7': one(10.2, [[0, 10], [10.2, 10], [10.2, 7.4], [6.3, 0], [1.4, 0], [5.1, 6.9], [1.5, 6.9]]),
}

/** The Yantra 2027 lettering. */
export const LETTERS: Font = {
  glyphs: SLABS, gap: 0.9, plain: true, pairs: { YA: -2.9, AN: 0, NT: 0, TR: -0.3, Ra: -1, RA: -1, VI: -0.4, IT: -0.2, AC: -0.6, HA: 0, AL: 0.1, '27': -0.2 },
  small: { glyphs: CAPTION, gap: 1.5, space: 9 },
  caption: { glyphs: CAPTION, gap: 3.4, space: 14 },
}

/** Letters of the first words that are in the logo too, and fly there whole: which letter, which letter it becomes, how much later it leaves, how high and how near it passes. */
export const FLIERS = [{ from: 8, to: 1, late: 0.16, high: 12, near: 16 }, { from: 5, to: 5, late: 0, high: 0, near: 9 }, { from: 4, to: 4, late: 0.04, high: 0, near: 8 }, { from: 3, to: 3, late: 0.08, high: 0, near: 8 }, { from: 2, to: 2, late: 0.12, high: 0, near: 9 }]

/** What the metal builds, in order: the first words (stacked on a screen taller than wide), the complete logo, and YANTRA alone. */
export const words = (tall: boolean): Words => [
  (tall ? ['CENTRAL', 'HACK', '2027'] : ['CENTRAL HACK', '2027']).map((text) => ({ text })),
  [{ text: 'YANTRa' }, { text: '2027', beside: [{ text: 'VIT CENTRAL HACK', style: 'small' }, { text: 'IDEAS WORTH BUILDING', style: 'caption' }] }],
  [{ text: 'YANTRa' }],
]
