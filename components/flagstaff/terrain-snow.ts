import type { World } from "./world";
import { snowCover } from "./terrain-grade";
import { canopyData, eachCrown, winterStand } from "./forest-shadows";
import path from "../../public/flagstaff/sky-path.json";

// Visual snowpack from a simple energy balance. `snowCover()` in
// terrain-grade.ts still drives grip; this field only feeds rendering.

const CELL = 4;
const TILE = 16; // cells per tile side
const smooth = (x: number, a: number, b: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));

// Hourly March sun positions weighted by clear-sky beam irradiance.
const suns: { x: number; y: number; z: number; w: number; hx: number; hz: number; rise: number }[] = [];
for (let i = 48; i <= 108; i += 6) {
  const [x, y, z] = path[i];
  if (y < .08) continue;
  const h = Math.hypot(x, z);
  suns.push({ x, y, z, w: Math.pow(.7, Math.pow(1 / y, .678)), hx: x / h, hz: z / h, rise: y / h });
}
const flatSun = suns.reduce((s, v) => s + v.w * v.y, 0);

export interface SnowTerms { sun: number; canopy: number; hollow: number; basin: number; lee: number; slope: number; y: number }

export function snowModel(world: World, trees: DataView | null) {
  // Canopy density on an 8 m lattice.
  const C = 8, cx0 = -5248, cz0 = 256, cw = 6784 / C, ch = 7936 / C;
  const canopy = new Float32Array(cw * ch);
  if (trees) eachCrown(trees, (x, z, h, w) => {
    const i = Math.floor((x - cx0) / C), j = Math.floor((z - cz0) / C);
    if (i < 0 || j < 0 || i >= cw || j >= ch) return;
    const { pale, creek } = winterStand(x, z, h, w, undefined);
    canopy[i + j * cw] += (Math.PI * .25 * w * w / (C * C)) * (pale || creek ? .5 : 1);
  });
  // Two separable [1 2 1] passes spread each crown over its neighbours.
  const tmp = new Float32Array(canopy.length);
  for (let pass = 0; pass < 2; pass++) {
    for (let k = 1; k < canopy.length - 1; k++) tmp[k] = .25 * canopy[k - 1] + .5 * canopy[k] + .25 * canopy[k + 1];
    for (let k = cw; k < canopy.length - cw; k++) canopy[k] = .25 * tmp[k - cw] + .5 * tmp[k] + .25 * tmp[k + cw];
  }
  const cover = (x: number, z: number) => {
    const u = (x - cx0) / C - .5, v = (z - cz0) / C - .5;
    const i = Math.floor(u), j = Math.floor(v);
    if (i < 0 || j < 0 || i >= cw - 1 || j >= ch - 1) return 0;
    const k = i + j * cw, a = u - i, b = v - j;
    return (canopy[k] * (1 - a) + canopy[k + 1] * a) * (1 - b) + (canopy[k + cw] * (1 - a) + canopy[k + cw + 1] * a) * b;
  };
  const H = world.height;

  // Terrain horizon shading varies slowly; evaluate it every 16 m.
  const horizons = new Map<number, Float32Array>();
  function horizon(x: number, z: number) {
    const i = Math.round(x / 16), j = Math.round(z / 16), key = i + j * 65536;
    let vis = horizons.get(key);
    if (vis) return vis;
    vis = new Float32Array(suns.length);
    const px = i * 16, pz = j * 16, y0 = H(px, pz) + 1;
    suns.forEach((s, n) => {
      let block = -1;
      for (let d = 12; d < 700; d *= 1.7) {
        const over = (H(px + s.hx * d, pz + s.hz * d) - y0) / d - s.rise;
        if (over > block) block = over;
      }
      vis![n] = 1 - smooth(block, -.04, .06);
    });
    horizons.set(key, vis);
    return vis;
  }

  function terms(x: number, z: number): SnowTerms {
    const y = H(x, z);
    const e = H(x + 4, z), w = H(x - 4, z), s = H(x, z + 4), n = H(x, z - 4);
    const gx = (e - w) / 8, gz = (s - n) / 8, inv = 1 / Math.sqrt(1 + gx * gx + gz * gz);
    const vis = horizon(x, z);
    let sun = 0;
    for (let k = 0; k < suns.length; k++) {
      const v = suns[k];
      const c = (-gx * v.x + v.y - gz * v.z) * inv;
      if (c <= 0) continue;
      // Crowns between this point and the sun.
      const reach = 7 / Math.max(v.rise, .3);
      const shadeBy = cover(x + v.hx * reach * .6, z + v.hz * reach * .6) + cover(x + v.hx * reach * 1.2, z + v.hz * reach * 1.2);
      sun += v.w * c * vis[k] * Math.exp(-.9 * shadeBy);
    }
    const ring = (r: number) => (H(x + r, z) + H(x - r, z) + H(x, z + r) + H(x, z - r)) / 4 - y;
    const hollow = (e + w + s + n) / 4 - y + .5 * ring(9);
    const basin = ring(28);
    // Winstral Sx: steepest upwind angle. Chinooks blow from the west.
    let sx = -1;
    for (const d of [6, 12, 24, 48]) sx = Math.max(sx, (H(x - d, z - d * .25) - y) / d);
    return { sun: sun / flatSun, canopy: Math.min(1.5, cover(x, z)), hollow, basin, lee: sx, slope: Math.hypot(gx, gz), y };
  }

  const tiles = new Map<number, Float32Array>();
  function cell(i: number, j: number) {
    const ti = Math.floor(i / TILE), tj = Math.floor(j / TILE), key = ti + tj * 65536;
    let t = tiles.get(key);
    if (!t) { t = new Float32Array(TILE * TILE).fill(NaN); tiles.set(key, t); }
    const k = (i - ti * TILE) + (j - tj * TILE) * TILE;
    let v = t[k];
    if (v !== v) {
      const x = i * CELL, z = j * CELL;
      v = t[k] = index(x, z);
    }
    return v;
  }
  function index(x: number, z: number) {
    const y = H(x, z), prior = snowCover(world, x, y, z);
    // The lower canyon keeps its few hand-placed remnants.
    const upper = smooth(y, 1960, 2040);
    if (upper <= 0) return prior;
    const f = terms(x, z), W = weights;
    const open = 1 - smooth(f.canopy, .05, .3);
    // Melt terms act in proportion to how much snow the slope carries,
    // so thin remnants on the descent keep their place.
    const deep = smooth(prior, .3, .7);
    let c = prior + W.shift * deep - W.sun * (f.sun - .7) * (.5 + .5 * deep) - W.open * open * deep
      + W.hollow * clamp(f.hollow, -1.5, 1.5) + W.basin * clamp(f.basin / 3, -1.5, 1.5)
      + W.lee * clamp(f.lee - .15, -.4, .4);
    // Hand-placed remnants near Walker Ranch stay where they were observed.
    if (z > 7190 && prior > .55) c = Math.max(c, prior);
    return prior + upper * (c - prior);
  }

  /** Visual retention on the same scale as snowCover (0.49 is the melt line). */
  function visual(x: number, y: number, z: number, road?: { distance: number; y: number } | null, step = 1) {
    if (y < 1940) return snowCover(world, x, y, z);
    let c: number;
    if (step >= 8) {
      const n = step / CELL;
      c = cell(Math.round(x / step) * n, Math.round(z / step) * n);
    } else {
      const u = x / CELL, v = z / CELL, i = Math.floor(u), j = Math.floor(v), a = u - i, b = v - j;
      c = (cell(i, j) * (1 - a) + cell(i + 1, j) * a) * (1 - b) + (cell(i, j + 1) * (1 - a) + cell(i + 1, j + 1) * a) * b;
    }
    if (road && road.distance < 25) {
      const d = road.distance, below = road.y - y;
      c += weights.below * clamp(below / 4, -1, 1) * (1 - smooth(d, 16, 25)) * smooth(y, 1960, 2040);
      // Plough throw and the shaded drainage ditch hold a ribbon of snow.
      const season = smooth(y, 2030, 2280) * (1 - .6 * smooth(z, 5150, 5600));
      // Vary its width and depth along the road.
      const swell = .5 + .3 * Math.sin(x * .11 + z * .07) + .2 * Math.sin(z * .23 - x * .17 + 1.3);
      const berm = smooth(d, 4.5, 5.4) * (1 - smooth(d, 5.6 + swell, 8 + 3 * swell));
      c += weights.berm * (.6 + .8 * swell) * season * berm * (.7 + .6 * clamp(below * 1.2 + .3, 0, 1));
    }
    return clamp(c, 0, .95);
  }
  return { terms, visual, index, tiles };
}

// Chosen near a regularised least-squares fit to snow cover read from 44
// frames of the March 2023 reference drive, then eased by eye to keep
// patches coherent. scripts/flagstaff/landform-snow.mjs scores the result.
export const weights = { shift: .03, sun: .2, open: .3, hollow: .1, basin: .03, below: .1, lee: .08, berm: .14 };

const models = new WeakMap<World, Promise<ReturnType<typeof snowModel>>>();
export function snowField(world: World) {
  let m = models.get(world);
  if (!m) { m = canopyData(world).then(t => snowModel(world, t)); models.set(world, m); }
  return m;
}
