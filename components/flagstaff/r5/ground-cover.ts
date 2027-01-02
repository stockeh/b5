import type * as THREE from "three";
import { bushes } from "../bush/lead";
import { bushActive } from "../bush/lead-switch";
import { habitat, type Habitat, type VisualSnow } from "../undergrowth-habitat";
import type { Layer, World } from "../world";
import { debris, loadDebris } from "./ground-debris";
import { groundActive } from "./ground-scans";
import type { Ground } from "./ground-sites";
import { streamFrame } from "./ground-stream";
import { loadSward, sward, type Clearings } from "./ground-sward";
import { enrichTufts, type MakeTuft, type VergeSample } from "./ground-tufts";

// Round 5 ground cover. Takes over the undergrowth grass when the bush
// pipeline draws the shrubs.

interface Cover { sward: Promise<THREE.Texture>; debris: ReturnType<typeof loadDebris>; land?: Habitat; clearings?: Clearings }
const covers = new WeakMap<World, Cover>();

export function prefetchCover(world: World) {
  if (!groundActive(world) || !bushActive(world)) return undefined;
  let c = covers.get(world);
  if (!c) covers.set(world, c = { sward: loadSward(world), debris: loadDebris(world) });
  return c;
}

// Resolves to null when the earlier undergrowth should run.
export async function groundCover(world: World, canopy: THREE.DataTexture, snow: VisualSnow | undefined, samples: number, ground: Ground): Promise<Layer | null> {
  const c = prefetchCover(world);
  if (!c) return null;
  let map: THREE.Texture;
  try { map = await c.sward; } catch (error) {
    if (!world.signal?.aborted) console.warn(error);
    return null;
  }
  const land = habitat(world, canopy, snow);
  const layers: Layer[] = [await bushes(world, land, samples)];
  c.land = land;
  try {
    const litter = debris(world, land, ground, await c.debris);
    c.clearings = litter.clearings;
    layers.push(litter);
  } catch (error) {
    if (!world.signal?.aborted) console.warn(error);
  }
  layers.push(sward(world, land, ground, map, c.clearings));
  return {
    update(s, rear, cut) { streamFrame(world); for (const l of layers) l.update?.(s, rear, cut); },
    dispose() { for (const l of layers) l.dispose?.(); covers.delete(world); },
  };
}

// Regroup and thicken the verge's blade tufts in one tile.
export function enrichVerge<T extends VergeSample>(world: World, list: T[], x0: number, z0: number, size: number, make: MakeTuft<T>) {
  const c = covers.get(world);
  return c?.land ? enrichTufts(c.land, list, x0, z0, size, make, c.clearings) : list;
}
