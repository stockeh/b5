// Shared vocabulary of the shrub generator. Metres, +y up, origin on the
// ground at the centre of the root crown. Stems start a little below y=0.

export type V3 = [number, number, number];

export type SpeciesId =
  | "mahogany" | "oak" | "willow" | "chokecherry" | "skunkbush" | "maple"
  | "plum" | "serviceberry" | "currant" | "ninebark" | "waxflower" | "raspberry"
  | "rose" | "snowberry" | "dogwood" | "bitterbrush" | "rabbitbrush" | "sumac"
  | "ceanothus" | "birch" | "juniper" | "rockjuniper" | "kinnikinnik" | "mahonia" | "aspen";

/** Bark families that materials can map onto. */
export type BarkKind = "smooth" | "furrowed" | "shreddy" | "lenticel" | "cane" | "fibrous" | "fuzzy";

export const WOOD = { stem: 0, limb: 1, twig: 2, spur: 3, sucker: 4, thorn: 5 } as const;
export type WoodKind = typeof WOOD[keyof typeof WOOD];

export const ORGAN = {
  bud: 0,        // dormant bud
  catkin: 1,     // catkin or preformed flower spike
  berry: 2,      // single fruit
  fruitCone: 3,  // upright cone of drupes (smooth sumac)
  plume: 4,      // feathery coiled achene tail
  seedhead: 5,   // dry persistent inflorescence
  dryLeaf: 6,    // marcescent dead leaf
  leaf: 7,       // single evergreen leaf
  spray: 8,      // evergreen foliage spray (a card-sized cluster of needles or scales)
  frond: 9,      // pinnate compound evergreen leaf
  gall: 10,      // black knot or gall swelling on a twig
  drySpray: 11,  // browned evergreen spray on dying wood
} as const;
export type OrganKind = typeof ORGAN[keyof typeof ORGAN];

/** Layout of `Plant.organs`. `dir` runs from the attachment to the tip;
 *  `normal` faces out of the blade. `width` is the full width. */
export const ORGAN_STRIDE = 16;
export const O = { x: 0, y: 1, z: 2, dx: 3, dy: 4, dz: 5, nx: 6, ny: 7, nz: 8, length: 9, width: 10, kind: 11, seed: 12, branch: 13, node: 14, light: 15 } as const;

export interface Branch {
  /** Index in `Plant.branches`; parents always come before children. */
  id: number;
  parent: number;      // -1 for a rooted stem
  at: number;          // node of the parent this branch leaves from
  order: number;       // 0 for rooted stems
  stem: number;        // id of the rooted stem that carries it
  cluster: number;     // index in `Plant.clusters`
  kind: WoodKind;
  count: number;       // number of nodes
  pos: Float32Array;   // xyz per node
  radius: Float32Array;
  /** 0 mature bark .. 1 this year's shoot. */
  youth: Float32Array;
  /** Sky visibility 0..1 through the crown. */
  light: Float32Array;
  /** Suggested wind weight, 0 at the root .. 1 at the outermost tips. */
  flex: Float32Array;
  /** Path distance from the root over the longest path, 0..1. */
  along: Float32Array;
  length: number;
  /** 0 alive .. 1 long dead and weathered. */
  dead: number;
  /** The tip ends bluntly where it snapped, was browsed or was cut. */
  broken: boolean;
  /** Per-branch variation 0..1. */
  seed: number;
}

export interface Cluster {
  branches: number[];
  root: number;        // branch at the base of the cluster
  center: V3;
  lo: V3; hi: V3;
  area: number;        // projected wood and foliage area, m²
}

export interface Root { x: number; z: number; radius: number; dir: V3; branch: number; dead: number }

export interface Traits {
  age: number;         // 0 juvenile, .5 mature, 1 senescent
  vigour: number;      // 0 stunted .. 1 lush
  damage: number;      // overall damage 0..1
  browse: number;      // deer clipping 0..1
  breakage: number;    // snapped limbs 0..1
  dieback: number;     // dead tips and limbs 0..1
  deadwood: number;    // share of dead standing stems 0..1
  crush: number;       // snow or fall flattening 0..1
  lean: number;        // 0..1
  leanDir: number;     // radians in xz, atan2(z, x)
  asymmetry: number;   // 0..1
  lightDir: number;    // side the crown favours, radians in xz
  retain: number;      // multiplier on retained leaves and fruit
  cut: number;         // roadside trimming on the -lightDir side, 0..1
}

export interface GrowOptions extends Partial<Traits> {
  species: SpeciesId | number;
  seed?: number;
  /** Target height in metres. Defaults to the species height for this age. */
  height?: number;
  /** 0.3..1.5 scales the number of fine twigs and organs. Default 1. */
  detail?: number;
  /** Number of clusters for LOD. Default 6. */
  clusters?: number;
  /** Share of fine twigs left for instanced sprays to supply, 0..1. */
  modular?: number;
  /** Silhouette: "twin" splits the crown into two unequal lobes, "leaning"
   *  tips the whole clump toward `leanDir`, "narrow" is a slim column. */
  shape?: "twin" | "leaning" | "narrow";
  /** Ground slope as rise per metre along x and z. */
  slope?: [number, number];
}

export interface SpeciesInfo {
  id: SpeciesId;
  index: number;
  name: string;
  latin: string;
  /** Index of the closest round 3 form in undergrowth-habitat. */
  legacy: number;
  evergreen: boolean;
  habit: "vase" | "mound" | "thicket" | "tree" | "arch" | "mat" | "spire";
  height: [number, number];   // typical range, m
  spread: number;             // crown radius / height
  bark: BarkKind;
  /** Fallback linear albedo until materials are bound. */
  colors: { bark: V3; twig: V3; dead: V3; organ: Partial<Record<keyof typeof ORGAN, V3>> };
  /** Preferences for placement, each 0..1 except elevation in metres. */
  habitat: { moisture: [number, number]; sun: [number, number]; elevation: [number, number]; rocky: number; clonal: number; abundance: number };
}

export interface Plant {
  species: SpeciesInfo;
  seed: number;
  traits: Traits;
  branches: Branch[];
  organs: Float32Array;
  organCount: number;
  clusters: Cluster[];
  roots: Root[];
  height: number;
  radius: number;      // largest horizontal reach from the origin
  collar: number;      // radius of the rooted footprint
  lo: V3; hi: V3;
  area: number;
  segments: number;
}
