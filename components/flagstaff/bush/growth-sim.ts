import { speciesTable, type Habit, type Species } from "./growth-species";
import { ORGAN, ORGAN_STRIDE, WOOD, type Branch, type Cluster, type GrowOptions, type Plant, type Root, type SpeciesId, type SpeciesInfo, type Traits, type V3, type WoodKind } from "./growth-types";

export * from "./growth-types";

// Developmental shrub growth. Each cycle every live tip extends one
// annual shoot and flushes lateral buds on last year's wood. Buds compete
// for light in a coarse shadow grid (after Pałubicki et al. 2009), apical
// control and acrotony set the form, and shaded or old limbs die back.
// Bending, damage and organs are applied to the grown skeleton.

const TAU = Math.PI * 2, G = 2.39996;
const clamp = (x: number, a = 0, b = 1) => x < a ? a : x > b ? b : x;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const smooth = (x: number, a: number, b: number) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };

export function rng(seed: number) {
  let s = (Math.imul(seed | 0, 0x9e3779b1) ^ 0x85ebca6b) >>> 0;
  const f = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  f(); return f;
}
type R = () => number;
const gauss = (r: R) => (r() + r() + r() - 1.5) * 2;

function unit(x: number, y: number, z: number): V3 { const l = Math.sqrt(x * x + y * y + z * z) || 1; return [x / l, y / l, z / l]; }
function perp(d: V3): V3 { return Math.abs(d[1]) < .95 ? unit(d[2], 0, -d[0]) : unit(0, -d[2], d[1]); }
function cross(a: V3, b: V3): V3 { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
function tilt(d: V3, angle: number, roll: number): V3 {
  const u = perp(d), v = cross(d, u), c = Math.cos(angle), s = Math.sin(angle), a = Math.cos(roll) * s, b = Math.sin(roll) * s;
  return [d[0] * c + u[0] * a + v[0] * b, d[1] * c + u[1] * a + v[1] * b, d[2] * c + u[2] * a + v[2] * b];
}

export const species: SpeciesInfo[] = speciesTable.map(s => s.info);
const byId = new Map<string, Species>(speciesTable.map(s => [s.info.id, s]));
export function findSpecies(id: SpeciesId | number): Species {
  const s = typeof id === "number" ? speciesTable[id] : byId.get(id);
  if (!s) throw new Error(`Unknown shrub species ${id}`);
  return s;
}

/** Traits drawn from a seed, so any seed gives a plausible individual. */
export function sampleTraits(id: SpeciesId | number, seed: number): Traits {
  const { habit: h } = findSpecies(id), r = rng(seed * 7 + 101);
  const age = clamp(.5 + gauss(r) * .22, .05, 1);
  const old = smooth(age, .45, 1);
  const damage = clamp(.1 + .45 * r() * r() + .3 * old);
  const lightDir = r() * TAU;
  return {
    age, vigour: clamp(.6 + gauss(r) * .2, .15, 1), damage,
    browse: clamp(h.browse * (.15 + .6 * r()) * (.6 + damage)),
    breakage: clamp(damage * (.3 + r())),
    dieback: clamp(damage * (.3 + .9 * r()) + .2 * old),
    deadwood: clamp((.08 + .25 * old * (.4 + r()) + .15 * damage * r()) * Math.min(1.6, h.deadK ?? 1), 0, .6),
    crush: r() < .15 ? .3 + .6 * r() : 0,
    lean: .1 + .5 * r() * r(), leanDir: lightDir + gauss(r) * .8,
    asymmetry: .15 + .6 * r() * r(), lightDir,
    retain: .5 + 1.0 * r() * r(), cut: 0,
  };
}

// ---- Shadow grid ------------------------------------------------------

class Shade {
  readonly n = 16;
  g = new Float32Array(4096);
  acc = new Float32Array(4096);
  ext: number; top: number;
  constructor(ext: number, top: number) { this.ext = ext; this.top = top; }
  cell(x: number, y: number, z: number) {
    const n = this.n, i = Math.floor((x / this.ext * .5 + .5) * n), j = Math.floor(y / this.top * n), k = Math.floor((z / this.ext * .5 + .5) * n);
    return i < 0 || j < 0 || k < 0 || i >= n || j >= n || k >= n ? -1 : i + n * (k + n * j);
  }
  add(x: number, y: number, z: number, a: number) { const c = this.cell(x, Math.max(0, y), z); if (c >= 0) this.g[c] += a; }
  // Light falls from above and spreads sideways as it descends.
  solve() {
    const n = this.n, g = this.g, s = this.acc, L = n * n;
    for (let j = n - 1; j >= 0; j--) for (let k = 0; k < n; k++) for (let i = 0; i < n; i++) {
      const c = i + n * k + L * j;
      let above = 0;
      if (j < n - 1) {
        const u = c + L;
        above = s[u] * .5 + .125 * ((i > 0 ? s[u - 1] : 0) + (i < n - 1 ? s[u + 1] : 0) + (k > 0 ? s[u - n] : 0) + (k < n - 1 ? s[u + n] : 0));
      }
      s[c] = above * .97 + g[c];
    }
  }
  k = 1;
  depth(x: number, y: number, z: number) { const c = this.cell(x, clamp(y, 0, this.top * .999), z); return c < 0 ? 0 : this.acc[c] - this.g[c] * .6; }
  // Scale extinction so the mean sample sees `mean` of the sky.
  calibrate(mean: number, depth: number) { this.k = depth > 1e-6 ? -Math.log(mean) / depth : 1; }
  light(x: number, y: number, z: number) {
    return Math.exp(-this.k * this.depth(x, y, z));
  }
}

// ---- Skeleton under construction --------------------------------------

interface Axis {
  parent: Axis | null; at: number; order: number; kind: WoodKind;
  p: number[]; born: number[];
  d: V3; vig: number; alive: boolean; start: number; // first node of the latest shoot
  roll: number; kids: Axis[]; dead: number; broken: boolean; seed: number;
  flow: number; patch: number; idx: number; gone: boolean; bias: number; give: number;
}
const nodes = (a: Axis) => a.born.length;
const P = (a: Axis, i: number): V3 => [a.p[3 * i], a.p[3 * i + 1], a.p[3 * i + 2]];
const dirAt = (a: Axis, i: number): V3 => {
  const j = Math.max(1, Math.min(nodes(a) - 1, i)), p = a.p;
  return unit(p[3 * j] - p[3 * j - 3], p[3 * j + 1] - p[3 * j - 2], p[3 * j + 2] - p[3 * j - 1]);
};
function axis(parent: Axis | null, at: number, p: V3, d: V3, vig: number, born: number, r: R, kind: WoodKind): Axis {
  const a: Axis = { parent, at, order: parent ? parent.order + 1 : 0, kind, p: [p[0], p[1], p[2]], born: [born], d, vig, alive: true, start: 0,
    roll: r() * TAU, kids: [], dead: 0, broken: false, seed: r(), flow: 0, idx: -1, gone: false, give: parent ? parent.give : 1, patch: parent && parent.order > 0 ? parent.patch : r(), bias: gauss(r) };
  if (parent) parent.kids.push(a);
  return a;
}
function cutAt(a: Axis, n: number) {
  n = Math.max(2, n);
  if (n >= nodes(a)) { a.broken = true; a.alive = false; return; }
  a.p.length = 3 * n; a.born.length = n; a.broken = true; a.alive = false;
  a.kids = a.kids.filter(k => { if (k.at >= n) { kill(k); return false; } return true; });
  a.start = Math.min(a.start, n - 1);
}
function kill(a: Axis) { a.gone = true; a.kids.forEach(kill); }
function wither(a: Axis, v: number) { a.dead = Math.max(a.dead, v); a.alive = false; a.kids.forEach(k => wither(k, v)); }

export function growShrub(opt: GrowOptions): Plant {
  const sp = findSpecies(opt.species), seed = opt.seed ?? 1;
  const t: Traits = sampleTraits(sp.info.id, seed);
  for (const k of Object.keys(t) as (keyof Traits)[]) if (opt[k] !== undefined) t[k] = opt[k]!;
  const r = rng(seed * 31 + sp.info.index * 7919);
  const detail = clamp(opt.detail ?? 1, .2, 2);
  const [sx, sz] = opt.slope ?? [0, 0];
  const ground = (x: number, z: number) => sx * x + sz * z;

  // Individual jitter of the habit itself.
  const h: Habit = { ...sp.habit };
  const j = (v: number, a: number) => v * (1 + (r() * 2 - 1) * a);
  h.w = j(h.w, .15); h.angle = j(h.angle, .12); h.splay = j(h.splay, .15); h.kink = j(h.kink, .25); h.sag = j(h.sag, .25);
  h.laterals = j(h.laterals, .12) * mix(.8, 1.15, t.vigour);
  const twin = opt.shape === "twin", leaning = opt.shape === "leaning";
  if (twin) { h.crowns = 2; h.collar *= .8; h.w *= 1.1; h.bound = .9; h.crown = [.8, .5, .6]; }
  if (leaning) { h.stems *= .75; h.w *= 1.05; }
  if (opt.shape === "narrow") { h.w *= .72; h.stems *= .7; h.splay *= .7; h.collar *= .7; h.crowns = 1; }

  const young = 1 - smooth(t.age, 0, .5), old = smooth(t.age, .5, 1);
  const H = opt.height ?? h.h * mix(.55, 1, smooth(t.age, 0, .55)) * (1 + .12 * old) * mix(.85, 1.1, t.vigour) * j(1, .08);
  const W = H * h.w * mix(.85, 1, 1 - young) * (1 + .15 * old);
  const cycles = Math.max(2, Math.round(h.cycles * mix(.6, 1, 1 - young) + old * 1.5));
  const creep = h.creep ?? 0, flat = h.flat ?? 0;
  const lx = Math.cos(t.lightDir), lz = Math.sin(t.lightDir), asym = t.asymmetry * (.4 + .6 * t.asymmetry) * (h.mound ? .5 : 1);

  const shade = new Shade(W * 1.5 + .1, H * 1.4);
  const cellA = (2 * shade.ext / shade.n) ** 2;
  const leafK = 1 / cellA;

  const axes: Axis[] = [];
  const mod = opt.modular ?? 0;
  const budget = Math.round((h.density ?? 1) * (240 + 90 * Math.min(H, 4.5)) * detail * (1 - .2 * mod) * mix(.55, 1, 1 - young));
  const maxOrder = h.cycles >= 6 ? 6 : 5;
  const segLen = clamp(Math.max(H, W) * .085, .04, .3);

  // Light available at a point, including one-sided exposure.
  const lightAt = (x: number, y: number, z: number) => {
    const side = (x * lx + z * lz) / Math.max(.2, W);
    return shade.light(x, y - ground(x, z), z) * clamp(1 + asym * .4 * side, .6, 1.25);
  };

  // Root crowns and stems.
  const nStems = Math.max(1, Math.round(h.stems * mix(.5, 1, 1 - young) * mix(.8, 1.15, t.vigour) * j(1, .2)));
  const collar = h.collar * H;
  const crowns: [number, number, number][] = [];
  const c0 = r() * TAU;
  for (let i = 0; i < h.crowns; i++) {
    const a = c0 + i * TAU / h.crowns + r(), d = h.crowns > 1 ? collar * (.4 + .6 * r()) : 0;
    crowns.push([Math.cos(a) * d, Math.sin(a) * d, .75 + .35 * r()]);
  }
  // Two lobes stand either side of the centre along the light axis.
  const lobe = [{ o: .42 * W, w: .72 * W, h: H }, { o: -.5 * W, w: .62 * W, h: H * (.7 + .1 * r()) }];
  const lobeOf = new Map<Axis, number>();
  const sideOf = (a: Axis) => { while (a.parent) a = a.parent; return lobeOf.get(a) ?? -1; };
  if (twin) { crowns[0] = [lx * collar * .8, lz * collar * .8, 1.1]; crowns[1] = [-lx * collar * .8, -lz * collar * .8, .95]; }
  const plan: { c: number; i: number }[] = [];
  for (let i = 0; i < nStems; i++) plan.push({ i, c: i < Math.max(1, nStems * (1 - h.renew)) ? 0 : 1 + Math.floor(r() * Math.max(1, cycles - 2)) });

  const L0 = h.shoot * H * Math.pow(h.cycles / cycles, .6);
  const hold = h.hold ?? .5, setA = h.rise ?? .6, stiff = h.kink * (.7 + .7 * old + .3 * (1 - young));
  const gscale = 1 / Math.max(.5, H * .6);

  // Crown envelope: lobed, shifted toward the light, shaped by habit.
  const lobes = [r() * TAU, r() * TAU, r() * TAU], lump = .06 + .14 * asym + (h.lump ?? .08);
  const prof = h.crown ?? [.45, .55, .5]; // [radius at base, height of widest point, top bluntness]
  
  const envOf = (x: number, y: number, z: number, k: number) => {
    const EH = k < 0 ? H : lobe[k].h, EW = k < 0 ? W : lobe[k].w, v = y / EH;
    const sh = k < 0 ? asym * .3 * W * clamp(v) : lobe[k].o * (.5 + .5 * clamp(v * 2));
    const ox = x - lx * sh, oz = z - lz * sh;
    const a = Math.atan2(oz, ox);
    const wob = 1 + lump * (Math.sin(2 * a + lobes[0]) * .6 + Math.sin(3 * a + lobes[1] + v * 2) * .5 + Math.sin(5 * a + lobes[2]) * .25);
    let e: number;
    if (v < prof[1]) e = mix(prof[0], 1, Math.sin(clamp(v / prof[1]) * 1.5708));
    else { const q = clamp((v - prof[1]) / (1 - prof[1])); e = Math.pow(Math.max(0, 1 - Math.pow(q, 1 + 3 * prof[2])), .6); }
    const topK = 1 + lump * .6 * Math.sin(2 * a + lobes[1]);
    return Math.max(Math.hypot(ox, oz) / (EW * Math.max(.08, e) * wob), v / topK);
  };

  const extend = (a: Axis, len: number, c: number) => {
    const n = Math.max(1, Math.min(h.stiff ? 2 : 5, Math.round(len / segLen)));
    const st = len / n;
    const i3 = 3 * (nodes(a) - 1);
    let x = a.p[i3], y = a.p[i3 + 1], z = a.p[i3 + 2], d = a.d;
    let zig = r() < .5 ? 1 : -1;
    const side = perp(d), sd = r() < .5 ? side : cross(d, side);
    a.start = nodes(a) - 1;
    // Each year's shoot leaves at a slight angle to the last.
    if (a.start > (a.parent ? 0 : 1)) d = tilt(d, stiff * (.5 + 1.8 * r() * r()) * (1 + (h.fork > .3 ? .5 : 0)), r() * TAU);
    let px = 0, pz = 0;
    if (h.photo > 0) {
      const e = shade.ext / 8;
      px = clamp(lightAt(x + e, y, z) - lightAt(x - e, y, z), -.5, .5) * h.photo;
      pz = clamp(lightAt(x, y, z + e) - lightAt(x, y, z - e), -.5, .5) * h.photo;
    }
    px += lx * asym * .12 * a.give; pz += lz * asym * .12 * a.give;
    if (twin && a.order === 0) {
      const lb = lobe[sideOf(a)], pullK = .4 / W;
      px += (lx * lb.o - x) * pullK; pz += (lz * lb.o - z) * pullK;
    }
    const floor = Math.min(.04, H * .15);
    for (let i = 0; i < n; i++) {
      const gy = y - ground(x, z), f = st * gscale;
      // Tropism toward a preferred elevation: upright leaders, laterals
      // that hold their own angle.
      const goal = a.order === 0 ? (creep ? .1 : h.mound ? Math.max(.2, a.d[1] + .1) : Math.max(setA, .9 - h.splay * .5)) : setA + a.bias * .15;
      // Most of the turn happens where the shoot starts; internodes run straighter.
      const pull = (a.order === 0 ? h.up * (h.whorl ? 3 : 1.2) : h.up * hold * 1.6) * f * (i === 0 ? .6 + .7 * n : .45);
      let ny = d[1] + (goal - d[1]) * Math.min(.6, pull);
      ny -= h.sag * f * (a.order > 0 ? .22 : .25) * (1.1 - Math.abs(d[1]) * .6);
      const k = stiff * (r() < .3 ? 1.1 : .25);
      zig = -zig;
      const zz = h.zig * zig * 1.3;
      const pf = f * (i === 0 ? 1.5 + n : .8);
      const nx = d[0] + px * pf + gauss(r) * k + sd[0] * zz;
      const nz = d[2] + pz * pf + gauss(r) * k + sd[2] * zz;
      ny += gauss(r) * k * .7 + sd[1] * zz;
      if (creep && a.order === 0) {
        const rad = Math.hypot(x, z) / W;
        const lift = creep > .9 ? .3 : creep > .7 ? .08 + (.1 + .55 * a.seed * a.seed) * smooth(rad, .3, 1) + .35 * Math.max(0, a.bias) * (1 - rad) : .1 + (.25 + .6 * a.seed * a.seed) * smooth(rad, .2, .9) + .3 * Math.max(0, a.bias) * (1 - rad);
        ny = d[1] + (((H * lift) - gy) / H * 2.5 - d[1]) * creep * .6;
      }
      if (gy < floor && ny < 0 && nodes(a) > 1) ny = Math.abs(ny) * .5 + .05;
      d = unit(nx, ny, nz);
      x += d[0] * st; y += d[1] * st; z += d[2] * st;
      const g2 = ground(x, z);
      if (y < g2 + floor * .5 && nodes(a) > 2) y = g2 + floor * .5;
      a.p.push(x, y, z); a.born.push(c);
      shade.add(x, y - g2, z, st * leafK);
    }
    a.d = d;
  };

  const lateralDir = (a: Axis, i: number, ang: number): V3 => {
    const d = dirAt(a, i);
    let v = tilt(d, ang, a.roll);
    if (flat) {
      // Plagiotropic: keep laterals near the horizontal plane of the parent.
      a.roll += Math.PI * .97;
      const s = perp(d), sg = a.roll % TAU < Math.PI ? 1 : -1;
      const f = unit(d[0] * Math.cos(ang) + s[0] * sg * Math.sin(ang), d[1] * Math.cos(ang) + .1, d[2] * Math.cos(ang) + s[2] * sg * Math.sin(ang));
      v = unit(mix(v[0], f[0], flat), mix(v[1], f[1], flat), mix(v[2], f[2], flat));
    }
    // Downward-facing buds rarely take.
    if (v[1] < -.3 && !creep) v = unit(v[0], -v[1] * .4, v[2]);
    return v;
  };
  const turn = (a: Axis, q: number) => {
    if (h.phyllo === 0) a.roll += q % 2 ? Math.PI : Math.PI / 2 + gauss(r) * .15;
    else if (!flat) a.roll += h.phyllo + gauss(r) * .3;
  };
  // How much of a shoot fits inside the envelope.
  const fit = (a: Axis, x: number, y: number, z: number, d: V3, len: number) => {
    const e = envOf(x + d[0] * len * .7, y - ground(x, z) + d[1] * len * .7, z + d[2] * len * .7, twin ? sideOf(a) : -1);
    return len * (1 - (h.bound ?? .8) * (h.mound ? smooth(e, .85, 1.15) : smooth(e, .9, 1.45)));
  };

  const calibrate = (mean: number) => {
    let s = 0, n = 0;
    for (const a of axes) if (!a.gone && nodes(a) > 1) { const i = 3 * (nodes(a) - 1); s += shade.depth(a.p[i], a.p[i + 1] - ground(a.p[i], a.p[i + 2]), a.p[i + 2]); n++; }
    shade.calibrate(mean, n ? s / n : 0);
  };
  const minLen = Math.max(.025, L0 * .07);
  // Young Rocky Mountain juniper: one leader with irregular whorls that
  // fill a lumpy cone from the ground up.
  const conifer = () => {
    const lead = axis(null, 0, [0, -.15, 0], [0, 1, 0], 1, 0, r, WOOD.stem);
    lead.p.push(0, .01, 0); lead.born.push(0); axes.push(lead);
    const N = 16, ph = r() * TAU, ph2 = r() * TAU, belly = .12 + .15 * r();
    const prof = (v: number) => v < belly ? mix(.85, 1, v / belly) : Math.pow(Math.max(0, 1 - (v - belly) / (1 - belly)), .6 + .3 * (ph / TAU)) * .92 + .08;
    let x = 0, z = 0;
    for (let i = 1; i <= N; i++) {
      x += gauss(r) * .012 * H + lx * asym * .01 * H; z += gauss(r) * .012 * H + lz * asym * .01 * H;
      lead.p.push(x, H * i / N, z); lead.born.push(Math.floor(i / N * (cycles - .01)));
    }
    lead.start = N - 1;
    const limb = (par: Axis, at: number, az: number, len: number, born: number) => {
      const el = .05 + .3 * r() + .45 * (par.p[3 * at + 1] / H);
      const k = axis(par, at, P(par, at), unit(Math.cos(az) * Math.cos(el), Math.sin(el), Math.sin(az) * Math.cos(el)), .6, born, r, WOOD.limb);
      axes.push(k);
      const n = len > .4 ? 5 : 3;
      shootOut(k, len * 1.1, n, r, .1, .4 / n);
      k.start = Math.max(0, n - 2);
      for (let i = 1; i <= n; i++) k.born[i] = Math.min(cycles - 1, born + Math.floor(i / n * (cycles - born)));
      const m = Math.max(2, Math.round(len / .09));
      for (let q = 0; q < m; q++) {
        const i = clamp(1 + Math.floor((q + r()) / m * n), 1, n - 1), side = (q & 1 ? 1 : -1) * (.5 + .6 * r());
        const a2 = az + side, e2 = .2 + .7 * r();
        const c = axis(k, i, P(k, i), unit(Math.cos(a2) * Math.cos(e2), Math.sin(e2), Math.sin(a2) * Math.cos(e2)), .3, cycles - 2, r, WOOD.twig);
        c.alive = false; axes.push(c);
        shootOut(c, clamp(len * (.55 - .35 * i / n) * (.7 + .6 * r()), .08, .45), 2, r, .15, .15);
      }
    };
    for (let i = 2; i < N; i++) {
      const v = (i - 1) / N, m = 3 + Math.floor(r() * 2.5);
      for (let q = 0; q < m; q++) {
        const az = i * G + q * TAU / m + gauss(r) * .35;
        const wob = 1 + .16 * Math.sin(2 * az + ph + v * 3) + .1 * Math.sin(3 * az + ph2) + asym * .3 * Math.cos(az - t.lightDir);
        limb(lead, i, az, Math.max(.1, W * prof(v) * wob * (.75 + .4 * r())), Math.floor(v * (cycles - 1)));
      }
    }
    // Sometimes a second, shorter leader.
    if (r() < .5) {
      const az = r() * TAU, k = axis(lead, 3, P(lead, 3), unit(Math.cos(az) * .6, 1, Math.sin(az) * .6), .7, 1, r, WOOD.limb);
      axes.push(k); shootOut(k, H * (.45 + .2 * r()), 6, r, .06, .12);
      for (let i = 2; i < 6; i++) for (let q = 0; q < 3; q++) limb(k, i, az + (q - 1) * 1.1 + gauss(r) * .3, W * .4 * (1.2 - i / 7), 2);
    }
  };

  if (h.whorl === 1) conifer();
  else for (let c = 0; c < cycles; c++) {
    for (const s of plan) if (s.c === c) {
      const cr = crowns[s.i % h.crowns];
      const a0 = s.i * G + r() * .8, rr = (h.crowns > 1 ? .5 : 1) * collar * Math.sqrt(r());
      const x = cr[0] + Math.cos(a0) * rr, z = cr[1] + Math.sin(a0) * rr;
      const out = h.mound ? a0 : (h.crowns > 1 ? Math.atan2(z - cr[1] * .5, x - cr[0] * .5) : a0) + gauss(r) * .45;
      const rank = nStems === 1 ? .2 : ((s.i * .618 + r() * .3) % 1);
      const ang = Math.min(1.5, h.splay * (.15 + 1.0 * rank) * (h.whorl && s.i === 0 ? .3 : 1));
      const give = asym * (r() < .4 ? 0 : .5 + r());
      const sg = twin ? (s.i % 2 ? -.15 : .15) : 0;
      const d = unit(Math.cos(out) * Math.sin(ang) + lx * (give * .15 + sg), Math.cos(ang), Math.sin(out) * Math.sin(ang) + lz * (give * .15 + sg));
      const fav = 1 + asym * .4 * Math.cos(out - t.lightDir);
      const vig = (h.mound ? 1.05 + .2 * r() : cr[2] * (.72 + .42 * r())) * fav * (c > 0 ? 1.1 : 1) * (h.whorl && s.i > 0 ? .8 : 1);
      const st = axis(null, 0, [x, ground(x, z) - clamp(.08 + H * .04, .1, .16), z], d, vig, c, r, WOOD.stem);
      if (twin) lobeOf.set(st, s.i % 2);
      st.give = leaning ? .8 + .4 * r() : give / Math.max(.01, asym); axes.push(st);
      // Rise through the soil so the visible stem starts at ground level.
      const sink = ground(x, z) - st.p[1], run = Math.min(sink, .12) * .5 / Math.max(.4, d[1]);
      st.p[0] -= d[0] * run; st.p[2] -= d[2] * run;
      st.p.push(x, ground(x, z) + .01, z); st.born.push(c);
    }
    shade.solve();
    calibrate(mix(.95, .62, c / cycles));
    // Share a finite bud budget that grows geometrically, favouring
    // well-lit vigorous tips.
    const scored: { a: Axis; l: number; s: number }[] = [];
    for (const a of axes) if (a.alive && !a.gone) {
      const i = 3 * (nodes(a) - 1), l = lightAt(a.p[i], a.p[i + 1], a.p[i + 2]);
      scored.push({ a, l, s: l * (.4 + a.vig) * (.6 + .8 * r()) + (a.order === 0 ? 1 : 0) });
    }
    scored.sort((p, q) => q.s - p.s);
    const cap = nStems + (budget - nStems) * Math.pow((c + 1) / cycles, 1.5);
    let room = Math.max(0, cap - axes.length);
    const active = Math.max(nStems * 2, budget * .45);

    for (let si = 0; si < scored.length; si++) {
      const { a, l } = scored[si];
      const fresh = nodes(a) === (a.parent ? 1 : 2);
      const age = c - a.born[0];
      if (!fresh && a.order > 0 && ((a.order > 1 && l < h.shade && r() < .4) || (si > active && r() < .6))) { a.alive = false; continue; }
      const [tx, ty, tz] = P(a, nodes(a) - 1);
      const vig = Math.max(a.vig, .3) * Math.pow(h.decay, fresh ? 0 : Math.min(c, 7) * .8 + (a.order ? 0 : .2 * age));
      const raw = L0 * vig * clamp(.4 + .75 * l, .35, 1.2) * (.75 + .5 * r());
      let len = (fresh && !h.mound) || (h.whorl && !a.parent) ? raw : fit(a, tx, ty, tz, a.d, raw);
      if (len < minLen) { if (r() < .6) { a.alive = false; continue; } len = minLen; }

      const s0 = a.start, s1 = nodes(a) - 1;
      let forked = false;
      if (!fresh && a.order < maxOrder && room > 0) {
        forked = r() < h.fork * (a.order === 0 && age < 2 ? (h.fork > .6 ? .8 : .3) : 1);
        let shootLen = 0;
        for (let i = s0 + 1; i <= s1; i++) shootLen += dist(a, i);
        // Longer shoots carry more buds.
        let m = h.laterals * clamp(.45 + shootLen / L0 * 1.3, .5, 2.2) * (.5 + .7 * l) * (forked ? .5 : 1) * (.6 + .8 * r());
        m = Math.min(m, 2 + room / 6);
        m = h.phyllo === 0 ? Math.floor(m / 2 + r()) * 2 : Math.floor(m + r());
        const nf = forked ? (h.phyllo === 0 || r() < .55 ? 2 : 3) : 0;
        const first = !a.parent && s0 <= 1;
        for (let q = 0; q < m + nf; q++) {
          const isFork = q >= m;
          let u = Math.min(1, (q + r()) / Math.max(1, m));
          u = h.acro >= 0 ? 1 - Math.pow(1 - u, 1 + 2.5 * h.acro) : Math.pow(u, 1 - 2.5 * h.acro);
          if (h.phyllo === 0) u = mix(.25 + .5 * Math.max(0, h.acro), 1, (Math.floor(q / 2) + 1) / Math.max(1, m / 2));
          if (first) u = mix(h.clear ?? .3, 1, u);
          if (isFork) u = 1;
          const i = Math.min(s1, Math.max(a.parent ? 1 : 2, Math.round(mix(s0, s1, u))));
          if (isFork) a.roll += q === m ? r() * TAU : TAU / nf + gauss(r) * .3; else turn(a, q);
          const pos = P(a, i);
          const strength = h.acro >= 0 ? mix(1, .5 + .7 * u, h.acro) : mix(1, 1.2 - .7 * u, -h.acro);
          let cv = isFork ? a.vig * (.8 + .2 * r()) : a.vig * h.child * strength * (1.25 - h.apical * .6) * (.7 + .6 * r());
          if (h.whorl && a.order === 0) cv = a.vig * h.child * (.8 + .4 * r());
          cv = Math.max(.3, cv);
          const d = lateralDir(a, i, (isFork ? .62 : 1) * h.angle * (.75 + .5 * r()));
          const cl = fit(a, pos[0], pos[1], pos[2], d, raw / Math.max(.3, a.vig) * cv * (isFork ? 1.05 : .9));
          if (cl < minLen * .6 && !isFork && r() < .7) continue;
          const k = axis(a, i, pos, d, cv, c, r, WOOD.limb);
          // Codominant forks continue the parent's axis rank.
          if (isFork && (h.fork > .6 || (q === m && a.order > 0))) k.order = a.order;
          axes.push(k); room--;
          extend(k, Math.max(minLen, cl), c);
        }
      }
      if (forked) { a.alive = false; continue; }
      extend(a, len * (fresh ? 1 : mix(.7, 1.1, h.apical)), c);
    }
  }
  shade.solve(); calibrate(.6);

  // Final flush: side twigs along recent wood, so limbs end in branched
  // sprays and the crown fills in between them.
  const flush = (h.twigs ?? 1) * Math.sqrt(detail) * mix(.75, 1.15, t.vigour);
  const twigRoom = budget * 1.5 * Math.min(1.3, flush) * (1 - .7 * mod);
  const spray = (a: Axis, i: number, len: number, depth: number) => {
    const k = axis(a, i, P(a, i), lateralDir(a, i, h.angle * (.7 + .5 * r())), .3, cycles - 1, r, WOOD.twig);
    k.alive = false; axes.push(k);
    const n = len > segLen * 1.5 ? 3 : len > segLen * .4 ? 2 : 1;
    shootOut(k, len, n, r, stiff * .8, (setA - k.d[1]) * .12 * hold);
    if (depth > 0) for (let q = 1; q < n; q++) if (r() < (h.phyllo ? .75 : .45)) { turn(k, 0); spray(k, q, len * (.35 + .3 * r()), depth - 1); if (h.phyllo === 0) { turn(k, 1); spray(k, q, len * (.3 + .3 * r()), 0); } }
  };
  if (flush > 0 && h.whorl !== 1) {
    const hosts = axes.filter(a => nodes(a) > 2 && a.kind !== WOOD.twig);
    let total = 0;
    const want: number[] = [];
    for (const a of hosts) {
      let wsum = 0;
      for (let i = Math.max(1, nodes(a) - 9); i < nodes(a); i++) if (cycles - a.born[i] <= 3) wsum += dist(a, i);
      const e = 3 * (nodes(a) - 1);
      const w = wsum / L0 * h.laterals * 2.2 * (.3 + 1.1 * lightAt(a.p[e], a.p[e + 1], a.p[e + 2]));
      want.push(w); total += w;
    }
    const k = Math.min(flush * 2.2, twigRoom * .6 / Math.max(1, total));
    hosts.forEach((a, hi) => {
      let m = want[hi] * k;
      m = h.phyllo === 0 ? Math.floor(m / 2 + r()) * 2 : Math.floor(m + r());
      const s1 = nodes(a) - 1;
      let s0 = s1; while (s0 > 1 && cycles - a.born[s0] <= 3 && s1 - s0 < 8) s0--;
      if (!a.parent && s0 < 2) s0 = Math.min(s1 - 1, 2);
      const span = (s1 - s0) * dist(a, s1);
      for (let q = 0; q < m; q++) {
        let u = h.phyllo === 0 ? (Math.floor(q / 2) + .6) / (m / 2 + .3) : (q + r()) / m;
        if (h.acro > 0) u = 1 - Math.pow(1 - u, 1 + h.acro * .8);
        const i = clamp(Math.round(mix(s0, s1, .1 + .85 * u)), 1, s1 - 1);
        turn(a, q);
        spray(a, i, clamp(Math.max(span, L0 * .3) * (.22 + .3 * r()) * (1.2 - .6 * u), minLen * 1.2, L0 * .38), 1);
      }
    });
  }

  // Self-pruning: shaded limbs die, some persist as dead wood.
  const flow = (a: Axis): number => {
    let f = a.kids.length ? .3 : 1;
    for (const k of a.kids) if (!k.gone) f += flow(k);
    return a.flow = f;
  };
  const roots = axes.filter(a => !a.parent);
  roots.forEach(flow);
  const keepDead = (.4 + .8 * t.deadwood + .3 * old) * (h.deadK ?? 1) * (1 - young);
  for (const a of axes) {
    if (a.gone || !a.parent || a.dead) continue;
    const [x, y, z] = P(a, nodes(a) - 1), l = lightAt(x, y, z);
    const ageA = cycles - a.born[0];
    if (ageA > 2 && a.flow < 14 && a.kind !== WOOD.twig && h.whorl !== 1 && l < h.shade * 1.15 * (.6 + .8 * r()) * (1 + old * .4)) {
      if (r() < keepDead) { wither(a, .6 + .4 * r()); prune(a, r, .3); }
      else { kill(a); a.parent.kids = a.parent.kids.filter(k => k !== a); }
    }
  }

  // Whole dead stems, oldest first.
  const order = [...roots].sort((a, b) => a.born[0] - b.born[0] + (a.seed - b.seed) * 2);
  const nDead = roots.length > 2 ? Math.min(roots.length - 2, Math.floor(t.deadwood * roots.length + r())) : (t.deadwood > .8 ? roots.length : 0);
  for (let i = 0; i < nDead; i++) {
    const a = order[i]; wither(a, .7 + .3 * r()); prune(a, r, .4);
    if (r() < .5) cutAt(a, Math.floor(nodes(a) * (.3 + .5 * r())));
  }

  // Normalise to the requested size before damage.
  let top = 0, reach = 0;
  for (const a of axes) if (!a.gone) for (let i = 0; i < a.p.length; i += 3) {
    top = Math.max(top, a.p[i + 1] - ground(a.p[i], a.p[i + 2])); reach = Math.max(reach, Math.sqrt(a.p[i] * a.p[i] + a.p[i + 2] * a.p[i + 2]));
  }
  const ky = clamp(H * (1 + .08 * h.sag) / Math.max(top, 1e-3), .55, 2), kx = creep > .7 || h.whorl === 1 ? clamp(W / reach, .5, 2) : clamp(mix(ky, W * 1.1 / Math.max(reach, 1e-3), .8), ky * .65, ky * 1.35);
  const sy = creep > .9 ? clamp(ky, .6, 1.6) : ky;
  for (const a of axes) if (!a.gone) for (let i = 0; i < a.p.length; i += 3) {
    const g0 = a.p[i + 1] - ground(a.p[i], a.p[i + 2]);
    a.p[i] *= kx; a.p[i + 2] *= kx; a.p[i + 1] = ground(a.p[i], a.p[i + 2]) + (g0 < 0 ? g0 : g0 * sy);
  }

  // Shear each lobe away from the other so a notch opens between them.
  if (twin) for (const a of axes) if (!a.gone) {
    const k = sideOf(a) ? -.1 : .06;
    for (let i = 0; i < a.p.length; i += 3) { const s = Math.max(0, a.p[i + 1]) * k; a.p[i] += lx * s; a.p[i + 2] += lz * s; }
  }
  bend(roots, h, t, H, r, ground, leaning);

  // Damage.
  const alive = () => axes.filter(a => !a.gone && !a.dead);
  const regrow = (a: Axis, n: number, len: number) => {
    const i = nodes(a) - 1, d = dirAt(a, i);
    for (let q = 0; q < n; q++) {
      const at = Math.max(1, i - (q > 1 ? 1 : 0));
      const v = tilt(d, .5 + .5 * r(), r() * TAU);
      const k = axis(a, at, P(a, at), unit(v[0], v[1] + .5, v[2]), .3, cycles, r, WOOD.twig);
      k.alive = false; axes.push(k);
      shootOut(k, len * (.5 + r()), 2, r, .15, .1);
    }
  };
  const scale = clamp(H / 1.5, .5, 1.6);
  const hedge = mix(1.1, .68, t.browse);
  // A few vigorous stems get through the browse line.
  const escaped = new Set<Axis>();
  const mark = (a: Axis) => { escaped.add(a); a.kids.forEach(mark); };
  if (!h.whorl) for (const a of roots) if (r() < .35 * (1.1 - t.browse) + (H > 2.2 ? .5 : 0)) mark(a);
  for (const a of alive()) {
    if (a.gone) continue;
    const n = nodes(a), [x, y, z] = P(a, n - 1), gy = y - ground(x, z);
    const outer = Math.hypot(x, z) / W;
    if (a.order >= 1 && a.order <= 2 && a.flow > 4 && n > 4 && r() < t.breakage * .14) {
      const at = Math.max(2, Math.floor(n * (.3 + .5 * r()))), how = r();
      if (how < .3) { hang(a, at - 1, r, ground); continue; }
      cutAt(a, at);
      if (how < .65) regrow(a, 2 + Math.floor(r() * 2), .25 * scale); else wither(a, .5 + .4 * r());
      continue;
    }
    if (a.order >= 1 && a.kind !== WOOD.twig && r() < (t.dieback * .08 + .05 * ((h.deadK ?? 1) - 1) * (1 - young) * (gy < H * .6 ? 1.5 : .2)) * (a.order === 1 ? 1 : .6)) { wither(a, .4 + .5 * r()); prune(a, r, .3); continue; }
    // Deer hedge everything within reach back to a blunt shell; shoots
    // that escaped above it keep growing.
    if (t.browse > .45 && gy > .2) {
      for (let i = a.parent ? 1 : Math.min(n, 4); i < n; i++) {
        const px = a.p[3 * i], pz = a.p[3 * i + 2], py = a.p[3 * i + 1] - ground(px, pz);
        if (py > 1.9 || py < .2) continue;
        const shell = Math.max(Math.hypot(px, pz) / (W * hedge), H < 2.2 || h.whorl ? py / Math.min(1.9, H * hedge) : 0);
        if (shell > 1 + (a.seed - .5) * .2 && (t.browse > .8 || a.seed < t.browse * 1.2)) {
          if (escaped.has(a)) break;
          cutAt(a, i + 1);
          if (r() < (.5 + .4 * detail) * (1 - .6 * mod)) regrow(a, 2 + Math.floor(r() * 2.5), .05 * scale + .03);
          break;
        }
      }
      if (a.broken) continue;
    }
    if (!a.kids.length && gy > .25 && gy < 1.9 && r() < t.browse * smooth(outer + gy / H * .5, .4, 1.1) * .3) {
      cutAt(a, n - 1);
      if (r() < .6) regrow(a, 1 + Math.floor(r() * 2), .06 * scale + .03);
    }
  }
  if (t.cut > 0) {
    const lim = W * mix(1, .35, t.cut);
    for (const a of alive()) {
      if (a.gone) continue;
      for (let i = 1; i < nodes(a); i++) if (-(a.p[3 * i] * lx + a.p[3 * i + 2] * lz) > lim * (.9 + .2 * a.seed)) {
        cutAt(a, i); if (r() < .6) regrow(a, 2, .12 * scale); break;
      }
    }
  }

  // Spur shoots and thorns on recent wood.
  const fine = alive();
  let spursLeft = Math.round(300 * detail * (1 - .6 * mod)), spurLen = 0;
  for (const a of fine) for (let i = 1; i < nodes(a); i++) if (cycles - 1 - a.born[i] <= 3) spurLen += dist(a, i);
  const spurK = Math.min(1, spursLeft / Math.max(1, spurLen * h.spurs * detail * .85));
  for (const a of fine) {
    if (a.kind === WOOD.twig) continue;
    for (let i = 1; i < nodes(a) && spursLeft > 0; i++) {
      const yrs = cycles - 1 - a.born[i];
      if (yrs > 3) continue;
      const sl = dist(a, i);
      const m = Math.floor(h.spurs * sl * detail * spurK * (yrs === 0 ? .5 : 1.1) + r());
      if (m <= 0 && !h.thorns) continue;
      const p1 = P(a, i);
      for (let q = 0; q < m; q++) {
        a.roll += (h.phyllo || 1.7) + r();
        const k = axis(a, i, p1, lateralDir(a, i, .7 + .5 * r()), .1, cycles - 1, r, WOOD.spur);
        k.alive = false; axes.push(k); spursLeft--;
        shootOut(k, h.spurLen * (.6 + 1.6 * r() * r()), h.spurLen > .07 ? 2 : 1, r, .2, .15);
      }
      if (h.thorns && yrs < 2 && r() < h.thorns * sl * detail * .5) {
        const k = axis(a, i, p1, tilt(dirAt(a, i), 1.3, r() * TAU), .1, cycles - 1, r, WOOD.thorn);
        k.alive = false; axes.push(k); shootOut(k, .012 + .02 * r() * (h.spurLen > .05 ? 2 : 1), 1, r, 0, 0);
      }
    }
  }

  // Low side shoots on the main stems.
  const low = h.low ?? 0;
  if (low > 0) for (const a of roots) {
    if (a.dead) continue;
    for (let i = 2; i < nodes(a); i++) {
      const gy = a.p[3 * i + 1] - ground(a.p[3 * i], a.p[3 * i + 2]);
      if (gy > H * .45) break;
      if (gy < .15 || r() > low * dist(a, i) * 3.5 / H) continue;
      turn(a, i);
      const v = lateralDir(a, i, .9 + .3 * r());
      const k = axis(a, i, P(a, i), unit(v[0], Math.abs(v[1]) * .5 + .45 + .4 * r(), v[2]), .4, cycles - 2, r, WOOD.limb);
      k.alive = false; axes.push(k);
      const len = Math.min(.7, H * (.08 + .12 * r()));
      shootOut(k, len, 4, r, stiff, .05);
      for (let q = 1; q < 4; q++) { turn(k, q); spray(k, q, len * (.3 + .25 * r()), 1); }
    }
  }

  // Basal suckers: young canes around the foot.
  const nS = h.whorl === 1 || creep > .9 ? 0 : Math.floor((2 + 6 * h.renew + 6 * low) * (.5 + t.vigour * .7) * (1 + t.damage * .5) * (.6 + .8 * r()));
  for (let i = 0; i < nS; i++) {
    const cr = crowns[i % crowns.length], a0 = r() * TAU, d0 = collar * kx * (.3 + .7 * r());
    const x = cr[0] * kx + Math.cos(a0) * d0, z = cr[1] * kx + Math.sin(a0) * d0;
    const k = axis(null, 0, [x, ground(x, z) - .1, z], unit(Math.cos(a0) * .4, 1, Math.sin(a0) * .4), .5, cycles - 1, r, WOOD.sucker);
    axes.push(k); roots.push(k);
    const len = Math.min(1.5, H * (.15 + .35 * r()));
    shootOut(k, len, 5, r, .08, .04);
    if (flush > 0 && len > H * .25) for (let q = 2; q < 5; q++) if (r() < .7) { turn(k, q); spray(k, q, len * (.2 + .2 * r()), 1); }
  }
  // Fallen stems lodged against the clump.
  const nF = h.whorl || creep ? 0 : Math.floor((t.deadwood * 4 + old * 1.5 + t.breakage - .4) * (h.deadK ?? 1) * (.4 + r()));
  for (let i = 0; i < Math.min(4, nF); i++) {
    const a0 = r() * TAU, d0 = collar * kx * r(), head = a0 + gauss(r) * .8, el = .12 + .5 * r() * r();
    const x = Math.cos(a0) * d0, z = Math.sin(a0) * d0;
    const k = axis(null, 0, [x, ground(x, z) - .06, z], unit(Math.cos(head) * Math.cos(el), Math.sin(el) + .25, Math.sin(head) * Math.cos(el)), .5, 0, r, WOOD.stem);
    k.dead = .8 + .2 * r(); k.broken = true; k.alive = false; axes.push(k); roots.push(k);
    const len = Math.min(H * (.3 + .3 * r()), W * 1.05);
    shootOut(k, len, 6, r, .1, -.07);
    for (let q = 3; q < nodes(k) * 3; q += 3) k.p[q + 1] = Math.max(k.p[q + 1], ground(k.p[q], k.p[q + 2]) + .03);
    for (let q = 0; q < 4; q++) {
      const at = 2 + Math.floor(r() * 4), v = tilt(dirAt(k, at), .8, r() * TAU);
      const b = axis(k, at, P(k, at), unit(v[0], Math.abs(v[1]) * .7, v[2]), .3, 1, r, WOOD.limb);
      b.dead = k.dead; b.broken = r() < .6; b.alive = false; axes.push(b);
      shootOut(b, len * (.12 + .25 * r()), 3, r, .15, 0);
    }
  }

  return finish(sp, mod ? { ...h, fill: undefined } : h, t, seed, roots, cycles, H, W, detail, r, opt.clusters ?? 6, ground, mod);
}

const dist = (a: Axis, i: number) => { const p = a.p, q = 3 * i; return Math.sqrt((p[q] - p[q - 3]) ** 2 + (p[q + 1] - p[q - 2]) ** 2 + (p[q + 2] - p[q - 1]) ** 2); };

// A snapped limb stays hinged at the break and hangs.
function hang(a: Axis, at: number, r: R, ground: (x: number, z: number) => number) {
  const o = P(a, at), d = dirAt(a, nodes(a) - 1), to = unit(d[0] * .5 + gauss(r) * .2, -1, d[2] * .5 + gauss(r) * .2);
  let ax = cross(d, to); const s = Math.hypot(ax[0], ax[1], ax[2]);
  if (s < 1e-3) return;
  ax = unit(ax[0], ax[1], ax[2]);
  const an = Math.atan2(s, d[0] * to[0] + d[1] * to[1] + d[2] * to[2]) * (.6 + .35 * r()), c = Math.cos(an), sn = Math.sin(an);
  const k = axis(a, at, o, d, a.vig, a.born[at], r, WOOD.limb);
  const move = (b: Axis, from: number) => {
    for (let i = 3 * from; i < b.p.length; i += 3) {
      const v: V3 = [b.p[i] - o[0], b.p[i + 1] - o[1], b.p[i + 2] - o[2]], w = cross(ax, v), dt = (ax[0] * v[0] + ax[1] * v[1] + ax[2] * v[2]) * (1 - c);
      for (let e = 0; e < 3; e++) b.p[i + e] = o[e] + v[e] * c + w[e] * sn + ax[e] * dt;
      b.p[i + 1] = Math.max(b.p[i + 1], Math.min(o[1], ground(b.p[i], b.p[i + 2]) + .03));
    }
    b.kids.forEach(q => move(q, 0));
  };
  for (let i = at + 1; i < nodes(a); i++) { k.p.push(a.p[3 * i], a.p[3 * i + 1], a.p[3 * i + 2]); k.born.push(a.born[i]); }
  k.kids = a.kids.filter(q => q.at > at);
  a.kids = a.kids.filter(q => q.at <= at);
  for (const q of k.kids) { q.parent = k; q.at -= at; }
  cutAt(a, at + 1);
  move(k, 1);
  wither(k, .35 + .4 * r()); prune(k, r, .3);
}

function shootOut(a: Axis, len: number, n: number, r: R, kink: number, up: number) {
  let [x, y, z] = P(a, nodes(a) - 1), d = a.d;
  for (let i = 0; i < n; i++) {
    d = unit(d[0] + gauss(r) * kink, d[1] + up + gauss(r) * kink, d[2] + gauss(r) * kink);
    x += d[0] * len / n; y += d[1] * len / n; z += d[2] * len / n;
    a.p.push(x, y, z); a.born.push(a.born[0]);
  }
  a.d = d;
}

// Dead wood loses its fine twigs first.
function prune(a: Axis, r: R, amount: number) {
  a.kids = a.kids.filter(k => { if (r() < amount * (k.flow < 3 ? 1 : .4)) { kill(k); return false; } return true; });
  for (const k of a.kids) prune(k, r, amount);
  if (r() < amount && nodes(a) > 3) cutAt(a, Math.ceil(nodes(a) * (.5 + .5 * r())));
}

// Accumulated bending along each axis: weight, lean and crushing rotate
// every segment a little more than the one before, carrying children.
function bend(roots: Axis[], h: Habit, t: Traits, H: number, r: R, ground: (x: number, z: number) => number, leaning = false) {
  const lx = Math.cos(t.leanDir), lz = Math.sin(t.leanDir);
  const sagK = h.sag * (1 + .5 * smooth(t.age, .4, 1)) * .9 * (h.creep ? .3 : 1), invH = 1 / Math.max(.3, H);
  // Premultiply the 3x3 matrix at m[o..] by a rotation about the
  // horizontal axis (ax, 0, az), which tips directions over.
  const tip = (m: Float64Array, o: number, ax: number, az: number, an: number) => {
    const c = Math.cos(an), s = Math.sin(an), C = 1 - c;
    const q0 = c + ax * ax * C, q1 = -az * s, q2 = ax * az * C, q3 = az * s, q5 = -ax * s, q8 = c + az * az * C;
    for (let k = o; k < o + 3; k++) {
      const a = m[k], b = m[k + 3], d = m[k + 6];
      m[k] = q0 * a + q1 * b + q2 * d; m[k + 3] = q3 * a + c * b + q5 * d; m[k + 6] = q2 * a - q5 * b + q8 * d;
    }
  };
  const I = new Float64Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);
  // Fine twigs ride rigidly on their parent.
  const carry = (a: Axis, m: Float64Array, o: number, ox: number, oy: number, oz: number, bx: number, by: number, bz: number) => {
    const p = a.p;
    for (const k of a.kids) carry(k, m, o, ox, oy, oz, bx, by, bz);
    for (let i = 0; i < p.length; i += 3) {
      const x = p[i] - ox, y = p[i + 1] - oy, z = p[i + 2] - oz;
      p[i] = bx + m[o] * x + m[o + 1] * y + m[o + 2] * z;
      p[i + 1] = by + m[o + 3] * x + m[o + 4] * y + m[o + 5] * z;
      p[i + 2] = bz + m[o + 6] * x + m[o + 7] * y + m[o + 8] * z;
      const g = Math.min(by, ground(p[i], p[i + 2]) + .02); if (p[i + 1] < g) p[i + 1] = g;
    }
  };
  const walk = (a: Axis, pm: Float64Array, po: number, bx: number, by: number, bz: number, stemK: number, crushK: number) => {
    const n = nodes(a), p = a.p;
    if (a.kind === WOOD.twig) { carry(a, pm, po, p[0], p[1], p[2], bx, by, bz); return; }
    const m = new Float64Array(9 * n);
    for (let e = 0; e < 9; e++) m[e] = pm[po + e];
    let sx = p[0], sy = p[1], sz = p[2], x = bx, y = by, z = bz, o = 0;
    p[0] = x; p[1] = y; p[2] = z;
    const slender = (a.order === 0 ? 1 : .6) * sagK * stemK;
    for (let i = 1; i < n; i++) {
      const q = 3 * i, ex = p[q] - sx, ey = p[q + 1] - sy, ez = p[q + 2] - sz;
      sx = p[q]; sy = p[q + 1]; sz = p[q + 2];
      for (let e = 0; e < 9; e++) m[o + 9 + e] = m[o + e];
      o += 9;
      const l = Math.sqrt(ex * ex + ey * ey + ez * ez) || 1e-6, u = i / n, rel = l * invH;
      const dx = (m[o] * ex + m[o + 1] * ey + m[o + 2] * ez) / l, dy = (m[o + 3] * ex + m[o + 4] * ey + m[o + 5] * ez) / l, dz = (m[o + 6] * ex + m[o + 7] * ey + m[o + 8] * ez) / l;
      const hor = Math.sqrt(dx * dx + dz * dz);
      if (hor > 1e-3 && dy > -.6) tip(m, o, dz / hor, -dx / hor, slender * rel * (.25 + hor) * (.4 + u));
      // Lean low on the stem; the top recovers toward vertical.
      if (!a.parent) tip(m, o, lz, -lx, (leaning ? .6 * a.give * rel * (u < .35 ? 2.6 : u < .7 ? 0 : -1.3) : t.lean * .6 * a.give * rel * (u < .5 ? 1.6 : -1)) + crushK * rel * (u < .4 ? 3 : -1.2));
      x += m[o] * ex + m[o + 1] * ey + m[o + 2] * ez;
      y += m[o + 3] * ex + m[o + 4] * ey + m[o + 5] * ez;
      z += m[o + 6] * ex + m[o + 7] * ey + m[o + 8] * ez;
      const g = ground(x, z) + .02;
      if (y < g && sy > ground(sx, sz)) y = g;
      p[q] = x; p[q + 1] = y; p[q + 2] = z;
    }
    for (const k of a.kids) if (!k.gone) walk(k, m, 9 * k.at, p[3 * k.at], p[3 * k.at + 1], p[3 * k.at + 2], stemK, 0);
  };
  for (const a of roots) {
    const crushed = t.crush > 0 && r() < .3 + .7 * t.crush ? t.crush * (.6 + .6 * r()) : 0;
    walk(a, I, 0, a.p[0], a.p[1], a.p[2], (.6 + .8 * r()) * (a.dead ? 1.4 : 1), crushed + (a.dead && r() < .25 ? .3 : 0));
  }
}

const gcd = (a: number, b: number): number => b ? gcd(b, a % b) : a;

function finish(sp: Species, h: Habit, t: Traits, seed: number, roots: Axis[], cycles: number, H: number, W: number,
                detail: number, r: R, nClusters: number, ground: (x: number, z: number) => number, mod = 0): Plant {
  // Depth-first order keeps parents first.
  const list: Axis[] = [];
  let total = 0;
  const visit = (a: Axis) => {
    a.idx = list.length; list.push(a); total += nodes(a);
    if (a.kids.length) { a.kids = a.kids.filter(k => !k.gone && nodes(k) >= 2); for (const k of a.kids) visit(k); }
  };
  for (const a of roots) if (!a.gone && nodes(a) > 1) visit(a);

  // One backing store for every per-node channel.
  const off = new Int32Array(list.length + 1);
  for (let i = 0; i < list.length; i++) off[i + 1] = off[i] + nodes(list[i]);
  const store = new Float32Array(total * 8);
  const POS = store.subarray(0, total * 3), RAD = store.subarray(total * 3, total * 4), YNG = store.subarray(total * 4, total * 5),
    LIT = store.subarray(total * 5, total * 6), FLX = store.subarray(total * 6, total * 7), ALN = store.subarray(total * 7);

  // Pipe model radii, children before parents.
  const tipR = h.tip * mix(.8, 1.05, smooth(t.age, .3, 1)), inv = 1 / (h.pipe + .35);
  // Under instanced sprays the skeleton's own tips are as fine as theirs,
  // and limbs thicken to carry the sprays they will hold.
  const fineK = mod ? clamp((.0006 + h.tip * .4) * .85, .001, .0014) / tipR : 1, load = mod ? 1 + .5 * clamp(H / 2, .6, 2) : 1;
  const girth = h.girth * mix(.7, 1.25, t.age), maxR = Math.min(h.girthMax ?? 1, .004 + .0075 * H * (h.girthMax ? 1.15 : 1)) * mix(.5, 1.1, smooth(t.age, .1, .9)) * (h.tip > .003 ? 1.3 : 1);
  // Each main stem has its own stoutness.
  const stout = new Float32Array(list.length);
  for (let b = 0; b < list.length; b++) { const a = list[b]; stout[b] = a.parent ? mix(1, stout[a.parent.idx], .6) : (.68 + .64 * r()) * (a.born[0] > 0 ? .85 : 1.05); }
  const thickK = (h.tip > .003 ? 6 : h.whorl === 1 ? 8 : h.creep ? .4 : 1.2) / Math.max(.4, H * .5);
  for (let b = list.length - 1; b >= 0; b--) {
    const a = list[b], n = nodes(a), o = off[b];
    const own = a.kind === WOOD.spur ? 1 : a.kind === WOOD.thorn ? .6 : a.kind === WOOD.twig ? 1 : 1.1;
    RAD[o + n - 1] += (a.broken ? own * 2.5 : own) * (a.kind >= WOOD.spur && a.kind !== WOOD.sucker ? 1 : load);
    const woody = a.kind <= WOOD.limb || a.kind === WOOD.sucker, kk = thickK * (a.kind === WOOD.sucker ? 1.7 : 1);
    // Secondary thickening with age, also along bare stretches.
    for (let i = n - 1; i > 0; i--) {
      const l = dist(a, i); ALN[o + i] = l;
      RAD[o + i - 1] += RAD[o + i] + (woody ? l * kk * (.8 + .6 * (cycles - a.born[i])) : l * 2);
    }
    a.flow = RAD[o];
    if (a.parent) RAD[off[a.parent.idx] + a.at] += a.flow;
    for (let i = 0; i < n; i++) {
      const f = RAD[o + i];
      let v = tipR * Math.pow(f, inv); if (f > 6) v *= mix(1, girth, smooth(f, 20, 300)) * mix(1, stout[b], smooth(f, 6, 60));
      if (mod) v *= mix(fineK, 1, smooth(f, load * .8, load * 6));
      // Soft limit keeps taper on the heaviest stems.
      const cap = maxR * stout[b];
      RAD[o + i] = v < cap * .6 ? v : cap * (.6 + .4 * (1 - Math.exp(-(v / cap - .6) * 2.5)));
    }
    if (a.kind === WOOD.thorn) RAD[o + n - 1] *= .2;
    if (!a.parent) for (let i = 0; i < n; i++) RAD[o + i] *= 1 + .2 * (1 - smooth(a.p[3 * i + 1] - ground(a.p[3 * i], a.p[3 * i + 2]), -.02, .12));
  }

  const lo: V3 = [1e9, 1e9, 1e9], hi: V3 = [-1e9, -1e9, -1e9];
  let reach = 0, maxPath = 1e-3;
  for (let b = 0; b < list.length; b++) {
    const a = list[b], o = off[b], n = nodes(a), p = a.p;
    POS.set(p, o * 3);
    for (let i = 0; i < p.length; i += 3) {
      const x = p[i], y = p[i + 1], z = p[i + 2], d = x * x + z * z;
      if (x < lo[0]) lo[0] = x; if (x > hi[0]) hi[0] = x; if (y < lo[1]) lo[1] = y; if (y > hi[1]) hi[1] = y; if (z < lo[2]) lo[2] = z; if (z > hi[2]) hi[2] = z;
      if (d > reach) reach = d;
    }
    if (a.parent) {
      const po = off[a.parent.idx] + a.at, lim = RAD[po] * (mod && a.kind !== WOOD.limb ? .8 : .95);
      ALN[o] = ALN[po];
      for (let i = 0; i < n && RAD[o + i] > lim; i++) RAD[o + i] = lim;
    }
    for (let i = 1; i < n; i++) ALN[o + i] += ALN[o + i - 1];
    if (ALN[o + n - 1] > maxPath) maxPath = ALN[o + n - 1];
  }
  reach = Math.max(.05, Math.sqrt(reach));
  // Hold crown density near the species target by adjusting how stout
  // the finer wood is. Each fine segment then stands for a little more
  // or less twig mass than was simulated.
  if (h.fill) {
    let wood = 0, mean = 0;
    for (let b = 0; b < list.length; b++) for (let i = off[b] + 1; i < off[b + 1]; i++) {
      const w = (ALN[i] - ALN[i - 1]) * (RAD[i] + RAD[i - 1]); wood += w; mean += w * Math.sqrt(POS[3 * i] ** 2 + POS[3 * i + 2] ** 2);
    }
    const crownR = clamp(1.6 * mean / Math.max(wood, 1e-6), reach * .7, reach);
    const want = h.fill * mix(.8, 1.12, t.vigour) * (1 - .25 * t.damage * .5) * 2 * crownR * Math.max(.1, hi[1]);
    const g = clamp(want / Math.max(wood, 1e-6), .85, 2.3);
    for (let i = 0; i < total; i++) RAD[i] *= mix(g, 1 + (g - 1) * .5, smooth(RAD[i], tipR * 2.5, tipR * 10));
  }
  const y0 = Math.min(0, lo[1]), grid = new Shade(reach * 1.05, Math.max(.1, hi[1] - y0) * 1.05);
  for (let i = 1; i < total; i++) grid.add(POS[3 * i], POS[3 * i + 1] - y0, POS[3 * i + 2], .02 + RAD[i] * 4);
  grid.solve();
  { let s = 0; for (let b = 0; b < list.length; b++) { const i = 3 * (off[b + 1] - 1); s += grid.depth(POS[i], POS[i + 1] - y0, POS[i + 2]); } grid.calibrate(sp.info.evergreen ? .5 : .62, s / list.length); }

  const branches: Branch[] = new Array(list.length), areaOf = new Float64Array(list.length);
  for (let bi = 0; bi < list.length; bi++) {
    const a = list[bi], o = off[bi], n = nodes(a), len = ALN[o + n - 1] - ALN[o];
    let area = 0;
    for (let i = 0; i < n; i++) {
      const k = o + i, x = POS[3 * k], y = POS[3 * k + 1], z = POS[3 * k + 2];
      if (i) area += (ALN[k] - ALN[k - 1]) * (RAD[k] + RAD[k - 1]);
      const yrs = cycles - 1 - a.born[i || 1];
      YNG[k] = a.dead ? 0 : clamp(Math.max(1 - yrs / 2.5, 0) * .65 + .45 * (1 - smooth(RAD[k], tipR, tipR * 3.5)));
      if (i === 0 && a.parent) LIT[k] = LIT[off[a.parent.idx] + a.at];
      else LIT[k] = clamp(mix(grid.light(x, y - y0, z), 1, .5 * smooth(Math.sqrt(x * x + z * z) / reach, .5, 1)) * mix(.75, 1, smooth(y - ground(x, z), 0, H * .4)), .08, 1);
    }
    for (let i = 0; i < n; i++) { const u = ALN[o + i] /= maxPath; FLX[o + i] = u * Math.sqrt(u) * (a.dead ? .5 : 1); }
    const kind: WoodKind = a.kind === WOOD.limb && a.flow < 4 * load && a.order > 0 ? WOOD.twig : a.kind;
    const par = a.parent ? a.parent.idx : -1, e = o + n;
    branches[bi] = { id: bi, parent: par, at: a.at, order: a.order, stem: par >= 0 ? branches[par].stem : bi,
      cluster: 0, kind, count: n, pos: POS.subarray(o * 3, e * 3), radius: RAD.subarray(o, e), youth: YNG.subarray(o, e), light: LIT.subarray(o, e),
      flex: FLX.subarray(o, e), along: ALN.subarray(o, e), length: len, dead: a.dead, broken: a.broken, seed: a.seed };
    areaOf[bi] = area;
  }

  // Organs.
  const org: number[] = [], sites: number[] = [];
  const organCap = 1400 * ORGAN_STRIDE;
  // Showy organs first so the cap only trims buds.
  const rules = [...h.organs].sort((p, q) => +(p.kind === "bud") - +(q.kind === "bud"));
  for (const o of rules) {
    const kind = ORGAN[o.kind];
    const evergreen = o.kind === "spray" || o.kind === "frond" || o.kind === "leaf";
    let mult = (evergreen || o.kind === "bud" ? 1 : t.retain * mix(.4, 1, smooth(t.age, 0, .4))) * (evergreen ? Math.min(1.2, detail) : 1);
    let sizeK = evergreen && detail < 1 ? 1 / Math.sqrt(Math.max(.4, detail)) : 1;
    if (o.kind === "bud") mult *= Math.min(1, (o.max ?? 50) / Math.max(1, list.length * o.rate * .6));
    else if (o.max && !o.along) mult = Math.min(mult, o.max * Math.min(1.2, .6 + .4 * t.retain) / Math.max(1, list.length * o.rate * .55 * (o.bunch ? o.bunch * .6 + .5 : 1) * Math.min(1, o.patch ?? 1)));
    if (o.along && o.max && o.kind !== "spray") {
      let L = 0;
      for (const a of list) if (!a.dead && a.patch <= (o.patch ?? 2)) for (let i = 1; i < nodes(a); i++) { const y = cycles - 1 - a.born[i]; if (o.kind === "gall" ? y >= 1 : y <= 1) L += dist(a, i); }
      mult = Math.min(mult * 3, o.max * (.5 + .5 * t.retain) / Math.max(1e-3, L * o.rate));
    }
    let made = 0;
    const hard = o.max && o.kind !== "spray" ? Math.ceil(o.max * 1.15) : 1e9;
    if (o.kind === "spray") {
      // Spread a bounded number of sprays evenly over the young wood.
      let L = 0, ends = 0;
      for (let b = 0; b < list.length; b++) { const a = list[b]; if (a.dead) continue; if (!a.kids.length) ends++; for (let i = 1; i < nodes(a); i++) if (cycles - 1 - a.born[i] <= 3) L += dist(a, i); }
      const want = L * o.rate * mult, cap = (o.max ?? 900) * Math.min(1, .5 + .5 * detail) * mix(.8, 1.1, t.vigour) - ends;
      const f = clamp(cap * clamp(.45 + H * W / (h.h * h.h * h.w) * .55, .5, 1.15) / Math.max(1, want), .1, 4);
      mult *= f; sizeK *= clamp(Math.pow(f, -.25), .9, 1.3);
    }
    const patch = o.patch !== undefined ? o.patch * Math.min(1.5, .5 + t.retain * .5) : 2;
    // Walk with a stride so a hard cap samples the whole crown.
    const N = list.length; let stride = Math.floor(N * .618) | 1; while (gcd(stride, N) !== 1) stride += 2;
    for (let w = 0; w < N && org.length < organCap && made < hard; w++) {
      const bi = (w * stride) % N, a = list[bi], b = branches[bi];
      if (a.kind === WOOD.thorn || a.patch > patch) continue;
      // A few browned sprays cling to recently dead juniper.
      const browned = a.dead > 0;
      if (browned && !(o.kind === "spray" && a.dead < .75 && !a.kids.length && r() < .5)) continue;
      const n = b.count;
      sites.length = 0;
      if (o.along) {
        if (a.kind === WOOD.sucker && !evergreen) continue;
        if (browned) sites.push(1 - n); else for (let i = 1; i < n; i++) {
          const yrs = cycles - 1 - a.born[i];
          if (o.kind === "gall" ? yrs < 1 || b.radius[i] > .012 : yrs > (evergreen ? 3 : 1)) continue;
          for (let m = Math.floor(o.rate * mult * dist(a, i) + r()); m > 0; m--) sites.push(i);
        }
        if (o.kind === "spray" && !browned && !a.kids.length) sites.push(1 - n);
      } else {
        if (a.kind === WOOD.sucker && o.kind !== "bud" && !evergreen) continue;
        if (r() >= o.rate * mult * (a.kind === WOOD.spur ? .5 : 1)) continue;
        if (a.broken && o.kind !== "fruitCone") continue;
        let end = true;
        for (const k of a.kids) if (k.kind === WOOD.limb || (k.kind === WOOD.twig && k.at >= n - 1)) { end = false; break; }
        if (!end) continue;
        sites.push(n - 1);
      }
      for (const s of sites) {
        const terminal = s < 0 || !o.along, i = Math.abs(s);
        const d0 = dirAt(a, i);
        let p = P(a, i);
        if (!terminal) { const f = r(), q = 3 * i - 3; p = [mix(a.p[q], p[0], f), mix(a.p[q + 1], p[1], f), mix(a.p[q + 2], p[2], f)]; }
        const bunch = o.bunch ? Math.min(o.bunch + 1, 1 + Math.floor(r() * o.bunch + (o.bunch > 2 ? 1 : 0))) : 1;
        for (let q = 0; q < bunch; q++) {
          let d: V3;
          if (o.kind === "gall") d = d0;
          else if (o.kind === "fruitCone") d = unit(d0[0] * .3, 1, d0[2] * .3);
          else if (o.kind === "frond") d = unit(Math.cos(q * G + a.roll), .2 + .5 * r(), Math.sin(q * G + a.roll));
          else d = tilt(d0, terminal ? (bunch > 1 || o.hang ? .4 + .8 * r() : .15 * r()) : (o.kind === "spray" ? .35 : .5) + .6 * r(), r() * TAU + q * G);
          if (o.kind === "spray" && h.creep && p[1] < H * .5 && r() < .45) d = unit(d[0] + p[0] * .5, -.25 - .3 * r(), d[2] + p[2] * .5);
          const hg = o.hang ?? 0;
          if (hg) d = unit(d[0] * (1 - hg * .6), mix(d[1], -1, hg), d[2] * (1 - hg * .6));
          const jit = o.kind === "spray" ? .8 : .4;
          let nrm = unit(p[0] / reach + gauss(r) * jit, .8, p[2] / reach + gauss(r) * jit);
          const dp = nrm[0] * d[0] + nrm[1] * d[1] + nrm[2] * d[2];
          nrm = Math.abs(dp) > .98 ? perp(d) : unit(nrm[0] - d[0] * dp, nrm[1] - d[1] * dp, nrm[2] - d[2] * dp);
          const len = o.length * (.75 + .5 * r()) * sizeK;
          if (o.kind === "spray" && d[1] < 0 && p[1] + d[1] * len < 0) { d = unit(d[0], Math.max(d[1], -p[1] / len), d[2]); }
          const sp2 = o.kind === "berry" && q > 0 ? len : 0;
          // Sprays overlap back along the twig so no bare tip pokes out.
          const back = o.kind === "spray" && terminal ? Math.min(len * .5, b.length) : 0;
          org.push(p[0] - d[0] * back + (sp2 && gauss(r) * sp2), p[1] - d[1] * back + (sp2 && gauss(r) * sp2), p[2] - d[2] * back + (sp2 && gauss(r) * sp2),
            d[0], d[1], d[2], nrm[0], nrm[1], nrm[2], len, len * o.width, browned ? ORGAN.drySpray : kind, r(), bi, i, b.light[i]);
          made++;
          areaOf[bi] += len * len * o.width * .6;
        }
      }
    }
  }

  const clusters = clusterize(branches, areaOf, nClusters, W);
  const rts: Root[] = [];
  let collar = .03, area = 0;
  for (const b of branches) {
    area += areaOf[b.id];
    if (b.parent >= 0) continue;
    rts.push({ x: b.pos[0], z: b.pos[2], radius: b.radius[0], dir: unit(b.pos[3] - b.pos[0], b.pos[4] - b.pos[1], b.pos[5] - b.pos[2]), branch: b.id, dead: b.dead });
    collar = Math.max(collar, Math.hypot(b.pos[0], b.pos[2]) + b.radius[0]);
  }
  return { species: sp.info, seed, traits: t, branches, organs: Float32Array.from(org), organCount: org.length / ORGAN_STRIDE, clusters, roots: rts,
    height: hi[1], radius: reach, collar, lo, hi, area, segments: total - list.length };
}

// Split into subtrees of similar area, then merge neighbours in space.
function clusterize(br: Branch[], area: Float64Array, K: number, W: number): Cluster[] {
  const n = br.length, sub = new Float64Array(n), cx = new Float64Array(n * 3);
  for (let i = n - 1; i >= 0; i--) {
    const b = br[i], m = (b.count >> 1) * 3, a = area[i] + 1e-7;
    sub[i] += a; for (let c = 0; c < 3; c++) cx[3 * i + c] += b.pos[m + c] * a;
    if (b.parent >= 0) { sub[b.parent] += sub[i]; for (let c = 0; c < 3; c++) cx[3 * b.parent + c] += cx[3 * i + c]; }
  }
  let total = 0; for (const b of br) if (b.parent < 0) total += sub[b.id];
  const target = total / Math.max(1, K * 2);
  const group = new Int32Array(n).fill(-1);
  const units: { a: number; c: V3; root: number }[] = [];
  for (let i = 0; i < n; i++) {
    const b = br[i];
    const pg = b.parent >= 0 ? group[b.parent] : -1;
    const inherited = pg >= 0 && (sub[units[pg].root] <= target || sub[i] < target * .25);
    if (inherited) { group[i] = pg; continue; }
    group[i] = units.length; units.push({ a: 0, c: [0, 0, 0], root: i });
  }
  for (let i = 0; i < n; i++) {
    const u = units[group[i]], b = br[i], m = (b.count >> 1) * 3, a = area[i] + 1e-7;
    u.a += a; for (let c = 0; c < 3; c++) u.c[c] += b.pos[m + c] * a;
  }
  units.forEach(u => { u.c = [u.c[0] / u.a, u.c[1] / u.a, u.c[2] / u.a]; });
  // Seed centres far apart, then a few capacity-aware k-means rounds.
  K = Math.max(1, Math.min(K, units.length));
  const cen: V3[] = [units.reduce((p, q) => q.a > p.a ? q : p).c.slice() as V3];
  const d2 = (p: V3, q: V3) => (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2 * .5 + (p[2] - q[2]) ** 2;
  while (cen.length < K) {
    let best = units[0], bs = -1;
    for (const u of units) { let m = 1e9; for (const c of cen) m = Math.min(m, d2(c, u.c)); const s = m * Math.sqrt(u.a); if (s > bs) { bs = s; best = u; } }
    cen.push(best.c.slice() as V3);
  }
  const of = new Int32Array(units.length);
  const idx = units.map((_, i) => i).sort((p, q) => units[q].a - units[p].a);
  for (let it = 0; it < 5; it++) {
    const load = new Float64Array(K), acc = cen.map(() => [0, 0, 0]);
    for (const i of idx) {
      let bk = 0, bs = 1e18;
      for (let k = 0; k < K; k++) { const s = d2(cen[k], units[i].c) + W * W * .5 * (load[k] * K / total) ** 2; if (s < bs) { bs = s; bk = k; } }
      of[i] = bk; load[bk] += units[i].a; for (let c = 0; c < 3; c++) acc[bk][c] += units[i].c[c] * units[i].a;
    }
    for (let k = 0; k < K; k++) if (load[k] > 0) cen[k] = [acc[k][0] / load[k], acc[k][1] / load[k], acc[k][2] / load[k]];
  }
  const out: Cluster[] = [], remap = new Int32Array(K).fill(-1);
  for (let i = 0; i < n; i++) {
    const k = of[group[i]], b = br[i];
    if (remap[k] < 0) { remap[k] = out.length; out.push({ branches: [], root: i, center: cen[k], lo: [1e9, 1e9, 1e9], hi: [-1e9, -1e9, -1e9], area: 0 }); }
    b.cluster = remap[k];
    const c = out[b.cluster]; c.branches.push(i); c.area += area[i];
    for (let q = 0; q < b.pos.length; q += 3) for (let a = 0; a < 3; a++) { const v = b.pos[q + a]; if (v < c.lo[a]) c.lo[a] = v; if (v > c.hi[a]) c.hi[a] = v; }
  }
  return out;
}

// ---- Variant sets -------------------------------------------------------

export const archetypes: { name: string; traits: Partial<Traits> }[] = [
  { name: "mature", traits: { age: .55, vigour: .7, damage: .15, lean: .15, asymmetry: .3, crush: 0, breakage: .1, dieback: .1 } },
  { name: "young", traits: { age: .22, vigour: .75, damage: .05, deadwood: 0, breakage: 0, dieback: 0, crush: 0 } },
  { name: "old", traits: { age: .9, vigour: .7, crush: 0, damage: .45, deadwood: .2, dieback: .3, breakage: .35, lean: .3, asymmetry: .4 } },
  { name: "lopsided", traits: { age: .6, vigour: .75, asymmetry: .8, lean: .5, damage: .2, crush: 0, breakage: .15, dieback: .15 } },
  { name: "browsed", traits: { age: .55, browse: .95, vigour: .55, damage: .4, crush: 0, breakage: .1 } },
  { name: "lush", traits: { age: .5, vigour: 1, damage: .05, deadwood: .03, breakage: 0, dieback: 0, crush: 0, retain: 1.5 } },
  { name: "broken", traits: { age: .75, damage: .9, breakage: 1, dieback: .7, deadwood: .3, crush: .35, vigour: .6 } },
  { name: "sparse", traits: { age: .35, vigour: .25, asymmetry: .6, dieback: .3 } },
  { name: "veteran", traits: { age: .75, vigour: .9, damage: .25, deadwood: .12, breakage: .2, dieback: .15, crush: 0, asymmetry: .35, lean: .2 } },
];

/** A spread of distinct individuals of one species for instancing. */
export function variantSet(id: SpeciesId | number, count = 6, seed = 1): GrowOptions[] {
  const s = findSpecies(id).info;
  return Array.from({ length: count }, (_, i) => {
    const a = archetypes[i % archetypes.length], sd = seed * 1000 + s.index * 37 + i;
    const traits = { ...a.traits };
    if (s.evergreen && traits.browse) traits.browse *= .2;
    return { species: s.id, seed: sd, lightDir: i * G, ...traits };
  });
}

/** Pick the variant of a set whose traits best match a site. */
export function pickVariant(set: GrowOptions[], want: Partial<Traits>, jitter = 0) {
  let best = 0, bs = 1e9;
  set.forEach((v, i) => {
    const t = { ...sampleTraits(v.species, v.seed ?? 1), ...v } as Traits;
    let s = ((Math.sin(jitter * 12.9898 + i * 78.233) * 43758.5453) % 1 + 1) % 1 * .15;
    for (const k of ["age", "vigour", "damage", "browse", "asymmetry", "lean", "deadwood"] as const) if (want[k] !== undefined) s += (want[k]! - t[k]) ** 2;
    if (s < bs) { bs = s; best = i; }
  });
  return best;
}

