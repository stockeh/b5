// Exercise the same fixed steps used on Flagstaff Road and in the crash room.
import assert from "node:assert/strict";
import { source } from "./test-source.mjs";

const { crashTest, scenarios } = await source("crash-test");
const { chassis, createVehicle } = await source("dynamics");
const { createCollisions } = await source("collisions");
const { stepSeconds } = await source("game");
const { mass } = chassis;
const close = (a, b, tolerance = 1e-7) => assert(Math.abs(a - b) < tolerance, a + " vs " + b);

function run(key, kmh, step = 5) {
  const test = crashTest(key, kmh);
  while (!test.done && test.elapsed < 5) test.advance(step);
  assert(test.done, key + " failed to make contact");
  const { state } = test;
  assert(Number.isFinite(state.x + state.y + state.z + state.yaw + state.roll + state.pitch));
  const { hits, wheels } = state.damage;
  assert(hits.length && hits.every(h => h.energy > 0 && h.depth >= 0 && h.depth <= .951));
  assert(wheels.every(w => w >= 0 && w <= 1));
  return { hit: hits[0], hits, wheels, state };
}

for (const key in scenarios) {
  let previous = 0;
  for (const speed of [5, 15, 30, 40, 64, 80, 100, 120]) {
    const { hit } = run(key, speed);
    assert(hit.depth >= previous, key + " crush decreased at " + speed);
    previous = hit.depth;
  }
  assert.deepEqual(run(key, 64, 1/27), run(key, 64, 1/120), key + " depends on frame rate");
}

// A centred front must absorb work at both mounts without moving the rear.
const square = run("front", 64);
const halfSpeed = run("front", 32);
close(square.hit.energy, 4 * halfSpeed.hit.energy);
close(square.state.yaw, 0);
close(square.wheels[0], square.wheels[1]);
assert.deepEqual(square.hits.map(h => h.side), ["front"]);
assert.deepEqual(square.wheels.slice(2), [0, 0]);
assert(run("pole", 64).hit.depth > square.hit.depth);

const left = run("offset", 64), right = run("offsetRight", 64);
close(left.hit.width / square.hit.width, .4);
close(left.hit.depth, right.hit.depth);
close(left.hit.z, -right.hit.z);
close(left.state.yaw, -right.state.yaw, .002);
assert(left.hit.z > 0 && left.state.yaw < 0);
assert(left.wheels[0] > .5 && left.wheels[1] === 0);
assert(right.wheels[1] > .5 && right.wheels[0] === 0);
const wheel = run("wheel", 64);
assert.deepEqual(wheel.wheels, [0, 1, 0, 0]);
const { load, fx, fy } = wheel.state.wheels[1];
assert.deepEqual([load, fx, fy], [0, 0, 0]);
assert(wheel.state.y < -.02, "An unsupported corner should settle onto the sill");
const rear = run("rear", 64);
assert.deepEqual(rear.wheels.slice(0, 2), [0, 0]);
assert(rear.wheels[2] > 0 && rear.hit.side === "rear");
assert.equal(run("side", 64).hit.side, "left");

// At first touch, before tire forces and the sled arrestor act, check
// momentum transfer, reduced mass and the car's pitch kinetic energy.
const moving = crashTest("rearStrike", 36);
while (!moving.state.damage && moving.elapsed < 1) moving.advance(stepSeconds);
const { barrier, state } = moving;
const strike = state.damage.hits[0];
close(mass * state.vz + barrier.mass * barrier.vz, barrier.mass * 10);
const loss = (barrier.mass * (100 - barrier.vz ** 2) - mass * state.vz ** 2 -
  chassis.pitchInertia * state.pitchRate ** 2) / 2;
close(strike.energy, loss);
const available = 50 * mass * barrier.mass / (mass + barrier.mass);
assert(loss < available && loss > .98 * available);
assert.equal(run("rearStrike", 5).hit.depth, 0);

// A mount under sustained contact does not receive a new crash every tick.
const wall = createCollisions();
wall.wall({ x: -3, y: 0, z: 0 }, { x: 3, y: 0, z: 0 }, .1, 1);
const car = createVehicle(moving.ground);
car.reset(0, 2, 0, 10);
const body = car.state;
wall.resolve(body);
const coast = { throttle: 0, brake: 0, steer: 0, handbrake: false };
const progression = new Set();
for (let i = 0; i < 120; i++) {
  car.step(coast, stepSeconds);
  wall.resolve(body);
  progression.add(body.damage.hits[0].depth);
}
assert(progression.size >= 4 && body.damage.hits.length === 1);
const first = body.damage.hits[0].depth;
body.vz = -8;
for (let i = 0; i < 120; i++) {
  car.step(coast, stepSeconds);
  wall.resolve(body);
}
assert(body.damage.hits.length === 1 && body.damage.hits[0].depth > first);
car.reset(0, 2, 0, .5);
wall.resolve(body);
assert(!body.damage, "Reset and gentle contact must leave a straight car");
console.log("B5 crush curves, impact energy, overlap, wheel forces, sled and reset checks passed");
