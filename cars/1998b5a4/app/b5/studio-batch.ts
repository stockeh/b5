import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";

// Finishes whose shaders measure in object space, and parts the mirrors
// look up individually, keep their own transforms. Cast and forged iron
// only sample noise there, so their fasteners may merge.
const local = /^(Tire |Rotor |B5 plastic$|B5 metal$|Pearl white$|.*mirror silver$|Rear-view silver$)/;

const identity = new THREE.Matrix4();

function unpack(source: THREE.BufferGeometry, matrix: THREE.Matrix4) {
  const index = source.index!;
  const remap = new Map<number, number>();
  const faces = new Uint32Array(index.count);
  for (let i = 0; i < index.count; i++) {
    const v = index.getX(i);
    let k = remap.get(v);
    if (k === undefined) remap.set(v, k = remap.size);
    faces[i] = k;
  }
  const geometry = new THREE.BufferGeometry();
  for (const name of Object.keys(source.attributes).sort()) {
    const attr = source.attributes[name];
    const data = new Float32Array(remap.size * attr.itemSize);
    for (const [v, k] of remap)
      for (let c = 0; c < attr.itemSize; c++) data[k * attr.itemSize + c] = attr.getComponent(v, c);
    geometry.setAttribute(name, new THREE.BufferAttribute(data, attr.itemSize));
  }
  geometry.setIndex(new THREE.BufferAttribute(faces, 1));
  return geometry.applyMatrix4(matrix);
}

// The showroom only toggles or moves whole groups. Merge opaque siblings
// that share a finish, which mostly collapses the fastener-level brake
// and suspension assemblies into a handful of draws.
export function batchStudio(model: THREE.Object3D) {
  const bins = new Map<string, THREE.Mesh[]>();
  model.traverse(part => {
    if (!(part instanceof THREE.Mesh) || !part.parent || part.children.length || !part.visible) return;
    const { material, geometry } = part;
    if (Array.isArray(material) || material.transparent) return;
    if (local.test(material.name)) return;
    if (!geometry.index || geometry.groups.length || geometry.morphAttributes.position ||
        geometry.drawRange.count !== Infinity || part.parent.name === "Steering wheel") return;
    part.updateMatrix();
    if (part.matrix.determinant() <= 0) return;
    // Paint masks and upholstery read object coordinates directly.
    if ((material instanceof THREE.MeshPhysicalMaterial || "upholstery" in material || /horn/i.test(material.name) || material.customProgramCacheKey().endsWith("/horn-pad")) &&
        !part.matrix.equals(identity)) return;
    const layout = Object.keys(geometry.attributes).sort()
      .map(name => name + geometry.attributes[name].itemSize).join();
    const id = [part.parent.id, material.id, layout, part.renderOrder, part.layers.mask].join("/");
    const bin = bins.get(id);
    if (bin) bin.push(part);
    else bins.set(id, [part]);
  });
  for (const meshes of bins.values()) {
    if (meshes.length < 2) continue;
    const pieces = meshes.map(mesh => unpack(mesh.geometry, mesh.matrix));
    const geometry = mergeGeometries(pieces);
    if (!geometry) continue;
    const merged = meshes[0].clone(false);
    merged.geometry = geometry;
    merged.position.setScalar(0);
    merged.quaternion.identity();
    merged.scale.setScalar(1);
    merged.updateMatrix();
    meshes[0].parent!.add(merged);
    for (const mesh of meshes) mesh.removeFromParent();
  }
}

// Small rubber boots and bushes sit inboard of each wheel. Keep them for
// inspection and hide them behind the fitted wheels in the exterior view.
export function hiddenHardware(model: THREE.Object3D) {
  const small: THREE.Object3D[] = [];
  const size = new THREE.Vector3();
  for (const corner of model.getObjectByName("A4Rolling")?.children ?? []) {
    if (corner.name.startsWith("Wheel")) continue;
    for (const part of corner.children) {
      if (!(part instanceof THREE.Mesh) || part.material.name !== "Tire sidewalls") continue;
      if (!part.geometry.boundingBox) part.geometry.computeBoundingBox();
      part.geometry.boundingBox.getSize(size);
      if (Math.max(size.x, size.y, size.z) < .1) small.push(part);
    }
  }
  return (visible: boolean) => { for (const part of small) part.visible = visible; };
}
