// Ecological profiles for the shrubs along Flagstaff Road, one per form
// in FORMS of lead-types.ts. Habitats follow Hogan's floristic survey of
// the Boulder Mountain Park, CSU Extension's native shrub tables and the
// species sheet gathered for this round.

/** Conditions at one point. All but `y`, `s` and `slope` run 0..1. */
export interface Ground {
  y: number;       // elevation, m
  s: number;       // chainage along the road, m
  slope: number;   // rise over run
  wet: number;     // soil moisture
  channel: number; // 0..1 ground wet enough for riparian shrubs
  sun: number;     // insolation of the aspect, .5 on the level
  shade: number;   // canopy cover overhead, about .3 in closed forest
  edge: number;    // closeness to a forest edge
  rock: number;    // steep, convex or beside an outcrop
  verge: number;   // disturbed ground beside the road
  hollow: number;  // -1 on a crest .. 1 in a gully
  snow: number;
  meadow: number;
}

export interface Profile {
  name: string;
  /** Height in metres the stand is sized around. 0 follows the models. */
  stature: number;
  /** Relative abundance where conditions are ideal. */
  weight: number;
  /** Preferred bands [low, high], with soft shoulders outside. */
  wet: [number, number];
  sun: [number, number];
  shade: [number, number];
  elev: [number, number];
  /** Affinity for rock, forest edge, verge and gullies, about -1..1. */
  rock: number;
  edge: number;
  verge: number;
  gully: number;
  riparian: boolean;
  /** Colony radius in metres, typical members, generations of spread. */
  spread: number;
  brood: number;
  gens: number;
  /** Share of the summed crown radii kept between siblings. */
  pack: number;
  /** Stretch along the fall line (+) or along the contour (-). */
  flow: number;
  /** Chance that a founder stands alone. */
  lone: number;
  /** Downhill lean per unit of slope, and outward splay at the rim. */
  align: number;
  splay: number;
  /** Strength of colony-to-colony hue shifts, and drift toward olive. */
  hue: number;
  olive: number;
  /** How strongly history gathers the species into separate stands. */
  patchy: number;
  friends: string[];
  /** Extra weight along particular stretches of road. */
  zone?: (g: Ground) => number;
}

const base: Profile = {
  name: "", stature: 0.0, weight: 1, wet: [.2, .7], sun: [.2, .9], shade: [0, .3], elev: [1500, 2700],
  rock: 0, edge: .2, verge: 0, gully: 0, riparian: false, spread: 3.5, brood: 5, gens: 2, pack: .75, flow: 0,
  lone: .15, align: .2, splay: .1, hue: 1, olive: 0, patchy: 1, friends: [],
};
const smooth = (x: number, a: number, b: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const grove = (s: number) => smooth(s, 7900, 8060) * (1 - smooth(s, 8280, 8450));
const upper = (s: number) => smooth(s, 5200, 6600);

const list: (Partial<Profile> & { name: string })[] = [
  // Stiff vase on dry, rocky, sunny slopes, in loose stands.
  { name: "mahogany", stature: 1.61, weight: 2.8, wet: [0, .4], sun: [.35, 1], shade: [0, .25], elev: [1500, 2500],
    rock: .5, edge: .1, gully: -.3, spread: 5.5, brood: 7, pack: 1, flow: -.5,
    lone: .15, align: .22, splay: .07, hue: .6, friends: ["skunkbush", "currant", "ceanothus"],
    zone: g => 1 + .5 * smooth(g.s, 2500, 3500) - 1.1 * upper(g.s) },
  // Dense, impenetrable thickets in lower draws.
  { name: "plum", stature: 2.39, weight: 1.5, wet: [.3, .85], sun: [.2, 1], shade: [0, .25], elev: [1500, 1950],
    rock: -.4, edge: .3, verge: .2, gully: .6, spread: 5.5, brood: 9, gens: 3, pack: .55, flow: .8,
    lone: .05, align: .12, splay: .14, hue: .8, patchy: 1.4, friends: ["rose", "chokecherry", "currant"] },
  // Only creek, seep and wet meadow. Clones run along the water.
  { name: "willow", stature: 2.39, weight: 2.5, wet: [.6, 1], sun: [.1, 1], shade: [0, .3], elev: [1500, 3200], riparian: true,
    rock: -.6, edge: 0, gully: .6, spread: 4.5, brood: 9, pack: .58, flow: 1,
    lone: .05, align: .1, splay: .14, hue: 1.4, olive: 1, friends: ["dogwood", "rose", "chokecherry"] },
  { name: "dogwood", stature: 1.93, weight: 1.6, wet: [.55, 1], sun: [0, .7], shade: [.05, .5], elev: [1500, 2600], riparian: true,
    rock: -.4, edge: .3, gully: .7, spread: 3, brood: 4, pack: .7, flow: .8,
    lone: .1, align: .15, splay: .14, hue: 1, friends: ["willow", "maple", "rose"] },
  // The main tall shrub: clonal thickets in gullies and at forest edges.
  { name: "chokecherry", stature: 3.04, weight: 1.35, wet: [.25, .9], sun: [0, .85], shade: [0, .32], elev: [1500, 2250],
    rock: -.1, edge: .6, verge: .2, gully: .6, spread: 5.5, brood: 9, gens: 3, pack: .55, flow: .8,
    lone: .08, align: .12, splay: .13, hue: .9, friends: ["rose", "ninebark", "maple", "currant"],
    zone: g => 1.1 - .2 * smooth(g.s, 2500, 3500) - .6 * upper(g.s) + .4 * smooth(g.s, 9800, 10400) },
  // Low mounds on open sunny banks.
  { name: "skunkbush", stature: 1.24, weight: 3.6, wet: [0, .45], sun: [.35, 1], shade: [0, .25], elev: [1500, 2150],
    rock: .2, edge: .1, verge: .3, gully: -.2, spread: 5, brood: 6, pack: 1.05, flow: -.5,
    lone: .2, align: .28, splay: .06, hue: .7, friends: ["mahogany", "yucca", "currant"] },
  // Clonal colonies of stout stems on lower south slopes and verges.
  { name: "smoothsumac", stature: 1.66, weight: 1.7, wet: [.1, .55], sun: [.4, 1], shade: [0, .2], elev: [1500, 1950],
    rock: -.3, edge: .1, verge: .7, spread: 3.5, brood: 7, pack: .75, flow: -.6,
    lone: .03, align: .12, splay: .05, hue: .9, patchy: 1.6, friends: ["rose", "skunkbush"] },
  // Clumps of slender stems in shady, rocky draws.
  { name: "maple", stature: 4.05, weight: 3.0, wet: [.3, .95], sun: [0, .6], shade: [.04, .5], elev: [1600, 2600],
    rock: .2, edge: .5, verge: -.3, gully: .7, spread: 5, brood: 6, pack: .7, flow: .7,
    lone: .2, align: .08, splay: .08, hue: .8, friends: ["ninebark", "chokecherry", "cliffbush"], zone: g => 1 - .75 * upper(g.s) },
  // Suckers around the aspen grove.
  { name: "aspen", stature: 2.48, weight: .25, wet: [.2, 1], sun: [0, 1], shade: [0, .4], elev: [2150, 3200],
    edge: .6, spread: 5, brood: 5, pack: 1.1, lone: .1, align: .05, splay: .04, hue: .5,
    friends: ["commonjuniper", "rose"], zone: g => 1 + 25 * grove(g.s) },
  // Spreading mats under and beside conifers, mostly higher up.
  { name: "commonjuniper", weight: 1.0, wet: [.05, .8], sun: [0, 1], shade: [.06, .5], elev: [1850, 3300],
    rock: .3, edge: .8, verge: -.3, spread: 6, brood: 4, gens: 2, pack: 1.3, flow: 0,
    lone: .45, align: .45, splay: .03, hue: .7, friends: ["ceanothus", "currant", "ninebark"],
    zone: g => .45 + 6 * upper(g.s) - 3 * smooth(g.s, 9800, 10400) },
  // Scattered upright cones on dry rocky slopes.
  { name: "rockjuniper", stature: 2.3, weight: 2.2, wet: [0, .4], sun: [.35, 1], shade: [0, .25], elev: [1600, 2500],
    rock: .8, edge: .3, verge: -.4, gully: -.3, spread: 5, brood: 2, gens: 1, pack: 1.2,
    lone: .6, align: .06, splay: .03, hue: .6, friends: ["currant", "skunkbush", "mahogany"] },
  // Rounded and twiggy on dry rocky ground at every elevation.
  { name: "currant", stature: 1.2, weight: 1.8, wet: [0, .6], sun: [.3, 1], shade: [0, .28], elev: [1500, 3000],
    rock: .5, edge: .4, verge: .2, spread: 4, brood: 5, gens: 2, pack: 1,
    lone: .2, align: .25, splay: .07, hue: .7, friends: ["skunkbush", "ceanothus", "rose", "commonjuniper"],
    zone: g => 1 + 2 * smooth(g.s, 9800, 10400) },
  { name: "ninebark", stature: 0.92, weight: 1.1, wet: [.25, .9], sun: [0, .55], shade: [.1, .5], elev: [1600, 3000],
    rock: .5, edge: .5, gully: .2, spread: 3.5, brood: 5, pack: .8, flow: -.3,
    lone: .15, align: .28, splay: .12, hue: 1, friends: ["cliffbush", "maple", "chokecherry"] },
  // Spills from cracks in outcrops and road cuts.
  { name: "cliffbush", stature: 1.01, weight: 1.3, wet: [.1, .8], sun: [0, .8], shade: [0, .45], elev: [1650, 3000],
    rock: 1.6, edge: .1, verge: .2, spread: 2.5, brood: 3, gens: 1, pack: .85, flow: -.6,
    lone: .3, align: .4, splay: .1, hue: 1, friends: ["ninebark", "currant"],
    zone: g => .25 + 1.5 * g.rock },
  // Loose colonies of canes at edges, in draws and by the road.
  { name: "rose", stature: 1.15, weight: 0.4, wet: [.25, .9], sun: [.2, 1], shade: [0, .3], elev: [1500, 3000],
    rock: -.2, edge: .8, verge: .6, gully: .3, spread: 3, brood: 5, pack: .8,
    lone: .1, align: .25, splay: .15, hue: 1.1, friends: ["currant", "chokecherry"], zone: g => 1 + 2 * smooth(g.s, 9800, 10400) },
  // Low silvery tangle on open pine slopes.
  { name: "ceanothus", weight: 0.7, wet: [0, .4], sun: [.45, 1], shade: [0, .25], elev: [1750, 2900],
    rock: .5, edge: .5, verge: .4, gully: -.4, spread: 3, brood: 6, pack: .85, flow: -.5,
    lone: .1, align: .5, splay: .06, hue: .5, patchy: 1.3, friends: ["currant", "commonjuniper"],
    zone: g => .6 + .8 * smooth(g.s, 2500, 3500) },
  // Rosettes on sunny grassy lower slopes.
  { name: "yucca", weight: 2.2, wet: [0, .4], sun: [.4, 1], shade: [0, .18], elev: [1500, 2100],
    rock: 0, edge: -.3, gully: -.5, spread: 5, brood: 5, gens: 1, pack: 1.8, flow: -.3,
    lone: .35, align: .3, splay: 0, hue: .5, patchy: 1.3, friends: ["skunkbush", "currant"] },
];

export const profiles: Record<string, Profile> = Object.fromEntries(list.map(o => [o.name, { ...base, ...o }]));

// Form assumed for each slot when plants carry none.
const slotForm: Record<string, string> = {
  oak: "plum", sumac: "skunkbush", sapling: "maple", juniper: "commonjuniper", rabbitbrush: "ceanothus",
};

/** Profile for a form, or for a whole slot when `form` is absent. */
export function profileFor(slot: string, form: string | undefined, height: number, radius: number, evergreen: number, tree: boolean): Profile {
  if (form && profiles[form]) return profiles[form];
  let q = profiles[form ?? ""] ?? profiles[slotForm[slot] ?? slot]
    ?? profiles[evergreen > .5 ? "commonjuniper" : tree ? "maple" : height < 1.3 ? "currant" : "chokecherry"];
  if (form) return q;
  // One undifferentiated slot has to cover all of its forms.
  if (slot === "ninebark") q = { ...q, name: "ninebark", stature: 1.29, weight: 1.4, wet: [.05, .85], sun: [0, 1], shade: [0, .45], verge: .4, edge: .6, brood: 5, gens: 2, pack: .8, zone: undefined };
  if (slot === "sapling") q = { ...q, zone: g => 1 + 6 * grove(g.s) };
  if (slot === "juniper" && height > radius * 1.8) q = profiles.rockjuniper;
  if (slot === "oak") q = { ...q, elev: [1500, 2150] };
  return q;
}

const clamp01 = (v: number) => v < 0 ? 0 : v > 1 ? 1 : v;
function band(v: number, b: [number, number], soft: number) {
  const d = v < b[0] ? b[0] - v : v > b[1] ? v - b[1] : 0;
  if (d === 0) return 1;
  const t = clamp01(1 - d / soft);
  return t * t * (3 - 2 * t);
}
const pull = (affinity: number, v: number) => Math.max(.1, 1 + affinity * v);

/** Suitability of the ground for a form, about 0..1.5. */
export function suitability(q: Profile, g: Ground, height: number) {
  let v = q.riparian ? g.channel : band(g.wet, q.wet, .3);
  if (v <= 0) return 0;
  v *= band(g.sun, q.sun, .35) * band(g.shade, q.shade, .2) * band(g.y, q.elev, 200);
  if (v <= 0) return 0;
  v *= pull(q.rock, g.rock * 1.6 - .4) * pull(q.edge, g.edge * 1.5 - .3) * pull(q.verge, g.verge) * pull(q.gully, g.hollow);
  // Snowpack buries low plants. Tall stems stand through it.
  if (g.snow > 0) v *= 1 - g.snow * (height < .7 ? .85 : height < 1.4 ? .45 : .05);
  if (g.slope > .75) v *= 1 - clamp01((g.slope - .75) / .7) * (q.rock >= .5 ? .25 : .75);
  return v;
}

/** How strongly a form competes for this ground. */
export function viability(q: Profile, g: Ground, height: number) {
  const v = suitability(q, g, height);
  return v > 0 ? v * q.weight * (q.zone ? q.zone(g) : 1) : 0;
}
