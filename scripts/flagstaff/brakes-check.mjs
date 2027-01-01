// Compare a full S key / stick pull with a half-pedal command at 60 mph.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { root, source } from "./test-source.mjs";

const { createVehicle } = await source("dynamics");
const { stepSeconds: dt } = await source("game");
const gas = { throttle: 1, brake: 0, steer: 0, handbrake: false };
const speed = (s) => Math.hypot(s.vx, s.vz);
const target = 60 * 0.44704;

function stop(mode, brake, wetness, { mph = 60, surface = "asphalt", steer = 0 } = {}) {
  const target = mph * 0.44704;
  const road = { height: 0, surface: "asphalt", wetness: 0 };
  const snow = { ...road, surface: "snow" };
  let split = false;
  const car = createVehicle(x => split && x > 0 ? snow : road);
  car.reset(0, 0, 0);
  const { state } = car;
  for (let i = 0; i < 20 / dt && speed(state) < target; i++) car.step(gas, dt, false, mode);
  const entry = speed(state);
  assert.ok(entry >= target && entry < target + 0.05, "Reach " + mph + " mph");

  road.wetness = wetness;
  split = surface === "split";
  if (!split) road.surface = surface;
  const pedal = { ...gas, throttle: 0, brake, steer };
  let bite = 0, slip = 0, distance = 0, side = 0, lateral = 0;
  for (let i = 1; i <= 15 / dt; i++) {
    if (i > 1 / dt) pedal.steer = 0;
    const { x, z } = state;
    car.step(pedal, dt, false, mode);
    distance += Math.hypot(state.x - x, state.z - z);
    const v = speed(state);
    if (i === Math.round(0.1 / dt)) bite = entry - v;
    if (i === Math.round(1 / dt)) lateral = state.x;
    if (v > 3) {
      const cross = state.vx * Math.cos(state.yaw) + state.vz * Math.sin(state.yaw);
      side = Math.max(side, Math.abs(cross) / v);
    }
    if (v > 1.5) for (const w of state.wheels) slip = Math.max(slip, -w.slipRatio);
    if (v < 0.08) {
      console.log(`${mode}, ${mph} mph, ${surface}, pedal ${brake}, wetness ${wetness}, steer ${steer} — ${distance.toFixed(2)} m, ` +
        `${bite.toFixed(3)} m/s lost in 100 ms, peak slip ${(100 * slip).toFixed(1)}%`);
      return { distance, bite, slip, side, lateral, x: state.x };
    }
  }
  assert.fail("Failed to stop");
}

let reference;
for (const mode of ["realism", "casual"]) {
  const full = stop(mode, 1, 0);
  const half = stop(mode, 0.5, 0);
  const damp = stop(mode, 1, 0.5);
  const wet = stop(mode, 1, 1);
  assert.ok(full.bite > 0.32, "Brakes respond within 100 ms");
  assert.ok(full.slip < 0.2 && half.slip < full.slip, "Dry brakes remain controllable");
  assert.ok(damp.slip < .35 && wet.slip < .35, "ABS prevents sustained wheel lock on wet pavement");
  assert.ok(full.distance < damp.distance && damp.distance < wet.distance && wet.distance < 60,
    "Wet grip limits the stop");
  if (mode === "realism") {
    assert.ok(full.distance > 37 && full.distance < 43, "Dry full-pedal stop");
    assert.ok(half.distance > 65 && half.distance < 72, "Dry half-pedal stop");
    reference = { full, half, wet };
  } else {
    assert.ok(full.bite > 1.5 * reference.full.bite, "Stronger initial response to a short tap");
    assert.ok(full.distance > 26 && full.distance < 29, "Casual full-pedal stop");
    assert.ok(full.distance < .75 * reference.full.distance && wet.distance < .75 * reference.wet.distance);
    assert.ok(half.distance > full.distance && half.distance < .75 * reference.half.distance,
      "A partial stick pull slows the car substantially, with room for more braking");
  }
}

// Brake through one second of sustained steering, then unwind while stopping.
for (const [surface, wetness, maxDistance] of [
  ["asphalt", 0, 38], ["asphalt", 1, 51], ["snow", 0, 94], ["gravel", 0, 59],
]) {
  const turn = stop("casual", 1, wetness, { surface, steer: 1 });
  assert.ok(turn.distance < maxDistance && turn.lateral > .15, "Slow down and turn on " + surface);
  assert.ok(turn.side < .14 && turn.slip < .6, "Keep the car stable under braking on " + surface);
}
const split = stop("casual", 1, 0, { surface: "split" });
assert.ok(Math.abs(split.x) < .5 && split.side < .05, "No spin with snow under two wheels");

const feet = stop("realism", 1, 0, { mph: 70 }).distance / .3048;
assert.ok(Math.abs(feet - 169) < 6, "Compare 70 mph stop to the period US S4 test");

// Verify brake modulation on the downhill road mesh as well as flat pavement.
const { meters } = await source("course");
const { session } = await source("session");
const { survey } = await source("survey");
globalThis.fetch = async path => new Response(readFileSync(new URL(path.slice(1), root)));
const data = await survey(new AbortController().signal);
for (const mobile of [false, true]) {
  const drive = session({ ...data, mobile, wetness: { value: 0 }, collisions: { resolve() {} } });
  const { state } = drive;
  for (const mode of ["realism", "casual"]) {
    drive.place(meters(94.25));
    for (let i = 0; i < 15 / dt && speed(state) < target; i++) drive.advance(gas, dt);
    assert.ok(speed(state) >= target, "Reach 60 mph on the descent");
    const pedal = { ...gas, throttle: 0, brake: 1 };
    let distance = 0, slip = 0;
    for (let i = 0; i < 10 / dt && speed(state) > 0.08; i++) {
      const { x, z } = state;
      drive.advance(pedal, dt, mode);
      distance += Math.hypot(state.x - x, state.z - z);
      if (speed(state) > 3) for (const w of state.wheels) slip = Math.max(slip, -w.slipRatio);
    }
    console.log(`Descent, ${mode}, mobile ${mobile} — ${distance.toFixed(2)} m, peak slip ${(100 * slip).toFixed(1)}%`);
    assert.ok(speed(state) <= 0.08 && distance < (mode === "casual" ? 38 : 47), "Stop on the descent");
    assert.ok(slip < 0.95, "Avoid downhill wheel lock");
  }
}
