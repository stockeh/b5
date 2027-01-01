import type { Pixels } from "./lead-types";
import { Canvas, initNoise } from "./materials-canvas";
import { blur, rng, toByte, toLinear, toSrgb, type C3 } from "./materials-core";
import { needleSpray, scaleSpray } from "./materials-juniper";
import * as P from "./materials-sprites";

export type Rect = [number, number, number, number];
export interface SpriteSet {
  name: string; paint: P.Painter; w: number; h: number; n: number;
  size: number;   // natural card length in metres
  spec: number;
  ramp: [C3, C3]; // multipliers on the measured mean at hue 0 and 1
  ao: number;
  aspect?: number;
  mean?: C3;      // rescale the whole set to this mean
  dome?: number; // rounds the normals of a whole spray into a volume
}
export interface BakedSet { rects: Rect[]; mean: C3; rough: number; trans: number; cover: number[]; aspect: number; size: number; spec: number; ramp: [C3, C3] }

const DRY: [C3, C3] = [[.78, .82, .9], [1.2, 1.12, 1]];
const GREEN: [C3, C3] = [[.9, .97, 1], [1.15, 1.05, .95]];
const WARM: [C3, C3] = [[.85, .86, .9], [1.15, 1.1, 1.05]];
const FLAT: [C3, C3] = [[.96, .96, .96], [1.04, 1.04, 1.04]];
// Inner juniper sprays stay cooler; outer ones are lighter
// and bronzed by winter sun.
const BRONZE: [C3, C3] = [[.9, .97, 1.03], [1.12, 1.04, .95]];
const GLAUCOUS: [C3, C3] = [[.62, .76, .8], [.86, .88, .74]];

const sets: SpriteSet[] = [];
const add = (name: string, paint: P.Painter, w: number, h: number, n: number, size: number, more: Partial<SpriteSet> = {}) =>
  sets.push({ name, paint, w, h, n, size, spec: .4, ramp: WARM, ao: .5, ...more });
const leafSet = (name: string, paint: P.Painter, w: number, h: number, size: number, n = 3) => add(name, paint, w, h, n, size, { ramp: DRY, spec: .35, ao: .35 });

// Card proportions and contents follow the cards the growth generator
// emits. Evergreen sprays carry the most texels because they cover
// whole plants.
const common = { root: [.06, .066, .04] as C3, body: [.09, .108, .062] as C3, tip: [.148, .112, .064] as C3, pale: [.16, .17, .15] as C3, rough: .68, trans: .24, patchy: 1.8 };
const rocky = { root: [.056, .07, .058] as C3, body: [.088, .12, .1] as C3, tip: [.142, .134, .092] as C3, pale: [.125, .158, .165] as C3, rough: .72, trans: .2 };
const rust = { root: [.075, .055, .04] as C3, body: [.125, .09, .06] as C3, tip: [.165, .125, .085] as C3, pale: [.17, .145, .11] as C3, rough: .85, trans: .08 };
// Growth gives outer sprays higher variant numbers, so bronzing rises with them.
add("needles", needleSpray(common, [.1, .25, .45, .65]), 144, 192, 4, .19, { ramp: BRONZE, ao: .25, mean: [.111, .111, .068], spec: .3 });
add("scales", scaleSpray(rocky, [-.05, .12, .32]), 144, 192, 3, .3, { ramp: GLAUCOUS, ao: .25, spec: .3 });
add("needlesDead", needleSpray(rust, [.3]), 72, 96, 1, .19, { ao: .35, ramp: DRY, spec: .3 });
add("scalesDead", scaleSpray(rust, [.3]), 72, 96, 1, .3, { ao: .35, ramp: DRY, spec: .3 });
add("yucca", P.yuccaBlade(false), 24, 192, 3, .42, { ramp: [[.88, 1, 1.05], [1.2, 1.08, .9]], spec: .5, ao: 0, aspect: .07 });
add("yuccaDead", P.yuccaBlade(true), 24, 192, 2, .35, { ramp: [[.8, .82, .86], [1.15, 1.12, 1.08]], spec: .3, ao: 0, aspect: .07 });
add("green", P.single("ceanothus"), 32, 64, 1, .016, { ramp: GREEN });

leafSet("mahogany", P.single("mahogany"), 48, 80, .035, 3);
leafSet("ovate", P.single("cherry"), 48, 80, .055, 3);
leafSet("currant", P.single("currant"), 64, 72, .03, 3);
leafSet("maple", P.single("maple"), 72, 80, .07, 2);
leafSet("trifoliate", P.trifoliate, 64, 72, .04, 2);
leafSet("lance", P.single("lance", { rough2: .3 }), 24, 96, .07, 2);
leafSet("aspen", P.single("aspen"), 56, 80, .06, 2);
leafSet("rose", P.pinnate, 56, 80, .06, 2);

const budSet = (name: string, paint: P.Painter, size = .01, spec = .5) => add(name, paint, 16, 32, 2, size, { spec, ao: 0 });
budSet("bud", P.buds([.13, .078, .056], [.19, .135, .1], { scales: 3, rough: .6 }));
budSet("budPoint", P.buds([.11, .064, .046], [.23, .175, .13], { scales: 4, rough: .45, point: 1, fill: .85 }), .012);
budSet("budFuzzy", P.buds([.12, .078, .06], [.19, .16, .135], { scales: 3, rough: .85, point: .4, fuzz: .2 }), .008, .3);
budSet("budCap", P.buds([.17, .09, .045], [.17, .09, .045], { scales: 1, rough: .4, point: .9, fill: .85 }));
budSet("budRed", P.buds([.2, .05, .04], [.24, .085, .065], { scales: 2, rough: .45, point: .6 }), .012);
budSet("budWool", P.buds([.21, .175, .15], [.26, .235, .21], { scales: 2, rough: .95, point: .5, fuzz: .25, wood: [.15, .105, .08] }), .011, .25);
add("budsPlum", P.budCluster([.12, .065, .052], [.18, .12, .095], 3, .55, .55, .75), 32, 32, 2, .012, { spec: .45, ao: .3 });
add("budsMaple", P.budCluster([.19, .05, .042], [.23, .085, .065], 3, .42, .45, .6), 32, 32, 2, .014, { spec: .5, ao: .3 });

add("pussy", P.pussyWillow, 40, 72, 3, .028, { spec: .3, ramp: [[.94, .95, 1], [1.07, 1.03, .93]], ao: .3 });
add("catkin", P.scalyCatkin([.14, .1, .07], [.18, .14, .1], 1, .16), 24, 80, 1, .035, { spec: .3 });
add("catkins", P.scalyCatkin([.14, .105, .07], [.18, .14, .1], 2, .16, .85), 40, 48, 2, .014, { spec: .3, ao: .3 });
add("plume", P.plume, 64, 128, 3, .07, { spec: .35, ramp: FLAT, ao: 0 });

type F = Parameters<typeof P.berries>[0];
const fruit = (name: string, o: F, size: number, more: Partial<SpriteSet> = {}) => {
  add(name, P.berries(o), 48, o.sepal ? 56 : 48, 2, size, { ao: .4, spec: .35, ...more });
  add(name + "1", P.berries({ ...o, n: 1, size: o.sepal ? .3 : .38 }), 24, o.sepal ? 32 : 24, 1, size * .4, { ao: 0, spec: .35, ...more, w: 24, h: o.sepal ? 32 : 24, n: 1 });
};
fruit("drupe", { col: [.21, .058, .034], rough: .78, n: 4, size: .17, shrivel: .6 }, .022, { ramp: [[.75, .8, .9], [1.15, 1.2, 1]] });
fruit("berry", { col: [.065, .078, .115], rough: .68, n: 3, size: .17, bloom: [.14, .165, .21], shrivel: .25, spread: 2.6 }, .025);
fruit("hip", { col: [.22, .04, .024], rough: .58, n: 2, size: .21, sepal: true, wood: [.13, .06, .05], trans: .12, shrivel: .6, spread: 1.3, long: 1.12 }, .026,
  { spec: .45, ramp: [[.7, .75, .85], [1.2, 1.2, 1]] });
add("cherryFruit", P.berries({ col: [.045, .026, .028], rough: .6, n: 1, size: .38, shrivel: .8 }), 24, 24, 1, .009, { ao: 0 });
add("gall", P.gall, 40, 96, 2, .09, { spec: .3, ao: .6 });
add("sumacCone", P.sumacCone, 80, 136, 2, .15, { spec: .3, ao: .8, dome: .4 });
add("capsule", P.capsules([.15, .095, .06], 11, .075), 72, 72, 2, .04, { spec: .3 });
add("cup", P.capsules([.14, .095, .066], 5, .12, 1), 48, 48, 1, .03, { spec: .3 });
add("samara", P.samaras, 64, 72, 2, .035, { spec: .35, ao: .2 });
add("raceme", P.yuccaRaceme, 72, 176, 1, .42, { spec: .3, ao: .4 });
add("pod", P.yuccaPod, 32, 48, 1, .05, { spec: .3, ao: .3 });

add("snow", P.snowClump, 64, 96, 2, .15, { ramp: FLAT, ao: 0 });
const lit = (name: string, paint: P.Painter, n = 2) => add(name, paint, 64, 80, n, .1, { spec: .3, ao: .5, ramp: DRY });
lit("litter", P.litter(["cherry", "ovate", "maple"], { leaves: 1, twigs: 0, size: .92 }), 3);
lit("litterSmall", P.litter(["mahogany", "currant", "small", "lance"], { leaves: 5, twigs: 1, size: .42 }), 3);
lit("litterNeedle", P.litter([], { leaves: 0, twigs: 1, needles: 45, long: .2 }), 1);
lit("litterBlade", P.litter([], { leaves: 0, twigs: 0, needles: 5, long: .8 }), 1);

export const spriteSets = sets;
const GUT = 4;

// Fill empty texels from their neighbours so filtering never pulls in
// black or foreign values.
function dilate(c: Canvas, mean: number[]) {
  // Pull-push on a coarse grid: gather covered colour into 8x8 cells,
  // spread it outward, and read it back under empty texels.
  const { w, h } = c, B = 8, gw = Math.ceil(w / B), gh = Math.ceil(h / B), G = 6;
  let g = new Float32Array(gw * gh * G);
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const o = j * w + i, a = c.a[o]; if (a <= 0) continue;
    const q = ((j >> 3) * gw + (i >> 3)) * G;
    g[q] += c.c[o * 3] * a; g[q + 1] += c.c[o * 3 + 1] * a; g[q + 2] += c.c[o * 3 + 2] * a;
    g[q + 3] += c.m[o * 2] * a; g[q + 4] += c.m[o * 2 + 1] * a; g[q + 5] += a;
  }
  for (let q = 0; q < g.length; q += G) { const a = g[q + 5]; if (a > 0) { for (let k = 0; k < 5; k++) g[q + k] /= a; g[q + 5] = Math.min(1, a / 8); } }
  const acc = new Float32Array(5);
  for (let pass = 0; pass < 3; pass++) {
    const n = g.slice();
    for (let j = 0; j < gh; j++) for (let i = 0; i < gw; i++) {
      const q = (j * gw + i) * G, own = g[q + 5]; if (own >= 1) continue;
      let t = 0; acc.fill(0);
      for (let y = Math.max(0, j - 1); y <= Math.min(gh - 1, j + 1); y++) for (let x = Math.max(0, i - 1); x <= Math.min(gw - 1, i + 1); x++) {
        const e = (y * gw + x) * G, wt = g[e + 5]; if (wt <= 0) continue;
        t += wt; for (let k = 0; k < 5; k++) acc[k] += g[e + k] * wt;
      }
      if (t <= 0) continue;
      for (let k = 0; k < 5; k++) n[q + k] = g[q + k] * own + acc[k] / t * (1 - own);
      n[q + 5] = Math.max(own, Math.min(.99, t / 4));
    }
    g = n;
  }
  for (let q = 0; q < g.length; q += G) for (let k = 0; k < 5; k++) g[q + k] = mean[k] + (g[q + k] - mean[k]) * Math.min(1, g[q + 5] * 3);
  for (let j = 0; j < h; j++) {
    const fy = Math.min(gh - 1, Math.max(0, (j + .5) / B - .5)), y0 = fy | 0, y1 = Math.min(gh - 1, y0 + 1), v = fy - y0;
    for (let i = 0; i < w; i++) {
      const o = j * w + i, a = c.a[o]; if (a >= .5) continue;
      const fx = Math.min(gw - 1, Math.max(0, (i + .5) / B - .5)), x0 = fx | 0, x1 = Math.min(gw - 1, x0 + 1), u = fx - x0, t = a * 2;
      const p00 = (y0 * gw + x0) * G, p10 = (y0 * gw + x1) * G, p01 = (y1 * gw + x0) * G, p11 = (y1 * gw + x1) * G;
      for (let k = 0; k < 5; k++) {
        const f = (g[p00 + k] * (1 - u) + g[p10 + k] * u) * (1 - v) + (g[p01 + k] * (1 - u) + g[p11 + k] * u) * v;
        if (k < 3) c.c[o * 3 + k] = f + (c.c[o * 3 + k] - f) * t; else c.m[o * 2 + k - 3] = f + (c.m[o * 2 + k - 3] - f) * t;
      }
      c.n[o * 2] *= t; c.n[o * 2 + 1] *= t;
    }
  }
}

// Sprites have no spare channel for occlusion, so depth within a spray
// is folded into its colour.
function occlude(c: Canvas, k: number) {
  if (k <= 0) return;
  const N = c.w * c.h, zf = new Float32Array(N), wt = new Float32Array(N);
  let lo = 1e9, hi = -1e9;
  for (let i = 0; i < N; i++) if (c.z[i] > -1e8) { lo = Math.min(lo, c.z[i]); hi = Math.max(hi, c.z[i]); }
  if (hi <= lo) return;
  for (let i = 0; i < N; i++) if (c.z[i] > -1e8) { wt[i] = 1; zf[i] = (c.z[i] - lo) / (hi - lo); }
  const rad = Math.max(3, Math.round(c.w / 16)), bw = blur(wt, c.w, rad, false, c.h), bz = blur(zf, c.w, rad, false, c.h);
  for (let i = 0; i < N; i++) if (wt[i]) {
    const rel = zf[i] - bz[i] / bw[i];
    const o = Math.min(1.25, Math.max(.4, 1 + k * (rel * 2.6 + (zf[i] - .5) * .7 - bw[i] * .2)));
    c.c[i * 3] *= o; c.c[i * 3 + 1] *= o; c.c[i * 3 + 2] *= o;
  }
}

// Bend a spray's normals outward from its mass, so a flat card takes
// light like a rounded tuft.
function dome(c: Canvas, k: number) {
  const { w, h } = c, f = blur(blur(c.a, w, Math.round(w / 10), false, h), w, Math.round(w / 14), false, h), s = w * .09 * k;
  for (let j = 1; j < h - 1; j++) for (let i = 1; i < w - 1; i++) {
    const o = j * w + i; if (c.a[o] <= 0) continue;
    let nx = c.n[o * 2] * .6 - (f[o + 1] - f[o - 1]) * s, ny = c.n[o * 2 + 1] * .6 - (f[o + w] - f[o - w]) * s;
    const l = Math.sqrt(nx * nx + ny * ny); if (l > .92) { nx *= .92 / l; ny *= .92 / l; }
    c.n[o * 2] = nx; c.n[o * 2 + 1] = ny;
  }
}

export function bakeAtlas() {
  initNoise();
  const items: { s: SpriteSet; v: number; w: number; h: number; x: number; y: number; id: number }[] = [];
  sets.forEach((s, id) => { for (let v = 0; v < s.n; v++) items.push({ s, v, w: s.w, h: s.h, x: 0, y: 0, id }); });
  // Bottom-left skyline packing on an 8 texel grid.
  const W = 1024, Q = 8, sky = new Int32Array(W / Q);
  let top = 0;
  for (const it of [...items].sort((a, b) => b.h * b.w - a.h * a.w)) {
    const cw = (it.w + 2 * GUT) / Q, ch = it.h + 2 * GUT;
    let bx = 0, by = 1e9;
    for (let x = 0; x + cw <= sky.length; x++) {
      let y = 0; for (let i = 0; i < cw; i++) if (sky[x + i] > y) y = sky[x + i];
      if (y < by) { by = y; bx = x; }
    }
    sky.fill(by + ch, bx, bx + cw);
    it.x = bx * Q + GUT; it.y = by + GUT; top = Math.max(top, by + ch);
  }
  const H = Math.max(256, Math.ceil(top / 128) * 128);
  const A: Pixels = { width: W, height: H, data: new Uint8Array(W * H * 4) }, N: Pixels = { width: W, height: H, data: new Uint8Array(W * H * 4) };
  new Uint32Array(A.data.buffer).fill(0x0046505a); new Uint32Array(N.data.buffer).fill(0x00c88080);

  const out: Record<string, BakedSet> = {};
  const acc = sets.map(() => [0, 0, 0, 0, 0, 0]);
  for (const it of items) {
    const c = new Canvas(it.w, it.h);
    it.s.paint(c, rng(977 * it.id + 31 * it.v + 5), it.v);
    // Keep a clear one-texel rim except where the stalk enters.
    for (let j = 0; j < c.h; j++) { c.a[j * c.w] = 0; c.a[j * c.w + c.w - 1] = 0; }
    c.a.fill(0, (c.h - 1) * c.w);
    occlude(c, it.s.ao);
    if (it.s.dome) dome(c, it.s.dome);
    const m = [0, 0, 0, 0, 0, 0];
    for (let i = 0; i < c.w * c.h; i++) {
      const a = c.a[i]; if (!a) continue;
      m[0] += c.c[i * 3] * a; m[1] += c.c[i * 3 + 1] * a; m[2] += c.c[i * 3 + 2] * a; m[3] += c.m[i * 2] * a; m[4] += c.m[i * 2 + 1] * a; m[5] += a;
    }
    m.forEach((v, i) => { acc[it.id][i] += v; });
    dilate(c, m.slice(0, 5).map(v => v / (m[5] || 1)));
    const ad = A.data, nd = N.data;
    for (let j = 0; j < c.h; j++) for (let i = 0; i < c.w; i++) {
      const o = j * c.w + i, d = ((it.y + j) * W + it.x + i) * 4;
      ad[d] = toSrgb(c.c[o * 3]); ad[d + 1] = toSrgb(c.c[o * 3 + 1]); ad[d + 2] = toSrgb(c.c[o * 3 + 2]); ad[d + 3] = toByte(c.a[o]);
      nd[d] = toByte(.5 + .5 * c.n[o * 2]); nd[d + 1] = toByte(.5 + .5 * c.n[o * 2 + 1]);
      nd[d + 2] = toByte(c.m[o * 2]); nd[d + 3] = toByte(c.m[o * 2 + 1]);
    }
    // Extend edge texels into the gutter with zero coverage.
    for (const [buf, keep] of [[ad, false], [nd, true]] as [Uint8Array, boolean][]) {
      const u32 = new Uint32Array(buf.buffer), mask = keep ? 0xffffffff : 0x00ffffff;
      for (let j = 0; j < c.h; j++) {
        const row = (it.y + j) * W + it.x;
        u32.fill((u32[row] & mask) >>> 0, row - GUT, row); u32.fill((u32[row + c.w - 1] & mask) >>> 0, row + c.w, row + c.w + GUT);
      }
      for (let g = 1; g <= GUT; g++) for (const [from, to] of [[0, -g], [c.h - 1, c.h - 1 + g]]) {
        const s0 = (it.y + from) * W + it.x - GUT, d0 = (it.y + to) * W + it.x - GUT;
        for (let i = 0; i < c.w + 2 * GUT; i++) u32[d0 + i] = (u32[s0 + i] & mask) >>> 0;
      }
    }
    const b = out[it.s.name] ??= { rects: [], mean: [0, 0, 0], rough: 0, trans: 0, cover: [], aspect: it.s.aspect ?? it.w / it.h, size: it.s.size, spec: it.s.spec, ramp: it.s.ramp };
    b.rects.push([it.x / W, it.y / H, it.w / W, it.h / H]);
    b.cover.push(m[5] / (c.w * c.h));
  }
  sets.forEach((s, i) => {
    const m = acc[i], t = m[5] || 1, b = out[s.name];
    b.mean = [m[0] / t, m[1] / t, m[2] / t]; b.rough = m[3] / t; b.trans = m[4] / t;
    if (!s.mean) return;
    const lut = [0, 1, 2].map(c => { const g = s.mean![c] / b.mean[c]; return Uint8Array.from({ length: 256 }, (_, v) => toSrgb(LIN[v] * g)); });
    for (const it of items) if (it.id === i) for (let j = -GUT; j < it.h + GUT; j++) for (let x = -GUT; x < it.w + GUT; x++) {
      const d = ((it.y + j) * W + it.x + x) * 4;
      for (let c = 0; c < 3; c++) A.data[d + c] = lut[c][A.data[d + c]];
    }
    b.mean = [...s.mean];
  });
  return { albedo: A, normal: N, sets: out, used: top / H };
}

const LIN = Float32Array.from({ length: 256 }, (_, i) => toLinear(i));

// Mip chain for the sprite atlas. Colour is averaged in linear light
// and weighted by coverage. With `cut` set, alpha in each level is
// rescaled so the share of texels above `cut` matches level 0
// (Castaño), which keeps alpha-tested foliage from thinning out.
export function spriteMips(src: Pixels, normal = false, cut = 0): Pixels[] {
  const levels = [src];
  let w = src.width, h = src.height;
  let f = new Float32Array(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const a = src.data[i * 4 + 3] / 255;
    for (let c = 0; c < 3; c++) f[i * 4 + c] = normal ? src.data[i * 4 + c] / 255 : LIN[src.data[i * 4 + c]] * a;
    f[i * 4 + 3] = a;
  }
  const share = (d: Uint8Array, k: number) => { let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i] * k >= cut * 255) n++; return n / (d.length / 4); };
  const target = cut && !normal ? share(src.data, 1) : 0;
  let prev = src;
  while (w > 1 || h > 1) {
    const W = Math.max(1, w >> 1), H = Math.max(1, h >> 1), g = new Float32Array(W * H * 4), d = new Uint8Array(W * H * 4);
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
      const o = (j * W + i) * 4, x0 = Math.min(w - 1, i * 2), x1 = Math.min(w - 1, i * 2 + 1), y0 = Math.min(h - 1, j * 2), y1 = Math.min(h - 1, j * 2 + 1);
      const k0 = (y0 * w + x0) * 4, k1 = (y0 * w + x1) * 4, k2 = (y1 * w + x0) * 4, k3 = (y1 * w + x1) * 4;
      for (let c = 0; c < 4; c++) g[o + c] = (f[k0 + c] + f[k1 + c] + f[k2 + c] + f[k3 + c]) * .25;
      const a = g[o + 3];
      for (let c = 0; c < 3; c++) d[o + c] = normal ? toByte(g[o + c]) : a > 1e-3 ? toSrgb(g[o + c] / a)
        : (prev.data[k0 + c] + prev.data[k1 + c] + prev.data[k2 + c] + prev.data[k3 + c] + 2) >> 2;
      d[o + 3] = toByte(a);
    }
    if (target) {
      let lo = 1, hi = 4;
      for (let s = 0; s < 10; s++) { const mid = (lo + hi) / 2; if (share(d, mid) < target) lo = mid; else hi = mid; }
      for (let i = 3; i < d.length; i += 4) d[i] = Math.min(255, Math.round(d[i] * hi));
    }
    prev = { width: W, height: H, data: d }; levels.push(prev);
    f = g; w = W; h = H;
  }
  return levels;
}
