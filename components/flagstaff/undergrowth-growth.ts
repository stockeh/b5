import { random } from "./undergrowth-forms";

// Whole winter shrubs grown as 3D skeletons, then split into a few
// clusters of stems that can be drawn at their own depth.

type Rand = () => number;
export type V = [number, number, number];
const TAU = Math.PI * 2;
const clamp01 = (x: number) => x < 0 ? 0 : x > 1 ? 1 : x;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const smooth = (x: number, a: number, b: number) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };
const norm = (v: V): V => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
const cross = (a: V, b: V): V => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const add = (a: V, b: V, k = 1): V => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
const sub = (a: V, b: V): V => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const gauss = (r: Rand) => (r() + r() + r() + r() - 2) * 1.73;
function tilt(d: V, angle: number, roll: number): V {
  const u = norm(cross(d, Math.abs(d[1]) < .9 ? [0, 1, 0] : [1, 0, 0])), v = cross(d, u);
  const c = Math.cos(angle), s = Math.sin(angle), cr = Math.cos(roll) * s, sr = Math.sin(roll) * s;
  return [d[0] * c + u[0] * cr + v[0] * sr, d[1] * c + u[1] * cr + v[1] * sr, d[2] * c + u[2] * cr + v[2] * sr];
}

// x0 y0 z0 x1 y1 z1 r0 r1 tone hue leaf unit seed
export const SEG = 13;

class Wood {
  d: number[] = [];
  unit = 0; seed = 0; units = 0;
  begin(r: Rand) { this.unit = this.units++; this.seed = r(); return this.unit; }
  seg(a: V, b: V, r0: number, r1: number, tone: number, hue: number, leaf = 0) {
    this.d.push(a[0], a[1], a[2], b[0], b[1], b[2], r0, r1, tone, clamp01(hue), leaf, this.unit, this.seed);
  }
}

// A curled, hanging dry leaf.
function dryLeaf(w: Wood, r: Rand, at: V, d: V, size: number, hue: number) {
  let ld = tilt(d, .5 + 1.1 * r(), r() * TAU);
  ld = norm([ld[0], ld[1] * .6 - .8, ld[2]]);
  const L = size * (.7 + .5 * r()), wd = L * (.14 + .12 * r()), tone = .75 + .5 * r(), h = hue + (r() - .5) * .35;
  let a = add(at, ld, L * .15);
  w.seg(at, a, .002, .002, .8, .5);
  const prof = [.45, 1, .9, .55, .12];
  for (let i = 0; i < 4; i++) {
    const b = add(a, ld, L / 4);
    w.seg(a, b, wd * prof[i], wd * prof[i + 1], tone * (i & 1 ? .9 : 1.05), h, 1);
    a = b; ld = norm([ld[0] + gauss(r) * .3, ld[1] - .12, ld[2] + gauss(r) * .3]);
  }
}

// A fine shoot with optional side twigs.
interface Twig { len: number; rad: number; angle: number; kink: number; lift: number; forks: number; fork: number; parts: number }
function twig(w: Wood, r: Rand, p: V, d: V, t: Twig, len: number, rad: number, tone: number, hue: number, depth: number, tips?: [V, V][]) {
  const n = t.parts, step = len / n, end = Math.max(t.rad * .5, rad * .45);
  let zig = r() < .5 ? 1 : -1;
  const side = norm(cross(d, [r() - .5, r() - .5, r() - .5]));
  for (let i = 0; i < n; i++) {
    if (r() < .75) zig = -zig;
    const k = t.kink * zig * (.4 + .8 * r());
    d = norm([d[0] + side[0] * k + gauss(r) * t.kink * .4, d[1] + side[1] * k + t.lift, d[2] + side[2] * k + gauss(r) * t.kink * .4]);
    const q = add(p, d, step);
    const r1 = mix(rad, end, (i + 1) / n);
    w.seg(p, q, mix(rad, end, i / n), r1, tone, hue + .15 * i / n);
    p = q;
    if (depth > 0 && i < n - 1 + (t.forks > 2 ? 1 : 0)) {
      let f = Math.floor(t.forks / n + r());
      while (f-- > 0) twig(w, r, p, tilt(d, t.angle * (.7 + .6 * r()), r() * TAU), { ...t, parts: Math.max(2, n - 1) },
        len * t.fork * (1 - .4 * i / n) * (.7 + .6 * r()), Math.max(t.rad * .8, r1 * .75), tone * (.9 + .2 * r()), hue + .08, depth - 1, tips);
    }
  }
  tips?.push([p, d]);
}

// ---- Space colonisation ----------------------------------------------

interface Habit {
  height: number; spread: number; base: number;
  stems: number; collar: number; crowns: number;
  attractors: number; step: number; reach: number; kill: number;
  lift: number; wander: number; inertia: number; splay: number;
  tip: number; pipe: number; girth: number;
  lobes: number; lobe: number; fill: number; profile: number; asym: number;
  hue: number;
  shoots: number; on: number; twig: Twig; depth: number;
  leaves?: number; leaf?: number; plumes?: number;
  suckers: number; dead: number;
  split?: number; // flow above which wood belongs to the trunk
}

function colonise(h: Habit, seed: number) {
  const r = random(seed), w = new Wood();
  const P: V[] = [], parent: number[] = [], unitOf: number[] = [];
  const node = (p: V, par: number, u: number) => { P.push(p); parent.push(par); unitOf.push(u); return P.length - 1; };
  const crown = h.height - h.base, bias = r() * TAU;
  const bx = Math.cos(bias) * h.asym * h.spread, bz = Math.sin(bias) * h.asym * h.spread;
  const lobes: number[][] = [];
  for (let i = 0; i < h.lobes; i++) {
    const a = i * 2.39996 + r() * 1.2, t = (i + r() * .8) / h.lobes;
    const d = h.spread * (.3 + .4 * r()) * (1 - .55 * t * t), s = h.spread * h.lobe * (.75 + .5 * r());
    lobes.push([Math.cos(a) * d + bx * t, h.base + crown * (.28 + .55 * t) + (r() - .5) * .2 * crown, Math.sin(a) * d + bz * t, s, Math.max(s * .8, crown * .24) * (.8 + .4 * r())]);
  }
  const A: V[] = [];
  for (let i = 0; i < h.attractors; i++) {
    let x: number, y: number, z: number;
    if (r() > h.fill) {
      const [cx, cy, cz, s, v] = lobes[i % lobes.length];
      const u = r() * 2 - 1, a = r() * TAU, q = Math.cbrt(.3 + .7 * r()), e = Math.sqrt(1 - u * u);
      x = cx + Math.cos(a) * e * q * s; y = cy + u * q * v; z = cz + Math.sin(a) * e * q * s;
    } else {
      const t = r(), a = r() * TAU;
      const env = h.profile < 1 ? .4 + .6 * Math.sin(Math.PI * (.15 + .7 * t)) : Math.sqrt(Math.max(0, 1 - (2 * t - 1) ** 2 * .9));
      const d = h.spread * env * Math.sqrt(r());
      x = Math.cos(a) * d + bx * t; z = Math.sin(a) * d + bz * t; y = h.base + t * crown;
    }
    const d = Math.hypot(x, z), lim = h.spread * 1.1;
    if (d > lim) { x *= lim / d; z *= lim / d; }
    A.push([x, Math.min(h.height, Math.max(h.base * .8 + .08, y)), z]);
  }
  const crowns: [number, number][] = [];
  for (let i = 0; i < h.crowns; i++) {
    const a = bias + i * TAU / h.crowns + r(), d = h.crowns > 1 ? h.collar * (.55 + .45 * r()) : 0;
    crowns.push([Math.cos(a) * d, Math.sin(a) * d]);
  }
  for (let i = 0; i < h.stems; i++) {
    const c = crowns[i % h.crowns], a = i * 2.39996 + r() * .8, d = h.collar * (h.crowns > 1 ? .4 : 1) * Math.sqrt(r());
    let p: V = [c[0] + Math.cos(a) * d, -.12, c[1] + Math.sin(a) * d];
    let n = node(p, -1, i);
    // Each stem heads for a lobe on its own side.
    let best = lobes[i % lobes.length], score = -1e9;
    for (const l of lobes) { const s = (l[0] * p[0] + l[2] * p[2]) / (h.collar + .05) + r() * 1.2 - (lobes.indexOf(l) === i % lobes.length ? -.5 : 0); if (s > score) { score = s; best = l; } }
    const [lx, ly, lz] = best, goal = h.base + crown * (.05 + .3 * r());
    const splay = h.splay * (.5 + r()), out = Math.atan2(p[2], p[0]);
    let dir = norm([(lx - p[0]) / ly + Math.cos(out) * splay, 1, (lz - p[2]) / ly + Math.sin(out) * splay]);
    while (p[1] < goal) {
      const want = norm([(lx - p[0]) / Math.max(.3, ly - p[1]) * .8, 1, (lz - p[2]) / Math.max(.3, ly - p[1]) * .8]);
      dir = norm([mix(dir[0], want[0], .14) + (r() - .5) * h.wander * .7, mix(dir[1], want[1], .14), mix(dir[2], want[2], .14) + (r() - .5) * h.wander * .7]);
      p = add(p, dir, h.step); n = node(p, n, i);
    }
  }
  const N = A.length, near = new Int32Array(N).fill(-1), dist = new Float32Array(N).fill(h.reach * h.reach), alive = new Uint8Array(N).fill(1);
  const forks = new Map<number, number>();
  let seen = 0, live = N;
  for (let it = 0; it < 80 && live > 0 && P.length < 5000; it++) {
    for (let n = seen; n < P.length; n++) {
      const p = P[n]; if (p[1] < h.base * .6) continue;
      for (let i = 0; i < N; i++) {
        if (!alive[i]) continue;
        const a = A[i], dx = a[0] - p[0], dy = a[1] - p[1], dz = a[2] - p[2], d2 = dx * dx + dy * dy + dz * dz;
        if (d2 < h.kill * h.kill) { alive[i] = 0; live--; } else if (d2 < dist[i]) { dist[i] = d2; near[i] = n; }
      }
    }
    seen = P.length;
    const pull = new Map<number, V>();
    for (let i = 0; i < N; i++) {
      const n = near[i]; if (!alive[i] || n < 0) continue;
      let g = pull.get(n); if (!g) pull.set(n, g = [0, 0, 0]);
      const inv = 1 / Math.sqrt(dist[i]);
      g[0] += (A[i][0] - P[n][0]) * inv; g[1] += (A[i][1] - P[n][1]) * inv; g[2] += (A[i][2] - P[n][2]) * inv;
    }
    let grown = 0;
    for (const [n, g] of pull) {
      const f = forks.get(n) ?? 0; forks.set(n, f + 1); if (f > 2) continue;
      let d = norm(g);
      if (parent[n] >= 0) d = add(d, norm(sub(P[n], P[parent[n]])), h.inertia);
      d = norm([d[0] + (r() - .5) * 2 * h.wander, d[1] + h.lift + (r() - .5) * h.wander, d[2] + (r() - .5) * 2 * h.wander]);
      node(add(P[n], d, h.step), n, unitOf[n]); grown++;
    }
    if (!grown) break;
  }
  const count = P.length, flow = new Float32Array(count), kids = new Uint8Array(count);
  for (let n = count - 1; n >= 0; n--) {
    if (!kids[n]) flow[n] = 1;
    if (parent[n] >= 0) { flow[parent[n]] += flow[n]; kids[parent[n]]++; }
  }
  const radius = (n: number) => h.tip * Math.pow(flow[n], 1 / h.pipe) * mix(1, h.girth, smooth(flow[n], 4, 60));
  w.units = h.stems;
  let most = 0; for (let n = 0; n < count; n++) if (parent[n] < 0) most += flow[n];
  const split = h.split ? most * h.split : 0;
  const seeds = Array.from({ length: h.stems }, () => r()), tones = seeds.map(() => .85 + .3 * r()), hues = seeds.map(() => (r() - .5) * .3);
  // Some limbs keep their leaves, most drop them.
  const leafy = new Float32Array(count).fill(-1), limbHue = new Float32Array(count);
  for (let n = 0; n < count; n++) {
    const par = parent[n];
    if (par < 0) continue;
    let u = unitOf[par];
    if (split && flow[n] <= split && flow[par] > split) { u = w.units++; seeds.push(r()); tones.push(.85 + .3 * r()); hues.push((r() - .5) * .3); }
    unitOf[n] = u;
    leafy[n] = leafy[par] >= 0 ? leafy[par] : flow[n] < 14 ? (r() < (h.leaves ?? 0) ? .2 + .8 * r() : 0) : -1;
    limbHue[n] = leafy[par] >= 0 ? limbHue[par] : r();
    w.unit = u; w.seed = seeds[u];
    const r0 = radius(par), r1 = radius(n), age = clamp01(Math.log(flow[n]) / 5);
    const tone = tones[u] * (.94 + .12 * r());
    w.seg(P[par], P[n], Math.min(r0, r1 * 1.3), r1, tone, h.hue + hues[u] + .25 - .8 * age);
    if (flow[n] > h.on) continue;
    const d = norm(sub(P[n], P[par]));
    let s = Math.floor(h.shoots * (kids[n] ? .6 : 1.4) + r());
    const tips: [V, V][] = [];
    while (s-- > 0) {
      const at = kids[n] ? add(P[par], sub(P[n], P[par]), r()) : P[n];
      const sd = norm(add(tilt(d, h.twig.angle * (.4 + .9 * r()), r() * TAU), [0, .25, 0]));
      twig(w, r, at, sd, h.twig, h.twig.len * (.5 + r()), Math.max(h.twig.rad, Math.min(r1, h.twig.rad * 1.5)), tone * (.88 + .24 * r()), h.hue + hues[u] + .35 + (r() - .5) * .25, h.depth, tips);
    }
    for (const [tp, td] of tips) {
      if (leafy[n] > 0 && r() < leafy[n] * .4) for (let k = 1 + Math.floor(r() * 2); k > 0; k--) dryLeaf(w, r, tp, td, h.leaf!, limbHue[n]);
      if (h.plumes && r() < h.plumes) {
        let a = tp, pd = norm([td[0] + .5, td[1] + .3, td[2]]);
        for (let k = 0; k < 5; k++) { const b = add(a, pd, .012); w.seg(a, b, .004, .0035, 1.3, .5, .4); a = b; pd = norm([pd[0] + .5 * Math.cos(k * 1.7), pd[1] - .1, pd[2] + .4 * Math.sin(k * 1.7)]); }
      }
    }
  }
  extras(w, r, h.collar, h.height, h.suckers, h.dead, h.twig, h.hue, h.tip * 1.6);
  return w;
}

// Short suckers around the foot and a few dead, lodged stems break up
// the outline where the plant meets the ground.
function extras(w: Wood, r: Rand, collar: number, height: number, suckers: number, dead: number, t: Twig, hue: number, rad: number) {
  for (let i = 0; i < suckers; i++) {
    w.begin(r);
    const a = r() * TAU, d = collar * (.5 + .9 * r()) + .05;
    const len = Math.min(.9, height * (.15 + .25 * r()));
    twig(w, r, [Math.cos(a) * d, -.08, Math.sin(a) * d], norm([Math.cos(a) * (.3 + .6 * r()), 1, Math.sin(a) * (.3 + .6 * r())]),
      { ...t, parts: 5, forks: 4, fork: .4, lift: .08 }, len, Math.max(t.rad * 1.3, rad * .7), .85 + .3 * r(), hue + .3, 1);
  }
  for (let i = 0; i < dead; i++) {
    w.begin(r);
    const a = r() * TAU, d = collar * .6 * r();
    let p: V = [Math.cos(a) * d, -.06, Math.sin(a) * d], dir = norm([Math.cos(a + 1) * .8, .8 + .5 * r(), Math.sin(a + 1) * .8]);
    const len = Math.min(.9, height * (.22 + .18 * r())), g = rad * (.6 + .3 * r());
    for (let k = 0; k < 6; k++) {
      const q = add(p, dir, len / 6);
      w.seg(p, q, g * (1 - k * .13), g * (1 - (k + 1) * .13), 1.05, .05);
      if (k > 1 && r() < .6) twig(w, r, q, tilt(dir, .7, r() * TAU), { ...t, parts: 2, forks: 0 }, len * .18, t.rad * 1.1, 1.05, .05, 0);
      p = q; dir = norm([dir[0] + gauss(r) * .2, dir[1] - .08 + gauss(r) * .1, dir[2] + gauss(r) * .2]);
    }
  }
}

// Salix: whips rise in several loose crowns from a spreading root
// system. Outer whips bow outward and some arch right over; young
// suckers fill the gaps between crowns.
function willow(seed: number, wide: number) {
  const r = random(seed), w = new Wood();
  const t: Twig = { len: .5, rad: .0028, angle: .42, kink: .08, lift: .07, forks: 2, fork: .45, parts: 4 };
  const crowns: number[][] = [];
  const nc = 5, turn = r() * TAU;
  for (let i = 0; i < nc; i++) {
    const a = turn + i * TAU / nc + r() * .9, d = i === 0 ? .08 : (.32 + .28 * r()) * wide;
    crowns.push([Math.cos(a) * d, Math.sin(a) * d, i === 0 ? 1 : .72 + .25 * r(), (r() - .5) * .3]);
  }
  for (let i = 0; i < 56; i++) {
    const c = crowns[i % 4 === 0 ? 0 : i % nc];
    w.begin(r);
    const stray = r() < .25;
    const a = r() * TAU, d = stray ? .75 * wide * Math.sqrt(r()) : .16 * Math.sqrt(r());
    let p: V = stray ? [Math.cos(a) * d, -.1, Math.sin(a) * d] : [c[0] + Math.cos(a) * d, -.1, c[1] + Math.sin(a) * d];
    const edge = clamp01(Math.hypot(p[0], p[2]) / (.6 * wide));
    const head = Math.atan2(p[2], p[0]) + gauss(r) * .7;
    const ox = Math.cos(head), oz = Math.sin(head);
    const arch = r() < .06 + .14 * edge;
    const len = (stray ? .7 + .9 * r() : (1.5 + .9 * r()) * c[2]) * (1 - .2 * edge);
    const lean0 = .02 + .14 * r() + .08 * edge * wide, bow = arch ? .08 + .05 * r() : .01 + .04 * r() * (.5 + edge);
    let dir = norm([ox * lean0, 1, oz * lean0]);
    const old = r() < .15, rad = (.0048 + .0038 * r()) * (.6 + .2 * len), tone = (.85 + .3 * r()) * (old ? 1.1 : 1);
    const hue = old ? .2 : .6 + c[3] + (r() - .5) * .3;
    const n = 12, sway = gauss(r) * .03;
    for (let k = 0; k < n; k++) {
      const s = k / n;
      // Leave the ground steeply, then bow out under their own weight.
      dir = norm([dir[0] + ox * bow * (.2 + 1.4 * s) - oz * sway + gauss(r) * .025, dir[1] + (arch ? 0 : .03), dir[2] + oz * bow * (.2 + 1.4 * s) + ox * sway + gauss(r) * .025]);
      const q = add(p, dir, len / n), r1 = rad * (1 - .78 * (k + 1) / n);
      w.seg(p, q, rad * (1 - .78 * s), Math.max(.0018, r1), tone, hue - .35 + .6 * s);
      if (s > .25) for (let j = Math.floor((old ? .8 : 1.5) * (.6 + s) + r()); j > 0; j--) {
        const at = add(p, sub(q, p), r());
        twig(w, r, at, tilt(dir, .3 + .3 * r(), r() * TAU), t, len * (.12 + .2 * r()) * (1.25 - .7 * s), Math.max(.0026, r1 * .6), tone * (.88 + .24 * r()), hue + .25 * s, 1);
      }
      p = q;
    }
  }
  extras(w, r, .5 * wide, 2.4, 10, 1, t, .5, .007);
  return w;
}

const T = (len: number, rad: number, angle: number, kink: number, lift: number, forks: number, fork: number, parts: number): Twig => ({ len, rad, angle, kink, lift, forks, fork, parts });

const habits: Record<number, Habit> = {
  // Cercocarpus montanus: a stiff, many-stemmed vase; short spur shoots
  // crowd the limbs and a few plumed achenes hang on.
  0: { height: 1.6, spread: .9, base: .2, stems: 12, collar: .28, crowns: 3, attractors: 650, step: .07, reach: .55, kill: .13,
    lift: .32, wander: .28, inertia: .7, splay: .45, tip: .0044, pipe: 2.3, girth: 1.25, lobes: 6, lobe: .42, fill: .25, profile: .7, asym: .15, hue: .3,
    shoots: 1.8, on: 6, twig: T(.17, .0032, .7, .2, .08, 2.5, .5, 3), depth: 1, plumes: .025, suckers: 7, dead: 1 },
  // Quercus gambelii: a clone of crooked grey stems from scattered
  // crowns; twigs bunch at the limb ends and some limbs hold dry leaves.
  1: { height: 2.5, spread: 1.3, base: .5, stems: 8, collar: .42, crowns: 3, attractors: 700, step: .1, reach: .8, kill: .2,
    lift: .25, wander: .45, inertia: .5, splay: .3, tip: .0064, pipe: 2.15, girth: 1.3, lobes: 6, lobe: .42, fill: .2, profile: 1.1, asym: .15, hue: .15,
    shoots: 1.3, on: 5, twig: T(.22, .004, .85, .3, .08, 2.5, .5, 3), depth: 1, leaves: .08, leaf: .065, suckers: 6, dead: 1, split: .12 },
  // Prunus virginiana thicket tree.
  3: { height: 4.4, spread: 2.0, base: 1.0, stems: 4, collar: .25, crowns: 1, attractors: 1000, step: .14, reach: 1.2, kill: .3,
    lift: .2, wander: .3, inertia: .7, splay: .35, tip: .008, pipe: 2.05, girth: 1.25, lobes: 7, lobe: .45, fill: .3, profile: 1, asym: .12, hue: .3,
    shoots: 2.2, on: 8, twig: T(.42, .0048, .7, .15, .06, 3.5, .5, 4), depth: 1, suckers: 4, dead: 0, split: .1 },
  // Rhus trilobata: a broad, low mound of intricately forked twigs.
  4: { height: 1.1, spread: .85, base: .08, stems: 13, collar: .28, crowns: 2, attractors: 600, step: .055, reach: .45, kill: .1,
    lift: .15, wander: .4, inertia: .5, splay: .8, tip: .0044, pipe: 2.4, girth: 1.2, lobes: 5, lobe: .45, fill: .3, profile: 1.3, asym: .12, hue: .45,
    shoots: 1.6, on: 6, twig: T(.15, .0032, .9, .3, .05, 2.5, .55, 3), depth: 1, suckers: 4, dead: 1 },
  5: { height: 5.0, spread: 1.9, base: 1.2, stems: 2, collar: .12, crowns: 1, attractors: 1000, step: .15, reach: 1.3, kill: .3,
    lift: .3, wander: .28, inertia: .7, splay: .2, tip: .008, pipe: 2.05, girth: 1.25, lobes: 7, lobe: .45, fill: .3, profile: .9, asym: .12, hue: .4,
    shoots: 2.2, on: 8, twig: T(.42, .0048, .7, .18, .07, 3.5, .5, 4), depth: 1, suckers: 2, dead: 0, split: .1 },
};

// ---- Plants and clusters ---------------------------------------------

export interface Cluster { seg: Float32Array; x: number; z: number; y: number; lo: V; hi: V; area: number }
export interface Plant { species: number; seg: Float32Array; clusters: Cluster[]; height: number; radius: number; collar: number; field: Field }

export const variants = [2, 2, 2, 1, 2, 1];
export const CLUSTERS = 3;

function bounds(seg: Float32Array) {
  const lo: V = [1e9, 1e9, 1e9], hi: V = [-1e9, -1e9, -1e9];
  let area = 0, cx = 0, cy = 0, cz = 0;
  for (let o = 0; o < seg.length; o += SEG) {
    for (let c = 0; c < 3; c++) {
      lo[c] = Math.min(lo[c], seg[o + c] - seg[o + 6], seg[o + 3 + c] - seg[o + 7]);
      hi[c] = Math.max(hi[c], seg[o + c] + seg[o + 6], seg[o + 3 + c] + seg[o + 7]);
    }
    const a = Math.hypot(seg[o + 3] - seg[o], seg[o + 4] - seg[o + 1], seg[o + 5] - seg[o + 2]) * (seg[o + 6] + seg[o + 7]);
    area += a; cx += a * seg[o + 3]; cy += a * seg[o + 4]; cz += a * seg[o + 5];
  }
  return { lo, hi, area, c: [cx / area, cy / area, cz / area] as V };
}

function grow(species: number, v: number): Plant {
  const seed = 2203 + 977 * species + 104729 * v;
  let w: Wood, collar: number;
  if (species === 2) { w = willow(seed, v ? 1.15 : .95); collar = .5; }
  else {
    const h = { ...habits[species] };
    h.height *= .97; h.spread *= .95;
    if (v) { h.spread *= 1.12; h.height *= .92; h.stems += 1; if (h.leaves) h.leaves *= 1.8; h.collar *= 1.2; }
    w = colonise(h, seed); collar = h.collar + .1;
  }
  const seg = Float32Array.from(w.d);
  // Gather units over the ground plane.
  const U = w.units, cen = new Float64Array(U * 4);
  for (let o = 0; o < seg.length; o += SEG) {
    const a = Math.hypot(seg[o + 3] - seg[o], seg[o + 4] - seg[o + 1], seg[o + 5] - seg[o + 2]) * (seg[o + 6] + seg[o + 7]) + 1e-7, u = seg[o + 11] * 4;
    cen[u] += a * seg[o + 3]; cen[u + 1] += a * seg[o + 4]; cen[u + 2] += a * seg[o + 5]; cen[u + 3] += a;
  }
  const live: number[] = [];
  for (let u = 0; u < U; u++) if (cen[u * 4 + 3] > 0) { for (let c = 0; c < 3; c++) cen[u * 4 + c] /= cen[u * 4 + 3]; live.push(u); }
  const all = bounds(seg);
  // Three clusters of similar area. Try several cutting directions and
  // keep the one that separates them in depth without stacking them.
  const of = new Int32Array(U), K = CLUSTERS;
  const total = live.reduce((t, u) => t + cen[u * 4 + 3], 0);
  let pick: number[][] = [], top = -1e9;
  for (let i = 0; i < 12; i++) {
    const ang = (i / 12) * Math.PI, kx = Math.cos(ang), kz = Math.sin(ang);
    const key = (u: number) => kx * cen[u * 4] + kz * cen[u * 4 + 2];
    const groups: number[][] = Array.from({ length: K }, () => []);
    let acc = 0;
    for (const u of [...live].sort((m, n) => key(m) - key(n))) {
      const w8 = cen[u * 4 + 3];
      groups[Math.min(K - 1, Math.floor((acc + w8 / 2) / total * K))].push(u); acc += w8;
    }
    if (groups.some(q => !q.length)) continue;
    const mid = groups.map(q => { const t = q.reduce((s, u) => s + cen[u * 4 + 3], 0); return [0, 2].map(c => q.reduce((s, u) => s + cen[u * 4 + c] * cen[u * 4 + 3], 0) / t); });
    const span = (c: number) => Math.max(...mid.map(m => m[c])) - Math.min(...mid.map(m => m[c]));
    const score = Math.min(span(1), .8 * span(0) + .1) + .5 * span(0);
    if (score > top) { top = score; pick = groups; }
  }
  pick.forEach((q, i) => q.forEach(u => { of[u] = i; }));
  const clusters: Cluster[] = [];
  for (let k = 0; k < K; k++) {
    const part: number[] = [];
    for (let o = 0; o < seg.length; o += SEG) if (of[seg[o + 11]] === k) for (let c = 0; c < SEG; c++) part.push(seg[o + c]);
    if (!part.length) continue;
    const s = Float32Array.from(part), b = bounds(s);
    clusters.push({ seg: s, x: b.c[0], y: b.c[1], z: b.c[2], lo: b.lo, hi: b.hi, area: b.area });
  }
  const radius = Math.max(-all.lo[0], all.hi[0], -all.lo[2], all.hi[2]);
  const plant = { species, seg, clusters, height: all.hi[1], radius, collar } as Plant;
  plant.field = new Field(plant);
  return plant;
}

// ---- Light transfer ---------------------------------------------------

const rays: V[] = [];
for (let i = 0; i < 48; i++) {
  const y = 1 - 2 * (i + .5) / 48, q = Math.sqrt(1 - y * y), a = i * 2.39996323;
  rays.push([q * Math.cos(a), y, q * Math.sin(a)]);
}

// Wood and leaf area per volume around one plant. Transmittance toward
// 48 directions is fitted to visibility(d) = w + dot(xyz, d).
export class Field {
  readonly N = 16;
  readonly grid = new Float32Array(4096);
  readonly ext: number; readonly top: number; readonly cx: number; readonly cy: number;
  sigma: number;
  constructor(p: Plant) {
    const N = this.N;
    this.ext = p.radius * 1.02; this.top = p.height * 1.02;
    this.cx = 2 * this.ext / N; this.cy = this.top / N;
    const vol = this.cx * this.cx * this.cy, s = p.seg;
    let total = 0;
    for (let o = 0; o < s.length; o += SEG) {
      const a = Math.hypot(s[o + 3] - s[o], s[o + 4] - s[o + 1], s[o + 5] - s[o + 2]) * (s[o + 6] + s[o + 7]);
      const c = this.cell((s[o] + s[o + 3]) / 2, Math.max(0, (s[o + 1] + s[o + 4]) / 2), (s[o + 2] + s[o + 5]) / 2);
      if (c >= 0) { this.grid[c] += a / vol; total += a; }
    }
    // Optical depth of about 1.6 across the crown, whatever the species.
    const across = total / (2 * p.radius * p.height) * 1.6;
    this.sigma = 1.5 / Math.max(.05, across);
  }
  cell(x: number, y: number, z: number) {
    const N = this.N, i = Math.floor((x + this.ext) / this.cx), j = Math.floor(y / this.cy), k = Math.floor((z + this.ext) / this.cx);
    return i < 0 || j < 0 || k < 0 || i >= N || j >= N || k >= N ? -1 : i + N * (k + N * j);
  }
  through(x: number, y: number, z: number, d: V) {
    const st = (this.cx + this.cy) * .5;
    let depth = 0;
    for (let t = st * .5; ; t += st) {
      const c = this.cell(x + d[0] * t, y + d[1] * t, z + d[2] * t);
      if (c < 0) break;
      depth += this.grid[c];
    }
    return Math.exp(-this.sigma * depth * st);
  }
  fit(x: number, y: number, z: number) {
    y = Math.max(.02, Math.min(this.top - .02, y));
    const lim = this.ext - .02; x = Math.max(-lim, Math.min(lim, x)); z = Math.max(-lim, Math.min(lim, z));
    let a = 0, b = 0, c = 0, w = 0;
    for (const d of rays) { const T = this.through(x, y, z, d); a += T * d[0]; b += T * d[1]; c += T * d[2]; w += T; }
    const n = rays.length;
    return [3 * a / n, 3 * b / n, 3 * c / n, w / n];
  }
}

export function growPlants() {
  const plants: Plant[] = [], first: number[] = [];
  variants.forEach((n, s) => { first.push(plants.length); for (let v = 0; v < n; v++) plants.push(grow(s, v)); });
  return { plants, first };
}
