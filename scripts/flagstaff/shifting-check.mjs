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
assert.deepEqual(["Comma", "Period", "KeyW"].map(shiftKey), [-1, 1, 0]);
rejectShift(123);
assert.equal(getShiftState().rejectedAt, 123);
assert.deepEqual([getShiftState().redlineRpm, getShiftState().maxRpm], [7000, 8000]);
globalThis.location = { search: "?shift=0" };
assert.ok(!shiftingEnabled() && !manualFor("realism"));
globalThis.location = { search: "" };
globalThis.matchMedia = () => ({ matches: true });
assert.ok(!manualFor("realism"), "Touch devices stay automatic");

// The shift reminder shows once, after dwelling near redline.
const { createShiftReminder, reminderHold } = await source("shifting/reminder");
const high = { ...getShiftState(), gear: 1, rpm: 6900, manual: true, limiter: false };
const low = { ...high, rpm: 3000 };
const watch = (reminder, car, seconds) => {
  let shown = false;
  for (let i = 0; i < Math.round(seconds * 10); i++) shown = reminder.update(car, .1);
  return shown;
};
const reminder = createShiftReminder();
assert.ok(!watch(reminder, low, 10), "No reminder at low revs");
assert.ok(!watch(reminder, { ...high, manual: false }, 10), "No reminder in automatic");
assert.ok(!watch(reminder, high, .4) && !watch(reminder, low, 1), "A brief spike is ignored");
assert.ok(watch(reminder, high, 1), "Dwelling near redline shows the reminder");
assert.ok(watch(reminder, low, reminderHold - .5), "The reminder holds");
assert.ok(!watch(reminder, high, 1), "The reminder leaves after five seconds");
assert.ok(!watch(reminder, high, 30), "The reminder shows once");
const taught = createShiftReminder();
taught.shifted();
assert.ok(!watch(taught, high, 10), "No reminder after a shift");
const learned = createShiftReminder();
assert.ok(watch(learned, high, 1));
learned.shifted();
assert.ok(!learned.visible, "Shifting dismisses the reminder");
console.log("shifting checks passed");
