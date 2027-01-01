// Static collision checks against the production survey without a browser.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { root, source } from "./test-source.mjs";
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

const { createCollisions } = await source("collisions");
const { stepSeconds } = await source("game");
const { chassis, limitTravel } = await source("dynamics");

function car(x, y, z, yaw, speed) {
  return {
    x, y, z, yaw, vx: speed * Math.sin(yaw), vz: -speed * Math.cos(yaw),
    pitch: 0, roll: 0, yawRate: 0, pitchRate: 0, rollRate: 0,
  };
}

function energy(body) {
  return 0.5 * (chassis.mass * (body.vx**2 + body.vz**2) +
    chassis.yawInertia * body.yawRate**2 + chassis.rollInertia * body.rollRate**2 +
    chassis.pitchInertia * body.pitchRate**2);
}

// Isolate contact impulses from tire forces. Moving through a cell boundary,
// contact cannot add energy, even for an eccentric strike on a rail end.
function travel(index, body, seconds) {
  for (let t = 0; t < seconds; t += stepSeconds) {
    body.x += body.vx * stepSeconds;
    body.z += body.vz * stepSeconds;
    body.yaw += body.yawRate * stepSeconds;
    const before = energy(body);
    index.resolve(body);
    assert(energy(body) <= before + 1e-6, "Static collision added kinetic energy");
  }
  return body;
}

const pole = createCollisions();
pole.post(-12, 0, -12, 0.05, 5);
for (const speed of [2, 30, 85]) {
  const headOn = travel(pole, car(-12, 0, -8, 0, speed), 2.5 / speed);
  assert(headOn.z > -10.01 && headOn.vz >= 0, "Passed through a post");
  assert(Math.abs(headOn.yawRate) < 1e-6);
  const hit = pole.takeImpact();
  assert.equal(hit.material, "post");
  assert(hit.strength >= speed && hit.slide < .001);
  assert.equal(pole.takeImpact(), undefined);
}
const left = travel(pole, car(-11.5, 0, -8, 0, 20), 0.12);
const right = travel(pole, car(-12.5, 0, -8, 0, 20), 0.12);
assert(left.yawRate < 0 && right.yawRate > 0, "Offset front strikes must impart opposite yaw");
assert(Math.abs(left.yawRate + right.yawRate) < 1e-6);
assert(pole.clearance({x:-12,y:1,z:-9}, {x:-12,y:1,z:-15}) < 0.5);
assert.equal(pole.clearance({x:-12,y:6,z:-9}, {x:-12,y:6,z:-15}), 1);

// A pine crossing the probe's azimuth seam should have continuous
// reflections without colliding with the driver at its canopy radius.
const { carProbe } = await source("car-probe");
const { sunshine } = await source("lighting");
const woods = createCollisions();
woods.post(12, 0, 0, .18, 13.1, 3);
woods.post(-12, 0, 0, .18, 13.1); // pole
const probe = carProbe({ collisions: woods, height: () => 0, sky: {} }, sunshine());
const slopes = probe.uniforms.carSlopes.value;
probe.update(0, 0, 0);
assert.equal(slopes[1], 1);
assert.equal(slopes.at(-1), slopes[1]);
assert(probe.uniforms.carShade.value.x > 0, "Sky occlusion faces the tree");
assert.equal(woods.clearance({x:11,y:1,z:-2}, {x:11,y:1,z:2}), 1);
const open = slopes.slice();
probe.update(0, 0, .00001);
assert(slopes.every((n, i) => Math.abs(n-open[i]) < .0001), "Canopy jumps across a cell");
probe.update(0, 0, 100);
assert.equal(probe.uniforms.carShade.value.length(), 0);
probe.update(0, 0, 0);
assert.deepEqual(slopes, open);

const rail = createCollisions();
for (let i = -36; i < 1; i++) {
  rail.wall({x:0,y:0.3,z:i}, {x:0,y:0.3,z:i+1}, 0.14, 0.31, 0.23, "metal", true);
}
const scrape = travel(rail, car(-1.65, 0, 0, 0.13, 24), 1);
assert(scrape.x <= -1 && scrape.vz < -18, "A shallow scrape should keep sliding");
const slide = rail.takeImpact();
assert(slide.slide > 18 && slide.slideSide > .7 && slide.strength < 4);
assert.equal(slide.slideMaterial, "metal");
const jump = travel(rail, car(-4, 1, -14, Math.PI/2, 20), 0.5);
assert(jump.x > 5.8, "Airborne car should clear a low beam");
for (const speed of [10, 35, 80]) {
  for (const z of [-15, -15.3, -15.5]) {
    const direct = travel(rail, car(-4, 0, z, Math.PI/2, speed), 3 / speed);
    assert(direct.x < -2 && direct.vx <= 0, "Passed through a steel rail");
    assert(Math.abs(direct.yawRate) < 1e-6, "Unexpected yaw on a flush impact");
  }
}

const { survey } = await source("survey");
const { surveyForest } = await source("forest");
const { canopyData } = await source("forest-shadows");
const { rails } = await source("rails");
const { houses } = await source("houses");
const { outcrops } = await source("rocks");
const { signs, signLayout } = await source("signs");
const { onSideRoad } = await source("road-junctions");
const { session } = await source("session");
const { chase, MIN_FOV, MAX_FOV, DEFAULT_FOV } = await source("chase");
const { meters } = await source("course");

globalThis.fetch = async (path) => new Response(readFileSync(new URL(path.slice(1), root)));
GLTFLoader.prototype.loadAsync = async function (url) {
  const bytes = readFileSync(new URL(url.slice(1), root));
  return this.parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length), "");
};
const signal = new AbortController().signal;
const world = {
  ...await survey(signal), collisions: createCollisions(), scene: new THREE.Scene(),
  camera: new THREE.PerspectiveCamera(), texture: () => new THREE.Texture(),
  wetness: { value: 0 }, sunDirection: new THREE.Vector3(1, 1, 0).normalize(),
};

// Record lettering and arrowheads without a browser canvas.
globalThis.Path2D = class { constructor(d) { this.d = d; } };
globalThis.document = {
  createElement() {
    const text = [], paths = [];
    const context = new Proxy({
      fillText: str => text.push(str),
      fill: path => { if (path) paths.push(path.d); },
    }, { get: (obj, key) => obj[key] ?? (() => context) });
    return { text, paths, getContext: () => context };
  },
};
const cells = surveyForest(world, await canopyData(world));
const tree = Array.from(cells.values()).flat().find((tree) => {
  if (tree.species !== "pine" || tree.h < 6) return false;
  const road = world.nearest(tree.x, tree.z);
  return road && road.distance < 6 && Math.abs(tree.y - road.y) < 0.5;
});
assert(tree, "Missing roadside stem");
const base = world.sample(world.nearest(tree.x, tree.z).s);
const yaw = Math.atan2(tree.x - base.x, base.z - tree.z);
const distance = Math.hypot(base.x - tree.x, base.z - tree.z);
const impact = travel(world.collisions, car(base.x, base.y, base.z, yaw, 22), (distance - 1) / 22);
assert(Math.hypot(impact.x - tree.x, impact.z - tree.z) > 2, "Passed through a roadside stem");
assert.equal(world.collisions.takeImpact().material, "wood");

rails(world);
const p = world.sample(650);
const intoRail = travel(world.collisions, car(p.x, p.y, p.z, Math.atan2(-p.dz, -p.dx), 30), 0.115);
assert(world.nearest(intoRail.x, intoRail.z).lateral < 2.35, "Missed the 650 m guardrail");
assert.equal(world.collisions.takeImpact().material, "metal");
houses(world);
const firstSign = world.scene.children.length;
await signs(world, signal);

// Every survey row is a physical plate, including opposing chevrons on
// the same upright. Check the same placements used to build the batches.
const inventory = JSON.parse(readFileSync(new URL("flagstaff/signs.json", root)));
const layout = [...signLayout(world, inventory)];
assert.equal(layout.length, inventory.length + 2, "Include the 6:42 return arrow and 12:27 crossing");
const mounted = new Set(layout.map(site => site.panel));
for (const plate of inventory) assert(mounted.has(plate), "Missing " + plate.code + " at " + plate.x);
for (const { parent, panel, s, postX, postZ, dir, angle, center, extent, edge } of layout) {
  if (parent.continuation) continue;
  const eye = world.sample(s - 18 * dir);
  const dx = eye.x - 1.3 * dir * eye.dz - postX;
  const dz = eye.z + 1.3 * dir * eye.dx - postZ;
  const facing = (dx * Math.sin(angle) + dz * Math.cos(angle)) / Math.hypot(dx, dz);
  assert(facing > .75, "Edge-on " + panel.code + " at " + s);
  assert(center - extent / 2 - edge >= 1.2, "Low roadside plate at " + s);
  assert(!onSideRoad(postX, postZ, .3), "Post in a side road at " + s);
}
const bend = layout.filter(site => site.s > 980 && site.s < 1010);
assert.equal(bend.length, 3);
bend.sort((a, b) => a.s - b.s);
for (const [i, site] of bend.entries()) {
  assert(site.dir === -1 && site.left, "1:42 chevrons face the return lane");
  if (i) assert(site.s - bend[i - 1].s > 7, "Bunched chevrons near 7.24%");
}
const hairpin = layout.filter(site => Math.abs(site.s - 2697.4) < 1);
assert.equal(hairpin.length, 2);
for (const site of hairpin) {
  // Stop the ray just short of the sign's own collision post.
  for (const offset of [0, 8]) {
    const eye = world.sample(meters(21.62) - offset);
    const origin = { x: eye.x - eye.dz * 1.3, y: eye.y + (offset ? 2.2 : 1.2), z: eye.z + eye.dx * 1.3 };
    const target = { x: site.postX + .3 * Math.sin(site.angle), y: site.center,
      z: site.postZ + .3 * Math.cos(site.angle) };
    assert.equal(world.collisions.clearance(origin, target, .16), 1, "Pine obstructs 4:48 sign");
  }
}
const switchback = layout.filter(site => site.s > 7390 && site.s < 7410 && site.panel.code === "W1-8");
assert.equal(switchback.length, 3);
assert(switchback.every(site => site.dir === -1 && site.left), "12:32 arrows must agree");

// At the 7.5% bend a portrait camera should never submit the entire
// route's sign hardware. Every omitted triangle must miss this camera.
{
  const eye = new THREE.PerspectiveCamera(79, 402 / 874, .24, 14500);
  const from = world.sample(meters(7.5) - 9), to = world.sample(meters(7.5) + 12);
  eye.position.set(from.x, from.y + 2.3, from.z);
  eye.lookAt(to.x, to.y + 1.2, to.z);
  eye.updateMatrixWorld();
  const view = new THREE.Frustum().setFromProjectionMatrix(
    new THREE.Matrix4().multiplyMatrices(eye.projectionMatrix, eye.matrixWorldInverse),
  );
  const bounds = new THREE.Box3(), point = new THREE.Vector3();
  let submitted = 0, available = 0;
  for (const mesh of world.scene.children.slice(firstSign)) {
    if (!mesh.isMesh || !mesh.geometry.index) continue;
    const { index, attributes: { position }, drawRange } = mesh.geometry;
    mesh.onBeforeRender(null, null, eye);
    const { start, count } = drawRange;
    submitted += Math.min(count, index.count);
    available += index.count;
    for (let i = 0; i < index.count; i += 3) {
      if (i >= start && i < start + count) continue;
      bounds.makeEmpty();
      for (let j = i; j < i + 3; j++) bounds.expandByPoint(point.fromBufferAttribute(position, index.getX(j)));
      assert(!view.intersectsBox(bounds), "Trimmed a visible sign triangle");
    }
    mesh.onAfterRender();
    assert.deepEqual(drawRange, { start: 0, count: Infinity });
  }
  assert(submitted > 0 && submitted < available / 4, "Portrait sign geometry budget");
}

// Measure the rendered plate corners over the same triangulated verge as
// the posts. These include a tall two-panel speed sign (0:17), a parking
// plaque below a chevron (2:22), a hairpin (3:40), an advisory (5:47)
// and a crossing on the downhill side of the bank (19:13).
const { triangulatedHeight } = await source("terrain-grade");
const verge = triangulatedHeight(world);
const signHeights = [
  [148, 1.2, 1.5], [1334.3, 1.3, 1.6], [2101.3, 1.45, 1.65], [2697.4, 1.35, 1.6],
  [3223.6, 1.65, 2.1], [11831, 1.9, 2.35],
].map(([s, min, max]) => ({ s, min, max, lowest: Infinity }));
const faces = world.scene.children.slice(firstSign).filter(mesh => mesh.material?.emissiveMap);
const artwork = faces.map(mesh => mesh.material.map.image);
const arrows = artwork.filter(img => img.text.includes("PARKING")).map(img => img.paths);
assert.deepEqual(arrows.map(paths => paths.length).sort(), [0, 1, 1, 2]);
assert.equal(new Set(arrows.map(paths => paths.join(" "))).size, 4, "Keep left and right arrows distinct");
const miles = artwork.filter(img => img.text.includes("MILE")).map(img => img.text.at(-1));
assert.deepEqual(miles.sort(), ["1", "2", "3", "4", "5", "6", "7"]);
for (const mesh of faces) {
  const position = mesh.geometry.getAttribute("position");
  for (let i = 0; i < position.count; i++) {
    const x = position.getX(i), z = position.getZ(i);
    const clearance = position.getY(i) - verge(x, z);
    const { s } = world.nearest(x, z);
    assert(clearance > 1.2, "Low traffic sign at " + s + " m");
    for (const site of signHeights) {
      if (Math.abs(site.s - s) < .8) site.lowest = Math.min(site.lowest, clearance);
    }
  }
}
for (const { s, min, max, lowest } of signHeights) {
  assert(lowest >= min && lowest <= max, "Unexpected sign clearance at " + s + " m: " + lowest);
}

const rocks = await outcrops(world);
const block = world.sample(2546.1);
const intoRock = travel(world.collisions, car(block.x, block.y, block.z, Math.atan2(-block.dz, -block.dx), 23), 0.19);
assert(world.nearest(intoRock.x, intoRock.z).lateral < 3, "Missed the surveyed rock at 2546 m");
assert.equal(world.collisions.takeImpact().material, "stone");

// No hidden obstacles on either traffic lane, including at the switchbacks.
let samples = 0;
for (let s = 0; s < world.length; s += 1) {
  const p = world.sample(s);
  for (const d of [-1.61, 1.61]) {
    const x = p.x - p.dz*d, z = p.z + p.dx*d;
    const body = car(x, p.y, z, Math.atan2(p.dx, -p.dz), 0);
    body.pitch = Math.atan(p.grade);
    world.collisions.resolve(body);
    assert(body.x === x && body.z === z, "Obstructed lane at " + s + " m, offset " + d);
    samples++;
  }
}

const drive = session(world);
const gas = { throttle: 1, brake: 0, steer: 0, handbrake: false };
const coast = { ...gas, throttle: 0 };
const speed = () => Math.hypot(drive.state.vx, drive.state.vz);

// A scrape on the long rail and the gravel road at Walker Ranch both
// leave the driver in control.
drive.place(meters(4.5));
drive.advance(gas, 1.4);
drive.advance({ ...gas, steer: 1 }, 2);
const touch = drive.takeImpact();
assert(touch.strength > 0 && touch.slide > 0, "Expected to touch the rail");
assert.equal(drive.takeImpact(), undefined, "Consume each frame's contact once");
assert.equal(drive.reset(), false, "A scrape should not enable RESET");
drive.place(meters(99.95));
drive.advance(gas, .5);
assert.equal(drive.canReset, false, "Gravel in a traffic lane is still road");

// Cut across the verge for about 0.7 s, then steer back onto the road.
// Let the outside rear tire clear the gravel after the fronts return.
// Neither the button nor the shortcut should become available mid-turn.
drive.place(meters(94.25), 12);
let offSteps = 0;
for (let i = 0; i < 3.7 / stepSeconds; i++) {
  drive.advance(i * stepSeconds < 1.5 ? { ...gas, steer: .1 } : { ...coast, steer: -.45 }, stepSeconds);
  if (drive.state.wheels.every(w => w.surface !== "asphalt")) offSteps++;
  assert.equal(drive.canReset, false, "A short corner cut should stay quiet");
  assert.equal(drive.reset(), false);
}
assert(offSteps * stepSeconds > .5 && offSteps * stepSeconds < 1);
assert(drive.state.wheels.every(w => w.surface === "asphalt"));

function checkReset(incident, before, tolerance) {
  drive.advance(coast, .6);
  const distance = drive.trip.meters;
  assert(drive.reset());
  assert.equal(drive.takeImpact(), undefined, "Reset must clear old impacts");
  assert.equal(drive.station, incident - 25, "Use the first incident, not the end of the slide");
  assert.equal(drive.trip.meters, distance);
  assert(Math.abs(speed() - before / 4) < tolerance, "Use pre-impact speed");
  assert(drive.state.wheels.every(w => w.surface === "asphalt" && w.omega > 0));
  assert.equal(drive.reset(), false, "Consume the reset once");
  drive.advance(coast, .1);
  assert(drive.station > incident - 25, "Resume in motion without a pedal press");
}

// Stay close to the road for a full second. Recover from the first
// departure, even though the car has slowed and traveled another 10 m.
drive.place(meters(4.5), 12);
let departure;
for (let i = 0; i < 4 / stepSeconds && !drive.canReset; i++) {
  drive.advance(i * stepSeconds < .8 ? { ...gas, steer: -.5 } : coast, stepSeconds);
  if (drive.state.wheels.every(w => w.surface !== "asphalt"))
    departure ??= { step: i, station: drive.station, speed: speed() };
  assert.equal(drive.canReset, !!departure && (i - departure.step + 1) * stepSeconds >= 1);
}
assert(departure && drive.canReset);
checkReset(departure.station, departure.speed, 1e-9);

// A hard rail strike bypasses the delay even with tires on pavement.
drive.place(meters(16.58));
let before;
for (let i = 0; i < 4 / stepSeconds && !drive.canReset; i++) {
  before = speed();
  drive.advance(i * stepSeconds >= 1.6 ? { ...gas, steer: -1 } : gas, stepSeconds);
}
assert(drive.canReset && world.collisions.railImpact > 5 && speed() < before / 2);
assert(drive.state.wheels.some(w => w.surface === "asphalt"));
checkReset(drive.station, before, .03); // Allow one step of tire forces before impact.

// Miss the rail and run up the bank. Crossing the distance threshold
// should make RESET available well before the timer expires.
drive.place(meters(16.76));
drive.advance(gas, 3.2);
assert(drive.state.wheels.every(w => w.surface !== "asphalt"));
assert.equal(drive.canReset, false);
drive.advance(gas, .1);
assert(drive.canReset && !world.collisions.railImpact);
drive.place(meters(0));
assert.equal(drive.canReset, false, "A course seek clears the incident");

// Sweep the actual cameras past cut faces and roadside props. Check the
// roof and both bumper corners in clip space for portrait and landscape.
const rig = chase(world, drive.contact);
const { camera } = world;
const point = new THREE.Vector3();
const rotation = new THREE.Euler(0, 0, 0, "YXZ");
const { roadPreview } = await source("preview");
const preview = roadPreview(world, drive.contact);
preview.begin(drive.station);
const sweep = [preview.azimuth];
for (let i = 1; i <= 32 * 30; i++) {
  const before = preview.azimuth;
  preview.advance(1 / 30);
  assert(Math.abs(preview.azimuth - before) < 0.007, "Home pan jumped");
  if (i % 120 === 0 && i <= 16 * 30) sweep.push(preview.azimuth);
}
assert(sweep[0] > -0.6 && sweep[4] < -2.5, "Home pan missed a three-quarter view");
assert(Math.abs(preview.azimuth - sweep[0]) < 1e-6, "Home pan did not loop");
preview.pan(2 * Math.PI + 1.5, .2);
const held = preview.azimuth;
const stationBeforeDrag = preview.station;
preview.advance(.1);
assert.equal(preview.azimuth, held);
assert.equal(preview.elevation, .2);
assert(preview.station > stationBeforeDrag, "Holding the camera should not stop the car");
preview.release();
for (let i = 0; i < 32 * 30; i++) {
  const before = preview.azimuth;
  preview.advance(1 / 30);
  assert(Math.abs(preview.azimuth - before) < .009, "Home jumped after release");
  if (!i) assert(Math.abs(preview.azimuth - held) < .0001, "Resume from rest");
  if (i === 479) assert(preview.azimuth > 2.5);
}
assert.equal(preview.elevation, 0);
assert(preview.azimuth > .5 && preview.azimuth < .6, "Continue sweeping on the chosen side");

// A roadside obstacle must not push a side view above the car on flat ground.
const flat = chase({ camera, collisions: { clearance: () => 0 } }, () => ({ height: 0 }));
flat.update({ ...drive.state, y: 0, pitch: 0, roll: 0 }, "play", 0, Math.PI / 2);
assert(camera.position.y < 2, "Side view lifted over scenery");

const views = [
  ["home", 0, .28], ["home", Math.PI / 2, -.06], ["home", Math.PI, .28],
  ...sweep.map(angle => ["home", angle]), ["play"],
  ["play", Math.PI / 2, -0.19], ["play", -Math.PI / 2, 0.76],
  ["play", Math.PI, 0], ["play", 2 * Math.PI, 0.76],
].flatMap(([mode, azimuth, elevation]) =>
  [MIN_FOV, DEFAULT_FOV, MAX_FOV].map((fov) => [mode, azimuth, elevation, fov]),
);
for (let i = 0; i <= 1000; i++) {
  drive.place(meters(i / 10));
  const state = drive.state;
  rotation.set(state.pitch, -state.yaw, -state.roll);
  for (const [width, height] of [[390, 844], [676, 970], [1280, 720], [844, 390], [568, 320]]) {
    camera.aspect = width / height;
    for (const [mode, azimuth, elevation, fov] of views) {
      assert.equal(rig.update(state, mode, 0, azimuth, elevation, fov, height), false);
      const eye = camera.position;
      const label = mode + " camera " + fov + "° at " + i / 10 + "%, azimuth " + (azimuth ?? 0);
      assert(eye.y > drive.contact(eye.x, eye.z).height + camera.near, label + " underground");
      for (const side of [-1, 1]) {
        for (const [x, y, z] of [[.84, .16, -1.91], [.61, 1.39, .86], [.83, .16, 2.48]]) {
          point.set(x * side, y, z).applyEuler(rotation).add(state).project(camera);
          assert(Math.max(Math.abs(point.x), Math.abs(point.y)) < 1, label + " clips car");
        }
      }
    }
  }
}

// Hold throttle into the rail, then cross into the steep bank at the bend.
// The upper ledges used to push an embedded car farther into the hillside,
// storing enough spring energy to launch it above the trees.
drive.place(650);
let reachedRail = false;
for (let i = 0; i < 15 / stepSeconds; i++) {
  const t = i * stepSeconds;
  drive.advance({
    throttle: t < 12 ? 1 : 0, brake: t >= 12 ? 1 : 0, steer: t > 2 ? 0.09 : 0, handbrake: false,
  }, stepSeconds);
  const { x, z, vy, pitch, roll } = drive.state;
  const road = world.nearest(x, z);
  if (road && road.s >= 650 && road.s < 700) {
    reachedRail ||= road.lateral > 2.9;
    assert(road.lateral < 3.4, "Escaped through a curved guardrail");
  }
  assert(Math.abs(vy) < 15 && Math.abs(pitch) < 1.1 && Math.abs(roll) < 1.2,
    "Unstable impact on a steep road cut");
  for (const [j, { travel, steer }] of drive.renderState.wheels.entries()) {
    assert(Math.abs(travel - limitTravel(travel, steer, j % 2 ? 1 : -1)) < 1e-8,
      "Keep the displayed tires within the arch and droop limits on impact");
  }
}
assert(reachedRail, "Vehicle did not exercise the guardrail");
rocks.dispose();
console.log(samples, "lane checks, pole, rail, rock, tree, camera and energy checks passed");
