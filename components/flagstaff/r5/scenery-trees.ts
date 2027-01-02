import type * as THREE from "three";
import { onLowerCliff } from "../forest-shadows";
import { onSideRoad } from "../road-junctions";
import { gradeRoad, walkerTrailDistance } from "../terrain-grade";
import type { World } from "../world";
import { sceneryActive } from "./scenery-common";

// A wider spread of ages and habits among the pines. All nine grown
// forms are reshaped in place, so no draw calls or bakes are added.
// Forms are then dealt out by the size and setting of each tree,
// and small groups of young pines gather at the edges of stands.

export interface SceneryHabit {
  base: number; round: number; droop: number; dense: number; reach: number;
  fork: boolean; tuft: number; spacing: number; flag: number; card: number;
  // Longest limb. Omitted, the limit of the original forms applies.
  limit?: number;
  // Limbs per whorl (up to), lift and scatter of their angle, and the
  // share of each limb that carries needles.
  whorl: number; rise: number; scatter: number; cover: number;
  // Offset of the growth seed, and how far foliage moves from the top
  // of the crown toward its lower limbs.
  seed?: number; spread?: number;
  envelope: (f: number) => number;
  vary: (u: number) => number;
  skip: (f: number, a: number) => number;
  tuning: { budget?: number; group?: number; mass?: number; fill?: number };
}

const YOUNG = 6, VETERAN = 7, FLAGGED = 4, MATURE = 1;

// A mix of short limbs that fill the core and long ones that reach out.
const mixed = (u: number) => u < .2 ? .55 + 1 * u : .85 + .45 * (u - .2) / .8;
const none = () => 0;
// The envelope of the original forms in trees-canopy.ts.
const classic = (round: number) => (f: number) => {
  const cone = Math.pow(1 - f, .5);
  const ovoid = Math.pow(Math.max(0, 1 - Math.pow(f, 2.6)), .55) * (.82 + .18 * Math.sin(Math.min(1, f * 2.2) * 1.57));
  return cone + (ovoid - cone) * round;
};
// Open windows between masses of foliage. Whole limbs are left out, so
// the gaps show sky between clothed limbs.
const windows = (share: number, turns: number, phase: number) => (f: number, a: number) =>
  f > .15 && f < .8 && Math.sin(f * turns + a + phase) > .45 ? share : 0;

const habits: Record<number, SceneryHabit> = {
  // Young pine: a full cone carried close to the ground. Coarser tufts
  // keep the needles in scale on short trees.
  [YOUNG]: { base: .07, round: .1, droop: 0, dense: .9, reach: 1, fork: false, tuft: 1.3, spacing: .85, flag: 0,
    limit: 3.3, card: 1.35, whorl: 3.4, rise: 0, scatter: .25, cover: .78, seed: 606,
    envelope: f => Math.pow(1 - f, .75) * (.85 + .15 * Math.min(1, f * 6)), vary: u => .75 + .45 * u, skip: none,
    tuning: { budget: 600, group: 1.8, mass: 1.7, fill: .7 } },
  // Mature ponderosa: a clear bole under a full, rounded crown. The
  // crown stays high for the trees beside the lane.
  [MATURE]: { base: .4, round: .7, droop: .1, dense: .9, reach: 1.02, fork: false, tuft: 1.1, spacing: .6, flag: .05,
    limit: 3.4, card: 1.25, whorl: 3, rise: .15, scatter: .4, cover: .8, seed: 101, spread: 1,
    envelope: f => Math.pow(Math.max(0, 1 - Math.pow(f, 2.4)), .6) * (.8 + .2 * Math.min(1, f * 4)), vary: mixed, skip: none,
    tuning: { budget: 950, group: 1.6, mass: 1.3, fill: .8 } },
  // Old ponderosa: a broad, forked crown with a flattened top.
  [VETERAN]: { base: .38, round: 1, droop: .14, dense: .9, reach: 1.08, fork: true, tuft: 1.1, spacing: .55, flag: .06,
    limit: 3.7, card: 1.25, whorl: 3, rise: .1, scatter: .38, cover: .85,
    envelope: f => (.85 + .15 * Math.min(1, f * 3)) * Math.pow(Math.max(0, 1 - Math.pow(f, 6)), .35), vary: u => u < .15 ? .6 : .85 + .4 * u, skip: none,
    tuning: { budget: 1000, group: 1.7, mass: 1.4, fill: .8 } },
  // One-sided crown, as on an exposed edge or beside a larger neighbour.
  [FLAGGED]: { base: .24, round: .5, droop: .1, dense: .9, reach: 1, fork: false, tuft: 1.1, spacing: .55, flag: .4,
    limit: 3.7, card: 1.25, whorl: 3, rise: .1, scatter: .35, cover: .8,
    envelope: f => Math.pow(Math.max(0, 1 - Math.pow(f, 1.8)), .6) * (.85 + .15 * Math.min(1, f * 4)), vary: mixed,
    skip: (f, a) => Math.cos(a) < -.4 ? .3 : 0,
    tuning: { budget: 850, group: 1.6, mass: 1.3, fill: .8 } },
  // The other five keep the crown base, fork and general outline of the
  // original forms, which hand-placed trees rely on. Their density runs
  // from the closed cone of 2 to the open clumps of 3.
  // Deep, forked crown in a few large masses with windows between.
  0: { base: .14, round: .55, droop: .1, dense: 1, reach: 1.05, fork: true, tuft: 1.1, spacing: .6, flag: 0,
    limit: 2.9, card: 1.25, whorl: 3.2, rise: .08, scatter: .35, cover: .85, seed: 66, spread: .3,
    envelope: classic(.55), vary: u => u < .2 ? .6 + .6 * u : .9 + .4 * u, skip: windows(.5, 10, 0),
    tuning: { budget: 1150, group: 1.6, mass: 1.3, fill: .8 } },
  // A dense, pointed cone.
  2: { base: .22, round: .15, droop: .02, dense: 1, reach: 1.05, fork: false, tuft: 1.1, spacing: .65, flag: 0,
    card: 1.25, whorl: 3.2, rise: .05, scatter: .25, cover: .8, seed: 22, spread: .8,
    envelope: f => Math.pow(1 - f, .8) * (.9 + .1 * Math.min(1, f * 5)), vary: u => .8 + .4 * u, skip: none,
    tuning: { budget: 1100, group: 1.7, mass: 1.4, fill: .8 } },
  // The most open crown: loose, drooping lobes with sky between them.
  3: { base: .19, round: .6, droop: .16, dense: 1, reach: 1.05, fork: true, tuft: 1.1, spacing: .7, flag: .1,
    card: 1.2, whorl: 3, rise: .05, scatter: .42, cover: .78, seed: 11, spread: .4,
    envelope: f => classic(.6)(f) * (.85 + .25 * Math.sin(f * 13)), vary: u => u < .25 ? .6 + .6 * u : .85 + .45 * u,
    skip: windows(.5, 13, 2),
    tuning: { budget: 1000, group: 1.4, mass: 1.1, fill: .85 } },
  // A tapering crown over a clear bole, for crowded stands and the lane edge.
  5: { base: .37, round: .2, droop: .04, dense: 1, reach: .95, fork: false, tuft: 1.05, spacing: .6, flag: 0,
    card: 1.2, whorl: 3.2, rise: .1, scatter: .3, cover: .8, seed: 11, spread: .7,
    envelope: f => Math.pow(1 - f, .8) * (.85 + .15 * Math.min(1, f * 6)), vary: mixed, skip: windows(.45, 9, 4),
    tuning: { budget: 950, group: 1.4, mass: 1.1, fill: .85 } },
  // Forked and upright, with a ragged outline.
  8: { base: .24, round: .25, droop: .03, dense: 1, reach: .95, fork: true, tuft: 1.1, spacing: .65, flag: .08,
    card: 1.2, whorl: 3, rise: .1, scatter: .4, cover: .78, spread: .6,
    envelope: classic(.25), vary: u => u < .2 ? .6 : .75 + .6 * u, skip: windows(.4, 12, 1),
    tuning: { budget: 1050, group: 1.5, mass: 1.2, fill: .85 } },
};

export function sceneryHabit(world: World, variant: number) {
  return sceneryActive(world) ? habits[variant] : undefined;
}

type Tree = { x: number; y: number; z: number; h: number; w: number; angle: number; species: string;
  variant: number; tint: number; hue: number; lean: number; scn?: number[] };

const bucket = (x: number, z: number) => Math.floor(x / 64) + Math.floor(z / 64) * 65536;
const smooth = (v: number, a: number, b: number) => { const t = Math.min(1, Math.max(0, (v - a) / (b - a))); return t * t * (3 - 2 * t); };

function hash(i: number, j: number, k = 0) {
  let h = Math.imul(i, 0x27d4eb2d) ^ Math.imul(j, 0x165667b1) ^ Math.imul(k + 1, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b); h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
function noise(x: number, z: number, k: number) {
  const i = Math.floor(x), j = Math.floor(z);
  let a = x - i, b = z - j; a = a * a * (3 - 2 * a); b = b * b * (3 - 2 * b);
  const p = hash(i, j, k), q = hash(i + 1, j, k), r = hash(i, j + 1, k), s = hash(i + 1, j + 1, k);
  return (p + (q - p) * a) * (1 - b) + (r + (s - r) * a) * b;
}

// Trees matched by hand to the drive keep their form.
function landmark(x: number, z: number) {
  return (x < -3800 && z > 7300) || (Math.abs(x + 105) < 2 && z > 1935 && z < 1965) ||
    (x === -92.5 && z === 1902.5) || (Math.abs(x - 5) < 60 && Math.abs(z - 1570) < 60);
}
// Individually placed stems in forest.ts: [metres along, offset].
const placed = [[325.7, -5.92], [335, -7.7], [602, -6.8], [1480, -7.5], [1492, -7.4], [1746, 6.39], [1751, 6.78],
  [1755, 5.99], [1760, 6.5], [7331.87, 6.2], [7333.8, 6.6], [7337.5, 5.97]];
// Closest surviving form for a fixed tree whose slot changed character.
const standIn: Record<number, number> = { [FLAGGED]: 1, [YOUNG]: 0, [VETERAN]: 1 };

// Yards, trailheads and the fenced pasture stay clear of new growth.
function reserved(x: number, z: number) {
  return (x > 90 && x < 300 && z > 1900 && z < 2320) || (Math.abs(x - 5) < 45 && Math.abs(z - 1560) < 60) ||
    (x < -3790 && z > 7280) || (x > -3880 && x < -3700 && z > 6580 && z < 6800) ||
    (x > -3160 && x < -2740 && z > 4120 && z < 4420) || onLowerCliff(x, z);
}

// Weights per form 0..8 for each class of tree.
const weights = [
  [0, 0, 3, 0, 0, 0, 7, 0, 2],          // sapling
  [1.5, .5, 4, .8, 1.2, 1.5, 2.4, 0, 3.5], // young
  [.5, 1.4, 1.5, 1.4, 1, 4, 0, .5, 3],   // slender, crowded
  [1.8, 2, 1.5, 1.2, 1.3, 2, 0, 1.6, 1.8], // mature
  [1.8, 2.6, 0, 1.2, 1.2, 1.4, 0, 3.8, .4],    // old
];

function deal(h: number, w: number, pick: number, open: number) {
  const stocky = w / h;
  const row = weights[h < 6.5 ? 0 : h < 10 ? 1 : h > 17 || (h > 14 && stocky > .55) ? 4 : stocky < .4 ? 2 : 3];
  const flag = .6 + 1.4 * open;
  let total = 0;
  for (let i = 0; i < 9; i++) total += i === FLAGGED ? row[i] * flag : row[i];
  let u = pick * total;
  for (let i = 0; i < 9; i++) {
    u -= i === FLAGGED ? row[i] * flag : row[i];
    if (u < 0) return i;
  }
  return 0;
}

export function sceneryForest(world: World) {
  if (!sceneryActive(world)) return null;
  const ground = gradeRoad(world);
  const probe = { x: 0, y: 0, z: 0 };
  const grid = new Uint8Array(64);
  const at = (x: number, z: number) => (Math.floor(x / 8) & 7) + (Math.floor(z / 8) & 7) * 8;
  const crowd = (x: number, z: number) => {
    const i = Math.floor(x / 8) & 7, j = Math.floor(z / 8) & 7;
    let n = 0, m = 0;
    for (let b = Math.max(0, j - 1); b <= Math.min(7, j + 1); b++) for (let a = Math.max(0, i - 1); a <= Math.min(7, i + 1); a++) { n += grid[a + b * 8]; m++; }
    return n * 9 / m;
  };

  function dress(t: Tree, open: number, local: boolean, fixed: boolean) {
    const i = Math.round(t.x * 4), j = Math.round(t.z * 4);
    const r = (k: number) => hash(i, j, k);
    const road = local ? world.nearest(t.x, t.z) : null;
    const d = road ? road.distance : 99;
    if (!fixed && d >= 6.5) {
      t.variant = deal(t.h, t.w, r(1), open);
      // Low, full crowns stay off the shoulder.
      if (t.variant === YOUNG && d < 7 + t.w * .5) t.variant = 2;
      // Exposed crowns lean away from the prevailing westerly wind.
      if (t.variant === FLAGGED) t.angle = .4 + (r(2) - .5) * 2.6;
    } else if (t.variant in standIn) t.variant = t.h < 3 ? YOUNG : standIn[t.variant];
    // Clumps of a few dozen metres share a cast; each tree varies within it.
    const clump = noise(t.x / 38, t.z / 38, 11) - .5, cast = noise(t.x / 55, t.z / 55, 12) - .5;
    const tone = 1 + .36 * clump + .3 * (r(3) - .5);
    const warm = .9 * cast + .8 * (r(4) - .5) + (t.variant === YOUNG ? .12 : 0);
    const cool = t.variant === 5 || t.variant === 8 ? .06 : 0;
    const free = fixed ? 0 : smooth(d, 7, 16);
    const grow = 1 + free * .2 * (r(5) - .5), spread = 1 + free * .2 * (r(6) - .5);
    const leanA = r(7) * 6.283, lean = free * (.015 + .06 * r(8) ** 3) * (t.variant === FLAGGED ? 1.4 : 1);
    t.scn = [tone * (1 + .2 * warm - cool), tone * (1 + .03 * warm), tone * (1 - .3 * warm + 1.6 * cool),
      grow, spread, Math.cos(leanA) * lean, Math.sin(leanA) * lean, 0];
  }

  // Runs once, when the inventory is built.
  function prepare(cells: Map<number, Tree[]>) {
    // Distance band to the road on a 16 m grid, out to about 70 m.
    const band = new Map<number, number>(), local = new Set<number>();
    const fine = (x: number, z: number) => Math.floor(x / 16) + Math.floor(z / 16) * 65536;
    for (let s = 0; s <= world.length; s += 8) {
      const p = world.sample(s), k = fine(p.x, p.z);
      local.add(bucket(p.x, p.z));
      for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) local.add(bucket(p.x, p.z) + a + b * 65536);
      if (band.get(k) === 0) continue;
      for (let a = -4; a <= 4; a++) for (let b = -4; b <= 4; b++) {
        const e = Math.hypot(a, b) * 16, c = k + a + b * 65536;
        if (e < 72 && e < (band.get(c) ?? 99)) band.set(c, e);
      }
    }
    const held = placed.map(([s, o]) => { const p = world.sample(s); return [p.x - p.dz * o, p.z + p.dx * o]; });
    const fixedAt = (x: number, z: number) => landmark(x, z) ||
      (x * 4 !== Math.round(x * 4) && held.some(([u, v]) => Math.abs(u - x) < .05 && Math.abs(v - z) < .05));

    for (const [key, cell] of cells) {
      grid.fill(0);
      let pines = 0;
      for (const t of cell) if (t.species === "pine") { pines++; const g = at(t.x, t.z); if (grid[g] < 255) grid[g]++; }
      if (!pines) continue;
      const near = local.has(key), count = cell.length;
      let added = 0;
      for (let n0 = 0; n0 < count; n0++) {
        const t = cell[n0];
        if (t.species !== "pine") continue;
        const c = crowd(t.x, t.z), fixed = fixedAt(t.x, t.z);
        dress(t, 1 - smooth(c, 4, 14), near, fixed);
        if (!near || fixed || added >= 8) continue;
        const away = band.get(fine(t.x, t.z));
        if (away === undefined) continue;
        const i = Math.round(t.x * 4), j = Math.round(t.z * 4);
        let k = 20;
        const r = () => hash(i, j, k++);
        const open = 1 - smooth(c, 2, 12);
        const chance = (.01 + .26 * open * open) * smooth(noise(t.x / 45, t.z / 45, 13), .3, .65) * (1 - smooth(away, 40, 72));
        if (r() >= chance || reserved(t.x, t.z)) continue;
        const dir = r() * 6.283, out = t.w * .5 + 1.5 + 5 * r();
        const cx = t.x + Math.cos(dir) * out, cz = t.z + Math.sin(dir) * out;
        const n = 2 + Math.floor(r() * 3), big = 2.4 + 3.2 * r();
        for (let m = 0; m < n; m++) {
          const a = r() * 6.283, o = m ? 1.2 + 3.5 * r() : 0;
          const x = cx + Math.cos(a) * o, z = cz + Math.sin(a) * o;
          const h = m ? big * (.4 + .45 * r()) : big, w = h * (.55 + .2 * r());
          const angle = r() * 6.283, tint = .7 + .4 * r(), hue = r() - .5, tone = 1.05 + .2 * (r() - .5);
          const lx = (r() - .5) * .06, lz = (r() - .5) * .06;
          if (bucket(x, z) !== key) continue;
          const road = world.nearest(x, z);
          if (road && (road.distance < 10 + w * .5 || road.s < 20 || road.s > world.length - 60)) continue;
          if (onSideRoad(x, z, 3) || walkerTrailDistance(x, z) < 4 || reserved(x, z)) continue;
          const slope = Math.hypot(world.height(x + 1.5, z) - world.height(x - 1.5, z), world.height(x, z + 1.5) - world.height(x, z - 1.5)) / 3;
          if (slope > .65) continue;
          if (cell.some(q => q.species !== "brush" && (q.x - x) ** 2 + (q.z - z) ** 2 < (q.scn?.[7] ? 1.2 : (1 + q.w * .3) ** 2))) continue;
          const y = ground(x, z, road);
          probe.x = x; probe.y = y + .6; probe.z = z;
          if (world.collisions && world.collisions.clearance(probe, probe, 1.2) < 1) continue;
          cell.push({ x, y: y - .05, z, h, w, angle, species: "pine", variant: YOUNG, tint, hue, lean: 0,
            scn: [tone * 1.06, tone * 1.03, tone * .9, 1, 1, lx, lz, h > 3 ? 1 : 2] });
          added++;
        }
      }
    }
  }

  return {
    prepare,
    // Returns true for the smallest added saplings, which always use
    // the lighter tier.
    apply(t: Tree, matrix: THREE.Matrix4, color: THREE.Color) {
      const s = t.scn;
      if (!s) return false;
      color.r *= s[0]; color.g *= s[1]; color.b *= s[2];
      const e = matrix.elements;
      e[0] *= s[4]; e[2] *= s[4]; e[8] *= s[4]; e[10] *= s[4];
      e[5] *= s[3]; e[4] = e[4] * s[3] + e[5] * s[5]; e[6] = e[6] * s[3] + e[5] * s[6];
      return s[7] > 1;
    },
  };
}
