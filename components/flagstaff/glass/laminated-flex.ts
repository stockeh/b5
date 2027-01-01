import { SPOKES, rng } from "./laminated-web";

// Cracks from body flex. They nucleate on the bonded rim under the
// distorted cowl or A-pillar, leave it square to the edge and run in
// long smooth arcs. Each arc is a chain of parabolic pieces; a coarse
// grid over the pane lists the pieces near every cell.

export const GRID_W = SPOKES, GRID_H = 36;
export const PIECES = 256;            // per pattern
export const PIECE_ROWS = PIECES * 2 / SPOKES;
export const FLEX_ROWS = GRID_H + PIECE_ROWS;
export const MARGIN = .012;           // reach of a piece beyond its cell, metres

export interface Piece { x: number; y: number; dx: number; dy: number; len: number; c: number; b0: number; b1: number; tip: boolean; path: number }
export interface FlexSpec {
  seed: number;
  fx: number; fy: number;   // focus on the rim
  spread: number;           // rim length that nucleates, each way
  count: number;
  heading: number;          // mean direction of travel
  fan: number;              // radians of fan per `spread` along the rim
  bend: number;             // shared turning, rad/m
  rungs: number;
}
export interface Shape { width: number; height: number; outline: [number, number][]; edge(x: number, y: number): number }

export function flexSpecs(W: number): FlexSpec[] {
  return [
    { seed: 21, fx: W - .07, fy: .08, spread: .36, count: 13, heading: 2.5, fan: .75, bend: .45, rungs: 1 },
    { seed: 34, fx: W - .05, fy: .1, spread: .34, count: 12, heading: 2.3, fan: .9, bend: .15, rungs: 1 },
    { seed: 12, fx: W * .4, fy: 0, spread: .3, count: 11, heading: 1.45, fan: 1.0, bend: -.35, rungs: .8 },
  ];
}

const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

export function growFlex(spec: FlexSpec, shape: Shape): Piece[] {
  const R = rng(spec.seed);
  const { width: W, height: H, outline } = shape;
  const pieces: Piece[] = [];

  // Occupancy of placed paths for arrest tests.
  const G = .006, gw = Math.ceil(W / G) + 8, gh = Math.ceil(H / G) + 8;
  const occ = new Int16Array(gw * gh).fill(-1), occB = new Float32Array(gw * gh);
  const cellOf = (x: number, y: number) => {
    const i = Math.floor(x / G) + 4, j = Math.floor(y / G) + 4;
    return i < 0 || j < 0 || i >= gw || j >= gh ? -1 : j * gw + i;
  };

  // Rim samples with outward-smoothed inward normals.
  let area = 0;
  for (let i = 0; i < outline.length; i++) { const a = outline[i], b = outline[(i + 1) % outline.length]; area += a[0] * b[1] - b[0] * a[1]; }
  const sg = area < 0 ? -1 : 1, rim: number[][] = [];
  for (let i = 0; i < outline.length; i++) {
    const a = outline[i], b = outline[(i + 1) % outline.length], l = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const n = Math.max(1, Math.round(l / .01));
    for (let k = 0; k < n; k++) rim.push([a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n]);
  }
  const M = rim.length, at = (i: number) => rim[((i % M) + M) % M];
  const normal = (i: number) => { const a = at(i - 4), b = at(i + 4); return Math.atan2(b[1] - a[1], b[0] - a[0]) + sg * Math.PI / 2; };
  let focus = 0;
  for (let i = 1; i < M; i++) if (Math.hypot(rim[i][0] - spec.fx, rim[i][1] - spec.fy) < Math.hypot(rim[focus][0] - spec.fx, rim[focus][1] - spec.fy)) focus = i;

  interface Path { pts: number[][]; id: number; depth: number }
  const paths: Path[] = [];
  let ids = 0;
  const queue: (() => void)[] = [];

  // Grow one path as a chain of arcs. Returns whether it was arrested.
  function grow(x: number, y: number, h: number, goal: number, len: number, b: number, rate: number, turn: number,
    parent: number, depth: number, grip: number, stepLen = .09): boolean {
    rate = (Math.round(rate * 400) + (depth > 1 ? (ids % 40) : 0)) / 400;
    const id = ids++, mine: Piece[] = [], pts: number[][] = [[x, y, b, h]];
    let s = 0, stopped = false, wander = 0, forked = 0;
    const forks: (() => void)[] = [];
    while (s < len - .01 && pieces.length + mine.length < PIECES - 8) {
      const L = Math.min(stepLen * (.7 + .6 * R()), Math.max(.03, len - s));
      wander = wander * .7 + (R() - .5) * 1.1;
      const k = Math.max(-.45 / L, Math.min(.45 / L, turn + wander * (depth > 1 ? .3 : 1) + wrap(goal - h) * grip / Math.max(L, .08) * .5));
      const c = k / 2, dx = Math.cos(h), dy = Math.sin(h);
      let end = L, out = false;
      const n = Math.ceil(L / .004);
      for (let i = 1; i <= n; i++) {
        const u = L * i / n, v = c * u * u, px = x + dx * u - dy * v, py = y + dy * u + dx * v;
        if (s + u > .03 && shape.edge(px, py) <= 0) { end = u + .01; out = true; break; }
        const q = cellOf(px, py);
        if (q >= 0 && occ[q] >= 0 && !(occ[q] === parent && s + u < .03)) {
          // Arrest only against glass that broke earlier.
          if (occB[q] <= b + rate * u + .02 || depth > 1) { end = u; stopped = true; break; }
        }
      }
      const piece: Piece = { x, y, dx, dy, len: end, c, b0: b, b1: b + rate * end, tip: false, path: id };
      mine.push(piece);
      const m = Math.max(1, Math.ceil(end / .02));
      for (let i = 1; i <= m; i++) {
        const u = end * i / m, v = c * u * u;
        pts.push([x + dx * u - dy * v, y + dy * u + dx * v, b + rate * u, h + Math.atan(2 * c * u)]);
      }
      const last = pts[pts.length - 1];
      x = last[0]; y = last[1]; b = last[2]; h = last[3];
      s += end; goal += turn * end;
      if (stopped || out) { stopped = true; break; }
      if (depth < 1 && forked < 2 && s > .07 && s < len * .8 && R() < .22 && b < .8) {
        forked++;
        const side = R() < .5 ? -1 : 1, a = .35 + .35 * R();
        const fx = x, fy = y, fh = h + side * a, fb = b + .05 + .12 * R(), fl = .1 + (len - s) * (.3 + .6 * R());
        forks.push(() => grow(fx, fy, fh, fh - side * a * .5, fl, fb, rate * 1.25, turn + (R() - .5), id, depth + 1, .5));
        goal -= side * a * .35;
      }
    }
    if (depth === 2 && (!stopped || s < .015)) return false;
    if (!mine.length) return false;
    if (!stopped) mine[mine.length - 1].tip = true;
    for (const p of mine) {
      if (p.b0 > 1) break;
      pieces.push(p);
      const n = Math.ceil(p.len / .003);
      for (let i = 0; i <= n; i++) {
        const u = p.len * i / n, v = p.c * u * u, q = cellOf(p.x + p.dx * u - p.dy * v, p.y + p.dy * u + p.dx * v);
        if (q >= 0 && occ[q] < 0) { occ[q] = id; occB[q] = p.b0 + (p.b1 - p.b0) * i / n; }
      }
    }
    paths.push({ pts, id, depth });
    queue.push(...forks);
    return stopped;
  }

  // Nucleation sites, nearest the focus first.
  const sites = [0];
  for (let tries = 0; sites.length < spec.count && tries < 600; tries++) {
    const f = sites.length / spec.count, o = (R() * 2 - 1) * spec.spread * (.3 + .7 * f);
    if (sites.every(q => Math.abs(q - o) > .028 + .05 * Math.abs(o) / spec.spread)) sites.push(o);
  }
  // Which way along the rim turns the fan: compare with the heading.
  const ahead = at(focus + 10), here = at(focus);
  const sideSign = Math.sign(Math.cos(spec.heading) * (ahead[1] - here[1]) - Math.sin(spec.heading) * (ahead[0] - here[0])) || 1;
  sites.forEach((o, i) => {
    const idx = focus + Math.round(o / .01), p = at(idx), n = normal(idx), f = i / spec.count;
    const goal = spec.heading + sideSign * spec.fan * o / spec.spread + (R() - .5) * .4;
    const len = i === 0 ? 1.7 : i < 4 ? .6 + .8 * R() : .12 + .8 * R() ** 1.7;
    const b = i === 0 ? 0 : .08 + .6 * f;
    grow(p[0] - Math.cos(n) * .015, p[1] - Math.sin(n) * .015, n + (R() - .5) * .25, goal, len, b,
      i === 0 ? .45 : .5 + .3 * R(), spec.bend * (.4 + 1.2 * R()) + (R() - .5) * .8, -1, 0, .9);
    if (i % 3 === 2) while (queue.length) queue.shift()!();
  });
  while (queue.length) queue.shift()!();

  // Rungs across the gaps where the laminate is folded hardest.
  for (const path of paths.slice()) {
    if (path.depth > 1) continue;
    for (let i = 2; i < path.pts.length - 1; i += 1 + Math.floor(R() * 3)) {
      const [x, y, b, h] = path.pts[i];
      const d = Math.hypot(x - spec.fx, y - spec.fy);
      if (R() > spec.rungs * Math.exp(-((d / .22) ** 2)) * .6 + .015) continue;
      const a = h + (R() < .5 ? 1 : -1) * (1.2 + .7 * R());
      const rb = Math.min(.95, Math.max(b + .1, .35 + d * 1.2 + .2 * R()));
      if (pieces.length > PIECES - 12) return pieces;
      grow(x, y, a, a, .14, rb, .3, 0, path.id, 2, 0, .14);
    }
  }
  return pieces;
}

export function packFlex(pieces: Piece[], shape: Shape, out: Float32Array, base: number) {
  const list: number[][] = Array.from({ length: GRID_W * GRID_H }, () => []);
  const cw = shape.width / GRID_W, ch = shape.height / GRID_H;
  pieces.slice(0, PIECES).forEach((p, n) => {
    const o = ((base + GRID_H) * SPOKES + n * 2) * 4;
    out.set([p.x, p.y, p.dx, p.dy, p.tip ? -p.len : p.len, p.c, p.b0, p.b1], o);
    const seen = new Set<number>();
    const steps = Math.ceil(p.len / .005) + 1;
    for (let i = 0; i <= steps; i++) {
      const u = p.len * i / steps, v = p.c * u * u, x = p.x + p.dx * u - p.dy * v, y = p.y + p.dy * u + p.dx * v;
      for (let j = Math.floor((y - MARGIN) / ch); j <= Math.floor((y + MARGIN) / ch); j++)
        for (let k = Math.floor((x - MARGIN) / cw); k <= Math.floor((x + MARGIN) / cw); k++) {
          if (j < 0 || k < 0 || j >= GRID_H || k >= GRID_W) continue;
          const c = j * GRID_W + k;
          if (!seen.has(c)) { seen.add(c); list[c].push(n + 1); }
        }
    }
  });
  let dropped = 0;
  list.forEach((l, c) => {
    if (l.length > 8) dropped += l.length - 8;
    // Earliest pieces were placed first and win when a cell overflows.
    for (let k = 0; k < 4; k++) out[(base * SPOKES + c) * 4 + k] = (l[k * 2] ?? 0) + 512 * (l[k * 2 + 1] ?? 0);
  });
  return dropped;
}
