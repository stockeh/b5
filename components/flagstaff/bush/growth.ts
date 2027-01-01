import { PART, SPECIES, type BushAttachment, type BushLibrary, type BushPlant, type SpeciesInfo, type V3 } from "./lead-types";
import { archetypes, findSpecies, growShrub, rng, sampleTraits } from "./growth-sim";
import { attach, buildSprays, expand, type Spray } from "./growth-modules";
import { O, ORGAN, ORGAN_STRIDE, WOOD, type GrowOptions, type Plant, type SpeciesId, type Traits } from "./growth-types";
import { growCommonJuniper, growRockJuniper } from "./growth-juniper";
import { growYucca } from "./growth-yucca";

export { growShrub, sampleTraits, variantSet, archetypes, species as growthSpecies } from "./growth-sim";
export type { GrowOptions, Plant, Traits } from "./growth-types";

// Builds the shrub library described in lead-types.ts.

export interface GrownBush extends BushPlant {
  traits?: Traits;
  archetype: string;
  /** Radius multiplier applied to expanded sprays beyond `scale`. Always 1. */
  sprayGain?: number;
  /** Number of leading segments that belong to the skeleton. The expanded
   *  sprays follow in the order of `attachments`. */
  skeleton?: number;
}

const formId: Record<string, SpeciesId> = {
  mahogany: "mahogany", plum: "plum", willow: "willow", dogwood: "dogwood", chokecherry: "chokecherry",
  skunkbush: "skunkbush", smoothsumac: "sumac", maple: "maple", aspen: "aspen",
  commonjuniper: "juniper", rockjuniper: "rockjuniper", currant: "currant", ninebark: "ninebark",
  cliffbush: "waxflower", rose: "rose", ceanothus: "ceanothus",
};

// Per slot: [form, archetype, height?] in priority order. Archetypes index
// `archetypes`: 0 mature 1 young 2 old 3 lopsided 4 browsed 5 lush 6 broken 7 sparse 8 veteran.
type Slot = { evergreen: number; tree: boolean; set: [string, number, number?, GrowOptions["shape"]?][] };
const slots: Slot[] = [
  { evergreen: 0, tree: false, set: [["mahogany", 0], ["mahogany", 4], ["mahogany", 2], ["mahogany", 1], ["mahogany", 3], ["mahogany", 5]] },
  { evergreen: 0, tree: false, set: [["plum", 0], ["plum", 8, 3.6], ["plum", 2], ["plum", 1], ["plum", 3], ["plum", 5, 3.2]] },
  { evergreen: 0, tree: false, set: [["willow", 0], ["dogwood", 0], ["willow", 5, 3.3], ["willow", 2, 2.1], ["dogwood", 3, 1.8]] },
  { evergreen: 0, tree: true, set: [["chokecherry", 0], ["chokecherry", 8, 4.6, "narrow"], ["chokecherry", 1], ["chokecherry", 2], ["chokecherry", 3], ["chokecherry", 5, 4.3, "twin"], ["chokecherry", 0, 3.7, "leaning"]] },
  { evergreen: 0, tree: false, set: [["skunkbush", 0], ["smoothsumac", 0], ["skunkbush", 2], ["skunkbush", 3], ["smoothsumac", 5, 1.9], ["skunkbush", 1], ["skunkbush", 8, 1.7], ["smoothsumac", 2, 1.3]] },
  { evergreen: 0, tree: true, set: [["maple", 0], ["aspen", 0], ["maple", 8, 5.8], ["maple", 3], ["aspen", 4], ["maple", 1], ["maple", 2]] },
  { evergreen: 1, tree: false, set: [["commonjuniper", 0], ["rockjuniper", 0], ["commonjuniper", 3], ["commonjuniper", 5], ["rockjuniper", 2, 2.7]] },
  { evergreen: 0, tree: false, set: [["currant", 0], ["ninebark", 0], ["cliffbush", 3], ["rose", 0], ["currant", 2], ["ninebark", 3, .85], ["cliffbush", 0], ["rose", 5],
    ["currant", 3], ["ninebark", 2], ["currant", 1], ["rose", 2, .95], ["ninebark", 5, 1.25]] },
  { evergreen: 0, tree: false, set: [["ceanothus", 0], ["ceanothus", 3], ["ceanothus", 2]] },
  { evergreen: 1, tree: false, set: [["yucca", 0], ["yucca", 2], ["yucca", 5]] },
];

const MAX_SEG = 6000, MAX_CARDS = 1500;
// Expanded sprays may pass MAX_SEG: lod bakes each shared spray once, so
// the cost that matters there is the number of attachments.
const MAX_TOTAL = 11000, MAX_SPRAYS = 200;

const partOf: Record<number, number> = {
  [ORGAN.bud]: PART.bud, [ORGAN.catkin]: PART.catkin, [ORGAN.berry]: PART.fruit, [ORGAN.fruitCone]: PART.fruit,
  [ORGAN.plume]: PART.plume, [ORGAN.seedhead]: PART.fruit, [ORGAN.dryLeaf]: PART.dryLeaf, [ORGAN.leaf]: PART.leaf,
  [ORGAN.spray]: PART.leaf, [ORGAN.frond]: PART.leaf, [ORGAN.gall]: PART.fruit, [ORGAN.drySpray]: PART.dryLeaf,
};

export function toBush(p: Plant, species: number, variant: number, form: string, archetype: string,
                       kit?: Kit): GrownBush {
  const r = rng(p.seed + 77);
  // Units are the limb clusters; each keeps one seed.
  const useed = p.clusters.map(() => r()), utone = p.clusters.map(() => .94 + .12 * r()), uhue = p.clusters.map(() => (r() - .5) * .3);
  const h = findSpecies(p.species.id).habit;
  let sprays: BushAttachment[] = [], extra = 0;
  if (kit && h.fill) {
    let wood = 0, mean = 0;
    for (const b of p.branches) for (let i = 1; i < b.count; i++) {
      const q = 3 * i, P = b.pos, w = Math.hypot(P[q] - P[q - 3], P[q + 1] - P[q - 2], P[q + 2] - P[q - 1]) * (b.radius[i] + b.radius[i - 1]);
      wood += w; mean += w * Math.hypot(P[q], P[q + 2]);
    }
    const crown = Math.min(p.radius * 1.05, Math.max(p.radius * .85, 1.8 * mean / Math.max(wood, 1e-6)));
    const t = p.traits, want = h.fill * kit.density * (.78 + .34 * t.vigour) * (1 - .15 * t.damage) * 2 * crown * p.height;
    const room = Math.max(0, kit.budget - p.segments);
    sprays = attach(p, h, kit.sprays, kit.first, Math.max(want * .45, want - wood), room, p.seed + 5, MAX_SPRAYS * Math.max(1, kit.density) * (h.air ? .9 : h.bushy ? 1.5 : 1));
    for (const a of sprays) extra += kit.all[a.module].seg.length / 16;
  }
  const seg = new Float32Array((Math.min(p.segments, MAX_SEG) + extra) * 16);
  let so = 0;
  const put = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, r0: number, r1: number, part: number, tone: number, hue: number, u: number, order: number, along: number) => {
    seg[so] = x0; seg[so + 1] = y0; seg[so + 2] = z0; seg[so + 3] = x1; seg[so + 4] = y1; seg[so + 5] = z1; seg[so + 6] = r0; seg[so + 7] = r1;
    seg[so + 8] = part; seg[so + 9] = tone; seg[so + 10] = hue; seg[so + 11] = u; seg[so + 12] = order; seg[so + 13] = along; seg[so + 14] = useed[u]; so += 16;
  };
  // Over budget, drop the finest wood first.
  let keep: Set<number> | null = null;
  if (p.segments > MAX_SEG) {
    keep = new Set(); let n = 0;
    for (const b of [...p.branches].sort((a, c) => c.radius[0] - a.radius[0] || a.id - c.id)) {
      if (n + b.count - 1 > MAX_SEG || (b.parent >= 0 && !keep.has(b.parent))) continue;
      keep.add(b.id); n += b.count - 1;
    }
  }
  // Red-stemmed shrubs keep young colour further down.
  const twigAt = form === "dogwood" || form === "rose" || form === "willow" ? .4 : .62;
  for (const b of p.branches) {
    if (keep && !keep.has(b.id)) continue;
    const u = b.cluster, tone = utone[u] * (.93 + .14 * b.seed);
    const order = b.kind === WOOD.stem ? 0 : b.kind === WOOD.sucker ? 1 : b.kind >= WOOD.spur ? 3 : b.kind === WOOD.twig ? 2 : Math.min(2, Math.max(1, b.order));
    for (let i = 1; i < b.count; i++) {
      const r0 = b.radius[i - 1], r1 = b.radius[i], y = b.youth[i];
      const dead = b.dead > .3, part = dead ? PART.dead : y > twigAt ? PART.twig : PART.bark;
      const hue = dead ? b.dead : Math.min(1, Math.max(0, (part === PART.twig ? .4 + .6 * y : y * .9) + uhue[u]));
      const q = 3 * i, P = b.pos;
      put(P[q - 3], P[q - 2], P[q - 1], P[q], P[q + 1], P[q + 2], r0, r1, part, tone, hue, u, order, b.along[i]);
    }
  }
  let height = p.height, radius = p.radius;
  const from = so;
  if (kit && sprays.length) {
    so = expand(sprays, kit.all, seg, so, utone, uhue, useed);
    for (let o = from; o < so; o += 16) { if (seg[o + 4] > height) height = seg[o + 4]; const q = Math.sqrt(seg[o + 3] ** 2 + seg[o + 5] ** 2); if (q > radius) radius = q; }
  }
  const cards: number[] = [], g = p.organs;
  // Thin buds before anything showier.
  let buds = 0; for (let o = 0; o < g.length; o += ORGAN_STRIDE) if (g[o + O.kind] === ORGAN.bud) buds++;
  const keepBud = Math.min(1, 200 / Math.max(1, buds));
  const keepOther = Math.min(1, (MAX_CARDS - 240) / Math.max(1, p.organCount - buds));
  for (let o = 0; o < g.length && cards.length < MAX_CARDS * 16; o += ORGAN_STRIDE) {
    const kind = g[o + O.kind], sd = g[o + O.seed], b = p.branches[g[o + O.branch]], u = b.cluster;
    if (keep && !keep.has(b.id)) continue;
    const x = g[o], y = g[o + 1], z = g[o + 2], dx = g[o + 3], dy = g[o + 4], dz = g[o + 5], L = g[o + O.length], w = g[o + O.width] / 2;
    const along = b.along[g[o + O.node]];
    if (sd > (kind === ORGAN.bud ? keepBud : keepOther)) continue;
    const nx = g[o + 6], ny = g[o + 7], nz = g[o + 8];
    const k = kind === ORGAN.bud ? 1 : 1 / Math.sqrt(keepOther);
    const sx = (dy * nz - dz * ny) * w * k, sy = (dz * nx - dx * nz) * w * k, sz = (dx * ny - dy * nx) * w * k;
    const hue = Math.min(1, Math.max(0, .5 + uhue[u] + (r() - .5) * .6 + (kind === ORGAN.spray ? (along - .6) * .6 : 0)));
    cards.push(x, y, z, dx * L * k, dy * L * k, dz * L * k, sx, sy, sz, partOf[kind], r(), utone[u] * (.88 + .24 * r()), hue, u, along, useed[u]);
    height = Math.max(height, y + dy * L * k); radius = Math.max(radius, Math.hypot(x + dx * L * k, z + dz * L * k));
  }
  const thick = Math.max(.002, ...p.roots.map(q => q.radius));
  const roots: V3[] = p.roots.filter(q => q.radius > thick * .35).map(q => {
    const t = Math.max(0, -p.branches[q.branch].pos[1]) / Math.max(.2, q.dir[1]);
    return [q.x + q.dir[0] * t, 0, q.z + q.dir[2] * t];
  });
  if (!roots.length) roots.push([0, 0, 0]);
  const t = p.traits;
  const out: GrownBush = { species, variant, seg: so === seg.length ? seg : seg.slice(0, so), cards: Float32Array.from(cards), units: p.clusters.length,
    height, radius, collar: Math.max(.05, ...roots.map(q => Math.hypot(q[0], q[2]) + .03)), roots, age: t.age, vigor: t.vigour, form, traits: t, archetype };
  if (sprays.length) { out.attachments = sprays; out.sprayGain = 1; out.skeleton = from / 16; }
  if (t.asymmetry > .5 || t.lean > .45 || archetype === "twin") out.facing = [Math.cos(t.lightDir), Math.sin(t.lightDir)];
  return out;
}

type Kit = { sprays: Spray[]; first: number; all: Spray[]; budget: number; density: number };

/** `maxSegments` caps segments per plant, expanded sprays included.
 *  `density` scales the wood area that sprays fill each crown to (default 1). */
export function growBushes(options?: { variants?: number; detail?: number; seed?: number; maxSegments?: number; density?: number }): BushLibrary {
  const plants: BushPlant[] = [], bySpecies: number[][] = [], species: SpeciesInfo[] = [];
  const all: Spray[] = [], kits = new Map<string, Kit>();
  const detail = options?.detail ?? .8;
  slots.forEach((slot, id) => {
    bySpecies.push([]);
    const n = Math.max(1, Math.round(options?.variants ?? slot.set.length));
    for (let v = 0; v < n; v++) {
      const [form, a, height, shape] = slot.set[v % slot.set.length];
      const arch = archetypes[(a + (v >= slot.set.length ? 3 : 0)) % archetypes.length];
      const seed = (options?.seed ?? 1) * 10007 + id * 131 + v * 17;
      bySpecies[id].push(plants.length);
      if (form === "yucca") { const y: GrownBush = { ...growYucca(seed, arch.traits), species: id, variant: v, form, archetype: arch.name }; plants.push(y); continue; }
      const dir = (v * 2.39996 + id) % 6.2832;
      const opt: GrowOptions = { species: formId[form], seed, lightDir: dir, leanDir: dir + .3, detail, clusters: 8, height, shape, ...arch.traits };
      if (shape === "twin") opt.asymmetry = .2;
      if (shape === "leaning") { opt.lean = 1; opt.leanDir = dir; }
      const h = findSpecies(opt.species).habit;
      let kit = kits.get(form);
      if (h.fill && !kit) {
        const sprays = buildSprays(h, form, id, findSpecies(opt.species).info.index + 1);
        kit = { sprays, first: all.length, all, density: options?.density ?? 1, budget: Math.round(Math.min(options?.maxSegments ?? MAX_TOTAL * Math.max(1, options?.density ?? 1), (3200 + 2200 * h.h) * Math.max(1, options?.density ?? 1) * Math.min(1.2, .4 + .75 * detail))) };
        kits.set(form, kit); all.push(...sprays);
      }
      if (kit) opt.modular = 1;
      if (slot.evergreen) { opt.browse = 0; opt.deadwood = (opt.deadwood ?? .05) * .6; opt.dieback = (opt.dieback ?? .1) * .7; opt.breakage = (opt.breakage ?? .1) * .5; }
      if (form === "commonjuniper" || form === "rockjuniper") {
        const t = sampleTraits(opt.species, seed);
        for (const k of Object.keys(t) as (keyof Traits)[]) if (opt[k] !== undefined) t[k] = opt[k]!;
        const j: GrownBush = { ...(form === "rockjuniper" ? growRockJuniper : growCommonJuniper)(seed, t, height, detail), species: id, variant: v, form, archetype: arch.name };
        plants.push(j); continue;
      }
      plants.push(toBush(growShrub(opt), id, v, form, shape ?? arch.name, kit));
    }
    // Typical size describes the slot's default form.
    const mine = bySpecies[id].map(i => plants[i]), main = mine.filter(p => p.form === mine[0].form);
    const avg = (f: (p: BushPlant) => number) => main.reduce((s, p) => s + f(p), 0) / main.length;
    species.push({ id, name: SPECIES[id], height: avg(p => p.height), radius: avg(p => p.radius), evergreen: slot.evergreen, tree: slot.tree });
  });
  return { species, plants, bySpecies, modules: all };
}
