import { I, type BushPlant } from "./lead-types";
import { extentOf } from "./grounding-dress";
import { clamp01, footingOf, hash2, LEE, meltOf, rng, smooth } from "./grounding-species";

// The ground each bush touches, stamped into the shared contact map.
// Texels are RGBA8: R belongs to trees and grass, G is the sky hidden
// around the root crown, B the depth of litter (or caught snow), and A
// the share of broad leaves, premultiplied by B so filtering is safe.

export interface BedMap {
  data: Uint8Array;
  size: number;   // texels per side
  step: number;   // texels per metre
}

// Farthest any bed reaches from its root, in metres.
export const BED_REACH = 3.2;

// One plant's cached stamp over a w × h block of world texels.
export interface Stamp { i0: number; j0: number; w: number; h: number; g: Uint8Array; b: Uint8Array; kind: number }

// Plant-space offset to world-aligned metres (three.js rotation about +y).
function toWorld(inst: Float32Array, o: number, x: number, z: number, out: number[]) {
  const yaw = inst[o + I.yaw], c = Math.cos(yaw), s = Math.sin(yaw), sx = inst[o + I.sx];
  x *= (inst[o + I.mirror] < 0 ? -1 : 1) * sx; z *= sx;
  out.push(x * c + z * s, -x * s + z * c);
}

export function rootsOf(inst: Float32Array, o: number, plant: BushPlant, limit = 4) {
  const src = plant.roots?.length ? plant.roots : [[0, 0, 0]];
  const out: number[] = [], n = Math.min(limit, src.length);
  for (let k = 0; k < n; k++) { const p = src[Math.floor(k * src.length / n)]; toWorld(inst, o, p[0], p[2], out); }
  return out;
}

// Lobed outline as a table over the angle.
const LOBES = 64;
const lobe = new Float32Array(LOBES + 1);

export function stampBed(step: number, inst: Float32Array, o: number, plant: BushPlant): Stamp {
  const F = footingOf(plant);
  const x = inst[o + I.x], z = inst[o + I.z], sx = inst[o + I.sx], sy = inst[o + I.sy];
  const gx = inst[o + I.gx], gz = inst[o + I.gz], slope = Math.hypot(gx, gz);
  const snow = clamp01(inst[o + I.snow]);
  const r = rng(hash2(x, z, 71));
  const ext = extentOf(plant), mid: number[] = [];
  toWorld(inst, o, ext.x, ext.z, mid);
  const ox = mid[0], oz = mid[1];
  const crown = Math.max(.25, ext.r * sx), collar = Math.max(.12, plant.collar * sx);
  const height = plant.height * sy;
  const age = plant.age ?? .5, vigor = plant.vigor ?? .6;

  // Litter gathers under the crown, slides downhill and drifts downwind.
  const steep = smooth(slope, .08, .6);
  const dx = slope > 1e-3 ? -gx / slope : 0, dz = slope > 1e-3 ? -gz / slope : 0;
  let fx = dx * steep * 1.4 + LEE[0] * .45, fz = dz * steep * 1.4 + LEE[1] * .45;
  const fl = Math.hypot(fx, fz) || 1; fx /= fl; fz /= fl;
  const reach = Math.min(BED_REACH * .6, Math.max(.6, (crown * F.spread * .9 + .2) * (.9 + .25 * r())));
  const tail = 1.2 + .4 * steep, head = 1 - .2 * steep;
  const shift = reach * (.12 + .22 * steep);
  const depth = clamp01(F.litter * (.75 + .4 * age) * (.85 + .3 * vigor) * (.85 + .3 * r()));
  const fill = clamp01(F.trap * (.7 + .4 * vigor));
  const amount = 255 * (depth + (fill - depth) * snow);
  const kind = clamp01(F.broad + (r() - .5) * .2);

  const p1 = r() * 6.283, p2 = r() * 6.283, p3 = r() * 6.283;
  const a1 = .12 + .12 * r(), a2 = .08 + .1 * r(), a3 = .05 + .06 * r();
  for (let k = 0; k < LOBES; k++) {
    const a = (k / LOBES) * 2 * Math.PI - Math.PI;
    lobe[k] = 1 / (1 + a1 * Math.sin(a + p1) + a2 * Math.sin(2 * a + p2) + a3 * Math.sin(3 * a + p3));
  }
  lobe[LOBES] = lobe[0];

  // Contact: one soft pool per root plus a faint one under the crown.
  const roots = rootsOf(inst, o, plant), nr = roots.length;
  const core = Math.min(1.6, collar + .3 + .12 * Math.min(height, 3));
  const pool = Math.max(.35, core * (nr > 4 ? .7 : .9)), ipool = 1 / (pool * pool);
  // In snow the core also sets how far the snow has thawed back.
  const melt = meltOf(inst[o + I.seed], inst[o + I.shade]);
  const dry = clamp01(F.contact * (.75 + .35 * vigor));
  const touch = (dry + ((.35 + .65 * melt) * (.6 + .4 * Math.min(F.contact, .8)) - dry) * snow) * (nr > 4 ? .8 : 1);
  const canopy = Math.min(BED_REACH * .6, crown * .95);
  const under = .28 * F.contact * (.5 + .5 * vigor);

  const cx = ox + fx * shift, cz = oz + fz * shift;
  let far = 0; for (let m = 0; m < nr; m += 2) far = Math.max(far, Math.hypot(roots[m], roots[m + 1]));
  const lim = Math.min(BED_REACH, Math.max(reach * tail * 1.25 + Math.hypot(cx, cz), canopy * 1.25 + Math.hypot(ox, oz), far + pool));
  const u0 = x * step - .5, v0 = z * step - .5, L = lim * step;
  const i0 = Math.ceil(u0 - L), j0 = Math.ceil(v0 - L), w = Math.floor(u0 + L) - i0 + 1, h = Math.floor(v0 + L) - j0 + 1;
  const G = new Uint8Array(w * h), B = new Uint8Array(w * h);
  const inv = 1 / step, lim2 = lim * lim, e0 = lim * .8, ie = 1 / (lim - e0);
  const kTail = 1 / (tail * reach), kHead = 1 / (head * reach), kAcross = 1.0724 / reach, kCan = 1 / canopy;

  for (let j = 0; j < h; j++) {
    const ez = (j0 + j - v0) * inv;
    const half = Math.sqrt(Math.max(0, lim2 - ez * ez)) * step;
    const ia = Math.max(0, Math.ceil(u0 - half) - i0), ib = Math.min(w, Math.floor(u0 + half) - i0 + 1);
    for (let i = ia; i < ib; i++) {
      const ex = (i0 + i - u0) * inv, d2 = ex * ex + ez * ez;
      if (d2 >= lim2) continue;
      const d = Math.sqrt(d2);
      let edge = 1;
      if (d > e0) { const t = (d - e0) * ie; edge = 1 - t * t * (3 - 2 * t); }
      // Cheap angle: diamond mapping is plenty for a wobbling outline.
      const ax = ex < 0 ? -ex : ex, az = ez < 0 ? -ez : ez, q = ez / (ax + az + 1e-6);
      const ang = (ex < 0 ? (ez < 0 ? -2 - q : 2 - q) : q) * .25 + .5;
      const f = ang * LOBES, k = f | 0, lb = lobe[k] + (lobe[k + 1] - lobe[k]) * (f - k);

      const lx = ex - cx, lz = ez - cz;
      let along = lx * fx + lz * fz; const across = (lz * fx - lx * fz) * kAcross;
      along *= along > 0 ? kTail : kHead;
      const t2 = (along * along + across * across) * lb * lb;
      const n = i + j * w;
      if (t2 < 1) B[n] = amount * (1 - t2) * (1 - .4 * Math.sqrt(t2)) * edge;

      let open = 1;
      for (let m = 0; m < nr; m += 2) {
        const qx = ex - roots[m], qz = ez - roots[m + 1], s = (qx * qx + qz * qz) * ipool;
        if (s < 1) open *= 1 - touch * (1 - s) * (1 - s);
      }
      const mx = (ex - ox) * kCan, mz = (ez - oz) * kCan, c2 = (mx * mx + mz * mz) * lb * lb;
      if (c2 < 1) open *= 1 - under * (1 - c2);
      G[n] = 255 * (1 - open) * edge;
    }
  }
  return { i0, j0, w, h, g: G, b: B, kind };
}

// Beds laid once at full strength in a toroidal world grid. Each cell
// of plants is added when it first comes near, and the window under the
// shared map is copied across whenever that map is reset. The terrain
// shader fades beds with distance, so nothing here depends on the eye.
const NONE = 1 << 30;
export const overlaps = (a: number[], b: number[]) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
export class BedCache {
  readonly size: number;
  private mask: number; private bits: number;
  private words: Uint32Array; private bytes: Uint8Array;
  // Per toroidal row: the world columns [lo, hi) that hold anything.
  private lo: Int32Array; private hi: Int32Array;
  // World texel window currently held: [x0, x0+size) × [z0, z0+size).
  private x0 = 0; private z0 = 0; private fresh = true;
  private laid = new Map<Float32Array, number[]>();

  constructor(size = 1024) {
    this.size = size; this.mask = size - 1; this.bits = Math.log2(size);
    this.words = new Uint32Array(size * size);
    this.bytes = new Uint8Array(this.words.buffer);
    this.lo = new Int32Array(size).fill(NONE); this.hi = new Int32Array(size).fill(-NONE);
  }

  private wipe(i0: number, j0: number, i1: number, j1: number) {
    const M = this.mask;
    for (let j = j0; j < j1; j++) {
      const row = j & M, a = Math.max(i0, this.lo[row]), b = Math.min(i1, this.hi[row]);
      if (a >= b) continue;
      const base = row << this.bits;
      for (let i = a; i < b; i++) this.words[base + (i & M)] = 0;
      if (i0 <= this.lo[row]) this.lo[row] = Math.max(this.lo[row], i1);
      if (i1 >= this.hi[row]) this.hi[row] = Math.min(this.hi[row], i0);
      if (this.lo[row] >= this.hi[row]) { this.lo[row] = NONE; this.hi[row] = -NONE; }
    }
  }

  // Slide the held window to stay around world texel (i, j). Returns
  // the rectangles wiped, whose overlap with kept cells must be relaid.
  follow(i: number, j: number): number[][] {
    const S = this.size, x0 = i - S / 2, z0 = j - S / 2, wiped: number[][] = [];
    if (this.fresh) { this.x0 = x0; this.z0 = z0; this.fresh = false; return wiped; }
    const dx = x0 - this.x0, dz = z0 - this.z0;
    if (Math.abs(dx) < S / 16 && Math.abs(dz) < S / 16) return wiped;
    if (Math.abs(dx) >= S / 2 || Math.abs(dz) >= S / 2) {
      this.words.fill(0); this.lo.fill(NONE); this.hi.fill(-NONE); this.laid.clear();
    } else {
      // Forget every cell that leaves the window, with all it laid.
      for (const [cell, r] of this.laid) if (r[0] < x0 || r[1] < z0 || r[2] > x0 + S || r[3] > z0 + S) {
        this.wipe(r[0], r[1], r[2], r[3]); this.laid.delete(cell); wiped.push(r);
      }
    }
    this.x0 = x0; this.z0 = z0;
    return wiped;
  }

  // Kept cells that reach into any of `rects`.
  touching(rects: number[][]) {
    const out: Float32Array[] = [];
    for (const [cell, r] of this.laid) if (rects.some(q => overlaps(q, r))) out.push(cell);
    return out;
  }

  has(cell: Float32Array) { return this.laid.has(cell); }

  // Claim a cell whose stamps all fall inside `r` (world texels).
  claim(cell: Float32Array, r: number[]) {
    if (r[0] < this.x0 || r[1] < this.z0 || r[2] > this.x0 + this.size || r[3] > this.z0 + this.size) return false;
    this.laid.set(cell, r);
    return true;
  }

  // With `clip`, only texels inside one of those rectangles are written.
  lay(s: Stamp, clip?: number[][]) {
    const d = this.bytes, M = this.mask, bits = this.bits, kind = Math.round(s.kind * 256);
    for (let j = 0; j < s.h; j++) {
      const row = (s.j0 + j) & M, base = row << bits, src = j * s.w;
      let a = -1, b = -1;
      for (let i = 0; i < s.w; i++) {
        const g = s.g[src + i], v = s.b[src + i];
        if ((g | v) === 0) continue;
        if (clip) {
          const x = s.i0 + i, z = s.j0 + j;
          if (!clip.some(q => x >= q[0] && z >= q[1] && x < q[2] && z < q[3])) continue;
        }
        if (a < 0) a = i; b = i;
        const o = (base + ((s.i0 + i) & M)) * 4, g0 = d[o + 1], b0 = d[o + 2];
        d[o + 1] = g0 + ((g * (256 - g0)) >> 8);
        if (v) {
          const add = (v * kind) >> 8;
          if (b0) { const nb = b0 + ((v * (256 - b0)) >> 8); d[o + 2] = nb; d[o + 3] = (nb * (d[o + 3] + add) / (b0 + v)) | 0; }
          else { d[o + 2] = v; d[o + 3] = add; }
        }
      }
      if (a < 0) continue;
      if (s.i0 + a < this.lo[row]) this.lo[row] = s.i0 + a;
      if (s.i0 + b + 1 > this.hi[row]) this.hi[row] = s.i0 + b + 1;
    }
  }

  // Write into an S × S map whose first texel is (i0, j0), keeping R.
  // Only the disc of `radius` texels around the centre is filled, and
  // with a view direction (fx, fz) nothing more than `back` texels behind.
  copyTo(dst: Uint32Array, S: number, i0: number, j0: number, radius = S, fx = 0, fz = 0, back = S) {
    const src = this.words, M = this.mask, bits = this.bits, lo = this.lo, hi = this.hi, c = S / 2;
    const jA = Math.max(0, c - radius), jB = Math.min(S, c + radius);
    for (let j = jA; j < jB; j++) {
      const row = (j0 + j) & M;
      if (lo[row] >= hi[row]) continue;
      const dz = j - c, half = Math.ceil(Math.sqrt(Math.max(0, radius * radius - dz * dz)));
      let l = Math.max(0, c - half), r = Math.min(S, c + half);
      const ahead = dz * fz + back;
      if (Math.abs(fx) > 1e-3) {
        const cut = c - ahead / fx;
        if (fx > 0) l = Math.max(l, Math.floor(cut)); else r = Math.min(r, Math.ceil(cut));
      } else if (ahead < 0) continue;
      let a = Math.max(lo[row], i0 + l); const b = Math.min(hi[row], i0 + r);
      if (a >= b) continue;
      const base = row << bits, to = j * S - i0;
      // At most two contiguous runs in the toroidal row.
      while (a < b) {
        const from = base + (a & M), n = Math.min(b - a, M + 1 - (a & M)), d = to + a;
        for (let k = 0; k < n; k++) dst[d + k] = (dst[d + k] & 0xff) | src[from + k];
        a += n;
      }
    }
  }
}
