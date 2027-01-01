import { PART, type BushPlant, type V3 } from "./lead-types";
import { rng } from "./growth-sim";
import type { Traits } from "./growth-types";

// Junipers. Foliage is laid as overlapping, combed sprays over one
// continuous lumpy surface, with a darker inner layer that closes gaps.
// Wood stays mostly inside that shell.

const TAU = Math.PI * 2, G = 2.39996, ASPECT = .75;
const clamp = (x: number, a = 0, b = 1) => x < a ? a : x > b ? b : x;
const smooth = (x: number, a: number, b: number) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };
const unit = (x: number, y: number, z: number): V3 => { const l = Math.sqrt(x * x + y * y + z * z) || 1; return [x / l, y / l, z / l]; };
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const add = (a: V3, d: V3, k: number): V3 => [a[0] + d[0] * k, a[1] + d[1] * k, a[2] + d[2] * k];
const lerp = (a: V3, b: V3, t: number): V3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

type Out = Omit<BushPlant, "species" | "variant"> & { traits: Traits };

function builder(seed: number) {
  const r = rng(seed * 13 + 7), g = () => r() + r() - 1;
  const seg: number[] = [], cards: number[] = [], roots: V3[] = [];
  const useed = Array.from({ length: 8 }, () => r());
  let height = 0, radius = 0;
  const reach = (x: number, y: number, z: number) => { if (y > height) height = y; const q = Math.hypot(x, z); if (q > radius) radius = q; };
  // Smooth value field in [0, 1] for shared colour and flow.
  const ph = Array.from({ length: 6 }, () => r() * TAU);
  const field = (x: number, y: number, z: number, f = 2.5) =>
    clamp(.5 + .3 * Math.sin(x * f + ph[0] + y * f * .7) + .25 * Math.sin(z * f * 1.3 + ph[1] - x * f * .6) + .2 * Math.sin(y * f * 1.7 + z * f + ph[2]));
  const wood = (pts: V3[], r0: number, r1: number, u: number, order: number, a0: number, a1: number, dead = false) => {
    const n = pts.length - 1, tone = .9 + .15 * r();
    for (let i = 0; i < n; i++) {
      const a = pts[i], b = pts[i + 1], ra = r0 + (r1 - r0) * i / n, rb = r0 + (r1 - r0) * (i + 1) / n;
      seg.push(a[0], a[1], a[2], b[0], b[1], b[2], ra, rb, dead ? PART.dead : rb < .004 ? PART.twig : PART.bark, tone, dead ? .8 : rb < .004 ? .8 : .25,
        u, order, a0 + (a1 - a0) * (i + 1) / n, useed[u], 0);
      reach(b[0], b[1], b[2]);
    }
  };
  // A spray centred near `c`, running along `d` with its face toward `n`.
  const spray = (c: V3, d: V3, n: V3, len: number, roll: number, tone: number, hue: number, u: number, along: number, part: number = PART.leaf, aspect = ASPECT, floor = .01) => {
    let s = cross(d, n); const sl = Math.hypot(s[0], s[1], s[2]);
    s = sl < 1e-3 ? unit(d[2], 0, -d[0] + 1e-3) : [s[0] / sl, s[1] / sl, s[2] / sl];
    const m = cross(s, d), cr = Math.cos(roll), sr = Math.sin(roll);
    s = [s[0] * cr + m[0] * sr, s[1] * cr + m[1] * sr, s[2] * cr + m[2] * sr];
    const w = len * aspect / 2, b = add(c, d, -len * .5);
    const low = Math.min(b[1], b[1] + d[1] * len) - Math.abs(s[1]) * w * .35;
    if (low < floor) b[1] += floor - low;
    cards.push(b[0], b[1], b[2], d[0] * len, d[1] * len, d[2] * len, s[0] * w, s[1] * w, s[2] * w, part, part === PART.leaf ? clamp(hue * .6 + r() * .5 - .05, 0, .999) : r(), tone, clamp(hue), u, clamp(along), useed[u]);
    reach(b[0] + d[0] * len, b[1] + d[1] * len, b[2] + d[2] * len);
  };
  const done = (t: Traits, collar: number): Out => {
    const out: Out = { seg: Float32Array.from(seg), cards: Float32Array.from(cards), units: 8, height, radius, collar, roots, age: t.age, vigor: t.vigour, traits: t };
    if (t.asymmetry > .5 || t.lean > .45) out.facing = [Math.cos(t.lightDir), Math.sin(t.lightDir)];
    return out;
  };
  return { r, g, roots, field, wood, spray, done };
}

// lod draws about 700 foliage cards per plant.
const budget = (n: number, detail: number) => Math.round(Math.min(1300, n * clamp(.4 + .75 * detail, .5, 1.5)));

/** Juniperus scopulorum: a dense ovoid column of ascending sprays. */
export function growRockJuniper(seed: number, t: Traits, height?: number, detail = .8): Out {
  const B = builder(seed), { r, g } = B;
  const old = smooth(t.age, .6, .95);
  const H = (height ?? 2.3) * 1.0, R = H * (.36 + .04 * old + .03 * r());
  const L = .3 + .04 * old; // mean card length
  const base = H * (.05 + .06 * old), belly = .25 + .1 * r() + .1 * old;
  const lx = Math.cos(t.lightDir), lz = Math.sin(t.lightDir), lean = t.lean * .12 * H;
  const axis = (v: number): V3 => [lx * lean * v * v, base + (H - base) * v, lz * lean * v * v];
  // Profile: rounded foot, full belly, tapering to a blunt or pointed top.
  const sharp = .1 + .4 * r() + .5 * old;
  const prof = (v: number) => v < belly ? Math.sqrt(1 - ((belly - v) / (belly * 1.6)) ** 2) : Math.pow(Math.max(0, 1 - ((v - belly) / (1 - belly)) ** (1.5 + sharp)), .8);
  // Lumps: upright masses, each the foliage of one ascending limb.
  const lumps = Array.from({ length: 9 + Math.floor(4 * old) }, (_, i) => ({ a: i * G + g() * .4, v: .08 + .8 * ((i * .618 + r() * .2) % 1), w: .5 + .4 * r(), h: .12 + .12 * r(), k: (.22 + .25 * r()) * (1 + .3 * old) }));
  const ph = r() * TAU, ph2 = r() * TAU;
  const bump = (a: number, v: number) => {
    let s = 0;
    for (const l of lumps) {
      let da = (a - l.a) % TAU; if (da > Math.PI) da -= TAU; if (da < -Math.PI) da += TAU;
      const q = (da / l.w) ** 2 + ((v - l.v) / l.h) ** 2;
      if (q < 4) s = Math.max(s, l.k * Math.exp(-q * 1.3));
    }
    return s;
  };
  const rad = (a: number, v: number) => R * prof(v) * (.8 + bump(a, v) + .07 * Math.sin(2 * a + ph + v * 2) + .05 * Math.sin(3 * a + ph2) + t.asymmetry * .25 * Math.cos(a - t.lightDir));
  const at = (a: number, v: number, k = 1): V3 => { const c = axis(v), q = rad(a, v) * k; return [c[0] + Math.cos(a) * q, c[1], c[2] + Math.sin(a) * q]; };
  const unitOf = (a: number, v: number) => (((Math.floor((a / TAU + 10) * 4) % 4) + (v > .5 ? 4 : 0)));

  // Trunk and hidden limbs.
  const trunk: V3[] = [[0, -.15, 0], [0, .02, 0]];
  for (let i = 0; i <= 8; i++) trunk.push(axis(i / 8 * .9));
  const tr = .018 * H;
  B.wood(trunk, tr, .004, 0, 0, 0, .9);
  B.roots.push([0, 0, 0]);
  if (old > .3) {
    const a = r() * TAU, side: V3[] = [[Math.cos(a) * .06, -.12, Math.sin(a) * .06], [Math.cos(a) * .07, .02, Math.sin(a) * .07]];
    for (let i = 1; i <= 5; i++) side.push(at(a, i / 5 * .6, .25 + .1 * i / 5));
    B.wood(side, tr * .6, .004, 1, 0, 0, .7); B.roots.push([side[1][0], 0, side[1][2]]);
  }
  for (const l of lumps) {
    const v0 = Math.max(0, l.v - .18), p0 = axis(v0), p2 = at(l.a, l.v, .7), p1 = lerp(p0, at(l.a, v0 + .05, .6), .8);
    B.wood([p0, lerp(p0, p1, .5), p1, lerp(p1, p2, .5), p2], tr * .35 * (1 - v0 * .6), .003, unitOf(l.a, l.v), 1, v0 * .8, .6 + .3 * v0);
  }
  // A few dead stubs under an old crown.
  for (let i = 0; i < Math.round(old * 4); i++) {
    const a = r() * TAU, p0: V3 = [0, base * (.5 + .5 * r()), 0], p1 = add(p0, unit(Math.cos(a), .3 + .4 * r(), Math.sin(a)), R * (.3 + .25 * r()));
    B.wood([p0, lerp(p0, p1, .5), p1], .008, .003, 0, 1, .1, .3, true);
  }

  // Even coverage: pick heights in proportion to surface area.
  const cdf: number[] = [0]; const K = 40;
  for (let i = 0; i < K; i++) { const v = (i + .5) / K; cdf.push(cdf[i] + prof(v) + .12 + (v < .1 ? .3 : 0)); }
  const pickV = (x: number) => { const y = x * cdf[K]; let i = 0; while (i < K - 1 && cdf[i + 1] < y) i++; return (i + (y - cdf[i]) / (cdf[i + 1] - cdf[i])) / K; };

  const N = budget(675, detail), inner = Math.round(N * .2);
  const deadA = r() * TAU, deadV = .15 + .3 * r();
  const normalAt = (a: number, v: number): V3 => {
    const e = .03, v1 = Math.min(1, v + e), v0 = Math.max(0, v - e), slope = (rad(a, v1) - rad(a, v0)) / ((v1 - v0) * (H - base));
    return unit(Math.cos(a), clamp(-slope, -.6, 2.5) + .15, Math.sin(a));
  };
  for (let i = 0; i < inner; i++) {
    const a = i * G, v = clamp(pickV((i + r()) / inner), 0, .97), ca = Math.cos(a), sa = Math.sin(a);
    B.spray(at(a, v, .6 + .12 * r()), unit(ca * .4 - sa * g() * .5, 1, sa * .4 + ca * g() * .5), normalAt(a, v), L * 1.08, g() * 1.2, .7 + .1 * r(), .15 + .2 * r(), unitOf(a, v), .4 + .4 * v);
  }
  // Tufts: each branch end carries a fan of sprays that share a heading.
  const per = 5, tufts = Math.floor((N - inner) / per);
  for (let i = 0; i < tufts; i++) {
    const a = i * G + g() * .2, v = clamp(pickV((i + r()) / tufts), .01, .97), ca = Math.cos(a), sa = Math.sin(a);
    const b = bump(a, v), n = normalAt(a, v), c = at(a, v, .78 + .1 * r());
    const f = B.field(c[0] + 3, c[1], c[2], 3), u = unitOf(a, v);
    const swirl = (B.field(c[0], c[1], c[2], 2.2) - .5) * 1.2 + g() * .3;
    const poke = r() < .15 ? 1 : 0, out = (.3 + .4 * r() + .5 * poke) * (1 - .5 * v);
    const head = unit(ca * out - sa * swirl, 1, sa * out + ca * swirl);
    const side: V3 = [-sa, 0, ca];
    const da = Math.abs(((a - deadA) % TAU + TAU * 1.5) % TAU - Math.PI);
    const dry = old > .3 && da < .4 && Math.abs(v - deadV) < .08;
    const tt = .95 + .6 * b + .14 * (f - .5) + .1 * (r() - .5) + .05 * v;
    const root = add(c, head, -L * .35);
    B.wood([at(a, Math.max(0, v - .06), .45), root], .005, .003, u, 2, .5 + .3 * v, .6 + .3 * v);
    for (let q = 0; q < per; q++) {
      const fan = (q / (per - 1) - .5) * 1.3 + g() * .2, o2 = (q & 1 ? .25 : -.1) + g() * .2;
      const d = unit(head[0] + side[0] * fan + ca * o2, head[1] + g() * .15, head[2] + side[2] * fan + sa * o2);
      const len = L * (.82 + .36 * r()) * (v > .85 ? .85 : 1);
      const p = add(add(root, d, len * (.45 + .35 * r() + .2 * poke)), n, (r() - .3) * L * .3);
      B.spray(p, d, n, len, g() * .9 + fan * .4, tt + .06 * (r() - .5), .25 + .4 * f + .4 * b + .15 * v - .1, u, .5 + .45 * v, dry && r() < .6 ? PART.dryLeaf : PART.leaf);
    }
  }
  // Close the top with a tuft of leaders.
  for (let i = 0; i < 10; i++) {
    const a = i * G, v = .9 + .07 * r(), c = at(a, v, .5);
    B.spray(c, unit(Math.cos(a) * .35, 1, Math.sin(a) * .35), unit(Math.cos(a), .3, Math.sin(a)), L * .85, g() * .8, 1.05, .6, unitOf(a, v), 1);
  }
  for (let i = 0; i < Math.min(20, 16 * t.retain); i++) {
    const a = r() * TAU, v = .15 + .6 * r(), c = at(a, v, 1.0);
    B.spray(c, unit(Math.cos(a) * .5, 1, Math.sin(a) * .5), unit(Math.cos(a), 0, Math.sin(a)), .025, 0, 1, r(), unitOf(a, v), .7, PART.fruit, 1);
  }
  return B.done(t, .1);
}

/** Juniperus communis: a low, wide mat of outward-combed sprays. */
export function growCommonJuniper(seed: number, t: Traits, height?: number, detail = .8): Out {
  const B = builder(seed), { r, g } = B;
  const H = (height ?? .5) * (.8 + .15 * t.vigour), R = .86 + .08 * r();
  const L = .182;
  const lx = Math.cos(t.lightDir), lz = Math.sin(t.lightDir), asym = t.asymmetry * t.asymmetry;
  const ph = [r() * TAU, r() * TAU, r() * TAU], stretch = 1 + .15 * r();
  const edge = (a: number) => R * (1 + .14 * Math.sin(2 * a + ph[0]) + .12 * Math.sin(3 * a + ph[1]) + .06 * Math.sin(5 * a + ph[2]) + .35 * asym * Math.cos(a - t.lightDir)) / (1 + .2 * asym);
  // Humps over the mat.
  const humps = Array.from({ length: 7 }, (_, i) => { const a = i * G + ph[0], d = i ? .25 + .45 * r() : 0; return { x: Math.cos(a) * d * R + lx * asym * .2, z: Math.sin(a) * d * R + lz * asym * .2, w: .22 + .18 * r(), h: .3 + .55 * r() }; });
  const hump = (x: number, z: number) => { let s = 0; for (const h of humps) s = Math.max(s, h.h * Math.exp(-((x - h.x) ** 2 + (z - h.z) ** 2) / (h.w * h.w))); return s; };
  const top = (x: number, z: number) => {
    const q = Math.hypot(x / stretch, z) / edge(Math.atan2(z, x / stretch));
    return H * (.45 + hump(x, z)) * Math.pow(Math.max(0, 1 - q ** 3.5), .7) + .07;
  };
  const unitOf = (x: number, z: number) => Math.floor(((Math.atan2(z, x) / TAU + 1) % 1) * 8) % 8;

  // Creeping stems under the foliage.
  B.roots.push([0, 0, 0]);
  for (let i = 0; i < 12; i++) {
    const a = i * G, len = edge(a) * (.7 + .15 * r()), ca = Math.cos(a) * stretch, sa = Math.sin(a);
    const pts: V3[] = [[ca * .05, -.1, sa * .05], [ca * .08, .03, sa * .08]];
    let w = 0;
    for (let j = 1; j <= 6; j++) {
      w += g() * .08; const q = len * j / 6, x = ca * q - sa * w, z = sa * q + ca * w;
      pts.push([x, Math.max(.03, top(x, z) * (.2 + .15 * j / 6)), z]);
    }
    B.wood(pts, .011, .003, unitOf(ca, sa), 0, 0, .8);
    for (let j = 3; j < 7; j++) for (const s of [-1, 1]) {
      const b = a + s * (.6 + .4 * r()), p = pts[j], l = .15 + .15 * r(), x = p[0] + Math.cos(b) * l, z = p[2] + Math.sin(b) * l;
      B.wood([p, [x, Math.max(.03, top(x, z) * .45), z]], .004, .002, unitOf(x, z), 2, .6, .9);
    }
  }

  const N = budget(685, detail), inner = Math.round(N * .35);
  const spot = (q: number, a: number): [number, number] => { const e = edge(a) * q; return [Math.cos(a) * e * stretch, Math.sin(a) * e]; };
  const normalAt = (x: number, z: number): V3 => { const e = .08; return unit(-(top(x + e, z) - top(x - e, z)) / (2 * e), 1, -(top(x, z + e) - top(x, z - e)) / (2 * e)); };
  // Lower layer fills the body of the mat down to the ground.
  for (let i = 0; i < inner; i++) {
    // A third of it skirts the rim, where the mat is seen from the side.
    const rim = i % 3 === 0, q = rim ? .55 + .4 * r() : Math.pow((i + r()) / inner, .6) * .9, a = i * G + 1, [x, z] = spot(q, a);
    const fa = a + g() * (rim ? 1.6 : .8), y = top(x, z);
    B.spray([x, .05 + (y - .05) * (rim ? .1 + .5 * r() : .35 + .3 * r()), z], unit(Math.cos(fa), rim ? .3 + .6 * r() : .05 + .3 * r(), Math.sin(fa)),
      rim ? unit(Math.cos(a), .5, Math.sin(a)) : normalAt(x, z), L * 1.1, g() * (rim ? .8 : .6), (rim ? .85 : .75) + .1 * r(), .15 + .25 * r(), unitOf(x, z), .3 + .5 * q, PART.leaf, ASPECT, -.02);
  }
  // Tufts combed outward, each a fan off one shoot.
  const per = 2, tufts = Math.floor((N - inner) / per);
  let browned = 0;
  for (let i = 0; i < tufts; i++) {
    const q = Math.sqrt((i + r()) / tufts) * .93, a = i * G + g() * .2, [x, z] = spot(q, a);
    const y = top(x, z), hm = hump(x, z), n = normalAt(x, z), u = unitOf(x, z);
    const fa = a + (B.field(x, 0, z, 2.5) - .5) * 1.4 + g() * .4 + (q < .25 ? g() * 2 : 0);
    const rise = .12 + .6 * hm + .3 * r() * r() + .3 * (1 - smooth(q, 0, .3)) - .2 * smooth(q, .6, 1);
    const f = B.field(x + 5, 1, z, 2.2), tt = .92 + .35 * hm + .14 * (f - .5) + .1 * (r() - .5);
    const back = L * .55 * smooth(q, 0, .3), root: V3 = [x - Math.cos(fa) * back, y * (.65 + .2 * r()), z - Math.sin(fa) * back];
    const dry = browned < 3 && q > .4 && f > .85 && r() < .3; if (dry) browned++;
    for (let k = 0; k < per; k++) {
      const fan = (k / (per - 1) - .5) * .8 + g() * .2, b = fa + fan;
      const d = unit(Math.cos(b), rise + (k === 1 ? .3 : -.05) + g() * .15, Math.sin(b));
      const len = L * (.8 + .4 * r());
      B.spray(add(root, d, len * (.45 + .2 * r())), d, n, len, g() * .7 + fan * .4, tt + .06 * (r() - .5), .25 + .5 * f + .4 * hm, u, .3 + .7 * q, dry ? PART.dryLeaf : PART.leaf, ASPECT, -.02);
    }
  }
  for (let i = 0; i < Math.min(16, 12 * t.retain); i++) {
    const a = r() * TAU, e = edge(a) * (.2 + .7 * r()), x = Math.cos(a) * e * stretch, z = Math.sin(a) * e;
    B.spray([x, top(x, z) + .03, z], unit(Math.cos(a), .4, Math.sin(a)), [0, 1, 0], .026, 0, 1, r(), unitOf(x, z), .8, PART.fruit, 1);
  }
  return B.done(t, .15);
}
