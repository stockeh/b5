import * as THREE from "three";

// Sky visibility inside one reference pine. Permanent sprays deposit
// their needle area in a 16 m grid. Each node then traces a fixed fan
// of rays through that grid, so the core, the underside of a heavy
// whorl and the gap beside a missing limb all receive different light.
const side = 16, cells = side * side * side;
const index = (x: number, y: number, z: number) => x + side * z + side * side * y;

// Extinction per square metre of spray card in a cubic metre.
const extinction = .2;

const rays: [number, number, number, number][] = [];
{
  // Fibonacci hemisphere with a few rays below the horizon. Upper rays
  // carry more of the sky's energy.
  const count = 18;
  for (let i = 0; i < count; i++) {
    const y = 1 - 1.35 * (i + .5) / count;
    const r = Math.sqrt(1 - y * y), a = i * 2.39996323;
    rays.push([r * Math.cos(a), y, r * Math.sin(a), .25 + .75 * Math.max(0, y + .2)]);
  }
}

// Both mesh tiers share the same permanent sprays, so trace once.
const traced = new Map<number, CanopyVolume>();

export class CanopyVolume {
  private baked = false;

  static shared(key: number) {
    let volume = traced.get(key);
    if (!volume) traced.set(key, volume = new CanopyVolume());
    return volume;
  }

  private readonly density = new Float32Array(cells);
  // xyz: direction of least occlusion, w: visible fraction of the sky.
  private readonly light = new Float32Array(cells * 4);

  add(a: THREE.Vector3, b: THREE.Vector3, area: number) {
    if (this.baked) return;
    for (const t of [.25, .55, .85]) {
      const x = Math.floor(8 + a.x + (b.x - a.x) * t);
      const y = Math.floor(2 + a.y + (b.y - a.y) * t);
      const z = Math.floor(8 + a.z + (b.z - a.z) * t);
      if (x < 0 || x >= side || y < 0 || y >= side || z < 0 || z >= side) continue;
      this.density[index(x, y, z)] += area / 3;
    }
  }

  bake() {
    if (this.baked) return;
    this.baked = true;
    const d = this.density;
    let total = 0;
    for (const r of rays) total += r[3];
    for (let y = 0; y < side; y++) for (let z = 0; z < side; z++) for (let x = 0; x < side; x++) {
      // Only nodes near the crown are ever sampled.
      if ((x - 7.5) ** 2 + (z - 7.5) ** 2 > 56) {
        const o = 4 * index(x, y, z);
        this.light[o + 1] = 1;
        this.light[o + 3] = 1;
        continue;
      }
      const own = .5 * d[index(x, y, z)];
      let bx = 0, by = 0, bz = 0, sum = 0;
      for (const [rx, ry, rz, w] of rays) {
        let depth = own;
        for (let s = 1; s <= 7; s++) {
          const i = Math.round(x + rx * s), j = Math.round(y + ry * s), k = Math.round(z + rz * s);
          if (i < 0 || i >= side || j < 0 || j >= side || k < 0 || k >= side) break;
          depth += d[index(i, j, k)];
        }
        const v = w * Math.exp(-extinction * depth);
        sum += v;
        bx += rx * v; by += ry * v; bz += rz * v;
      }
      const o = 4 * index(x, y, z);
      this.light[o] = bx / total;
      this.light[o + 1] = by / total;
      this.light[o + 2] = bz / total;
      this.light[o + 3] = sum / total;
    }
  }

  // Trilinear lookup. Returns visibility and writes the open direction.
  sample(x: number, y: number, z: number, open: THREE.Vector3) {
    const clamp = THREE.MathUtils.clamp;
    x = clamp(x + 7.5, 0, side - 1);
    y = clamp(y + 1.5, 0, side - 1);
    z = clamp(z + 7.5, 0, side - 1);
    const ix = Math.min(side - 2, Math.floor(x)), iy = Math.min(side - 2, Math.floor(y)),
      iz = Math.min(side - 2, Math.floor(z));
    x -= ix; y -= iy; z -= iz;
    let bx = 0, by = 0, bz = 0, v = 0;
    for (let c = 0; c < 8; c++) {
      const cx = c & 1, cy = (c >> 1) & 1, cz = c >> 2;
      const w = (cx ? x : 1 - x) * (cy ? y : 1 - y) * (cz ? z : 1 - z);
      const o = 4 * index(ix + cx, iy + cy, iz + cz);
      bx += w * this.light[o]; by += w * this.light[o + 1];
      bz += w * this.light[o + 2]; v += w * this.light[o + 3];
    }
    open.set(bx, by, bz);
    return v;
  }
}
