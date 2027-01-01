import * as THREE from "three";

// Directional sun visibility inside one crown. Foliage area is splatted
// into a half-metre grid. At each node a fixed set of rays measures the
// transmittance toward the whole sky, and a first-order spherical
// harmonic is fitted to those samples by least squares:
//   visibility(d) ~ w + dot(xyz, d)
// The vertex shader evaluates it for the live sun direction.

const cell = .5, nx = 28, ny = 30, ox = 7, oy = -1;
const at = (x: number, y: number, z: number) => x + nx * (z + nx * y);

// Extinction per square metre of covered foliage in a cubic metre.
const extinction = .8;

const dirs: number[][] = [];
{
  // Fibonacci directions over the upper sky and a little below it.
  const n = 32;
  for (let i = 0; i < n; i++) {
    const y = 1 - 1.4 * (i + .5) / n, r = Math.sqrt(1 - y * y), a = i * 2.39996323;
    dirs.push([r * Math.cos(a), y, r * Math.sin(a)]);
  }
}

// Pseudo-inverse of the design matrix [x y z 1] with light ridge
// regularisation on the directional terms.
const fitRows: number[][] = (() => {
  const A = Array.from({ length: 4 }, () => [0, 0, 0, 0, 0, 0, 0, 0]);
  for (const d of dirs) {
    const b = [...d, 1];
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) A[i][j] += b[i] * b[j];
  }
  for (let i = 0; i < 4; i++) { A[i][4 + i] = 1; if (i < 3) A[i][i] += .4; }
  for (let i = 0; i < 4; i++) {
    const p = A[i][i];
    for (let j = 0; j < 8; j++) A[i][j] /= p;
    for (let k = 0; k < 4; k++) if (k !== i) {
      const f = A[k][i];
      for (let j = 0; j < 8; j++) A[k][j] -= f * A[i][j];
    }
  }
  return dirs.map(d => { const b = [...d, 1]; return A.map(row => row[4] * b[0] + row[5] * b[1] + row[6] * b[2] + row[7]); });
})();

export function fitTransfer(samples: ArrayLike<number>, out: number[] | Float32Array = [0, 0, 0, 0], o = 0) {
  let x = 0, y = 0, z = 0, w = 0;
  for (let i = 0; i < dirs.length; i++) {
    const s = samples[i], f = fitRows[i];
    x += f[0] * s; y += f[1] * s; z += f[2] * s; w += f[3] * s;
  }
  out[o] = x; out[o + 1] = y; out[o + 2] = z; out[o + 3] = w;
  return out;
}
export const transferDirections = dirs;

export class CrownTransfer {
  private readonly density = new Float32Array(nx * nx * ny);
  private readonly cache = new Map<number, Float32Array>();
  private readonly samples = new Float32Array(dirs.length);

  add(p: THREE.Vector3, area: number) {
    const x = (p.x + ox) / cell - .5, y = (p.y - oy) / cell - .5, z = (p.z + ox) / cell - .5;
    const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
    const fx = x - ix, fy = y - iy, fz = z - iz;
    const k = area / (cell * cell * cell);
    for (let c = 0; c < 8; c++) {
      const a = c & 1, b = (c >> 1) & 1, d = c >> 2;
      const X = ix + a, Y = iy + b, Z = iz + d;
      if (X < 0 || X >= nx || Y < 0 || Y >= ny || Z < 0 || Z >= nx) continue;
      this.density[at(X, Y, Z)] += k * (a ? fx : 1 - fx) * (b ? fy : 1 - fy) * (d ? fz : 1 - fz);
    }
  }

  private node(x: number, y: number, z: number) {
    const key = at(x, y, z);
    let sh = this.cache.get(key);
    if (sh) return sh;
    const D = this.density, e = extinction * cell;
    const own = .5 * D[key];
    for (let i = 0; i < dirs.length; i++) {
      const d = dirs[i];
      let depth = own;
      for (let s = 1; s < 24; s++) {
        const X = Math.round(x + d[0] * s), Y = Math.round(y + d[1] * s), Z = Math.round(z + d[2] * s);
        if (X < 0 || X >= nx || Y < 0 || Y >= ny || Z < 0 || Z >= nx) break;
        depth += D[at(X, Y, Z)];
      }
      this.samples[i] = Math.exp(-e * depth);
    }
    sh = fitTransfer(this.samples, new Float32Array(4)) as Float32Array;
    this.cache.set(key, sh);
    return sh;
  }

  // Trilinear lookup of the fitted coefficients.
  sample(p: THREE.Vector3, out: number[]) {
    const c = (v: number, n: number) => Math.min(n - 1.001, Math.max(0, v));
    const x = c((p.x + ox) / cell - .5, nx), y = c((p.y - oy) / cell - .5, ny), z = c((p.z + ox) / cell - .5, nx);
    const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
    const fx = x - ix, fy = y - iy, fz = z - iz;
    out[0] = out[1] = out[2] = out[3] = 0;
    for (let k = 0; k < 8; k++) {
      const a = k & 1, b = (k >> 1) & 1, d = k >> 2;
      const w = (a ? fx : 1 - fx) * (b ? fy : 1 - fy) * (d ? fz : 1 - fz);
      const sh = this.node(ix + a, iy + b, iz + d);
      for (let i = 0; i < 4; i++) out[i] += w * sh[i];
    }
    return out;
  }
}
