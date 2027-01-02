import * as THREE from "three";
import type { RearView, World } from "../world";

// Streams instanced ground cover around the camera. Records are 16 floats
// stored in the instance matrix: x y z at 0..2 and a rank in 0..1 at 12.
// A cell lists its records in ascending rank, so distant cells need only
// generate the share that survives thinning.

export const REC = 16;

export interface StreamSpec {
  cell: number;
  reach: number;
  capacity: number;
  // Share of records kept at distance d (same curve as the shader).
  keep(d: number): number;
  // Records of cell (i, j) with rank below `upTo`, in ascending rank.
  make(i: number, j: number, upTo: number): Float32Array;
  sorted?: boolean;
  guard?: number;
  onBuild?(count: number, store: Float32Array): void;
}

interface Cell { data: Float32Array; upTo: number }

// Milliseconds of growth per frame, shared by every stream of a world.
const AHEAD = .3, BEHIND = .8;
const spent = new WeakMap<World, { ms: number }>();
export const streamFrame = (world: World) => { const s = spent.get(world); if (s) s.ms = 0; };

export function groundStream(world: World, mesh: THREE.InstancedMesh, spec: StreamSpec) {
  const { camera } = world;
  const { cell, reach, capacity, keep, make } = spec;
  const guard = spec.guard ?? 14, step = 2.5, margin = step + 2;
  const cells = new Map<number, Cell>();
  const key = (i: number, j: number) => i * 65536 + j;
  const store = mesh.instanceMatrix.array as Float32Array;
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  const src: Float32Array[] = new Array(capacity);
  const off = new Int32Array(capacity), slot = new Int32Array(capacity);
  const BINS = 512, bins = new Int32Array(BINS + 1);
  const last = new THREE.Vector3(Infinity, 0, 0), lastDir = new THREE.Vector3(), dir = new THREE.Vector3();
  let lastAll = false, lastCone = 0, pending = false;
  const lim = reach + margin, half = cell * .71;
  const stats = { count: 0, ms: 0, built: 0 };

  // Quantise so a cell is regrown at most a few times on approach.
  const level = (d: number) => {
    const k = keep(Math.max(0, d - half - margin));
    return k > .45 ? 1.01 : k > .25 ? .45 : .25;
  };
  function fetchCell(i: number, j: number, upTo: number, budget: number) {
    const k = key(i, j);
    let c = cells.get(k);
    if (c && c.upTo >= upTo) return c.data;
    if (performance.now() > budget) { pending = true; return c?.data; }
    c = { data: make(i, j, upTo), upTo };
    cells.set(k, c);
    stats.built++;
    return c.data;
  }

  function build(all: boolean, cone: number, budget: number) {
    const { x, z } = camera.position;
    const span = Math.ceil(lim / cell), ci = Math.floor(x / cell), cj = Math.floor(z / cell);
    if (cells.size > 2500) for (const k of cells.keys()) {
      const i = Math.round(k / 65536), j = k - i * 65536;
      if (Math.abs(i - ci) > span * 2 || Math.abs(j - cj) > span * 2) cells.delete(k);
    }
    bins.fill(0);
    let n = 0;
    pending = false;
    // Nearest rings first, so a capped budget drops far cover.
    outer: for (let ring = 0; ring <= span; ring++) for (let a = -ring; a <= ring; a++) for (let b = -ring; b <= ring; b++) {
      if (Math.max(Math.abs(a), Math.abs(b)) !== ring) continue;
      const i = ci + a, j = cj + b;
      const dx = (i + .5) * cell - x, dz = (j + .5) * cell - z, d = Math.hypot(dx, dz);
      if (d > lim + half) continue;
      if (!all && d > guard) {
        const edge = Math.cos(Math.min(Math.PI, cone + Math.asin(Math.min(1, (half + margin) / d))));
        if ((dx * dir.x + dz * dir.z) / d < edge) continue;
      }
      const c = fetchCell(i, j, level(d), budget);
      if (!c) continue;
      for (let k = 0; k < c.length; k += REC) {
        const ex = c[k] - x, ez = c[k + 2] - z, e2 = ex * ex + ez * ez;
        if (e2 > lim * lim) continue;
        const e = Math.sqrt(e2);
        if (c[k + 12] > keep(Math.max(0, e - margin))) continue;
        if (n === capacity) break outer;
        if (spec.sorted) {
          src[n] = c; off[n] = k;
          const bin = BINS - 1 - Math.min(BINS - 1, Math.floor(e / lim * BINS));
          slot[n] = bin; bins[bin + 1]++;
        } else {
          for (let f = 0; f < REC; f++) store[n * REC + f] = c[k + f];
        }
        n++;
      }
    }
    if (spec.sorted) {
      for (let b = 0; b < BINS; b++) bins[b + 1] += bins[b];
      for (let i = 0; i < n; i++) {
        const c = src[i], k = off[i], o = bins[slot[i]]++ * REC;
        for (let f = 0; f < REC; f++) store[o + f] = c[k + f];
      }
    }
    mesh.count = n;
    mesh.visible = n > 0;
    stats.count = n;
    if (n) {
      mesh.instanceMatrix.clearUpdateRanges();
      mesh.instanceMatrix.addUpdateRange(0, n * REC);
      mesh.instanceMatrix.needsUpdate = true;
    }
    spec.onBuild?.(n, store);
  }

  let scan = 0, scanKey = NaN;
  function prefetch(until: number) {
    const { x, z } = camera.position, ci = Math.floor(x / cell), cj = Math.floor(z / cell);
    const R = Math.ceil(lim / cell) + 2, side = 2 * R + 1, k = key(ci, cj);
    if (k !== scanKey) { scanKey = k; scan = 0; }
    const wide = Math.cos(Math.min(Math.PI, lastCone + .2));
    while (scan < side * side) {
      const i = ci - R + scan % side, j = cj - R + Math.floor(scan / side);
      scan++;
      const dx = (i + .5) * cell - x, dz = (j + .5) * cell - z, d = Math.hypot(dx, dz);
      if (d > lim + half + 2 * cell) continue;
      // Mostly ahead of the camera.
      if (!lastAll && d > guard + cell && (dx * lastDir.x + dz * lastDir.z) / d < wide) continue;
      const want = level(Math.max(0, d - 2 * cell));
      const c = cells.get(key(i, j));
      if (c && c.upTo >= want) continue;
      cells.set(key(i, j), { data: make(i, j, want), upTo: want });
      stats.built++;
      if (performance.now() > until) return;
    }
  }

  return {
    stats,
    reset() { cells.clear(); last.set(Infinity, 0, 0); },
    update(rear?: RearView, cut?: boolean) {
      const t0 = performance.now();
      let used = spent.get(world);
      if (!used) spent.set(world, used = { ms: 0 });
      camera.getWorldDirection(dir);
      const flat = Math.hypot(dir.x, dir.z);
      dir.set(dir.x / (flat || 1), 0, dir.z / (flat || 1));
      const all = !!rear || world.wetness.value > 0 || flat < .5;
      const moved = Math.hypot(camera.position.x - last.x, camera.position.z - last.z);
      const cone = Math.atan(1 / camera.projectionMatrix.elements[0] / Math.max(flat, .3)) + .3;
      if (pending || moved > step || all !== lastAll || (!all && (dir.dot(lastDir) < .97 || cone > lastCone + .05)) || (cut && moved > .01)) {
        const jump = !!cut || moved > 12;
        last.copy(camera.position); lastDir.copy(dir); lastAll = all; lastCone = cone;
        build(all, cone, jump ? Infinity : t0 + Math.max(.15, BEHIND - used.ms));
      } else if (used.ms < AHEAD) prefetch(t0 + AHEAD - used.ms);
      stats.ms = performance.now() - t0;
      used.ms += stats.ms;
    },
  };
}
