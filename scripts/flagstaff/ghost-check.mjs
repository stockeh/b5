// Ghost car: source URL, trajectory parsing and the shared clock.
// `--sample file.json [seconds]` also writes a sample run up the right lane.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import * as THREE from "three";
import { root, source } from "./test-source.mjs";

const { ghostURL, fetchGhosts, loadGhosts, parseTrajectory, poseAt, startTime, ghostCar, loadGhost } = await source("ghost");
const { survey } = await source("survey");
const { session } = await source("session");
const { start } = await source("course");
const { createCollisions } = await source("collisions");
globalThis.fetch = async path => new Response(readFileSync(new URL(path.slice(1), root)));
const data = await survey(new AbortController().signal);
const world = { ...data, mobile: false, wetness: { value: 0 }, collisions: createCollisions(),
  scene: new THREE.Scene(), renderer: { toneMappingExposure: 1, domElement: { dataset: {} } } };
const drive = session(world);
drive.place(start);

const url = q => ghostURL(new URLSearchParams(q));
assert.equal(url(""), "/flagstaff/ghosts/easy.json");
assert.equal(ghostURL(new URLSearchParams(), "hard"), "/flagstaff/ghosts/hard.json");
assert.equal(url("ghost=0"), null);
assert.equal(url("ghost=1"), "/flagstaff/ghosts/easy.json");
assert.equal(url("ghost=/runs/a.json"), "/runs/a.json");

function sample(seconds) {
  const frames = [];
  let s = start, v = 0;
  for (let i = 0; i <= seconds * 20; i++) {
    const p = data.sample(s);
    frames.push([i / 20, +(p.x - p.dz * 1.61).toFixed(3), +(p.z + p.dx * 1.61).toFixed(3), +Math.atan2(p.dx, -p.dz).toFixed(4)]);
    v = Math.min(16, v + 3.5 / 20);
    s += v / 20;
  }
  return { version: 1, fields: ["t", "x", "z", "yaw"], frames };
}

const flat = () => ({ height: 0 });
const fields = ["t", "x", "z", "yaw"];
for (const bad of [null, { version: 2 }, { version: 1, fields, frames: [[0, 0, 0, 0]] },
  { version: 1, fields: ["t"], frames: [[0], [1]] },
  { version: 1, fields, frames: [[0, 0, 0, 0], [0, 1, 0, 0]] },
  { version: 1, fields, frames: [[0, 0, 0, 0], [1, null, 0, 0]] }])
  assert.throws(() => parseTrajectory(bad, flat));

// Wrapped headings turn the short way, and time clamps to both ends.
const turn = parseTrajectory({ version: 1, fields, frames: [[0, 0, 0, 3.1], [2, 4, 0, -3.1]] }, flat);
assert.equal(poseAt(turn, 1).x, 2);
assert.ok(Math.abs(Math.abs(poseAt(turn, 1).yaw) - Math.PI) < 1e-9);
assert.equal(poseAt(turn, -5).x, 0);
assert.equal(poseAt(turn, 9).x, 4);

const poses = parseTrajectory(sample(30), drive.contact);
assert.ok(Math.abs(poses[0].y - drive.state.y) < .05 && Math.abs(poses[0].pitch - drive.state.pitch) < .02);
assert.equal(startTime(poses, 1e5, 1e5), 0);

const ghost = ghostCar(world, drive, poses);
const idle = { throttle: 0, brake: 0, steer: 0, handbrake: false };
drive.advance(idle, .1);
assert.equal(ghost.time, 0, "Waits for the first input");
drive.advance({ ...idle, throttle: 1 }, .1);
drive.advance(idle, .1);
assert.ok(Math.abs(ghost.time - .2) < 1e-9, "Runs with the player's clock");
ghost.show(true);
const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(ghost.mesh.quaternion);
const { yaw, pitch } = poseAt(poses, .2);
assert.ok(forward.distanceTo(new THREE.Vector3(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch))) < 1e-6);
assert.equal(world.collisions.resolve(drive.state), 0);
ghost.show(true, true);
assert.equal(ghost.mesh.visible, false, "Hidden inside the player's cabin");
drive.advance(idle, 3);
ghost.show(true, true);
assert.equal(ghost.mesh.visible, true, "Shown again once clear");
ghost.show(false);
assert.equal(ghost.mesh.visible, false);

// The translucent skin encloses the car, faces outward and dims at night.
const { position, normal, edge } = ghost.mesh.geometry.attributes;
const skin = new THREE.Box3(), v = new THREE.Vector3();
let volume = 0;
const idx = ghost.mesh.geometry.index.array;
for (let i = 0; i < idx.length && edge.getY(idx[i]) === 0; i += 3) {
  const [a, b, c] = [0, 1, 2].map(k => new THREE.Vector3().fromBufferAttribute(position, idx[i + k]));
  volume += a.dot(b.clone().cross(c)) / 6;
  skin.expandByPoint(a).expandByPoint(b).expandByPoint(c);
}
assert.ok(volume > 3 && volume < 7, `Skin faces outward (${volume.toFixed(2)} m³)`);
assert.ok(skin.getSize(v).distanceTo(new THREE.Vector3(1.7, 1.1, 4.5)) < .3, "Skin fits the body");
assert.ok(normal.array.every(Number.isFinite));
world.sky = { sun: new THREE.Vector3(0, -1, 0) };
ghost.show(true);
assert.equal(ghost.mesh.material.uniforms.daylight.value, 0);
world.sky.sun.set(0, 1, 0);
ghost.show(true);
assert.equal(ghost.mesh.material.uniforms.daylight.value, 1);
delete world.sky;
ghost.show(false);

drive.place(start + 200);
const joined = poseAt(poses, ghost.time);
assert.ok(Math.hypot(joined.x - drive.state.x, joined.z - drive.state.z) < 1, "Joins a mid-course start");
drive.advance({ ...idle, throttle: 1 }, 30);
assert.equal(ghost.time, 30);
drive.place(start);
assert.equal(ghost.time, 0);

// Both shipped drives start beside the player and run in both modes.
for (const mode of ["casual", "realism"]) for (const level of ["easy", "hard"]) {
  const run = session(world);
  run.place(start);
  const shipped = await loadGhost(ghostURL(new URLSearchParams(), level), world, run);
  assert.ok(shipped, `The ${level} trajectory loads`);
  shipped.show(true);
  assert.ok(Math.hypot(shipped.mesh.position.x - run.state.x, shipped.mesh.position.z - run.state.z) < 1);
  run.advance({ ...idle, throttle: 1 }, .5, mode);
  shipped.show(true);
  assert.equal(world.renderer.domElement.dataset.ghostTime, "0.50");
  shipped.show(false);
  assert.equal(world.renderer.domElement.dataset.ghostTime, undefined);
}

const realFetch = globalThis.fetch;
const warn = console.warn;
console.warn = () => {};
const run = session(world);
run.place(start);
const both = await loadGhosts(fetchGhosts(new URLSearchParams()), world, run);
assert.deepEqual(both.levels, ["easy", "hard"]);
both.show(true, false, "easy");
run.advance({ ...idle, handbrake: true }, 5);
assert.equal(both.time, 5);
both.show(true, false, "off");
assert.equal(world.renderer.domElement.dataset.ghostTime, undefined);
both.show(true, false, "easy");
assert.equal(both.time, 5, "The same level keeps its clock");
both.show(true, false, "hard");
assert.equal(both.time, 0, "Another level joins beside the player");
const shared = await loadGhosts(fetchGhosts(new URLSearchParams("ghost=/flagstaff/ghosts/hard.json")), world, run);
assert.deepEqual(shared.levels, ["easy", "hard"]);
assert.equal(await loadGhosts(fetchGhosts(new URLSearchParams("ghost=0")), world, run), undefined);
globalThis.fetch = async path => path.includes("easy") ? new Response("", { status: 404 }) : realFetch(path);
assert.deepEqual((await loadGhosts(fetchGhosts(new URLSearchParams()), world, run)).levels, ["hard"]);

globalThis.fetch = async () => new Response("", { status: 404 });
assert.equal(await loadGhost("/missing.json", world, drive), undefined);
console.warn = warn;

const at = process.argv.indexOf("--sample");
if (at > 0) {
  const full = parseTrajectory(sample(Number(process.argv[at + 2] ?? 120)), drive.contact);
  const keys = ["t", "x", "y", "z", "yaw", "pitch", "roll"];
  const rows = full.map(p => JSON.stringify(keys.map(k => +p[k].toFixed(4))));
  writeFileSync(process.argv[at + 1], `{"version":1,"fields":${JSON.stringify(keys)},"frames":[\n${rows.join(",\n")}\n],"meta":{"source":"ghost-check sample"}}\n`);
}
console.log("ghost ok");
