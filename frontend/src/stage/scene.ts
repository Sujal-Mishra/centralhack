import {
  ACESFilmicToneMapping, BufferAttribute, BufferGeometry, Color, DirectionalLight, DoubleSide, ExtrudeGeometry, Group, HalfFloatType, MathUtils, Mesh, MeshBasicMaterial,
  MeshStandardMaterial, Path, PerspectiveCamera, PlaneGeometry, PMREMGenerator, PointLight, Scene, ShaderMaterial, Shape, ShapeUtils, TorusGeometry, Vector2, Vector3, WebGLRenderer, WebGLRenderTarget,
} from 'three'
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js'
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js'
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js'
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js'
import { mergeGeometries, toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { FLIERS, LETTERS, layout, words, type Placed, type Point } from './letters'

/** The colours of one metal: letter fronts and sides, glowing cuts, the rings, the lights it reflects and the rays behind. */
export type Metal = { face: string; body: string; edge: string; ring: string; lights: [string, string, string, string]; sun: string; lamp: string; ray: [number, number, number]; /** Glow of the letters themselves, so that deep colours stay readable in shade. */ lift?: number }
/** Brushed silver, a little lifted so the thin caption stays readable in shade. */
export const SILVER: Metal = { face: '#b4bcc8', body: '#3c434e', edge: '#dcebff', ring: '#3d434d', lights: ['#f6f9ff', '#dfe9fa', '#eef3fb', '#dfe8f8'], sun: '#f2f6ff', lamp: '#dfeaff', ray: [0.075, 0.095, 0.13], lift: 0.16 }
const FRONT = 1.5, BACK = -2.4

const clamp = (v: number) => Math.min(1, Math.max(0, v))
const smooth = (a: number, b: number, v: number) => { const t = clamp((v - a) / (b - a)); return t * t * (3 - 2 * t) }
const chance = (i: number, k: number) => { const s = Math.sin(i * 127.1 + k * 311.7) * 43758.5453; return s - Math.floor(s) }
const flat = (p: readonly Point[]) => p.map(([x, y]) => new Vector2(x, y))

// ---- Metal ------------------------------------------------------------------

function paint(g: BufferGeometry, c: Color) {
  const n = g.getAttribute('position').count, a = new Float32Array(n * 3)
  for (let i = 0; i < n; i++) c.toArray(a, i * 3)
  return g.setAttribute('color', new BufferAttribute(a, 3))
}

/** The finished word: bright bevelled faces on darker bodies. */
function solidWord(letters: Placed[], round: boolean, metal: Metal) {
  const face = new Color(metal.face), body = new Color(metal.body)
  const bits: BufferGeometry[] = [], seams: BufferGeometry[] = []
  for (const { parts, scale } of letters) for (const p of parts) {
    const shape = new Shape(flat(p.points)); shape.holes.push(...(p.holes ?? []).map((h) => new Path(flat(h))))
    const cut = (from: number, to: number, bevel: number, inset: number) => {
      const b = bevel * scale
      const g = new ExtrudeGeometry(shape, { depth: (to - from) * scale - 2 * b, bevelEnabled: true, bevelSize: b, bevelThickness: b, bevelOffset: -b - inset * scale, bevelSegments: 1 }).translate(0, 0, from * scale + b)
      return round ? toCreasedNormals(g, 0.5) : g // curved letters get smooth sides
    }
    bits.push(paint(cut(0.15, FRONT, 0.26, 0), face), paint(cut(BACK, -0.15, 0.1, 0.05), body))
    seams.push(cut(-0.2, 0.2, 0.02, 0.12))
  }
  const join = (list: BufferGeometry[]) => { const g = mergeGeometries(list)!; list.forEach((x) => x.dispose()); return g }
  return { solid: join(bits), seam: join(seams) }
}

type Poly = [number, number][]
/** Cuts a convex shape along a line; returns the pieces on each side. */
function split(poly: Poly, nx: number, ny: number, at: number): Poly[] {
  const sides: Poly[] = [[], []]
  poly.forEach((p, i) => {
    const q = poly[(i + 1) % poly.length], d = p[0] * nx + p[1] * ny - at, e = q[0] * nx + q[1] * ny - at
    if (d <= 1e-6) sides[0].push(p)
    if (d >= -1e-6) sides[1].push(p)
    if ((d < -1e-6 && e > 1e-6) || (d > 1e-6 && e < -1e-6)) { const t = d / (d - e), m: [number, number] = [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]; sides[0].push(m); sides[1].push(m) }
  })
  return sides.filter((s) => s.length > 2 && Math.abs(ShapeUtils.area(flat(s))) > 0.004)
}

/** The same word cut into shards. Each vertex knows its shard, so the graphics card moves them all, and whether its letter is one that can fly whole. */
function shardWord(letters: Placed[], round: boolean, metal: Metal, fly: number[]) {
  const face = new Color(metal.face), body = new Color(metal.body)
  const pos: number[] = [], normal: number[] = [], color: number[] = [], centre: number[] = [], seed: number[] = [], whole: number[] = []
  let id = 0, flies = 0
  const tri = (a: number[], b: number[], c: number[], n: number[], col: Color, mid: number[], inside: number) => {
    for (const v of [a, b, c]) { pos.push(...v); normal.push(...n); color.push(col.r, col.g, col.b); centre.push(...mid); seed.push(chance(id, 1), chance(id, 2), chance(id, 3), inside); whole.push(flies) }
  }
  for (const [n, { parts, scale }] of letters.entries()) for (const part of parts) {
    flies = fly.includes(n) ? 1 : 0
    const outer = flat(part.points), holes = (part.holes ?? []).map(flat)
    if (ShapeUtils.isClockWise(outer)) outer.reverse()
    holes.forEach((h) => { if (!ShapeUtils.isClockWise(h)) h.reverse() })
    const all = [outer, ...holes].flat()
    let polys: Poly[] = ShapeUtils.triangulateShape(outer, holes).map((t) => t.map((i) => [all[i].x, all[i].y]))
    for (const [angle, gap] of scale > 0.6 ? [[1.05, 1.7], [-0.6, 2.3]] : round ? [[1.05, 3.4], [-0.6, 3.4]] : [[1.05, 3.4]]) {
      const nx = Math.cos(angle), ny = Math.sin(angle), step = gap * scale
      polys = polys.flatMap((poly) => {
        const d = poly.map((p) => p[0] * nx + p[1] * ny)
        let bits = [poly]
        for (let k = Math.ceil(Math.min(...d) / step); k * step < Math.max(...d); k++) bits = bits.flatMap((b) => split(b, nx, ny, (k + (round ? 0 : (chance(k, 5) - 0.5) * 0.5)) * step))
        return bits
      })
    }
    // Curves triangulate into slivers. Those in the same cell of the cuts move as one shard.
    const cells = new Map<string, { id: number; x: number; y: number; n: number }>()
    for (const poly of polys) {
      if (ShapeUtils.area(flat(poly)) < 0) poly.reverse()
      let cx = poly.reduce((s, p) => s + p[0], 0) / poly.length, cy = poly.reduce((s, p) => s + p[1], 0) / poly.length, mine = 0
      if (round) {
        const cell = [[1.05, scale > 0.6 ? 1.7 : 3.4], [-0.6, scale > 0.6 ? 2.3 : 3.4]].map(([a, g]) => Math.floor((cx * Math.cos(a) + cy * Math.sin(a)) / (g * scale))).join()
        const had = cells.get(cell) ?? { id: (id += 2), x: cx, y: cy, n: 1 }
        cells.set(cell, had); cx = had.x; cy = had.y; mine = had.id
      }
      for (const [z0, z1, col] of [[BACK * scale, 0, body], [0, FRONT * scale, face]] as [number, number, Color][]) {
        if (round) id = z1 > 0 ? mine : mine - 1
        else id++
        const mid = [cx, cy, (z0 + z1) / 2]
        for (let i = 0; i < poly.length; i++) {
          const p = poly[i], q = poly[(i + 1) % poly.length], l = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1, n = [(q[1] - p[1]) / l, (p[0] - q[0]) / l, 0]
          tri([...p, z0], [...q, z0], [...q, z1], n, col, mid, 1); tri([...p, z0], [...q, z1], [...p, z1], n, col, mid, 1)
          if (i > 0 && i < poly.length - 1) { tri([...poly[0], z1], [...p, z1], [...q, z1], [0, 0, 1], col, mid, 0); tri([...poly[0], z0], [...q, z0], [...p, z0], [0, 0, -1], col, mid, 0) }
        }
      }
    }
  }
  const g = new BufferGeometry()
  for (const [name, data, n] of [['position', pos, 3], ['normal', normal, 3], ['color', color, 3], ['centre', centre, 3], ['seed', seed, 4], ['whole', whole, 1]] as [string, number[], number][]) g.setAttribute(name, new BufferAttribute(new Float32Array(data), n))
  return g
}

/** Metal whose shards leave their place as `go` rises from 0 to 1 and join a turning instrument of rings. */
function shardMetal({ edge, face, lift = 0 }: Metal) {
  const u = { go: { value: 0 }, fade: { value: 0 }, time: { value: 0 }, span: { value: 30 }, kind: { value: 0 }, hit: { value: new Vector3() }, kick: { value: 0 }, apart: { value: 0 }, edge: { value: new Color(edge) } }
  const m = new MeshStandardMaterial({ emissive: face, emissiveIntensity: lift, metalness: 1, roughness: 0.24, vertexColors: true, side: DoubleSide })
  m.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, u)
    s.vertexShader = s.vertexShader.replace('#include <common>', `#include <common>
      attribute vec3 centre; attribute vec4 seed; attribute float whole;
      uniform float go, fade, time, span, kind, kick, apart; uniform vec3 hit;
      varying float vHeat;
      mat3 spin(vec3 a, float t) { a = normalize(a); float s = sin(t), c = cos(t), o = 1. - c;
        return mat3(o*a.x*a.x+c, o*a.x*a.y+a.z*s, o*a.x*a.z-a.y*s, o*a.x*a.y-a.z*s, o*a.y*a.y+c, o*a.y*a.z+a.x*s, o*a.x*a.z+a.y*s, o*a.y*a.z-a.x*s, o*a.z*a.z+c); }
      vec3 instrument() {
        float a = seed.x * 6.2832, r = floor(seed.y * 5.);
        if (kind < .5) { // nested rings, each on its own axis
          vec3 p = vec3(cos(a + time * (.5 + r * .12)), sin(a + time * (.5 + r * .12)), (seed.z - .5) * .07) * (.38 + r * .13);
          return spin(vec3(sin(r * 2.1), cos(r * 1.3), .4), r * 1.1 + time * .55) * p;
        }
        if (kind < 1.5) { // a tunnel rushing at you
          float z = fract(seed.y + time * .22); a += time * .35 + z * 5.;
          return vec3(cos(a), sin(a), 0.) * (.62 + .2 * seed.z) + vec3(0., 0., z * 3.4 - 2.5);
        }
        // a double helix across the screen
        float x = seed.y * 2.6 - 1.3, h = x * 4.5 + time * 1.6 + step(.5, seed.z) * 3.1416;
        return vec3(x, sin(h) * .36, cos(h) * .36) + (seed.xzy - .5) * .1;
      }`)
      .replace('#include <beginnormal_vertex>', `
        float own = smoothstep(seed.z * .35, .65 + seed.z * .35, go);
        float near = kick * smoothstep(20., 0., distance(centre.xy, hit.xy));
        mat3 turn = spin(seed.xyz - .5 + .01, own * (6. + seed.x * 10.) + own * time * .8 + near * (1.5 + seed.y * 2.));
        vHeat = seed.w * clamp(own * 3. + near * 2., 0., 1.) * (.35 + .65 * seed.y);
        vec3 objectNormal = turn * normal;`)
      .replace('#include <begin_vertex>', `
        vec3 away = instrument() * span;
        vec3 burst = normalize(vec3(centre.xy * .06, .5) + seed.xyz - .5) * sin(own * 3.1416) * span * .3;
        vec3 at = mix(centre, away, own) + burst;
        at.z -= apart * smoothstep(0., .4, own) * span * .75; // loose pieces pass behind the letters that fly whole
        at += vec3((centre.xy - hit.xy) * .35, 7. + seed.x * 12.) * near;
        vec3 transformed = at + turn * (position - centre) * fade * (1. - own * .3) * (1. - whole * apart);`)
    s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\nvarying float vHeat; uniform vec3 edge;').replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += edge * vHeat * vHeat * .55;')
  }
  return { material: m, u }
}

/** A dark studio with long strip lights: this is what the metal reflects. */
function studio(renderer: WebGLRenderer, [top, side, front, floor]: Metal['lights']) {
  const room = new Scene(); room.background = new Color('#1b1a1a')
  const strip = (color: string, power: number, w: number, h: number, x: number, y: number, z: number) => { const m = new Mesh(new PlaneGeometry(w, h), new MeshBasicMaterial({ color: new Color(color).multiplyScalar(power), side: DoubleSide })); m.position.set(x, y, z); m.lookAt(0, 0, 0); room.add(m) }
  strip(top, 10, 16, 1.6, 0, 8, 6); strip(side, 2.4, 3, 14, -9, 0, 5); strip('#cfdcf2', 5, 1.6, 14, 10, 0, 1); strip('#ffffff', 2.2, 0.9, 16, 4, 1, 11); strip(front, 0.85, 13, 9, 1, 0, 13); strip(floor, 3, 14, 1.2, 0, -7, 7); strip('#8fa3c4', 1.6, 14, 3, 0, 2, -10)
  const maker = new PMREMGenerator(renderer), map = maker.fromScene(room, 0.02).texture
  maker.dispose(); room.traverse((o) => { if (o instanceof Mesh) { o.geometry.dispose(); o.material.dispose() } })
  return map
}

type Form = { solid: Mesh; seam: Mesh; shards: Mesh; u: ReturnType<typeof shardMetal>['u']; width: number; height: number }
export type Stage = { progress(p: number, jump?: boolean): void; play(on: boolean): void; dispose(): void }
export type Options = {
  /** Never moves; shows whatever `progress` was last given. */
  still?: boolean
  /** Starts as scattered shards that come together. */
  assemble?: boolean
  /** Pixels taken up at the top and the bottom. The letters fit themselves into what is left. */
  taken?: () => [number, number]
  /** Called once the first picture is on screen. */
  ready?: () => void
  /** Called before every frame with the seconds since the last one. Anything timed to the picture runs on this. */
  tick?: (dt: number) => void
}

/** Runs the scene in `canvas`. Progress 1/3 is the first of the words, 2/3 the complete logo and 1 the last; before 1/3 the first words are still coming together. */
export function createStage(canvas: HTMLCanvasElement, { still = false, assemble = false, taken, ready, tick }: Options = {}): Stage {
  const font = LETTERS, metal = SILVER, soft = false
  const small = matchMedia('(max-width: 800px)').matches || (navigator.hardwareConcurrency ?? 8) <= 4
  const renderer = new WebGLRenderer({ canvas, antialias: small, powerPreference: 'high-performance' })
  renderer.toneMapping = ACESFilmicToneMapping; renderer.toneMappingExposure = 1.2
  const scene = new Scene(), camera = new PerspectiveCamera(32, 1, 0.5, 600)
  scene.environment = studio(renderer, metal.lights)
  const sun = new DirectionalLight(metal.sun, 1.4), lamp = new PointLight(metal.lamp, 0, 0, 1.6)
  sun.position.set(-20, 30, 40); scene.add(sun, lamp)
  const steel = new MeshStandardMaterial({ emissive: metal.face, emissiveIntensity: metal.lift ?? 0, metalness: 1, roughness: 0.22, vertexColors: true })
  const light = new MeshBasicMaterial({ color: new Color(metal.edge).multiplyScalar(0.9) })

  // The backdrop: night blue with a cool light high on the right and slow rays.
  const sky = new ShaderMaterial({
    depthWrite: false, depthTest: false, uniforms: { time: { value: 0 }, aspect: { value: 1 }, flash: { value: 0 }, glow: { value: new Vector3(...metal.ray) } },
    vertexShader: 'varying vec2 v; void main() { v = position.xy; gl_Position = vec4(position.xy, 1., 1.); }',
    fragmentShader: `varying vec2 v; uniform float time, aspect, flash; uniform vec3 glow;
      void main() { vec2 p = vec2(v.x * aspect, v.y), l = p - vec2(aspect * .92, 1.15); float a = atan(l.y, l.x), d = length(l);
        vec3 c = mix(vec3(.0016, .002, .004), vec3(.0035, .0065, .014), smoothstep(1., -1.1, v.y));
        float ray = .5 + .5 * sin(a * 17. + time * .13) * sin(a * 29. - time * .09);
        c += glow * exp(-d * 1.9) * (.7 + .3 * ray) + vec3(.012, .011, .01) * ray * exp(-d * .9);
        c += vec3(.012, .012, .014) * flash * exp(-dot(p, p) * 1.3);
        c += (fract(sin(dot(gl_FragCoord.xy, vec2(12.99, 78.23))) * 43758.5) - .5) * .003;
        gl_FragColor = vec4(c, 1.);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  })
  const back = new Mesh(new PlaneGeometry(2, 2), sky); back.frustumCulled = false; back.renderOrder = -1; scene.add(back)

  // The great instrument turning behind the letters.
  const rings = new Group(); scene.add(rings)
  const dark = new MeshStandardMaterial({ color: metal.ring, metalness: 1, roughness: 0.42, envMapIntensity: 0.26 })
  for (let i = 0; i < 4; i++) {
    const r = 0.62 + i * 0.14, g = new Group()
    const ring = new Mesh(new TorusGeometry(r, 0.009, 8, 160), dark); ring.renderOrder = -0.6; g.add(ring)
    g.rotation.set(0.5 + i * 0.5, i * 0.7, 0); rings.add(g)
  }

  // The rings are drawn first and their depth forgotten, so that however near they swing they stay behind the letters.
  const forget = new Mesh(new PlaneGeometry(0.001, 0.001), new MeshBasicMaterial({ colorWrite: false, depthWrite: false }))
  forget.frustumCulled = false; forget.renderOrder = -0.5; forget.onBeforeRender = () => renderer.clearDepth(); scene.add(forget)

  let composer: EffectComposer | null = null
  if (!small) {
    composer = new EffectComposer(renderer, new WebGLRenderTarget(1, 1, { type: HalfFloatType, samples: 4 }))
    composer.addPass(new RenderPass(scene, camera)); composer.addPass(new UnrealBloomPass(new Vector2(1, 1), 0.22, 0.5, 1.1)); composer.addPass(new OutputPass())
  }

  let room = 0.86, raise = 0, tall: boolean | null = null
  type Flier = (typeof FLIERS)[number] & { before: Group; after: Group; a: Vector2; b: Vector2 }
  let fliers: Flier[] = []
  let forms: Form[] = [], ratio = Math.min(devicePixelRatio, canvas.clientWidth < 600 ? 2 : small ? 1.6 : 1.75) // a phone has few pixels, and needs them for the small lines
  const clear = () => { for (const f of new Set(forms)) { scene.remove(f.solid, f.seam, f.shards); f.solid.geometry.dispose(); f.seam.geometry.dispose(); f.shards.geometry.dispose(); (f.shards.material as MeshStandardMaterial).dispose() } for (const f of fliers) for (const g of [f.before, f.after]) { scene.remove(g); g.children.forEach((m) => (m as Mesh).geometry.dispose()) } forms = []; fliers = [] }
  const t2 = Math.tan(MathUtils.degToRad(camera.fov / 2))
  const reach = (f: Form) => Math.max((f.width * 0.58) / (t2 * camera.aspect), (f.height / 2 + 2.6) / (t2 * room))
  function resize() {
    const w = canvas.clientWidth, h = canvas.clientHeight
    if (!w || !h) return
    camera.aspect = w / h; camera.updateProjectionMatrix()
    if (taken) { const [top, bottom] = taken(); room = Math.max(0.3, (h - top - bottom) / h); raise = (bottom - top) / h }
    if (tall !== w / h < 1) { tall = w / h < 1; clear() }
    if (!forms.length) {
      const lines = words(tall).map((x) => layout(x, font).letters)
      /** One letter by itself, turning about its own middle. */
      const alone = ({ parts, ...rest }: Placed) => {
        const all = parts.flatMap((q) => q.points), mid = (i: 0 | 1) => (Math.min(...all.map((q) => q[i])) + Math.max(...all.map((q) => q[i]))) / 2, x = mid(0), y = mid(1), move = ([a, b]: Point): Point => [a - x, b - y]
        const s = solidWord([{ ...rest, parts: parts.map((q) => ({ points: q.points.map(move), holes: q.holes?.map((h) => h.map(move)) })) }], soft, metal), g = new Group()
        g.add(new Mesh(s.solid, steel), new Mesh(s.seam, light)); g.children.forEach((m) => { m.frustumCulled = false }); scene.add(g)
        return { g, at: new Vector2(x, y) }
      }
      fliers = FLIERS.map((f) => { const from = alone(lines[0][f.from]), to = alone(lines[1][f.to]); return { ...f, before: from.g, after: to.g, a: from.at, b: to.at } })
      forms = words(tall).map((x, n) => {
        const { letters, width, height } = layout(x, font), s = solidWord(letters, soft, metal), shard = shardMetal(metal)
        const f = { solid: new Mesh(s.solid, steel), seam: new Mesh(s.seam, light), shards: new Mesh(shardWord(letters, soft, metal, n > 1 ? [] : FLIERS.map((f) => (n ? f.to : f.from))), shard.material), u: shard.u, width, height }
        f.shards.frustumCulled = false; scene.add(f.solid, f.seam, f.shards)
        return f
      })
      forms.unshift(forms[forms.length - 1]) // the loose pieces the opening starts from
      // Draw every piece once now, hidden, so that no word stutters when it first appears.
      for (const f of fliers) f.before.visible = f.after.visible = true
      for (const f of forms) { f.solid.visible = f.seam.visible = f.shards.visible = true; f.solid.frustumCulled = f.seam.frustumCulled = false }
      renderer.setSize(8, 8, false); renderer.render(scene, camera)
    }
    sky.uniforms.aspect.value = camera.aspect
    renderer.setPixelRatio(ratio); renderer.setSize(w, h, false); composer?.setPixelRatio(ratio); composer?.setSize(w, h)
  }

  let goal = 0, p = 0, time = 0, playing = false, visible = true, frame = 0, last = 0, slow = 0, shown = false, kick = 0, touched = false
  const pointer = new Vector2(), lean = new Vector2(), hand = new Vector3(), hit = new Vector3()
  function onPlane(v: Vector2, out: Vector3) { out.set(v.x, v.y, 0.5).unproject(camera).sub(camera.position); return out.multiplyScalar(-camera.position.z / out.z).add(camera.position) }

  function pose(dt: number) {
    if (!forms.length) return
    p += (goal - p) * (1 - Math.exp(-dt * 7))
    const s = p * (forms.length - 1), from = Math.min(forms.length - 2, Math.floor(s)), f = s - from, A = forms[from], B = forms[from + 1]
    const go = smooth(0.12, 0.88, f), wild = Math.sin(go * Math.PI), distance = reach(A) + (reach(B) - reach(A)) * go
    const span = distance * t2 * Math.min(1.25, camera.aspect * 1.5)
    const born = still || !assemble ? 1 : smooth(0, 1, time / 2.1)
    kick *= Math.exp(-dt * 2.6); if (kick < 0.004) kick = 0
    const away = smooth(0.1, 0.62, f), here = 1 - smooth(0.38, 0.9, f), flying = from === 1 && away >= 0.0005 && here >= 0.0005 // from the first crack until the logo is whole

    for (const w of new Set(forms)) {
      let k = 1, size = 0
      if (w === A && f < 0.66) { k = away; size = 1 - smooth(0.52, 0.66, f) }
      if (w === B && f > 0.34) { k = here; size = smooth(0.34, 0.48, f) }
      if (from === 0 && w === A && born < 1) { k = Math.max(k, 1 - born); size = Math.min(size, smooth(0, 0.3, born)) }
      const whole = k < 0.0005 && !kick
      w.solid.visible = w.seam.visible = size > 0 && whole
      w.shards.visible = size > 0 && !whole
      w.u.go.value = k; w.u.fade.value = size; w.u.time.value = time; w.u.span.value = span; w.u.kind.value = Math.max(1, from) /* the tunnel twice, then the helix */; w.u.kick.value = kick; w.u.apart.value = flying ? 1 : 0; w.u.hit.value.copy(hit)
    }

    // Letters that both words share cross over whole, turning once.
    for (const l of fliers) {
      const v = clamp((f - 0.12 - l.late) / 0.52), t = v < 0.5 ? 4 * v * v * v : 1 - (2 - 2 * v) ** 3 / 2, arc = Math.sin(t * Math.PI), now = t < 0.25 ? l.before : l.after // it changes its cut while it is edge on
      l.before.visible = l.after.visible = false; now.visible = flying
      now.position.set(l.a.x + (l.b.x - l.a.x) * t, l.a.y + (l.b.y - l.a.y) * t + arc * l.high, arc * l.near)
      now.rotation.set(arc * 0.25, t * Math.PI * 2, (l.high ? 1 : 0.4) * Math.sin(t * Math.PI * 2) * 0.16)
    }

    lean.lerp(pointer, 1 - Math.exp(-dt * 3))
    const low = -distance * t2 * raise, drift = still ? 0 : 1, e = go * Math.PI * 2
    camera.position.set((lean.x * 0.26 + Math.sin(time * 0.35) * 0.1 * drift) * distance + Math.sin(e) * distance * 0.34, low + (lean.y * 0.12 + Math.sin(time * 0.27) * 0.05 * drift) * distance + wild * distance * 0.14, distance * (1 - wild * 0.26 + (1 - born) * 0.35))
    camera.up.set(Math.sin(e) * 0.12, 1, 0); camera.lookAt(0, low, 0); camera.updateMatrixWorld()
    // The studio lights turn, so highlights sweep across the metal.
    scene.environmentRotation.set(Math.sin(time * 0.31) * 0.22, Math.sin(time * 0.42) * 0.75 + go * Math.PI * 2, 0)
    if (!still) { onPlane(lean, hand); lamp.position.set(hand.x, hand.y, 9); lamp.intensity = touched ? 26 : 0 }
    rings.scale.setScalar(span * 1.9); rings.position.set(0, 0, -distance * 0.75 * (1 - wild * 0.45))
    rings.children.forEach((g, i) => { g.rotation.x = 0.5 + i * 0.5 + time * (0.05 + i * 0.012) + go * (i % 2 ? 2 : -2) * Math.PI; g.rotation.y = i * 0.7 + time * 0.07; g.children.forEach((c) => { c.rotation.z = time * (i % 2 ? 0.1 : -0.1) }) })
    sky.uniforms.time.value = time
    sky.uniforms.flash.value = wild + (1 - born) * 0.7 + kick * 0.5
  }

  function show(dt: number) { pose(dt); if (composer) composer.render(); else renderer.render(scene, camera); if (!shown) { shown = true; ready?.() } }
  function loop(now: number) {
    frame = 0
    const real = (now - last) / 1000 || 0.016, dt = Math.min(0.1, real); last = now; time += dt
    tick?.(dt)
    show(dt)
    // On a device that cannot keep up: no glow first, then fewer pixels.
    slow = real > 0.04 ? slow + 1 : Math.max(0, slow - 1)
    if (slow > 30) { slow = 0; if (composer && ratio <= 1.1) { composer.dispose(); composer = null } else if (ratio > 0.8) { ratio *= 0.78; resize() } }
    next()
  }
  const next = () => { if (playing && visible && !document.hidden && !still && !frame) frame = requestAnimationFrame(loop) }
  const wake = () => { last = performance.now(); next() }

  const place = (e: MouseEvent, out: Vector2) => { const r = canvas.getBoundingClientRect(); return out.set(((e.clientX - r.left) / r.width) * 2 - 1, 1 - ((e.clientY - r.top) / r.height) * 2) }
  const move = (e: PointerEvent) => { if (e.pointerType === 'mouse') { touched = true; place(e, pointer); pointer.clampScalar(-1, 1) } }
  const strike = (e: MouseEvent) => { if (still || (e.target as Element).closest('a, button')) return; onPlane(place(e, new Vector2()), hit); kick = 1 }
  const area = canvas.parentElement!
  const watch = new IntersectionObserver(([x]) => { visible = x.isIntersecting; if (visible) wake() })
  const fit = new ResizeObserver(() => { resize(); show(0) })
  watch.observe(canvas); fit.observe(canvas)
  addEventListener('pointermove', move, { passive: true }); area.addEventListener('click', strike); document.addEventListener('visibilitychange', wake)

  return {
    progress(v, jump) { goal = clamp(v); if (jump) p = goal; if (!playing && !still) { p = goal; show(0) } },
    play(on) { playing = on; wake() },
    dispose() {
      cancelAnimationFrame(frame); playing = false; watch.disconnect(); fit.disconnect()
      removeEventListener('pointermove', move); area.removeEventListener('click', strike); document.removeEventListener('visibilitychange', wake)
      clear(); scene.traverse((o) => { if (o instanceof Mesh) o.geometry.dispose() })
      for (const m of [steel, light, dark, sky, forget.material]) m.dispose()
      scene.environment?.dispose(); composer?.dispose(); renderer.dispose()
    },
  }
}
