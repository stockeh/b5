// Check the same mesh that Play and the showroom load. The measured edges
// are from the 1374 × 1178 front photograph. The reference stays local.
import assert from "node:assert/strict";
import { Box3, PerspectiveCamera, Raycaster, Vector2, Vector3 } from "three";
import { loadCarMeshes } from "./car-geometry.mjs";

const meshes = await loadCarMeshes(process.argv[2]);
const caps = meshes("A4Mirrors", "B5 body");
const bases = meshes("A4Mirrors", "Mirror pivot graphite");

// Camera calibrated on the grille, headlights, front plate and windshield.
// Keep it fixed so moving a mirror cannot also move the reference frame.
const camera = new PerspectiveCamera(2 * Math.atan(589 / 5287.48) * 180 / Math.PI, 1374 / 1178);
camera.position.set(-8.97782, 1.24267, -0.03760);
camera.quaternion.set(0.021388, 0.708814, 0.034266, -0.704238).normalize();
camera.updateMatrixWorld();

function near(label, value, target, tolerance) {
  assert(Math.abs(value - target) <= tolerance,
    `${label}: measured ${value.toFixed(1)}, expected ${target} ± ${tolerance}`);
}

// Sample a column through each cap and the black panel underneath it.
// Rely on visible surfaces, since the pivot extends into the painted cap.
function section(x, start) {
  const ray = new Raycaster();
  const parts = [...caps, ...bases];
  let top, seam, bottom;
  for (let y = start; y < start + 100; y++) {
    ray.setFromCamera(new Vector2(x / 687 - 1, 1 - y / 589), camera);
    const hit = ray.intersectObjects(parts, false)[0];
    if (!hit) continue;
    if (caps.includes(hit.object)) top ??= y;
    else seam ??= y;
    bottom = y;
  }
  assert(top < seam && seam < bottom, `Incomplete mirror at column ${x}`);
  return [top, seam, bottom];
}

for (const [side, sign, width, tip, x, top, seam, bottom] of [
  ["Driver", 1, 175, 1273, 1200, 297, 362, 374],
  ["Passenger", -1, 125, 115, 155, 326, 388, 399],
]) {
  let outer = 0;
  const v = new Vector3();
  for (const part of caps) {
    const positions = part.geometry.attributes.position;
    for (let i = 0; i < positions.count; i++) {
      v.fromBufferAttribute(positions, i).applyMatrix4(part.matrixWorld).project(camera);
      outer = Math.max(outer, sign * v.x);
    }
  }
  const edge = (1 + sign * outer) * 687;
  const [crown, split, base] = section(x, top - 10);
  near(side + " tip", edge, tip, 5);
  near(side + " crown", crown, top, 5);
  near(side + " lower paint edge", split, seam, 5);
  near(side + " underside", base, bottom, 6);
  near(side + " visible black band", base - split, bottom - seam, 4);

  const pane = new Box3();
  for (const glass of meshes("A4Mirrors", side + " mirror silver")) pane.expandByObject(glass, true);
  const size = pane.getSize(v).multiplyScalar(1000);
  near(side + " glass width (mm)", Math.hypot(size.x, size.z), width, 5);
  near(side + " glass height (mm)", size.y, 100, 3);
  console.log(side, "tip / top / paint edge / bottom (px)", Math.round(edge), crown, split, base);
}
