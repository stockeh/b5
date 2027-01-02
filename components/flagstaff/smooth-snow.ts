import type { World } from "./world";
import { start, end } from "./course";
import { snowField } from "./terrain-snow";
import { prepared } from "./r5/loading-ready";

// The visual snowpack is solved lazily on a 4 m lattice. Solve it for
// the whole corridor at load, at the spacing each terrain ring reads, so
// driving and seeking only look values up. The cache holds the same
// numbers either way.

// [spacing in metres, half width of the corridor]
const desktop = [[4, 240], [8, 400], [16, 800]];
const phone = [[4, 140], [8, 270], [16, 530]];

export async function surveySnow(world: World, report: (part: number) => Promise<void>) {
  const field = await snowField(world).catch(() => null);
  if (!field) return;
  const early = prepared<Map<number, Float32Array>>(world.signal, "snow");
  const tiles = early && await early;
  if (tiles) {
    for (const [key, tile] of tiles) {
      const own = field.tiles.get(key);
      if (!own) field.tiles.set(key, tile);
      else for (let k = 0; k < tile.length; k++) if (own[k] !== own[k]) own[k] = tile[k];
    }
    return;
  }
  const bands = world.mobile ? phone : desktop;
  const block = 32;
  const stations = [];
  for (let s = start; s <= end + 64; s += 64) stations.push(world.sample(Math.min(s, end)));
  const done = new Set<number>();
  let n = 0;
  for (const [spacing, reach] of bands) {
    const seen = new Set<number>();
    for (let k = 0; k < stations.length; k++) {
      const p = stations[k];
      const i0 = Math.floor((p.x - reach) / block), i1 = Math.floor((p.x + reach) / block);
      const j0 = Math.floor((p.z - reach) / block), j1 = Math.floor((p.z + reach) / block);
      for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) {
        const key = i * 4096 + j;
        if (seen.has(key) || done.has(key)) continue;
        seen.add(key);
        for (let x = 0; x < block; x += spacing) for (let z = 0; z < block; z += spacing) {
          const wx = i * block + x, wz = j * block + z;
          const y = world.height(wx, wz);
          if (y >= 1940) field.visual(wx, y, wz, null, Math.max(8, spacing));
        }
      }
      if (k % 8 === 7) await report((n + k / stations.length) / bands.length);
    }
    for (const key of seen) done.add(key);
    n++;
  }
}
