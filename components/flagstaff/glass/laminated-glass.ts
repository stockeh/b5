import * as THREE from "three";
import { MAX_STRIKES, type GlassFactory, type PaneState } from "./lead-types";
import { ROWS, SPOKES, REACH, growWeb, rng, webReach, type WebSpec } from "./laminated-web";
import { FLEX_ROWS, flexSpecs, growFlex, packFlex, type Shape } from "./laminated-flex";
import { CULL_H, CULL_W, cullAll, cullWeb, prepareCull } from "./laminated-cull";
import { SLOTS, laminatedSource } from "./laminated-shading";

// Laminated windscreen damage. The pane always stays in its frame.

export const webSpecs: WebSpec[] = [
  { seed: 11, web: .26, inner: 2, density: .85, delay: 0, star: 0, keep: .8, runners: .7 },
  { seed: 29, web: .23, inner: 2, density: 1, delay: 0, star: 0, keep: .7, runners: .6 },
  { seed: 5, web: .19, inner: 1, density: .6, delay: .16, star: 9, keep: .65, runners: .6 },
  { seed: 17, web: .16, inner: 1, density: .5, delay: .2, star: 7, keep: .6, runners: .75 },
];

const plain: Shape = {
  width: 1.29, height: .74, outline: [[0, .1], [.3, 0], [.99, 0], [1.29, .1], [1.19, .74], [.1, .74]],
  edge: (x, y) => Math.max(0, Math.min(x, 1.29 - x, y, .74 - y)),
};

export function buildTable(shape: Shape) {
  const flex = flexSpecs(shape.width);
  const rows = webSpecs.length * ROWS + flex.length * FLEX_ROWS;
  const data = new Float32Array(SPOKES * rows * 4);
  webSpecs.forEach((w, i) => growWeb(w, data, i * ROWS));
  flex.forEach((spec, i) => packFlex(growFlex(spec, shape), shape, data, webSpecs.length * ROWS + i * FLEX_ROWS));
  return { data, rows, flex };
}

// Tileable grain: R crazing net, G cell value, B cloud noise, A fine grain.
export function buildGrain(N = 256) {
  const R = rng(77), G = 10, cs = N / G;
  const pts = Float32Array.from({ length: G * G * 3 }, (_, i) => i % 3 === 2 ? R() : .1 + .8 * R());
  const lattice = (n: number) => Float32Array.from({ length: n * n }, () => R());
  const L = [lattice(8), lattice(16), lattice(64)];
  const noise = (v: Float32Array, n: number, x: number, y: number) => {
    const fx = x * n / N, fy = y * n / N, ix = fx | 0, iy = fy | 0, jx = (ix + 1) % n, jy = (iy + 1) % n;
    let u = fx - ix, w = fy - iy; u = u * u * (3 - 2 * u); w = w * w * (3 - 2 * w);
    const a = v[iy * n + ix], b = v[iy * n + jx], c = v[jy * n + ix], d = v[jy * n + jx];
    return a + (b - a) * u + (c - a) * w + (a - b - c + d) * u * w;
  };
  const out = new Uint8Array(N * N * 4);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const gx = (x / cs) | 0, gy = (y / cs) | 0;
    let d1 = 1e9, d2 = 1e9, id = 0, ax = 0, ay = 0, bx = 0, by = 0;
    for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
      const cx = gx + i, cy = gy + j, k = (((cy + G) % G) * G + (cx + G) % G) * 3;
      const px = (cx + pts[k]) * cs, py = (cy + pts[k + 1]) * cs, d = (px - x) ** 2 + (py - y) ** 2;
      if (d < d1) { d2 = d1; bx = ax; by = ay; d1 = d; ax = px; ay = py; id = pts[k + 2]; }
      else if (d < d2) { d2 = d; bx = px; by = py; }
    }
    const nx = bx - ax, ny = by - ay;
    const e = Math.abs(((ax + bx) / 2 - x) * nx + ((ay + by) / 2 - y) * ny) / (Math.sqrt(nx * nx + ny * ny) || 1);
    const o = (y * N + x) * 4;
    out[o] = 255 * Math.max(0, 1 - e / 3.5);
    out[o + 1] = 255 * id;
    out[o + 2] = 255 * Math.min(1, Math.max(0, (.6 * noise(L[0], 8, x, y) + .4 * noise(L[1], 16, x, y) - .5) * 1.6 + .5));
    out[o + 3] = 255 * (.65 * noise(L[2], 64, x, y) + .35 * R());
  }
  return out;
}

let grain: Uint8Array | undefined;

export const laminatedGlass: GlassFactory = ctx => {
  const pane = ctx.panes[0];
  const shape: Shape = pane && pane.outline.length > 2 ? pane : plain, W = shape.width;
  const { data, rows, flex } = buildTable(shape);
  const table = new THREE.DataTexture(data, SPOKES, rows, THREE.RGBAFormat, THREE.FloatType);
  table.minFilter = table.magFilter = THREE.NearestFilter;
  table.name = "Laminated fracture table";
  table.needsUpdate = true;
  grain ??= buildGrain();
  const noise = new THREE.DataTexture(grain, 256, 256, THREE.RGBAFormat);
  noise.wrapS = noise.wrapT = THREE.RepeatWrapping;
  noise.generateMipmaps = true;
  noise.minFilter = THREE.LinearMipmapLinearFilter; noise.magFilter = THREE.LinearFilter;
  noise.name = "Laminated grain";
  noise.needsUpdate = true;

  const S = new Float32Array(MAX_STRIKES * SLOTS * 4);
  const set = (i: number, k: number, a: number, b: number, c: number, d: number) => {
    const o = (i * SLOTS + k) * 4; S[o] = a; S[o + 1] = b; S[o + 2] = c; S[o + 3] = d;
  };

  // Terms that follow severity, worked out here once per change.
  const K = new Float32Array(MAX_STRIKES * 4);        // reach squared, 1 / bowl radius, bowl depth, broken radius
  const O = new Float32Array(6 * 2 * 4);              // per pair: earlier origin, axis | 1 / radius, weight, gate
  const smooth = (a: number, b: number, v: number) => { const t = Math.max(0, Math.min(1, (v - a) / (b - a))); return t * t * (3 - 2 * t); };

  const cells = new Uint8Array(CULL_W * CULL_H * 4);
  const cull = new THREE.DataTexture(cells, CULL_W, CULL_H, THREE.RGBAFormat);
  cull.minFilter = cull.magFilter = THREE.NearestFilter;
  cull.name = "Laminated reach";
  cull.needsUpdate = true;
  let mapped = 0, line = 0, count = 0;
  webSpecs.forEach((_, i) => prepareCull(data, i * ROWS));

  function derive({ strikes }: PaneState) {
    const n = Math.min(strikes.length, MAX_STRIKES);
    if (n < count) mapped = line = count = 0;
    // New strikes draw everywhere until their share of the map is ready.
    for (; count < n; count++) { cullAll(cells, count); cull.needsUpdate = true; }
    for (let i = 0; i < n; i++) {
      const s = strikes[i], o = i * SLOTS * 4, k = i * 4;
      const scale = Math.abs(S[o + 4]), web = S[o + 5], kind = S[o + 6], sev = s.severity;
      K[k] = K[k + 1] = K[k + 2] = K[k + 3] = 0;
      if (kind !== 1) {
        const hard = kind > 1.5;
        const onset = hard ? .25 : .1;
        const mean = REACH * Math.pow(Math.max(0, (sev + .15 - onset) / (.9 * (1 - .6 * onset))), 1 / .75);
        const local = Math.min(REACH, Math.max(webReach(data, S[o + 7], sev), mean, web / scale * 1.25, .05) + .01);
        K[k] = local / .7 * scale * S[o + 10];
        K[k] *= K[k];
        K[k + 1] = 1 / (web * (.5 + .5 * sev));
        K[k + 2] = (hard ? .1 * smooth(.2, .8, sev) : .2 * sev) * 2.3 * s.push;
        K[k + 3] = web * Math.max(0, Math.min(1, .2 + .8 * sev)) * (hard ? smooth(.15, .45, sev) : 1) + 1e-3;
      }
      for (let j = 0; j < i; j++) {
        const q = (i * (i - 1) / 2 + j) * 8, e = strikes[j], R = K[j * 4 + 3];
        const tx = e.x - s.x, ty = e.y - s.y, L = Math.hypot(tx, ty) + 1e-4;
        O[q] = e.x; O[q + 1] = e.y; O[q + 2] = tx / L; O[q + 3] = ty / L;
        O[q + 4] = R > 0 ? 1 / R : 0;
        O[q + 5] = R <= 0 ? 0 : kind === 1 ? .9 : .9 * smooth(R * .6, R * 1.2, L);
        O[q + 6] = kind === 1 ? -2 : web * .3;
        O[q + 7] = kind === 1 ? -1 : web * .7;
      }
    }
  }

  // Spread the mapping over the frames after an impact.
  function advance() {
    while (mapped < count && S[mapped * SLOTS * 4 + 6] === 1) mapped++;
    if (mapped >= count) return;
    const end = Math.min(CULL_H, line + 6);
    cullWeb(cells, mapped, shape.width, shape.height, S, mapped * SLOTS * 4, data, line, end);
    cull.needsUpdate = true;
    line = end;
    if (line === CULL_H) { line = 0; mapped++; }
  }

  function layout({ strikes }: PaneState) {
    const lead = strikes.length ? Math.floor(strikes[0].seed * 977) : 0;
    let heads = 0, blows = 0, bends = 0;
    for (let i = 0; i < strikes.length && i < MAX_STRIKES; i++) {
      const s = strikes[i];
      const h1 = (s.seed * 7.13) % 1, h2 = (s.seed * 13.37) % 1, h3 = (s.seed * 29.71) % 1;
      if (s.cause === "flex") {
        const right = s.x >= W / 2, x = right ? s.x : W - s.x;
        const corner = x > W * .72;
        const v = corner ? (lead + bends++) & 1 : 2;
        const mirror = corner === right ? 1 : -1, cx = mirror > 0 ? s.x : W - s.x;
        const dx = corner ? 0 : Math.max(-.12, Math.min(.12, cx - flex[v].fx));
        set(i, 0, dx, 0, cx, s.y);
        set(i, 1, mirror, 0, 1, webSpecs.length * ROWS + v * FLEX_ROWS);
        set(i, 2, .012 + .02 * h1, h2 * 6.283, 0, 0);
      } else {
        const head = s.cause === "occupant";
        // Successive strikes of a kind take different patterns.
        const v = (head ? 0 : 2) + ((lead + (head ? heads++ : blows++)) & 1);
        const a = Math.atan2(s.dirY, s.dirX) + (h1 - .5) * 1.2;
        const scale = (head ? 1 : 1.15) * (.9 + .2 * h2);
        set(i, 0, s.x, s.y, Math.cos(a), Math.sin(a));
        set(i, 1, h3 < .5 ? -scale : scale, webSpecs[v].web * scale, head ? 0 : 2, v * ROWS);
        set(i, 2, h1 * 6.283, h2 * 6.283 + h3 * 3, head ? 1.15 : 1.3, 1 + 1.2 * h3);
      }
    }
  }

  return {
    glsl: laminatedSource(),
    uniforms: { lamTable: { value: table }, lamGrain: { value: noise }, lamS: { value: S }, lamK: { value: K }, lamCull: { value: cull }, lamO: { value: O } },
    onStrike(state) { layout(state); derive(state); },
    onFrame: advance,
    reset() { mapped = line = count = 0; S.fill(0); K.fill(0); O.fill(0); },
    dispose() { cull.dispose(); table.dispose(); noise.dispose(); },
  };
};
