import type { Canvas } from "./materials-canvas";
import { mix, sat, smooth, type C3, type Rand } from "./materials-core";

// Juniper sprays. Each card holds a fan of separate shoots that reach
// out to uneven lengths. Shoots and the notches between them are about
// a tenth of the card wide, and each shoot brightens from root to tip,
// so the structure survives the 24 x 24 copy used for distant bakes.

type Painter = (c: Canvas, r: Rand, v: number) => void;
const jit = (r: Rand, a = 1) => (r() - .5) * 2 * a;

interface Look {
  root: C3; body: C3; tip: C3; pale: C3;
  rough: number; trans: number;
  patchy?: number; // how unevenly bronzing falls across limbs
}
interface Shoot { x: number[]; y: number[]; z: number[]; a: number[]; len: number; w: number; depth: number; tone: number; warm: number; cool: number }

// Tapered stroke with an explicit normal field.
function stroke(c: Canvas, x0: number, y0: number, x1: number, y1: number, r0: number, r1: number, z0: number, z1: number,
                R: number, G: number, B: number, nx: number, ny: number, bend: number, rough: number, trans: number, alpha = 1, lift = 0) {
  const ex = x1 - x0, ey = y1 - y0, l2 = ex * ex + ey * ey || 1e-6, il2 = 1 / l2;
  const rm = (r0 > r1 ? r0 : r1) + 1;
  const i0 = Math.max(1, Math.floor(Math.min(x0, x1) - rm)), i1 = Math.min(c.w - 2, Math.ceil(Math.max(x0, x1) + rm));
  const j0 = Math.max(0, Math.floor(Math.min(y0, y1) - rm)), j1 = Math.min(c.h - 2, Math.ceil(Math.max(y0, y1) + rm));
  for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
    const qx = i + .5 - x0, qy = j + .5 - y0;
    let t = (qx * ex + qy * ey) * il2; t = t < 0 ? 0 : t > 1 ? 1 : t;
    const ox = qx - ex * t, oy = qy - ey * t, d = Math.sqrt(ox * ox + oy * oy), r = r0 + (r1 - r0) * t;
    const rr = r < .7 ? .7 : r;
    let cov = rr + .5 - d; if (cov <= 0) continue;
    cov = (cov > 1 ? 1 : cov) * (r < .7 ? r / .7 : 1) * alpha;
    const z = z0 + (z1 - z0) * t, o = j * c.w + i;
    if (z < c.z[o] && c.a[o] > .99) continue;
    const e = bend / rr, k = 1 + lift * t;
    let mx = nx + ox * e, my = ny + oy * e;
    const q = mx * mx + my * my; if (q > .85) { const s = Math.sqrt(.85 / q); mx *= s; my *= s; }
    c.put(o, cov, z, R * k, G * k, B * k, mx, my, rough, trans);
  }
}

// A shoot along a quadratic curve from (x, y) to (tx, ty). `bow` pushes
// the control point sideways, so limbs leave wide and turn upward.
function trace(c: Canvas, r: Rand, x: number, y: number, z: number, tx: number, ty: number, w: number, depth: number, bow: number, wander = .6): Shoot {
  const m = w * .75 + 3;
  tx = Math.min(c.w - m, Math.max(m, tx)); ty = Math.min(c.h - m, Math.max(m * .6, ty));
  const dx = tx - x, dy = ty - y, len = Math.hypot(dx, dy) || 1, n = Math.max(3, Math.round(len / 7));
  const cx = x + dx * .5 - dy / len * bow * len, cy = y + dy * .5 + dx / len * bow * len, dz = jit(r, .3) * len;
  const s: Shoot = { x: [x], y: [y], z: [z], a: [0], len, w, depth, tone: .85 + .3 * r(), warm: jit(r, .25), cool: r() };
  let off = 0;
  for (let i = 1; i <= n; i++) {
    const t = i / n, u = 1 - t; off = off * .6 + jit(r, wander) * (c.h / 100);
    const px = u * u * x + 2 * u * t * cx + t * t * tx - dy / len * off, py = u * u * y + 2 * u * t * cy + t * t * ty + dx / len * off;
    s.x.push(px); s.y.push(py); s.z.push(z + dz * t); s.a.push(Math.atan2(py - s.y[i - 1], px - s.x[i - 1]));
  }
  s.a[0] = s.a[1];
  return s;
}
const P = [0, 0, 0, 0];
function on(s: Shoot, f: number) {
  const n = s.x.length - 1, q = sat(f) * n, i = Math.min(n - 1, q | 0), t = q - i;
  P[0] = s.x[i] + (s.x[i + 1] - s.x[i]) * t; P[1] = s.y[i] + (s.y[i + 1] - s.y[i]) * t;
  P[2] = s.z[i] + (s.z[i + 1] - s.z[i]) * t; P[3] = s.a[i + 1];
  return P;
}

// Where the main shoots of each variant end, in card units (x -1..1,
// y 0..1). Uneven reaches leave deep notches around the tip, and short
// low limbs fill the base, where overlapping sprays meet.
const fans: number[][][] = [
  [[.1, 1], [-.75, .82], [.8, .7], [-1, .45], [.95, .38], [-.3, .9], [.5, .95], [-.8, .2], [.8, .18]],
  [[-.25, 1], [.55, .88], [-.9, .7], [.95, .55], [-.95, .38], [.9, .3], [.15, .8], [-.75, .17], [.7, .15]],
  [[.35, 1], [-.45, .92], [.95, .78], [-1, .6], [.85, .42], [-.85, .32], [-.05, .75], [-.7, .15], [.85, .2]],
  [[-.05, .95], [.7, .95], [-.65, .95], [1, .62], [-1, .62], [.85, .36], [-.9, .34], [-.75, .16], [.75, .16]],
];

function fan(c: Canvas, r: Rand, v: number, w: number, sides: number, sideLen: number, sideAng: number, patchy = 1): Shoot[] {
  const out: Shoot[] = [], H = c.h, X = (u: number) => c.w / 2 * (1 + u), plan = fans[v % fans.length];
  const lead = trace(c, r, c.w / 2, 1, 0, X(plan[0][0] + jit(r, .1)), H * plan[0][1], w, 0, jit(r, .08));
  out.push(lead);
  for (let i = 1; i < plan.length; i++) {
    const [u, t] = plan[i], f = Math.max(.02, Math.min(.6, (t - .25) * .75 + jit(r, .06) - .08)), p = on(lead, f);
    const k = .82 + .25 * r(), tx = X(u * k + jit(r, .08)), ty = H * Math.min(1, t * (.88 + .16 * r()));
    out.push(trace(c, r, p[0], p[1], p[2] + jit(r, 14), tx, ty, w * (.9 + .25 * r()), 1, (u > 0 ? -1 : 1) * (.06 + .1 * r())));
  }
  const n = out.length;
  for (const s of out) s.warm *= patchy;
  for (let k = 0; k < n; k++) {
    const s = out[k], cnt = Math.max(1, Math.round(sides * (.6 + .8 * r()) * s.len / (H * .6)));
    let sd = r() < .5 ? 1 : -1;
    for (let i = 0; i < cnt; i++) {
      const f0 = s.depth ? .25 : .35, f = f0 + (.85 - f0) * (i + r()) / cnt, p = on(s, f);
      const a = p[3] + sd * sideAng * (.75 + .5 * r()), L = H * sideLen * (.6 + .8 * r()) * (1.25 - .6 * f);
      const t = trace(c, r, p[0], p[1], p[2] + jit(r, 6), p[0] + Math.cos(a) * L, p[1] + Math.sin(a) * L, w * .85, 2, -sd * .08);
      t.tone = mix(t.tone, s.tone, .5); t.warm = mix(t.warm * patchy, s.warm, patchy > 1 ? .75 : .5);
      out.push(t); sd = -sd;
    }
  }
  return out;
}

const col: C3 = [0, 0, 0];
function colour(L: Look, s: Shoot, f: number, bronze: number, c: Canvas, y: number) {
  const g = smooth(0, .55, f), up = y / c.h;
  const pt = L.patchy ?? 1, b = sat(bronze + s.warm + ((f - .6) * .9 + (up - .5) * .4) / pt);
  // Growth already darkens inner sprays, so baked shading stays light.
  const k = s.tone * (.72 + .3 * g + .12 * f) * (.92 + .14 * up) * (1 + Math.max(-.18, Math.min(.18, s.z[0] / 80)));
  const t = pt > 1 ? smooth(.15, .85, b) : b;
  for (let i = 0; i < 3; i++) col[i] = mix(mix(L.root[i], L.body[i], g), L.tip[i], t) * k;
  return col;
}

function wood(c: Canvas, shoots: Shoot[], w: number) {
  for (const s of shoots) if (s.depth < 2) for (let i = 1; i < s.x.length * .6; i++) {
    const f = i / s.x.length, r = w * (s.depth ? .7 : 1.1) * (1 - f);
    stroke(c, s.x[i - 1], s.y[i - 1], s.x[i], s.y[i], r, r * .95, s.z[i - 1] - 8, s.z[i] - 8, .085, .07, .055, 0, 0, .5, .8, 0);
  }
}

// Common juniper: dense bottlebrushes of awl needles. Needles are drawn
// a little longer and stouter than life so they hold up when minified.
export const needleSpray = (L: Look, bronze: number[]): Painter => (c, r, v) => {
  const nl = c.h * .078, shoots = fan(c, r, v, nl, 2.4, .18, .7, L.patchy), bz = bronze[v % bronze.length];
  wood(c, shoots, c.h * .012);
  for (const s of shoots) {
    const n = Math.max(3, Math.round(s.len / (nl * .2))), ph0 = r() * 6.28, from = s.depth === 0 ? .04 : 0;
    // Solid heart of the brush.
    for (let i = 1; i < s.x.length; i++) {
      const f = i / (s.x.length - 1); if (f < from) continue;
      const q = colour(L, s, f, bz, c, s.y[i]), w0 = s.w * .5 * (1 - .75 * f * f);
      stroke(c, s.x[i - 1], s.y[i - 1], s.x[i], s.y[i], w0, w0 * .9, s.z[i - 1] - 4, s.z[i] - 4, q[0] * .78, q[1] * .78, q[2] * .78, 0, 0, .6, L.rough, L.trans * .6);
    }
    for (let i = 0; i < n; i++) {
      const f = from + (1 - from) * (i + r() * .7) / n, p = on(s, f), x = p[0], y = p[1], z = p[2], a = p[3];
      const ca = Math.cos(a), sa = Math.sin(a), tip = smooth(.7, 1, f);
      const q = colour(L, s, f, bz, c, y), R = q[0], G = q[1], B = q[2];
      for (let w = 0; w < 3; w++) {
        const ph = ph0 + i * 1.047 + w * 2.094 + jit(r, .4), side = Math.cos(ph), dep = Math.sin(ph);
        const open = (1.0 - .55 * tip) * (.8 + .4 * r()), co = Math.cos(open), so = Math.sin(open);
        const len = s.w * (.8 + .45 * r()) * (1 - .35 * tip);
        const dx = ca * co - sa * side * so, dy = sa * co + ca * side * so;
        const k = (.8 + .35 * r()) * (.82 + .3 * (dep * .5 + .5));
        // The brush as a whole is round; each needle tilts its own way.
        const nx = -sa * side * .55 + dx * .2, ny = ca * side * .55 + dy * .2;
        const pale = dep > .1 && r() < .3 ? .35 + .3 * r() : 0;
        stroke(c, x, y, x + dx * len, y + dy * len, nl * .13, nl * .05, z + dep * 2, z + dep * len * .6,
          mix(R, L.pale[0] * s.tone, pale) * k, mix(G, L.pale[1] * s.tone, pale) * k, mix(B, L.pale[2] * s.tone, pale) * k,
          nx, ny, .25, L.rough, L.trans * (.7 + .6 * f), 1, .25);
      }
    }
  }
};

// Rocky Mountain juniper: plumes of cord-like, scale-clad branchlets
// gathered into distinct tufts along each limb.
export const scaleSpray = (L: Look, bronze: number[]): Painter => (c, r, v) => {
  const u = c.h / 192, cw = 1.45 * u, shoots = fan(c, r, v, 12 * u, 1.7, .16, .6), bz = bronze[v % bronze.length];
  wood(c, shoots, 1.8 * u);
  const cord = (s: Shoot, x: number, y: number, z: number, a: number, len: number, f0: number, lvl: number, k: number) => {
    const st = 4.5 * u, n = Math.max(2, Math.round(len / st)), bendA = jit(r, .04);
    let sd = r() < .5 ? 1 : -1;
    for (let i = 0; i < n; i++) {
      const f = i / n, nx = x + Math.cos(a) * st, ny = y + Math.sin(a) * st;
      if (nx < 3 || ny < 2 || nx > c.w - 3 || ny > c.h - 3) return;
      const q = colour(L, s, Math.min(1, f0 + f * .45), bz + (lvl ? .1 : 0), c, y), w = cw * (1.15 - .4 * f) * (lvl ? .9 : 1.1);
      const kk = k * (i & 1 ? 1.08 : .94), ca = Math.cos(a), sa = Math.sin(a);
      const gl = s.cool > .6 ? .25 : 0;
      stroke(c, x, y, nx, ny, w * .85, w * 1.1, z, z + .4,
        mix(q[0], L.pale[0], gl) * kk, mix(q[1], L.pale[1], gl) * kk, mix(q[2], L.pale[2], gl) * kk,
        ca * .25 - sa * (lvl ? .3 * Math.sign(bendA) : 0), sa * .25 + ca * (lvl ? .3 * Math.sign(bendA) : 0), .45, L.rough, L.trans * (.7 + .6 * f));
      if (lvl < 1 && i > 0 && f < .85 && i % 2 === 0) {
        sd = -sd;
        cord(s, nx, ny, z + jit(r, 2), a + sd * (.45 + .25 * r()), len * (.45 - .3 * f) * (.7 + .6 * r()) + 3 * u, f0 + f * .3, 1, k * (.92 + .16 * r()));
      }
      x = nx; y = ny; a += bendA + jit(r, .05);
    }
  };
  for (const s of shoots) {
    const from = s.depth === 0 ? .1 : s.depth === 1 ? .05 : 0, n = Math.max(2, Math.round(s.len * (1 - from) / (5 * u)));
    for (let i = 1; i < s.x.length; i++) {
      const f = i / (s.x.length - 1); if (f < from + .1) continue;
      const q = colour(L, s, f, bz, c, s.y[i]), w0 = s.w * .38 * Math.sin(Math.PI * Math.min(.95, .15 + f * .85));
      stroke(c, s.x[i - 1], s.y[i - 1], s.x[i], s.y[i], w0, w0, s.z[i - 1] - 5, s.z[i] - 5, q[0] * .75, q[1] * .75, q[2] * .75, 0, 0, .6, L.rough, L.trans * .5);
    }
    for (let i = 0; i <= n; i++) {
      const f = from + (1 - from) * i / n, p = on(s, f), end = i === n;
      const env = .6 + .55 * Math.sin(Math.PI * Math.min(1, .3 + f * .7));
      cord(s, p[0], p[1], p[2] + jit(r, 4), p[3] + (end ? 0 : (i & 1 ? 1 : -1) * (.45 + .4 * r())), (end ? 12 : 12 + 10 * r()) * u * env, f * .7, 0, .85 + .3 * r());
    }
  }
};
