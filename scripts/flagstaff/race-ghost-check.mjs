// Racing rival: opt-in loading, opponent inputs, contact with the player's
// car, recovery and a full race.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as THREE from "three";
import { root, source } from "./test-source.mjs";

const { fetchGhosts, loadGhosts } = await source("ghost");
const { liveSim } = await source("live-ghost");
const { raceSim } = await source("race-ghost");
const { survey } = await source("survey");
const { session } = await source("session");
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

fetched.length = 0;
fetchGhosts(new URLSearchParams());
assert.ok(!fetched.some(p => p.includes("race")), "The race bundle is opt-in");
fetched.length = 0;
const ghost = await loadGhosts(fetchGhosts(new URLSearchParams("ghost=race&seed=7")), world, drive);
assert.ok(ghost, "The rival loads");
assert.deepEqual(fetched, ["/flagstaff/ghosts/race.bin"]);
assert.equal(ghost.levels.length, 1);

const { sim } = ghost, body = drive.state;
const start = sim.get("seg0"), length = sim.get("seg1") - start;
drive.place(start);
const hold = { throttle: 0, brake: 0, steer: 0, handbrake: true };
const idle = { ...hold, handbrake: false };
const away = () => Math.hypot(ghost.position.x - body.x, ghost.position.z - body.z);
const run = (seconds, controls = hold, mode) => {
  for (let i = 0; i < Math.round(seconds * 60); i++) drive.advance(controls, 1 / 60, mode);
  ghost.show(true);
};

ghost.show(true);
const lane = data.nearest(ghost.position.x, ghost.position.z);
assert.ok(Math.abs(lane.lateral + 1.61) < .05 && Math.abs(lane.s - start) < .5, "Starts in the left lane");
assert.ok(Math.abs(ghost.position.y - drive.contact(ghost.position.x, ghost.position.z).height) < .1);
// Opponent inputs: present, ahead/20, right/5, distance/20, ..., gap/20.
const obs = sim.observation;
assert.equal(obs.length, 54);
assert.equal(obs[46], 1);
assert.ok(Math.abs(obs[47]) < .01 && Math.abs(obs[48] - 3.22 / 5) < .01 && Math.abs(obs[49] - 3.22 / 20) < .01);
assert.ok(Math.abs(obs[53]) < .01);

drive.advance(idle, .1);
assert.equal(sim.get("t"), 0, "Waits for the first input");
const gentle = ghost.levels[0] === "easy";
run(.45);
if (gentle) assert.ok(Math.abs(sim.get("s") - start) < .01 && sim.get("speed") === 0, "Pauses at the start line");
run(4.55);
assert.ok(Math.abs(ghost.time - 5) < 1e-6 && Math.abs(sim.get("t") - 5) < .01, "Runs with the player's clock");
assert.ok(sim.get("s") > start + 10);
assert.equal(obs[46], 1);
assert.ok(obs[47] < 0 && obs[50] < 0 && obs[53] < 0, "Sees the waiting player behind");

// Moves the player's car to a spot in the rival's frame.
function put(ahead, right, speed, sideways = 0) {
  const yaw = sim.get("yaw"), fx = Math.sin(yaw), fz = -Math.cos(yaw);
  Object.assign(body, { x: sim.get("x") + fx * ahead - fz * right, y: sim.get("y"), z: sim.get("z") + fz * ahead + fx * right,
    yaw, yawRate: 0, vx: fx * speed - fz * sideways, vy: 0, vz: fz * speed + fx * sideways });
}

for (const mode of ["realism", "casual"]) {
  drive.place(start + 300);
  run(8, hold, mode);
  assert.ok(sim.get("s") > start + 340, "Joins a mid-course start");
  const hits = sim.get("hits"), v = sim.get("speed");
  drive.takeImpact();
  put(.5, 1.75, v, -3);
  const v0 = [body.vx, body.vz];
  for (let i = 0; i < 60 && sim.get("hits") === hits; i++) run(1 / 60, idle, mode);
  assert.equal(sim.get("hits"), hits + 1, `Contact in ${mode}`);
  assert.ok(Math.hypot(body.vx - v0[0], body.vz - v0[1]) > .5, "The player's car is pushed");
  assert.ok(drive.takeImpact()?.strength > .3, "Contact is heard");
  assert.equal(body.damage, undefined, "Contact causes no damage");
  ghost.show(true, true);
  assert.ok(world.scene.getObjectByName("Ghost car").visible, "Stays visible alongside from the cabin");
}

// Keep a car pinned against the rival's nose until it gives up and rejoins.
const race = raceSim(await liveSim(await serve("/flagstaff/ghosts/race.bin")));
const r = race.sim, wall = { x: 0, y: 0, z: 0, vx: 0, vz: 0, yaw: 0, yawRate: 0 }, pin = { ...wall };
race.reset(3, start + 300, wall);
for (let i = 0; i < 240 * 6; i++) race.tick(wall);
let touched = false;
for (let i = 0; i < 240 * 20 && !r.get("resets"); i++) {
  const yaw = r.get("yaw");
  if (Math.hypot(pin.x - r.get("x"), pin.z - r.get("z")) > 4.6) Object.assign(pin, { x: r.get("x") + Math.sin(yaw) * 4.3, y: r.get("y"), z: r.get("z") - Math.cos(yaw) * 4.3, yaw });
  Object.assign(wall, pin);
  if (race.tick(wall) >= 0) touched = true;
}
assert.ok(touched && r.get("resets") === 1 && r.running, "A blocked rival resets");
assert.ok(Math.hypot(r.get("x") - pin.x, r.get("z") - pin.z) > 8, "It rejoins clear of the player");
assert.ok(data.nearest(r.get("x"), r.get("z")).distance < 2.5, "It rejoins on the road");

// Off removes the rival; on brings it back beside the player.
ghost.show(true, false, "off");
assert.equal(dataset.ghostHits, undefined);
const frozen = sim.get("t");
drive.advance(hold, .5);
assert.equal(sim.get("t"), frozen);
ghost.show(true, false, ghost.levels[0]);
assert.ok(ghost.time === 0 && away() < 6);

// The softened launch applies only at the start line.
const covered = (s, slow, seconds = 4) => {
  race.exports.race_set_slow_start(slow);
  race.reset(7, s);
  const from = r.get("s");
  for (let i = 0; i < 240 * seconds; i++) race.exports.race_tick();
  return r.get("s") - from;
};
assert.ok(covered(-1, 1) < .8 * covered(-1, 0), "Gentler launch from the start line");
assert.equal(covered(start + 300, 1, 2), covered(start + 300, 0, 2), "Full launch mid-course");
for (let seed = 1; seed <= 10; seed++) {
  race.exports.race_set_slow_start(1);
  race.reset(seed, -1);
  for (let i = 0; i < 240 * 12; i++) race.exports.race_tick();
  assert.ok(r.get("resets") === 0 && r.get("s") > start + 100, `Clean launch with seed ${seed}`);
}

// A full race on an empty road, with the cost of each frame.
race.exports.race_set_recover(0);
race.reset(7, -1);
let cost = 0, frames = 0, worst = 0;
while (r.running) {
  const t = performance.now();
  for (let i = 0; i < 4; i++) race.exports.race_tick();
  const ms = performance.now() - t;
  cost += ms; worst = Math.max(worst, ms); frames++;
}
assert.equal(r.outcome, "finished");
assert.ok(length / r.get("t") > 12 && length / r.get("t") < 35, `Finished in ${r.get("t")} s`);

const warn = console.warn;
console.warn = () => {};
globalThis.fetch = async () => serve("/flagstaff/ghosts/live.bin");
assert.equal(await loadGhosts(fetchGhosts(new URLSearchParams("ghost=race")), world, drive), undefined);
console.warn = warn;
console.log(`race ghost ok (${r.get("t").toFixed(2)} s, ${(cost / frames).toFixed(3)} ms per frame)`);
