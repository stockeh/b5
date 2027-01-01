import { C, CARD, PART, S, SEG } from "./lead-types";
import type { BushPlant, BushTransfer } from "./lead-types";

// Directional visibility through one plant.
//
// Wood and foliage are splatted into a grid of projected area per
// volume, kept separately for the three axes, so upright stems block
// low sun more than high sun. For each of 24 directions one sweep
// carries optical depth across the whole grid. Transmittance at every
// cell is then fitted by weighted least squares to
//   visibility(d) = saturate(w + dot(xyz, d))
// with the weight on the directions the sun and sky occupy.

const NX = 14, NY = 14, NZ = 14, CELLS = NX * NY * NZ;
const STRIDE = [1, NX * NZ, NX];
const DIM = [NX, NY, NZ];

// Share of a card's rectangle that actually blocks light, per PART.
// Snow and litter are added to every variant but shown only at some
// sites or lie on the ground, so they cast no shade here.
export const CARD_FILL = [.5, .5, .5, .6, .55, .5, .6, .25, .6, 0, 0];
// Projected-area factor for segments, per PART.
const SEG_FILL = [1, 1, 1, .8, .8, 1, .9, .35, 1, 0, 0];

const DIRS = 24;
const dirs: number[][] = [], weights: number[] = [];
for (let i = 0; i < DIRS; i++) {
  const y = 1 - 1.75 * (i + .5) / DIRS, r = Math.sqrt(1 - y * y), a = i * 2.39996323;
  dirs.push([r * Math.cos(a), y, r * Math.sin(a)]);
  // Sun and sky matter most. A little weight below keeps the fit sane.
  weights.push(y > .7 ? .7 : y > -.05 ? 1.4 : .35);
}

// Rows of the weighted pseudo-inverse of [x y z 1].
const fit: number[][] = (() => {
  const A = Array.from({ length: 4 }, (_, i) => [0, 0, 0, 0, ...[0, 1, 2, 3].map(j => +(i === j))]);
  dirs.forEach((d, k) => {
    const b = [...d, 1];
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) A[i][j] += weights[k] * b[i] * b[j];
  });
  for (let i = 0; i < 3; i++) A[i][i] += .15;
  for (let i = 0; i < 4; i++) {
    const p = A[i][i];
    for (let j = 0; j < 8; j++) A[i][j] /= p;
    for (let k = 0; k < 4; k++) if (k !== i) { const f = A[k][i]; for (let j = 0; j < 8; j++) A[k][j] -= f * A[i][j]; }
  }
  return dirs.map((d, k) => A.map(row => weights[k] * (row[4] * d[0] + row[5] * d[1] + row[6] * d[2] + row[7])));
})();

const LUT = 1024, LUT_MAX = 8;
const expLut = Float32Array.from({ length: LUT + 1 }, (_, i) => Math.exp(-i / LUT * LUT_MAX));
const transmit = (t: number) => expLut[Math.min(LUT, (t * (LUT / LUT_MAX)) | 0)];

// Scratch shared by every bake.
const area = [new Float32Array(CELLS), new Float32Array(CELLS), new Float32Array(CELLS)];
const depth = new Float32Array(CELLS), carried = new Float32Array(CELLS);
const probes = [[.8, .6, 0], [-.4, .6, .693], [-.4, .6, -.693], [0, 1, 0]];

// Carry optical depth across the grid from the side `dir` points to.
// Leaves the depth in front of each cell's surfaces in `depth`.
function sweep(dir: number[], inv: number[], sigma: number, clump: number) {
  const g0 = dir[0] * inv[0], g1 = dir[1] * inv[1], g2 = dir[2] * inv[2];
  const a0 = Math.abs(g0), a1 = Math.abs(g1), a2 = Math.abs(g2);
  const m = a0 > a1 ? (a0 > a2 ? 0 : 2) : (a1 > a2 ? 1 : 2);
  const ua = (m + 1) % 3, va = (m + 2) % 3;
  const g = [g0, g1, g2], gm = Math.abs(g[m]), len = sigma / gm;
  const du = g[ua] / gm, dv = g[va] / gm;
  const iu = Math.floor(du), iv = Math.floor(dv), fu = du - iu, fv = dv - iv;
  const w00 = (1 - fu) * (1 - fv), w10 = fu * (1 - fv), w01 = (1 - fu) * fv, w11 = fu * fv;
  const kx = dir[0] * dir[0] * len, ky = dir[1] * dir[1] * len, kz = dir[2] * dir[2] * len;
  const sm = STRIDE[m], su = STRIDE[ua], sv = STRIDE[va], nm = DIM[m], nu = DIM[ua], nv = DIM[va];
  const back = g[m] > 0 ? 1 : -1, shift = iu * su + iv * sv;
  const A0 = area[0], A1 = area[1], A2 = area[2];
  for (let s = 0; s < nm; s++) {
    const layer = (back > 0 ? nm - 1 - s : s) * sm, prev = layer + back * sm + shift;
    for (let v = 0; v < nv; v++) {
      const pv = v + iv, v0 = pv >= 0 && pv < nv, v1 = pv + 1 >= 0 && pv + 1 < nv;
      for (let u = 0; u < nu; u++) {
        const c = layer + u * su + v * sv;
        let t = 0;
        if (s > 0) {
          const pu = u + iu, p = prev + u * su + v * sv;
          if (pu >= 0 && pu < nu - 1 && v0 && v1) t = w00 * carried[p] + w10 * carried[p + su] + w01 * carried[p + sv] + w11 * carried[p + su + sv];
          else {
            const u0 = pu >= 0 && pu < nu, u1 = pu + 1 >= 0 && pu + 1 < nu;
            if (v0) { if (u0) t += w00 * carried[p]; if (u1) t += w10 * carried[p + su]; }
            if (v1) { if (u0) t += w01 * carried[p + sv]; if (u1) t += w11 * carried[p + su + sv]; }
          }
        }
        // Clumping inside a cell limits what one cell can take.
        let own = kx * A0[c] + ky * A1[c] + kz * A2[c];
        own /= 1 + clump * own;
        carried[c] = t + own;
        depth[c] = t + .3 * own;
      }
    }
  }
}

export interface TransferField extends BushTransfer {
  // Mean optical depth in front of the plant's surfaces, after and
  // before calibration.
  opacity: number; raw: number;
  // Bounds of the grid: x0, y0, z0, x1, y1, z1.
  bounds: number[];
}

export function bakeTransfer(plant: BushPlant, fill?: number[]): TransferField {
  const seg = plant.seg, cards = plant.cards ?? new Float32Array(0);
  const cardFill = fill ?? CARD_FILL;
  let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9, y1 = .1;
  const grow = (x: number, y: number, z: number) => {
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (z < z0) z0 = z; if (z > z1) z1 = z; if (y > y1) y1 = y;
  };
  for (let o = 0; o < seg.length; o += SEG) { grow(seg[o], seg[o + 1], seg[o + 2]); grow(seg[o + 3], seg[o + 4], seg[o + 5]); }
  for (let o = 0; o < cards.length; o += CARD) {
    grow(cards[o], cards[o + 1], cards[o + 2]);
    grow(cards[o] + cards[o + 3], cards[o + 1] + cards[o + 4], cards[o + 2] + cards[o + 5]);
  }
  if (x0 > x1) return { opacity: 0, raw: 0, bounds: [0, 0, 0, 0, 0, 0], sample(_x, _y, _z, out, o = 0) { out[o] = out[o + 1] = out[o + 2] = 0; out[o + 3] = 1; } };
  // Keep very thin plants from producing sliver cells.
  const least = .25 * Math.max(x1 - x0, z1 - z0, y1);
  const widen = (a: number, b: number) => { const m = (a + b) / 2, h = Math.max(b - a, least) * .54; return [m - h, m + h]; };
  [x0, x1] = widen(x0, x1); [z0, z1] = widen(z0, z1); y1 *= 1.05;
  const size = [(x1 - x0) / NX, y1 / NY, (z1 - z0) / NZ];
  const inv = size.map(s => 1 / s), vol = size[0] * size[1] * size[2];
  const step = Math.min(...size) * .8;
  for (const a of area) a.fill(0);

  const splat = (x: number, y: number, z: number, ax: number, ay: number, az: number) => {
    const fx = Math.min(NX - 1.001, Math.max(0, (x - x0) * inv[0] - .5));
    const fy = Math.min(NY - 1.001, Math.max(0, y * inv[1] - .5));
    const fz = Math.min(NZ - 1.001, Math.max(0, (z - z0) * inv[2] - .5));
    const i = fx | 0, j = fy | 0, k = fz | 0, u = fx - i, v = fy - j, w = fz - k;
    const base = i + NX * (k + NZ * j);
    for (let m = 0; m < 8; m++) {
      const q = (m & 1 ? u : 1 - u) * (m & 2 ? v : 1 - v) * (m & 4 ? w : 1 - w);
      const c = base + (m & 1) + (m & 2 ? NX * NZ : 0) + (m & 4 ? NX : 0);
      area[0][c] += ax * q; area[1][c] += ay * q; area[2][c] += az * q;
    }
  };

  let total = 0, leafy = 0;
  for (let o = 0; o < seg.length; o += SEG) {
    const ex = seg[o + 3] - seg[o], ey = seg[o + 4] - seg[o + 1], ez = seg[o + 5] - seg[o + 2];
    const len = Math.sqrt(ex * ex + ey * ey + ez * ez);
    if (len < 1e-6) continue;
    const a = len * (seg[o + S.r0] + seg[o + S.r1]) * (SEG_FILL[seg[o + S.part] | 0] ?? 1);
    const tx = ex / len, ty = ey / len, tz = ez / len;
    // A cylinder seen along an axis shows its silhouette times the sine.
    const n = Math.max(1, Math.min(12, Math.ceil(len / step))), q = a / n;
    const px = q * Math.sqrt(Math.max(0, 1 - tx * tx)), py = q * Math.sqrt(Math.max(0, 1 - ty * ty)), pz = q * Math.sqrt(Math.max(0, 1 - tz * tz));
    total += a;
    for (let s = 0; s < n; s++) { const t = (s + .5) / n; splat(seg[o] + ex * t, seg[o + 1] + ey * t, seg[o + 2] + ez * t, px, py, pz); }
  }
  for (let o = 0; o < cards.length; o += CARD) {
    const ax = cards[o + C.ax], ay = cards[o + C.ay], az = cards[o + C.az], sx = cards[o + C.sx], sy = cards[o + C.sy], sz = cards[o + C.sz];
    const nx = ay * sz - az * sy, ny = az * sx - ax * sz, nz = ax * sy - ay * sx;
    const nl = Math.sqrt(nx * nx + ny * ny + nz * nz);
    if (nl < 1e-9) continue;
    const part = cards[o + C.part] | 0;
    const a = 2 * nl * (cardFill[part] ?? .5);
    if (a <= 0) continue;
    // Folded and volumetric sprays are only partly planar.
    const flat = part === PART.dryLeaf ? .6 : .4;
    const f = (c: number) => a * (flat * Math.abs(c / nl) + (1 - flat) * .5);
    const len = Math.sqrt(ax * ax + ay * ay + az * az), n = Math.max(1, Math.min(6, Math.ceil(len / step)));
    total += a; if (part === PART.leaf) leafy += a;
    for (let s = 0; s < n; s++) {
      const t = (s + .5) / n;
      splat(cards[o] + ax * t, cards[o + 1] + ay * t, cards[o + 2] + az * t, f(nx) / n, f(ny) / n, f(nz) / n);
    }
  }

  // Measure the optical depth the plant's own surfaces sit behind,
  // then ease it toward a useful range. Generated bare crowns omit the
  // finest twigs, and very dense foliage clumps.
  for (const a of area) for (let c = 0; c < CELLS; c++) a[c] /= vol;
  const green = total > 0 ? Math.min(1, leafy / total * 1.5) : 0;
  let seen = 0, wsum = 0;
  for (const d of probes) {
    sweep(d, inv, 1, 0);
    for (let c = 0; c < CELLS; c++) { const m = area[0][c] + area[1][c] + area[2][c]; seen += m * depth[c]; wsum += m; }
  }
  const raw = wsum > 0 ? seen / wsum : 0;
  const bare = Math.min(1.1, Math.max(.45, .75 * Math.pow(Math.max(raw, .01) / .4, .4)));
  const dense = Math.min(1.15, Math.max(.65, .95 * Math.pow(Math.max(raw, .01) / 2, .35)));
  const opacity = bare + (dense - bare) * green;
  const sigma = opacity / Math.max(raw, .01);

  const out = new Float32Array(CELLS * 4);
  for (let d = 0; d < DIRS; d++) {
    sweep(dirs[d], inv, sigma * 1.15, .4);
    const [f0, f1, f2, f3] = fit[d];
    for (let c = 0, o = 0; c < CELLS; c++, o += 4) {
      const T = transmit(depth[c]);
      out[o] += f0 * T; out[o + 1] += f1 * T; out[o + 2] += f2 * T; out[o + 3] += f3 * T;
    }
  }
  // A first-order fit rounds off the lit side. Restore some contrast.
  for (let o = 0; o < out.length; o += 4) {
    const l = Math.hypot(out[o], out[o + 1], out[o + 2]);
    const k = Math.min(1.25, 1.2 / Math.max(l, 1e-4));
    out[o] *= k; out[o + 1] *= k; out[o + 2] *= k;
    out[o + 3] = Math.min(1, Math.max(0, out[o + 3]));
  }

  return {
    opacity, raw, bounds: [x0, 0, z0, x1, y1, z1],
    sample(x, y, z, dst, o = 0) {
      const fx = Math.min(NX - 1.001, Math.max(0, (x - x0) * inv[0] - .5));
      const fy = Math.min(NY - 1.001, Math.max(0, y * inv[1] - .5));
      const fz = Math.min(NZ - 1.001, Math.max(0, (z - z0) * inv[2] - .5));
      const i = fx | 0, j = fy | 0, k = fz | 0, u = fx - i, v = fy - j, w = fz - k;
      const b = 4 * (i + NX * (k + NZ * j)), Y = 4 * NX * NZ, Z = 4 * NX;
      for (let c = 0; c < 4; c++) {
        const p = b + c;
        const a0 = out[p] + (out[p + 4] - out[p]) * u, a1 = out[p + Z] + (out[p + Z + 4] - out[p + Z]) * u;
        const b0 = out[p + Y] + (out[p + Y + 4] - out[p + Y]) * u, b1 = out[p + Y + Z] + (out[p + Y + Z + 4] - out[p + Y + Z]) * u;
        const lo = a0 + (a1 - a0) * w, hi = b0 + (b1 - b0) * w;
        dst[o + c] = lo + (hi - lo) * v;
      }
    },
  };
}
