import * as THREE from "three";

export function release(scene: THREE.Object3D, maps = new Map<string, THREE.Texture>()) {
  const mats = new Set<THREE.Material>();
  const textures = new Set(maps.values());
  const geometries = new Set<THREE.BufferGeometry>();
  scene.traverse((obj) => {
    if (obj instanceof THREE.InstancedMesh) obj.dispose();
    if (!(obj instanceof THREE.Mesh || obj instanceof THREE.Line || obj instanceof THREE.Points))
      return;
    geometries.add(obj.geometry);
    if (Array.isArray(obj.material)) obj.material.forEach((m) => mats.add(m));
    else mats.add(obj.material);
  });
  for (const m of mats) {
    for (const t of Object.values(m)) if (t instanceof THREE.Texture) textures.add(t);
    m.dispose();
  }
  for (const t of textures) t.dispose();
  for (const g of geometries) g.dispose();
  scene.clear();
}
