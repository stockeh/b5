import * as THREE from "three";

// Precomputed fracture fields for tempered glazing, generated once at
// load and shared by the pane shader and the loose debris.

export function random(seed: number) {
  let s = (Math.imul(seed | 0, 2654435761) ^ 0x9e3779b9) >>> 0 || 1;
  const next = () => {
    s ^= s << 13; s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5; s >>>= 0;
    return s / 4294967296;
  };
  next(); next();
  return next;
}

// Same integer hash as glassHash() in lead-glsl.ts.
function hashU(x: number) {
  x ^= x >>> 16; x = Math.imul(x, 0x7feb352d); x ^= x >>> 15; x = Math.imul(x, 0x846ca68b); x ^= x >>> 16;
  return x >>> 0;
}
export function hash(x: number, y: number) {
  const i = Math.floor(x) + 32768, j = Math.floor(y) + 32768;
  return (hashU((Math.imul(i, 0x9e3779b9) ^ hashU(j)) >>> 0) >>> 8) / 16777216;
}
export function noise(x: number, y: number) {
  const i = Math.floor(x), j = Math.floor(y);
  let u = x - i, v = y - j;
  u = u * u * (3 - 2 * u); v = v * v * (3 - 2 * v);
  const a = hash(i, j), b = hash(i + 1, j), c = hash(i, j + 1), d = hash(i + 1, j + 1);
  return (a + (b - a) * u) * (1 - v) + (c + (d - c) * u) * v;
}

// ECE R43 asks for 40 to 400 fragments in a 50 mm square. Cells of
// 6.5 mm give about 60, typical of 3.5 mm automotive side glass.
export const granule = .0065;
export const cells = 72;
export const tile = granule * cells;
export const pixels = 432;
// Clumps of interlocked granules that let go together.
const clumpCells = 12;
export const clumpCount = clumpCells * clumpCells;
export const clumpReach = .09; // metres encoded by the offset channels

export interface DiceField {
  // R crack distance (0..half a cell), G and B per-granule values,
  // A distance to the clump border (0..one cell).
  dice: THREE.DataTexture;
  // RG offset to the clump centre, BA per-clump values.
  clumps: THREE.DataTexture;
  // Clump centres in tile metres and their values.
  centers: Float32Array;
  values: Float32Array;
  coverage: number;
}

let shared: DiceField | undefined;
let users = 0;

export function acquireDice() {
  users++;
  return shared ??= build();
}
export function releaseDice() {
  if (--users > 0 || !shared) return;
  shared.dice.dispose();
  shared.clumps.dispose();
  shared = undefined;
  users = 0;
}

function build(): DiceField {
  const n = cells, size = pixels, scale = size / n, total = n * n;
  const rnd = random(1998);
  const sx = new Float32Array(total), sy = new Float32Array(total);
  const wrap = (v: number, m: number) => v - m * Math.floor(v / m);
  const delta = (v: number, m: number) => v - m * Math.round(v / m);

  // Tileable low-frequency warp so granules vary in size and alignment.
  const waves = Array.from({ length: 6 }, () => [1 + Math.floor(rnd() * 4), 1 + Math.floor(rnd() * 4), rnd() * 6.283]);
  const warp = (x: number, y: number, o: number) => {
    let s = 0;
    for (let w = o; w < o + 3; w++) {
      const [a, b, p] = waves[w];
      s += Math.sin(6.2832 * (a * x + (w & 1 ? -b : b) * y) / n + p);
    }
    return s / 3;
  };

  // Seeds sit along wandering primary cracks. Rows of uneven spacing
  // with staggered breaks give the mix of T-junctions and blunt blocks
  // seen in tempered glass.
  const rowShift = Float32Array.from({ length: n }, () => rnd());
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const k = j * n + i;
    const x = i + .5 + rowShift[j] + (rnd() - .5) * .62;
    const y = j + .5 + (rnd() - .5) * .5;
    sx[k] = x + 1.6 * warp(x, y, 0);
    sy[k] = y + 1.6 * warp(x, y, 3);
  }
  // Bucket seeds by the cell they landed in.
  const head = new Int32Array(total).fill(-1), link = new Int32Array(total);
  for (let k = 0; k < total; k++) {
    sx[k] = wrap(sx[k], n); sy[k] = wrap(sy[k], n);
    const c = (Math.min(n - 1, sy[k] | 0)) * n + Math.min(n - 1, sx[k] | 0);
    link[k] = head[c]; head[c] = k;
  }

  // Clumps.
  const m = clumpCells, span = n / m;
  const cx = new Float32Array(clumpCount), cy = new Float32Array(clumpCount);
  const values = new Float32Array(2 * clumpCount);
  for (let j = 0; j < m; j++) for (let i = 0; i < m; i++) {
    const k = j * m + i;
    cx[k] = (i + .5 + (rnd() - .5) * .85) * span;
    cy[k] = (j + .5 + (rnd() - .5) * .85) * span;
    values[2 * k] = Math.floor(rnd() * 256) / 255;
    values[2 * k + 1] = Math.floor(rnd() * 256) / 255;
  }
  const clumpOf = new Int32Array(total), r1 = new Uint8Array(total), r2 = new Uint8Array(total);
  for (let k = 0; k < total; k++) {
    r1[k] = rnd() * 256; r2[k] = rnd() * 256;
    const bi = Math.floor(sx[k] / span), bj = Math.floor(sy[k] / span);
    let best = 1e9;
    for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
      const c = ((bj + dj + m) % m) * m + (bi + di + m) % m;
      const dx = delta(cx[c] - sx[k], n), dy = delta(cy[c] - sy[k], n);
      const d = dx * dx + dy * dy * 1.3;
      if (d < best) { best = d; clumpOf[k] = c; }
    }
  }

  const dice = new Uint8Array(size * size * 4), clumps = new Uint8Array(size * size * 4);
  const nx = new Float32Array(64), ny = new Float32Array(64), nk = new Int32Array(64);
  const ux = new Float32Array(64), uy = new Float32Array(64), uh = new Float32Array(64), uo = new Uint8Array(64);
  let sum = 0;
  const reachScale = 127.5 / clumpReach * granule;
  for (let cj = 0; cj < n; cj++) for (let ci = 0; ci < n; ci++) {
    let count = 0;
    for (let dj = -2; dj <= 2; dj++) for (let di = -2; di <= 2; di++) {
      const i = ci + di, j = cj + dj, wi = (i + n) % n, wj = (j + n) % n;
      for (let k = head[wj * n + wi]; k >= 0 && count < 64; k = link[k]) {
        const qx = sx[k] + i - wi, qy = sy[k] + j - wj;
        if (Math.abs(qx - ci - .5) > 2.3 || Math.abs(qy - cj - .5) > 2.3) continue;
        nx[count] = qx; ny[count] = qy; nk[count++] = k;
      }
    }
    let last = -1, bis = 0, a = 0;
    for (let y = cj * scale; y < (cj + 1) * scale; y++) for (let x = ci * scale; x < (ci + 1) * scale; x++) {
      const px = (x + .5) / scale, py = (y + .5) / scale;
      let best = 1e9;
      for (let q = 0; q < count; q++) {
        const dx = nx[q] - px, dy = ny[q] - py, d = dx * dx + dy * dy;
        if (d < best) { best = d; a = q; }
      }
      const k = nk[a], c = clumpOf[k];
      if (a !== last) {
        last = a; bis = 0;
        for (let q = 0; q < count; q++) {
          if (q === a) continue;
          const dx = nx[q] - nx[a], dy = ny[q] - ny[a], l2 = dx * dx + dy * dy;
          if (l2 > 7) continue;
          const l = Math.sqrt(l2);
          ux[bis] = dx / l; uy[bis] = dy / l; uh[bis] = l / 2;
          uo[bis++] = clumpOf[nk[q]] !== c ? 1 : 0;
        }
      }
      const ex = px - nx[a], ey = py - ny[a];
      let edge = 9, border = 9;
      for (let q = 0; q < bis; q++) {
        const d = uh[q] - ex * ux[q] - ey * uy[q];
        if (d < edge) edge = d;
        if (uo[q] && d < border) border = d;
      }
      const o = 4 * (y * size + x);
      if (edge < .12) sum += 1 - Math.max(0, edge) / .12;
      dice[o] = Math.min(255, Math.max(0, edge * 510));
      dice[o + 1] = r1[k]; dice[o + 2] = r2[k];
      dice[o + 3] = Math.min(255, Math.max(0, border * 255));
      clumps[o] = Math.min(255, Math.max(0, Math.round(127.5 + delta(cx[c] - px, n) * reachScale)));
      clumps[o + 1] = Math.min(255, Math.max(0, Math.round(127.5 + delta(cy[c] - py, n) * reachScale)));
      clumps[o + 2] = Math.round(values[2 * c] * 255);
      clumps[o + 3] = Math.round(values[2 * c + 1] * 255);
    }
  }
  const diceMap = new THREE.DataTexture(dice, size, size, THREE.RGBAFormat);
  diceMap.wrapS = diceMap.wrapT = THREE.RepeatWrapping;
  diceMap.magFilter = THREE.LinearFilter;
  diceMap.minFilter = THREE.LinearMipmapLinearFilter;
  diceMap.generateMipmaps = true;
  diceMap.anisotropy = 4;
  diceMap.needsUpdate = true;
  const clumpMap = new THREE.DataTexture(clumps, size, size, THREE.RGBAFormat);
  clumpMap.wrapS = clumpMap.wrapT = THREE.RepeatWrapping;
  clumpMap.magFilter = clumpMap.minFilter = THREE.NearestFilter;
  clumpMap.needsUpdate = true;
  const centers = new Float32Array(2 * clumpCount);
  for (let c = 0; c < clumpCount; c++) { centers[2 * c] = cx[c] * granule; centers[2 * c + 1] = cy[c] * granule; }
  return { dice: diceMap, clumps: clumpMap, centers, values, coverage: sum / (size * size) };
}
