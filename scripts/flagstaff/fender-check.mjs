// Check the exported showroom/drive geometry in millimetres. Run from the
// root with Node 26. An optional GLB path lets a fit be tested before export.
import assert from "node:assert/strict";
import { Box3, Raycaster, Vector3 } from "three";
import { loadCarMeshes } from "./car-geometry.mjs";

const meshes = await loadCarMeshes(process.argv[2]);
const cover = meshes("A4Front", "A4 bumper");
const wing = meshes("B5Shell", "B5 body");
const chin = meshes("A4Sills", "Scan returns");

// Cast inwards from each side. Stop short of the centre, so an opening
// cannot accidentally pick up an inner panel or the opposite fender.
const ray = new Raycaster(undefined, undefined, 0, 0.5);
function skin(parts, side, x, y) {
  ray.set(new Vector3(x / 1000, y / 1000, side), new Vector3(0, 0, -side));
  const hit = ray.intersectObjects(parts, false)[0];
  return hit && 1000 * Math.abs(hit.point.z);
}

// Bisect a horizontal or vertical silhouette crossing, from air to skin.
function edge(parts, side, [x0, y0], [x1, y1]) {
  assert(!skin(parts, side, x0, y0) && skin(parts, side, x1, y1),
    `Missing edge between (${x0},${y0}) and (${x1},${y1}) on side ${side}`);
  const vertical = x0 === x1;
  for (let i = 0; i < 10; i++) {
    const x = (x0 + x1) / 2, y = (y0 + y1) / 2;
    if (skin(parts, side, x, y)) [x1, y1] = [x, y];
    else [x0, y0] = [x, y];
  }
  return vertical ? y1 : x1;
}

function within(label, value, min, max) {
  assert(value >= min && value <= max, `${label} measured ${value.toFixed(2)} mm, expected ${min}–${max}`);
}

const profiles = [];
for (const [side, name] of [[1, "WheelFL"], [-1, "WheelFR"]]) {
  const wheel = new Box3();
  for (const tread of meshes(name, "Tire tread")) wheel.expandByObject(tread, true);
  const { x, y } = wheel.getCenter(new Vector3()).multiplyScalar(1000);
  const front = wheel.min.x * 1000 - edge(cover, side, [x, y], [x - 460, y]);
  const rear = edge(wing, side, [x, y], [x + 420, y]) - wheel.max.x * 1000;
  const crown = edge(wing, side, [x, y], [x, y + 415]) - wheel.max.y * 1000;
  within(name + " front gap", front, 40, 77);
  within(name + " rear gap", rear, 40, 77);
  within(name + " crown gap", crown, 24, 52);

  const stations = [-1750, -1930, -2010];
  const [back, mid, nose] = stations.map((x) => edge(chin, side, [x, 100], [x, 235]));
  within(name + " valance clearance", back, 140, 180);
  within(name + " rise to splice", mid - back, 28, 63);
  within(name + " rise to nose", nose - back, 42, 84);
  const paint = stations.map((x) => edge(cover, side, [x, 210], [x, 295]));
  paint.forEach((height, i) => within(name + " paint line at " + stations[i], height, 263, 287));
  // The head-on photo shows tread outside the lower cover. Check the
  // lateral roll at the arch end separately from the side-view silhouette.
  const shoulder = skin(cover, side, -1750, 490);
  const lower = skin(cover, side, -1750, 290);
  const lip = skin(chin, side, -1750, 185);
  const roll = [shoulder - lower, lower - lip];
  within(name + " painted corner inset", roll[0], 23, 34);
  within(name + " black valance inset", roll[1], 36, 54);
  const values = [front, rear, crown, back, mid, nose, ...paint, ...roll];
  profiles.push(values);
  console.log(name, "front, rear, crown gaps / valance / paint / insets (mm)", values.map(Math.round).join(" "));
}
const difference = profiles[0].map((value, i) => Math.abs(value - profiles[1][i]));
within("Largest side-to-side clearance difference", Math.max(...difference), 0, 2);

// The driver's cooler opening has different hardware. Compare the outer
// skins away from those openings, including the painted wrap under the lamp.
let maxError = 0;
for (const [parts, xs, ys] of [
  [wing, [-1650, -1500, -1350, -1200, -1080], [690, 730]],
  [cover, [-1930, -1840, -1770], [305, 415, 490, 542]],
  [chin, [-1920, -1850, -1780], [228, 254]],
  [cover, [-2050, -2020, -1990], [450, 485, 515]],
]) {
  for (const x of xs) for (const y of ys) {
    const error = Math.abs(skin(parts, 1, x, y) - skin(parts, -1, x, y));
    within(`Mirrored ${parts[0].material.name} at (${x}, ${y})`, error, 0, 2);
    maxError = Math.max(maxError, error);
  }
}
console.log("Largest sampled side-to-side skin difference (mm)", maxError.toFixed(2));

// The raised nose should ease into the cowl without a flat spot followed
// by a second rise. Check the centre and both sides of the shared pressing.
for (const group of ["A4Bonnet", "S4Bonnet"]) {
  const bonnet = meshes(group, "B5 body");
  for (const z of [-.25, 0, .25]) {
    let previous;
    let slope = Infinity;
    for (const x of [-1.80, -1.69, -1.57, -1.455, -1.365]) {
      ray.set(new Vector3(x, 1.1, z), new Vector3(0, -1, 0));
      const point = ray.intersectObjects(bonnet, false)[0].point;
      if (previous) {
        const rise = (point.y - previous.y) / (x - previous.x);
        assert.ok(rise > .055 && rise < slope + .01, `${group} uneven rise at x=${x}, z=${z}`);
        slope = rise;
      }
      previous = point;
    }
  }
}

// The rear door and opening should turn continuously past the end of
// the rubbing strip. A sharp reversal here is visible in both profiles.
const rearEdges = [];
for (const side of [-1, 1]) {
  const profile = [];
  // Bracket only the lip so the real door gap cannot be mistaken for it.
  for (const centre of [913, 921, 930, 941, 954, 970]) {
    const y = 410 + 20 * profile.length;
    const x = edge(wing, side, [centre + 14, y], [centre - 14, y]);
    profile.push(x);
    if (profile.length >= 3) {
      const turn = x - 2 * profile.at(-2) + profile.at(-3);
      within("Rear arch second difference at " + (y - 20), turn, 0.25, 4);
    }
  }
  rearEdges.push(profile);

  // Compare reflections on the broad skin just aft of the B-pillar,
  // outside the bevel where the door really does turn into the joint.
  for (const y of [550, 610, 670]) {
    const normals = [270, 310, 350].map((x) => {
      ray.set(new Vector3(x / 1000, y / 1000, side), new Vector3(0, 0, -side));
      return ray.intersectObjects(wing, false)[0].normal;
    });
    const bend = normals[1].angleTo(normals[0]) + normals[1].angleTo(normals[2]);
    assert.ok(bend < .023, `Rear door normal jump at ${y} mm on side ${side}`);
  }
}
rearEdges[0].forEach((x, i) => within("Mirrored rear arch", Math.abs(x - rearEdges[1][i]), 0, 0.5));

// At the back of the aperture the crown is nearly level. The seal
// meets the painted return and the closed pane sits just below it.
const glass = meshes("B5Shell", "A4 solar glass");
const seal = meshes("B5Shell", "A4 glass seal");
for (const z of [-.28, 0, .28]) {
  const [pane, rubber, steel] = [[glass, .316], [seal, .321], [wing, .326]].map(([parts, x]) => {
    ray.set(new Vector3(x, 1.5, z), new Vector3(0, -1, 0));
    const hit = ray.intersectObjects(parts, false)[0];
    assert.ok(hit, `Open sunroof perimeter at x=${x}, z=${z}`);
    if (parts === wing) assert.ok(hit.object.geometry.attributes.uv, "Untextured roof return");
    return hit.point.y * 1000;
  });
  within("Sunroof glass inset", steel - pane, 0.25, 1.4);
  within("Sunroof seal height", rubber - steel, -0.6, 0.3);
}
