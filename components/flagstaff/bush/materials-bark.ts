import type { Pixels } from "./lead-types";
import { at, blur, field as fbm, mix, mix3, rng, sat, scale3, smooth, toByte, toSrgb, type C3, type Rand } from "./materials-core";

// Tileable bark for thin stems. u runs around the stem and v along it.
// Each layer is built as a height field in millimetres plus masks for
// inner bark, weathering, lenticels and lichen, then coloured.

export interface BarkRecipe {
  name: string;
  style: "fissured" | "shreddy" | "smooth" | "twig" | "dead";
  tile: number;        // metres per repeat
  outer: C3;           // weathered outer surface
  inner: C3;           // freshly exposed inner bark / fissure walls
  patch?: C3;          // second tone of the outer surface
  patchiness?: number;
  depth: number;       // relief in mm
  cols?: number;       // fissures or strips around one repeat
  rows?: number;       // breaks along one repeat
  gap?: number;
  cross?: number;      // 0 long ridges .. 1 flaky scales
  bands?: number;      // horizontal banding on smooth bark        // fissure width, fraction of a plate
  lenticels?: number;
  lentLen?: number;    // mm around the stem
  lentCol?: C3;
  scars?: number;
  lichen?: number;
  lichenCol?: C3;
  orange?: number;     // Xanthoria flecks
  rough: number;
  mean: C3;            // target mean albedo
  seed: number;
}

class Skin {
  n: number; mm: number;
  h: Float32Array; c: Float32Array; rough: Float32Array;
  constructor(n: number, tile: number, rough: number) {
    this.n = n; this.mm = tile * 1000 / n;
    this.h = new Float32Array(n * n); this.c = new Float32Array(n * n * 3); this.rough = new Float32Array(n * n).fill(rough);
  }
  put(o: number, c: C3, k = 1) { this.c[o * 3] = c[0] * k; this.c[o * 3 + 1] = c[1] * k; this.c[o * 3 + 2] = c[2] * k; }
  blend(o: number, a: C3, b: C3, t: number, k: number) {
    const q = o * 3, c = this.c;
    c[q] = (a[0] + (b[0] - a[0]) * t) * k; c[q + 1] = (a[1] + (b[1] - a[1]) * t) * k; c[q + 2] = (a[2] + (b[2] - a[2]) * t) * k;
  }
  over(o: number, c: C3, t: number, k = 1) {
    const q = o * 3, a = this.c;
    a[q] += (c[0] * k - a[q]) * t; a[q + 1] += (c[1] * k - a[q + 1]) * t; a[q + 2] += (c[2] * k - a[q + 2]) * t;
  }
  // Visit texels of a wrapped ellipse; f gets normalised radius and offsets.
  spot(x: number, y: number, rx: number, ry: number, f: (o: number, d: number, u: number, v: number) => void) {
    const n = this.n, m = n - 1;
    for (let j = Math.floor(y - ry - 1); j <= y + ry + 1; j++) for (let i = Math.floor(x - rx - 1); i <= x + rx + 1; i++) {
      const u = (i + .5 - x) / rx, v = (j + .5 - y) / ry, d = Math.sqrt(u * u + v * v);
      if (d < 1) f((j & m) * n + (i & m), d, u, v);
    }
  }
}

function lenticels(s: Skin, b: BarkRecipe, r: Rand, lift: number) {
  const count = b.lenticels ?? 0, col = b.lentCol ?? [.3, .26, .2];
  for (let i = 0; i < count; i++) {
    const x = r() * s.n, y = r() * s.n, len = (b.lentLen ?? 1) * (.4 + 1.3 * r() * r()) / s.mm;
    const rx = Math.max(.9, len * .5), ry = Math.max(.8, Math.min(rx * .7, .45 / s.mm + rx * .1)), k = .7 + .5 * r(), t = .5 + .4 * r();
    s.spot(x, y, rx * 1.25, ry * 1.8, (o, d, u, v) => {
      // Lens-shaped cork with a darker slit along its middle.
      const lens = Math.abs(v) * 1.8 + u * u * 1.5;
      const a = sat((1.15 - lens) * 2.2) * t;
      if (a <= 0) { s.h[o] += lift * .3 * (1 - d); return; }
      s.h[o] += lift * a;
      s.over(o, col, a, k * (Math.abs(v) < .18 && rx > 2.5 ? .55 : 1));
      s.rough[o] = mix(s.rough[o], .85, a);
    });
  }
}

// Traces fissures opened by girth growth into a 0..1 field. They run
// along the stem, swell and pinch, wander a little and sometimes fork.
// `shoulder` receives the wider trough around each one.
function trace(n: number, r: Rand, count: number, width: number, len: [number, number], wander: number, forks: number, reach = 3) {
  const m = n - 1, cut = new Float32Array(n * n), trough = new Float32Array(n * n);
  const one = (x: number, y: number, L: number, w: number, drift: number, depth: number, open0: boolean) => {
    let v = drift, sw = 1, sv = 0;
    const forkAt = depth < forks && r() < .6 ? Math.floor(L * (.25 + .5 * r())) : -1;
    for (let t = 0; t < L; t++) {
      const f = t / L, prof = Math.min(1, Math.sin(Math.PI * (open0 ? .5 + f * .5 : f)) * 1.6);
      sv = sv * .95 + (r() - .5) * .05; sw = Math.min(1.5, Math.max(.35, sw + sv));
      v = v * .97 + (r() - .5) * wander + (drift - v) * .01; x += v; drift *= .985;
      if (t === forkAt) { const s = r() < .5 ? -1 : 1; one(x, y + t, L * (.3 + .4 * r()), w * .7, s * (.12 + .15 * r()), depth + 1, true); drift = -s * .06; }
      const hw = w * Math.max(0, prof) * sw, R2 = hw * reach + 2, j = (Math.floor(y + t) & m) * n;
      const strength = Math.min(1, hw * 1.2 + .15) * Math.min(1, prof * 2);
      for (let i = Math.floor(x - R2); i <= x + R2; i++) {
        const o = j + (i & m), d = Math.abs(i + .5 - x);
        const c = sat(1 - d / (hw + .7)) * strength;
        if (c > cut[o]) cut[o] = c;
        const q = sat(1 - d / R2) * Math.min(1, prof) * (.5 + .5 * sw);
        if (q > trough[o]) trough[o] = q;
      }
    }
  };
  for (let i = 0; i < count; i++) {
    // Spread fissures around the girth, as stress relief does.
    const x = (i + r()) / count * n * 3 % n;
    one(x, r() * n, n * mix(len[0], len[1], r()), width * (.45 + 1.1 * r() * r() + .2), (r() - .5) * .1, 0, false);
  }
  return { cut, trough };
}

function carve(s: Skin, f: { cut: Float32Array; trough: Float32Array }, col: C3, depth: number, strength: number) {
  for (let o = 0; o < f.cut.length; o++) {
    const c = f.cut[o], q = f.trough[o]; if (q <= 0 && c <= 0) continue;
    s.h[o] -= depth * (c + .3 * q);
    if (c > 0) { s.over(o, col, Math.min(1, c * 1.4) * strength); s.rough[o] = mix(s.rough[o], .9, c); }
  }
}

// Leaf scars and the rings left by bud scales.
function scars(s: Skin, b: BarkRecipe, r: Rand) {
  for (let i = 0; i < (b.scars ?? 0); i++) {
    const x = r() * s.n, y = r() * s.n, w = Math.min(s.n * .05, (1 + 1 * r()) / s.mm), dark = scale3(b.inner, .7), pale = mix3(b.outer, [.28, .24, .19], .4);
    s.spot(x, y, w * 1.6, w * 3, (o, d, u, v) => {
      s.h[o] += .6 * (1 - d * d) * (1 - d * d) * b.depth * (v < 0 ? 1 : .5);
      const ring = Math.sqrt(u * u * 2.6 + (v - .1 - u * u * .5) ** 2 * 30);
      if (ring < 1) { s.over(o, pale, .4 * sat((1 - ring) * 2)); s.h[o] -= .3 * b.depth; s.rough[o] = mix(s.rough[o], .85, .6); }
      else if (ring < 1.8 && v < .2) s.over(o, dark, .35 * (1.8 - ring));
    });
  }
  if (b.style === "twig") {
    const y0 = r() * s.n, wob = r() * 6;
    for (let k = 0; k < 3; k++) {
      const yy = y0 + k * Math.max(2.5, .8 / s.mm) * (.8 + .5 * r()), gapAt = r() * s.n;
      for (let i = 0; i < s.n; i++) {
        const a = i / s.n * 6.2832, y = yy + Math.sin(a + wob) * 3 + Math.sin(a * 3 + k) * .7;
        const open = sat(Math.sin((i - gapAt) / s.n * 6.2832) * 1.5 + .5);
        for (let d = -1; d <= 1; d++) {
          const o = ((Math.round(y) + d) & (s.n - 1)) * s.n + i, t = (d ? .3 : .6) * open;
          s.h[o] -= .35 * b.depth * t; s.over(o, scale3(b.inner, .7), t * .6);
        }
      }
    }
  }
}

// Crustose and foliose lichen rosettes with lobed rims.
function lichen(s: Skin, b: BarkRecipe, r: Rand, fine: Float32Array, where: Float32Array) {
  const grey = b.lichenCol ?? [.25, .27, .22], orange: C3 = [.36, .19, .05];
  const grow = (count: number, col: C3, size: number, alpha: number) => {
    for (let i = 0, made = 0; i < count * 8 && made < count; i++) {
      const x = r() * s.n, y = r() * s.n;
      if (where[Math.floor(y) * s.n + Math.floor(x)] < 0) continue;
      made++;
      const R = Math.max(2, size * (.25 + 1.1 * r() * r()) / s.mm), k = .8 + .3 * r();
      // A colony is many small overlapping lobes.
      const lobes = 6 + Math.floor(R * 1.5);
      for (let q = 0; q < lobes; q++) {
        const a = r() * 6.283, d0 = Math.sqrt(r()) * R, lr = Math.max(1, R * (.12 + .2 * r()));
        const kk = k * (.85 + .3 * (d0 / R)) * (.9 + .2 * r());
        s.spot(x + Math.cos(a) * d0, y + Math.sin(a) * d0 * 1.2, lr, lr, (o, d) => {
          const t = sat((1 - d + fine[o] * .8) * 2.5) * alpha;
          s.over(o, col, t, kk * (1 + fine[o] * .5));
          s.h[o] += t * .05;
          s.rough[o] = mix(s.rough[o], .92, t);
        });
      }
    }
  };
  grow(b.lichen ?? 0, grey, 6, .5);
  grow(b.orange ?? 0, orange, 2.2, .6);
}

// Long interlacing fissures between rounded ridges, with the odd
// transverse check and lifted scale.
function fissured(s: Skin, b: BarkRecipe, r: Rand) {
  const n = s.n, m = n - 1, cols = b.cols ?? 10, scaly = b.cross ?? .3;
  const macro = fbm(n, 3, 2, 4, r), fibre = fbm(n, 40, 4, 2, r, .6), mottle = fbm(n, 8, 6, 4, r, .55), grit = fbm(n, 64, 48, 2, r, .6);
  const w = n / cols * (b.gap ?? .15);
  const main = trace(n, r, Math.round(cols * 2.2), w, [.3, .95], .035, 1, 3);
  const fine = trace(n, r, cols * 5, w * .35, [.06, .25], .06, 0, 2);
  // Transverse checks.
  const checks = new Float32Array(n * n);
  for (let k = 0; k < cols * 14 * scaly; k++) {
    const x0 = r() * n, y0 = r() * n, L = n / cols * (.4 + .9 * r()), tilt = (r() - .5) * .6, st = .4 + .6 * r();
    for (let t = 0; t < L; t++) {
      const y = y0 + t * tilt + (r() - .5) * .6, pr = Math.sin(Math.PI * t / L) * st;
      for (let d = -2; d <= 2; d++) { const o = ((Math.round(y) + d) & m) * n + ((Math.floor(x0) + t) & m); checks[o] = Math.max(checks[o], pr * (1 - Math.abs(d) / 2.5)); }
    }
  }
  const patch = b.patch ?? b.outer, top: C3 = [0, 0, 0], D = b.depth;
  for (let o = 0; o < n * n; o++) {
    const c = sat(main.cut[o] * 1.5 + grit[o] * .3 * main.trough[o]), q = main.trough[o], f2 = fine.cut[o], ch = checks[o] * (1 - c);
    const ridge = 1 - q * q;
    // Flaky scales: terraced mottling.
    const fl = mottle[o] * 4, ft = (Math.floor(fl) + smooth(.6, 1, fl - Math.floor(fl))) / 4;
    const relief = mix(mottle[o], ft, scaly);
    s.h[o] = D * (.55 * ridge + .35 * (1 - c) - .18 * f2 - .3 * ch + relief * .25 + fibre[o] * .1 + grit[o] * .05);
    const p = smooth(-.25, .45, macro[o] + mottle[o] * .5) * (b.patchiness ?? .6);
    for (let k = 0; k < 3; k++) top[k] = b.outer[k] + (patch[k] - b.outer[k]) * p;
    const k = (.86 + .2 * ridge) * (1 + relief * .3 + fibre[o] * .14 + grit[o] * .1 + macro[o] * .12);
    const t = sat(1 - c * 1.1 - f2 * .45 - ch * .5 - q * .25);
    s.blend(o, b.inner, top, t, k);
    s.rough[o] = b.rough + .06 * c - .05 * ridge + mottle[o] * .06;
  }
  return macro;
}

// Overlapping ribbons of papery bark, laid down from the inside out.
function shreddy(s: Skin, b: BarkRecipe, r: Rand) {
  const n = s.n, m = n - 1, cols = b.cols ?? 14;
  const fibre = fbm(n, 40, 4, 2, r, .6), fine = fbm(n, 96, 12, 1, r), macro = fbm(n, 3, 2, 4, r), grit = fbm(n, 8, 6, 4, r, .55);
  const patch = b.patch ?? b.outer, D = b.depth, C = s.c;
  for (let o = 0; o < n * n; o++) { s.h[o] = fibre[o] * .1 * b.depth; s.put(o, b.inner, .8 + fibre[o] * .4); }
  const count = Math.round(cols * (b.rows ?? 3) * 1.8);
  for (let q = 0; q < count; q++) {
    const age = q / count, x0 = r() * n, y0 = r() * n;
    const len = Math.min(n, n / (b.rows ?? 3) * (.8 + 1.4 * r())), half = n / cols * (.3 + .55 * r());
    const lift = (.15 + .75 * age + .15 * r()) * b.depth, curl = (r() - .5) * 2, ph = r() * 6.28, fr = 1 + Math.floor(r() * 3);
    const col = mix3(mix3(b.inner, b.outer, smooth(-.1, .8, age + (r() - .5) * .35)), patch, r() * (b.patchiness ?? .6));
    const k = .85 + .3 * r(), off = Math.floor(r() * n), sway = half * (.2 + .6 * r());
    for (let t = 0; t < len; t++) {
      const f = t / len, j = (Math.floor(y0 + t)) & m;
      const tp = Math.min(1, f * 4, (1 - f) * 4), taper = tp * (1.6 - .6 * tp) * (.6 + .4 * tp), endLift = curl > 0 ? .25 * (1 - f) * smooth(.3, 0, f) : 0;
      const c = x0 + Math.sin(f * fr * 3.14 + ph) * sway, hw = half * taper * (.85 + .2 * Math.sin(t * .07 + ph)), ihw = 1 / Math.max(hw, .5);
      for (let i = Math.floor(c - hw - 2); i <= c + hw + 2; i++) {
        const o = j * n + (i & m), g = j * n + ((i + off) & m);
        const u = (i + .5 - c) * ihw, fb = fibre[g], fn = fine[g], e = (u < 0 ? -u : u) + grit[g] * .3 + fb * .45 + fn * .25;
        if (e > 1) continue;
        const h = lift + D * (.18 * u * curl + .12 * (1 - u * u) + .07 * fb + .03 * fn + endLift);
        if (h < s.h[o]) continue;
        s.h[o] = h;
        const kk = k * (1 + fb * .35 + fn * .18 + macro[o] * .3) * (e > .6 ? 1 + (e - .6) * .35 : 1), q3 = o * 3;
        C[q3] = col[0] * kk; C[q3 + 1] = col[1] * kk; C[q3 + 2] = col[2] * kk;
        s.rough[o] = b.rough + fb * .08;
      }
    }
  }
  return macro;
}

// Calm skin: broad weathering, faint lengthwise striation, and on
// cherry-type bark soft horizontal banding.
function smoothBark(s: Skin, b: BarkRecipe, r: Rand) {
  const n = s.n, twig = b.style === "twig";
  const macro = fbm(n, 3, 2, 4, r), mottle = fbm(n, 8, 6, 4, r, .55), streak = fbm(n, 24, 2, 2, r, .5);
  const band = b.bands ? fbm(n, 2, 12, 3, r, .5) : null, bands = b.bands ?? 0;
  const patch = b.patch ?? b.inner, amt = b.patchiness ?? .6, st = twig ? .12 : .07;
  for (let j = 0, o = 0; j < n; j++) for (let i = 0; i < n; i++, o++) {
    const mo = mottle[o], sk = streak[o], bd = band ? at(band, n, i, j + mo * 10 + macro[o] * 16) * bands : 0;
    const p = smooth(-.2, .45, macro[o] * 1.1 + mo * .6 + sk * .25) * amt;
    s.blend(o, b.outer, patch, p, 1 + sk * st + bd * .12 + mo * .1);
    s.rough[o] = b.rough + p * .12 + mo * .06;
    s.h[o] = (sk * (twig ? .5 : .3) + bd * .3 + mo * .35) * b.depth;
  }
  if (b.cols) carve(s, trace(n, r, b.cols, n * .005, [.15, .5], .04, 1), mix3(b.inner, b.outer, .4), 1.3 * b.depth, .7);
  return macro;
}

function deadWood(s: Skin, b: BarkRecipe, r: Rand) {
  const n = s.n, macro = fbm(n, 3, 2, 4, r);
  const grain = fbm(n, 40, 4, 2, r, .6), mottle = fbm(n, 8, 6, 4, r, .55), stain = fbm(n, 12, 2, 3, r);
  const patch = b.patch ?? b.outer;
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const o = j * n + i, g = at(grain, n, i + macro[o] * 12 + mottle[o] * 3, j);
    const left = smooth(.4, .65, stain[o] + macro[o] * .5 + g * .4);
    s.h[o] = (g * .35 + stain[o] * .3 + left * .7 + mottle[o] * .2) * b.depth;
    s.blend(o, b.outer, patch, smooth(-.3, .4, macro[o] + stain[o] * .5) * (b.patchiness ?? .7), 1 + g * .25 + mottle[o] * .12 + stain[o] * .18);
    if (left > 0) s.over(o, b.inner, left * .5, 1.2 + mottle[o] * .4 + g * .3);
    s.rough[o] = b.rough + g * .08;
  }
  carve(s, trace(n, r, b.cols ?? 10, n * .006, [.2, .8], .025, 1), mix3(b.inner, b.outer, .2), 1.3 * b.depth, .75);
  return macro;
}

export function bakeBark(b: BarkRecipe, n: number): { albedo: Pixels; normal: Pixels } {
  const r = rng(b.seed), s = new Skin(n, b.tile, b.rough);
  const macro = b.style === "fissured" ? fissured(s, b, r) : b.style === "shreddy" ? shreddy(s, b, r)
    : b.style === "dead" ? deadWood(s, b, r) : smoothBark(s, b, r);
  scars(s, b, r);
  lenticels(s, b, r, Math.min(.25, b.depth * .5 + .05));
  if (b.lichen || b.orange) lichen(s, b, r, fbm(n, 64, 48, 2, r, .6), macro);

  const near = blur(s.h, n, 2), far = blur(s.h, n, 8), NN = n * n, H = s.h, C = s.c, Rg = s.rough;
  let lo = 1e9, hi = -1e9, mr = 0, mg = 0, mb = 0, rough = 0;
  const ao = new Float32Array(NN), cav = 1.3 / Math.max(.15, b.depth);
  for (let o = 0; o < NN; o++) {
    const h = H[o]; if (h < lo) lo = h; if (h > hi) hi = h;
    const d1 = near[o] - h, d2 = far[o] - h, d = (d1 > 0 ? d1 * 1.6 : 0) + (d2 > 0 ? d2 * .9 : 0);
    let v = 1 / (1 + d * cav); if (v < .3) v = .3; ao[o] = v;
    // A little of the cavity stays in the albedo, as in any scan, so
    // renderers that skip the AO channel still show the relief.
    const k = .65 + .35 * v, q = o * 3;
    mr += C[q] *= k; mg += C[q + 1] *= k; mb += C[q + 2] *= k; rough += Rg[o];
  }
  const span = 1 / Math.max(1e-4, hi - lo), gr = b.mean[0] * NN / mr, gg = b.mean[1] * NN / mg, gb = b.mean[2] * NN / mb;
  const ro = b.rough - rough / NN, A = new Uint8Array(NN * 4), N = new Uint8Array(NN * 4), m = n - 1, inv2 = 1 / (2 * s.mm);
  for (let j = 0; j < n; j++) {
    const row = j * n, up = ((j + 1) & m) * n, dn = ((j - 1) & m) * n;
    for (let i = 0; i < n; i++) {
      const o = row + i, q = o * 4, c = o * 3;
      A[q] = toSrgb(C[c] * gr); A[q + 1] = toSrgb(C[c + 1] * gg); A[q + 2] = toSrgb(C[c + 2] * gb); A[q + 3] = toByte((H[o] - lo) * span);
      const gx = (H[row + ((i + 1) & m)] - H[row + ((i - 1) & m)]) * inv2, gy = (H[up + i] - H[dn + i]) * inv2;
      const inv = .5 / Math.sqrt(gx * gx + gy * gy + 1), rr = Rg[o] + ro;
      N[q] = toByte(.5 - gx * inv); N[q + 1] = toByte(.5 - gy * inv);
      N[q + 2] = toByte(rr < .15 ? .15 : rr); N[q + 3] = toByte(ao[o]);
    }
  }
  return { albedo: { width: n, height: n, data: A }, normal: { width: n, height: n, data: N } };
}
