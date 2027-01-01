import type { BarkKind, ORGAN, SpeciesId, SpeciesInfo, V3 } from "./growth-types";

type OrganName = keyof typeof ORGAN;

export interface OrganRule {
  kind: OrganName;
  /** Expected organs per eligible twig (per metre of twig when `along`). */
  rate: number;
  length: number;
  width: number;       // width / length
  along?: boolean;     // scattered along young wood instead of at the tip
  bunch?: number;      // organs per site
  hang?: number;       // 0 follows the twig .. 1 hangs down
  /** Share of limbs that carry any, for patchy retention. */
  patch?: number;
  max?: number;        // rough upper limit per plant
  color: V3;
}

export interface Habit {
  h: number;           // mature height
  w: number;           // crown radius / height
  stems: number;
  crowns: number;      // root crowns
  collar: number;      // footprint radius / height
  renew: number;       // share of stems that arise in later years
  splay: number;       // outer stem angle from vertical, radians
  cycles: number;
  shoot: number;       // first-year shoot length / height
  decay: number;       // shoot length kept per year
  apical: number;      // 0..1 share of vigour kept by the leader
  laterals: number;    // laterals flushed per annual shoot
  acro: number;        // -1 basitonic .. 1 acrotonic
  child: number;       // lateral vigour relative to parent
  angle: number;       // branch angle, radians
  phyllo: number;      // divergence, radians; 0 = opposite decussate
  fork: number;        // chance the tip aborts into a codominant fork
  up: number;          // gravitropism per metre
  sag: number;         // bending under weight
  photo: number;       // pull toward open sky
  kink: number;
  zig: number;         // alternating zigzag at nodes
  shade: number;       // light below which limbs die
  tip: number;         // tip radius, m
  pipe: number;        // pipe exponent
  girth: number;       // extra thickening of old wood
  spurs: number;       // short shoots per metre of young wood
  spurLen: number;
  thorns?: number;
  flat?: number;       // 0..1 plagiotropic, flattened sprays
  creep?: number;      // 0..1 stems run along the ground
  whorl?: number;      // conifer-like whorled laterals
  browse: number;      // palatability to deer
  density?: number;    // multiplier on the branch budget
  crown?: V3;          // envelope: base width, height of widest point, top bluntness
  rise?: number;       // preferred elevation of laterals (sine), -1..1
  hold?: number;       // how firmly laterals hold it
  bound?: number;      // 0..1 how strictly growth respects the envelope
  lump?: number;       // irregularity of the envelope
  clear?: number;      // bare share of the first year's stem
  twigs?: number;      // density of the final twig flush
  deadK?: number;      // tendency to keep dead wood
  girthMax?: number;   // largest stem radius, m
  low?: number;        // side shoots low on the main stems
  spray?: number;      // scale of instanced twig sprays
  bushy?: number;      // branching packed into each compact spray
  air?: number;        // >1 opens the crown: sparser sprays with a stout leader,
                       // gathered in clumps. Each counts for this much wood.
  mound?: number;      // 1 grows stems evenly over a dome and stops at its edge
  stiff?: number;      // 0..1 how straight spray shoots run between kinks
  fill?: number;       // target projected wood area over crown silhouette
  organs: OrganRule[];
}

export interface Species { info: SpeciesInfo; habit: Habit }

const hex = (s: number): V3 => [(s >> 16) & 255, (s >> 8) & 255, s & 255].map(c => +Math.pow(c / 255, 2.2).toFixed(4)) as V3;
const G = 2.39996, D = 3.14159;

const base: Habit = {
  h: 1.5, w: .55, stems: 10, crowns: 2, collar: .12, renew: .4, splay: .55, cycles: 6, shoot: .42, decay: .8,
  apical: .55, laterals: 3, acro: .5, child: .75, angle: .7, phyllo: G, fork: .15, up: .6, sag: .3, photo: .5,
  kink: .12, zig: .05, shade: .3, tip: .0016, pipe: 2.4, girth: 1.3, spurs: 6, spurLen: .05, browse: .4, organs: [],
};
const bud = (c: number, length = .008, rate = 1): OrganRule => ({ kind: "bud", rate, length, width: .45, color: hex(c) });
const dry = (rate: number, length: number, c = 0x8a6440, patch = .25): OrganRule => ({ kind: "dryLeaf", rate, length, width: .6, hang: .85, bunch: 2, patch, color: hex(c) });

type Def = [SpeciesId, string, string, number, SpeciesInfo["habit"], BarkKind, number, number,
  [number, number, number, number, number, number, number, number, number], Partial<Habit>];

// habitat: moisture lo/hi, sun lo/hi, elevation lo/hi (m), rocky, clonal, abundance
const defs: Def[] = [
  ["mahogany", "Mountain mahogany", "Cercocarpus montanus", 0, "vase", "smooth", 0x77706a, 0x6e4a3c,
    [0, .5, .45, 1, 1650, 2600, .8, .1, 1],
    { h: 1.6, w: .55, stems: 12, splay: .6, cycles: 6, shoot: .45, apical: .62, laterals: 2.6, acro: .3, angle: .62, up: .8, sag: .15, kink: .12, tip: .0017, spurs: 16, spurLen: .035, browse: .9,
      organs: [bud(0x5a3a2c, .006), { kind: "plume", rate: .03, max: 8, length: .07, width: .18, hang: .2, patch: .5, color: hex(0xcfc6b4) }] }],
  ["oak", "Gambel oak", "Quercus gambelii", 1, "thicket", "furrowed", 0x6f6a64, 0x6b5444,
    [.25, .7, .3, 1, 1600, 2700, .4, .9, .7],
    { h: 2.5, w: .5, stems: 8, crowns: 3, collar: .16, splay: .4, cycles: 7, shoot: .36, apical: .55, laterals: 3.2, acro: .9, angle: .9, fork: .3, up: .5, sag: .3, kink: .22, zig: .1, tip: .0022, pipe: 2.2, girth: 1.6, spurs: 5, spurLen: .06, browse: .5,
      organs: [{ ...bud(0x7a5236, .009, .8), bunch: 3 }, dry(.5, .08, 0x9a7048, .22)] }],
  ["willow", "Coyote willow", "Salix exigua", 2, "thicket", "cane", 0x6e6656, 0x8c7045,
    [.6, 1, .3, 1, 1500, 2700, 0, 1, .8],
    { h: 2.4, w: .45, stems: 30, crowns: 4, collar: .22, renew: .7, splay: .22, cycles: 4, shoot: .62, decay: .7, apical: .7, laterals: 3.5, acro: .2, child: .6, angle: .38, fork: .05, up: 1.1, sag: .35, kink: .05, zig: .02, shade: .2, tip: .0015, pipe: 2.6, girth: 1.1, spurs: 0, browse: .5,
      organs: [bud(0x8a4a2a, .008), { kind: "catkin", rate: 1.5, along: true, length: .025, width: .4, color: hex(0xb8b0a0), patch: .4 }] }],
  ["chokecherry", "Chokecherry", "Prunus virginiana", 3, "tree", "lenticel", 0x5e544c, 0x6a4a40,
    [.35, .85, .2, .9, 1500, 2700, .2, .8, .8],
    { h: 3.4, w: .42, density: .7, stems: 9, crowns: 3, collar: .14, renew: .5, splay: .28, cycles: 6, shoot: .45, apical: .68, laterals: 3, acro: .5, angle: .6, up: .7, sag: .35, kink: .1, tip: .0022, pipe: 2.2, girth: 1.6, spurs: 2, spurLen: .08, browse: .6,
      organs: [bud(0x6a4030, .01), { kind: "gall", rate: .25, patch: .3, length: .09, width: .45, along: true, color: hex(0x1e1a18) }, { kind: "berry", rate: .04, max: 16, bunch: 4, length: .009, width: 1, hang: .9, patch: .3, color: hex(0x2a1a1c) }] }],
  ["skunkbush", "Skunkbush sumac", "Rhus trilobata", 4, "mound", "smooth", 0x5e524a, 0x7a4e3a,
    [0, .45, .5, 1, 1500, 2600, .5, .3, .9],
    { h: 1.1, w: .8, stems: 13, crowns: 2, collar: .2, splay: .95, cycles: 6, shoot: .5, apical: .45, laterals: 3, acro: .4, angle: .9, fork: .35, up: .7, sag: .5, kink: .25, zig: .12, tip: .0017, spurs: 12, spurLen: .05, browse: .5,
      organs: [{ kind: "bud", rate: .5, bunch: 2, length: .01, width: .35, color: hex(0x8a6a3a) }, { kind: "berry", rate: .05, max: 30, bunch: 4, length: .008, width: 1, hang: .3, patch: .4, color: hex(0x9a3a22) }] }],
  ["maple", "Rocky Mountain maple", "Acer glabrum", 5, "tree", "smooth", 0x77736e, 0x7a4a40,
    [.4, .9, 0, .6, 1700, 3000, .5, .3, .5],
    { h: 3.8, w: .4, density: .75, stems: 6, crowns: 1, collar: .06, renew: .3, splay: .25, cycles: 7, shoot: .4, apical: .62, laterals: 3, acro: .6, angle: .65, phyllo: 0, fork: .2, up: .7, sag: .3, kink: .08, tip: .0018, pipe: 2.3, girth: 1.3, spurs: 2, spurLen: .08, browse: .4,
      organs: [bud(0xa03028, .01), { kind: "seedhead", rate: .03, max: 14, length: .03, width: .5, hang: .9, bunch: 2, patch: .4, color: hex(0xa88a68) }] }],
  ["plum", "Wild plum", "Prunus americana", 1, "thicket", "lenticel", 0x453a36, 0x6a4a40,
    [.3, .8, .4, 1, 1500, 2400, .1, 1, .6],
    { h: 2.3, w: .5, stems: 9, crowns: 4, collar: .25, renew: .6, splay: .35, cycles: 6, shoot: .45, apical: .55, laterals: 3.5, acro: .2, angle: 1.1, up: .5, sag: .25, kink: .18, zig: .15, tip: .0018, spurs: 10, spurLen: .09, thorns: 3, browse: .3,
      organs: [bud(0x5a3428, .006)] }],
  ["serviceberry", "Serviceberry", "Amelanchier alnifolia", 0, "vase", "smooth", 0x807a74, 0x6e4c44,
    [.3, .75, .3, 1, 1600, 3000, .4, .5, .5],
    { h: 2.0, w: .45, stems: 9, splay: .4, cycles: 6, shoot: .45, apical: .65, laterals: 2.6, acro: .7, angle: .6, up: .8, sag: .2, kink: .1, tip: .0016, spurs: 5, spurLen: .05, browse: .6,
      organs: [bud(0x7a3a34, .013)] }],
  ["currant", "Wax currant", "Ribes cereum", 4, "mound", "shreddy", 0x6a5a50, 0x7a5a48,
    [0, .5, .4, 1, 1600, 3000, .8, .1, .7],
    { h: 1.1, w: .65, stems: 14, collar: .14, splay: .8, cycles: 5, shoot: .55, apical: .5, laterals: 3.4, acro: .4, angle: .75, up: .8, sag: .4, kink: .18, zig: .1, tip: .0015, spurs: 10, spurLen: .04, browse: .3,
      organs: [bud(0x8a6a58, .008)] }],
  ["ninebark", "Mountain ninebark", "Physocarpus monogynus", 4, "arch", "shreddy", 0x7a6450, 0x7a5440,
    [.3, .8, .1, .8, 1700, 3000, .7, .2, .6],
    { h: 1.0, w: .75, stems: 14, splay: .6, cycles: 5, shoot: .65, apical: .55, laterals: 3, acro: 0, angle: .7, up: .5, sag: .9, kink: .15, zig: .18, tip: .0013, spurs: 8, spurLen: .06, browse: .3,
      organs: [bud(0x6a4a38, .006), { kind: "seedhead", rate: .12, max: 30, length: .025, width: 1, hang: .2, color: hex(0x7a5a40) }] }],
  ["waxflower", "Waxflower", "Jamesia americana", 4, "mound", "shreddy", 0x7e5c48, 0x7e5444,
    [.3, .8, 0, .7, 1700, 3000, 1, .1, .5],
    { h: .9, w: .75, stems: 12, crowns: 1, collar: .1, splay: .9, cycles: 5, shoot: .55, apical: .45, laterals: 3, acro: .8, angle: .8, phyllo: 0, fork: .4, up: 1, sag: .3, kink: .2, tip: .0018, spurs: 4, browse: .2,
      organs: [bud(0x9a7a68, .009), { kind: "seedhead", rate: .1, max: 24, length: .03, width: 1, color: hex(0x6a4a38) }] }],
  ["raspberry", "Boulder raspberry", "Rubus deliciosus", 4, "arch", "shreddy", 0x8a5e40, 0x8a6a50,
    [.2, .7, .2, .9, 1600, 2700, .7, .3, .5],
    { h: 1.3, w: .75, stems: 12, renew: .7, splay: .5, cycles: 4, shoot: .9, decay: .6, apical: .65, laterals: 5, acro: -.1, child: .45, angle: .8, fork: 0, up: .3, sag: 1.3, kink: .08, zig: .08, tip: .0015, pipe: 2.7, girth: 1, spurs: 3, spurLen: .08, browse: .2,
      organs: [bud(0x7a5a48, .007)] }],
  ["rose", "Woods' rose", "Rosa woodsii", 4, "thicket", "cane", 0x5a3a34, 0x7a2e28,
    [.3, .85, .2, 1, 1500, 3000, .2, .9, .6],
    { h: 1.1, w: .6, stems: 12, crowns: 4, collar: .3, renew: .7, splay: .4, cycles: 4, shoot: .8, decay: .65, apical: .6, laterals: 4, acro: .5, child: .55, angle: .8, up: .6, sag: .7, kink: .12, zig: .15, tip: .0014, pipe: 2.6, girth: 1, spurs: 5, spurLen: .06, thorns: 10, browse: .4,
      organs: [{ kind: "berry", rate: .08, max: 36, bunch: 2, length: .012, width: .9, hang: .4, color: hex(0xa02a1c) }] }],
  ["snowberry", "Snowberry", "Symphoricarpos occidentalis", 4, "thicket", "shreddy", 0x6e645a, 0x8a7060,
    [.3, .8, .1, .9, 1500, 2600, .1, 1, .5],
    { h: .9, w: .7, stems: 16, crowns: 4, collar: .35, renew: .7, splay: .4, cycles: 4, shoot: .75, decay: .65, apical: .6, laterals: 4, acro: .3, child: .55, angle: .85, phyllo: 0, up: .6, sag: .7, kink: .1, tip: .0012, pipe: 2.7, girth: 1, spurs: 4, browse: .3,
      organs: [{ kind: "berry", rate: .15, bunch: 4, length: .009, width: 1, hang: .6, color: hex(0xd8d4c8) }] }],
  ["dogwood", "Red-osier dogwood", "Cornus sericea", 2, "vase", "cane", 0x6a4a40, 0x8a3a30,
    [.65, 1, .2, 1, 1500, 2900, 0, .8, .4],
    { h: 2.0, w: .55, stems: 16, crowns: 3, collar: .18, renew: .7, splay: .45, cycles: 5, shoot: .6, decay: .72, apical: .6, laterals: 3, acro: .6, angle: .6, phyllo: 0, fork: .25, up: .8, sag: .45, kink: .06, tip: .0018, pipe: 2.5, girth: 1.1, spurs: 0, browse: .5,
      organs: [bud(0x6a3a30, .009)] }],
  ["bitterbrush", "Antelope bitterbrush", "Purshia tridentata", 4, "mound", "shreddy", 0x5e5852, 0x6a5a50,
    [0, .4, .55, 1, 1600, 2700, .5, .1, .5],
    { h: 1.0, w: .85, stems: 10, crowns: 1, collar: .1, splay: 1.05, cycles: 6, shoot: .5, apical: .45, laterals: 3.2, acro: .5, angle: .95, fork: .4, up: .8, sag: .3, kink: .3, zig: .15, tip: .0017, girth: 1.5, spurs: 16, spurLen: .035, browse: 1,
      organs: [{ kind: "leaf", rate: 8, along: true, bunch: 2, length: .014, width: .5, color: hex(0x6a6e58) }] }],
  ["rabbitbrush", "Rubber rabbitbrush", "Ericameria nauseosa", 4, "mound", "fuzzy", 0x7e7a68, 0xa8a888,
    [0, .35, .6, 1, 1500, 2600, .3, .2, .4],
    { h: .8, w: .65, stems: 16, crowns: 1, collar: .1, splay: .7, cycles: 4, shoot: .6, apical: .5, laterals: 5, acro: .8, child: .8, angle: .35, fork: .3, up: 1.8, sag: .1, kink: .08, tip: .0014, pipe: 2.6, spurs: 0, browse: .2, density: 1.3,
      organs: [{ kind: "seedhead", rate: .35, length: .03, width: .9, bunch: 2, color: hex(0xa89878) }] }],
  ["sumac", "Smooth sumac", "Rhus glabra", 0, "thicket", "smooth", 0x6a5e58, 0x7a5a58,
    [.2, .7, .5, 1, 1500, 2300, .3, 1, .4],
    { h: 1.6, w: .5, density: .25, stems: 9, crowns: 4, collar: .3, renew: .6, splay: .2, cycles: 5, shoot: .5, apical: .3, laterals: 1.2, acro: 1, child: .9, angle: .8, fork: .85, up: 1.1, sag: .15, kink: .08, tip: .004, pipe: 2.6, girth: 1.1, spurs: 0, browse: .2,
      organs: [{ kind: "fruitCone", rate: .45, max: 9, length: .15, width: .42, color: hex(0x5c2420) }] }],
  ["ceanothus", "Fendler ceanothus", "Ceanothus fendleri", 4, "mat", "fuzzy", 0x7c7c72, 0x92927e,
    [.1, .5, .4, 1, 1700, 2800, .5, .6, .4],
    { h: .5, w: 1.1, density: .6, stems: 12, crowns: 2, collar: .3, splay: 1.2, cycles: 5, shoot: .7, apical: .5, laterals: 3, acro: .3, angle: .9, up: 1.2, sag: .4, kink: .25, tip: .0014, spurs: 14, spurLen: .04, thorns: 8, creep: .4, browse: .6, organs: [{ kind: "seedhead", rate: .08, max: 20, length: .012, width: 1, color: hex(0x6a5040) }] }],
  ["birch", "Water birch", "Betula occidentalis", 5, "tree", "lenticel", 0x4a342c, 0x5e3a2e,
    [.65, 1, .2, .9, 1600, 2900, .2, .4, .3],
    { h: 4.5, w: .4, stems: 6, crowns: 1, collar: .06, renew: .4, splay: .3, cycles: 7, shoot: .42, apical: .65, laterals: 3.2, acro: .5, angle: .65, phyllo: D, up: .5, sag: .55, kink: .1, zig: .08, tip: .0018, pipe: 2.2, girth: 1.5, spurs: 5, spurLen: .05, browse: .3,
      organs: [bud(0x5a3a2a, .009), { kind: "catkin", rate: .2, bunch: 2, length: .03, width: .18, hang: .5, color: hex(0x6a5038) }] }],
  ["juniper", "Common juniper", "Juniperus communis", 4, "mat", "fibrous", 0x6a4a3a, 0x6a5a40,
    [.2, .7, .1, .9, 1800, 3200, .5, .3, .6],
    { h: .7, w: 1.3, stems: 12, crowns: 1, collar: .15, renew: .3, splay: 1.3, cycles: 6, shoot: .75, apical: .6, laterals: 3.5, acro: .2, child: .7, angle: .8, fork: .1, up: .9, sag: .5, kink: .15, tip: .002, girth: 1.1, spurs: 0, flat: .6, creep: .6, shade: .2, browse: .05,
      organs: [{ kind: "spray", rate: 16, max: 800, along: true, length: .15, width: .6, color: hex(0x3e4c34) }, { kind: "berry", rate: .05, max: 20, length: .009, width: 1, color: hex(0x5a6a80) }] }],
  ["rockjuniper", "Rocky Mountain juniper", "Juniperus scopulorum", 0, "spire", "fibrous", 0x6e5a50, 0x6a5a48,
    [0, .5, .4, 1, 1600, 2700, .7, 0, .4],
    { h: 2.2, w: .35, stems: 2, crowns: 1, collar: .03, renew: 0, splay: .15, cycles: 8, shoot: .3, decay: .9, apical: .75, laterals: 4, acro: 0, child: .8, angle: 1.0, fork: .03, up: .9, sag: .25, kink: .12, tip: .0018, pipe: 2.3, girth: 1.3, spurs: 0, whorl: 1, shade: .2, browse: .1,
      organs: [{ kind: "spray", rate: 10, max: 1100, along: true, length: .2, width: .6, color: hex(0x4a5a48) }, { kind: "berry", rate: .06, max: 30, length: .008, width: 1, color: hex(0x6a7a90) }] }],
  ["kinnikinnik", "Kinnikinnik", "Arctostaphylos uva-ursi", 4, "mat", "shreddy", 0x6a3a2c, 0x7a4a38,
    [.2, .7, .2, 1, 1800, 3200, .5, .9, .4],
    { h: .18, w: 3.2, stems: 10, crowns: 1, collar: .4, splay: 1.45, cycles: 5, shoot: 1.6, apical: .6, laterals: 3, acro: 0, angle: .8, up: .6, sag: .5, kink: .25, tip: .0015, spurs: 0, creep: 1, flat: .5, shade: .1, browse: .05,
      organs: [{ kind: "leaf", rate: 70, along: true, length: .025, width: .5, color: hex(0x4a5a2e) }, { kind: "berry", rate: .1, bunch: 2, length: .009, width: 1, color: hex(0xa82018) }] }],
  ["mahonia", "Creeping Oregon grape", "Mahonia repens", 4, "mat", "smooth", 0x5e5048, 0x6a5a48,
    [.25, .75, 0, .7, 1600, 2900, .4, 1, .5],
    { h: .2, w: 2.6, stems: 14, crowns: 5, collar: 2.2, renew: .6, splay: .5, cycles: 3, shoot: .8, apical: .7, laterals: 1, acro: .5, angle: .6, up: 1, sag: .2, kink: .15, tip: .0025, spurs: 0, shade: .05, browse: .05,
      organs: [{ kind: "frond", rate: 1, bunch: 4, length: .13, width: .5, hang: .15, color: hex(0x5e4a3e) }] }],
  ["aspen", "Aspen suckers", "Populus tremuloides", 5, "thicket", "smooth", 0x8f8d7c, 0x7a5a48,
    [.4, .8, .3, 1, 2200, 3200, .1, 1, .3],
    { h: 2.4, w: .35, density: .3, stems: 4, crowns: 4, collar: .25, renew: .5, splay: .1, cycles: 6, shoot: .4, decay: .88, apical: .8, laterals: 2.5, acro: .6, child: .6, angle: .85, fork: 0, up: 1, sag: .15, kink: .06, tip: .0018, pipe: 2.3, girth: 1.3, spurs: 3, spurLen: .04, whorl: .5, browse: .9,
      organs: [bud(0x5a3a28, .01)] }],
];

const VASE: V3 = [.3, .7, .6], DOME: V3 = [.75, .35, .5], OVAL: V3 = [.5, .55, .4], COLUMN: V3 = [.7, .5, .7];

// Architecture of the forms used along the road.
const tuned: Partial<Record<SpeciesId, Partial<Habit>>> = {
  mahogany: { h: 1.7, w: .58, crown: [.65, .5, .85], rise: .65, hold: .5, stems: 18, splay: .7, cycles: 7, shoot: .36, laterals: 3.2, angle: .72, fork: .25, kink: .16, spurs: 22, spurLen: .035, deadK: 1.5, twigs: 1.3, clear: .15, low: .5, density: 1.15, fill: .48, tip: .0019, shade: .18, spray: 1.15, lump: .05, bound: .9 },
  plum: { h: 2.8, w: .55, crown: [.7, .5, .7], rise: .35, hold: .35, stems: 15, crowns: 4, collar: .2, splay: .45, cycles: 7, shoot: .36, laterals: 3.8, angle: .95, acro: .1, kink: .22, zig: .16, fork: .2, sag: .15, spurs: 10, spurLen: .12, thorns: 4, clear: .1, low: .8, lump: .08, twigs: 1.4, density: 1.2, up: .5, fill: .26, tip: .0022, girthMax: .03, bound: .95, spray: 1.1 },
  willow: { spray: 1, h: 2.6, crown: [.6, .7, .6], rise: .85, hold: .6, bound: .6, stems: 40, laterals: 3.5, angle: .42, twigs: .9, clear: .25, w: .5, sag: .25, density: 1.2, fill: .31, tip: .0019, bushy: 1.1, air: 1.5 },
  dogwood: { spray: 1.2, h: 2.1, crown: [.5, .6, .6], rise: .7, hold: .5, stems: 20, splay: .55, laterals: 4, angle: .65, twigs: 1, w: .6, sag: .4, density: 1.1, cycles: 6, shoot: .5, fill: .28, tip: .002 },
  chokecherry: { spray: .8, crown: [.65, .5, .65], rise: .6, hold: .45, h: 3.6, w: .46, stems: 14, crowns: 3, collar: .17, splay: .4, cycles: 7, shoot: .36, laterals: 3.4, angle: .72, density: 1.15, twigs: 1.3, clear: .2, low: .7, lump: .08, girthMax: .04, fill: .38, tip: .0025, bound: .9, bushy: 1.2, air: 1.4 },
  skunkbush: { h: 1.25, crown: [.95, .2, .7], rise: .45, hold: .3, w: .85, stems: 28, splay: 1.25, cycles: 8, shoot: .4, decay: .9, laterals: 3.8, angle: .9, fork: .4, low: 1, up: .5, sag: .08, kink: .14, photo: .15, zig: .1, spurs: 14, spurLen: .06, deadK: 1.4, clear: .05, lump: .05, twigs: 1.4, density: 1.3, collar: .35, fill: .65, tip: .0019, bound: 1, shade: .18, stiff: .7, acro: 0, mound: 1, crowns: 1, renew: .3 },
  sumac: { crown: [.6, .8, .8], rise: .8, hold: .8, bound: .4, stems: 9, decay: .72, collar: .4, crowns: 5, cycles: 5, shoot: .5, laterals: .6, fork: .9, angle: .95, twigs: 0, density: .45, tip: .0045, clear: .8, girthMax: .018, deadK: .6 },
  maple: { spray: .7, h: 4.55, w: .44, crown: [.6, .5, .55], rise: .55, hold: .45, stems: 10, collar: .08, splay: .38, cycles: 8, shoot: .32, laterals: 3.6, angle: .75, density: 1.1, twigs: 1.2, clear: .2, low: .5, girthMax: .04, fill: .335, tip: .0023, bushy: 1.2, air: 1.6 },
  aspen: { crown: [.8, .4, .1], rise: .5, hold: .5, stems: 6, collar: .3, w: .42, laterals: 2.5, child: .5, density: .6, twigs: .8, clear: .35, bound: .5, girthMax: .024, tip: .0022 },
  juniper: { crown: [1, .25, .8], rise: .3, hold: .5, w: 1.9, h: .5, stems: 16, splay: 1.4, cycles: 6, shoot: 1.0, laterals: 3.6, angle: .85, flat: .5, creep: .8, clear: 0, twigs: .8, density: .8, lump: .2, up: .8, bound: .7 },
  rockjuniper: { girthMax: .05, crown: [1, .25, .2], rise: .6, hold: .7, stems: 2, w: .36, collar: .04, splay: .35, cycles: 9, shoot: .2, decay: .95, laterals: 5, child: 1.1, angle: 1.1, acro: -.2, shade: .1, clear: 0, twigs: 1, density: 1, lump: .06, bound: .9 },
  currant: { h: 1.2, crown: [.7, .4, .6], rise: .45, hold: .4, stems: 16, splay: 1.05, w: .75, cycles: 6, shoot: .45, laterals: 3.6, angle: .85, fork: .25, kink: .2, sag: .3, clear: .1, low: .4, twigs: 1.4, density: 1.15, deadK: 1.3, fill: .36, tip: .0017 },
  ninebark: { h: 1.05, crown: [.45, .55, .6], rise: .4, hold: .3, bound: .6, splay: .7, sag: .9, zig: .2, angle: .8, twigs: 1.2, cycles: 5, fill: .31, tip: .0016 },
  waxflower: { h: 1.0, crown: [.6, .5, .8], rise: .55, hold: .5, apical: .35, child: 1.05, fork: .5, laterals: 4, angle: .85, splay: 1.0, kink: .22, cycles: 6, shoot: .48, twigs: 1.2, density: 1.15, stems: 14, lump: .14, fill: .31 },
  rose: { spray: 1.1, h: 1.2, crown: COLUMN, rise: .5, hold: .3, bound: .5, stems: 15, collar: .35, sag: .75, laterals: 4, angle: .9, twigs: 1, w: .65, thorns: 5, fill: .25, tip: .0017 },
  ceanothus: { crown: [.9, .3, .8], rise: .35, hold: .3, w: 1.4, h: .5, stems: 14, collar: .5, crowns: 3, splay: 1.3, shoot: .9, cycles: 6, laterals: 3.4, angle: 1.0, fork: .35, kink: .32, up: .6, creep: .5, twigs: 1, density: .7, lump: .18, clear: 0, thorns: 5, fill: .36 },
  oak: { crown: OVAL, rise: .4 }, serviceberry: { crown: VASE, rise: .7 }, raspberry: { bound: .5, rise: .3, hold: .3 },
  birch: { crown: OVAL }, kinnikinnik: { bound: .3, rise: .15 }, mahonia: { bound: 0, twigs: 0, rise: .8 },
  bitterbrush: { crown: DOME, rise: .35 }, rabbitbrush: { rise: .9, hold: .8 }, snowberry: { rise: .5 },
};

// Card sizes and aspects follow the sprite set painted for each form.
const card = (kind: OrganName, max: number, length: number, width: number, c: number, more: Partial<OrganRule> = {}): OrganRule =>
  ({ kind, max, length, width, rate: kind === "bud" ? 1 : .3, color: hex(c), ...more });
const B = (l: number, w = .5, c = 0x6e5a4c) => card("bud", 40, l * 1.2, w, c);
const L = (max: number, l: number, w: number) => card("dryLeaf", max, l, w, 0x7a5a3e, { hang: .8, rate: .05 });
const cards: Partial<Record<SpeciesId, OrganRule[]>> = {
  mahogany: [B(.007), L(12, .035, .57), card("plume", 8, .07, .5, 0xb0aa9c, { hang: .2, rate: .05 })],
  plum: [B(.01, 1), L(5, .06, .57)],
  willow: [B(.008), card("catkin", 36, .028, .57, 0x9a948a, { along: true, rate: 2, patch: .5 }), L(4, .07, .25)],
  dogwood: [B(.01)],
  chokecherry: [B(.01), card("gall", 7, .09, .43, 0x363332, { along: true, rate: .2, patch: .5 }), L(5, .06, .57)],
  skunkbush: [card("catkin", 40, .014, .8, 0x7a6c5a), card("berry", 10, .022, 1, 0x8a4a3a, { hang: .3, rate: .05 }), L(5, .04, .86)],
  sumac: [card("fruitCone", 6, .15, .6, 0x5c2420, { rate: .5 })],
  maple: [B(.012, 1, 0x7a4a44), card("seedhead", 10, .035, .86, 0x77604c, { hang: .9, rate: .05 }), L(4, .07, .86)],
  aspen: [B(.01), L(4, .06, .71)],
  juniper: [card("spray", 850, .18, .75, 0x4f5a40, { along: true, rate: 14 }), card("berry", 14, .025, 1, 0x5a6070, { rate: .05 })],
  rockjuniper: [card("spray", 950, .24, .75, 0x55604e, { along: true, rate: 10 }), card("berry", 20, .025, 1, 0x5a6070, { rate: .05 })],
  currant: [B(.008), L(14, .03, .86)],
  ninebark: [B(.008), card("seedhead", 24, .04, 1, 0x6a5040, { hang: .2, rate: .1 }), L(6, .03, .86)],
  waxflower: [B(.008, .5, 0x8a847c), card("seedhead", 20, .04, 1, 0x6a5044, { rate: .1 }), L(8, .05, .57)],
  rose: [card("berry", 22, .026, .8, 0x9a3a2a, { hang: .4, rate: .1 }), L(5, .06, .71)],
  ceanothus: [card("seedhead", 12, .03, 1, 0x7a6e60, { rate: .05 }), L(8, .022, .6)],
};

export const speciesTable: Species[] = defs.map(([id, name, latin, legacy, habit, bark, b, t, e, p], index) => {
  const hb: Habit = { ...base, ...p, ...tuned[id] };
  if (cards[id]) hb.organs = cards[id]!;
  const organ: SpeciesInfo["colors"]["organ"] = {};
  for (const o of hb.organs) organ[o.kind] = o.color;
  if (organ.spray) organ.drySpray = hex(0x7a6450);
  return {
    habit: hb,
    info: {
      id, index, name, latin, legacy, habit, bark,
      evergreen: hb.organs.some(o => o.kind === "spray" || o.kind === "frond" || (o.kind === "leaf" && o.rate > 20)),
      height: [+(hb.h * .6).toFixed(2), +(hb.h * 1.35).toFixed(2)],
      spread: hb.w,
      colors: { bark: hex(b), twig: hex(t), dead: hex(0x8c847a), organ },
      habitat: { moisture: [e[0], e[1]], sun: [e[2], e[3]], elevation: [e[4], e[5]], rocky: e[6], clonal: e[7], abundance: e[8] },
    },
  };
});
