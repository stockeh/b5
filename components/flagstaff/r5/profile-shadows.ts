import type * as THREE from "three";
import type { Layer, World } from "../world";
import { fuseDraws } from "./profile-switch";

// Three walks shadow casters in scene order. Tree trunks and their needle
// sprays alternate there, so the pass swapped between two depth programs
// for nearly every draw. Depth does not depend on draw order: visit the
// scene's top-level casters grouped by depth material, then put the
// original order back.
export function groupShadowCasters(world: World, on = fuseDraws("shadows", world)): Layer | null {
  const { renderer, scene } = world;
  if (!on) return null;
  const map = renderer.shadowMap, render = map.render;
  let source: THREE.Object3D[] = [], grouped: THREE.Object3D[] = [];

  const key = (o: THREE.Object3D) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || o.children.length) return -1;
    if (!mesh.castShadow) return 1e9;
    const m = mesh.material as THREE.Material;
    const side = Array.isArray(m) ? 0 : (m.shadowSide ?? m.side);
    return (mesh.customDepthMaterial ? (mesh.customDepthMaterial as THREE.Material & { id: number }).id : 0) * 4 + side;
  };
  function stale(list: THREE.Object3D[]) {
    if (list.length !== source.length) return true;
    for (let i = 0; i < list.length; i++) if (list[i] !== source[i]) return true;
    return false;
  }
  const sorted: typeof render = function (this: typeof map, lights, root, camera) {
    if (root !== scene || !map.enabled || (!map.autoUpdate && !map.needsUpdate) || !lights.length) return render.call(this, lights, root, camera);
    const list = scene.children;
    if (stale(list)) {
      source = list.slice();
      const keys = new Map(list.map((o, i) => [o, [key(o), i]]));
      grouped = list.slice().sort((a, b) => { const x = keys.get(a)!, y = keys.get(b)!; return x[0] - y[0] || x[1] - y[1]; });
    }
    scene.children = grouped;
    try { render.call(this, lights, root, camera); }
    finally {
      // Keep anything a shadow hook added meanwhile.
      if (grouped.length !== list.length) { for (const o of grouped) if (!list.includes(o)) list.push(o); source = []; }
      scene.children = list;
    }
  };
  map.render = sorted;
  return { dispose() { if (map.render === sorted) map.render = render; } };
}
