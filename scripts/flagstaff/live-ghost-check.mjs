// Live ghost: opt-in loading, the shared clock and a full drive by the policy.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as THREE from "three";
import { root, source } from "./test-source.mjs";

const { fetchGhosts, loadGhosts } = await source("ghost");
const { survey } = await source("survey");
const { session } = await source("session");
const { start } = await source("course");
const { createCollisions } = await source("collisions");
const fetched = [];
const serve = async path => {
  fetched.push(path);
  return new Response(readFileSync(new URL(path.slice(1), root)));
};
globalThis.fetch = serve;
const data = await survey(new AbortController().signal);
const dataset = {};
const world = { ...data, mobile: false, wetness: { value: 0 }, collisions: createCollisions(),
  scene: new THREE.Scene(), renderer: { toneMappingExposure: 1, domElement: { dataset } } };
const drive = session(world);
drive.place(start);

fetched.length = 0;
fetchGhosts(new URLSearchParams());
assert.ok(!fetched.some(p => p.includes("live")), "The live bundle is opt-in");
fetched.length = 0;
const ghost = await loadGhosts(fetchGhosts(new URLSearchParams("ghost=live&seed=7")), world, drive);
assert.ok(ghost, "The live ghost loads");
assert.deepEqual(fetched.sort(), ["/flagstaff/ghosts/live-easy.bin", "/flagstaff/ghosts/live.bin"]);
assert.deepEqual(ghost.levels, ["easy", "hard"]);
assert.ok(ghost.sim.header.seeds.length, "Starts on the easy driver");

const idle = { throttle: 0, brake: 0, steer: 0, handbrake: false };
const away = () => Math.hypot(ghost.position.x - drive.state.x, ghost.position.z - drive.state.z);
ghost.show(true, false, "hard");
assert.equal(ghost.sim.header.seeds, undefined);
assert.ok(away() < .01 && Math.abs(ghost.position.y - drive.state.y) < .05, "Starts at the player's spawn");
drive.advance(idle, .1);
assert.equal(ghost.time, 0, "Waits for the first input");
assert.equal(ghost.sim.get("t"), 0, "Simulates only as the clock runs");

const { liveSim } = await source("live-ghost");
const hardSim = await liveSim(await serve("/flagstaff/ghosts/live.bin"));
const easySim = await liveSim(await serve("/flagstaff/ghosts/live-easy.bin"), undefined, hardSim.shared);
for (const seed of easySim.header.seeds.slice(0, 3)) {
  easySim.reset(seed);
  while (easySim.step());
  assert.equal(easySim.outcome, "finished");
  assert.ok(easySim.get("t") > 140 && easySim.get("t") < 160, `Easy finished in ${easySim.get("t")} s`);
}
drive.advance({ ...idle, handbrake: true }, .02);
assert.ok(Math.abs(ghost.time - .02) < 1e-9);
assert.ok(Math.abs(ghost.sim.get("t") - .05) < 1e-9, "One 20 Hz step covers the frame");
assert.equal(world.collisions.resolve(drive.state), 0);

// Hold the player at the start while the policy drives the segment.
let checked = 0;
while (ghost.sim.running) {
  drive.advance(idle, .1);
  ghost.show(true);
  if (++checked % 100 === 0) {
    const { x, y, z } = ghost.position;
    assert.ok(data.nearest(x, z).distance < 4, "Stays on the road");
    assert.ok(Math.abs(y - drive.contact(x, z).height) < .15, "Sits on the game's ground");
  }
}
drive.advance(idle, .1);
ghost.show(true);
assert.equal(dataset.ghostOutcome, "finished");
assert.ok(ghost.time > 118 && ghost.time < 125, `Finished in ${ghost.time} s`);
assert.equal(ghost.position.x, ghost.sim.get("x"), "The exposed position follows the car");
assert.equal(ghost.position.z, ghost.sim.get("z"));
const finished = ghost.time;
ghost.show(true, false, "off");
assert.equal(dataset.ghostTime, undefined);
assert.equal(dataset.ghostOutcome, undefined);

drive.place(start + 500);
ghost.show(true);
assert.equal(ghost.time, 0);
assert.ok(away() < .01, "Joins beside a mid-course start");
for (let i = 0; i < 100; i++) drive.advance({ ...idle, handbrake: true }, .1);
ghost.show(true);
assert.ok(ghost.sim.running && ghost.sim.get("s") > start + 600, "Drives on from there");
drive.place(start + 5000);
ghost.show(true);
assert.ok(Math.abs(ghost.sim.get("s") - start) < 1, "Past the segment it waits at the start");

ghost.show(true, false, "easy");
assert.ok(ghost.sim.header.seeds.length && ghost.time === 0, "Switches back to the easy driver");

const warn = console.warn;
console.warn = () => {};
globalThis.fetch = async path => path.includes("easy") ? new Response("", { status: 404 }) : serve(path);
assert.deepEqual((await loadGhosts(fetchGhosts(new URLSearchParams("ghost=live")), world, drive)).levels, ["hard"]);
console.warn = () => {};
globalThis.fetch = async () => new Response("", { status: 404 });
assert.equal(await loadGhosts(fetchGhosts(new URLSearchParams("ghost=live")), world, drive), undefined);
globalThis.fetch = async () => new Response("not a bundle");
assert.equal(await loadGhosts(fetchGhosts(new URLSearchParams("ghost=live")), world, drive), undefined);
console.warn = warn;
console.log(`live ghost ok (${finished.toFixed(2)} s)`);
