import * as THREE from "three";
import type { RearView } from "../world";
import { contactMap } from "./profile-stamps";
import { fuse } from "./profile-switch";

// The per-frame selection of roadside cover in verge.ts, fused into one
// loop over packed tiles. It visits the same plants in the same order and
// makes the same choices, so the instance buffers come out identical.

interface Plant {
  position: THREE.Vector3; scale: THREE.Vector3; type: string;
  contact?: number; footprint?: number[]; reach?: number; horizon?: number;
  slot?: number; batch?: THREE.InstancedMesh; cover?: number;
}
interface Batch<P> { mesh: THREE.InstancedMesh; slots: P[]; incoming: (P | undefined)[]; added: number; ordered: boolean }
interface Kind<P> extends Batch<P> { range: number; contact: { radius: number; strength: number }; distant?: Batch<P> }
interface Roots {
  texture: THREE.Texture;
  footprint(x: number, z: number, radius: number, strength: number): number[];
  plant(cells: number[], distance: number, strength: number): void;
}

// x, y, z, horizon², horizon, reach, fade start
const W = 7;

interface Tile<P> {
  plants: P[]; n: number; f: Float64Array; kind: Uint8Array;
  // Packed footprints, strongest texel first.
  from: Int32Array; count: Int32Array; at: Int32Array; peak: Float64Array; used: number;
  x0: number; x1: number; y0: number; y1: number; z0: number; z1: number; far: number;
}

const smooth = (x: number, min: number, max: number) => {
  if (x <= min) return 0;
  if (x >= max) return 1;
  x = (x - min) / (max - min);
  return x * x * (3 - 2 * x);
};

export function vergeCuller<P extends Plant>(mobile: boolean, radius: number, kinds: Record<string, Kind<P>>, roots: Roots,
  measure: (plant: P) => void, seat: (plant: P) => void, on = !mobile && fuse("verge")) {
  if (!on) return null;
  let map: ReturnType<typeof contactMap>, near = 0, edge = 0;
  const list = Object.values(kinds), index = new Map(Object.keys(kinds).map((k, i) => [k, i]));
  // Slot 2k is the near batch of kind k, 2k+1 its distant one.
  const batches: Batch<P>[] = list.flatMap(k => [k, k.distant ?? k]);
  const caps = Int32Array.from(batches, b => b.mesh.instanceMatrix.count);
  const counts = new Int32Array(batches.length);
  const split = Uint8Array.from(list, k => k.distant ? 1 : 0);
  const tiles: Tile<P>[] = [];
  const planes = new Float64Array(24 * 8);
  let views = 0, custom: RearView | undefined;
  const sphere = new THREE.Sphere(new THREE.Vector3(), .9);
  let ex = 0, ez = 0, stamp = false, cut = false;

  function pack(plants: P[]): Tile<P> {
    const n = plants.length, f = new Float64Array(n * W), kind = new Uint8Array(n);
    const t: Tile<P> = { plants, n, f, kind, from: new Int32Array(n).fill(-1), count: new Int32Array(n),
      at: new Int32Array(n * 12), peak: new Float64Array(n * 12), used: 0,
      x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity, z0: Infinity, z1: -Infinity, far: 0 };
    for (let i = 0; i < n; i++) {
      const p = plants[i], k = index.get(p.type)!, g = list[k];
      if (p.horizon === undefined) measure(p);
      const { x, y, z } = p.position, h = p.horizon!, reach = p.reach!, o = i * W;
      f[o] = x; f[o + 1] = y; f[o + 2] = z; f[o + 3] = h ** 2; f[o + 4] = h; f[o + 5] = reach;
      f[o + 6] = Math.min(radius * g.range, reach) * .60;
      kind[i] = k;
      if (x < t.x0) t.x0 = x; if (x > t.x1) t.x1 = x;
      if (y < t.y0) t.y0 = y; if (y > t.y1) t.y1 = y;
      if (z < t.z0) t.z0 = z; if (z > t.z1) t.z1 = z;
      if (h > t.far) t.far = h;
    }
    return t;
  }

  function store(t: Tile<P>, i: number) {
    const p = t.plants[i], g = list[t.kind[i]];
    const cells = p.footprint ??= roots.footprint(p.position.x, p.position.z, g.contact.radius * p.scale.z, g.contact.strength);
    const n = cells.length >> 1;
    if (t.used + n > t.at.length) {
      const size = Math.max(t.at.length * 2, t.used + n);
      const at = new Int32Array(size), peak = new Float64Array(size);
      at.set(t.at); peak.set(t.peak); t.at = at; t.peak = peak;
    }
    const { at, peak } = t, base = t.used, stride = map!.stride;
    for (let c = 0; c < n; c++) {
      const a = cells[2 * c] * stride, v = cells[2 * c + 1];
      let j = base + c;
      while (j > base && peak[j - 1] < v) { peak[j] = peak[j - 1]; at[j] = at[j - 1]; j--; }
      peak[j] = v; at[j] = a;
    }
    t.from[i] = base; t.count[i] = n; t.used += n;
  }

  function load(frustum: THREE.Frustum, v: number) {
    for (let i = 0; i < 6; i++) {
      const { normal, constant } = frustum.planes[i], o = v * 24 + i * 4;
      planes[o] = normal.x; planes[o + 1] = normal.y; planes[o + 2] = normal.z; planes[o + 3] = constant;
    }
  }
  function sees(x: number, y: number, z: number) {
    for (let v = 0; v < views; v++) {
      let o = v * 24;
      const end = o + 24;
      for (; o < end; o += 4) if (planes[o] * x + planes[o + 1] * y + planes[o + 2] * z + planes[o + 3] < -.9) break;
      if (o === end) return true;
    }
    if (!custom) return false;
    sphere.center.set(x, y, z);
    return custom.intersectsSphere(sphere);
  }
  // 0 outside every view, 2 wholly inside the first, 1 otherwise.
  function classify(t: Tile<P>) {
    let any = false;
    for (let v = 0; v < views; v++) {
      let out = false, full = true;
      for (let o = v * 24, end = o + 24; o < end; o += 4) {
        const a = planes[o], b = planes[o + 1], c = planes[o + 2], d = planes[o + 3];
        if (a * (a > 0 ? t.x1 : t.x0) + b * (b > 0 ? t.y1 : t.y0) + c * (c > 0 ? t.z1 : t.z0) + d < -.91) { out = true; break; }
        if (a * (a > 0 ? t.x0 : t.x1) + b * (b > 0 ? t.y0 : t.y1) + c * (c > 0 ? t.z0 : t.z1) + d < -.89) full = false;
      }
      if (out) continue;
      if (full) return 2;
      any = true;
    }
    return any || custom ? 1 : 0;
  }

  return {
    begin(eye: THREE.Vector3, frustum: THREE.Frustum, rear: RearView | undefined, stamping: boolean, cutting?: boolean) {
      ex = eye.x; ez = eye.z; stamp = stamping; cut = !!cutting;
      if (!map && stamp && (map = contactMap(roots.texture))) { near = map.span * .27; edge = map.span * .495; }
      counts.fill(0);
      load(frustum, 0); views = 1; custom = undefined;
      if (rear) {
        if (rear.views.length && rear.views.length < 8) for (const v of rear.views) load(v.frustum, views++);
        else custom = rear;
      }
    },
    tile(cell: number, plants: P[]) {
      let t = tiles[cell];
      if (!t || t.plants !== plants) t = tiles[cell] = pack(plants);
      if (!t.n) return;
      const gx = ex < t.x0 ? t.x0 - ex : ex > t.x1 ? ex - t.x1 : 0, gz = ez < t.z0 ? t.z0 - ez : ez > t.z1 ? ez - t.z1 : 0;
      if (gx * gx + gz * gz > t.far * t.far) return;
      const seen = classify(t);
      if (!seen && !stamp) return;
      const { f, kind, n, from, count } = t;
      const data = map ? map.data : null, origin = map ? map.origin : 0;
      for (let i = 0, o = 0; i < n; i++, o += W) {
        const x = f[o], z = f[o + 2], dx = x - ex, dz = z - ez, d2 = dx * dx + dz * dz;
        if (d2 >= f[o + 3]) continue;
        const distance = Math.sqrt(d2), reach = f[o + 5], k = kind[i], two = split[k];
        const b = 2 * k + (two && distance >= reach ? 1 : 0);
        if (counts[b] === caps[b]) continue;
        const start = f[o + 6];
        const fade = 1 - smooth(distance, two ? reach : start, f[o + 4]);
        if (fade < .01) continue;
        if (stamp) {
          if (data) {
            if (from[i] < 0) store(t, i);
            const s = fade * (1 - smooth(distance, near, edge));
            const at = t.at, peak = t.peak;
            for (let c = from[i], end = c + count[i]; c < end; c++) {
              const v = (peak[c] * s) | 0;
              if (v === 0) break;
              const a = at[c] - origin;
              if (v > data[a]) data[a] = v;
            }
          } else {
            const p = plants[i], g = list[k];
            p.footprint ??= roots.footprint(x, z, g.contact.radius * p.scale.z, g.contact.strength);
            roots.plant(p.footprint, distance, fade);
          }
        }
        if (seen === 0 || (seen === 1 && !sees(x, f[o + 1], z))) continue;
        const p = plants[i];
        if (p.contact === undefined) seat(p);
        counts[b]++;
        const target = batches[b];
        p.cover = Math.fround(two ? .5 * (fade + (1 - smooth(distance, start, reach))) : fade);
        p.batch = target.mesh;
        if (cut || target.ordered || p.slot === undefined || target.slots[p.slot] !== p)
          target.incoming[target.added++] = p;
      }
    },
    end() {
      for (let k = 0; k < list.length; k++) {
        list[k].mesh.count = counts[2 * k];
        if (split[k]) batches[2 * k + 1].mesh.count = counts[2 * k + 1];
      }
    },
  };
}
