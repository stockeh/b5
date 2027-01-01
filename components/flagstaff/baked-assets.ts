import * as THREE from "three";

// Offline-baked environment assets (scripts/flagstaff/asset_*.py).
// `?assets=0` or `?gfx=0` loads the earlier library for comparison.
const query = new URLSearchParams(typeof location === "undefined" ? "" : location.search);
export const bakedAssets = query.get("assets") !== "0" && query.get("gfx") !== "0";

const legacy: Record<string, string> = {
  "/flagstaff/rocks.glb": "/flagstaff/legacy/rocks.glb",
  "/flagstaff/forest/bough-atlas.webp": "/flagstaff/legacy/bough-atlas.webp",
};

export function bakedAsset(path: string) {
  return bakedAssets ? path : legacy[path] ?? path;
}

// Index-only LOD baked beside each outcrop. It shares the near vertices.
export function bakedRockLod(asset: THREE.Mesh) {
  const lod: number[] | undefined = asset.userData.lod;
  if (!lod?.length) return null;
  const source = asset.geometry;
  const geometry = new THREE.BufferGeometry();
  for (const [name, attribute] of Object.entries(source.attributes)) geometry.setAttribute(name, attribute);
  geometry.setIndex(new THREE.BufferAttribute(new Uint16Array(lod), 1));
  geometry.boundingSphere = source.boundingSphere;
  geometry.boundingBox = source.boundingBox;
  return geometry;
}
