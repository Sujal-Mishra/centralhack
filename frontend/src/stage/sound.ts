import { FORMED, LAND, RUSH } from './score'

const LOUD = 0.85
/** The instruments. Everything is made here from tones and noise: there are no audio files. Times are seconds from the start of the piece. */
const hz = (n: number) => 440 * 2 ** ((n - 69) / 12)

function kit(c: BaseAudioContext, start: number, room = 2.6, wetness = 0.4) {
  const rate = c.sampleRate, all: AudioScheduledSourceNode[] = []
  const out = new GainNode(c, { gain: LOUD }), glue = new DynamicsCompressorNode(c, { threshold: -13, knee: 10, ratio: 6, attack: 0.004, release: 0.18 })
  glue.connect(out).connect(c.destination)
  const hall = new AudioBuffer({ numberOfChannels: 2, length: rate * room, sampleRate: rate })
  for (let ch = 0; ch < 2; ch++) { const d = hall.getChannelData(ch); let low = 0; for (let i = 0; i < d.length; i++) { const x = i / d.length; low += (Math.random() * 2 - 1 - low) * (0.7 - 0.6 * x); d[i] = low * (1 - x) ** 3 } }
  const wet = new GainNode(c, { gain: wetness }); wet.connect(new ConvolverNode(c, { buffer: hall })).connect(glue)
  const hiss = new AudioBuffer({ length: rate * 2, sampleRate: rate }); { const d = hiss.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1 }

  const run = (n: AudioScheduledSourceNode, t: number, long: number) => { n.start(start + t); n.stop(start + t + long); all.push(n) }
  /** Loudness as points of [seconds, level], joined by straight lines. */
  const level = (points: [number, number][]) => { const g = new GainNode(c, { gain: 0 }); points.forEach(([t, v], i) => (i ? g.gain.linearRampToValueAtTime(v, start + t) : g.gain.setValueAtTime(v, start + t))); return g }
  /** A strike that dies away. */
  const hit = (t: number, v: number, fade: number, rise = 0.003) => { const g = new GainNode(c, { gain: 0 }), a = start + t; g.gain.setValueAtTime(0.0001, a); g.gain.exponentialRampToValueAtTime(v, a + rise); g.gain.exponentialRampToValueAtTime(0.0001, a + rise + fade); return g }
  const sweep = (p: AudioParam, points: [number, number][]) => points.forEach(([t, v], i) => (i ? p.exponentialRampToValueAtTime(v, start + t) : p.setValueAtTime(v, start + t)))
  const send = (n: AudioNode, hallToo = 1) => { n.connect(glue); if (hallToo) n.connect(new GainNode(c, { gain: hallToo })).connect(wet) }
  const noise = (t: number, long: number) => { const s = new AudioBufferSourceNode(c, { buffer: hiss, loop: true }); run(s, t, long); return s }
  const tone = (type: OscillatorType, f: number, t: number, long: number, detune = 0) => { const o = new OscillatorNode(c, { type, frequency: f, detune }); run(o, t, long); return o }
  const filter = (type: BiquadFilterType, frequency: number, Q = 0.7) => new BiquadFilterNode(c, { type, frequency, Q })
  const side = (pan: number) => new StereoPannerNode(c, { pan })

  return {
    level, send, tone, filter, side,
    /** A drum skin: a falling tone with a slap on top. */
    drum(t: number, v: number, from: number, to: number, fade: number, slap = 0.3, hallToo = 0.4) {
      const o = tone('sine', from, t, fade + 0.05); sweep(o.frequency, [[t, from], [t + 0.09, to]])
      const g = hit(t, v, fade); o.connect(g); send(g, hallToo)
      if (!slap) return
      const s = hit(t, v * slap, 0.07); noise(t, 0.1).connect(filter('lowpass', 1800)).connect(s); send(s, hallToo)
    },
    /** A cymbal rolled with soft mallets, swelling into a moment and ringing on after it. */
    cymbal(t0: number, t1: number, v: number) {
      const g = level([[t0, 0], [t0 + (t1 - t0) * 0.6, v * 0.3], [t1, v], [t1 + 0.4, v * 0.45], [t1 + 2, 0]]), long = t1 - t0 + 2.05
      const n = noise(t0, long); for (const [f, q] of [[4100, 2], [6300, 2.5], [9200, 2]]) n.connect(filter('bandpass', f, q)).connect(g)
      send(g, 0.8)
    },
    /** Several detuned voices through one opening filter. */
    voices(notes: number[], type: OscillatorType, points: [number, number][], open: [number, number][], spread = 9, hallToo = 0.8) {
      const f = filter('lowpass', open[0][1], 0.8), g = level(points), t = points[0][0], long = points[points.length - 1][0] - t
      sweep(f.frequency, open); f.connect(g); send(g, hallToo)
      for (const n of notes) for (const d of [-spread, 0, spread]) { const p = side(d / 14); tone(type, hz(n), t, long + 0.05, d).connect(p).connect(f) }
    },
    piece: { out, stop() { out.gain.setTargetAtTime(0, c.currentTime, 0.04); setTimeout(() => { all.forEach((n) => { try { n.stop() } catch { /* already over */ } }); out.disconnect() }, 250) } },
  }
}
type K = ReturnType<typeof kit>

/** People singing "ah": many voices through the three tones of an open mouth. */
function sing(k: K, notes: number[], points: [number, number][]) {
  const t = points[0][0], long = points[points.length - 1][0] - t, g = k.level(points), mouth = [[730, 1, 7], [1090, 0.55, 9], [2500, 0.25, 9]].map(([f, a, q]) => { const b = k.filter('bandpass', f, q), v = k.level([[t, a * 2.4]]); b.connect(v).connect(g); return b })
  for (const n of notes) for (const d of [-13, -4, 6, 14]) { const o = k.tone('sawtooth', hz(n), t, long + 0.05, d), p = k.side(d / 18), sway = k.tone('sine', 4.6 + d / 30, t, long + 0.05), much = k.level([[t, 0], [t + long * 0.4, 9]]); sway.connect(much).connect(o.detune); o.connect(p); mouth.forEach((m) => p.connect(m)) }
  k.send(g, 1.2)
}
const choir = (k: K, from: number, chords: number[][], each: number) => chords.forEach((notes, i) => { const t = from + i * each; sing(k, notes, [[t, 0], [t + 0.22, 0.05 + i * 0.03], [t + each - 0.05, 0.06 + i * 0.035], [t + each + 0.1, 0]]) })

/** A quiet lead-in under the first words, then racing strings and a choir: short bowed notes that climb and tighten, then the whole choir opens on the logo. */
function strings(c: BaseAudioContext, start: number) {
  const k = kit(c, start, 3.2, 0.55), u = 0.15
  const bow = (t: number, n: number, v: number, pan: number) => { const f = k.filter('lowpass', 1500 + v * 9000, 1), g = k.level([[t, 0], [t + 0.018, v], [t + 0.07, v * 0.45], [t + 0.17, 0]]), p = k.side(pan); for (const d of [-9, 1, 10]) k.tone('sawtooth', hz(n), t, 0.2, d).connect(f); f.connect(g).connect(p); k.send(p, 0.7) }
  // The same choir and strings, held low, grow until the piece itself starts.
  sing(k, [50, 57, 62], [[0, 0], [0.5, 0.03], [RUSH - 0.4, 0.05], [RUSH + 0.15, 0]])
  k.voices([38, 50, 57], 'sawtooth', [[0, 0], [0.2, 0.025], [RUSH - 0.2, 0.05], [RUSH + 0.2, 0]], [[0, 400], [RUSH, 1800]])
  k.cymbal(0.6, FORMED, 0.05)
  k.drum(FORMED, 0.35, 95, 36, 0.9, 0.1, 0.5)
  // D minor, B flat, G minor, A: four notes to a chord, violins above and cellos below.
  const bars = [[62, 69, 65, 69], [62, 70, 65, 70], [62, 70, 67, 74], [64, 73, 69, 76]]
  bars.flat().forEach((n, i) => { const t = RUSH + i * u, v = (i % 4 ? 0.055 : 0.085) * (0.7 + i / 24); bow(t, n, v, -0.45); bow(t, n + 12, v * 0.6, 0.45); if (i % 2 === 0) bow(t, [38, 34, 43, 45][i >> 2], v * 1.5, 0.1) })
  choir(k, RUSH, [[62, 69], [62, 70], [67, 74], [69, 76]], 0.6)
  k.cymbal(RUSH + 1.2, LAND, 0.13)
  k.drum(LAND, 0.75, 95, 36, 1.3, 0.15, 0.4)
  sing(k, [50, 62, 66, 69, 74, 78], [[LAND, 0], [LAND + 0.05, 0.17], [LAND + 0.9, 0.12], [LAND + 2.8, 0]])
  k.voices([38, 50, 57, 62, 66, 74, 81], 'sawtooth', [[LAND, 0], [LAND + 0.03, 0.07], [LAND + 0.8, 0.045], [LAND + 2.6, 0]], [[LAND, 4500], [LAND + 2.6, 500]])
  return k.piece
}

/** The opening's music in the page. Browsers hold sound back until the first tap, click or key. */
export class Speaker {
  #ctx: AudioContext | null = null
  #music: ReturnType<typeof strings> | null = null
  #zero = 0
  #hide = () => { if (document.hidden) this.#ctx?.suspend(); else if (this.#music) this.#ctx?.resume() }

  constructor(public on: boolean) {
    try { this.#ctx = new AudioContext({ latencyHint: 'interactive' }) } catch { return } // no sound on this device; everything else still works
    document.addEventListener('visibilitychange', this.#hide)
  }
  get playing() { return this.on && !!this.#music }
  /** Sound has come free, but nothing is playing yet: it took longer to start than the picture waited. */
  get late() { return this.on && !this.#music && this.#ctx?.state === 'running' }
  /** Seconds into the music, as heard. Null when there is none to follow. */
  get time() { return this.#music && this.#ctx?.state === 'running' ? this.#ctx.currentTime - (this.#ctx.outputLatency || 0) - this.#zero : null }
  /** Starts the music from the top. False if there is no sound within `most` milliseconds. */
  async start(most: number) {
    const c = this.#ctx
    if (!c || !this.on) return false
    if (c.state !== 'running') await Promise.race([c.resume().catch(() => {}), new Promise((done) => setTimeout(done, most))])
    if ((c.state as string) !== 'running') return false
    this.#music?.stop(); this.#zero = c.currentTime + 0.05; this.#music = strings(c, this.#zero)
    return true
  }
  mute(off: boolean) { this.on = !off; if (this.#music) this.#music.out.gain.value = off ? 0 : LOUD }
  /** Fades out, then lets go of the sound device. */
  close() {
    document.removeEventListener('visibilitychange', this.#hide)
    const c = this.#ctx; this.#ctx = null
    if (c) { this.#music?.stop(); this.#music = null; setTimeout(() => c.close().catch(() => {}), 500) }
  }
}
