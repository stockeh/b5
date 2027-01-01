import * as THREE from "three";
import { avus } from "./avus";
import { v710 } from "./v710";
import type { WheelChoice } from "./wheel-choice";

// Both 7.5J×17 sets have ET45. On the 8.5J×18 ET35 the centre moves
// 10 mm out and the outer bead another half inch beyond that.
export const vmrOffset = .010;

// The lip occupies ~79% of the tire in the parked photos. A 225/35R18
// has a 307.35 mm unloaded radius. Preserve the original 4 mm deflection.
const drop = .319 - (18 * .0254 / 2 + .225 * .35);

// Move the bead up and out half an inch, compressing the sidewall
// smoothly into the smaller rolling radius at the tread.
function lowerProfile(source: THREE.BufferGeometry) {
  const geometry = source.clone();
  const p = geometry.attributes.position;
  const n = geometry.attributes.normal;
  const normal = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const r = Math.hypot(x, y);
    const t = THREE.MathUtils.clamp((r - .218) / .099, 0, 1);
    if (r < .19) continue; // unreferenced centre-cap vertices in the batch
    const crown = t * t * (3 - 2 * t);
    const extra = .0127 * (1 - crown);
    const scale = 1 + (extra - drop * crown) / r;
    p.setXYZ(i, x * scale, y * scale, z + Math.sign(z) * extra);
    // Transform the authored normals with the profile. Accumulating tiny
    // face areas in the GLB's packed Int16 normals would round them to zero.
    const slope = -6 * t * (1 - t) / .099;
    normal.fromBufferAttribute(n, i);
    const radial = (x * normal.x + y * normal.y) / r;
    const bent = (radial - Math.sign(z) * .0127 * slope * normal.z) / (1 + (.0127 + drop) * slope);
    const delta = (bent - radial / scale) / r;
    normal.set(normal.x / scale + x * delta, normal.y / scale + y * delta, normal.z).normalize();
    n.setXYZ(i, normal.x, normal.y, normal.z);
  }
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return geometry;
}

// The exporter batches by finish. Split the shoulder cuts from the centre
// cap and omit the old 225/40R18 size stamp.
function triangles(source: THREE.BufferGeometry, include: (x: number, y: number) => boolean) {
  const p = source.attributes.position, index = source.index!;
  const faces: number[] = [];
  for (let i = 0; i < index.count; i += 3) {
    const a = index.getX(i);
    if (include(p.getX(a), p.getY(a))) faces.push(a, index.getX(i + 1), index.getX(i + 2));
  }
  const result = new THREE.BufferGeometry();
  result.attributes = source.attributes;
  return result.setIndex(faces);
}

export function wheelFit(model: THREE.Group) {
  const wheels = ["WheelFL", "WheelFR", "WheelRL", "WheelRR"]
    .map((name) => model.getObjectByName(name)).filter((part) => part !== undefined);
  if (!wheels.length) return () => {}; // Older development bodies
  const gunmetal = avus(), silver = v710();
  const profiles = new Map<THREE.BufferGeometry, THREE.BufferGeometry>();
  const corners = wheels.map((wheel, index) => {
    const original = new THREE.Group();
    const tire17 = new THREE.Group();
    const fitted = { b7: original, avus: gunmetal.clone(), v710: new THREE.Group() };
    // Index the faces independently of the contact patch, as in the photos.
    const vmr = silver.clone();
    fitted.avus.rotation.z = THREE.MathUtils.degToRad([25, -8, -20.4, 51.4][index]);
    vmr.rotation.z = THREE.MathUtils.degToRad([10.5, 21, -3.5, 42][index]);
    fitted.v710.add(vmr);
    fitted.v710.position.z = vmrOffset;
    for (const part of [...wheel.children]) {
      if (!(part instanceof THREE.Mesh)) continue;
      const name = part.material.name;
      if (name === "Tire sidewalls" || name === "Tire tread" ||
          (name === "Recess shadow" && part.geometry.boundingBox.min.y < -.29)) {
        const geometry = part.geometry as THREE.BufferGeometry;
        // Only the separate lettering mesh is entirely on the outer face.
        if (name === "Tire sidewalls" && geometry.boundingBox!.min.z > .1) {
          part.geometry = triangles(geometry, (x, y) => Math.abs(Math.atan2(y, x) - .71) > .28);
        } else if (name === "Recess shadow") {
          part.geometry = triangles(geometry, (x, y) => Math.hypot(x, y) > .29);
        }
        const wide = part.clone();
        if (!profiles.has(geometry)) profiles.set(geometry, lowerProfile(part.geometry));
        wide.geometry = profiles.get(geometry)!;
        fitted.v710.add(wide);
        tire17.add(part);
      } else original.add(part);
    }
    // The exported right wheels already turn 180 degrees about Y.
    wheel.add(tire17, original, fitted.avus, fitted.v710);
    return { tire17, fitted };
  });

  return (choice: WheelChoice) => {
    model.position.y = choice === "v710" ? -drop : 0;
    for (const { tire17, fitted } of corners) {
      tire17.visible = choice !== "v710";
      for (const [key, rim] of Object.entries(fitted)) rim.visible = key === choice;
    }
  };
}
