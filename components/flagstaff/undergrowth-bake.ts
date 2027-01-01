import { SEG, type Plant } from "./undergrowth-growth";

// Photographs every stem cluster, and every whole plant, from +z into
// one atlas. R tone and local occlusion, G material (wood hue below .6,
// seed plumes near .7, dry leaves above .8), B a per-stem value near the
// ground and depth above it, A coverage. Mips keep mean coverage.

export interface Level { data: Uint8Array; width: number; height: number }

// Draw segments given in texel coordinates into a premultiplied buffer.
export function splat(buf: Float32Array, w: number, h: number, x0: number, y0: number, x1: number, y1: number,
                      r0: number, r1: number, R: number, G: number, B: number, pad: number) {
  const ex = x1 - x0, ey = y1 - y0, len = Math.sqrt(ex * ex + ey * ey);
  const rmax = r0 > r1 ? r0 : r1;
  if (rmax < .8) {
    const steps = Math.max(1, Math.ceil(len)), per = 2 * Math.max(len, .5) / steps;
    for (let q = 0; q < steps; q++) {
      const t = (q + .5) / steps, x = x0 + ex * t - .5, y = y0 + ey * t - .5;
      const fi = Math.floor(x), fj = Math.floor(y);
      if (fi < pad || fj < pad || fi >= w - pad - 1 || fj >= h - pad - 1) continue;
      const u = x - fi, v = y - fj, area = (r0 + (r1 - r0) * t) * per;
      for (let m = 0; m < 4; m++) {
        let a = area * (m & 1 ? u : 1 - u) * (m & 2 ? v : 1 - v);
        if (a > 1) a = 1;
        const b = 4 * ((fj + (m >> 1)) * w + fi + (m & 1)), keep = 1 - a;
        buf[b] = buf[b] * keep + R * a; buf[b + 1] = buf[b + 1] * keep + G * a;
        buf[b + 2] = buf[b + 2] * keep + B * a; buf[b + 3] = buf[b + 3] * keep + a;
      }
    }
    return;
  }
  const rm = rmax + 1;
  const i0 = Math.max(pad, Math.floor(Math.min(x0, x1) - rm)), i1 = Math.min(w - pad - 1, Math.ceil(Math.max(x0, x1) + rm));
  const j0 = Math.max(pad, Math.floor(Math.min(y0, y1) - rm)), j1 = Math.min(h - pad - 1, Math.ceil(Math.max(y0, y1) + rm));
  const inv = 1 / Math.max(1e-6, len * len);
  for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
    const qx = i + .5 - x0, qy = j + .5 - y0;
    let t = (qx * ex + qy * ey) * inv; t = t < 0 ? 0 : t > 1 ? 1 : t;
    const ox = qx - ex * t, oy = qy - ey * t, dist = Math.sqrt(ox * ox + oy * oy), rad = r0 + (r1 - r0) * t;
    let a = rad + .5 - dist; if (a <= 0) continue;
    a = (a > 1 ? 1 : a) * (rad < .5 ? rad * 2 : 1);
    const e = Math.min(1, dist / rad), round = Math.min(1, Math.max(0, rad - .75));
    // Cylinders darken toward the rim; curled leaves fold light across.
    const shade = G > .78 ? R * (.75 + .4 * ((qx * -ey + qy * ex) * Math.sqrt(inv) / rad * .5 + .5)) : R * (1.08 - .5 * e * e * round);
    const b = 4 * (j * w + i), keep = 1 - a;
    buf[b] = buf[b] * keep + shade * a; buf[b + 1] = buf[b + 1] * keep + G * a;
    buf[b + 2] = buf[b + 2] * keep + B * a; buf[b + 3] = buf[b + 3] * keep + a;
  }
}

export function mips(base: Float32Array, width: number, height: number): Level[] {
  const chain = [{ f: base, width, height }];
  while (chain[chain.length - 1].width > 1 || chain[chain.length - 1].height > 1) {
    const { f, width: w, height: h } = chain[chain.length - 1];
    const W = Math.max(1, w >> 1), H = Math.max(1, h >> 1), g = new Float32Array(W * H * 4);
    const dx = w > 1 ? 4 : 0, dy = h > 1 ? 4 * w : 0;
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
      const o = 4 * (j * W + i), k = j * 2 * dy + i * 2 * dx;
      const a = f[k + 3] + f[k + dx + 3] + f[k + dy + 3] + f[k + dx + dy + 3];
      if (a === 0) continue;
      for (let c = 0; c < 3; c++) g[o + c] = .25 * (f[k + c] + f[k + dx + c] + f[k + dy + c] + f[k + dx + dy + c]);
      g[o + 3] = .25 * a;
    }
    chain.push({ f: g, width: W, height: H });
  }
  const levels = new Array<Level>(chain.length);
  let coarse: Uint8Array | null = null, cw = 1;
  for (let l = chain.length - 1; l >= 0; l--) {
    const { f, width: w, height: h } = chain[l];
    const data = new Uint8Array(w * h * 4);
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
      const k = 4 * (j * w + i), a = f[k + 3], ck = 4 * ((i >> 1) + (j >> 1) * cw);
      if (!coarse) {
        if (a > 0) for (let c = 0; c < 3; c++) data[k + c] = Math.min(255, f[k + c] * 255 / a + .5);
        else { data[k] = 128; data[k + 1] = 128; }
      } else if (a > 1e-4) {
        const own = Math.min(1, a / .06), g = 255 / a * own;
        for (let c = 0; c < 3; c++) data[k + c] = Math.min(255, f[k + c] * g + coarse[ck + c] * (1 - own) + .5);
      } else { data[k] = coarse[ck]; data[k + 1] = coarse[ck + 1]; data[k + 2] = coarse[ck + 2]; }
      data[k + 3] = a * 255 + .5;
    }
    levels[l] = { data, width: w, height: h };
    coarse = data; cw = w;
  }
  return levels;
}

export const FIT = 6;
// Below this height (plant metres) the blue channel holds where each
// stem stands in the clump: 1 at the front, 0 at the back.
export const SEAT = .8;
// Vertices across each fitted row.
export const ACROSS = 3;

export interface Card {
  // Atlas rectangle in texels.
  x: number; y: number; w: number; h: number;
  // The same rectangle in plant metres, relative to the anchor.
  x0: number; y0: number; x1: number; y1: number;
  ax: number; az: number; ay: number;
  radius: number; collar: number;
  // Each band is its own trapezoid: left and right at its foot, then
  // at its head, in 0..1 across the card.
  bands: number[][];
  cover: number;
  // Visibility transfer at each band corner: xyz direction, w mean.
  light: number[][];
}

// Fit a trapezoid around the occupied texels of every band.
function fitBands(buf: Float32Array, w: number, h: number) {
  const L = new Float32Array(h).fill(w), R = new Float32Array(h).fill(-1);
  let sum = 0;
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const a = buf[4 * (j * w + i) + 3]; sum += a;
    if (a > .04) { if (i < L[j]) L[j] = i; R[j] = i + 1; }
  }
  const m = 3, bands: number[][] = [];
  for (let b = 0; b < FIT; b++) {
    const j0 = Math.max(0, Math.floor(b * h / FIT) - 2), j1 = Math.min(h, Math.ceil((b + 1) * h / FIT) + 2);
    const t = (j: number) => Math.min(1, Math.max(0, (j + .5) / h * FIT - b));
    // Extent of the lower and upper thirds, then pushed out to hold all rows.
    let l0 = w, r0 = -1, l1 = w, r1 = -1, lo = w, hi = -1;
    for (let j = j0; j < j1; j++) if (R[j] >= 0) {
      lo = Math.min(lo, L[j]); hi = Math.max(hi, R[j]);
      if (t(j) < .35) { l0 = Math.min(l0, L[j]); r0 = Math.max(r0, R[j]); }
      if (t(j) > .65) { l1 = Math.min(l1, L[j]); r1 = Math.max(r1, R[j]); }
    }
    if (hi < 0) { bands.push([.5, .5, .5, .5]); continue; }
    if (r0 < 0) { l0 = r0 = (lo + hi) / 2; }
    if (r1 < 0) { l1 = r1 = (lo + hi) / 2; }
    for (let j = j0; j < j1; j++) if (R[j] >= 0) {
      const f = t(j);
      const dl = l0 + (l1 - l0) * f - L[j], dr = R[j] - (r0 + (r1 - r0) * f);
      const k = 1 / ((1 - f) ** 2 + f * f);
      if (dl > 0) { l0 -= dl * (1 - f) * k; l1 -= dl * f * k; }
      if (dr > 0) { r0 += dr * (1 - f) * k; r1 += dr * f * k; }
    }
    const e = (v: number) => Math.min(1, Math.max(0, v / w));
    bands.push([e(l0 - m), e(r0 + m), e(l1 - m), e(r1 + m)]);
  }
  return { bands, cover: sum / (w * h) };
}

// Rank every stem by how far forward it leaves the ground.
function stands(p: Plant) {
  const s = p.seg, foot = new Map<number, number>();
  for (let o = 0; o < s.length; o += SEG) {
    const u = s[o + 11];
    if (!foot.has(u)) foot.set(u, s[o + 2] / (p.collar + .1) * .6 + (s[o + 12] - .5) * 1.1);
  }
  const order = [...foot].sort((a, b) => a[1] - b[1]), out = new Map<number, number>();
  order.forEach(([u], i) => out.set(u, .05 + .9 * i / Math.max(1, order.length - 1)));
  return out;
}

// Draw segments of a plant seen from +z.
function photograph(p: Plant, seg: Float32Array, buf: Float32Array, w: number, h: number, x0: number, y0: number, k: number,
                    shade: (x: number, y: number, z: number) => number, stand: Map<number, number>) {
  const n = seg.length / SEG, order = new Uint32Array(n);
  for (let i = 0; i < n; i++) order[i] = i;
  order.sort((a, b) => seg[a * SEG + 2] - seg[b * SEG + 2]);
  for (let q = 0; q < n; q++) {
    const o = order[q] * SEG, depth = Math.min(1, Math.max(0, .5 + seg[o + 2] / (1.6 * p.radius)));
    const leaf = seg[o + 10], hue = seg[o + 9];
    const G = leaf > .75 ? .82 + .18 * hue : leaf > .2 ? .7 : hue * .58;
    const y = seg[o + 4];
    const low = .72 + .28 * Math.min(1, Math.max(0, y) / (p.height * .5));
    const tone = Math.min(1, seg[o + 8] * shade(seg[o + 3], y, seg[o + 5]) * low * (.88 + .24 * depth) * .62);
    const t = Math.min(1, Math.max(0, (y - SEAT) / .3));
    const B = t < 1 ? stand.get(seg[o + 11])! * (1 - t) + depth * t : depth;
    splat(buf, w, h, (seg[o] - x0) * k, (seg[o + 1] - y0) * k, (seg[o + 3] - x0) * k, (y - y0) * k, seg[o + 6] * k, seg[o + 7] * k, tone, G, B, 2);
  }
}

// Visibility where the visible wood under each band corner lies.
// Corners that nearly coincide share one fit.
function lightAt(p: Plant, seg: Float32Array, c: Card) {
  const out: number[][] = [], cw = c.x1 - c.x0, ch = c.y1 - c.y0, rx = Math.max(cw * .3, .2), ry = ch / FIT * 1.1;
  const memo: { x: number; y: number; l: number[] }[] = [];
  for (let b = 0; b < FIT; b++) for (let r = 0; r < 2; r++) for (let i = 0; i < ACROSS; i++) {
    const e = c.bands[b], u = e[r * 2] + (e[r * 2 + 1] - e[r * 2]) * i / (ACROSS - 1);
    const x = c.ax + c.x0 + cw * u, y = c.y0 + ch * (b + r) / FIT;
    const hit = memo.find(q => q.y === y && Math.abs(q.x - x) < cw * .08);
    if (hit) { out.push(hit.l); continue; }
    let sw = 0, sx = 0, sy = 0, sz = 0, sz2 = 0;
    for (let o = 0; o < seg.length; o += SEG * 3) {
      const dx = (seg[o + 3] - x) / rx, dy = (seg[o + 4] - y) / ry, d = dx * dx + dy * dy;
      if (d > 1) continue;
      // Wood toward the viewer hides what lies behind it.
      const wt = (1 - d) * (seg[o + 6] + .002) * (1 + Math.max(-.8, 1.5 * (seg[o + 5] - c.az) / p.radius));
      sw += wt; sx += wt * seg[o + 3]; sy += wt * seg[o + 4]; sz += wt * seg[o + 5]; sz2 += wt * seg[o + 5] ** 2;
    }
    let l: number[];
    if (sw <= 0) l = p.field.fit(x, y, c.az);
    else {
      const mz = sz / sw, sd = Math.sqrt(Math.max(0, sz2 / sw - mz * mz));
      // Lean halfway from the vertex toward the wood it shades.
      l = p.field.fit((x + sx / sw) / 2, (y + sy / sw) / 2, mz + .5 * sd);
    }
    memo.push({ x, y, l }); out.push(l);
  }
  return out;
}

// Local openness on the transfer grid, cached per cell.
function openness(p: Plant) {
  const f = p.field, N = f.N, cache = new Float32Array(N * N * N).fill(-1);
  const dirs: [number, number, number][] = [[0, 1, 0], [.8, .6, 0], [-.8, .6, 0], [0, .6, .8], [0, .6, -.8], [.7, 0, .7], [-.7, 0, -.7], [.7, 0, -.7], [-.7, 0, .7]];
  return (x: number, y: number, z: number) => {
    const c = f.cell(x, Math.max(.01, y), z);
    if (c < 0) return 1.1;
    if (cache[c] < 0) {
      const i = c % N, k = ((c / N) | 0) % N, j = (c / (N * N)) | 0;
      const cx = (i + .5) * f.cx - f.ext, cy = (j + .5) * f.cy, cz = (k + .5) * f.cx - f.ext;
      let s = 0; for (const d of dirs) s += f.through(cx, cy, cz, d);
      cache[c] = .35 + 1.05 * s / dirs.length;
    }
    return cache[c];
  };
}

const detail = [340, 430, 400, 360, 300, 380];

export interface Baked { width: number; height: number; levels: Level[]; cards: Card[]; plants: { near: number[]; far: number }[] }

export function bakePlants(plants: Plant[], scale = 1): Baked {
  type Job = { p: Plant; seg: Float32Array; card: Card; k: number; shade: ReturnType<typeof openness>; stand: Map<number, number> };
  const jobs: Job[] = [], index: Baked["plants"] = [];
  const job = (p: Plant, seg: Float32Array, lo: number[], hi: number[], ax: number, ay: number, az: number, k: number, shade: Job["shade"], stand: Job["stand"]) => {
    const y0 = Math.max(lo[1], -.25), pad = 6 / k;
    const x0 = lo[0] - pad, x1 = hi[0] + pad, yb = y0 - pad, yt = hi[1] + pad;
    const w = Math.ceil((x1 - x0) * k / 4) * 4, h = Math.ceil((yt - yb) * k / 4) * 4;
    jobs.push({ p, seg, k, shade, stand, card: { x: 0, y: 0, w, h, x0: x0 - ax, y0: yb, x1: x0 - ax + w / k, y1: yb + h / k, ax, ay, az, radius: p.radius, collar: p.collar, bands: [], cover: 0, light: [] } });
    return jobs.length - 1;
  };
  for (const p of plants) {
    const shade = openness(p), stand = stands(p);
    // Texels across the plant's larger side. Trees stand back from the
    // road, so roadside shrubs get the larger share.
    const span = Math.max(p.height, p.radius * 1.6), k = detail[p.species] * scale / span;
    const near = p.clusters.map(c => job(p, c.seg, c.lo, c.hi, c.x, c.y, c.z, k, shade, stand));
    const lo = [1e9, 1e9, 0], hi = [-1e9, -1e9, 0];
    for (const c of p.clusters) for (let i = 0; i < 2; i++) { lo[i] = Math.min(lo[i], c.lo[i]); hi[i] = Math.max(hi[i], c.hi[i]); }
    index.push({ near, far: job(p, p.seg, lo, hi, 0, p.height * .5, 0, k * .5, shade, stand) });
  }
  // Shelf packing, tallest first. Shrink every card a little until
  // they all fit a square atlas.
  const width = 2048 * (scale < 1 ? .5 : 1), height = width;
  for (;;) {
    let x = 0, y = 0, shelf = 0;
    for (const j of [...jobs].sort((a, b) => b.card.h - a.card.h)) {
      if (x + j.card.w > width) { x = 0; y += shelf; shelf = 0; }
      j.card.x = x; j.card.y = y; x += j.card.w; shelf = Math.max(shelf, j.card.h);
    }
    if (y + shelf <= height) break;
    for (const j of jobs) {
      const c = j.card, cw = (c.x1 - c.x0), ch = (c.y1 - c.y0);
      j.k *= .96;
      c.w = Math.ceil(cw * j.k / 4) * 4; c.h = Math.ceil(ch * j.k / 4) * 4;
      c.x1 = c.x0 + c.w / j.k; c.y1 = c.y0 + c.h / j.k;
    }
  }
  const base = new Float32Array(width * height * 4);
  for (const { p, seg, card, k, shade, stand } of jobs) {
    const buf = new Float32Array(card.w * card.h * 4);
    photograph(p, seg, buf, card.w, card.h, card.x0 + card.ax, card.y0, k, shade, stand);
    Object.assign(card, fitBands(buf, card.w, card.h));
    card.light = lightAt(p, seg, card);
    for (let j = 0; j < card.h; j++) base.set(buf.subarray(j * card.w * 4, (j + 1) * card.w * 4), ((card.y + j) * width + card.x) * 4);
  }
  return { width, height, levels: mips(base, width, height), cards: jobs.map(j => j.card), plants: index };
}
