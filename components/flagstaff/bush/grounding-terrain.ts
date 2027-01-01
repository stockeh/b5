import * as THREE from "three";
import { bushActive, bushEnabled } from "./lead-switch";
import { landformEnabled } from "../landform-switch";
import type { World } from "../world";

// Litter textures ride in spare layers of the terrain's scan array,
// because the terrain shader has no sampler left. The terrain is built
// before the bushes, so this module stands alone.

export function groundingEnabled(search = typeof location === "undefined" ? "" : location.search) {
  const q = new URLSearchParams(search);
  return bushEnabled(search) && q.get("grounding") !== "0";
}
export const useGrounding = groundingEnabled();
// Beds need the extra scan layers that come with the terrain cache.
export const useBeds = useGrounding && landformEnabled();

export const LITTER_LAYERS = 4;
export const LITTER_FIRST = 5;
export const LITTER_URL = "/flagstaff/bush/grounding-litter.webp";
export const bedsActive = (world: { mobile?: boolean; renderer?: unknown }) => useBeds && bushActive(world);
export const litterLayers = (world: World) => bedsActive(world) ? LITTER_LAYERS : 0;

const filled = new WeakMap<THREE.Texture, Promise<boolean>>();

// Copy the four stacked tiles into layers LITTER_FIRST.. of `scans`.
async function copyLitter(world: World, scans: THREE.DataArrayTexture) {
  const { request = fetch, signal } = world;
  const response = await request(LITTER_URL, { signal });
  if (!response.ok) throw new Error("Could not load " + LITTER_URL);
  const image = await createImageBitmap(await response.blob(), { premultiplyAlpha: "none", colorSpaceConversion: "none" });
  try {
    signal?.throwIfAborted();
    const n = scans.image.width, tile = image.width;
    const src = new THREE.Texture(image);
    src.flipY = false;
    let from: THREE.Texture = src, size = tile;
    if (n !== tile && typeof OffscreenCanvas !== "undefined") {
      const c = new OffscreenCanvas(n, n * LITTER_LAYERS);
      c.getContext("2d")!.drawImage(image, 0, 0, n, n * LITTER_LAYERS);
      from = new THREE.Texture(c); from.flipY = false; size = n;
    }
    for (let k = 0; k < LITTER_LAYERS; k++) {
      scans.mipmapsAutoUpdate = k === LITTER_LAYERS - 1;
      world.renderer.copyTextureToTexture(from, scans,
        new THREE.Box2(new THREE.Vector2(0, k * size), new THREE.Vector2(size, (k + 1) * size)),
        new THREE.Vector3(0, 0, LITTER_FIRST + k));
    }
    return true;
  } finally {
    image.close();
  }
}

export function fillLitter(world: World, scans: THREE.DataArrayTexture) {
  if (!bedsActive(world) || typeof createImageBitmap !== "function" || filled.has(scans)) return;
  // Don't hold a decoded atlas or a failed request across attempts.
  const task = copyLitter(world, scans).catch(error => {
    if (!world.signal?.aborted) console.warn(error);
    return false;
  });
  filled.set(scans, task);
}

// Resolves true once the litter is on the GPU.
export function litterReady(world: World) {
  return (world.terrainScans && filled.get(world.terrainScans)) ?? Promise.resolve(false);
}
