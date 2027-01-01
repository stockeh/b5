import { REACH, SPOKES, born } from "./laminated-web";

// A coarse map over the pane holding, per strike, the severity at which
// any of its cracks can reach each cell. Pixels beyond every crack skip
// the web evaluation entirely.

export const CULL_W = 64, CULL_H = 36;
const STEPS = 512, TAU = Math.PI * 2, BINS = 64;
let owner: Float32Array | undefined, held = -1;
const ring = new Float32Array(STEPS), warp = new Float32Array(STEPS), sway = new Float32Array(STEPS), slope = new Float32Array(STEPS);
// Per web and slot: reach and onset by radius.
const maps = new Map<number, { far: Float32Array; onset: Float32Array }>();

export function prepareCull(table: Float32Array, row: number) {
  const f = new Float32Array(SPOKES), on = new Float32Array(SPOKES * BINS).fill(9);
  for (let s = 0; s < SPOKES; s++) {
    const t = (row * SPOKES + s) * 4, end = table[t + 1], onset = table[t + 2];
    if (end <= 0) continue;
    f[s] = end;
    for (let b = 0; b < BINS && b / BINS * REACH <= end; b++) on[s * BINS + b] = born(onset, b / BINS * REACH);
  }
  const entry = { far: f, onset: on };
  maps.set(row, entry);
  return entry;
}

// Fills rows j0..j1 for one web strike whose layout sits at `o` in `S`.
export function cullWeb(out: Uint8Array, ch: number, W: number, H: number, S: Float32Array, o: number, table: Float32Array, j0 = 0, j1 = CULL_H) {
  const ox = S[o], oy = S[o + 1], cs = S[o + 2], sn = S[o + 3];
  const sc = Math.abs(S[o + 4]), fl = S[o + 4] < 0 ? -1 : 1, webR = S[o + 5] / sc, row = S[o + 7];
  const c1 = S[o + 8], c2 = S[o + 9], stretch = S[o + 10] - 1, sweep = S[o + 11];
  const map = maps.get(row) ?? prepareCull(table, row);
  const k2 = TAU / SPOKES;
  if (j0 === 0 || owner !== S || held !== o) for (let k = 0; k < STEPS; k++) {
    const th = (k + .5) / STEPS * TAU - Math.PI;
    ring[k] = 1 + .13 * Math.cos(th - c1) + .09 * Math.cos(2 * th + c2) + .05 * Math.cos(3 * th - 2 * c2) + .025 * Math.sin(7 * th + c1);
    warp[k] = th / k2 + 1.3 * Math.sin(2 * th + c1) + .7 * Math.sin(3 * th + c2) + 128;
    sway[k] = sweep * Math.sin(th + c2);
    slope[k] = 1 + (2.6 * Math.cos(2 * th + c1) + 2.1 * Math.cos(3 * th + c2) + sweep * .7 * Math.cos(th + c2)) * k2;
  }
  owner = S; held = o;
  const cw = W / CULL_W, chh = H / CULL_H, half = .5 * Math.hypot(cw, chh) / sc + .004;
  const core = Math.max(webR * 1.2, .05);
  for (let j = j0; j < j1; j++) for (let i = 0; i < CULL_W; i++) {
    const dx = (i + .5) * cw - ox, dy = (j + .5) * chh - oy;
    let qx = (cs * dx + sn * dy) / sc;
    const qy = (cs * dy - sn * dx) * fl / sc;
    if (qx > -.02) { const t = Math.min(1, (qx + .02) / .12); qx /= 1 + stretch * t * t * (3 - 2 * t); }
    const r0 = Math.sqrt(qx * qx + qy * qy);
    let v = 255;
    if (r0 - half < REACH / .7) {
      const k = Math.min(STEPS - 1, ((Math.atan2(qy, qx) + Math.PI) / TAU * STEPS) | 0);
      const r = r0 * ring[k], m = half * ring[k];
      if (r - m < core) v = 0;
      else {
        const u = warp[k] + sway[k] * Math.sqrt(r);
        const span = Math.min(12, .45 + half * Math.max(slope[k], .35) * .8 / (k2 * r0));
        const lo = r - m, b0 = Math.max(0, (lo / REACH * BINS) | 0);
        let best = 9;
        for (let s = Math.floor(u - span), e = Math.floor(u + span); s <= e; s++) {
          const q = s & (SPOKES - 1);
          if (map.far[q] > lo && b0 < BINS) best = Math.min(best, map.onset[q * BINS + b0]);
        }
        if (best <= 1) v = Math.max(0, Math.floor(best * 250) - 1);
      }
    }
    out[(j * CULL_W + i) * 4 + ch] = v;
  }
}

export function cullAll(out: Uint8Array, ch: number) {
  for (let i = ch; i < out.length; i += 4) out[i] = 0;
}
