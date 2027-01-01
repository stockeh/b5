// How each species meets the ground. Indexed like SPECIES.

export interface Footing {
  litter: number;   // depth of the fallen litter, 0..1
  broad: number;    // 0 fine leaves and twigs .. 1 broad leaves
  spread: number;   // litter reach as a share of the crown radius
  contact: number;  // sky hidden at the root crown, 0..1
  flare: number;    // extra radius where a stem enters the soil
  roots: number;    // surface roots per stout stem
  stubs: number;    // broken dead stubs around the crown
  debris: number;   // fallen sticks
  leaves: number;   // loose litter cards
  grass: number;    // sheltered grass around the crown, 0..1
  clear: number;    // grass suppressed inside the crown, 0..1
  trap: number;     // snow caught by the stems, 0..1
}

const f = (litter: number, broad: number, spread: number, contact: number, flare: number, roots: number,
  stubs: number, debris: number, leaves: number, grass: number, clear: number, trap: number): Footing =>
  ({ litter, broad, spread, contact, flare, roots, stubs, debris, leaves, grass, clear, trap });

export const footing: Footing[] = [
  // litter broad spread contact flare roots stubs debris leaves grass clear trap
  f(.7, .15, 1.15, .55, .45, 1, 3, 4, 8, .6, .4, .7),        // mahogany
  f(.9, .7, 1.3, .65, .5, 1, 3, 5, 12, .5, .6, .7),          // wild plum
  f(.65, .15, 1.2, .6, .25, 0, 3, 5, 8, 1, .3, .8),          // willow
  f(.85, .7, 1.25, .6, .6, 2, 2, 5, 12, .6, .5, .6),     // chokecherry
  f(.7, .25, 1.15, .7, .35, 1, 4, 4, 8, .7, .6, 1),      // skunkbush
  f(.85, .9, 1.2, .6, .7, 3, 1, 4, 12, .5, .4, .5),      // maple
  f(.75, 0, 1.05, 1, .4, 1, 1, 2, 4, .3, 1, 1),         // common juniper
  f(.6, .3, 1.15, .55, .2, 0, 4, 4, 8, .8, .4, .8),      // currant
  f(.5, .1, 1.05, .6, .3, 1, 3, 3, 4, .6, .6, .9),       // ceanothus
  f(.3, 0, .9, .7, 0, 0, 0, 0, 3, .7, .7, .6),           // yucca
];

// Forms within a shared slot that differ from its default.
const forms: Record<string, Partial<Footing>> = {
  oak: { litter: 1, broad: 1, spread: 1.35 },
  dogwood: { broad: .6 },
  smoothsumac: { litter: .75, broad: .6, contact: .45, flare: .3, roots: 0, stubs: 2, clear: .3, trap: .5, grass: .9 },
  aspen: { litter: .8, broad: .8, flare: .5, roots: 1, stubs: 1, grass: .8 },
  rockjuniper: { litter: .85, spread: 1.2, contact: .9, flare: .7, roots: 2, clear: .8 },
  cliffbush: { litter: .5, grass: .4, roots: 1 },
  rose: { litter: .5, broad: .2, flare: .1, grass: 1, clear: .2 },
};

const cache = new Map<string, Footing>();
export function footingOf(plant: { species: number; form?: string }): Footing {
  const base = footing[plant.species] ?? footing[0];
  const extra = plant.form ? forms[plant.form] : undefined;
  if (!extra) return base;
  const key = plant.species + plant.form!;
  let hit = cache.get(key);
  if (!hit) cache.set(key, hit = { ...base, ...extra });
  return hit;
}

export function rng(seed: number) {
  let s = seed | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function hash2(x: number, z: number, salt = 0) {
  let h = Math.imul(Math.round(x * 16), 0x27d4eb2d) ^ Math.imul(Math.round(z * 16), 0x165667b1) ^ Math.imul(salt, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

export const clamp01 = (x: number) => x < 0 ? 0 : x > 1 ? 1 : x;
export const smooth = (x: number, a: number, b: number) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };

// Prevailing winter wind on the Front Range blows from the west (+x),
// a little toward the south.
export const LEE: [number, number] = [.96, .28];

// How readily snow melts back from one plant, 0 (heaped) .. 1 (thawed).
// Must match bgMelt in grounding-shader.ts.
export const meltOf = (seed: number, shade: number) => {
  const h = (seed * 7.31 + .137) % 1;
  return clamp01(h * 1.3 - .15 - .4 * shade);
};

// Distance in metres at which beds have faded out.
export const BED_FAR = 52;
