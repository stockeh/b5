import { C, CARD, PART, S, SEG, type BushLibrary, type BushMaterials, type BushPlant, type PartMaterial, type V3 } from "./lead-types";
import { clamp01, footingOf, rng, smooth } from "./grounding-species";

// Adds what ties a grown skeleton to the ground: stems carried below
// the surface, flared collars, surface roots on stout stems, broken
// stubs, fallen sticks and loose litter. Snow depends on the site, so
// it lives in the shader (grounding-shader.ts).

const TAU = Math.PI * 2;
const BURY = .15;

const norm = (v: V3): V3 => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const woody = (p: number) => p === PART.bark || p === PART.twig || p === PART.dead;

export interface Stem { x: number; z: number; r: number; dx: number; dz: number; o: number }

// Where each stem crosses the ground, stoutest first.
export function stemsOf(seg: Float32Array): Stem[] {
  const out: Stem[] = [];
  for (let o = 0; o < seg.length; o += SEG) {
    if (!woody(seg[o + S.part])) continue;
    const y0 = seg[o + 1], y1 = seg[o + 4];
    if (y0 > .03 || y1 <= .03 || y1 <= y0) continue;
    const t = clamp01(-y0 / (y1 - y0));
    const ex = seg[o + 3] - seg[o], ez = seg[o + 5] - seg[o + 2], ey = y1 - y0;
    out.push({ x: seg[o] + ex * t, z: seg[o + 2] + ez * t, r: seg[o + 6] + (seg[o + 7] - seg[o + 6]) * t, dx: ex / ey, dz: ez / ey, o });
  }
  return out.sort((a, b) => b.r - a.r);
}

export const keepExtent = (p: BushPlant, e: Extent) => { extents.set(p.seg, e); };

// Centre and typical reach of the crown. `plant.radius` follows the
// single longest shoot, which overstates most crowns.
export interface Extent { x: number; z: number; r: number }
const extents = new WeakMap<Float32Array, Extent>();
export function extentOf(p: BushPlant): Extent {
  let e = extents.get(p.seg);
  if (e) return e;
  const s = p.seg, c = p.cards ?? new Float32Array(0);
  let w = 0, x = 0, z = 0, q = 0;
  const acc = (px: number, pz: number, a: number) => { w += a; x += a * px; z += a * pz; q += a * (px * px + pz * pz); };
  // Weight by length, so the fine outer growth counts as much as trunks.
  for (let o = 0; o < s.length; o += SEG) if (s[o + 4] > .1)
    acc(s[o + 3], s[o + 5], Math.hypot(s[o + 3] - s[o], s[o + 4] - s[o + 1], s[o + 5] - s[o + 2]) * .01);
  for (let o = 0; o < c.length; o += CARD) if (c[o + C.part] === PART.leaf || c[o + C.part] === PART.dryLeaf)
    acc(c[o] + c[o + 3] / 2, c[o + 2] + c[o + 5] / 2, Math.hypot(c[o + 3], c[o + 4], c[o + 5]) * Math.hypot(c[o + 6], c[o + 7], c[o + 8]));
  if (w <= 0) e = { x: 0, z: 0, r: Math.max(.2, p.radius * .8) };
  else {
    x /= w; z /= w;
    const rms = Math.sqrt(Math.max(0, q / w - x * x - z * z));
    e = { x: x * .7, z: z * .7, r: Math.max(.2, Math.min(p.radius * .85, rms * 1.6)) };
  }
  extents.set(p.seg, e);
  return e;
}

const key = (x: number, y: number, z: number) => ((Math.round(x * 2000) + 65536) * 131072 + Math.round(z * 2000) + 65536) * 8192 + Math.round(y * 2000) + 2048;

// Also accepts the earlier (plant, library, materials) call.
export function dressPlant(plant: BushPlant, second?: BushMaterials | BushLibrary, third?: BushMaterials): BushPlant {
  const materials = third ?? (second && "parts" in second ? second : undefined);
  const F = footingOf(plant);
  const r = rng(9173 + plant.species * 7919 + plant.variant * 104729);
  const age = clamp01(plant.age ?? .5), vigor = clamp01(plant.vigor ?? .6);
  const src = plant.seg, srcCards = plant.cards ?? new Float32Array(0);
  // Growth may append expanded copies of shared sprays after the first
  // `skeleton` segments. Those copies must stay exactly as they are.
  const skeleton = (plant as { skeleton?: number }).skeleton;
  const own = skeleton !== undefined ? Math.min(src.length, skeleton * SEG) : src.length;
  const stems = stemsOf(own < src.length ? src.subarray(0, own) : src);
  const ext = extentOf(plant);
  const seg: number[] = [], cards: number[] = [];
  let units = plant.units;

  const add = (a: V3, b: V3, r0: number, r1: number, part: number, tone: number, hue: number, unit: number, order: number, seed: number) =>
    seg.push(a[0], a[1], a[2], b[0], b[1], b[2], r0, r1, part, tone, clamp01(hue), unit, order, 0, seed, 0);
  const copy = (o: number) => { for (let k = 0; k < SEG; k++) seg.push(src[o + k]); return seg.length - SEG; };
  const card = (b: V3, ax: V3, sd: V3, part: number, tone: number, hue: number, unit: number, along: number, seed: number) =>
    cards.push(b[0], b[1], b[2], ax[0], ax[1], ax[2], sd[0], sd[1], sd[2], part, r(), tone, clamp01(hue), unit, along, seed);

  // ---- flare and burial, following each stem up from the ground ----
  const flareH = (rad: number) => Math.min(.3, .05 + rad * 6);
  const gain = F.flare * (.6 + .6 * age);
  const flareAt = (y: number, rad: number) => {
    const t = 1 - clamp01(y / flareH(rad));
    return 1 + gain * smooth(rad, .004, .02) * (.7 * t * t * t + .3 * t);
  };
  const low = new Map<number, number>();
  for (let o = 0; o < own; o += SEG) if (src[o + 1] < .35 && src[o + 4] > src[o + 1] && woody(src[o + S.part])) {
    const k = key(src[o], src[o + 1], src[o + 2]), prev = low.get(k);
    if (prev === undefined || src[o + 6] > src[prev + 6]) low.set(k, o);
  }
  const owner = new Map<number, Stem>(), first = new Set<number>();
  for (const s of stems) {
    first.add(s.o);
    let o: number | undefined = s.o;
    for (let n = 0; o !== undefined && n < 12 && !owner.has(o); n++) {
      owner.set(o, s);
      if (src[o + 4] > flareH(s.r)) break;
      o = low.get(key(src[o + 3], src[o + 4], src[o + 5]));
    }
  }
  // Untouched runs are copied straight across; only edited segments
  // pass through `seg`.
  const runs: number[] = [];
  let run = 0, mark = 0;
  for (let o = 0; o < own; o += SEG) {
    const s = owner.get(o);
    if (!s) continue;
    runs.push(run, o, mark, seg.length); run = o + SEG; mark = seg.length;
    const ax = src[o], ay = src[o + 1], az = src[o + 2], bx = src[o + 3], by = src[o + 4], bz = src[o + 5], r0 = src[o + 6], r1 = src[o + 7];
    if (first.has(o) && ay > -BURY + .03) {
      // Carry the stem on down so a slope never opens a gap under it.
      const drop = ay + BURY, k = Math.min(1, .6 / (Math.hypot(s.dx, s.dz) || 1));
      const q = copy(o);
      seg[q] = ax - s.dx * drop * k; seg[q + 1] = -BURY; seg[q + 2] = az - s.dz * drop * k;
      seg[q + 3] = ax; seg[q + 4] = ay; seg[q + 5] = az;
      seg[q + 6] = seg[q + 7] = r0 * flareAt(ay, s.r);
    }
    // Split long segments near the ground so the flare curves.
    const H = flareH(s.r);
    const cuts = gain > 0 && s.r > .008 ? [.15, .4, .75].map(f => f * H).filter(c => c > ay + .012 && c < by - .012) : [];
    cuts.push(by);
    let pa = ax, pb = ay, pc = az, pr = r0;
    for (const c of cuts) {
      const t = (c - ay) / (by - ay), last = c === by;
      const x = last ? bx : ax + (bx - ax) * t, z = last ? bz : az + (bz - az) * t, rr = r0 + (r1 - r0) * t;
      const q = copy(o);
      seg[q] = pa; seg[q + 1] = pb; seg[q + 2] = pc; seg[q + 3] = x; seg[q + 4] = c; seg[q + 5] = z;
      seg[q + 6] = pr * flareAt(pb, s.r); seg[q + 7] = rr * flareAt(c, s.r);
      pa = x; pb = c; pc = z; pr = rr;
    }
  }

  const collar = Math.max(.08, plant.collar || .2), crown = ext.r;
  const stout = stems[0]?.r ?? .01;
  const size = Math.min(1.6, Math.max(.5, plant.height / 1.6));

  // ---- surface roots ----
  for (const s of stems.slice(0, 3)) {
    if (s.r < .016 || F.roots <= 0) break;
    const count = Math.round(F.roots * (.5 + age) + r() - .3);
    const unit = src[s.o + S.unit], seed = src[s.o + S.seed], hue = src[s.o + S.hue], part = src[s.o + S.part];
    const turn = r() * TAU;
    for (let k = 0; k < count; k++) {
      let a = turn + k * TAU / count + (r() - .5) * .9;
      const len = Math.min(.6, s.r * (5 + 7 * r())), g = s.r * (.4 + .2 * r());
      let p: V3 = [s.x + Math.cos(a) * s.r * .6, Math.min(.07, s.r * 1.4), s.z + Math.sin(a) * s.r * .6];
      const steps = 4;
      for (let j = 0; j < steps; j++) {
        const t = (j + 1) / steps;
        a += (r() - .5) * .5;
        const q: V3 = [p[0] + Math.cos(a) * len / steps, g * (.8 - 1.5 * t) - .03 * t * t, p[2] + Math.sin(a) * len / steps];
        add(p, q, g * (1 - .75 * j / steps), g * (1 - .75 * t), part, .8, hue, unit, 1, seed);
        p = q;
      }
    }
  }

  const near = (spread: number): [number, number] => {
    const s = stems.length ? stems[Math.floor(r() * Math.min(stems.length, 10))] : { x: 0, z: 0 };
    const a = r() * TAU, d = spread * (.3 + .7 * Math.sqrt(r()));
    return [s.x + Math.cos(a) * d, s.z + Math.sin(a) * d];
  };

  // ---- broken stubs ----
  const stubs = Math.round(F.stubs * (.2 + 1.3 * age) * (.6 + .8 * r()));
  for (let k = 0; k < stubs; k++) {
    const [x, z] = near(.1 + collar * .6), u = units++, seed = r();
    const g = Math.max(.004, Math.min(.022, stout * (.4 + .4 * r())));
    const len = (.08 + .28 * r() ** 1.5) * size, a = r() * TAU, lean = .15 + .7 * r();
    let d = norm([Math.cos(a) * lean, 1, Math.sin(a) * lean]);
    let p: V3 = [x, -.08, z];
    const tone = .75 + .3 * r(), hue = r();
    for (let j = 0; j < 3; j++) {
      const l = (len + .08) / 3, q: V3 = [p[0] + d[0] * l, p[1] + d[1] * l, p[2] + d[2] * l];
      add(p, q, g * (1 - .12 * j), g * (j === 2 ? .6 : 1 - .12 * (j + 1)), PART.dead, tone, hue, u, 1, seed);
      p = q; d = norm([d[0] + (r() - .5) * .3, d[1], d[2] + (r() - .5) * .3]);
    }
  }

  // ---- fallen sticks ----
  const debris = Math.round(F.debris * (.4 + age) * (.6 + .8 * r()));
  for (let k = 0; k < debris; k++) {
    const u = units++, seed = r();
    const a0 = r() * TAU, d0 = crown * .8 * r() ** 1.2;
    let a = r() * TAU;
    const len = Math.min(crown * 1.1, (.2 + .5 * r()) * size), g = Math.min(stout * .7, (.004 + .007 * r() ** 2) * Math.min(1.3, size));
    const tone = .7 + .35 * r(), hue = r();
    // One end may rest propped against the crown.
    const prop = r() < .3 ? (.05 + .12 * r()) * size : 0;
    let p: V3 = prop ? [Math.cos(a0) * collar, g + prop, Math.sin(a0) * collar] : [ext.x + Math.cos(a0) * d0, g * .8, ext.z + Math.sin(a0) * d0];
    if (prop) a = a0 + (r() - .5);
    for (let j = 0; j < 4; j++) {
      a += (r() - .5) * .45;
      const t = (j + 1) / 4;
      const q: V3 = [p[0] + Math.cos(a) * len / 4, g * (.5 + .8 * r()) + prop * (1 - t) - (j === 3 ? g : 0), p[2] + Math.sin(a) * len / 4];
      add(p, q, g * (1 - .6 * j / 4), g * (1 - .6 * t), PART.dead, tone, hue, u, 2, seed);
      if (j > 0 && j < 3 && r() < .6) {
        const b = a + (r() < .5 ? -1 : 1) * (.5 + .5 * r()), l = len * (.2 + .25 * r());
        add(q, [q[0] + Math.cos(b) * l, g * .6 + .03 * r(), q[2] + Math.sin(b) * l], g * .55, g * .25, PART.dead, tone, hue, u, 3, seed);
      }
      p = q;
    }
  }

  // ---- loose litter ----
  const parts = (materials?.partsFor?.(plant) ?? materials?.parts(plant.species)) as (PartMaterial & { aspect?: number; length?: number })[] | undefined;
  const lit = parts?.[PART.litter];
  if (lit?.sprites?.length) {
    const u = units++, seed = r();
    const natural = lit.length ?? .3, aspect = lit.aspect ?? 1;
    // A sprite may hold one leaf or a whole patch of them.
    const patch = natural >= .25;
    const count = Math.round(F.leaves * (patch ? .45 : 1) * (.5 + .7 * age) * (.6 + .6 * vigor));
    for (let k = 0; k < count; k++) {
      const a0 = r() * TAU, d0 = crown * (.1 + .9 * r() ** 1.3);
      const L = Math.min((patch ? natural : .04 + .06 * F.broad) * (.75 + .5 * r()), Math.max(.12, crown * 1.2)), a = r() * TAU;
      const up = patch ? .03 + .1 * r() : .1 + .5 * r() ** 2;
      const ax = norm([Math.cos(a), up, Math.sin(a)]);
      let sd = norm(cross(ax, [0, 1, 0]));
      sd = norm([sd[0], (r() - .5) * (patch ? .2 : .9), sd[2]]);
      const w = L * aspect / 2;
      const cx = ext.x + Math.cos(a0) * d0, cz = ext.z + Math.sin(a0) * d0;
      card([cx - ax[0] * L / 2, .03 + Math.abs(sd[1]) * w + .015 * r(), cz - ax[2] * L / 2],
        [ax[0] * L, ax[1] * L, ax[2] * L], [sd[0] * w, sd[1] * w, sd[2] * w], PART.litter, .8 + .3 * r(), r(), u, 0, seed);
    }
  }

  const outCards = new Float32Array(srcCards.length + cards.length);
  outCards.set(srcCards); outCards.set(cards, srcCards.length);
  runs.push(run, own, mark, seg.length);
  const edited = Float32Array.from(seg);
  let kept = 0; for (let k = 0; k < runs.length; k += 4) kept += runs[k + 1] - runs[k];
  const head = kept + edited.length;
  const out = new Float32Array(head + src.length - own);
  let to = 0;
  for (let k = 0; k < runs.length; k += 4) {
    out.set(src.subarray(runs[k], runs[k + 1]), to); to += runs[k + 1] - runs[k];
    out.set(edited.subarray(runs[k + 2], runs[k + 3]), to); to += runs[k + 3] - runs[k + 2];
  }
  out.set(src.subarray(own), head);
  extents.set(out, ext);
  const dressed: BushPlant & { skeleton?: number } = { ...plant, seg: out, cards: outCards, units };
  if (skeleton !== undefined) dressed.skeleton = head / SEG;
  return dressed;
}
