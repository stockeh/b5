import * as THREE from "three";
import { instanceSubset, type BufferPool, type Draw, type Pass } from "./render-budget-buffers";

export type Handler = (
  draw: Draw, pass: Pass, camera: THREE.Camera, scene: THREE.Scene, material: THREE.Material,
  object: THREE.Object3D, group: THREE.GeometryGroup, geometry: THREE.BufferGeometry,
) => void;

// Cache world-space bounding spheres for the live prefix of a batch.
function bounds(mesh: THREE.InstancedMesh, model: THREE.Sphere, grow = 1, pad = 0) {
  const m = mesh.instanceMatrix.array as Float32Array;
  const out = new Float32Array(mesh.instanceMatrix.count * 4);
  const { x: cx, y: cy, z: cz } = model.center;
  let version = -1, filled = 0;
  return (count: number) => {
    if (version !== mesh.instanceMatrix.version) { version = mesh.instanceMatrix.version; filled = 0; }
    for (let i = filled; i < count; i++) {
      const k = 16 * i, o = 4 * i;
      const a = m[k] * m[k] + m[k + 1] * m[k + 1] + m[k + 2] * m[k + 2];
      const b = m[k + 4] * m[k + 4] + m[k + 5] * m[k + 5] + m[k + 6] * m[k + 6];
      const c = m[k + 8] * m[k + 8] + m[k + 9] * m[k + 9] + m[k + 10] * m[k + 10];
      const scale = Math.sqrt(Math.max(a, b, c));
      out[o] = m[k] * cx + m[k + 4] * cy + m[k + 8] * cz + m[k + 12];
      out[o + 1] = m[k + 1] * cx + m[k + 5] * cy + m[k + 9] * cz + m[k + 13];
      out[o + 2] = m[k + 2] * cx + m[k + 6] * cy + m[k + 10] * cz + m[k + 14];
      out[o + 3] = model.radius * scale * grow + pad;
    }
    if (count > filled) filled = count;
    return out;
  };
}

export function modelSphere(geometry: THREE.BufferGeometry, ...extra: string[]) {
  const sphere = new THREE.Sphere();
  const box = new THREE.Box3();
  const position = geometry.attributes.position;
  box.setFromBufferAttribute(position as THREE.BufferAttribute);
  box.getBoundingSphere(sphere);
  const p = new THREE.Vector3();
  for (const name of extra) {
    const attribute = geometry.attributes[name] as THREE.BufferAttribute | undefined;
    if (!attribute || (attribute as THREE.InstancedBufferAttribute).isInstancedBufferAttribute) continue;
    for (let i = 0; i < attribute.count; i++) {
      p.fromBufferAttribute(attribute, i);
      if (name === "branchOffset") p.add(new THREE.Vector3().fromBufferAttribute(position, i));
      sphere.expandByPoint(p);
    }
  }
  // Camera-facing tuft cards store only their centres.
  sphere.radius += geometry.userData.reach ?? 0;
  return sphere;
}

export interface CullRule {
  model: THREE.Sphere;
  grow?: number;
  pad?: number;
  // Whether this pass can hold instances the batch owner left in.
  applies(pass: Pass): boolean;
  // Extra per-instance rejection. `m` is the matrix array, `k` its offset.
  reject?(i: number, m: Float32Array, k: number, pass: Pass, s: Float32Array, o: number): boolean;
  // Version of any other attribute read by `reject`.
  version?(): number;
}

const minimum = 1500;

export function cullInstances(pool: BufferPool, mesh: THREE.InstancedMesh, rule: CullRule): Handler {
  const capacity = mesh.instanceMatrix.count;
  const spheres = bounds(mesh, rule.model, rule.grow, rule.pad);
  const subset = instanceSubset(pool, mesh, capacity);
  const view = subset.geometry(mesh.geometry.index);
  const m = mesh.instanceMatrix.array as Float32Array;
  const keep = new Int32Array(capacity), held = new Int32Array(capacity);
  let heldCount = -1, heldVersion = -1, heldExtra = -1;
  let passId = -1, passCount = -1, kept = 0;
  const triangles = (mesh.geometry.index?.count ?? mesh.geometry.attributes.position.count) / 3;
  return (draw, pass, camera, scene, material, object, group, geometry) => {
    const count = mesh.count;
    // A batch this small cannot save enough to pay for testing it.
    if (count * triangles < minimum || !rule.applies(pass) || geometry !== mesh.geometry || count > capacity) {
      draw(camera, scene, geometry, material, object, group);
      return;
    }
    if (passId !== pass.id || passCount !== count) {
      passId = pass.id; passCount = count;
      const s = spheres(count), p = pass.planes, reject = rule.reject;
      kept = 0;
      for (let i = 0, o = 0; i < count; i++, o += 4) {
        const x = s[o], y = s[o + 1], z = s[o + 2], r = s[o + 3];
        if (p[0] * x + p[1] * y + p[2] * z + p[3] < -r || p[4] * x + p[5] * y + p[6] * z + p[7] < -r ||
            p[8] * x + p[9] * y + p[10] * z + p[11] < -r || p[12] * x + p[13] * y + p[14] * z + p[15] < -r ||
            p[16] * x + p[17] * y + p[18] * z + p[19] < -r || p[20] * x + p[21] * y + p[22] * z + p[23] < -r) continue;
        if (reject && reject(i, m, 16 * i, pass, s, o)) continue;
        keep[kept++] = i;
      }
      // Copying a batch to drop a few cheap instances costs more than it saves.
      if (kept && keep[kept - 1] !== kept - 1 && (count - kept) * triangles < minimum) {
        kept = keep[kept - 1] + 1;
        for (let i = 0; i < kept; i++) keep[i] = i;
      }
      if (kept && keep[kept - 1] !== kept - 1) {
        const version = mesh.instanceMatrix.version, extra = rule.version?.() ?? 0;
        let same = heldCount === kept && heldVersion === version && heldExtra === extra;
        for (let i = 0; same && i < kept; i++) same = held[i] === keep[i];
        if (!same) {
          for (let i = 0; i < kept; i++) { held[i] = keep[i]; subset.copy(keep[i], i); }
          subset.flush(kept);
          heldCount = kept; heldVersion = version; heldExtra = extra;
        }
      }
    }
    if (!kept) return;
    mesh.count = kept;
    if (keep[kept - 1] === kept - 1) draw(camera, scene, geometry, material, object, group);
    else {
      view.drawRange.start = geometry.drawRange.start;
      view.drawRange.count = geometry.drawRange.count;
      draw(camera, scene, view, material, object, group);
    }
    mesh.count = count;
  };
}
