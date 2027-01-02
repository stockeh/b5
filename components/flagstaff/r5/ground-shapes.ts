import { g5Random } from "./ground-field";

// Low-poly debris shapes on one shared topology, so a single instanced
// draw can show any of them. Each shape fills PATCHES grids of U x V
// quads. Shapes are one unit long along x and rest on y = 0.

export const PATCHES = 8;
// Patches and quads per patch for large pieces up close, large pieces
// farther off and small pieces. Coarser levels draw fewer patches.
export const DETAIL = [{ u: 4, v: 5, n: PATCHES }, { u: 3, v: 3, n: 6 }, { u: 3, v: 3, n: 4 }];
export type Detail = (typeof DETAIL)[number];
export const shapeVerts = (d: Detail) => d.n * (d.u + 1) * (d.v + 1);
// Three texels per vertex: position + occlusion, normal + accent, uv + layer + spare.
export const TEXELS = 3;

export const STONE = 0, WOOD = 1, CONE = 2;
// Shape ids.
export const SHAPES = { stone: [0, 1, 2, 3], limb: [4, 5, 6, 7], twig: [8, 9], cone: [10, 11], flake: [12, 13], twigs: [14, 15] };
export const SHAPE_COUNT = 16;

type V3 = [number, number, number];
interface Vert { p: V3; n?: V3; uv: [number, number]; ao: number; accent: number }
type Grid = (u: number, v: number) => Vert;

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: V3, b: V3, k = 1): V3 => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a: V3): V3 => { const l = Math.hypot(a[0], a[1], a[2]); return l > 1e-9 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 1, 0]; };
const mix = (a: V3, b: V3, t: number): V3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

// Index order shared by every shape. Grids run u across and v along,
// and face outward when cross(du, dv) points out.
export function shapeIndex({ u: U, v: V, n }: Detail) {
  const out: number[] = [], PATCH_VERTS = (U + 1) * (V + 1);
  for (let k = 0; k < n; k++) for (let j = 0; j < V; j++) for (let i = 0; i < U; i++) {
    const a = k * PATCH_VERTS + j * (U + 1) + i, b = a + 1, c = a + U + 1, d = c + 1;
    out.push(a, b, d, a, d, c);
  }
  return out;
}

// Patches of the level being built.
let budget = PATCHES;

// A closed body from every patch: half of them around, two along.
function body(f: (around: number, along: number, patch: number) => Vert): Grid[] {
  const around = budget / 2;
  return Array.from({ length: budget }, (_, k) => {
    const ku = k % around, kv = Math.floor(k / around);
    return (u: number, v: number) => f((ku + u) / around, (kv + v) / 2, k);
  });
}

// Fractured stone: an irregular polyhedron of cutting planes around a
// squashed core, leaning to one side.
function stone(seed: number, ext: V3, cuts: number, depth: number, lean: number, round = 0): Grid[] {
  const r = g5Random(seed);
  const planes: [V3, number][] = [];
  const top = r() * 6.283;
  planes.push([norm([Math.cos(top) * lean, 1, Math.sin(top) * lean]), .62 + .2 * r()]);
  for (let c = 0; c < cuts; c++) {
    const a = (c + r() * .9) / cuts * Math.PI * 2, e = c % 2 ? .45 + .5 * r() : -.1 + .35 * r();
    planes.push([norm([Math.cos(a) * Math.cos(e), Math.sin(e), Math.sin(a) * Math.cos(e)]), depth + .3 * r()]);
  }
  const ph = [r() * 6, r() * 6, r() * 6, r() * 6];
  const shape = (d: V3): V3 => {
    let s = 1.25;
    for (const [n, o] of planes) { const c = dot(n, d); if (c > .05) s = Math.min(s, o / c); }
    s += (0.85 - s) * round;
    s *= 1 + .08 * Math.sin(d[0] * 4 + ph[0] + d[2] * 3) + .05 * Math.sin(d[2] * 7 + ph[1] + d[1] * 5) + .04 * Math.sin(d[1] * 9 + d[0] * 6 + ph[2]);
    const y = d[1] * s;
    // Flare below the soil line so the stone grows out of the ground.
    const flare = 1 + .25 * Math.max(0, -y);
    return [(d[0] * s * flare + .25 * lean * y * Math.cos(ph[3])) * ext[0], (y + .12) * ext[1], (d[2] * s * flare + .25 * lean * y * Math.sin(ph[3])) * ext[2]];
  };
  // The shader projects the scan, so these carry no uv.
  return body((a, b) => {
    const lat = -.6 + (Math.PI / 2 + .6) * b, lon = a * Math.PI * 2;
    return { p: shape([Math.cos(lat) * Math.cos(lon), Math.sin(lat), -Math.cos(lat) * Math.sin(lon)]), uv: [0, 0], ao: 1, accent: 0 };
  });
}

// A tube through a polyline, `sides` around. The girth swells at knots
// and thins unevenly; `seed` fixes those lumps for both halves of a stem.
interface Tube { from?: number; to?: number; cap?: number; len?: number; v0?: number; seed?: number; rough?: number; girth?: (t: number) => number }
function tube(pts: V3[], r0: number, r1: number, o: Tube = {}): Grid {
  const from = o.from ?? 0, to = o.to ?? 1, rough = o.rough ?? 1;
  const q = g5Random(o.seed ?? Math.round((o.v0 ?? .5) * 9973) + 17);
  const lumps = Array.from({ length: 13 }, () => q() - .5);
  const ph = [q() * 6.3, q() * 6.3, q() * 6.3];
  const knot = .15 + .6 * q();
  let total = 0;
  const acc = [0];
  for (let i = 1; i < pts.length; i++) acc.push(total += Math.hypot(...sub(pts[i], pts[i - 1])));
  const at = (t: number): [V3, V3] => {
    const s = Math.min(total - 1e-6, Math.max(0, t * total));
    let i = 1;
    while (i < pts.length - 1 && acc[i] < s) i++;
    const f = (s - acc[i - 1]) / Math.max(1e-6, acc[i] - acc[i - 1]);
    return [mix(pts[i - 1], pts[i], f), norm(sub(pts[i], pts[i - 1]))];
  };
  return (u, v) => {
    const t = from + (to - from) * v;
    const [c] = at(t);
    const axis = norm(sub(at(Math.min(1, t + .08))[0], at(Math.max(0, t - .08))[0]));
    const side = norm(cross(axis, Math.abs(axis[1]) > .9 ? [1, 0, 0] : [0, 1, 0]));
    const up = cross(side, axis);
    const ang = -u * Math.PI * 2;
    const n = add([side[0] * Math.cos(ang), side[1] * Math.cos(ang), side[2] * Math.cos(ang)], up, Math.sin(ang));
    const k = Math.min(11.999, t * 12), i = Math.floor(k), lump = lumps[i] + (lumps[i + 1] - lumps[i]) * (k - i);
    const swell = Math.max(0, 1 - Math.abs(t - knot) / .09);
    let rad = (o.girth ? o.girth(t) : r0 + (r1 - r0) * t) * (1 + rough * (.55 * lump + .3 * swell));
    // Out of round, twisting along the stem.
    rad *= 1 + rough * (.16 * Math.cos(2 * ang + ph[0] + 5 * t) + .1 * Math.cos(ang + ph[1] + 9 * t));
    let accent = 0, along = 0;
    // A ragged break at the butt.
    if (o.cap && t <= 0) { rad *= .45; accent = o.cap; along = -r0 * (.5 + 1.1 * (.5 + .5 * Math.cos(ang + ph[2]))); }
    if (t >= 1) rad *= .4;
    const len = o.len ?? 1;
    // Tilt the normal with the lumps so the light breaks up along it.
    const lean = rough * (1.1 * (lumps[i] - lumps[i + 1]) + .25 * Math.sin(3 * ang + 17 * t + ph[2]));
    const p = add(add(c, n, rad), axis, along);
    return { p, n: norm(add(n, axis, lean)), uv: [u * .25 * len, (o.v0 ?? 0) + t * total * len],
      ao: (.75 + .25 * Math.max(0, n[1] + .5) / 1.5) * (1 + rough * .4 * Math.min(0, lump)), accent };
  };
}

// A wandering centreline from `a` heading `dir`.
function wander(r: () => number, a: V3, dir: V3, len: number, kink: number, lift = 0, n = 5): V3[] {
  const pts: V3[] = [a];
  let d = norm(dir), p = a;
  for (let i = 0; i < n; i++) {
    d = norm([d[0] + (r() - .5) * kink, d[1] * .5 + (r() - .5) * kink * .25 + lift, d[2] + (r() - .5) * kink]);
    p = add(p, d, len / n);
    if (p[1] < 0) p = [p[0], 0, p[2]];
    pts.push(p);
  }
  return pts;
}
const turn = (d: V3, a: number, lift = 0): V3 => norm([d[0] * Math.cos(a) - d[2] * Math.sin(a), d[1] + lift, d[0] * Math.sin(a) + d[2] * Math.cos(a)]);

// A fallen limb: a kinked stem with side branches, some forked again.
// The stem tapers hard and loses girth past every fork.
function limb(seed: number, rad: number, kink: number, spread: number, reach: number, lift: number, forks = 2, tip = .18): Grid[] {
  const r = g5Random(seed);
  const n = 8;
  const raw = wander(r, [0, 0, 0], [1, 0, 0], 1, kink, 0, n);
  const end = raw[n], arch = .005 + .025 * r();
  const count = PATCHES - 2 - forks;
  const joints = Array.from({ length: count }, (_, k) => Math.min(n - 1, 2 + Math.floor((k + r()) / count * (n - 2.5))));
  const girth = (t: number) => {
    let lost = 0;
    for (const j of joints) lost += Math.min(1, Math.max(0, (t - j / n) / .08));
    const taper = 1 - (1 - tip) * (.6 * t ** .8 + .4 * lost / count);
    return rad * 1.35 * taper * (1 + .25 * Math.max(0, 1 - t / .15));
  };
  // Both ends touch down and the middle rides a little proud.
  const stem = raw.map((p, i): V3 => {
    const t = i / n;
    return [p[0] - end[0] / 2, girth(t) * .7 + arch * Math.sin(t * Math.PI), p[2] - end[2] * t * .7 - end[2] * .15];
  });
  const g: Grid[] = [tube(stem, rad, rad * tip, { to: .5, cap: 1, len: 1.5, seed, girth }), tube(stem, rad, rad * tip, { from: .5, len: 1.5, seed, girth })];
  const reachOf: number[] = [];
  let side = r() < .5 ? 1 : -1;
  const kids: [V3[], number][] = [];
  for (let k = 0; k < count; k++) {
    const i = joints[k], a = stem[i], d = norm(sub(stem[i + 1], a));
    const t = i / n, w = girth(t) * (.5 + .25 * r());
    const L = reach * (.65 + .6 * r()) * (1.15 - .5 * t);
    const pts = wander(r, a, turn(d, side * spread * (.7 + .6 * r()), lift * (.3 + r())), L, kink * 1.2 + .15, -.04, 5)
      .map((p): V3 => [p[0], Math.max(p[1], w * .5), p[2]]);
    kids.push([pts, w]);
    reachOf.push(L);
    g.push(tube(pts, w, w * .18, { len: 1.5, v0: r(), girth: s => w * (1.15 - .97 * s ** .7) }));
    if (r() < .85) side = -side;
  }
  for (let k = 0; k < forks; k++) {
    const [pts, w] = kids[(k * 2 + 1) % kids.length], a = pts[2], d = norm(sub(pts[3], a));
    const L = Math.hypot(...sub(pts[5], pts[0])) * .55;
    g.push(tube(wander(r, a, turn(d, (k ? 1 : -1) * .7, .15), L, .5, -.03, 4).map((p): V3 => [p[0], Math.max(p[1], w * .4), p[2]]), w * .55, w * .15, { len: 1.5, v0: r(), rough: .6 }));
    reachOf.push(L * .7);
  }
  if (budget >= PATCHES) return g;
  // Coarser levels keep the stem and the longest branches.
  const order = reachOf.map((_, k) => k).sort((a, b) => reachOf[b] - reachOf[a]);
  return [g[0], g[1], ...order.map(k => g[k + 2])];
}

// Several loose twigs in one instance.
function twigs(seed: number, count: number, spread: number): Grid[] {
  const r = g5Random(seed);
  const g: Grid[] = [], size: number[] = [];
  for (let k = 0; k < count; k++) {
    const a = r() * Math.PI * 2, L = .25 + .45 * r(), w = .012 + .014 * r();
    const c: V3 = [(r() - .5) * spread, w * .8 + .004 * k, (r() - .5) * spread];
    const d: V3 = [Math.cos(a), 0, Math.sin(a)];
    g.push(tube(wander(r, add(c, d, -L / 2), d, L, 1.1, .05, 5), w * 1.15, w * .25, { len: 1, v0: r(), cap: .4, rough: .7 }));
    size.push(L * w);
  }
  return g.map((_, k) => k).sort((a, b) => size[b] - size[a]).map(k => g[k]);
}

function twig(seed: number): Grid[] {
  const r = g5Random(seed), w = .026;
  const stem = wander(r, [-.5, w, 0], [1, 0, 0], 1, .8, 0, 5).map((p, i): V3 => [p[0], w * .8 + .02 * Math.sin(i / 5 * 3.14), p[2]]);
  const g = [tube(stem, w * 1.2, w * .2, { cap: 1, seed })];
  for (let k = 0; k < 3; k++) {
    const a = stem[1 + k + (seed & 1)];
    g.push(tube(wander(r, a, turn([1, 0, 0], (k & 1 ? 1 : -1) * (.5 + .5 * r()), .15), .25 + .25 * r(), .6, -.03, 3), w * .7, w * .18, { v0: r() }));
  }
  return g;
}

// Pine cone lying on its side, scales raised in a spiral.
function cone(seed: number, girth: number, open: number): Grid[] {
  const r = g5Random(seed), ph = r() * 6;
  return body((a, b) => {
    const prof = Math.sin(Math.PI * Math.min(1, .04 + b * .96)) ** .7 * (1.15 - .5 * b);
    const bump = (Math.round(b * 10) + Math.round(a * 16)) % 2 ? 1 : 1 - open;
    const rad = girth * prof * bump;
    const ang = ph - a * Math.PI * 2;
    const x = b - .5;
    return { p: [x, girth * .62 + rad * Math.sin(ang) + .06 * x, rad * Math.cos(ang)], uv: [a, b], ao: .55 + .45 * (bump - (1 - open)) / open, accent: bump === 1 ? 1 : 0 };
  });
}

// Curled plate of bark.
function flake(seed: number, curl: number): Grid[] {
  const r = g5Random(seed);
  const N = 16, edge = Array.from({ length: N }, () => .7 + .45 * r());
  const ph = r() * 6, off = r();
  return body((a, b) => {
    const ang = a * Math.PI * 2;
    const e = edge[Math.round(a * N) % N];
    const rad = b < .5 ? 1 - .06 * (1 - b * 2) : 1 - (b - .5) * 2 * .98;
    const x = Math.cos(ang) * .5 * e * rad, z = -Math.sin(ang) * .3 * e * rad;
    const top = .03 + curl * (z * z * 4) + .02 * Math.sin(x * 7 + ph);
    const y = b < .5 ? top * b * 2 - .04 * (1 - b * 2) : top + .015 * (b - .5);
    return { p: [x, y, z], uv: [z * .5 + off, x * .5 + off], ao: b < .5 ? .6 : 1, accent: 0 };
  });
}

const empty: Grid = () => ({ p: [0, 0, 0], n: [0, 1, 0], uv: [0, 0], ao: 1, accent: 0 });

function catalogue(): [Grid[], number][] {
  return [
    [stone(11, [.6, .46, .48], 9, .62, .35), STONE],       // block
    [stone(12, [.62, .3, .5], 8, .62, .5), STONE],         // slab
    [stone(13, [.56, .4, .46], 8, .7, .3, .5), STONE],     // cobble
    [stone(14, [.62, .56, .4], 7, .55, .9), STONE],        // shard
    [limb(21, .034, .5, .75, .42, .35), WOOD],             // forked limb
    [limb(22, .046, .35, 1, .13, .5, 0, .5), WOOD],              // stubby billet
    [limb(23, .024, .55, .7, .5, .55, 3), WOOD],           // bushy branch
    [limb(24, .038, .8, 1.1, .32, .45, 1, .25), WOOD],            // crooked
    [twig(31), WOOD], [twig(32), WOOD],
    [cone(41, .32, .3), CONE], [cone(42, .26, .22), CONE],
    [flake(51, .5), WOOD], [flake(52, .25), WOOD],
    [twigs(61, 8, .9), WOOD], [twigs(62, 5, .5), WOOD],
  ];
}

// Pack every shape, one texture row each.
export function buildShapes(detail: Detail = DETAIL[0]) {
  const { u: U, v: V } = detail, SHAPE_VERTS = shapeVerts(detail), idx = shapeIndex(detail);
  const data = new Float32Array(SHAPE_VERTS * TEXELS * 4 * SHAPE_COUNT);
  budget = detail.n;
  const list = catalogue();
  budget = PATCHES;
  list.forEach(([grids, layer], s) => {
    const verts: Vert[] = [];
    for (let k = 0; k < detail.n; k++) {
      const g = grids[k] ?? empty;
      for (let j = 0; j <= V; j++) for (let i = 0; i <= U; i++) verts.push(g(i / U, j / V));
    }
    if (verts.some(v => !v.n)) {
      // Smooth normals welded across patch seams.
      const key = (p: V3) => p.map(c => Math.round(c * 500)).join(",");
      const sum = new Map<string, V3>();
      for (let t = 0; t < idx.length; t += 3) {
        const [a, b, c] = [verts[idx[t]].p, verts[idx[t + 1]].p, verts[idx[t + 2]].p];
        const n = cross(sub(b, a), sub(c, a));
        for (const p of [a, b, c]) { const k = key(p); sum.set(k, add(sum.get(k) ?? [0, 0, 0], n)); }
      }
      for (const v of verts) v.n ??= norm(sum.get(key(v.p)) ?? [0, 1, 0]);
    }
    verts.forEach((v, i) => {
      data.set([...v.p, v.ao, ...v.n!, v.accent, v.uv[0], v.uv[1], layer, 0], (s * SHAPE_VERTS + i) * TEXELS * 4);
    });
  });
  return data;
}
