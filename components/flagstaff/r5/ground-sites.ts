import type { Habitat, Site } from "../undergrowth-habitat";

// Habitat sampled on a 2 m lattice over one cell, so dense scatter costs
// a few dozen habitat lookups per cell.

export const SITE_STEP = 2;
export type Ground = (x: number, z: number, slope?: { x: number; z: number }) => number;

type Grid = ((x: number, z: number) => Site | null) | null;
const grids = new WeakMap<Habitat, Map<number, Grid>>();

// Grass and debris share each cell's grid, as do regrowths on approach.
export function siteGrid(land: Habitat, x0: number, z0: number, size: number): Grid {
  let cells = grids.get(land);
  if (!cells) grids.set(land, cells = new Map());
  const key = (x0 / size) * 65536 + z0 / size + size * 1e10;
  let g = cells.get(key);
  if (g === undefined) {
    if (cells.size > 1500) cells.clear();
    cells.set(key, g = sampleGrid(land, x0, z0, size));
  }
  return g;
}

function sampleGrid(land: Habitat, x0: number, z0: number, size: number): Grid {
  const n = Math.round(size / SITE_STEP) + 1;
  const grid: (Site | null)[] = new Array(n * n);
  let any = false;
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    let x = x0 + i * SITE_STEP, z = z0 + j * SITE_STEP;
    // The habitat starts 5 m from the centreline. Pull edge samples out.
    const road = land.world.nearest(x, z);
    if (road && road.distance < 5.05 && road.distance > 3.6) {
      const p = land.world.sample(road.s), push = (5.1 - road.distance) * (road.lateral < 0 ? -1 : 1);
      x -= p.dz * push; z += p.dx * push;
    }
    const s = land.sample(x, z);
    grid[j * n + i] = s ? { ...s } : null;
    if (s) any = true;
  }
  if (!any) return null;
  const out = {} as Site;
  // Nearest sample, with height and gradient interpolated.
  return (x: number, z: number): Site | null => {
    const u = Math.min(n - 1.001, Math.max(0, (x - x0) / SITE_STEP)), v = Math.min(n - 1.001, Math.max(0, (z - z0) / SITE_STEP));
    const i = Math.floor(u), j = Math.floor(v), fu = u - i, fv = v - j;
    const a = grid[j * n + i], b = grid[j * n + i + 1], c = grid[(j + 1) * n + i], d = grid[(j + 1) * n + i + 1];
    const near = fv < .5 ? (fu < .5 ? a : b) : (fu < .5 ? c : d);
    if (!near) return null;
    out.slope = near.slope; out.s = near.s; out.side = near.side; out.rise = near.rise; out.wet = near.wet;
    out.sun = near.sun; out.brush = near.brush; out.meadow = near.meadow; out.foothill = near.foothill;
    if (a && b && c && d) {
      const wa = (1 - fu) * (1 - fv), wb = fu * (1 - fv), wc = (1 - fu) * fv, wd = fu * fv;
      out.y = a.y * wa + b.y * wb + c.y * wc + d.y * wd;
      out.gx = a.gx * wa + b.gx * wb + c.gx * wc + d.gx * wd;
      out.gz = a.gz * wa + b.gz * wb + c.gz * wc + d.gz * wd;
      out.snow = a.snow * wa + b.snow * wb + c.snow * wc + d.snow * wd;
      out.shade = a.shade * wa + b.shade * wb + c.shade * wc + d.shade * wd;
      out.grass = a.grass * wa + b.grass * wb + c.grass * wc + d.grass * wd;
      out.distance = a.distance * wa + b.distance * wb + c.distance * wc + d.distance * wd;
    } else {
      out.y = near.y; out.gx = near.gx; out.gz = near.gz; out.snow = near.snow;
      out.shade = near.shade; out.grass = near.grass; out.distance = near.distance;
    }
    return out;
  };
}
