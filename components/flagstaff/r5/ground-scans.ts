import * as THREE from "three";
import { decodeScan } from "../scan";
import type { World } from "../world";
import { r5Active } from "./optimize-switch";

// Round 5 ground scans ride in extra layers of the terrain's scan array,
// which the terrain shader already binds and which has no spare sampler.
// The layers are baked by scripts/flagstaff/r5/ground-bake.py.

export const GROUND_SCANS = ["thatch-color", "thatch-relief", "grit-color", "grit-relief", "rubble-color", "rubble-relief", "macro", "duff-color", "duff-relief"] as const;
export type GroundScan = (typeof GROUND_SCANS)[number];
export const groundScanUrl = (id: GroundScan) => `/flagstaff/r5/ground-${id}.webp`;

interface State { loading: Promise<THREE.Texture[]>; textures?: THREE.Texture[]; first: number }
const states = new WeakMap<World, State>();

export const groundActive = (world: World) => r5Active("ground", world) && typeof createImageBitmap === "function";

export function prefetchGround(world: World) {
  if (!groundActive(world)) return undefined;
  let state = states.get(world);
  if (!state) {
    const loading = Promise.all(GROUND_SCANS.map(id =>
      decodeScan(groundScanUrl(id), world.signal, true, world.request ?? fetch, "auto")));
    loading.catch(() => {});
    states.set(world, state = { loading, first: -1 });
  }
  return state;
}

// GLSL for the scans in layers from `first`, or null to keep the earlier shader.
export async function groundGlsl(world: World, first: number) {
  const state = prefetchGround(world);
  if (!state) return null;
  try {
    const textures = await state.loading;
    const n = world.terrainScans.image.width;
    if (textures.some(t => t.width !== n || t.height !== n)) throw new Error(`ground scans must be ${n}px`);
    state.textures = textures; state.first = first;
    return groundConstants(first);
  } catch (error) {
    if (!world.signal?.aborted) console.warn(error);
    return null;
  }
}

export const groundConstants = (first: number) =>
  GROUND_SCANS.map((id, i) => `const float G5_${id.replace(/-/g, "_").toUpperCase()} = ${(first + i).toFixed(1)};`).join("\n") + "\n";

export const groundLayers = (world: World) => (states.get(world)?.textures ? GROUND_SCANS.length : 0);

// Copy the scans into the layers reserved for them.
export function fillGround(world: World, scans: THREE.DataArrayTexture) {
  const state = states.get(world);
  if (!state?.textures) return;
  const n = scans.image.width, list = state.textures;
  const area = new THREE.Box2(new THREE.Vector2(), new THREE.Vector2(n, n));
  list.forEach((texture, i) => {
    texture.generateMipmaps = false;
    texture.minFilter = THREE.LinearFilter;
    scans.mipmapsAutoUpdate = i === list.length - 1;
    world.renderer.copyTextureToTexture(texture, scans, area, new THREE.Vector3(0, 0, state.first + i));
    texture.dispose();
  });
}

// Replace one anchored piece of a shader.
export function g5Swap(src: string, from: string, to: string) {
  const at = src.indexOf(from);
  if (at < 0) throw new Error("Ground anchor missing: " + from);
  return src.slice(0, at) + to + src.slice(at + from.length);
}
