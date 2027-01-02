import { dressPlant, extentOf, keepExtent, type Extent } from "../bush/grounding-dress";
import { growBushes } from "../bush/growth";
import type { BushContext, BushLibrary, BushPlant } from "../bush/lead-types";
import { bakeLod } from "../bush/lod";
import { bakeBushMaterials, bushMaterials } from "../bush/materials";
import { bushShading } from "../bush/shading";
import { traced } from "./loading-trace";

// The generated half of bush/lead.ts, as plain data.
export type BushPixels = ReturnType<typeof bakeBushMaterials>;
export interface BushBake {
  library: BushLibrary;
  pixels: BushPixels;
  dressed: BushPlant[] | null;
  extents: Extent[];
  lod: ReturnType<typeof bakeLod>;
}

export const growLibrary = (density: number) => traced("grow", () => growBushes({ density }));
export const bakePixels = (): BushPixels => traced("materials", () => bakeBushMaterials());

export function bakeBushes(library: BushLibrary, pixels: BushPixels, dress: boolean): BushBake {
  const materials = bushMaterials(pixels);
  const ctx = { library, materials } as BushContext;
  const shading = bushShading(ctx);
  const dressed = dress ? traced("dress", () => library.plants.map(p => dressPlant(p, materials))) : null;
  // dressPlant remembers each crown's extent beside its segments.
  const extents = dressed ? dressed.map(extentOf) : [];
  const lod = traced("impostors", () => bakeLod({ library: dressed ? { ...library, plants: dressed } : library, materials, shading }));
  return { library, pixels, dressed, extents, lod };
}

// Rebuilds what bush/lead.ts needs from the plain data.
export function adoptBushes(bake: BushBake) {
  bake.dressed?.forEach((p, i) => keepExtent(p, bake.extents[i]));
  return { library: bake.library, materials: bushMaterials(bake.pixels), dressed: bake.dressed, lod: bake.lod };
}
