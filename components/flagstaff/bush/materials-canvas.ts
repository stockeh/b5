import { mix, sat, shared, smooth, type C3 } from "./materials-core";

// A small depth-buffered painter for sprite cards. x runs right and y
// runs from the card's base (0) to its tip. Each texel keeps colour,
// coverage, a tangent normal, roughness and transmission.

export interface Surf { c: C3; rough: number; trans: number }

const NZ = 256;
let fine: Float32Array, mid: Float32Array, broad: Float32Array;
export function initNoise() {
  fine = shared(NZ, 64, 64, 2, .7, 5); mid = shared(NZ, 16, 16, 3, .6, 6); broad = shared(NZ, 5, 5, 3, .55, 7);
}
export const nFine = (x: number, y: number) => fine[((y | 0) & 255) * NZ + ((x | 0) & 255)];
export const nMid = (x: number, y: number) => mid[((y | 0) & 255) * NZ + ((x | 0) & 255)];
export const nBroad = (x: number, y: number) => broad[((y | 0) & 255) * NZ + ((x | 0) & 255)];

export interface Leaf {
  x: number; y: number; ang: number; len: number; wid: number; z: number;
  // Half width (0..1) at t along the blade.
  shape: (t: number) => number;
  c: C3; c2?: C3; vein?: C3; rough: number; trans: number;
  curl?: number;     // >0 edges roll toward the viewer, <0 away
  twist?: number;    // asymmetric fold
  bend?: number;     // sideways curve of the midrib, in half widths
  veins?: number;    // secondary vein pairs
  slope?: number;    // how steeply veins run forward
  palmate?: number;
  teeth?: number; tooth?: number;
  wear?: number;     // ragged margins and holes
  mottle?: number;
  crinkle?: number;
  seed?: number;
  thick?: number;
  rough2?: number;   // irregularity of the outline and tears
  // Palmate blade: radius (0..1) by angle from the midrib, 0..pi.
  polar?: (a: number) => number;
}

export class Canvas {
  w: number; h: number;
  a: Float32Array; z: Float32Array; c: Float32Array; n: Float32Array; m: Float32Array;
  constructor(w: number, h: number) {
    this.w = w; this.h = h;
    const N = w * h;
    this.a = new Float32Array(N); this.z = new Float32Array(N).fill(-1e9);
    this.c = new Float32Array(N * 3); this.n = new Float32Array(N * 2); this.m = new Float32Array(N * 2);
  }

  put(o: number, cov: number, z: number, r: number, g: number, b: number, nx: number, ny: number, rough: number, trans: number) {
    if (cov <= .004) return;
    const a0 = this.a[o];
    if (a0 === 0 || (cov >= 1 && z >= this.z[o])) {
      const i = o * 3, k = o * 2;
      this.c[i] = r; this.c[i + 1] = g; this.c[i + 2] = b; this.n[k] = nx; this.n[k + 1] = ny; this.m[k] = rough; this.m[k + 1] = trans;
      this.a[o] = cov; this.z[o] = z; return;
    }
    let t: number;
    if (z >= this.z[o]) t = cov / (cov + a0 * (1 - cov));
    else { if (a0 > .99) return; t = cov * (1 - a0) / (a0 + cov * (1 - a0)); }
    const c = this.c, n = this.n, m = this.m, i = o * 3, k = o * 2;
    c[i] += (r - c[i]) * t; c[i + 1] += (g - c[i + 1]) * t; c[i + 2] += (b - c[i + 2]) * t;
    n[k] += (nx - n[k]) * t; n[k + 1] += (ny - n[k + 1]) * t;
    m[k] += (rough - m[k]) * t; m[k + 1] += (trans - m[k + 1]) * t;
    this.a[o] = a0 + cov * (1 - a0);
    if (z > this.z[o] && (cov > .5 || a0 === 0)) this.z[o] = z;
  }

  // Tapered round stem. `grain` modulates colour along its length.
  tube(x0: number, y0: number, x1: number, y1: number, r0: number, r1: number, z0: number, z1: number, s: Surf,
       k = 1, alpha = 1, tilt = 0) {
    const ex = x1 - x0, ey = y1 - y0, l2 = ex * ex + ey * ey || 1e-6, l = Math.sqrt(l2);
    const rm = Math.max(r0, r1, .5) + 1;
    const i0 = Math.max(0, Math.floor(Math.min(x0, x1) - rm)), i1 = Math.min(this.w - 1, Math.ceil(Math.max(x0, x1) + rm));
    const j0 = Math.max(0, Math.floor(Math.min(y0, y1) - rm)), j1 = Math.min(this.h - 1, Math.ceil(Math.max(y0, y1) + rm));
    const dx = ex / l, dy = ey / l;
    const steep = Math.abs(ey) > rm;
    for (let j = j0; j <= j1; j++) {
     let ia = i0, ib = i1;
     if (steep) {
       // Only the span of this row the stem can reach.
       const ta = sat((j - rm - y0) / ey), tb = sat((j + 1 + rm - y0) / ey), xa = x0 + ex * ta, xb = x0 + ex * tb;
       ia = Math.max(i0, Math.floor(Math.min(xa, xb) - rm)); ib = Math.min(i1, Math.ceil(Math.max(xa, xb) + rm));
     }
     for (let i = ia; i <= ib; i++) {
      const qx = i + .5 - x0, qy = j + .5 - y0;
      let t = (qx * ex + qy * ey) / l2; t = t < 0 ? 0 : t > 1 ? 1 : t;
      const ox = qx - ex * t, oy = qy - ey * t, d = Math.sqrt(ox * ox + oy * oy), r = r0 + (r1 - r0) * t;
      const rr = r < .6 ? .6 : r;
      let cov = rr + .5 - d; if (cov <= 0) continue;
      cov = (cov > 1 ? 1 : cov) * (r < .6 ? r / .6 : 1) * alpha;
      const e = Math.min(.95, d / rr) / (d || 1);
      const g = k * (1 + fine[((j + 300) & 255) * NZ + ((i + 300) & 255)] * .12);
      const dn = d < rr ? d / rr : 1;
      this.put(j * this.w + i, cov, z0 + (z1 - z0) * t + rr * Math.sqrt(1 - dn * dn),
        s.c[0] * g, s.c[1] * g, s.c[2] * g, ox * e * .9 + dx * tilt, oy * e * .9 + dy * tilt, s.rough, s.trans);
     }
    }
  }

  // Ellipsoid, long axis along `ang`.
  ball(x: number, y: number, rx: number, ry: number, ang: number, z: number, s: Surf, k = 1, bump = 0, alpha = 1, point = 0) {
    const ca = Math.cos(ang), sa = Math.sin(ang), R = Math.max(rx, ry) + 1;
    const i0 = Math.max(0, Math.floor(x - R)), i1 = Math.min(this.w - 1, Math.ceil(x + R));
    const j0 = Math.max(0, Math.floor(y - R)), j1 = Math.min(this.h - 1, Math.ceil(y + R));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const qx = i + .5 - x, qy = j + .5 - y;
      const v = (qx * ca + qy * sa) / ry;
      const wsc = point ? Math.max(.15, 1 - point * Math.max(0, v + .2)) : 1;
      const u = (-qx * sa + qy * ca) / (rx * wsc);
      let d = Math.sqrt(u * u + v * v);
      const nz = bump ? nMid(i * 3 + x * 7 + 900, j * 3 + y * 5 + 900) : 0;
      d += nz * bump * .25;
      const cov = sat((1 - d) * Math.min(rx, ry) + .5) * alpha;
      if (cov <= 0) continue;
      const dd = Math.min(.97, d), f = d > 1e-4 ? dd / d : 0;
      let nu = u * f, nv = v * f;
      if (bump) { nu += nFine(i * 2 + 500, j * 2 + 500) * bump; nv += nFine(j * 2 + 700, i * 2 + 400) * bump; }
      const g = k * (1 + nz * bump * .8);
      this.put(j * this.w + i, cov, z + Math.min(rx, ry) * Math.sqrt(1 - dd * dd), s.c[0] * g, s.c[1] * g, s.c[2] * g,
        nv * ca - nu * sa, nv * sa + nu * ca, s.rough, s.trans);
    }
  }

  leaf(L: Leaf) {
    if (L.polar) return this.palm(L);
    const ca = Math.cos(L.ang), sa = Math.sin(L.ang);
    const curl = L.curl ?? .3, twist = L.twist ?? 0, bend = L.bend ?? 0, nv = L.veins ?? 6, slope = L.slope ?? .8;
    const wear = L.wear ?? 0, mottle = L.mottle ?? .3, crinkle = L.crinkle ?? .2, teeth = L.teeth ?? 0, tooth = L.tooth ?? 0;
    const sd = (L.seed ?? 0) * 97.3 + 1000, c2 = L.c2 ?? L.c, vc = L.vein ?? L.c, thick = L.thick ?? 1;
    const squeeze = 1 - .3 * Math.min(1, Math.abs(curl));
    // Profile lookup.
    const P = 64, prof = new Float32Array(P + 1);
    for (let i = 0; i <= P; i++) prof[i] = Math.max(0, L.shape(i / P));
    const ext = L.wid * (1.3 + Math.abs(bend));
    const xs = [L.x - sa * ext, L.x + sa * ext, L.x + ca * L.len - sa * ext, L.x + ca * L.len + sa * ext];
    const ys = [L.y + ca * ext, L.y - ca * ext, L.y + sa * L.len + ca * ext, L.y + sa * L.len - ca * ext];
    const i0 = Math.max(0, Math.floor(Math.min(...xs))), i1 = Math.min(this.w - 1, Math.ceil(Math.max(...xs)));
    const j0 = Math.max(0, Math.floor(Math.min(...ys))), j1 = Math.min(this.h - 1, Math.ceil(Math.max(...ys)));
    const palm = L.palmate ?? 0, irr = L.rough2 ?? 0;
    const tearT = .3 + ((L.seed ?? 0) * 7.31 % .45), tearS = (L.seed ?? 0) * 3.7 % 1 < .5 ? -1 : 1, tear2 = .25 + ((L.seed ?? 0) * 3.13 % .5);
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const qx = i + .5 - L.x, qy = j + .5 - L.y;
      const along = qx * ca + qy * sa, t = along / L.len;
      if (t <= 0 || t >= 1) continue;
      const across = (-qx * sa + qy * ca) - bend * L.wid * Math.sin(t * 3.1416) ;
      const side = across < 0 ? -1 : 1, ax = Math.abs(across);
      const pf = t * P, pi = pf | 0;
      let hw = (prof[pi] + (prof[pi + 1] - prof[pi]) * (pf - pi)) * L.wid * squeeze * (1 + side * twist * .35);
      if (teeth) { const f = t * teeth + (side > 0 ? .3 : 0); hw *= 1 - tooth * (1 - (f - Math.floor(f))); }
      const tex = along * 1.3 + sd, tey = across * 1.3 + sd * 1.7;
      if (wear) hw *= 1 - wear * sat(nMid(tex * .7, side * 40 + sd) * 1.6 + .1) * .6;
      if (irr) {
        hw *= 1 - irr * sat(.12 + .45 * nBroad(t * 160 + sd, side * 60 + sd));
        // Splits running in along a vein.
        const q = along - ax * slope * .8;
        const d1 = Math.abs(q - tearT * L.len + L.wid * .4), d2 = Math.abs(q - tear2 * L.len + L.wid * .4);
        const wdt = (side === tearS ? d1 : d2 * 1.6), reach = ax / Math.max(hw, 1);
        if (irr > .45 && reach > .5 && wdt < (reach - .5) * L.len * .07 * irr) continue;
      }
      let cov = sat(hw - ax + .5);
      if (cov <= 0) continue;
      const u = Math.min(1, ax / Math.max(hw, .5));
      if (wear > .4) {
        const hole = nMid(tex * .8 + 50, tey * .8) - (.9 - wear * .6);
        if (hole > 0 && u > .15) { cov *= sat(1 - hole * 12); if (cov <= 0) continue; }
      }
      // Venation.
      const midw = Math.max(.6, L.wid * .06 * (1 - t * .8)) * thick;
      let vein = sat(midw + .5 - ax), pillow = 0, vn = 0;
      if (palm) {
        const ang = Math.atan2(across, along + L.len * .02), sp = 2.6 / palm;
        const q = ang / sp, f = q - Math.round(q), dist = Math.abs(f) * sp * Math.sqrt(along * along + across * across);
        vein = Math.max(vein, sat(midw * .8 + .5 - dist) * (1 - t * .6));
        pillow = Math.abs(f) * 2; vn = f * 2;
      } else if (nv) {
        const q = (along - ax * slope - ax * u * .5) / L.len * nv + (side > 0 ? .4 : 0) + nBroad(along + sd, across + sd) * .5;
        const f = q - Math.floor(q), dist = Math.min(f, 1 - f) * L.len / nv / Math.sqrt(1 + slope * slope);
        vein = Math.max(vein * 1, sat(midw * .55 + .4 - dist) * (1 - u * .7) * .8);
        pillow = Math.sin(f * 3.1416); vn = Math.cos(f * 3.1416);
      }
      const mo = nBroad(tex * .9, tey * .9), cr = nMid(tex * 1.2, tey * 1.2), cr2 = nMid(tey * 1.2 + 90, tex * 1.2);
      const fn = nFine(tex, tey);
      const bl = sat(.5 + mo * 1.6 * mottle * 2 + (u - .5) * mottle);
      // Rolled margins show the paler underside.
      const under = curl > .6 ? smooth(.75, .95, u) * .5 : 0;
      // Twisted blades show their paler, duller underside past the fold.
      const flip = irr ? smooth(.5, 1.1, twist * side * (t - .3) * 3 + u * .5) * .6 : 0;
      const g = (1 + fn * .08 + cr * .12 * (crinkle + .3)) * (1 - .12 * (1 - pillow) * (nv || palm ? 1 : 0)) * (1 + under * .3) * (flip ? 1.18 : 1) * (1 - irr * .25 * smooth(.7, 1, u));
      const r = mix(mix(L.c[0], c2[0], bl), vc[0], vein * .6) * g;
      const gg = mix(mix(L.c[1], c2[1], bl), vc[1], vein * .6) * g;
      const b = mix(mix(L.c[2], c2[2], bl), vc[2], vein * .6) * g;
      // Normal in leaf space: across and along.
      let na = -side * curl * (.25 + .85 * u) * .8 + twist * (.5 + irr * (t - .5) * 2) + cr * crinkle;
      let nl = vn * .18 * (1 - u * .5) + cr2 * crinkle + (t - .4) * .5 * Math.abs(curl) ;
      na += side * vein * .15 * (ax < midw + 1 ? 1 : 0);
      const len2 = na * na + nl * nl; if (len2 > .9) { const s = Math.sqrt(.9 / len2); na *= s; nl *= s; }
      const z = L.z + curl * u * u * L.wid * .5 + pillow * .5;
      this.put(j * this.w + i, cov, z, r, gg, b, nl * ca - na * sa, nl * sa + na * ca,
        sat(L.rough + fn * .08 + vein * .1), L.trans * (1 - .65 * vein) * (.75 + .35 * pillow + .2 * u) * (1 - under));
    }
  }

  palm(L: Leaf) {
    const ca = Math.cos(L.ang), sa = Math.sin(L.ang), curl = L.curl ?? .3, twist = L.twist ?? 0;
    const wear = L.wear ?? 0, mottle = L.mottle ?? .3, crinkle = L.crinkle ?? .2, sd = (L.seed ?? 0) * 97.3 + 1000;
    const c2 = L.c2 ?? L.c, vc = L.vein ?? L.c;
    const P = 96, prof = new Float32Array(P + 1);
    let wide = .1;
    for (let i = 0; i <= P; i++) { const a = i / P * Math.PI; prof[i] = L.polar!(a); wide = Math.max(wide, prof[i] * Math.sin(a)); }
    const lobes = L.palmate ?? 5, sp = lobes === 3 ? 1.05 : .95, R = L.len * .78, kx = Math.min(1.1, L.wid / (R * wide)), E = R * 1.2 * Math.max(kx, 1), ox = L.x + ca * L.len * .2, oy = L.y + sa * L.len * .2;
    const i0 = Math.max(0, Math.floor(ox - E)), i1 = Math.min(this.w - 1, Math.ceil(ox + E));
    const j0 = Math.max(0, Math.floor(oy - E)), j1 = Math.min(this.h - 1, Math.ceil(oy + E));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const qx = i + .5 - ox, qy = j + .5 - oy, al = qx * ca + qy * sa;
      let ac = -qx * sa + qy * ca; const side = ac < 0 ? -1 : 1;
      ac /= kx * (1 + side * twist * .3);
      const d = Math.sqrt(al * al + ac * ac), ang = Math.atan2(Math.abs(ac), al);
      const pf = Math.min(P - .001, ang / Math.PI * P), pi = pf | 0;
      let rad = (prof[pi] + (prof[pi + 1] - prof[pi]) * (pf - pi)) * R;
      const tex = al * 1.3 + sd, tey = ac * 1.3 + sd * 1.7;
      if (L.teeth) { const f = ang * L.teeth / 3.1416 + side * .3 + 10; rad *= 1 - (L.tooth ?? .05) * (f - Math.floor(f)); }
      if (wear) rad *= 1 - wear * sat(nMid(ang * 30 + side * 50 + sd, sd) * 1.6 + .1) * .35;
      const irr = L.rough2 ?? 0;
      if (irr) {
        rad *= 1 - irr * (.15 + .4 * nBroad(ang * 60 + side * 70 + sd, sd));
        const ta = .5 + ((L.seed ?? 0) * 1.7 % 1.2);
        if (irr > .45 && side > 0 && d > rad * .55 && Math.abs(ang - ta) * d < (d / rad - .55) * R * .1 * irr) continue;
      }
      let cov = sat(rad - d + .5); if (cov <= 0) continue;
      const u = Math.min(1, d / Math.max(rad, 1));
      if (wear > .4) { const hole = nMid(tex * .8 + 50, tey * .8) - (.95 - wear * .6); if (hole > 0 && u > .2) { cov *= sat(1 - hole * 12); if (cov <= 0) continue; } }
      const q = Math.min((lobes - 1) / 2, Math.round(ang / sp)), off = (ang - q * sp) * d * (q === 0 ? side : 1);
      const vw = Math.max(.5, R * .035 * (1 - u * .8));
      let vein = sat(vw + .5 - Math.abs(off));
      const sq = (d - Math.abs(off) * 1.2) / (R * .16), f = sq - Math.floor(sq);
      vein = Math.max(vein, sat(.9 - Math.min(f, 1 - f) * R * .16) * .45 * (1 - u * .5));
      const pillow = Math.sin(f * 3.1416);
      const mo = nBroad(tex * .9, tey * .9), cr = nMid(tex * 1.2, tey * 1.2), cr2 = nMid(tey * 1.2 + 90, tex * 1.2), fn = nFine(tex, tey);
      const bl = sat(.5 + mo * 3.2 * mottle + (u - .5) * mottle), g = (1 + fn * .08 + cr * .12 * (crinkle + .3)) * (.9 + .1 * pillow);
      let na = -side * curl * Math.min(1, Math.abs(ac) / (R * .6)) * .8 + twist * .5 + cr * crinkle + Math.sign(off) * side * .12 * (1 - pillow);
      let nl = (al / R - .3) * curl * -.6 + cr2 * crinkle + Math.cos(f * 3.1416) * .12;
      const l2 = na * na + nl * nl; if (l2 > .9) { const k = Math.sqrt(.9 / l2); na *= k; nl *= k; }
      this.put(j * this.w + i, cov, L.z + curl * u * u * R * .3 + pillow * .5,
        mix(mix(L.c[0], c2[0], bl), vc[0], vein * .6) * g, mix(mix(L.c[1], c2[1], bl), vc[1], vein * .6) * g, mix(mix(L.c[2], c2[2], bl), vc[2], vein * .6) * g,
        nl * ca - na * sa, nl * sa + na * ca, sat(L.rough + fn * .08 + vein * .1), L.trans * (1 - .65 * vein) * (.75 + .35 * pillow + .2 * u));
    }
  }
}
