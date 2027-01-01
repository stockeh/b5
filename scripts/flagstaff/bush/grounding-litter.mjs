// Bakes the tileable litter beds that lie under shrubs.
//   node scripts/flagstaff/bush/grounding-litter.mjs [preview.png]
// Needs ffmpeg to encode. Writes public/flagstaff/bush/grounding-litter.webp,
// four 1024² tiles stacked top to bottom:
//   0 broadleaf colour (sRGB)   1 broadleaf data
//   2 fine litter colour        3 fine litter data
// Data: R, G normal tilt along x and z, B the rank at which a piece
// appears. Pieces that appear first lie on top, so a thin scatter shows
// whole leaves. Occlusion between pieces is baked into the colour.

import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

const N = 1024, M = N - 1, TAU = Math.PI * 2;
const clamp = (x, a = 0, b = 1) => x < a ? a : x > b ? b : x;
const mix = (a, b, t) => a + (b - a) * t;
const smooth = (x, a, b) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };
const mix3 = (a, b, t) => [mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)];
const scale3 = (a, k) => [a[0] * k, a[1] * k, a[2] * k];

function rng(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Tileable value noise with `cells` lattice cells across the tile.
function noise(cells, r) {
  const g = Float32Array.from({ length: cells * cells }, r);
  return (x, y) => {
    const u = x / N * cells, v = y / N * cells, i = Math.floor(u), j = Math.floor(v);
    let a = u - i, b = v - j; a = a * a * (3 - 2 * a); b = b * b * (3 - 2 * b);
    const i0 = ((i % cells) + cells) % cells, j0 = ((j % cells) + cells) % cells, i1 = (i0 + 1) % cells, j1 = (j0 + 1) % cells;
    return mix(mix(g[j0 * cells + i0], g[j0 * cells + i1], a), mix(g[j1 * cells + i0], g[j1 * cells + i1], a), b);
  };
}
function fbm(base, oct, r) {
  const o = Array.from({ length: oct }, (_, k) => noise(base << k, r));
  return (x, y) => { let s = 0, w = .5, t = 0; for (const f of o) { s += w * f(x, y); t += w; w *= .5; } return s / t; };
}
function blur(src, rad) {
  const a = new Float32Array(N * N), b = new Float32Array(N * N), k = 1 / (2 * rad + 1);
  for (let y = 0; y < N; y++) {
    let s = 0; for (let x = -rad; x <= rad; x++) s += src[y * N + (x & M)];
    for (let x = 0; x < N; x++) { a[y * N + x] = s * k; s += src[y * N + ((x + rad + 1) & M)] - src[y * N + ((x - rad) & M)]; }
  }
  for (let x = 0; x < N; x++) {
    let s = 0; for (let y = -rad; y <= rad; y++) s += a[(y & M) * N + x];
    for (let y = 0; y < N; y++) { b[y * N + x] = s * k; s += a[((y + rad + 1) & M) * N + x] - a[((y - rad) & M) * N + x]; }
  }
  return b;
}

class Bed {
  constructor(seed) {
    this.r = rng(seed);
    this.col = new Float32Array(N * N * 3);
    this.h = new Float32Array(N * N);
    this.rank = new Float32Array(N * N);
    this.nx = new Float32Array(N * N); this.ny = new Float32Array(N * N);
    this.fine = fbm(64, 4, this.r); this.mid = fbm(16, 4, this.r); this.broad = fbm(4, 4, this.r);
    this.speck = noise(256, this.r); this.grain = noise(512, this.r);
  }
  soil(dark, light) {
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const i = y * N + x, f = this.fine(x, y), m = this.mid(x, y), g = this.grain(x, y), s = this.speck(x, y);
      const t = clamp((f - .5) * 2.2 + (m - .5) * 1.2 + (g - .5) * .7 + .5);
      const c = mix3(dark, light, t);
      this.col.set(c, i * 3);
      this.h[i] = 6 * m + 5 * f + 2.5 * s + 1.2 * g;
      this.rank[i] = .78 + .2 * clamp((m - .3) * 2.2 + (f - .5));
    }
  }
  // Visit every texel within `reach` of (cx, cy), wrapping at the edges.
  each(cx, cy, reach, f) {
    for (let y = Math.floor(cy - reach); y <= cy + reach; y++) for (let x = Math.floor(cx - reach); x <= cx + reach; x++)
      f((y & M) * N + (x & M), x - cx, y - cy, x & M, y & M);
  }
  put(i, c, h, rank, a = 1) {
    const o = i * 3;
    if (a >= 1) { this.col[o] = c[0]; this.col[o + 1] = c[1]; this.col[o + 2] = c[2]; this.h[i] = h; this.rank[i] = rank; return; }
    this.col[o] = mix(this.col[o], c[0], a); this.col[o + 1] = mix(this.col[o + 1], c[1], a); this.col[o + 2] = mix(this.col[o + 2], c[2], a);
    if (a > .5) { this.h[i] = h; this.rank[i] = rank; }
  }

  // One fallen leaf. `shape(t)` gives half width over length in 0..1.
  leaf(cx, cy, L, W, shape, base, rank, lift, o = {}) {
    const r = this.r, ang = r() * TAU, ca = Math.cos(ang), sa = Math.sin(ang);
    const squash = .62 + .38 * r();           // foreshortening of a tilted leaf
    const bend = (r() - .5) * .5, curl = (o.curl ?? .5) * (.4 + 1.2 * r()) * (r() < .75 ? 1 : -.6);
    const arch = (r() - .4) * .5, twist = (r() - .5) * .8;
    const tiltX = (r() - .5) * .5, tiltY = (r() - .5) * .5;
    const ox = r() * N, oy = r() * N, decay = o.decay ?? r(), ph = r() * TAU;
    const veins = o.veins ?? 6, bite = r() < (o.bite ?? .5) ? .3 + .7 * r() : 0;
    const under = scale3(mix3(base, [.16, .13, .1], .35), .85);
    const edgeC = scale3(base, .55), pale = mix3(base, [.3, .25, .19], .45);
    const ground = this.h[(Math.floor(cy) & M) * N + (Math.floor(cx) & M)];
    const z0 = ground * .5 + lift;
    const w = W * squash;
    this.each(cx, cy, L * .62 + 2, (i, dx, dy, x, y) => {
      const u = (dx * ca + dy * sa) / L + .5;
      if (u < -.12 || u > 1.02) return;
      let v = (-dx * sa + dy * ca) - bend * L * (u - .5) ** 2 * 1.5;
      if (u < .04) { // petiole
        if (Math.abs(v) < Math.max(.7, L * .012)) this.put(i, scale3(base, .6), z0 + 1, rank);
        if (u < 0) return;
      }
      const side = v < 0 ? -1 : 1;
      let hw = w * shape(clamp(u), side, ph);
      const n1 = this.mid(x + ox, y + oy), n2 = this.fine(x * 1 + ox, y + oy), n3 = this.speck(x + oy, y + ox);
      hw *= 1 - bite * .5 * smooth(n1 + (n2 - .5) * .5, .5, .62);
      const e = hw - Math.abs(v);
      if (e < -.5 || hw < .3) return;
      if (decay > .6 && n2 + (n3 - .5) * .25 > .72 - (decay - .6) * .3 && e > 2) return;
      const q = v / Math.max(hw, 1);
      // Veins: midrib and laterals sweeping toward the tip.
      const rib = 1 - smooth(Math.abs(v), .3, Math.max(1.1, L * .018));
      const lv = (u - Math.abs(q) * .16) * veins + (side > 0 ? .3 : 0);
      const lat = (1 - smooth(Math.abs(lv - Math.round(lv)) / veins * L, .2, 1.1)) * smooth(Math.abs(q), .05, .2) * (1 - smooth(Math.abs(q), .7, 1));
      const mott = clamp((n1 - .5) * 2 + (n2 - .5) * 1.6, -1, 1);
      let c = mix3(base, mott > 0 ? pale : edgeC, Math.abs(mott) * .55);
      c = mix3(c, edgeC, (1 - smooth(e, 0, Math.max(2, L * .07))) * .7);
      if (n3 > .8) c = scale3(c, .7);
      if (curl < 0) c = mix3(c, under, .5);
      c = mix3(c, scale3(pale, 1.1), rib * .5 + lat * .28);
      c = scale3(c, .9 + .2 * this.grain(x, y));
      const h = z0 + curl * w * .55 * q * q + arch * L * .25 * Math.sin(Math.PI * clamp(u)) + twist * w * .4 * q * (u - .5) * 2
        + tiltX * dx * .5 + tiltY * dy * .5 + (n2 - .5) * 5 - lat * .8 - rib * .8;
      this.put(i, c, h, rank, clamp(e + .5));
    });
  }

  // A twig or straw as a chain of capsules.
  stick(x, y, ang, len, rad, base, rank, lift, o = {}) {
    const r = this.r, steps = Math.max(2, Math.round(len / 10)), kink = o.kink ?? .25;
    let z0 = this.h[(Math.floor(y) & M) * N + (Math.floor(x) & M)] * .5 + lift;
    const done = new Map();
    for (let s = 0; s < steps; s++) {
      ang += (r() - .5) * kink * 2 + (o.curve ?? 0) / steps;
      const l = len / steps, ex = Math.cos(ang) * l, ey = Math.sin(ang) * l;
      const ra = rad * (1 - .5 * s / steps), rb = rad * (1 - .5 * (s + 1) / steps);
      const x0 = x, y0 = y;
      this.each(x + ex / 2, y + ey / 2, l / 2 + ra + 1, (i, dx, dy, X, Y) => {
        const px = dx + ex / 2, py = dy + ey / 2, t = clamp((px * ex + py * ey) / (l * l));
        const d = Math.hypot(px - ex * t, py - ey * t), rr = mix(ra, rb, t);
        if (d > rr + .5) return;
        const q = Math.min(1, d / rr), dome = Math.sqrt(1 - q * q);
        const prev = done.get(i);
        if (prev !== undefined && prev >= dome) return;
        done.set(i, dome);
        const n = this.fine(X, Y), g = this.speck(X * 1, Y);
        this.put(i, scale3(base, (.75 + .5 * n) * (.85 + .3 * g) * (.7 + .3 * dome)), z0 + dome * rr * 1.3, rank, clamp(rr + .5 - d));
      });
      x += ex; y += ey;
      if (o.fork && s > 1 && s < steps - 2 && r() < o.fork)
        this.stick(x0 + ex, y0 + ey, ang + (r() < .5 ? -1 : 1) * (.4 + .5 * r()), len * (.2 + .3 * r()), rb * .7, base, rank, lift, { kink });
    }
  }

  pebble(cx, cy, R, base, rank, lift) {
    const r = this.r, p1 = r() * TAU, p2 = r() * TAU, st = .6 + .4 * r();
    const z0 = this.h[(Math.floor(cy) & M) * N + (Math.floor(cx) & M)] * .5 + lift;
    this.each(cx, cy, R * 1.3, (i, dx, dy, x, y) => {
      const a = Math.atan2(dy, dx), rr = R * (1 + .15 * Math.sin(3 * a + p1) + .1 * Math.sin(5 * a + p2));
      const d = Math.hypot(dx, dy / st) / rr;
      if (d > 1) return;
      this.put(i, scale3(base, .75 + .5 * this.grain(x, y) * this.speck(x, y) * 1.6), z0 + Math.sqrt(1 - d * d) * R * .6, rank, clamp((1 - d) * rr));
    });
  }

  finish() {
    const h = this.h, b1 = blur(blur(h, 3), 3), b2 = blur(blur(h, 12), 12), soft = blur(h, 1);
    const color = new Uint8Array(N * N * 3), data = new Uint8Array(N * N * 3);
    const enc = v => { v = clamp(v); return Math.round(255 * (v <= .0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - .055)); };
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const i = y * N + x, o = i * 3;
      const cav = clamp(.5 + (h[i] - b1[i]) * .06 + (h[i] - b2[i]) * .025, 0, 1);
      const ao = .42 + .78 * cav;
      for (let c = 0; c < 3; c++) color[o + c] = enc(this.col[o + c] * ao);
      const gx = (soft[y * N + ((x + 1) & M)] - soft[y * N + ((x - 1) & M)]) * .5;
      const gy = (soft[((y + 1) & M) * N + x] - soft[((y - 1) & M) * N + x]) * .5;
      let nx = -gx * .9, ny = -gy * .9; const l = Math.hypot(nx, ny);
      if (l > 1.2) { nx *= 1.2 / l; ny *= 1.2 / l; }
      data[o] = Math.round(255 * clamp(.5 + nx / 2.4)); data[o + 1] = Math.round(255 * clamp(.5 + ny / 2.4));
      data[o + 2] = Math.round(255 * clamp(this.rank[i]));
    }
    return { color, data };
  }
}

// Leaf outlines: half width in 0..1 along the blade.
const oak = (t, s, ph) => {
  const env = Math.sin(Math.PI * Math.min(1, .04 + t * .96)) ** .7 * (.6 + .5 * t);
  const lobe = Math.abs(Math.sin(Math.PI * (t * 4.2 + (s > 0 ? .25 : 0) + ph)));
  return env * (.5 + .5 * lobe ** .6) * 1.05;
};
const ovate = (t, s, ph) => Math.sin(Math.PI * t ** .8) ** .85 * (1 + .04 * Math.sin(t * 60 + ph));
const lance = t => Math.sin(Math.PI * t ** .85) ** 1.1;
const wedge = (t, s, ph) => (t < .6 ? .15 + .85 * (t / .6) ** 1.2 : Math.sqrt(Math.max(0, 1 - ((t - .6) / .4) ** 2))) * (t > .45 ? .9 + .1 * Math.abs(Math.sin(t * 28 + ph)) : 1);
const lobed = (t, s, ph) => Math.sin(Math.PI * t) ** .6 * (.55 + .45 * Math.abs(Math.cos(Math.PI * (t * 1.8 + ph * .1))));
const scrap = (t, s, ph) => Math.sin(Math.PI * t) ** .5 * (.7 + .3 * Math.sin(t * 9 + ph + s));

const pick = (r, list) => { const k = r() * (list.length - 1), i = Math.min(list.length - 2, Math.floor(k)); return scale3(mix3(list[i], list[i + 1], k - i), .8 + .4 * r()); };

// Weathered by March: tan, umber, grey-brown, the odd russet leaf.
const oakPal = [[.075, .05, .033], [.12, .078, .047], [.165, .112, .068], [.2, .15, .105], [.15, .125, .1], [.17, .085, .042]];
const finePal = [[.06, .042, .03], [.1, .066, .043], [.14, .098, .064], [.17, .135, .1], [.13, .07, .04]];
const woodPal = [[.07, .055, .045], [.12, .1, .085], [.17, .155, .14]];
const strawPal = [[.16, .115, .065], [.24, .18, .105], [.2, .17, .13]];

function scatter(bed, count, make) {
  // Draw the last-appearing pieces first.
  const r = bed.r;
  for (let k = count - 1; k >= 0; k--) {
    const f = k / count;
    let x = r() * N, y = r() * N;
    // Clump the earliest pieces a little.
    const clump = bed.broad(x, y);
    const rank = clamp(.04 + .74 * f ** .8 + (clump - .5) * .25, .02, .8);
    make(x, y, rank, 4 + 22 * (1 - f), f);
  }
}

function broadleaf() {
  const bed = new Bed(7101), r = bed.r;
  bed.soil([.03, .022, .016], [.085, .062, .043]);
  // Rotted fragments under everything.
  for (let k = 0; k < 1400; k++) bed.leaf(r() * N, r() * N, 14 + 26 * r(), 6 + 10 * r(), scrap, scale3(pick(r, oakPal), .55), .8 + .1 * r(), 2, { decay: .9, curl: .2, veins: 3 });
  for (let k = 0; k < 500; k++) bed.pebble(r() * N, r() * N, 2 + 5 * r() ** 2, pick(r, [[.1, .085, .07], [.2, .17, .14]]), .82, 1);
  scatter(bed, 1500, (x, y, rank, lift, f) => {
    const c = r(), age = .7 + .4 * (1 - f);
    if (c < .2) { const L = 55 + 45 * r(); bed.leaf(x, y, L, L * (.24 + .08 * r()), oak, scale3(pick(r, oakPal), age), rank, lift, { curl: .55, veins: 5, decay: r() * .9, bite: .45 }); }
    else if (c < .84) { const L = 45 + 40 * r(); bed.leaf(x, y, L, L * (.24 + .1 * r()), ovate, scale3(pick(r, oakPal), age), rank, lift, { curl: .6, veins: 7, decay: r() }); }
    else if (c < .9) { const L = 18 + 22 * r(); bed.leaf(x, y, L, L * .35, scrap, scale3(pick(r, oakPal), age * .85), rank, lift, { curl: .5, veins: 3 }); }
    else if (c < .95) bed.stick(x, y, r() * TAU, 60 + 200 * r() ** 2, 1.6 + 3.4 * r() ** 2, pick(r, woodPal), rank, lift + 3, { fork: .12 });
    else if (c < .985) bed.stick(x, y, r() * TAU, 70 + 120 * r(), 1.1 + .6 * r(), pick(r, strawPal), rank, lift + 2, { kink: .05, curve: (r() - .5) * 1.2 });
    else bed.pebble(x, y, 7 + 5 * r(), [.16, .1, .05], rank, lift + 3); // acorn
  });
  return bed.finish();
}

function fineLitter() {
  const bed = new Bed(9203), r = bed.r;
  bed.soil([.035, .026, .019], [.1, .075, .053]);
  for (let k = 0; k < 2500; k++) bed.leaf(r() * N, r() * N, 8 + 14 * r(), 3 + 5 * r(), scrap, scale3(pick(r, finePal), .6), .8 + .1 * r(), 2, { decay: .8, curl: .2, veins: 2 });
  for (let k = 0; k < 1400; k++) bed.pebble(r() * N, r() * N, 1.5 + 6 * r() ** 3, pick(r, [[.09, .075, .062], [.19, .16, .13], [.14, .1, .075]]), .8 + .1 * r(), 1);
  scatter(bed, 5200, (x, y, rank, lift, f) => {
    const c = r(), age = .72 + .4 * (1 - f);
    if (c < .36) { const L = 20 + 18 * r(); bed.leaf(x, y, L, L * (.28 + .08 * r()), wedge, scale3(pick(r, finePal), age), rank, lift, { curl: .6, veins: 4, decay: r() * .8, bite: .3 }); }
    else if (c < .6) { const L = 34 + 30 * r(); bed.leaf(x, y, L, L * (.1 + .05 * r()), lance, scale3(pick(r, finePal), age), rank, lift, { curl: .8, veins: 6, decay: r() * .8, bite: .3 }); }
    else if (c < .74) { const L = 20 + 16 * r(); bed.leaf(x, y, L, L * .38, lobed, scale3(pick(r, finePal), age), rank, lift, { curl: .6, veins: 3, decay: r() * .8 }); }
    else if (c < .8) { const L = 10 + 12 * r(); bed.leaf(x, y, L, L * .35, scrap, scale3(pick(r, finePal), age * .8), rank, lift, { curl: .4, veins: 2 }); }
    else if (c < .9) bed.stick(x, y, r() * TAU, 30 + 130 * r() ** 2, 1.2 + 2.6 * r() ** 2, pick(r, woodPal), rank, lift + 2, { fork: .1, kink: .3 });
    else bed.stick(x, y, r() * TAU, 50 + 110 * r(), 1 + .7 * r(), pick(r, strawPal), rank, lift + 2, { kink: .05, curve: (r() - .5) * 1.4 });
  });
  return bed.finish();
}

const a = broadleaf(), b = fineLitter();
const all = Buffer.concat([a.color, a.data, b.color, b.data]);
const out = fileURLToPath(new URL("../../../public/flagstaff/bush/", import.meta.url));
mkdirSync(out, { recursive: true });
const encode = (buf, w, h, file, extra = []) => {
  const p = spawnSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", `${w}x${h}`, "-i", "-", ...extra, file], { input: buf, maxBuffer: 1 << 26 });
  if (p.status) throw new Error(String(p.stderr));
};
encode(all, N, N * 4, out + "grounding-litter.webp", ["-c:v", "libwebp", "-quality", "80", "-compression_level", "5"]);
if (process.argv[2]) {
  // Lit preview: full bed and a 35% scatter for each kind.
  const W = N * 2, img = Buffer.alloc(W * N * 2 * 3);
  [a, b].forEach((bed, row) => {
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const o = (y * N + x) * 3, nx = (bed.data[o] / 255 - .5) * 2.4, ny = (bed.data[o + 1] / 255 - .5) * 2.4;
      const l = Math.hypot(nx, ny, 1), lit = .35 + 1.0 * Math.max(0, (nx * -.5 + ny * -.5 + .7) / l);
      for (let s = 0; s < 2; s++) {
        const q = ((y + row * N) * W + x + s * N) * 3, on = !s || bed.data[o + 2] < 90;
        for (let c = 0; c < 3; c++) img[q + c] = on ? clamp(bed.color[o + c] * lit, 0, 255) : [128, 118, 100][c];
      }
    }
  });
  encode(img, W, N * 2, process.argv[2]);
}
