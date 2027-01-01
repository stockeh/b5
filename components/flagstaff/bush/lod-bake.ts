import { S, SEG } from "./lead-types";
import type { BushModule, BushTransfer, PartMaterial } from "./lead-types";
import { colourOf, LEAFY, type Look } from "./lod-look";
import { twigsOf, type Skeleton } from "./lod-skeleton";

// Photographs every plant from several azimuths, and every shared twig
// module once, into one two-channel atlas: r = coverage, g = position
// between the two colours of that plant's or module's ramp. Two bytes
// a texel buy the resolution that keeps stems readable.

export interface Level { data: Uint8Array; width: number; height: number }

export const BANDS = 4;   // fitted trapezoids per view
export const ACROSS = 3;  // vertices across each
const LEVELS = 5, ALIGN = 16, PAD = 3;

export interface Ramp { a: number[]; b: number[] }

export interface Tile {
  x: number; y: number; w: number; h: number;
  face: number[]; right: number[];
  x0: number; y0: number; x1: number; y1: number;
  k: number;       // texels per metre
  // Per vertex: u, v, depth, transfer xyzw, leaf, transmission, tx, ty, tz, gain rgb.
  grid: number[][];
  cover: number;   // mean coverage of the tile
  tilt: number;    // rise per metre of depth, for views from above
  mat: number;     // how far the bands lie along the ground
  // For mats: half depth and half thickness of the body, the slope
  // of the sheet that carries the bands, and its pivot height.
  body?: number[];
}

// A module seen from the side. `ramp` holds the scalar baked per
// segment; each placement fits its own two colours to it.
export interface SprayTile { x: number; y: number; w: number; h: number; half: number; y0: number; y1: number; gain: number; ramp: Float32Array; mean: number; firm: Float32Array }

// The finest level of a spray holds a distance field, so twigs stay
// crisp when magnified: r = .5 + (radius - distance) / FIELD, with the
// radius held at FIELD_MIN texels or more, and g = the true radius
// over that. Coarser levels hold coverage and ramp as usual.
export const FIELD = 3, FIELD_MIN = .9;

export interface Atlas { width: number; height: number; colour: Level[]; plants: Tile[][]; ramps: Ramp[]; sprays: (SprayTile | null)[] }

// Fit a line through weighted colours. Returns its ends.
export function fitRamp(col: ArrayLike<number>, wt: ArrayLike<number>, n: number, stride = 3, off = 0): Ramp {
  let W = 0, mr = 0, mg = 0, mb = 0;
  for (let i = 0; i < n; i++) { const o = i * stride + off, w = wt[i]; W += w; mr += col[o] * w; mg += col[o + 1] * w; mb += col[o + 2] * w; }
  if (W <= 0) return { a: [.1, .1, .1], b: [.1, .1, .1] };
  mr /= W; mg /= W; mb /= W;
  let rr = 0, rg = 0, rb = 0, gg = 0, gb = 0, bb = 0;
  for (let i = 0; i < n; i++) {
    const o = i * stride + off, w = wt[i], r = col[o] - mr, g = col[o + 1] - mg, b = col[o + 2] - mb;
    rr += w * r * r; rg += w * r * g; rb += w * r * b; gg += w * g * g; gb += w * g * b; bb += w * b * b;
  }
  let x = .6, y = .5, z = .4;
  if (rr < bb * .5) { x = .2; y = .4; z = .9; }
  for (let i = 0; i < 12; i++) {
    const X = rr * x + rg * y + rb * z, Y = rg * x + gg * y + gb * z, Z = rb * x + gb * y + bb * z, l = Math.hypot(X, Y, Z);
    if (l < 1e-12) return { a: [mr, mg, mb], b: [mr, mg, mb] };
    x = X / l; y = Y / l; z = Z / l;
  }
  const sd = Math.sqrt(Math.max(0, (x * (rr * x + rg * y + rb * z) + y * (rg * x + gg * y + gb * z) + z * (rb * x + gb * y + bb * z)) / W));
  // Keep both ends inside the gamut.
  let lo = 2.2 * sd, hi = 2.2 * sd;
  const m = [mr, mg, mb], d = [x, y, z];
  for (let c = 0; c < 3; c++) {
    if (Math.abs(d[c]) < 1e-6) continue;
    const up = d[c] > 0 ? (1 - m[c]) / d[c] : -m[c] / d[c], dn = d[c] > 0 ? m[c] / d[c] : (m[c] - 1) / d[c];
    hi = Math.min(hi, Math.max(0, up)); lo = Math.min(lo, Math.max(0, dn));
  }
  return { a: m.map((v, c) => v - d[c] * lo), b: m.map((v, c) => v + d[c] * hi) };
}
export function onRamp(R: Ramp, r: number, g: number, b: number) {
  const x = R.b[0] - R.a[0], y = R.b[1] - R.a[1], z = R.b[2] - R.a[2], l = x * x + y * y + z * z;
  if (l < 1e-12) return .5;
  const t = ((r - R.a[0]) * x + (g - R.a[1]) * y + (b - R.a[2]) * z) / l;
  return t < 0 ? 0 : t > 1 ? 1 : t;
}

// Least-squares ends for colours laid along a given scalar.
export function fitEnds(t: ArrayLike<number>, col: ArrayLike<number>, wt: ArrayLike<number>, n: number): Ramp {
  let W = 0, mt = 0; const m = [0, 0, 0], s = [0, 0, 0];
  for (let i = 0; i < n; i++) { const w = wt[i]; W += w; mt += t[i] * w; for (let c = 0; c < 3; c++) m[c] += col[3 * i + c] * w; }
  if (W <= 0) return { a: [.1, .1, .1], b: [.1, .1, .1] };
  mt /= W; for (let c = 0; c < 3; c++) m[c] /= W;
  let v = 0;
  for (let i = 0; i < n; i++) { const w = wt[i], d = t[i] - mt; v += w * d * d; for (let c = 0; c < 3; c++) s[c] += w * d * (col[3 * i + c] - m[c]); }
  const k = v > 1e-9 * W ? 1 / (v + 1e-4 * W) : 0;
  const end = (q: number) => m.map((c, i) => Math.max(0, Math.min(1, c + s[i] * k * (q - mt))));
  return { a: end(0), b: end(1) };
}

// stem: 0, x0 y0 z0 x1 y1 z1 r0 r1 t R G B - leaf trans - tr4
// card: 1, x y z ax ay az sx sy sz R G B t leaf trans sprite tr4
// [21] holds the half width of a slender blade.
const E = 22, CH = 2;

function elements(sk: Skeleton, tr: BushTransfer, modules: BushModule[]) {
  const parts = sk.look.parts;
  let n = sk.allLeaves.length;
  for (const st of sk.allStems) n += st.pts.length / 4 - 1;
  for (const sp of sk.sprays) n += modules[sp.module].seg.length / SEG;
  const el = new Float32Array(n * E), wt = new Float32Array(n), t4 = [0, 0, 0, 1], c3 = [0, 0, 0];
  let m = 0;
  const contrast = .75 + .1 * sk.leafiness;
  // Fine variation in openness, which the coarse vertex grid misses.
  const open = (p: number[]) => { tr.sample(p[0], p[1], p[2], t4, 0); return Math.min(1, Math.max(0, t4[3] + .5 * t4[1])); };
  let meanO = 0, sumO = 0;
  for (const f of [...sk.allStems, ...sk.sprays, ...sk.allLeaves]) { meanO += open(f.mid) * f.area; sumO += f.area; }
  meanO = sumO > 0 ? meanO / sumO : .5;
  const shade = (p: number[]) => Math.min(1.35, Math.max(.6, 1 + (open(p) - meanO) * contrast));
  const tail = (o: number, col: number[], part: number, g: number, w: number) => {
    el[o + 17] = t4[0]; el[o + 18] = t4[1]; el[o + 19] = t4[2]; el[o + 20] = t4[3];
    el[o + 10] = col[0] * g; el[o + 11] = col[1] * g; el[o + 12] = col[2] * g;
    el[o + 14] = LEAFY[part] ?? 0; el[o + 15] = parts[part].transmission;
    wt[o / E] = w + 1e-9;
  };
  for (const st of sk.allStems) {
    const p = st.pts, g = shade(st.mid);
    for (let i = 0; i + 7 < p.length; i += 4) {
      const o = m++ * E;
      el[o + 1] = p[i]; el[o + 2] = p[i + 1]; el[o + 3] = p[i + 2];
      el[o + 4] = p[i + 4]; el[o + 5] = p[i + 5]; el[o + 6] = p[i + 6];
      el[o + 7] = p[i + 3]; el[o + 8] = p[i + 7];
      tail(o, st.col, st.part, g, Math.sqrt((p[i + 4] - p[i]) ** 2 + (p[i + 5] - p[i + 1]) ** 2 + (p[i + 6] - p[i + 2]) ** 2) * (p[i + 3] + p[i + 7]));
    }
  }
  const s = sk.plant.seg;
  // In a large library every other fine twig stands in for its
  // neighbour, which keeps the bake short.
  let many = 0;
  for (const sp of sk.sprays) many += modules[sp.module].seg.length / SEG;
  const stride = many > 4000 ? 2 : 1;
  let nth = 0;
  for (const sp of sk.sprays) {
    const g = shade(sp.mid), end = sp.o + modules[sp.module].seg.length, pm = parts[sp.part], firm = firmness(modules[sp.module]);
    const bold = boldness(modules[sp.module]);
    for (let q = sp.o; q < end; q += SEG) {
      const f = firm[(q - sp.o) / SEG] * bold[(q - sp.o) / SEG];
      if (f <= 0) continue;
      const fine = stride > 1 && f <= 1.05 && s[q + S.order] >= 3;
      if (fine && (nth++ & 1)) continue;
      const k = f * (fine ? stride : 1), o = m++ * E;
      for (let i = 0; i < 6; i++) el[o + 1 + i] = s[q + i];
      el[o + 7] = s[q + 6] * k; el[o + 8] = s[q + 7] * k;
      colourOf(pm, s[q + S.hue], s[q + S.tone], c3);
      tail(o, c3, sp.part, g, segArea(s, q) * k);
    }
  }
  const c = sk.plant.cards;
  for (const l of sk.allLeaves) {
    const o = m++ * E;
    el[o] = 1;
    for (let i = 0; i < 9; i++) el[o + 1 + i] = c[l.o + i];
    tail(o, l.col, l.part, shade(l.mid), l.area);
    el[o + 16] = l.sprite;
    // Blades a texel wide are drawn as strokes; sampling their
    // sprite would break them into dashes.
    if (l.len / (2 * l.width) > 6) el[o + 21] = .74 * l.area / .6 / l.len / 2;
  }
  const ramp = fitRamp(el, wt, m, E, 10);
  for (let i = 0; i < m; i++) {
    const o = i * E, t = onRamp(ramp, el[o + 10], el[o + 11], el[o + 12]);
    // What the ramp misses is returned per vertex.
    for (let q = 0; q < 3; q++) el[o + 10 + q] -= ramp.a[q] + (ramp.b[q] - ramp.a[q]) * t;
    el[o + (el[o] === 0 ? 9 : 13)] = t;
  }
  return { el: el.subarray(0, m * E), ramp };
}

class Canvas {
  w = 0; h = 0; buf: Float32Array = new Float32Array(0);
  T = 0; dT = 0; added = 0;
  reset(w: number, h: number) {
    this.w = w; this.h = h;
    if (this.buf.length < w * h * CH) this.buf = new Float32Array(w * h * CH);
    else this.buf.fill(0, 0, w * h * CH);
  }
  over(b: number, a: number) {
    const f = this.buf, k = 1 - a;
    this.added += a;
    f[b] = f[b] * k + a;
    f[b + 1] = f[b + 1] * k + this.T * a;
  }
  line(x0: number, y0: number, x1: number, y1: number, r0: number, r1: number) {
    const w = this.w, h = this.h, f = this.buf, T = this.T;
    const ex = x1 - x0, ey = y1 - y0, len = Math.sqrt(ex * ex + ey * ey);
    const rmax = r0 > r1 ? r0 : r1;
    if (rmax < .7) {
      const steps = Math.max(1, Math.ceil(len * .8)), per = 2 * Math.max(len, .5) / steps, row = CH * w;
      let added = 0;
      for (let q = 0; q < steps; q++) {
        const t = (q + .5) / steps, x = x0 + ex * t - .5, y = y0 + ey * t - .5;
        const fi = Math.floor(x), fj = Math.floor(y);
        if (fi < 0 || fj < 0 || fi >= w - 1 || fj >= h - 1) continue;
        // Lean toward the nearer texel so fine twigs stay lines.
        let u = x - fi, v = y - fj;
        u = u + (u * u * (3 - 2 * u) - u) * .8; v = v + (v * v * (3 - 2 * v) - v) * .8;
        const area = (r0 + (r1 - r0) * t) * per;
        added += area;
        let b = CH * (fj * w + fi), a = Math.min(1, area * (1 - u) * (1 - v));
        f[b] += (1 - f[b]) * a; f[b + 1] += (T - f[b + 1]) * a;
        b += CH; a = Math.min(1, area * u * (1 - v));
        f[b] += (1 - f[b]) * a; f[b + 1] += (T - f[b + 1]) * a;
        b += row; a = Math.min(1, area * u * v);
        f[b] += (1 - f[b]) * a; f[b + 1] += (T - f[b + 1]) * a;
        b -= CH; a = Math.min(1, area * (1 - u) * v);
        f[b] += (1 - f[b]) * a; f[b + 1] += (T - f[b + 1]) * a;
      }
      this.added += added;
      return;
    }
    // Walk along the major axis so long limbs touch few texels.
    const rm = rmax + 1, inv = 1 / Math.max(1e-6, len * len);
    const flat = Math.abs(ex) > Math.abs(ey);
    const A0 = flat ? x0 : y0, A1 = flat ? x1 : y1, B0 = flat ? y0 : x0, eA = flat ? ex : ey, eB = flat ? ey : ex;
    const NA = flat ? w : h, NB = flat ? h : w;
    const a0 = Math.max(0, Math.floor(Math.min(A0, A1) - rm)), a1 = Math.min(NA - 1, Math.ceil(Math.max(A0, A1) + rm));
    const slope = Math.abs(eA) > 1e-6 ? eB / eA : 0, reach = rm * Math.sqrt(1 + slope * slope) + .5;
    for (let ia = a0; ia <= a1; ia++) {
      const da = Math.min(Math.max(A0, A1), Math.max(Math.min(A0, A1), ia + .5)) - A0, cb = B0 + da * slope;
      const b0 = Math.max(0, Math.floor(cb - reach)), b1 = Math.min(NB - 1, Math.ceil(cb + reach));
      for (let ib = b0; ib <= b1; ib++) {
        const i = flat ? ia : ib, j = flat ? ib : ia;
        const qx = i + .5 - x0, qy = j + .5 - y0;
        let t = (qx * ex + qy * ey) * inv; t = t < 0 ? 0 : t > 1 ? 1 : t;
        const ox = qx - ex * t, oy = qy - ey * t, d2 = ox * ox + oy * oy, rad = r0 + (r1 - r0) * t;
        if (d2 > (rad + .5) * (rad + .5)) continue;
        let a = rad + .5 - Math.sqrt(d2);
        if (a <= 0) continue;
        a = (a > 1 ? 1 : a) * (rad < .5 ? rad * 2 : 1);
        // Overlapping caps must not thicken joints.
        const b = CH * (j * w + i), had = f[b];
        if ((t === 0 || t === 1) && had > 0) a = had >= a ? 0 : (a - had) / (1 - had);
        if (a > 0) this.over(b, a);
      }
    }
  }
  card(look: Look, sprite: number, x: number, y: number, ax: number, ay: number, sx: number, sy: number, sw: number) {
    const w = this.w, h = this.h;
    const sp = sprite >= 0 ? look.sprites[sprite] : null;
    const al = Math.sqrt(ax * ax + ay * ay);
    let det = sx * ay - sy * ax;
    // Sprays and blades have thickness, so edge-on cards keep some width.
    const least = .4 * sw;
    if (al > 1e-3 && Math.abs(det) / al < least) {
      const k = (det < 0 ? -least : least) / al;
      sx = ay * k; sy = -ax * k; det = sx * ay - sy * ax;
    }
    const size = Math.abs(det);
    if (size < 1e-4) return;
    if (size < 2.5) {
      const i = Math.floor(x + ax / 2), j = Math.floor(y + ay / 2);
      if (i >= 0 && j >= 0 && i < w && j < h) this.over(CH * (j * w + i), Math.min(1, 2 * size * (sp ? sp.fill : .6)));
      return;
    }
    const ex = Math.abs(sx), ey = Math.abs(sy);
    const i0 = Math.max(0, Math.floor(Math.min(x, x + ax) - ex)), i1 = Math.min(w - 1, Math.ceil(Math.max(x, x + ax) + ex));
    const j0 = Math.max(0, Math.floor(Math.min(y, y + ay) - ey)), j1 = Math.min(h - 1, Math.ceil(Math.max(y, y + ay) + ey));
    const inv = 1 / det, T = this.T, dT = this.dT;
    const N = sp ? sp.n : 0, sm = sp ? sp.small : null;
    for (let j = j0; j <= j1; j++) {
      const qy = j + .5 - y;
      for (let i = i0; i <= i1; i++) {
        const qx = i + .5 - x;
        const u = (qx * ay - qy * ax) * inv;
        if (u <= -1 || u >= 1) continue;
        const v = (sx * qy - sy * qx) * inv;
        if (v <= 0 || v >= 1) continue;
        if (sm) {
          const q = 4 * (((v * N) | 0) * N + (((u * .5 + .5) * N) | 0)), a = sm[q + 3];
          if (a < .03) continue;
          const tt = T + dT * (sm[q + 1] - 1); this.T = tt < 0 ? 0 : tt > 1 ? 1 : tt;
          this.over(CH * (j * w + i), a);
        } else if (u * u < 4 * v * (1 - v)) this.over(CH * (j * w + i), 1);
      }
    }
    this.T = T;
  }
}

export function viewFace(i: number, n: number) {
  const a = i / n * Math.PI * 2;
  return [Math.sin(a), 0, Math.cos(a)];
}

// Gather a mip's coverage onto its fuller texels, keeping the total,
// so minified twigs stay strokes with gaps between them.
function gather(f: Float32Array, n: number, keep: number, soft = false) {
  let before = 0, after = 0;
  for (let i = 0; i < n * CH; i += CH) { const a = f[i]; if (a <= 0) continue; before += a; after += soft ? a * Math.sqrt(a) : a * a; }
  if (after <= 0) return;
  const want = before * keep;
  let k = want / after;
  for (let pass = 0; pass < 4; pass++) {
    let got = 0;
    for (let i = 0; i < n * CH; i += CH) { const a = f[i]; if (a > 0) got += Math.min(1, (soft ? a * Math.sqrt(a) : a * a) * k); }
    k *= want / Math.max(got, 1e-9);
  }
  for (let i = 0; i < n * CH; i += CH) {
    const a = f[i];
    if (a <= 0) continue;
    const b = Math.min(1, (soft ? a * Math.sqrt(a) : a * a) * k);
    f[i + 1] *= b / a; f[i] = b;
  }
}

function bushy(sk: Skeleton, modules: BushModule[]) {
  let b = 0;
  for (const sp of sk.sprays) b += twigsOf(modules[sp.module]).crowd / sk.sprays.length;
  return b;
}

const firmed = new WeakMap<BushModule, Float32Array>();
const rnd = (n: number) => { const v = Math.sin(n * 12.9898 + 78.233) * 43758.5453; return v - Math.floor(v); };
// Thickness factor per segment of a module. Sprays move coverage from
// their finest twigs to the shoots that carry them, which keeps
// sub-pixel twigs from blending into fog. Sprays that were grown
// open keep every twig.
function firmness(m: BushModule) {
  const had = firmed.get(m);
  if (had) return had;
  const s = m.seg, n = s.length / SEG, out = new Float32Array(n).fill(1);
  firmed.set(m, out);
  const { twigs, crowd } = twigsOf(m);
  if (crowd <= 0) return out;
  let total = 0;
  for (const t of twigs) total += t.area;
  const order = twigs.map((_, i) => i).sort((a, b) => twigs[b].r * Math.sqrt(twigs[b].area) - twigs[a].r * Math.sqrt(twigs[a].area));
  let acc = 0, sum = 0;
  for (const i of order) {
    const t = twigs[i], q = (acc + t.area / 2) / total; acc += t.area;
    let f: number;
    if (q < .3) f = 1 + .8 * crowd;
    else if (q < .5) f = 1 + .3 * crowd;
    else f = rnd(i * 3.1 + n) < .6 * crowd ? 0 : 1;
    out.fill(f, t.from, t.to); sum += f * t.area;
  }
  const k = Math.min(1.25, Math.max(.75, (1 - .15 * crowd) * total / Math.max(sum, 1e-9)));
  for (let i = 0; i < n; i++) out[i] *= k;
  return out;
}

const bolded = new WeakMap<BushModule, Float32Array>();
// In a whole-plant photograph texels are several twigs wide. Moving
// part of each spray's area onto its leading shoots, the same ones
// in every view, keeps those shoots opaque.
function boldness(m: BushModule) {
  const had = bolded.get(m);
  if (had) return had;
  const firm = firmness(m), { twigs } = twigsOf(m), out = new Float32Array(firm.length).fill(1);
  bolded.set(m, out);
  const live = twigs.filter(t => firm[t.from] > 0).sort((a, b) => b.r * Math.sqrt(b.area) - a.r * Math.sqrt(a.area));
  let total = 0;
  for (const t of live) total += t.area * firm[t.from];
  let acc = 0, sum = 0;
  for (const t of live) {
    const a = t.area * firm[t.from], q = (acc + a / 2) / total; acc += a;
    const f = q < .4 ? 1.7 : q < .6 ? 1 : .45;
    out.fill(f, t.from, t.to); sum += f * a;
  }
  const k = total / Math.max(sum, 1e-12);
  for (let i = 0; i < out.length; i++) out[i] *= k;
  return out;
}

function halve(f: Float32Array, w: number, h: number, g: Float32Array) {
  const W = w >> 1, H = h >> 1, row = w * CH;
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    const k = (2 * j * w + 2 * i) * CH, o = (j * W + i) * CH;
    g[o] = .25 * (f[k] + f[k + CH] + f[k + row] + f[k + row + CH]);
    g[o + 1] = .25 * (f[k + 1] + f[k + CH + 1] + f[k + row + 1] + f[k + row + CH + 1]);
  }
}

const ROWS = BANDS + 1, COLS = 5, ACC = 12; // tr4, weight, depth, leaf, trans, residual rgb, level share

function draw(cv: Canvas, t: Tile, el: Float32Array, look: Look, tr: BushTransfer, ramp: Ramp, dT: number, front: number) {
  const { w, h, k, tilt } = t, rx = t.right[0], rz = t.right[2], fx = t.face[0], fz = t.face[2];
  cv.reset(w, h);
  cv.dT = t.body ? dT * 1.5 : dT;
  const n = el.length / E, depth = new Float32Array(n);
  let dmin = 1e9, dmax = -1e9;
  for (let i = 0; i < n; i++) {
    const e = i * E;
    let d = el[e + 1] * fx + el[e + 3] * fz;
    // Seen from above, the upper sprays of a mat cover the lower.
    if (t.body) d += 2. * el[e + 2];
    depth[i] = d; if (d < dmin) dmin = d; if (d > dmax) dmax = d;
  }
  if (!n) dmin = dmax = 0;
  const NB = 128, span = Math.max(1e-3, dmax - dmin), cnt = new Int32Array(NB + 1), sorted = new Int32Array(n);
  const slot = (d: number) => Math.min(NB - 1, ((d - dmin) / span * NB) | 0);
  for (let i = 0; i < n; i++) cnt[slot(depth[i]) + 1]++;
  for (let b = 0; b < NB; b++) cnt[b + 1] += cnt[b];
  for (let i = 0; i < n; i++) sorted[cnt[slot(depth[i])]++] = i;
  const ox = t.x0, oy = t.y0;
  // Dominant stem direction and what is seen around each lattice point.
  const axis = new Float32Array(ROWS * COLS * 3), seen = new Float64Array(ROWS * COLS * ACC), all = new Float64Array(ACC);
  const tsum = new Float64Array(ROWS * COLS);
  const kx = (COLS - 1) / w, ky = BANDS / h;
  cv.added = 0;
  for (let q = 0; q < n; q++) {
    const i = sorted[q], e = i * E;
    let X = (el[e + 1] * rx + el[e + 3] * rz - ox) * k, Y = (el[e + 2] - tilt * (el[e + 1] * fx + el[e + 3] * fz) - oy) * k;
    let dx = el[e + 4], dy = el[e + 5], dz = el[e + 6];
    if (el[e] === 0) {
      cv.T = el[e + 9];
      const X1 = (el[e + 4] * rx + el[e + 6] * rz - ox) * k, Y1 = (el[e + 5] - tilt * (el[e + 4] * fx + el[e + 6] * fz) - oy) * k;
      cv.line(X, Y, X1, Y1, el[e + 7] * k, el[e + 8] * k);
      X = (X + X1) * .5; Y = (Y + Y1) * .5;
      dx -= el[e + 1]; dy -= el[e + 2]; dz -= el[e + 3];
    } else if (el[e + 21] > 0) {
      cv.T = el[e + 13];
      const ax = (dx * rx + dz * rz) * k, ay = (dy - tilt * (dx * fx + dz * fz)) * k, r = el[e + 21] * k;
      cv.line(X, Y, X + ax * .5, Y + ay * .5, r * 1.15, r * 1.1);
      cv.line(X + ax * .5, Y + ay * .5, X + ax, Y + ay, r * 1.1, r * .3);
      X += ax * .5; Y += ay * .5;
    } else {
      cv.T = el[e + 13];
      const ax = (el[e + 4] * rx + el[e + 6] * rz) * k, ay = (el[e + 5] - tilt * (el[e + 4] * fx + el[e + 6] * fz)) * k;
      cv.card(look, el[e + 16], X, Y, ax, ay, (el[e + 7] * rx + el[e + 9] * rz) * k, (el[e + 8] - tilt * (el[e + 7] * fx + el[e + 9] * fz)) * k,
        Math.sqrt(el[e + 7] ** 2 + el[e + 8] ** 2 + el[e + 9] ** 2) * k);
      X += ax * .5; Y += ay * .5;
    }
    const wgt = cv.added; cv.added = 0;
    if (wgt <= 0) continue;
    const ci = Math.max(0, Math.min(COLS - 1, Math.round(X * kx))), ri = Math.max(0, Math.min(ROWS - 1, Math.round(Y * ky)));
    const cell = ri * COLS + ci, a = ACC * cell;
    // Later, nearer elements count for more.
    const ww = wgt * (1 + front * (depth[i] - dmin) / span);
    for (let c = 0; c < 4; c++) { const v = el[e + 17 + c] * ww; seen[a + c] += v; all[c] += v; }
    seen[a + 4] += ww; all[4] += ww;
    seen[a + 5] += depth[i] * ww;
    seen[a + 6] += el[e + 14] * ww; all[6] += el[e + 14] * ww;
    seen[a + 7] += el[e + 15] * ww; all[7] += el[e + 15] * ww;
    for (let c = 0; c < 3; c++) { const v = el[e + 10 + c] * ww; seen[a + 8 + c] += v; all[8 + c] += v; }
    tsum[cell] += cv.T * ww;
    const dl = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (dl > 1e-6) {
      const sg = (dy < 0 ? -1 : 1) * ww / dl, b = 3 * cell;
      axis[b] += dx * sg; axis[b + 1] += dy * sg; axis[b + 2] += dz * sg;
      // Share of this element that lies level enough to hold snow.
      const lv = Math.min(1, Math.max(0, (1 - Math.abs(dy) / dl - .25) / .5)), v = lv * lv * (3 - 2 * lv) * ww;
      seen[a + 11] += v; all[11] += v;
    }
  }

  const f = cv.buf, L = new Int32Array(h).fill(w), R = new Int32Array(h).fill(-1);
  let sum = 0;
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const a = f[CH * (j * w + i)];
    if (a <= 0) continue;
    sum += a;
    if (a > .03) { if (i < L[j]) L[j] = i; R[j] = i + 1; }
  }
  t.cover = sum / (w * h);
  const inv = 1 / Math.max(all[4], 1e-9);

  // Lattice of depth, light and surface mix.
  const t4 = [0, 0, 0, 1], bh = h / BANDS, lat: number[][] = [];
  const whole = [0, 0, 0];
  for (let i = 0; i < axis.length; i++) whole[i % 3] += axis[i];
  const wl = Math.hypot(whole[0], whole[1], whole[2]) || 1;
  const pw = all[4] * .01 + 1e-6;
  for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) {
    const v = r / BANDS;
    let ax = whole[0] / wl * .5, az = whole[2] / wl * .5;
    let lx = 0, ly = 0, lz = 0, tm = 0;
    const acc = new Array<number>(ACC).fill(0);
    for (let rr = Math.max(0, r - 1); rr <= Math.min(ROWS - 1, r + 1); rr++) for (let cc = Math.max(0, c - 1); cc <= Math.min(COLS - 1, c + 1); cc++) {
      const cell = rr * COLS + cc, a = 3 * cell; lx += axis[a]; ly += axis[a + 1]; lz += axis[a + 2];
      const kw = (rr === r ? 1 : .3) * (cc === c ? 1 : .4);
      for (let q = 0; q < ACC; q++) acc[q] += seen[ACC * cell + q] * kw;
      tm += tsum[cell] * kw;
    }
    const W = acc[4] + pw, get = (q: number) => (acc[q] + all[q] * inv * pw) / W;
    if (all[4] > 0) for (let q = 0; q < 4; q++) t4[q] = get(q);
    // On a mat a few vertices would spread one lit side into a smear.
    if (all[4] > 0 && t.body) for (let q = 0; q < 4; q++) t4[q] += (all[q] * inv - t4[q]) * .6;
    else tr.sample(0, t.y0 + v * (t.y1 - t.y0), 0, t4, 0);
    let d = acc[5] / W;
    // A mat's lower edge is its near rim and its upper edge the far
    // one, so its bands lie on one leaning sheet.
    if (t.body) d = (t.body[3] - (t.y0 + v * (t.y1 - t.y0))) / (t.body[2] + tilt);
    const leaf = get(6), trans = get(7);
    tm = (tm + .5 * pw) / W;
    const gain = [0, 1, 2].map(q => {
      const base = Math.max(.01, ramp.a[q] + (ramp.b[q] - ramp.a[q]) * tm);
      return Math.min(1.6, Math.max(.6, 1 + get(8 + q) / base));
    });
    const ll = Math.hypot(lx, ly, lz);
    if (ll > 1e-9) { ax += lx / ll; az += lz / ll; }
    // Averaged directions all point up. Keep their heading but give
    // the one axis the steepness that stands for the mix.
    const share = Math.min(1, Math.max(0, get(11)));
    const up = 1 - (.25 + .5 * (.5 - Math.sin(Math.asin(1 - 2 * share) / 3)));
    let hl = Math.hypot(ax, az);
    if (hl < 1e-4) { ax = rx; az = rz; hl = 1; }
    const hz = Math.sqrt(Math.max(0, 1 - up * up)) / hl;
    lat.push([d, t4[0], t4[1], t4[2], t4[3], leaf, trans, ax * hz, up, az * hz, ...gain]);
  }

  for (let b = 0; b < BANDS; b++) {
    const j0 = Math.max(0, Math.floor(b * bh) - 1), j1 = Math.min(h, Math.ceil((b + 1) * bh) + 1);
    let l0 = w, r0 = -1, l1 = w, r1 = -1, lo = w, hi = -1;
    for (let j = j0; j < j1; j++) if (R[j] >= 0) {
      const s = (j + .5) / bh - b;
      lo = Math.min(lo, L[j]); hi = Math.max(hi, R[j]);
      if (s < .35) { l0 = Math.min(l0, L[j]); r0 = Math.max(r0, R[j]); }
      if (s > .65) { l1 = Math.min(l1, L[j]); r1 = Math.max(r1, R[j]); }
    }
    if (hi < 0) { l0 = r0 = l1 = r1 = w / 2; }
    else {
      if (r0 < 0) l0 = r0 = (lo + hi) / 2;
      if (r1 < 0) l1 = r1 = (lo + hi) / 2;
      for (let pass = 0; pass < 2; pass++) for (let j = j0; j < j1; j++) if (R[j] >= 0) {
        const s = Math.min(1, Math.max(0, (j + .5) / bh - b));
        const dl = l0 + (l1 - l0) * s - L[j], dr = R[j] - (r0 + (r1 - r0) * s), q = 1 / ((1 - s) ** 2 + s * s);
        if (dl > 0) { l0 -= dl * (1 - s) * q; l1 -= dl * s * q; }
        if (dr > 0) { r0 += dr * (1 - s) * q; r1 += dr * s * q; }
      }
      l0 -= 2; l1 -= 2; r0 += 2; r1 += 2;
    }
    const cl = (v: number) => Math.min(1, Math.max(0, v / w));
    for (let r = 0; r < 2; r++) for (let c = 0; c < ACROSS; c++) {
      const a0 = cl(r ? l1 : l0), a1 = cl(r ? r1 : r0), u = a0 + (a1 - a0) * c / (ACROSS - 1);
      // Interpolating one lattice keeps neighbouring bands joined.
      const x = u * (COLS - 1), i = Math.min(COLS - 2, Math.floor(x)), fr = x - i;
      const A = lat[(b + r) * COLS + i], B = lat[(b + r) * COLS + i + 1];
      t.grid.push([u, (b + r) / BANDS, ...A.map((v, q) => v + (B[q] - v) * fr)]);
    }
  }
}

// Write one tile and its mips. Empty texels take the ramp position of
// the coarser level above them.
function store(cv: Canvas, tx: number, ty: number, w: number, h: number, colour: Level[], chain: Float32Array[], fill: Float32Array[], firm = 0, crisp = false) {
  chain[0] = cv.buf;
  for (let l = 1; l < LEVELS; l++) halve(chain[l - 1], w >> (l - 1), h >> (l - 1), chain[l]);
  if (crisp) gather(chain[0], w * h, 1, true);
  if (firm > 0) for (let l = 1; l < LEVELS; l++) gather(chain[l], (w * h) >> (2 * l), firm);
  const top = chain[LEVELS - 1];
  let ma = 0, mt = 0;
  for (let i = 0; i < (w * h >> (2 * (LEVELS - 1))) * CH; i += CH) { ma += top[i]; mt += top[i + 1]; }
  const root = ma > 0 ? mt / ma : .5;
  for (let l = LEVELS - 1; l >= 0; l--) {
    const W = w >> l, H = h >> l, f = chain[l], out = fill[l], up = l < LEVELS - 1 ? fill[l + 1] : null, uw = W >> 1;
    const C = colour[l], cx = tx >> l, cy = ty >> l, D = C.data;
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
      const o = (j * W + i) * CH, a = f[o], q = 2 * ((cy + j) * C.width + cx + i);
      const t = a > 1e-3 ? f[o + 1] / a : up ? up[(j >> 1) * uw + (i >> 1)] : root;
      if (l > 0) out[j * W + i] = t;
      D[q] = a >= 1 ? 255 : (a * 255 + .5) | 0;
      D[q + 1] = t >= 1 ? 255 : t <= 0 ? 0 : (t * 255 + .5) | 0;
    }
  }
  return root;
}

// Look across the module's widest spread.
export function sprayAxis(s: Float32Array) {
  let xx = 0, zz = 0, xz = 0;
  for (let o = 0; o < s.length; o += SEG) { xx += s[o + 3] ** 2; zz += s[o + 5] ** 2; xz += s[o + 3] * s[o + 5]; }
  const a = .5 * Math.atan2(2 * xz, xx - zz) + .5;
  return [Math.cos(a), Math.sin(a)];
}

function segArea(s: Float32Array, o: number) { return Math.sqrt((s[o + 3] - s[o]) ** 2 + (s[o + 4] - s[o + 1]) ** 2 + (s[o + 5] - s[o + 2]) ** 2) * (s[o + 6] + s[o + 7]) + 1e-10; }

// Where each segment of a module sits on its colour ramp.
function sprayRamp(s: Float32Array, pm: PartMaterial) {
  const n = s.length / SEG, col = new Float32Array(3 * n), wt = new Float32Array(n), t = new Float32Array(n);
  for (let i = 0; i < n; i++) { colourOf(pm, s[i * SEG + S.hue], s[i * SEG + S.tone], col, 3 * i); wt[i] = segArea(s, i * SEG); }
  const R = fitRamp(col, wt, n);
  let lo = 1, hi = 0;
  for (let i = 0; i < n; i++) { t[i] = onRamp(R, col[3 * i], col[3 * i + 1], col[3 * i + 2]); lo = Math.min(lo, t[i]); hi = Math.max(hi, t[i]); }
  for (let i = 0; i < n; i++) t[i] = hi - lo > 1e-3 ? (t[i] - lo) / (hi - lo) : .5;
  return t;
}

let scratch = { t: new Float32Array(64), col: new Float32Array(192), wt: new Float32Array(64) };
// The two colours that reproduce one placement's own hue and tone.
export function sprayEnds(t: SprayTile, s: Float32Array, o: number, pm: PartMaterial): Ramp {
  const n = t.ramp.length, step = Math.max(1, Math.floor(n / 16)), k = Math.ceil(n / step);
  if (scratch.t.length < k) scratch = { t: new Float32Array(k * 2), col: new Float32Array(6 * k), wt: new Float32Array(k * 2) };
  const { t: tt, col, wt } = scratch;
  for (let i = 0; i < k; i++) { const q = o + i * step * SEG; colourOf(pm, s[q + S.hue], s[q + S.tone], col, 3 * i); wt[i] = segArea(s, q); tt[i] = t.ramp[i * step]; }
  return fitEnds(tt, col, wt, k);
}

function drawSpray(cv: Canvas, t: SprayTile, m: BushModule) {
  const s = m.seg, k = t.h / (t.y1 - t.y0), [cx, cz] = sprayAxis(s);
  cv.reset(t.w, t.h);
  for (let o = 0; o < s.length; o += SEG) {
    const g = t.gain * t.firm[o / SEG] * k;
    if (g <= 0) continue;
    cv.T = t.ramp[o / SEG];
    const X0 = ((s[o] * cx + s[o + 2] * cz) + t.half) * k, X1 = ((s[o + 3] * cx + s[o + 5] * cz) + t.half) * k;
    cv.line(X0, (s[o + 1] - t.y0) * k, X1, (s[o + 4] - t.y0) * k, s[o + 6] * g, s[o + 7] * g);
  }
}

function sprayField(cv: Canvas, t: SprayTile, m: BushModule, out: Level) {
  const s = m.seg, k = t.h / (t.y1 - t.y0), [cx, cz] = sprayAxis(s), w = t.w, h = t.h, f = cv.buf, D = out.data;
  cv.reset(w, h);
  let sum = 0;
  let drawn = 0;
  for (let o = 0; o < s.length; o += SEG) {
    const g = t.gain * t.firm[o / SEG] * k;
    if (g <= 0) continue;
    drawn++;
    sum += Math.min(1, (s[o + 6] + s[o + 7]) * .5 * g / FIELD_MIN);
    const x0 = (s[o] * cx + s[o + 2] * cz + t.half) * k, y0 = (s[o + 1] - t.y0) * k;
    const x1 = (s[o + 3] * cx + s[o + 5] * cz + t.half) * k, y1 = (s[o + 4] - t.y0) * k;
    const r0 = s[o + 6] * g, r1 = s[o + 7] * g;
    const ex = x1 - x0, ey = y1 - y0, inv = 1 / Math.max(1e-6, ex * ex + ey * ey);
    const rm = Math.max(FIELD_MIN, r0, r1) + FIELD / 2;
    const i0 = Math.max(0, Math.floor(Math.min(x0, x1) - rm)), i1 = Math.min(w - 1, Math.ceil(Math.max(x0, x1) + rm));
    const j0 = Math.max(0, Math.floor(Math.min(y0, y1) - rm)), j1 = Math.min(h - 1, Math.ceil(Math.max(y0, y1) + rm));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const qx = i + .5 - x0, qy = j + .5 - y0;
      let u = (qx * ex + qy * ey) * inv; u = u < 0 ? 0 : u > 1 ? 1 : u;
      const ox = qx - ex * u, oy = qy - ey * u, r = r0 + (r1 - r0) * u, re = r > FIELD_MIN ? r : FIELD_MIN;
      const v = .5 + (re - Math.sqrt(ox * ox + oy * oy)) / FIELD;
      const b = CH * (j * w + i);
      if (v <= 0) continue;
      // Where twigs cross, the one that covers more wins.
      const op = r / re, had = f[b];
      if (had > 0 && Math.min(v, .75) * (.4 + f[b + 1]) >= Math.min(v, .75) * (.4 + op)) { if (v > had) f[b] = v; continue; }
      f[b] = v > had ? v : had; f[b + 1] = op;
    }
  }
  const rest = sum / Math.max(1, drawn);
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const b = CH * (j * w + i), q = 2 * ((t.y + j) * out.width + t.x + i), v = f[b];
    D[q] = v >= 1 ? 255 : (v * 255 + .5) | 0;
    D[q + 1] = ((v > 0 ? f[b + 1] : rest) * 255 + .5) | 0;
  }
}

export const SPRAY_DENSITY = 360, SPRAY_MAX = 256;

export function bakeAtlas(sks: Skeleton[], trs: BushTransfer[], look: Look, views = 6, modules: BushModule[] = []): Atlas {
  const jobs: { t: Tile; el: Float32Array; p: number; ext: number[]; density: number; dT: number; back?: Tile }[] = [];
  const ramps: Ramp[] = [];
  const plants = sks.map((sk, p) => {
    const { el, ramp } = elements(sk, trs[p], modules), n = el.length / E;
    ramps.push(ramp);
    const la = ramp.a[1], lb = ramp.b[1], dT = Math.abs(lb - la) > .005 ? (la + lb) / 2 / (lb - la) : 0;
    // Impostors take over at a distance that grows with size, so
    // density falls slowly with size.
    const span = Math.max(sk.height, sk.radius * 1.5), density = 160 / Math.pow(span / 1.8, .5);
    // An open crown shows the same outline from behind, mirrored, so
    // opposite views share one photograph.
    const shared = sk.hybrid && views % 2 === 0;
    // Low foliage is mostly seen from above.
    const low = sk.hybrid ? 0 : Math.min(1, Math.max(0, (sk.radius / sk.height - .6) / .8));
    const tilt = sk.hybrid ? 0 : .08 + .2 * low, mat = low > .5 && sk.leafiness > .5 ? 1 : 0;
    let body: number[] | undefined;
    if (mat && n) {
      // Spread of the foliage about its centre, as an ellipsoid.
      let W = 0, my = 0, sy = 0, sr = 0;
      for (let i = 0; i < n; i++) {
        const e = i * E;
        if (el[e] === 0) continue;
        const x = el[e + 1] + el[e + 4] * .5, y = el[e + 2] + el[e + 5] * .5, z = el[e + 3] + el[e + 6] * .5;
        W++; my += y; sy += y * y; sr += x * x + z * z;
      }
      if (W > 0) {
        my /= W;
        const a = 1.8 * Math.sqrt(sr / W / 2), b = 1.8 * Math.sqrt(Math.max(1e-4, sy / W - my * my));
        body = [a, b, Math.max(.15, b / a), my];
      }
    }
    const list: Tile[] = [];
    for (let v = 0; v < views; v++) {
      const face = viewFace(v, views), right = [face[2], 0, -face[0]];
      const t: Tile = { x: 0, y: 0, w: 0, h: 0, face, right, x0: 0, y0: 0, x1: 0, y1: 0, k: 1, grid: [], cover: 0, tilt, mat: body ? mat : 0, body };
      list.push(t);
      if (shared && v >= views / 2) { jobs[jobs.length - views + v].back = t; continue; }
      let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9;
      const add = (x: number, y: number, z: number, r: number) => {
        y -= tilt * (x * face[0] + z * face[2]);
        const u = x * right[0] + z * right[2];
        if (u - r < x0) x0 = u - r; if (u + r > x1) x1 = u + r; if (y - r < y0) y0 = y - r; if (y + r > y1) y1 = y + r;
      };
      for (let i = 0; i < n; i++) {
        const e = i * E;
        if (el[e] === 0) { add(el[e + 1], el[e + 2], el[e + 3], el[e + 7]); add(el[e + 4], el[e + 5], el[e + 6], el[e + 8]); }
        else {
          const r = .8 * Math.sqrt(el[e + 7] ** 2 + el[e + 8] ** 2 + el[e + 9] ** 2);
          add(el[e + 1], el[e + 2], el[e + 3], r); add(el[e + 1] + el[e + 4], el[e + 2] + el[e + 5], el[e + 3] + el[e + 6], r);
        }
      }
      if (x0 > x1) { x0 = y0 = 0; x1 = y1 = .1; }
      if (!tilt) y0 = Math.max(y0, -.1);
      jobs.push({ t, el, p, ext: [x0, y0, Math.max(x1, x0 + .1), Math.max(y1, y0 + .1)], density, dT });
    }
    return list;
  });

  // Shared sprays, baked at the mean thickness their users ask for.
  const use = modules.map(() => ({ g: 0, n: 0, k: 0, pm: null as PartMaterial | null }));
  for (const sk of sks) for (const sp of sk.sprays) { const u = use[sp.module]; u.g += sp.gain / sp.scale; u.k += sp.scale; u.n++; u.pm ??= sk.look.parts[sp.part]; }
  const busiest = Math.max(1, ...use.map(u => u.n));
  const sprays = modules.map((m, i): SprayTile | null => {
    const u = use[i];
    if (!u.n) return null;
    const s = m.seg, [cx, cz] = sprayAxis(s);
    let half = .01, y0 = 0, y1 = .05;
    for (let o = 0; o < s.length; o += SEG) for (let e = 0; e < 6; e += 3) {
      half = Math.max(half, Math.abs(s[o + e] * cx + s[o + e + 2] * cz) + s[o + 6]);
      y0 = Math.min(y0, s[o + e + 1]); y1 = Math.max(y1, s[o + e + 1]);
    }
    // Rarely used sprays make do with fewer texels.
    const q = .6 + .4 * Math.sqrt(u.n / busiest);
    const k = Math.min(SPRAY_DENSITY * u.k / u.n, SPRAY_MAX / Math.max(y1 - y0, 2 * half)) * q;
    const w = Math.max(32, Math.ceil((2 * half * k + 10) / ALIGN) * ALIGN), h = Math.max(32, Math.ceil(((y1 - y0) * k + 10) / ALIGN) * ALIGN);
    return { x: 0, y: 0, w, h, half: w / k / 2, y0: y0 - 5 / k, y1: y0 - 5 / k + h / k, gain: u.g / u.n, ramp: sprayRamp(s, u.pm!), mean: .5, firm: firmness(m) };
  });

  let area = 0, fixed = 0;
  for (const j of jobs) area += (j.ext[2] - j.ext[0]) * (j.ext[3] - j.ext[1]) * j.density ** 2;
  for (const t of sprays) if (t) fixed += t.w * t.h;
  const width = area + fixed < 2048 * 2048 * .8 ? 2048 : 4096, height = width === 2048 ? 2048 : 2560;
  let fit = Math.min(1.6, Math.sqrt(Math.max(1e5, width * height * .82 - fixed) / Math.max(1, area)));
  for (;;) {
    const boxes: { w: number; h: number; t: { x: number; y: number } }[] = [];
    for (const j of jobs) {
      const t = j.t, [x0, y0, x1, y1] = j.ext;
      const k = t.k = Math.min(j.density * fit, 640 / Math.max(x1 - x0, y1 - y0));
      t.w = Math.ceil(((x1 - x0) * k + 2 * PAD) / ALIGN) * ALIGN;
      t.h = Math.ceil(((y1 - y0) * k + 2 * PAD) / ALIGN) * ALIGN;
      t.x0 = (x0 + x1) / 2 - t.w / k / 2; t.x1 = t.x0 + t.w / k;
      t.y0 = y0 - PAD / k; t.y1 = t.y0 + t.h / k;
      boxes.push({ w: t.w, h: t.h, t });
    }
    for (const t of sprays) if (t) boxes.push({ w: t.w, h: t.h, t });
    let x = 0, y = 0, shelf = 0;
    for (const b of boxes.sort((a, b) => b.h - a.h)) {
      if (x + b.w > width) { x = 0; y += shelf; shelf = 0; }
      b.t.x = x; b.t.y = y; x += b.w; shelf = Math.max(shelf, b.h);
    }
    if (y + shelf <= height) break;
    fit *= .96;
  }
  const colour: Level[] = Array.from({ length: LEVELS }, (_, l) => ({ width: width >> l, height: height >> l, data: new Uint8Array((width >> l) * (height >> l) * 2) }));
  let most = 1 << 17;
  for (const j of jobs) most = Math.max(most, j.t.w * j.t.h);
  for (const t of sprays) if (t) most = Math.max(most, t.w * t.h);
  const chain: Float32Array[] = [], fill: Float32Array[] = [];
  for (let l = 0; l < LEVELS; l++) { chain.push(new Float32Array(l ? (most >> (2 * l)) * CH : 0)); fill.push(new Float32Array(l ? most >> (2 * l) : 0)); }
  const cv = new Canvas();
  for (const j of jobs) {
    const t = j.t;
    draw(cv, t, j.el, look, trs[j.p], ramps[j.p], j.dT, .5 + 4 * sks[j.p].leafiness);
    store(cv, t.x, t.y, t.w, t.h, colour, chain, fill, sks[j.p].hybrid ? 1 - .1 * bushy(sks[j.p], modules) : 0, sks[j.p].hybrid);
    if (j.back) {
      // Same photograph and the same points in space, seen from behind.
      Object.assign(j.back, { x: t.x, y: t.y, w: t.w, h: t.h, k: t.k, cover: t.cover, x0: t.x0, x1: t.x1, y0: t.y0, y1: t.y1,
        right: t.right, grid: t.grid.map(g => { const c = g.slice(); c[2] = -g[2]; return c; }) });
    }
  }
  sprays.forEach((t, i) => {
    if (t) { drawSpray(cv, t, modules[i]); t.mean = store(cv, t.x, t.y, t.w, t.h, colour, chain, fill, 1 - .05 * twigsOf(modules[i]).crowd); sprayField(cv, t, modules[i], colour[0]); }
  });
  return { width, height, colour, plants, ramps, sprays };
}
