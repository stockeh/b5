// Measure the shared GLB after mesh compression, in millimetres.
import assert from "node:assert/strict";
import { Box3, FrontSide, Raycaster, Vector3 } from "three";
import { loadCarMeshes } from "./car-geometry.mjs";

const meshes = await loadCarMeshes(process.argv[2]);
const paint = meshes("A4Front", "A4 bumper");
const chin = meshes("A4Sills", "Scan returns");
const ray = new Raycaster(undefined, undefined, 0, 0.65);
for (const part of [...paint, ...chin]) part.material.side = FrontSide;

function sample(parts, lateral, height) {
  ray.set(new Vector3(-2.4, height / 1000, lateral / 1000), new Vector3(1, 0, 0));
  const hits = ray.intersectObjects(parts, false);
  assert(hits.length, `Open surface at ${lateral}, ${height}`);
  return hits;
}

// Check both the winding at the centre weld and the shading normals
// reflected across the shoulder. A reverse face leaves a black slash.
let angle = 0;
for (const width of [1, 18, 211, 430, 575, 652, 691]) {
  for (const height of [450, 500, 512, 524, 530, 536]) {
    const [left, right] = [1, -1].map((side) => {
      const hit = sample(paint, side * width, height)[0];
      const normal = hit.normal.transformDirection(hit.object.matrixWorld);
      normal.z *= side;
      return normal;
    });
    angle = Math.max(angle, left.angleTo(right) * 180 / Math.PI);
  }
}
assert(angle < 1, `Mirrored front normal error ${angle} degrees`);

// In the side photograph the front band is nearly upright. The rise
// into the lamp recess must stay behind the leading shoulder highlight.
for (const side of [1, -1]) {
  for (const width of [12, 210, 314, 443, 575, 691]) {
    const [low, high] = [450, 495].map(h => sample(paint, width * side, h)[0]);
    const rake = 1000 * (high.distance - low.distance);
    assert(rake > 0 && rake < 4, `Bumper rake at ${width * side} is ${rake} mm`);
  }
  for (const [height, start, end] of [[519, 300, 400], [283, 700, 755]]) {
    let previous;
    for (let width = start; width <= end; width += 5) {
      const hit = sample(paint, width * side, height)[0];
      const normal = hit.normal.transformDirection(hit.object.matrixWorld);
      if (previous) {
        const step = previous.angleTo(normal) * 180 / Math.PI;
        assert(step < 5, `Bumper crease at ${width * side}, ${height} (${step}°)`);
      }
      previous = normal;
    }
  }
}

// Measure the physical shut line to the bonnet and both lenses.
const bonnet = meshes("A4Bonnet", "B5 body");
const lenses = meshes("A4Lights", "B5 A4 lens");
const ledge = [...paint, ...meshes("A4Front", "A4 front joint liner")];
for (const side of [1, -1]) {
  for (const [width, depth] of [[72, 2179], [223, 2162], [308, 2147], [400, 2125], [570, 2075]]) {
    const x = -depth / 1000;
    const z = side * width / 1000;
    ray.set(new Vector3(x, 0.25, z), new Vector3(0, 1, 0));
    const [bottom] = ray.intersectObjects(width < 360 ? bonnet : lenses, false);
    ray.set(new Vector3(x, 0.75, z), new Vector3(0, -1, 0));
    const [top] = ray.intersectObjects(ledge, false);
    assert(bottom && top, `Open joint at ${width * side}`);
    const clearance = (bottom.point.y - top.point.y) * 1000;
    assert(clearance > 1 && clearance < 6, `Front gap at ${width * side} is ${clearance} mm`);
  }
}

// Look through the plate frame from the front. The carrier needs to
// touch both the rim and the paint, including at its outer shoulders.
const saddle = meshes("A4Front", "Satin black");
const surround = meshes("A4Front", "Berg graphite");
for (const width of [-154, -100, 0, 100, 154]) {
  for (const height of [430, 472, 495]) {
    const [cover] = sample(paint, width, height);
    const carrier = sample(saddle, width, height);
    assert(carrier[0].distance < cover.distance && carrier.at(-1).distance > cover.distance,
      `Plate carrier misses the bumper at ${width}, ${height}`);
    if (Math.abs(width) === 154 || height === 495) {
      const frame = sample(surround, width, height);
      const projection = (cover.distance - frame[0].distance) * 1000;
      assert(projection > 15 && projection < 30 && frame.at(-1).distance >= carrier[0].distance,
        `Front frame sits proud or detached at ${width}, ${height}`);
    }
  }
}

// The front view places the centres at ±518 mm, 526 mm above the road.
// The cover and the cap share paint. Check the actual separation at
// both ends to catch a rotated or partially submerged washer cover.
for (const side of [1, -1]) {
  for (const height of [517, 526, 535]) {
    for (const width of [488, 518, 548]) {
      const [cap, bumper] = sample(paint, side * width, height);
      assert(bumper, `Missing washer at ${side * width}, ${height}`);
      const lift = 1000 * (bumper.distance - cap.distance);
      assert(lift > 1 && lift < 6, `Washer lift at ${side * width}, ${height} is ${lift} mm`);
    }
  }
}
let error = 0;
for (const height of [223, 238, 251, 267, 274]) {
  for (let width = 3; width < 720; width += 17) {
    const delta = sample(chin, width, height)[0].distance - sample(chin, -width, height)[0].distance;
    error = Math.max(error, Math.abs(delta) * 1000);
  }
}
assert(error < 0.3, `Chin asymmetry ${error} mm`);

// Measure each rolled rim independently, including its slash cut.
// The unmodified S4 donor has 65 mm mouths on 73.34 mm centres.
const rims = [new Box3(), new Box3()];
const p = new Vector3();
for (const part of meshes("A4Rear", "Rolled exhaust steel")) {
  const positions = part.geometry.attributes.position;
  for (let i = 0; i < positions.count; i++) {
    p.fromBufferAttribute(positions, i).applyMatrix4(part.matrixWorld).multiplyScalar(1000);
    rims[p.z > 413 ? 1 : 0].expandByPoint(p);
  }
}
for (const rim of rims) {
  const { x, y, z } = rim.getSize(p);
  assert(Math.abs(y - 65) < 1 && Math.abs(z - y) < 0.5, "S4 mouth must remain circular");
  assert(x > 22 && x < 32, "Check outlet angle");
  assert(rim.min.y > 208 && rim.min.y < 218, "Check outlet height against lower apron");
}
const pitch = rims[1].getCenter(p).z - rims[0].getCenter(p).z;
assert(Math.abs(pitch - 73.34) < 0.5, `Outlet spacing ${pitch} mm`);
console.log("Washer seats OK, normal error (°), chin asymmetry / outlet spacing (mm)",
  angle.toFixed(2), error.toFixed(2), pitch.toFixed(2));
