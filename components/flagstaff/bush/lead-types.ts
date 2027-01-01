import type * as THREE from "three";
import type { Habitat } from "../undergrowth-habitat";
import type { Layer, RearView, World } from "../world";

// Shared contract for the round 4 bushes. Owned by lead.
// Units are metres. Plant space: origin on the ground at the root
// centre, +y up. Colours are linear RGB.

export type RGB = [number, number, number];
export type V3 = [number, number, number];
export type Uniforms = Record<string, THREE.IUniform>;
export type Shader = THREE.WebGLProgramParametersWithUniforms;

// ---- Species ----------------------------------------------------------

// Index in this list is the species id everywhere.
export const SPECIES = [
  "mahogany",     // 0 mountain mahogany (Cercocarpus montanus)
  "oak",          // 1 slot built as wild plum (Prunus americana)
  "willow",       // 2 willow (Salix)
  "chokecherry",  // 3 chokecherry thicket tree (Prunus virginiana)
  "sumac",        // 4 skunkbush sumac; some variants smooth sumac
  "sapling",      // 5 Rocky Mountain maple; some variants aspen suckers
  "juniper",      // 6 mostly low common juniper; some upright Rocky Mountain juniper
  "ninebark",     // 7 small shrubs: currant, ninebark, cliffbush, rose
  "rabbitbrush",  // 8 slot built as Fendler's ceanothus, low silvery tangle
  "yucca",        // 9 soapweed yucca
] as const;
export type SpeciesName = (typeof SPECIES)[number];

export interface SpeciesInfo {
  id: number;
  name: SpeciesName;
  height: number;     // typical height at scale 1
  radius: number;     // typical crown radius at scale 1
  evergreen: number;  // 0 bare .. 1 fully evergreen
  tree: boolean;      // small tree rather than shrub
}

// ---- Growth -----------------------------------------------------------

// Surface class of a segment or card.
export const PART = {
  bark: 0,      // older woody stems
  twig: 1,      // young shoots
  dead: 2,      // dead, weathered wood
  dryLeaf: 3,   // retained marcescent leaves
  leaf: 4,      // evergreen foliage (juniper scales, yucca blades, sage)
  bud: 5,       // buds
  catkin: 6,    // catkins
  plume: 7,     // mahogany seed plumes
  fruit: 8,     // berries, cones, seed heads
  snow: 9,      // snow resting on branches (added by grounding)
  litter: 10,   // debris at the base (added by grounding)
} as const;
export const PART_COUNT = 11;

// Tapered cylinder. 16 floats per segment.
export const SEG = 16;
export const S = {
  x0: 0, y0: 1, z0: 2, x1: 3, y1: 4, z1: 5,
  r0: 6, r1: 7,
  part: 8,    // PART.*
  tone: 9,    // brightness multiplier, 1 = neutral
  hue: 10,    // 0..1 position along the part's colour ramp (e.g. old -> young)
  unit: 11,   // integer id of the stem/limb group this belongs to
  order: 12,  // 0 main stem, 1 branch, 2 twig, 3 finer
  along: 13,  // 0 at the root .. 1 at the farthest tip (for wind and flex)
  seed: 14,   // 0..1, constant along one unit
  spare: 15,
} as const;

// Flat or folded element: leaf, spray of foliage, catkin, seed head.
// 16 floats per card. The card runs from its base along `axis`.
export const CARD = 16;
export const C = {
  x: 0, y: 1, z: 2,          // base point
  ax: 3, ay: 4, az: 5,       // base -> tip vector (length = card length)
  sx: 6, sy: 7, sz: 8,       // half-width vector
  part: 9,                   // PART.*
  variant: 10,               // 0..1, picks one of the material's sprites
  tone: 11,
  hue: 12,
  unit: 13,
  along: 14,
  seed: 15,
} as const;

export interface BushPlant {
  species: number;
  variant: number;
  seg: Float32Array;    // SEG floats each
  cards: Float32Array;  // CARD floats each, may be empty
  units: number;        // unit ids are in [0, units)
  height: number;       // top y
  radius: number;       // max horizontal extent from the origin
  collar: number;       // radius of the root crown where stems meet the ground
  roots: V3[];          // points where main stems meet the ground
  age: number;          // 0 young .. 1 old
  vigor: number;        // 0 stressed/sparse .. 1 lush
  // Which plant of a shared slot this variant is. See FORMS.
  form?: string;
  // Plant-space horizontal direction (x, z) the crown leans or reaches
  // toward (downhill / toward light). Absent for symmetric plants.
  facing?: [number, number];
  // Optional twig modules on this skeleton. Their geometry is also
  // expanded into seg/cards, so consumers may ignore them.
  attachments?: BushAttachment[];
}

// Names allowed in BushPlant.form, per slot. The first is the default.
export const FORMS: string[][] = [
  ["mahogany"], ["plum"], ["willow", "dogwood"], ["chokecherry"], ["skunkbush", "smoothsumac"],
  ["maple", "aspen"], ["commonjuniper", "rockjuniper"], ["currant", "ninebark", "cliffbush", "rose"],
  ["ceanothus"], ["yucca"],
];

// A reusable twig cluster. Local origin at its base, growing along +y.
export interface BushModule { species: number; seg: Float32Array; cards: Float32Array; length: number; radius: number }
export interface BushAttachment {
  module: number;  // index into library.modules
  at: V3;          // plant-space base
  dir: V3;         // unit direction of the module's +y
  roll: number;    // radians about dir
  scale: number;
  unit: number;
}

export interface BushLibrary {
  species: SpeciesInfo[];   // one per SPECIES entry, in order
  plants: BushPlant[];      // grouped by species
  bySpecies: number[][];    // indices into plants for each species (non-empty)
  modules?: BushModule[];
}

// growth.ts: export function growBushes(options?: { variants?: number; density?: number }): BushLibrary
// Pure and deterministic. Must run in Node without a DOM.

// ---- Materials --------------------------------------------------------

export interface PartMaterial {
  albedo: RGB;        // mean linear albedo at hue 0
  albedo2: RGB;       // mean linear albedo at hue 1
  roughness: number;  // 0..1
  transmission: number; // 0 opaque .. 1 thin leaf
  specular: number;   // dielectric specular scale, 0.5 = default
  tile: number;       // metres covered by one repeat of the bark texture (0 for sprites)
  sprites: [number, number, number, number][]; // atlas rects u0,v0,du,dv; empty for tube parts
  // Mean linear colour of this part's texels. lod multiplies texels by
  // mix(albedo, albedo2, hue) / (texelMean ?? albedo) * tone.
  texelMean?: RGB;
  // Card parts: natural width / length, natural length in metres, and
  // mean coverage of each sprite.
  aspect?: number;
  length?: number;
  coverage?: number[];
  // Wood: radius range (m) over which twig skin turns to bark.
  mature?: [number, number];
}

// RGBA8 image, row 0 at v = 0.
export interface Pixels { width: number; height: number; data: Uint8Array }

export interface BushMaterials {
  parts(species: number): PartMaterial[]; // indexed by PART
  // Optional per-form override. Consumers use partsFor?.(plant) ?? parts(plant.species).
  partsFor?(plant: BushPlant): PartMaterial[];
  // Sprite atlas for cards. albedo: sRGB rgb + straight coverage in a.
  // normal: rg = tangent normal xy, b = roughness, a = transmission.
  // Sprite base is at v0, tip at v0+dv.
  sprites: { albedo: Pixels; normal: Pixels };
  // Tileable bark detail, one layer per entry. layers[i] is indexed by
  // barkLayer(species, part). albedo: sRGB rgb + height in a.
  // normal: rg = tangent normal xy, b = roughness, a = cavity/AO.
  // u runs around the stem, v along it.
  bark: { size: number; albedo: Pixels[]; normal: Pixels[] };
  barkLayer(species: number, part: number): number;
  barkLayerFor?(plant: BushPlant, part: number): number;
  barkMeans?: RGB[];  // mean linear colour of each bark layer
  // Coverage-weighted mip chain, level 0 included. With `cut`, alpha is
  // rescaled per level to preserve alpha-tested coverage.
  spriteMips?(cut?: number): { albedo: Pixels[]; normal: Pixels[] };
}

// materials.ts: export function bushMaterials(): BushMaterials | Promise<BushMaterials>
// Pure. Must run in Node without a DOM.

// ---- Placement --------------------------------------------------------

export const BUSH_CELL = 16;
// 20 floats per instance.
export const INST = 20;
export const I = {
  x: 0, y: 1, z: 2,   // root on the terrain surface (not sunk)
  plant: 3,           // index into library.plants
  yaw: 4,             // radians about +y (three.js rotation.y)
  sx: 5, sy: 6,       // horizontal and vertical scale
  leanX: 7, leanZ: 8, // horizontal shear per metre of height, world space
  gx: 9, gz: 10,      // terrain gradient dy/dx, dy/dz
  r: 11, g: 12, b: 13, // tint multiplier, 1 = neutral
  seed: 14,           // 0..1
  rank: 15,           // 0..1 thinning order; low ranks survive furthest
  snow: 16,           // 0..1 snow cover at the site
  shade: 17,          // 0..1 canopy shade at the site
  reach: 18,          // 0..1 draw-distance scale
  mirror: 19,         // 1 or -1 (flip local x)
} as const;

// placement.ts: export function plantBushes(land: Habitat, library: BushLibrary, ci: number, cj: number): Float32Array
//   export function prepareBushes(land: Habitat, library: BushLibrary): unknown  (setup run once at load)
// Deterministic per cell. Cell (ci, cj) covers x in [ci, ci+1)*BUSH_CELL.

// ---- Shading ----------------------------------------------------------

// Directional visibility through one plant, in plant space:
// visibility(d) = saturate(w + dot(xyz, d)).
export interface BushTransfer {
  sample(x: number, y: number, z: number, out: Float32Array | number[], offset?: number): void;
}

// GLSL interface every lod representation feeds.
// The composer declares these globals before `shading.pars`.
export const BUSH_SURFACE = /* glsl */ `
struct BushSurface {
  vec3 albedo;        // linear, tint applied
  vec3 normal;        // view space, unit
  vec3 tangent;       // view space, along the stem or card axis
  vec4 transfer;      // xyz in view space, w = mean visibility
  float roughness;
  float transmission;
  float specular;
  float ao;           // local cavity 0..1
  float aggregate;    // 0 resolved geometry .. 1 statistical aggregate/impostor
  float coverage;     // 0..1
  float height;       // metres above the seated ground
  float snow;         // site snow 0..1
  float shade;        // site canopy shade 0..1
  float seed;         // instance seed 0..1
  float leaf;         // 0 wood .. 1 foliage
};
BushSurface bushSurface;
`;

export interface BushShading {
  key: string;
  uniforms: Uniforms;
  transfer(plant: BushPlant): BushTransfer;
  // Optional per-instance tint adjustment, applied once on the CPU.
  // `out` starts as the instance tint and is written back into it.
  tint?(inst: Float32Array, offset: number, plant: BushPlant, out: RGB): void;
  // Fragment GLSL defining:
  //   void bushPrepare(inout BushSurface s);                 // before lighting
  //   vec3 bushDirect(vec3 L, vec3 V, vec3 color, bool sun); // radiance for one light (view space)
  //   vec3 bushAmbient(vec3 irradiance, vec3 V);             // radiance from sky/environment
  pars: string;
  // Optional vertex GLSL defining:
  //   vec4 bushVertexLight(vec3 worldPos, vec3 worldNormal, vec4 worldTransfer, vec3 sunDir);
  // Its result reaches the fragment stage as `vBushLight`.
  // When lod sets `vertexSurface: true` on bushMaterial(), both stages get
  // `#define BUSH_VERTEX_SURFACE` and the vertex stage gets a global
  //   struct BushVertex { vec3 tangent; float aggregate, leaf, transmission,
  //     roughness, specular, height, snow, shade, seed; } bushVertex;
  // with the tangent in world space and the other fields as in BushSurface.
  vertexPars?: string;
  taps?: number; // shadow filter taps
}

// shading.ts: export function bushShading(ctx: BushContext): BushShading

// ---- Grounding --------------------------------------------------------

export interface BushGrounding {
  key: string;
  uniforms: Uniforms;
  // Add root flare, basal debris or snow to a plant before lod builds it.
  dress?(plant: BushPlant, library: BushLibrary): BushPlant;
  // Vertex GLSL defining:
  //   vec3 bushSeat(vec3 offset, vec2 grad, float plantHeight);
  // `offset` is world-aligned metres from the root; returns the seated offset.
  vertexPars: string;
  // Fragment GLSL defining:
  //   void bushGround(inout BushSurface s, vec3 worldPos);
  // May darken feet, add snow, and reduce s.coverage.
  pars: string;
  // Contact bed in the terrain map. Radius <= 2.6 m.
  bed(inst: Float32Array, offset: number, plant: BushPlant): { radius: number; strength: number } | null;
  // Optional separate layer for litter or snow mounds.
  layer?(ctx: BushContext): BushRenderer;
  // Called once per new cell, after placement and before shading.tint.
  // May rewrite instance fields such as I.snow.
  settle?(cell: Float32Array): void;
  // Receives lead's cached cell lookup before the first rebuild.
  cells?(source: (i: number, j: number) => Float32Array | undefined): void;
  // Awaited during load, e.g. for textures still arriving.
  ready?: Promise<unknown>;
}

// grounding.ts: export function bushGrounding(ctx: BushContext): BushGrounding
// Optional, in grounding-beds.ts (no three.js or runtime imports needed):
//   export const bushBeds: string  // replaces `shrubBeds` in undergrowth-ground.ts

// ---- LOD / rendering --------------------------------------------------

export interface BushContext {
  world: World;
  samples: number;        // MSAA samples of the main target
  land: Habitat;
  library: BushLibrary;
  materials: BushMaterials;
  shading: BushShading;   // unset while shading itself is being built
  grounding: BushGrounding; // unset while shading or grounding is being built
  range: number;          // maximum draw distance in metres (100)
}

// Plants gathered around the camera. Entries [0, count) are valid until
// the next rebuild. `margin` is how far the camera may move before then.
export interface BushSet {
  cells: Float32Array[];
  offsets: Int32Array;
  dist: Float32Array;   // horizontal distance at rebuild time, up to range + margin
  // Every direction is included, unsorted. Cull in lod.
  count: number;
  eye: THREE.Vector3;
  dir: THREE.Vector3;   // horizontal view direction
  all: boolean;         // mirrors or reflections need every direction
  cut: boolean;
  margin: number;
}

export interface BushRenderer {
  rebuild(set: BushSet): void;
  update?(s: number, rear?: RearView, cut?: boolean): void;
  dispose?(): void;
}

// lod.ts: export function bushLod(ctx: BushContext): BushRenderer | Promise<BushRenderer>
// lod owns geometry, bakes, batching, culling, transitions and cast shadows.
// Build lit materials with `bushMaterial()` from ./lead-material.

export type BushLayer = Layer;
