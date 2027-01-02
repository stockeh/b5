// Manual gearbox: gate order, refusals, limiter, engine braking and the
// pedal mapping in each driving mode. No GPU or server required.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { root, source } from "./test-source.mjs";

const { createVehicle } = await source("dynamics");
const { stepSeconds: dt } = await source("game");
const { powertrain } = await source("powertrain");
const { getShiftState, publishShiftState, rejectShift, manualFor, shiftKey, shiftingEnabled } = await source("shifting/state");

const asphalt = { height: 0, surface: "asphalt", wetness: 0 };
const coast = { throttle: 0, brake: 0, steer: 0, handbrake: false };
const gas = { ...coast, throttle: 1 }, brake = { ...coast, brake: 1 };

function rig(speed = 0, manual = true, ground = asphalt) {
  const car = createVehicle(() => ground);
  car.setManual(manual);
  car.reset(0, 0, 0, speed);
  const { state } = car;
  const run = (seconds, controls, each) => {
    for (let i = 0; i < Math.round(seconds / dt); i++) {
      car.step(controls, dt);
      assert.ok(Number.isFinite(state.rpm) && state.rpm >= powertrain.idle, "Engine never stalls");
      each?.();
    }
  };
  return { car, state, run, speed: () => -state.vz };
}

// Gates run R 1 2 3 4 5 6, one per press, and stop at both ends.
{
  const { car, state, run } = rig();
  for (let g = 2; g <= 6; g++) { assert.ok(car.shift(1)); assert.equal(state.gear, g); }
  assert.ok(!car.shift(1));
  run(2, gas);
  assert.ok(-state.vz > .5, "The car still pulls away in sixth");
  const parked = rig();
  assert.ok(parked.car.shift(-1));
  assert.equal(parked.state.gear, -1);
  assert.ok(!parked.car.shift(-1));
  parked.run(1.5, gas);
  assert.ok(parked.speed() < -3, "Accelerator drives backward in reverse");
  assert.ok(!parked.car.shift(1), "No change of direction at speed");
  parked.run(3, brake);
  assert.ok(Math.abs(parked.speed()) < .05);
  assert.ok(parked.car.shift(1));
  assert.equal(parked.state.gear, 1);
}

// Holding first bounces off the limiter without changing gear.
{
  const { car, state, run, speed } = rig();
  run(3.5, gas);
  let cuts = 0, last = state.effectiveThrottle, peak = 0;
  run(1.5, gas, () => {
    if (last && !state.effectiveThrottle) cuts++;
    last = state.effectiveThrottle;
    peak = Math.max(peak, state.rpm);
    assert.ok(state.limiter);
  });
  assert.equal(state.gear, 1);
  assert.ok(peak > powertrain.redline && peak < powertrain.cutoff + 100, `Limiter peak ${peak}`);
  assert.ok(cuts >= 4 && cuts <= 25, `Limiter bounce ${cuts}`);
  assert.ok(!car.shift(-1), "Reverse is refused at speed");
  assert.ok(car.shift(1));
  run(.1, gas);
  assert.equal(state.clutchTorque, 0, "Torque is cut during the shift");
  run(1, gas);
  assert.ok(state.clutchTorque > 100 && state.rpm < 6000 && !state.limiter && speed() > 17);
}

// The same engine speed pulls harder in a lower gear.
{
  const pull = gear => {
    const { car, state, run, speed } = rig(14);
    while (state.gear < gear) car.shift(1);
    run(.5, coast);
    const from = speed();
    run(1, gas);
    return speed() - from;
  };
  assert.ok(pull(2) > pull(4) + 1);
}

// Engine braking is firmer than in automatic, and a downshift past
// redline over-revs, brakes hard and makes the tires slip.
function lift(manual, speed, down, ground) {
  const r = rig(speed, manual, ground);
  r.run(.3, coast);
  if (down) assert.ok(r.car.shift(-1));
  const from = r.speed();
  let peak = 0, slip = 0, flagged = false;
  r.run(1, coast, () => {
    peak = Math.max(peak, r.state.rpm);
    slip = Math.min(slip, ...r.state.wheels.map(w => w.slipRatio));
    flagged ||= r.state.limiter;
  });
  return { loss: from - r.speed(), peak, slip, flagged };
}
const auto = lift(false, 22, false), held = lift(true, 22, false), forced = lift(true, 22, true);
assert.ok(held.loss > auto.loss * 1.15, "Firmer engine braking");
assert.ok(forced.peak > powertrain.cutoff + 200 && forced.peak < 8400 && forced.flagged, `Over-rev ${forced.peak}`);
assert.ok(forced.loss > held.loss * 2 && forced.slip < -.08, "Strong braking with slip");
const snowy = lift(true, 22, true, { ...asphalt, surface: "snow", snow: 1 });
assert.ok(snowy.slip > -.8, "Tires don't lock on snow");
console.log({ auto, held, forced, snowy });

// Repeated downshifts stop before an absurd over-rev, and braking to a
// stop in a high gear leaves the engine idling.
{
  const { car, state, run, speed } = rig(40);
  while (car.shift(-1));
  assert.ok(state.gear >= 2);
  run(8, brake);
  assert.ok(Math.abs(speed()) < .05 && state.rpm < 900);
}

// Pedal mapping through the session.
const { survey } = await source("survey");
const { session } = await source("session");
const { meters } = await source("course");
globalThis.fetch = async path => new Response(readFileSync(new URL(path.slice(1), root)));
const data = await survey(new AbortController().signal);
const drive = session({ ...data, mobile: false, wetness: { value: 0 }, collisions: { resolve: () => 0 } });
const along = () => drive.state.vx * Math.sin(drive.state.yaw) - drive.state.vz * Math.cos(drive.state.yaw);
const hold = (seconds, controls, mode) => { for (let t = 0; t < seconds; t += 1 / 60) drive.advance(controls, 1 / 60, mode); };
for (const mode of ["casual", "realism"]) {
  drive.setManual(false);
  drive.place(meters(94.25));
  assert.ok(!drive.shift(1));
  hold(1.5, brake, mode);
  assert.equal(drive.state.gear, -1, "Automatic reverses on S");
  assert.ok(along() < -.5);
}
drive.setManual(true);
drive.place(meters(94.25));
hold(1.5, brake, "realism");
assert.equal(drive.state.gear, 1, "S only brakes in manual");
drive.place(meters(94.25));
assert.ok(drive.shift(-1));
assert.ok(drive.advance(coast, .5, "realism"));
assert.equal(drive.renderState.shiftProgress, 1, "The lever moves while parked");
hold(1.5, gas, "realism");
assert.ok(along() < -2, "W reverses in R");
publishShiftState(drive.state);
assert.equal(getShiftState().gear, -1);
assert.ok(getShiftState().manual && getShiftState().speedMph > 4);
hold(2, brake, "realism");
assert.ok(Math.abs(along()) < .1 && drive.state.gear === -1, "S brakes in R");

// Mode handling and the ?shift=0 switch.
globalThis.matchMedia = () => ({ matches: false });
globalThis.location = { search: "" };
assert.ok(manualFor("realism") && !manualFor("casual") && !manualFor("realism", "auto"));
assert.deepEqual(["Comma", "Period", "ArrowLeft", "ArrowRight", "KeyW"].map(shiftKey), [-1, 1, -1, 1, 0]);
rejectShift(123);
assert.equal(getShiftState().rejectedAt, 123);
assert.deepEqual([getShiftState().redlineRpm, getShiftState().maxRpm], [7000, 8000]);
globalThis.location = { search: "?shift=0" };
assert.ok(!shiftingEnabled() && !manualFor("realism"));
globalThis.location = { search: "" };
globalThis.matchMedia = () => ({ matches: true });
assert.ok(!manualFor("realism"), "Touch devices stay automatic");

// The shift reminder suggests one shift and comes back later.
const { createShiftReminder, reminder: R } = await source("shifting/reminder");
const high = { ...getShiftState(), gear: 2, rpm: 6900, speedMph: 64, manual: true, limiter: false };
const cruise = { ...high, rpm: 4000, speedMph: 38 };
const lug = { ...high, gear: 5, rpm: 1920, speedMph: 10 };
const watch = (r, car, seconds, gas = true) => {
  let hint = r.hint;
  for (let i = 0; i < Math.round(seconds * 10); i++) hint = r.update(car, gas, .1);
  return hint;
};
const until = (r, car, limit) => {
  for (let t = 0; t < limit && !r.hint; t += .1) r.update(car, true, .1);
  return r.hint;
};
const taught = () => { const r = createShiftReminder(); r.shifted(1, high); return r; };
{
  const r = createShiftReminder();
  assert.equal(watch(r, cruise, 10), 0, "No reminder at cruising revs");
  assert.equal(watch(r, { ...high, manual: false }, 10), 0, "No reminder in automatic");
  assert.equal(watch(r, { ...high, gear: 6 }, 10), 0, "No upshift reminder in top gear");
  assert.equal(watch(r, { ...high, gear: -1 }, 10), 0, "No reminder in reverse");
  assert.equal(watch(r, high, 10, false), 0, "No reminder off the gas");
  assert.ok(!watch(r, high, .5) && !watch(r, cruise, 1), "A brief spike is ignored");
  assert.equal(watch(r, high, R.firstDwell - .2), 0, "The reminder waits");
  assert.equal(watch(r, high, .3), 1, "Dwelling near redline suggests an upshift");
  assert.equal(watch(r, cruise, R.minHold - .5, false), 1, "The reminder stays long enough to read");
  assert.equal(watch(r, cruise, 1, false), 0, "The reminder leaves after lifting off");
  assert.equal(watch(r, high, R.cooldown - 1), 0, "An ignored reminder cools down");
  assert.equal(until(r, high, 2 + R.firstDwell), 1, "The reminder comes back");
  assert.equal(watch(r, high, R.maxHold - .5), 1, "The reminder stays while held");
  assert.equal(watch(r, high, 1), 0, "The reminder has a longest stay");
  assert.equal(watch(r, high, R.cooldown * 2 - 1), 0, "Ignoring it again doubles the cooldown");
  assert.equal(until(r, high, 2 + R.firstDwell), 1);
}
{
  const r = taught();
  assert.equal(watch(r, high, R.dwell - .2), 0, "A driver who has shifted gets longer");
  assert.equal(watch(r, high, .3), 1, "The reminder still comes after shifting");
  r.shifted(-1, { ...high, gear: 1 });
  assert.equal(r.hint, 1, "The wrong key leaves the reminder up");
  const third = { ...high, gear: 3 };
  r.shifted(1, third);
  assert.equal(r.hint, 0, "Shifting dismisses the reminder");
  assert.equal(watch(r, third, R.dwell - .2), 0, "The full delay applies again");
  assert.equal(watch(r, third, .3), 1, "Holding redline in another gear brings it back");
  assert.equal(watch(r, high, .1), 0, "A reset clears the reminder");
  assert.equal(watch(r, high, R.dwell + .1), 1);
  r.hide();
  assert.equal(r.hint, 0);
}
{
  const r = taught();
  assert.equal(watch(r, { ...lug, gear: 1 }, 10), 0, "No downshift reminder in first");
  assert.equal(watch(r, lug, 10, false), 0, "No downshift reminder off the gas");
  assert.equal(watch(r, lug, R.lugDwell - .2), 0);
  assert.equal(watch(r, lug, .3), -1, "Lugging suggests a downshift");
  r.shifted(-1, { ...lug, gear: 4 });
  assert.equal(r.hint, -1, "The reminder stays while the gear is still too tall");
  r.shifted(-1, { ...lug, gear: 2 });
  assert.equal(r.hint, 0, "Reaching a low enough gear dismisses it");
}
// The same rules against the real powertrain.
{
  const drive = (gear, seconds) => {
    const { car, state, run } = rig();
    const r = createShiftReminder();
    for (let g = 1; g < gear; g++) {
      car.shift(1);
      publishShiftState(state);
      r.shifted(1, getShiftState());
    }
    let t = 0, at = 0, hint = 0, red = 0;
    run(seconds, gas, () => {
      t += dt;
      publishShiftState(state);
      if (!red && state.rpm >= 6500) red = t;
      const now = r.update(getShiftState(), true, dt);
      if (now && !at) { at = t; hint = now; }
    });
    return { at, hint, red };
  };
  const first = drive(1, 6);
  assert.equal(first.hint, 1);
  assert.ok(Math.abs(first.at - first.red - R.firstDwell) < .1, `First reminder at ${first.at}`);
  assert.equal(drive(2, 7).hint, 0, "Pulling away in second is left alone");
  assert.equal(drive(4, 5).hint, -1, "Pulling away in fourth asks for a downshift");
}
console.log("shifting checks passed");
