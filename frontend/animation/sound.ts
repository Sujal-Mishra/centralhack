/** `word` counts the changes from 0; 5 is the complete logo. `long` is how long the movement lasts. */
export type Cue = { at: number; kind: 'break' | 'land'; word: number; long: number }

const NOTES = [73.42, 87.31, 98, 110, 130.81, 73.42] // D F G A C, and home to D
const METAL = [1, 1.49, 2.01, 2.76, 3.93, 5.4] // the uneven overtones of a struck plate

/** Every sound is made here from tones and noise. There are no audio files. */
export class Sound {
  out: GainNode
  #dry: GainNode; #wet: GainNode; #noise: AudioBuffer; #bed: GainNode; #running = false

  constructor(public ctx: BaseAudioContext) {
    const rate = ctx.sampleRate
    const limit = new DynamicsCompressorNode(ctx, { threshold: -14, knee: 10, ratio: 8, attack: 0.002, release: 0.25 })
    this.out = new GainNode(ctx, { gain: 0.8 })
    limit.connect(this.out).connect(ctx.destination)
    this.#dry = new GainNode(ctx); this.#dry.connect(limit)
    // A large dark hall: noise that dies away over three seconds.
    const hall = new AudioBuffer({ numberOfChannels: 2, length: rate * 3, sampleRate: rate })
    for (let c = 0; c < 2; c++) { const d = hall.getChannelData(c); let low = 0; for (let i = 0; i < d.length; i++) { const x = i / d.length; low += ((Math.random() * 2 - 1) - low) * (0.5 - 0.42 * x); d[i] = low * (1 - x) ** 3 } }
    this.#wet = new GainNode(ctx, { gain: 0.5 })
    this.#wet.connect(new ConvolverNode(ctx, { buffer: hall })).connect(limit)
    this.#noise = new AudioBuffer({ length: rate * 2, sampleRate: rate })
    const n = this.#noise.getChannelData(0); for (let i = 0; i < n.length; i++) n[i] = Math.random() * 2 - 1
    this.#bed = new GainNode(ctx, { gain: 0 }); this.#bed.connect(this.#dry); this.#bed.connect(this.#wet)
  }

  /** The low background under everything. 0 fades it out. */
  bed(level: number, seconds = 1.5) {
    const c = this.ctx
    if (!this.#running) {
      if (!level) return
      this.#running = true
      const low = new BiquadFilterNode(c, { type: 'lowpass', frequency: 190, Q: 3 })
      const sway = new OscillatorNode(c, { frequency: 0.07 }); sway.connect(new GainNode(c, { gain: 80 })).connect(low.frequency); sway.start()
      for (const [f, d, g] of [[36.71, 0, 0.5], [73.42, -7, 0.2], [73.42, 6, 0.2], [110, 3, 0.09]]) { const o = new OscillatorNode(c, { type: 'sawtooth', frequency: f, detune: d }); o.connect(new GainNode(c, { gain: g })).connect(low); o.start() }
      low.connect(this.#bed)
      // Air: a thin moving band of noise far behind.
      const air = new AudioBufferSourceNode(c, { buffer: this.#noise, loop: true }), band = new BiquadFilterNode(c, { type: 'bandpass', frequency: 900, Q: 2 })
      sway.connect(new GainNode(c, { gain: 500 })).connect(band.frequency); air.connect(band).connect(new GainNode(c, { gain: 0.03 })).connect(this.#bed); air.start()
    }
    this.#bed.gain.setTargetAtTime(level * 0.32, c.currentTime, seconds / 3)
  }

  /** The background starts with the first change and dies away once the complete logo is in place. */
  play(cue: Cue, wait: number) {
    if (cue.word === 0 && cue.kind === 'break') this.bed(1)
    if (cue.word === 5 && cue.kind === 'land') this.bed(0, 4)
    if (this.ctx.state !== 'running' && !(this.ctx instanceof OfflineAudioContext)) return
    const t = this.ctx.currentTime + wait
    if (cue.kind === 'land') this.#land(t, cue.word)
    else this.#fly(t, cue.word, cue.long)
  }

  #hush(node: AudioNode, t: number, peak: number, fade: number, rise = 0.003) {
    const g = new GainNode(this.ctx, { gain: 0 })
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(peak, t + rise); g.gain.exponentialRampToValueAtTime(0.0001, t + rise + fade)
    return node.connect(g)
  }
  #ring(t: number, note: number, peak: number, fade: number) {
    METAL.forEach((m, i) => {
      const o = new OscillatorNode(this.ctx, { frequency: note * m, detune: Math.random() * 8 - 4 }), long = fade / (1 + i * 0.45)
      const g = this.#hush(o, t, peak / (1 + i * 0.9), long, 0.01); g.connect(this.#dry); g.connect(this.#wet); o.start(t); o.stop(t + long + 0.1)
    })
  }
  /** The word lets go: a breath of air and a warm chord that swell together and melt into the next word. */
  #fly(t: number, word: number, long: number) {
    const c = this.ctx, last = word === 5, note = NOTES[word] * 2, side = word % 2 ? 0.6 : -0.6, end = t + long + 0.7
    const air = new AudioBufferSourceNode(c, { buffer: this.#noise, loop: true }), soft = new BiquadFilterNode(c, { type: 'lowpass', Q: 0.4, frequency: 160 })
    soft.frequency.setValueAtTime(160, t); soft.frequency.exponentialRampToValueAtTime(last ? 2200 : 1300, t + long * 0.75); soft.frequency.exponentialRampToValueAtTime(140, end)
    const pan = new StereoPannerNode(c, { pan: side }); pan.pan.setValueAtTime(side, t); pan.pan.linearRampToValueAtTime(-side, end)
    air.connect(soft).connect(this.#swell(t, last ? 0.2 : 0.14, long, end)).connect(pan); pan.connect(this.#dry); pan.connect(this.#wet); air.start(t, Math.random()); air.stop(end)
    // The chord glides into the note of the word that is forming.
    const from = NOTES[(word + 5) % 6] * 2, chord = this.#swell(t, last ? 0.075 : 0.055, long, end); chord.connect(this.#dry); chord.connect(this.#wet)
    for (const [m, d] of [[1, -5], [1, 5], [1.5, 0], [2, 3], [3, -3]]) {
      const o = new OscillatorNode(c, { type: 'triangle', detune: d })
      o.frequency.setValueAtTime(from * m, t); o.frequency.exponentialRampToValueAtTime(note * m, t + long * 0.8); o.connect(new GainNode(c, { gain: 1 / m })).connect(chord); o.start(t); o.stop(end)
    }
  }
  /** Rises and falls along smooth curves, with no edges to hear. */
  #swell(t: number, peak: number, long: number, end: number) {
    const g = new GainNode(this.ctx, { gain: 0 }), top = t + long * 0.8
    g.gain.setValueCurveAtTime(Float32Array.from({ length: 64 }, (_, i) => (peak * (1 - Math.cos((i / 63) * Math.PI))) / 2), t, top - t - 0.001)
    g.gain.setValueCurveAtTime(Float32Array.from({ length: 64 }, (_, i) => (peak * (1 + Math.cos((i / 63) * Math.PI))) / 2), top, end - top - 0.001)
    return g
  }
  /** The word is whole: a deep, rounded pulse and a soft metal ring. The complete logo gets the longest. */
  #land(t: number, word: number) {
    const last = word === 5, note = NOTES[word], c = this.ctx
    const sub = new OscillatorNode(c, { frequency: 92 }); sub.frequency.setValueAtTime(92, t); sub.frequency.exponentialRampToValueAtTime(last ? 36 : 44, t + 0.2)
    this.#hush(sub, t, last ? 0.85 : 0.6, last ? 2.6 : 1, 0.012).connect(this.#dry); sub.start(t); sub.stop(t + 2.8)
    const body = new AudioBufferSourceNode(c, { buffer: this.#noise }), low = new BiquadFilterNode(c, { type: 'lowpass', frequency: 420, Q: 0.4 })
    low.frequency.setValueAtTime(420, t); low.frequency.exponentialRampToValueAtTime(90, t + 0.3)
    const g = this.#hush(body.connect(low), t, last ? 0.5 : 0.32, 0.35, 0.012); g.connect(this.#dry); g.connect(this.#wet); body.start(t, Math.random()); body.stop(t + 0.5)
    this.#ring(t, note * 2, last ? 0.09 : 0.06, last ? 4 : 2.2)
    if (last) for (const m of [1.5, 2, 3]) this.#ring(t + 0.02, note * 2 * m, 0.035, 4.5)
  }
}

/** Sound in the page: browsers hold it back until the first tap, click or key, and it then joins in. */
export class Speaker {
  sound: Sound | null = null
  #ctx: AudioContext | null = null
  #first = (e: Event) => { if (this.on && !(e.target as Element | null)?.closest?.('.speaker')) this.wake() }
  #hide = () => { if (document.hidden) this.#ctx?.suspend(); else if (this.on) this.#ctx?.resume() }

  constructor(public on: boolean, private changed: (playing: boolean) => void) {
    try {
      this.#ctx = new AudioContext({ latencyHint: 'interactive' }); this.sound = new Sound(this.#ctx)
      this.#ctx.onstatechange = () => this.changed(this.playing)
      if (!on) this.#ctx.suspend()
    } catch { return } // no sound on this device; everything else still works
    for (const e of ['pointerup', 'keydown']) addEventListener(e, this.#first)
    document.addEventListener('visibilitychange', this.#hide)
  }
  get playing() { return this.on && this.#ctx?.state === 'running' }
  wake() { if (!document.hidden) this.#ctx?.resume() }
  /** A press on the speaker: starts sound that is still held back, otherwise switches it on or off. */
  press() {
    this.on = !this.playing
    if (this.on) this.wake(); else this.#ctx?.suspend()
    this.changed(this.playing)
    return this.on
  }
  close() {
    for (const e of ['pointerup', 'keydown']) removeEventListener(e, this.#first)
    document.removeEventListener('visibilitychange', this.#hide)
    if (this.#ctx) { this.#ctx.onstatechange = null; this.sound!.out.gain.setTargetAtTime(0, this.#ctx.currentTime, 0.1); const c = this.#ctx; setTimeout(() => c.close(), 500) }
  }
}
