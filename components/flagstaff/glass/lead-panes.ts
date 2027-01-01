import * as THREE from "three";
import type { Pane, PaneId, PaneKind } from "./lead-types";

// The export packs all eight panes into one mesh in car coordinates.
// Split them by connectivity, fit a plane to each and bake the distance
// to the edge into one small atlas.

export const paneOrder: PaneId[] = ["windshield", "rear", "frontLeft", "frontRight",
  "rearLeft", "rearRight", "quarterLeft", "quarterRight"];

const TILE = 128, COLS = 4, ROWS = 2;
export const EDGE_RANGE = .5;

export interface PaneSet {
  panes: Pane[];
  owner: Int8Array;          // pane of each vertex
  coords: Float32Array;      // pane x, y, index per vertex
  faces: number[][];         // indices of each pane
  atlas: THREE.DataTexture;
  rects: THREE.Vector4[];
}

function classify(c: THREE.Vector3, n: THREE.Vector3): PaneId {
  if (Math.abs(n.z) < .6) return c.x < 0 ? "windshield" : "rear";
  const side = c.z > 0 ? "Left" : "Right";
  return ((c.x < .28 ? "front" : c.x < .95 ? "rear" : "quarter") + side) as PaneId;
}

function kindOf(id: PaneId): PaneKind {
  return id === "windshield" || id === "rear" ? id
    : id.startsWith("front") ? "frontDoor" : id.startsWith("rear") ? "rearDoor" : "quarter";
}

function segmentDistance(x: number, y: number, ax: number, ay: number, bx: number, by: number) {
  const dx = bx - ax, dy = by - ay;
  const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / Math.max(dx * dx + dy * dy, 1e-12)));
  return Math.hypot(x - ax - t * dx, y - ay - t * dy);
}

export function splitPanes(geometry: THREE.BufferGeometry): PaneSet | undefined {
  const index = geometry.index?.array;
  const position = geometry.attributes.position, normal = geometry.attributes.normal;
  if (!index || !position || !normal) return;
  const count = position.count;
  const points: THREE.Vector3[] = [];
  for (let i = 0; i < count; i++) points.push(new THREE.Vector3().fromBufferAttribute(position, i));

  // Union vertices that share a position or a triangle.
  const parent = Int32Array.from({ length: count }, (_, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]];
    return i;
  };
  const join = (a: number, b: number) => { parent[find(b)] = find(a); };
  const weld = new Map<string, number>();
  const welded = new Int32Array(count);
  for (let i = 0; i < count; i++) {
    const p = points[i];
    const key = `${Math.round(p.x * 2000)},${Math.round(p.y * 2000)},${Math.round(p.z * 2000)}`;
    const first = weld.get(key);
    if (first === undefined) { weld.set(key, i); welded[i] = i; } else { welded[i] = first; join(first, i); }
  }
  for (let i = 0; i < index.length; i += 3) { join(index[i], index[i + 1]); join(index[i], index[i + 2]); }

  const islands = new Map<number, { box: THREE.Box3; n: THREE.Vector3; faces: number[] }>();
  const tri = new THREE.Triangle(), fn = new THREE.Vector3(), vn = new THREE.Vector3();
  for (let i = 0; i < index.length; i += 3) {
    const root = find(index[i]);
    let island = islands.get(root);
    if (!island) islands.set(root, island = { box: new THREE.Box3(), n: new THREE.Vector3(), faces: [] });
    const a = index[i], b = index[i + 1], c = index[i + 2];
    island.faces.push(a, b, c);
    island.box.expandByPoint(points[a]).expandByPoint(points[b]).expandByPoint(points[c]);
    tri.set(points[a], points[b], points[c]);
    tri.getNormal(fn);
    if (fn.dot(vn.fromBufferAttribute(normal, a)) < 0) fn.negate();
    island.n.addScaledVector(fn, tri.getArea());
  }

  const faces: number[][] = paneOrder.map(() => []);
  const normals = paneOrder.map(() => new THREE.Vector3());
  for (const island of islands.values()) {
    const k = paneOrder.indexOf(classify(island.box.getCenter(new THREE.Vector3()), island.n.clone().normalize()));
    for (const i of island.faces) faces[k].push(i);
    normals[k].add(island.n);
  }
  if (faces.some(f => !f.length)) return;

  const owner = new Int8Array(count);
  const coords = new Float32Array(count * 3);
  const data = new Uint8Array(TILE * COLS * TILE * ROWS);
  const panes: Pane[] = [], rects: THREE.Vector4[] = [];

  paneOrder.forEach((id, k) => {
    const list = faces[k];
    const n = normals[k].clone().normalize();
    const side = k < 2 ? 0 : k % 2 === 0 ? 1 : -1;
    const axisX = k < 2 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(1, 0, 0);
    axisX.addScaledVector(n, -axisX.dot(n)).normalize();
    const axisY = new THREE.Vector3().crossVectors(n, axisX);
    if (axisY.y < 0) axisY.negate();
    const used = Array.from(new Set(list));
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, depth = 0;
    for (const i of used) {
      const x = points[i].dot(axisX), y = points[i].dot(axisY);
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
      depth += points[i].dot(n) / used.length;
    }
    const width = x1 - x0, height = y1 - y0;
    const origin = new THREE.Vector3().addScaledVector(axisX, x0).addScaledVector(axisY, y0).addScaledVector(n, depth);
    for (const i of used) {
      owner[i] = k;
      coords[3 * i] = points[i].dot(axisX) - x0;
      coords[3 * i + 1] = points[i].dot(axisY) - y0;
      coords[3 * i + 2] = k;
    }

    // Boundary edges appear in one triangle only.
    const edges = new Map<number, [number, number, number]>();
    let area = 0;
    for (let t = 0; t < list.length; t += 3) {
      tri.set(points[list[t]], points[list[t + 1]], points[list[t + 2]]);
      area += tri.getArea();
      for (let e = 0; e < 3; e++) {
        const a = welded[list[t + e]], b = welded[list[t + (e + 1) % 3]];
        const key = Math.min(a, b) * 65536 + Math.max(a, b);
        const seen = edges.get(key);
        if (seen) seen[2]++; else edges.set(key, [a, b, 1]);
      }
    }
    const next = new Map<number, number[]>();
    const rim: number[] = [];
    for (const [a, b, uses] of edges.values()) {
      if (uses !== 1) continue;
      rim.push(coords[3 * a], coords[3 * a + 1], coords[3 * b], coords[3 * b + 1]);
      (next.get(a) ?? next.set(a, []).get(a)!).push(b);
      (next.get(b) ?? next.set(b, []).get(b)!).push(a);
    }
    // Longest closed loop is the outline.
    let outline: [number, number][] = [];
    const visited = new Set<number>();
    for (const start of next.keys()) {
      if (visited.has(start)) continue;
      const loop: [number, number][] = [];
      let at: number | undefined = start;
      while (at !== undefined) {
        visited.add(at);
        loop.push([coords[3 * at], coords[3 * at + 1]]);
        at = next.get(at)!.find(v => !visited.has(v));
      }
      if (loop.length > outline.length) outline = loop;
    }
    let turn = 0;
    for (let i = 0; i < outline.length; i++) {
      const [ax, ay] = outline[i], [bx, by] = outline[(i + 1) % outline.length];
      turn += ax * by - bx * ay;
    }
    if (turn < 0) outline.reverse();

    // Rasterize coverage and surface depth, then measure to the rim.
    const cover = new Uint8Array(TILE * TILE);
    const lift = new Float32Array(TILE * TILE).fill(NaN);
    const sx = width / (TILE - 1), sy = height / (TILE - 1);
    for (let t = 0; t < list.length; t += 3) {
      const [a, b, c] = [list[t], list[t + 1], list[t + 2]];
      const ax = coords[3 * a], ay = coords[3 * a + 1], bx = coords[3 * b], by = coords[3 * b + 1];
      const cx = coords[3 * c], cy = coords[3 * c + 1];
      const det = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
      if (Math.abs(det) < 1e-10) continue;
      const da = points[a].dot(n) - depth, db = points[b].dot(n) - depth, dc = points[c].dot(n) - depth;
      const i0 = Math.max(0, Math.floor(Math.min(ax, bx, cx) / sx)), i1 = Math.min(TILE - 1, Math.ceil(Math.max(ax, bx, cx) / sx));
      const j0 = Math.max(0, Math.floor(Math.min(ay, by, cy) / sy)), j1 = Math.min(TILE - 1, Math.ceil(Math.max(ay, by, cy) / sy));
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        const px = i * sx - ax, py = j * sy - ay;
        const v = (px * (cy - ay) - (cx - ax) * py) / det, w = ((bx - ax) * py - px * (by - ay)) / det;
        const u = 1 - v - w;
        if (u < -1e-4 || v < -1e-4 || w < -1e-4) continue;
        cover[j * TILE + i] = 1;
        lift[j * TILE + i] = u * da + v * db + w * dc;
      }
    }
    // Extend depth past the rim so lookups near the edge stay on the glass.
    for (let pass = 0; pass < 2; pass++) {
      for (let j = 0; j < TILE; j++) {
        let last = NaN;
        for (let s = 0; s < TILE; s++) {
          const q = j * TILE + (pass ? TILE - 1 - s : s);
          if (Number.isNaN(lift[q])) lift[q] = last; else last = lift[q];
        }
      }
    }
    for (let pass = 0; pass < 2; pass++) for (let i = 0; i < TILE; i++) {
      let last = NaN;
      for (let s = 0; s < TILE; s++) {
        const q = (pass ? TILE - 1 - s : s) * TILE + i;
        if (Number.isNaN(lift[q])) lift[q] = last; else last = lift[q];
      }
    }

    const field = new Float32Array(TILE * TILE);
    const ox = (k % COLS) * TILE, oy = Math.floor(k / COLS) * TILE;
    for (let j = 0; j < TILE; j++) for (let i = 0; i < TILE; i++) {
      const q = j * TILE + i;
      if (!cover[q]) continue;
      let d = EDGE_RANGE;
      for (let r = 0; r < rim.length; r += 4) {
        const e = segmentDistance(i * sx, j * sy, rim[r], rim[r + 1], rim[r + 2], rim[r + 3]);
        if (e < d) d = e;
      }
      field[q] = d;
      data[(oy + j) * TILE * COLS + ox + i] = Math.round(255 * d / EDGE_RANGE);
    }
    rects.push(new THREE.Vector4((ox + .5) / (TILE * COLS), (oy + .5) / (TILE * ROWS),
      (TILE - 1) / (TILE * COLS), (TILE - 1) / (TILE * ROWS)));

    const lookup = (grid: Float32Array, x: number, y: number) => {
      const fx = Math.max(0, Math.min(TILE - 1.001, x / sx)), fy = Math.max(0, Math.min(TILE - 1.001, y / sy));
      const i = fx | 0, j = fy | 0, u = fx - i, v = fy - j, q = j * TILE + i;
      const top = grid[q] + (grid[q + 1] - grid[q]) * u;
      const bottom = grid[q + TILE] + (grid[q + TILE + 1] - grid[q + TILE]) * u;
      return top + (bottom - top) * v;
    };
    let deepest = 0;
    for (let q = 1; q < field.length; q++) if (field[q] > field[deepest]) deepest = q;

    panes.push({
      index: k, id, kind: kindOf(id), side: side as -1 | 0 | 1, width, height, area,
      origin, axisX, axisY, normal: n, outline,
      edge: (x, y) => x < 0 || y < 0 || x > width || y > height ? 0 : lookup(field, x, y),
      surface(x, y, out) {
        const d = lookup(lift, x, y);
        return out.copy(origin).addScaledVector(axisX, x).addScaledVector(axisY, y)
          .addScaledVector(n, Number.isFinite(d) ? d : 0);
      },
      inside(x, y, inset) {
        const need = Math.min(inset, field[deepest]);
        if (x > 0 && y > 0 && x < width && y < height && lookup(field, x, y) >= need) return [x, y];
        let best = deepest, score = Infinity;
        for (let j = 0; j < TILE; j += 2) for (let i = 0; i < TILE; i += 2) {
          const q = j * TILE + i;
          if (field[q] < need || !cover[q]) continue;
          const ex = i * sx - x, ey = j * sy - y, d = ex * ex + ey * ey;
          if (d < score) { score = d; best = q; }
        }
        return [(best % TILE) * sx, Math.floor(best / TILE) * sy];
      },
    });
  });

  const atlas = new THREE.DataTexture(data, TILE * COLS, TILE * ROWS, THREE.RedFormat, THREE.UnsignedByteType);
  atlas.magFilter = atlas.minFilter = THREE.LinearFilter;
  atlas.needsUpdate = true;
  return { panes, owner, coords, faces, atlas, rects };
}
