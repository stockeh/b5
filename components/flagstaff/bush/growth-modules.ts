import { PART, type BushAttachment, type BushModule, type V3 } from "./lead-types";
import type { Habit } from "./growth-species";
import { rng } from "./growth-sim";
import { WOOD, type Plant } from "./growth-types";

// Shared twig sprays. Each form grows a handful of detailed sprays once;
// plants instance them over their own skeleton (after Nanite assemblies
// and SpeedTree clusters). Sprays are expanded into `seg`, and the same
// placements are listed in `attachments`.

type R = () => number;
const TAU = Math.PI * 2;
const clamp = (x: number, a = 0, b = 1) => x < a ? a : x > b ? b : x;
const unit = (x: number, y: number, z: number): V3 => { const l = Math.sqrt(x * x + y * y + z * z) || 1; return [x / l, y / l, z / l]; };

export interface Spray extends BushModule { form: string; area: number; browsed: boolean }

function tilt(d: V3, ang: number, roll: number): V3 {
  const u = Math.abs(d[1]) < .95 ? unit(d[2], 0, -d[0]) : unit(1, 0, 0);
  const v: V3 = [d[1] * u[2] - d[2] * u[1], d[2] * u[0] - d[0] * u[2], d[0] * u[1] - d[1] * u[0]];
  const c = Math.cos(ang), s = Math.sin(ang), a = Math.cos(roll) * s, b = Math.sin(roll) * s;
  return [d[0] * c + u[0] * a + v[0] * b, d[1] * c + u[1] * a + v[1] * b, d[2] * c + u[2] * a + v[2] * b];
}

/** Frame of an attachment: local +y maps to `dir`. Before roll, local +x
 *  is normalize(cross(dir, +z)), or normalize(cross(+y, dir)) when
 *  |dir.z| >= .99, and local +z is cross(x, dir). Roll turns x toward z. */
export function frame(d: V3, roll: number, out: Float64Array) {
  const [x, y, z] = d;
  let ux: number, uy: number, uz: number;
  if (Math.abs(z) < .99) { const l = Math.hypot(x, y); ux = y / l; uy = -x / l; uz = 0; } else { const l = Math.hypot(x, z); ux = z / l; uy = 0; uz = -x / l; }
  const wx = uy * z - uz * y, wy = uz * x - ux * z, wz = ux * y - uy * x; // u × y
  const c = Math.cos(roll), s = Math.sin(roll);
  const ax = ux * c + wx * s, ay = uy * c + wy * s, az = uz * c + wz * s;
  out[0] = ax; out[1] = ay; out[2] = az; out[3] = x; out[4] = y; out[5] = z;
  out[6] = ay * z - az * y; out[7] = az * x - ax * z; out[8] = ax * y - ay * x;
}

interface Twig { pts: V3[]; kids: { at: number; twig: Twig }[]; flow: number[]; rad: number[]; depth: number; cut: boolean; len: number; hue: number; tone: number; t0: number }

const add = (a: V3, d: V3, k: number): V3 => [a[0] + d[0] * k, a[1] + d[1] * k, a[2] + d[2] * k];
const dist = (a: V3, b: V3) => Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);

/** Radius of a one-year twig near its tip, in metres. */
export const twigRadius = (h: Habit) => clamp(.0007 + h.tip * .5, .0014, .002);

function grow(h: Habit, form: string, species: number, seed: number, L: number, browsed: boolean, richness: number): Spray {
  const r: R = rng(seed);
  const opposite = h.phyllo === 0, rise = h.rise ?? .5, whip = h.angle < .5, twiggy = clamp(h.laterals / 3.5, .7, 1.2);
  const tipR = twigRadius(h), g = () => r() + r() - 1, bushy = h.bushy ?? 1, compact = bushy > 1, soft = 1 - (h.stiff ?? 0), airy = (h.air ?? 1) > 1;
  const lean = tilt([0, 1, 0], 1.5708, r() * TAU); // one side of the spray grows stronger
  const bias = .15 + .3 * r();

  // `up` is the direction shoots bend toward: along the spray axis.
  const shoot = (p: V3, d: V3, len: number, depth: number, t0: number, hue: number, tone: number): Twig => {
    const cut = browsed && depth < 2 && r() < .65;
    const full = len; if (cut) len *= .55 + .3 * r();
    const rel = len / L;
    const n = depth === 0 ? (compact ? 4 : 5) : depth === 1 ? (rel > .55 && (!compact || airy) ? 3 : 2) : rel > (airy ? .28 : compact ? .4 : .24) ? 2 : 1;
    const tw: Twig = { pts: [p], kids: [], flow: [], rad: [], depth, cut, len, hue, tone, t0 };
    let roll = r() * TAU, zig = r() < .5 ? 1 : -1;
    const side = tilt(d, 1.5708, r() * TAU);
    // Each shoot has its own curve: toward the axis, plus a sideways drift.
    const bendK = depth === 0 ? .05 : (.08 + .2 * rise + .15 * r()) * (whip ? .7 : 1) / n * 1.4 * soft;
    const drift = tilt(d, 1.5708, r() * TAU), driftK = (.04 + .14 * r()) / n * 1.5 * soft;
    const kink = .06 + h.kink * .9;
    const dirs: V3[] = [];
    for (let i = 0; i < n; i++) {
      zig = -zig;
      const k = kink * (r() < .35 ? 1.3 : .45), z = h.zig * zig * 1.2 + (i === 0 ? 0 : .05 * zig);
      const b = i === 0 && depth > 0 ? 0 : bendK, w = i === 0 ? 0 : driftK;
      d = unit(d[0] + g() * k + side[0] * z + drift[0] * w, d[1] + b + g() * k * .6 + side[1] * z + drift[1] * w, d[2] + g() * k + side[2] * z + drift[2] * w);
      p = add(p, d, len / n * (compact && depth === 0 ? .9 + .15 * r() : .8 + .4 * r()));
      tw.pts.push(p); dirs.push(d);
    }
    if (depth >= 3 || rel < .16) return tw;

    // Laterals, spaced unevenly along the shoot.
    let kids = depth === 0 ? (4 + 3.5 * twiggy) * richness * (whip ? .9 : 1) * (compact ? 1 + (bushy - 1) * .5 : 1) : depth === 1 ? (.8 + 6.5 * rel) * twiggy * richness * (whip ? .7 : 1) * bushy : rel > .22 ? 1.6 * r() * richness * bushy : 0;
    // Open sprays keep a few long shoots and drop most fine ones.
    if (airy) kids *= depth === 0 ? (whip ? .7 : .9) : depth === 1 ? .45 : 0;
    if (opposite) kids = Math.max(depth === 0 ? 2 : 0, Math.floor(kids / 2 + (compact && !(airy && depth) ? .5 : .3) + r() * .6)) * 2;
    else kids = Math.floor(kids + r());
    const nodesN = opposite ? kids / 2 : kids;
    const from = depth === 0 ? (airy ? .15 : compact ? .04 : .08) + .1 * r() : (compact ? .15 : .2) + .15 * r();
    for (let q = 0; q < nodesN; q++) {
      let u = (q + .15 + .7 * r()) / nodesN;
      if (h.acro > 0) u = 1 - Math.pow(1 - u, 1 + h.acro * .5);
      u = from + (.93 - from) * u;
      // Attach at a node or partway along a segment.
      const f = u * n, i = Math.min(n - 1, Math.floor(f)), s = f - i, pd = dirs[i];
      const a = tw.pts[i], e = tw.pts[i + 1], at: V3 = [a[0] + (e[0] - a[0]) * s, a[1] + (e[1] - a[1]) * s, a[2] + (e[2] - a[2]) * s];
      roll += opposite ? 1.5708 + g() * .4 : h.phyllo + g() * .6;
      for (let m = 0; m < (opposite ? 2 : 1); m++) {
        if (opposite && m === 1 && r() < .2) break; // one bud of the pair failed
        const ang = clamp((h.angle * 1.1 + .05) * (.7 + .6 * r()) * (1.1 - .3 * u) * (airy && !whip ? .85 : 1), .25, 1.35);
        let cd = tilt(pd, ang, roll + m * Math.PI + g() * .2);
        if (cd[1] < -.2) cd = unit(cd[0], -.2 + .3 * r(), cd[2]);
        const fav = 1 + bias * (cd[0] * lean[0] + cd[2] * lean[2]);
        // Wide spread of lengths: many short shoots, a few long ones.
        const spread = airy ? .6 + 1.0 * r() : .35 + 1.25 * Math.pow(r(), 1.3);
        const prof = depth === 0 ? (h.acro > .4 ? 1.05 - .45 * u : 1.25 - .8 * u) : 1.15 - .6 * u;
        let cl = full * (depth === 0 ? (whip ? .55 : .58) : .5) * prof * spread * fav * Math.min(1.15, h.child + .35);
        cl = airy ? Math.min(cl * 1.3, L * (depth === 0 ? .7 : .4), (1.05 - u) * full * 1.05 + L * .08) : compact ? Math.min(cl * 1.15, L * (depth === 0 ? .6 : .4), (1.05 - u) * full * .95 + L * .07) : Math.min(cl, L * (depth === 0 ? .75 : .4), (1.1 - u) * full + L * .08);
        if (compact) {
          // Stay inside the box a baked tile has to cover.
          if (cd[1] > .1) cl = Math.min(cl, (L * 1.05 - at[1]) / cd[1]);
          const hz = Math.hypot(cd[0], cd[2]);
          if (hz > .1) cl = Math.min(cl, Math.max(0, L * .5 - (at[0] * cd[0] + at[2] * cd[2]) / hz) / hz);
        }
        if (cl < L * (airy ? .2 : compact ? .12 : .07)) continue;
        tw.kids.push({ at: i, twig: shoot(at, cd, cl, depth + 1, Math.min(1, t0 + u * rel), clamp(hue + .12 + g() * .15), tone * (.92 + .16 * r())) });
      }
    }
    // Short spurs and thorns.
    const spurs = depth < 2 && !airy ? Math.min(1, h.spurs / 16) * (depth ? .8 : 3) * richness : 0;
    for (let q = Math.floor(spurs + r()); q > 0; q--) {
      const i = 1 + Math.floor(r() * (n - 1)), s = r(), a = tw.pts[i], e = tw.pts[i + 1];
      const at: V3 = [a[0] + (e[0] - a[0]) * s, a[1] + (e[1] - a[1]) * s, a[2] + (e[2] - a[2]) * s];
      const sl = Math.min(h.spurLen, L * .25) * (.6 + 1.4 * r());
      roll += 2.4;
      tw.kids.push({ at: i, twig: shoot(at, tilt(dirs[i], .8 + .5 * r(), roll), sl, 3, Math.min(1, t0 + i / n * rel), clamp(hue + .1), tone) });
    }
    // Clipped ends answer with a tuft of short shoots.
    if (cut) for (let q = 0; q < (airy ? 2 : 3); q++)
      tw.kids.push({ at: n - 1, twig: shoot(p, tilt(d, .4 + .6 * r(), roll + q * 2.1), L * (.1 + .25 * r() * r() + .05), 3, 1, clamp(hue + .3), tone) });
    return tw;
  };
  const root = shoot([0, 0, 0], [0, 1, 0], L, 0, 0, .25 + .2 * r(), .95 + .1 * r());

  // Pipe model, so every child is thinner than the wood carrying it.
  const weigh = (tw: Twig): number => {
    const n = tw.pts.length - 1;
    tw.flow = new Array(n + 1).fill(0);
    tw.flow[n] = tw.cut ? 1.3 : .7 + .4 * clamp(tw.len / (L * .3));
    for (const k of tw.kids) tw.flow[k.at] += weigh(k.twig);
    for (let i = n; i > 0; i--) tw.flow[i - 1] += tw.flow[i] + dist(tw.pts[i], tw.pts[i - 1]) / L * (airy ? (tw.depth === 0 ? 4 : 2) : 1.2);
    return tw.flow[0];
  };
  weigh(root);
  // Compress the curve so the base stays in proportion to the spray.
  const baseK = (airy ? 1.9 : compact ? 1.1 : 1.2) + .6 * L / sprayLength(h), pw = Math.min(airy ? .8 : .36, Math.log(baseK) / Math.log(Math.max(2, root.flow[0])));
  const radiusOf = (f: number, depth: number) => tipR * Math.pow(f, f < 1 ? .36 : airy && depth ? Math.min(pw, .45) : pw);
  const size2 = (tw: Twig, lim: number) => {
    tw.rad = tw.flow.map(f => Math.min(lim, radiusOf(f, tw.depth)));
    const n = tw.rad.length - 1;
    if (!tw.cut) tw.rad[n] *= .8;
    for (const k of tw.kids) size2(k.twig, tw.rad[k.at + 1] * (airy ? .7 : .9));
  };
  size2(root, 1);

  const seg: number[] = [];
  let area = 0, reach = 0;
  const emit = (tw: Twig) => {
    const n = tw.pts.length - 1;
    for (let i = 0; i < n; i++) {
      const a = tw.pts[i], b = tw.pts[i + 1], u = (i + 1) / n, t = Math.min(1, tw.t0 + u * tw.len / L);
      // Older wood near the base keeps the parent's colour.
      const young = tw.depth === 0 ? u * u : tw.depth === 1 ? .25 + .75 * (i + .5) / n : .8 + .2 * u;
      const hue = clamp(tw.hue + (1 - tw.hue) * young);
      seg.push(a[0], a[1], a[2], b[0], b[1], b[2], tw.rad[i], tw.rad[i + 1], PART.twig, tw.tone, hue, 0, tw.depth ? 3 : 2, t, 0, 0);
      area += dist(a, b) * (tw.rad[i] + tw.rad[i + 1]);
      reach = Math.max(reach, Math.hypot(b[0], b[2]));
    }
    for (const k of tw.kids) emit(k.twig);
  };
  emit(root);
  return { species, form, seg: Float32Array.from(seg), cards: new Float32Array(0), length: L, radius: reach, area, browsed };
}

export function sprayLength(h: Habit) { return clamp(.2 + h.h * .14, .22, .85) * (h.spray ?? 1); }

export function buildSprays(h: Habit, form: string, species: number, seed: number): Spray[] {
  const L = sprayLength(h), out: Spray[] = [], size = h.bushy ? .75 : clamp(.7 + h.h * .08, .8, 1.05);
  for (let i = 0; i < 8; i++) out.push(grow(h, form, species, seed * 97 + i, L * (h.bushy ? .85 + .04 * i : .7 + .08 * i), false, (.85 + .1 * (i % 4)) * size));
  if (h.browse >= .5) for (let i = 0; i < 2; i++) out.push(grow(h, form, species, seed * 97 + 50 + i, L * .9, true, size));
  return out;
}

/** Choose where sprays sit on a grown skeleton. `want` is the wood area
 *  to add and `room` the number of segments available. */
export function attach(p: Plant, h: Habit, sprays: Spray[], first: number, want: number, room: number, seed: number, maxCount = 1e9): BushAttachment[] {
  const r = rng(seed), out: BushAttachment[] = [];
  if (want <= 0 || !sprays.length) return out;
  const live = sprays.map((s, i) => i).filter(i => !sprays[i].browsed), clipped = sprays.map((s, i) => i).filter(i => sprays[i].browsed);
  const hasKid = new Uint8Array(p.branches.length);
  for (const b of p.branches) if (b.parent >= 0 && b.kind <= WOOD.twig) hasKid[b.parent] = 1;
  const L = sprayLength(h), sizeK = clamp(.75 + .25 * p.height / h.h, .8, 1.15);
  const air = h.air ?? 1, airy = air > 1;
  // Open sprays carry a stout leader; the skeleton under them is a little
  // slimmer than the wood that would really bear it.
  const give = airy ? 1.4 : 1;
  const need = Math.min(...live.map(i => sprays[i].seg[6])) * sizeK / give;
  // In an open crown sprays gather in clumps around well-lit limb ends,
  // with bare gaps between them.
  const clumps: number[] = [], cr = Math.max(.5, L * 1.25);
  if (airy) {
    const gr = rng(seed + 911), ends: [number, number, number, number][] = [];
    for (const b of p.branches) {
      if (b.dead > .3 || b.kind > WOOD.twig) continue;
      const i = b.count - 1, q = 3 * i;
      if (b.pos[q + 1] < p.height * .25) continue;
      ends.push([b.light[i] + .5 * gr() + .3 * b.pos[q + 1] / p.height, b.pos[q], b.pos[q + 1], b.pos[q + 2]]);
    }
    ends.sort((a, b) => b[0] - a[0]);
    for (const [, x, y, z] of ends) {
      let free = true;
      for (let k = 0; k < clumps.length && free; k += 4) free = Math.hypot(x - clumps[k], y - clumps[k + 1], z - clumps[k + 2]) > cr * 2.1;
      if (free) clumps.push(x, y - cr * .3, z, cr * (.8 + .5 * gr()));
    }
  }
  const gap = (x: number, y: number, z: number, k = 1) => {
    if (!clumps.length) return false;
    for (let c = 0; c < clumps.length; c += 4) {
      const dx = x - clumps[c], dy = (y - clumps[c + 1]) * .65, dz = z - clumps[c + 2], R = clumps[c + 3] * k;
      if (dx * dx + dy * dy + dz * dz < R * R) return false;
    }
    return true;
  };
  const hedged = clipped.length > 0 && p.traits.browse > .5;
  // Candidate sites: tips first, then along recent wood stout enough to carry a spray.
  const cb: number[] = [], ci: number[] = [], cw: number[] = [];
  let sum = 0;
  const lim = Math.max(h.tip * 12, need * 5);
  for (const b of p.branches) {
    if (b.dead > .3 || b.kind === WOOD.spur || b.kind === WOOD.thorn) continue;
    for (let i = 1; i < b.count; i++) {
      const q = 3 * i, y = b.pos[q + 1];
      if ((b.radius[i] > lim && b.youth[i] < .5) || (b.parent < 0 && y < p.height * (h.mound ? .12 : .25))) continue;
      if (y < Math.min(.15, p.height * .12)) continue;
      const tip = i === b.count - 1;
      if (tip && hasKid[b.id] && b.kind === WOOD.limb) continue;
      if (tip && b.broken && !hedged) continue;
      if (!tip && b.radius[i - 1] < need * .75) continue;
      if (tip && b.kind === WOOD.twig && b.length < L * .3) continue;
      const sl = Math.hypot(b.pos[q] - b.pos[q - 3], y - b.pos[q - 2], b.pos[q + 2] - b.pos[q - 1]);
      if (gap(b.pos[q], y, b.pos[q + 2], 1.15)) continue;
      const l = b.light[i], w = ((tip ? 1 : 0) + 4 * sl / L) * (airy ? .15 + 2.2 * l * l * l : .7 + .6 * l) * (b.kind === WOOD.sucker ? .5 : 1);
      cb.push(b.id); ci.push(tip ? -i : i); cw.push(w); sum += w;
    }
  }
  if (!cb.length) return out;
  // Horizontal reach of the bulk of the crown, ignoring stray shoots.
  const far = cb.map((id, q) => { const P = p.branches[id].pos, o = 3 * Math.abs(ci[q]); return Math.hypot(P[o], P[o + 2]); }).sort((a, b) => a - b);
  const edge = Math.min(p.radius, far[Math.floor(far.length * .97)] + L * .2);
  const per = live.reduce((s, i) => s + sprays[i].seg.length / 16, 0) / live.length;
  const meanA = live.reduce((s, i) => s + sprays[i].area, 0) / live.length * air;
  const rise = h.rise ?? .5;
  let got = 0, segs = 0, n = Math.min(want / (meanA * sizeK * sizeK * .85), room / per, maxCount);
  // Occupancy of the crown, so sprays fill gaps before they pile up.
  const cell = L * .45, occ = new Map<number, number>();
  const key = (x: number, y: number, z: number) => (Math.floor(x / cell) + 64) + 128 * (Math.floor(y / cell) + 64 + 128 * (Math.floor(z / cell) + 64));
  // Systematic sampling keeps coverage even; later passes top up.
  for (let pass = 0; pass < 6 && n >= 1; pass++) {
    const before = got, placed = out.length;
    const step = sum / n;
    let acc = r() * step;
    for (let q = 0; q < cb.length; q++) {
      acc -= cw[q];
      if (acc >= 0) continue;
      const i0 = Math.abs(ci[q]), tip = ci[q] < 0;
      while (acc < 0) {
        acc += step;
        let b = p.branches[cb[q]];
        const P0 = b.pos, o0 = 3 * i0, broken = b.broken;
        const reachOut = Math.hypot(P0[o0], P0[o0 + 2]) / p.radius + P0[o0 + 1] / p.height * .6;
        const clip = clipped.length > 0 && P0[o0 + 1] < 1.9 && ((broken && tip) || r() < (p.traits.browse - .3) * 1.3 * clamp((reachOut - .5) * 1.6));
        const set = clip ? clipped : live;
        // Shorter sprays in the shaded interior.
        const light = b.light[i0];
        let m = set[Math.min(set.length - 1, Math.floor((r() * .75 + light * .25) * set.length))];
        let scale = sizeK * (h.bushy ? .9 + .2 * r() : .85 + .3 * r()) * (tip ? 1 : .92) * (.9 + .15 * light);
        let at: V3, d: V3, host: number, j = i0;
        const follow = tip && !broken && (pass === 0 || r() < .4);
        if (follow) {
          // Start back along the limb so the spray clothes it and only
          // its end passes the old tip. Go further back if the wood is thin.
          let back = sprays[m].length * scale * ((h.bushy ? .4 : .6) + .25 * r());
          const want0 = sprays[m].seg[6] * scale / give;
          let P = b.pos;
          at = [P[o0], P[o0 + 1], P[o0 + 2]]; host = b.radius[j];
          for (let guard = 0; guard < 24 && (back > 0 || host < want0 * .9); guard++) {
            if (j === 0) { if (b.parent < 0) break; j = b.at; b = p.branches[b.parent]; P = b.pos; if (j === 0) continue; }
            const e = 3 * j, sx = P[e] - P[e - 3], sy = P[e + 1] - P[e - 2], sz = P[e + 2] - P[e - 1], sl = Math.hypot(sx, sy, sz) || 1e-6;
            const f = back > 0 && host >= want0 * .9 ? Math.min(1, back / sl) : 1;
            at = [P[e] - sx * f, P[e + 1] - sy * f, P[e + 2] - sz * f];
            host = b.radius[j] + (b.radius[j - 1] - b.radius[j]) * f;
            back -= sl; if (f >= 1) j--;
          }
          const ch = unit(P0[o0] - at[0], P0[o0 + 1] - at[1], P0[o0 + 2] - at[2]);
          d = ch[0] || ch[1] || ch[2] ? ch : unit(P0[o0] - P0[o0 - 3], P0[o0 + 1] - P0[o0 - 2], P0[o0 + 2] - P0[o0 - 1]);
          d = tilt(d, .05 + .3 * r(), r() * TAU);
        } else {
          const P = b.pos, f = tip ? 0 : r() * .9;
          const sx = P[o0] - P[o0 - 3], sy = P[o0 + 1] - P[o0 - 2], sz = P[o0 + 2] - P[o0 - 1];
          at = [P[o0] - sx * f, P[o0 + 1] - sy * f, P[o0 + 2] - sz * f];
          host = b.radius[i0] + (b.radius[i0 - 1] - b.radius[i0]) * f;
          d = tilt(unit(sx, sy, sz), tip ? .1 + .3 * r() : h.angle * (.7 + .6 * r()), r() * TAU);
        }
        const out2 = Math.hypot(at[0], at[2]) || 1;
        // Lean outward and toward the species' preferred elevation.
        const ow = follow ? .05 : .2, up = follow ? .2 : .45;
        d = unit(d[0] + at[0] / out2 * ow, d[1] + (rise - d[1]) * up + (d[1] < -.3 ? .4 : 0), d[2] + at[2] / out2 * ow);
        let len = sprays[m].length;
        if (d[1] < 0) scale = Math.min(scale, Math.max(.6, at[1] / (-d[1] * len + len * .4)));
        // Keep sprays near the grown silhouette.
        const ex = at[0] + d[0] * len * scale, ey = at[1] + d[1] * len * scale, ez = at[2] + d[2] * len * scale;
        const over = Math.max(ey - p.height - (h.bushy ? .2 : 0), Math.hypot(ex, ez) - Math.max(edge, Math.hypot(P0[o0], P0[o0 + 2]) + len * .15));
        if (over > 0) scale *= Math.max(.7, 1 - over / (len * scale));
        // A spray is never stouter than the limb it grows from.
        const fit = host * (follow ? 1.1 : .95) * give;
        if (sprays[m].seg[6] * scale > fit) {
          let best = m;
          for (const k of set) if (sprays[k].seg[6] < sprays[best].seg[6]) best = k;
          m = best; len = sprays[m].length;
          scale = Math.min(scale, fit / sprays[m].seg[6]);
          if (scale < .65) continue;
        }
        const mid = len * scale * .6, ck = key(at[0] + d[0] * mid, at[1] + d[1] * mid, at[2] + d[2] * mid), used = occ.get(ck) ?? 0;
        if (gap(at[0] + d[0] * mid, at[1] + d[1] * mid, at[2] + d[2] * mid)) continue;
        if (used > pass + (airy ? 1 : 0) && pass < (airy ? 6 : 5)) continue;
        const cost = sprays[m].seg.length / 16;
        if (segs + cost > room || out.length >= maxCount) return out;
        // Each spray has its own brightness and share of young colour.
        const att: Placed = { module: first + m, at, dir: d, roll: r() * TAU, scale, unit: b.cluster, along: b.along[Math.max(0, j)],
          tone: .85 + .3 * r(), hue: (r() - .5) * .3 + (light - .6) * .15 };
        occ.set(ck, used + 1);
        segs += cost; got += sprays[m].area * scale * scale * air;
        out.push(att);
      }
    }
    if (got >= want * .95) break;
    if (out.length === placed) { if (pass >= 4) break; continue; }
    n = Math.min(400, (want - got) / ((got - before) / (out.length - placed)) * 1.2);
  }
  return out;
}
export interface Placed extends BushAttachment { along: number; tone: number; hue: number }

/** Write expanded sprays into `seg` from float offset `o`. Sprays scale
 *  uniformly, radii included, as a baked card of the module would. */
export function expand(list: BushAttachment[], all: Spray[], seg: Float32Array, o: number, tone: number[], hue: number[], useed: number[]) {
  const F = new Float64Array(9);
  for (const a of list) {
    const s = all[a.module].seg;
    if (o + s.length > seg.length) break;
    frame(a.dir, a.roll, F);
    const k = a.scale, [x, y, z] = a.at, t0 = (a as Placed).along ?? .7, u = a.unit, pl = a as Placed, tn = tone[u] * (pl.tone ?? 1), hu = hue[u] + (pl.hue ?? 0), sd = useed[u];
    for (let i = 0; i < s.length; i += 16, o += 16) {
      for (let e = 0; e < 6; e += 3) {
        const px = s[i + e] * k, py = s[i + e + 1] * k, pz = s[i + e + 2] * k;
        seg[o + e] = x + F[0] * px + F[3] * py + F[6] * pz;
        seg[o + e + 1] = Math.max(.02, y + F[1] * px + F[4] * py + F[7] * pz);
        seg[o + e + 2] = z + F[2] * px + F[5] * py + F[8] * pz;
      }
      seg[o + 6] = s[i + 6] * k; seg[o + 7] = s[i + 7] * k; seg[o + 8] = PART.twig;
      seg[o + 9] = s[i + 9] * tn; seg[o + 10] = clamp(s[i + 10] + hu);
      seg[o + 11] = u; seg[o + 12] = s[i + 12]; seg[o + 13] = Math.min(1, t0 + (1 - t0) * s[i + 13] * .8 + .02); seg[o + 14] = sd;
    }
  }
  return o;
}
