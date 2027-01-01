import * as THREE from "three";
import { MeshoptSimplifier } from "three/addons/libs/meshopt_simplifier.module.js";

// Error-driven middle level for outcrops. It reuses the near vertices
// and keeps every hard normal seam. `error` is the simplifier's
// deviation in model units, which sets the switch distance per rock.
export const lodReady = () => MeshoptSimplifier.ready;

// Pixels of deviation tolerated at 900 lines of output.
const tolerance = 1.5;

export function middleRock(source: THREE.BufferGeometry) {
  const { index, attributes: { position } } = source;
  if (!MeshoptSimplifier.supported || !index || !(position instanceof THREE.BufferAttribute) ||
      !(position.array instanceof Float32Array)) return null;
  const [indices, relative] = MeshoptSimplifier.simplify(
    new Uint32Array(index.array), position.array, 3, 3 * Math.floor(index.count / 6), .03, []);
  if (indices.length > index.count * .8) return null;
  const geometry = new THREE.BufferGeometry();
  for (const [name, attribute] of Object.entries(source.attributes))
    if (name !== "retention") geometry.setAttribute(name, attribute);
  geometry.setIndex(new THREE.BufferAttribute(new Uint16Array(indices), 1));
  geometry.boundingSphere = source.boundingSphere;
  geometry.boundingBox = source.boundingBox;
  const size = source.boundingBox!.getSize(new THREE.Vector3());
  const error = Math.max(relative, .004) * Math.max(size.x, size.y, size.z);
  // Multiply by the vertical projection scale for the switch distance.
  return { geometry, reach: (matrix: THREE.Matrix4) => error * matrix.getMaxScaleOnAxis() * 450 / tolerance };
}
