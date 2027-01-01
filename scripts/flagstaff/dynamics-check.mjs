// Drive the production solver through its pedals and steering. No GPU or server required.
import assert from "node:assert/strict";
import { source } from "./test-source.mjs";

const { createVehicle, chassis } = await source("dynamics");
const { stepSeconds: dt } = await source("game");
const { mass, height, frontFraction, wheelbase, trackFront, trackRear } = chassis;
const weight = mass * 9.81;
const asphalt = { height: 0, surface: "asphalt", wetness: 0 };
const gravel = { ...asphalt, surface: "gravel" };
const snow = { ...asphalt, surface: "snow", snow: 1 };
const neutral = { throttle: 0, brake: 0, steer: 0, handbrake: false };
const gas = { ...neutral, throttle: 1 };
const brake = { ...neutral, brake: 1 };
const handbrake = { ...neutral, handbrake: true };
const speed = (state) => Math.hypot(state.vx, state.vz);
const frontLoad = ({ wheels }) => wheels[0].load + wheels[1].load;
function near(actual, target, tolerance, label) {
  assert.ok(Math.abs(actual - target) <= tolerance, `${label} — got ${actual}, expected ${target} ± ${tolerance}`);
}
function log(label, state) {
  console.log(`${label}, ${speed(state).toFixed(2)} m/s, yaw rate ${state.yawRate.toFixed(3)} rad/s`);
  console.table(state.wheels.map(({ load, fx, fy, slipRatio, slipAngle }, i) => ({
    wheel: ["FL", "FR", "RL", "RR"][i],
    load: Math.round(load),
    fx: Math.round(fx),
    fy: Math.round(fy),
    slipRatio: +slipRatio.toFixed(3),
    slipAngle: +slipAngle.toFixed(3),
  })));
}
function rig(ground = () => asphalt, mode = "realism") {
  const car = createVehicle(ground);
  car.reset(0, 0, 0);
  const { state } = car;
  function run(seconds, controls, until = () => false) {
    for (let i = 1; i <= Math.round(seconds / dt); i++) {
      car.step(controls, dt, false, mode);
      for (const w of state.wheels) {
        assert.ok(w.load >= 0 && Number.isFinite(w.omega + w.travel + w.slipRatio + w.slipAngle));
        assert.ok(Math.hypot(w.fx, w.fy) <= 1.3 * w.load + 1, "Combined force exceeds contact grip");
      }
      if (until(state)) return i * dt;
    }
  }
  function launch(target) {
    const time = run(12, gas, (s) => speed(s) >= target);
    assert.ok(time, `Failed to accelerate to ${target} m/s`);
    return time;
  }
  return { state, run, launch, reset: car.reset };
}

// Static load distribution, followed by a full launch through two upshifts.
{
  const { run, state } = rig();
  run(2, neutral);
  near(speed(state), 0, 0.001, "Creep");
  for (const [i, w] of state.wheels.entries()) {
    near(w.load, weight * (i < 2 ? frontFraction : 1 - frontFraction) / 2, 15, "Corner weight");
    near(w.travel, 0, 0.002, "Static ride height");
  }
  let gear = state.gear, rearTransfer = 0, peakBoost = 0;
  let shiftSpeed = 0, shiftLoad = 0, shiftRecovery = 0;
  const sixty = run(8, gas, (s) => {
    if (s.gear !== gear) {
      assert.equal(s.gear, gear + 1, "Successive upshifts at full throttle");
      if (s.gear === 2) {
        shiftSpeed = speed(s);
        shiftLoad = frontLoad(s);
      }
    }
    if (s.gear === 2 && speed(s) < shiftSpeed + 1) {
      shiftRecovery = Math.max(shiftRecovery, frontLoad(s) - shiftLoad);
    }
    gear = s.gear;
    rearTransfer = Math.max(rearTransfer, weight * frontFraction - frontLoad(s));
    peakBoost = Math.max(peakBoost, s.boost);
    return speed(s) >= 60 * 0.44704;
  });
  assert.ok(sixty > 2.5 && sixty < 6.5, `Unexpected 0–60 mph time ${sixty} s`);
  assert.ok(peakBoost > 0 && rearTransfer > 0.05 * weight);
  assert.ok(shiftSpeed > 12 && shiftSpeed < 17, "Hold first through the power band");
  assert.ok(shiftRecovery > 0.04 * weight, "Front axle gains load during torque interruption");
  assert.ok(run(5, gas, (s) => s.gear === 3), "Shift into third");
  near(state.x, 0, 0.02, "Straight launch lateral drift");
  console.log(`0–60 mph ${sixty.toFixed(2)} s, first upshift ${shiftSpeed.toFixed(1)} m/s`);
}

// Enter at 30 mph and hold a little gas through the first second.
// Check both mid-stick and full-key response against the initial heading.
for (const [mode, partial, full] of [["realism", 3.17, 3.21], ["casual", 2.79, 4.00]]) {
  for (const steer of [.75, 1]) {
    const car = createVehicle(() => asphalt);
    car.reset(0, 0, 0);
    const { state } = car;
    for (let i = 0; i < 6 / dt && speed(state) < 30 * .44704; i++) car.step(gas, dt, false, mode);
    near(speed(state) / .44704, 30, .1, "Turn entry speed");
    for (let i = 0; i < 1 / dt; i++) car.step({ ...gas, throttle: .35, steer }, dt, false, mode);
    near(state.x, steer === 1 ? full : partial, .15, mode + " turn-in at 30 mph");
    near(speed(state) / .44704, 30, 2, "Carry speed through turn-in");
  }
}

// Hold speed and corner radius constant so a quicker key ramp or a change
// to the slider mapping cannot masquerade as less understeer.
for (const direction of [-1, 1]) {
  const { reset, run, state } = rig();
  const target = 45 * .44704;
  reset(0, 0, 0, target);
  const targetG = .8;
  let pedal = .30, rack = .40;
  for (let i = 0; i < 12 / dt; i++) {
    const v = speed(state);
    const error = target - v;
    const g = direction * v * state.yawRate / 9.81;
    pedal += .5 * error * dt;
    rack += .8 * (targetG - g) * dt;
    if (i >= 11 / dt) {
      near(v, target, .01, "Steady 45 mph");
      near(g, targetG, .001, "Steady 0.8 g");
    }
    run(dt, { ...neutral, analogSteer: true, steer: direction * rack, throttle: pedal + .45 * error });
  }
  const [left, right] = state.wheels.map(w => Math.tan(w.steer));
  const angle = direction * Math.atan(2 * left * right / (left + right));
  const geometric = Math.atan(wheelbase * direction * state.yawRate / speed(state));
  const excess = (angle - geometric) * 180 / Math.PI;
  near(excess, .59, .08, "Mild understeer at 0.8 g");
  console.log("45 mph at 0.8 g,", excess.toFixed(3), "degrees beyond geometric steering");
}

// A hard lift and steering reversal can unload the rear axle. Check that
// the car actually changes direction and settles after releasing the key.
function reversal(patch, { rollingMph, maxSlip = .21, settleSeconds = 1.5 } = {}) {
  let tick = 0;
  const { launch, reset, run, state } = rig(() => tick >= .6 / dt && tick < 1 / dt ? patch : asphalt);
  if (rollingMph) reset(0, 0, 0, rollingMph * .44704);
  else launch(45 * .44704);
  const surface = patch.wetness ? "wet asphalt" : patch.surface;
  let slip = 0, reversed = false;
  for (; tick < (2 + settleSeconds) / dt; tick++) {
    const steer = tick < 1 / dt ? 1 : tick < 2 / dt ? -1 : 0;
    run(dt, { ...neutral, steer });
    const side = state.vx * Math.cos(state.yaw) + state.vz * Math.sin(state.yaw);
    slip = Math.max(slip, Math.abs(Math.asin(side / speed(state))));
    if (tick < 1.5 / dt && state.yawRate < -.05) reversed = true;
  }
  assert.ok(reversed && slip < maxSlip, "Catch the slide on " + surface);
  near(state.yawRate, 0, .05, "Settle after release on " + surface);
}
for (const patch of [asphalt, gravel, snow]) reversal(patch);
reversal({ ...asphalt, wetness: 1 }, { rollingMph: 50, maxSlip: .22, settleSeconds: 2 });

// Period S4 road tests used a 300 ft diameter skidpad. Let the chassis
// settle at fixed inputs near the limit, then check front-first saturation.
for (const direction of [-1, 1]) {
  const { run, launch, state } = rig();
  launch(20);
  run(24, { ...neutral, throttle: .40, steer: direction * .88 });
  const yaw = direction * state.yawRate;
  const radius = speed(state) / yaw;
  const g = speed(state) * yaw / 9.81;
  near(radius, 45.72, 1, "S4 skidpad radius");
  near(g, .91, .035, "Dry performance tire lateral acceleration");
  const slips = state.wheels.map(w => Math.abs(w.slipAngle));
  assert.ok(Math.min(...slips.slice(0, 2)) > Math.max(...slips.slice(2)), "S4 understeer at the limit");
  console.log("S4 skidpad", radius.toFixed(2), "m radius,", g.toFixed(3), "g");
}

// Hold the entry speed equal, changing only the road under the contact patches.
function stop(road, label) {
  let braking = false;
  const { launch, state, run } = rig((x) => braking ? road(x) : asphalt);
  launch(20);
  braking = true;
  const start = state.z;
  // Allow the pitch transient to settle before checking the steady-state moment.
  run(1.3, brake);
  log(label, state);
  if (label === "Dry braking") {
    const deceleration = state.wheels.reduce((sum, w) => sum - w.fx, 0) / mass;
    const transfer = mass * deceleration * height / wheelbase;
    near(frontLoad(state) - weight * frontFraction, transfer, 0.2 * transfer, "Brake load transfer");
    assert.ok(state.pitch < 0 && state.braking);
  }
  assert.ok(run(15, brake, (s) => speed(s) < 0.08), "Brake to a stop");
  const distance = start - state.z;
  run(1.5, brake, (s) => {
    near(start - s.z, distance, 0.08, "Rebound after stopping");
  });
  near(speed(state), 0, 0.05, "Brake hold");
  return distance;
}
const dryStop = stop(() => asphalt, "Dry braking");
const wetStop = stop(() => ({ ...asphalt, wetness: 1 }), "Wet braking");
const gravelStop = stop(() => gravel, "Gravel braking");
const snowStop = stop(() => snow, "Snow braking");
console.log("Stopping distances from 20 m/s (m)", { dryStop, wetStop, gravelStop, snowStop });
assert.ok(dryStop > 16 && dryStop < 30);
assert.ok(dryStop < wetStop && dryStop < gravelStop && gravelStop < snowStop);
near(gravelStop, 26.25, 1, "Gravel stopping distance");
near(snowStop, 30.48, 1, "Snow stopping distance");

// More braking force on the left yaws left. Loose material on the right
// also has a steering effect on coast, but pulls *towards* that shoulder.
for (const braking of [true, false]) {
  let split = false;
  const { launch, run, state } = rig((x) => split && x > 0 ? (braking ? snow : gravel) : asphalt);
  launch(15);
  split = true;
  run(0.4, braking ? brake : neutral);
  log(braking ? "Split grip braking" : "Gravel shoulder", state);
  if (braking) assert.ok(state.yawRate < -0.02);
  else near(state.yawRate, .008, .002, "Gentle pull toward gravel");
}

// Step steer in each direction, then run a complete skidpad lap at steady
// pedal and rack positions. Check the roll moment against centripetal force.
for (const direction of [-1, 1]) {
  const { run, launch, state } = rig();
  launch(13);
  const turn = { ...neutral, steer: direction * 0.25, throttle: 0.24 };
  run(0.25, turn);
  assert.ok(direction * state.yawRate > 0);
  run(4, turn);
  const { x, z, yaw } = state;
  const radius = speed(state) / Math.abs(state.yawRate);
  const lap = run(30, turn, (s) => {
    near(speed(s) / Math.abs(s.yawRate), radius, radius * 0.05, "Maintain turn radius");
    return direction * (s.yaw - yaw) >= 2 * Math.PI;
  });
  assert.ok(lap && Math.hypot(state.x - x, state.z - z) < 2, "Complete skidpad lap");
  if (direction === 1) log("Skidpad", state);
  const [fl, fr, rl, rr] = state.wheels;
  const moment = ((fl.load - fr.load) * trackFront + (rl.load - rr.load) * trackRear) / 2;
  const expected = mass * speed(state) * state.yawRate * height;
  near(moment, expected, Math.abs(expected) * 0.25, "Lateral load transfer");
  assert.ok(direction * state.roll < 0);
  assert.ok(fr.steer > fl.steer, "Inside front steers more");
  run(0.4, { ...handbrake, steer: turn.steer });
  assert.ok(Math.abs(rl.omega) < 1 && Math.abs(rr.omega) < 1, "Handbrake locks rear wheels");
  assert.ok(fl.omega > 4 && fr.omega > 4, "Front wheels continue rolling");
}

// A brief pull builds braking force. Holding the lever through a service
// brake application locks only the rear wheels, even with ABS active.
for (const mode of ["realism", "casual"]) {
  const { run, state, reset } = rig(() => asphalt, mode);
  reset(0, 0, 0, 20);
  run(.04, handbrake);
  const [fl, fr, rl, rr] = state.wheels;
  for (const w of [rl, rr]) assert.ok(w.slipRatio < -.015 && w.slipRatio > -.12, "Cable take-up");
  run(.25, { ...brake, handbrake: true });
  assert.ok(fl.slipRatio > -.2 && fr.slipRatio > -.2, "Front ABS");
  assert.ok(rl.omega === 0 && rr.omega === 0, "Mechanical rear lock");
  near(state.yawRate, 0, .001, "Straight pull");
  reset(0, 0, 0, 20);
  run(dt, neutral);
  assert.ok(Math.max(Math.abs(rl.slipRatio), Math.abs(rr.slipRatio)) < .01, "Reset releases cable");
}

// Replay the same turn and countersteer with and without a 250 ms pull.
// Measure the angle between the body and its direction of travel.
function slide(mode, wetness, steer, analogSteer, pull) {
  const road = { ...asphalt, wetness };
  const { run, state, reset } = rig(() => road, mode);
  reset(0, 0, 0, 20);
  const turn = { ...neutral, steer, analogSteer };
  run(.35, { ...turn, throttle: .15 });
  run(.25, { ...turn, handbrake: pull });
  const [fl, fr, rl, rr] = state.wheels;
  if (pull) {
    assert.ok(rl.slipRatio < -.95 && rr.slipRatio < -.95, "Rear breakaway");
    assert.ok(fl.slipRatio > -.1 && fr.slipRatio > -.1, "Rolling fronts");
  }
  let peak = 0;
  function measure({ vx, vz, yaw }) {
    const forward = vx * Math.sin(yaw) - vz * Math.cos(yaw);
    const side = vx * Math.cos(yaw) + vz * Math.sin(yaw);
    peak = Math.max(peak, -steer * Math.atan2(side, forward));
  }
  run(.35, { ...turn, steer: -steer, throttle: .2 }, measure);
  run(2, { ...neutral, throttle: .15, analogSteer }, measure);
  near(state.yawRate, 0, .03, "Recover after countersteering");
  for (const w of state.wheels) {
    near(w.slipAngle, 0, .02, "Recover lateral grip");
    near(w.slipRatio, 0, .05, "Resume rolling");
  }
  assert.ok(speed(state) > 8, "Recover while moving");
  return peak;
}
for (const mode of ["realism", "casual"]) {
  for (const wet of [0, 1]) for (const steer of [-1, 1]) for (const analog of [false, true]) {
    const normal = slide(mode, wet, steer, analog, false);
    const drift = slide(mode, wet, steer, analog, true);
    assert.ok(drift > normal + .15 && drift < .8, "Controlled tail slide");
  }
}

// Alternate A/D near the chassis roll frequency. Preserve the steering
// response while limiting how far and how quickly the body rocks.
function slalom(mode, target) {
  const car = createVehicle(() => asphalt);
  car.reset(0, 0, 0);
  const { state } = car;
  state.vz = -target;
  for (const wheel of state.wheels) wheel.omega = target / chassis.radius;
  let roll = 0, rollRate = 0, left = 0, right = 0;
  for (let i = 0; i < 4 / dt; i++) {
    const t = i * dt;
    const steer = t < .5 || t >= 2.5 ? 0 : Math.floor(t * 4) % 2 ? -1 : 1;
    const throttle = Math.max(0, Math.min(1, .7 * (target - speed(state))));
    car.step({ ...neutral, steer, throttle }, dt, false, mode);
    roll = Math.max(roll, Math.abs(state.roll));
    rollRate = Math.max(rollRate, Math.abs(state.rollRate));
    left = Math.min(left, state.yawRate);
    right = Math.max(right, state.yawRate);
    if (t > .5 && t < 2.5) near(speed(state), target, .6, "Hold entry speed");
  }
  assert.ok(left < -.02 * target && right > .02 * target, "Respond in both directions");
  assert.ok(roll < .022 && rollRate < .32, "Limit roll on rapid steering reversals");
  assert.ok(Math.abs(state.roll) < .001 && Math.abs(state.yawRate) < .005, "Settle after release");
  console.log(mode, Math.round(target / .44704), "mph peak slalom roll", (roll * 180 / Math.PI).toFixed(2), "degrees");
}
for (const mode of ["realism", "casual"]) {
  slalom(mode, 10 * .44704);
  slalom(mode, 6);
}

// A single track bump reaches the front-left tire before the rear axle.
{
  let bump = -Infinity;
  const { launch, run, state } = rig((x, z) =>
    x < 0 && z < bump && z > bump - 0.6 ? { ...asphalt, height: 0.03 } : asphalt,
  );
  launch(10);
  bump = state.z - wheelbase * (1 - frontFraction) + 0.03;
  run(0.025, neutral);
  const [fl, fr] = state.wheels;
  assert.ok(fl.travel > fr.travel + 0.01 && fl.load > fr.load, "Independent compression");
  run(2, neutral);
  near(fl.travel, fr.travel, 0.002, "Damped rebound");
}

// A sharp curb exhausts the front travel. At full lock the inside tire
// shoulder reaches its arch first. The opposite turn mirrors the limit.
for (const steer of [-1, 0, 1]) {
  let height = 0;
  const { run } = rig((x, z) => z < 0 ? { ...asphalt, height } : asphalt);
  const input = { ...brake, steer };
  run(0.56, input);
  height = 0.10;
  const peaks = [0, 0];
  run(0.05, input, ({ wheels }) => {
    for (let i = 0; i < 2; i++) peaks[i] = Math.max(peaks[i], wheels[i].travel);
  });
  for (let i = 0; i < 2; i++) {
    const inside = i === (steer < 0 ? 0 : 1);
    near(peaks[i], steer === 0 ? 0.065 : inside ? 0.0495 : 0.0513, 0.0005, "Front arch clearance");
  }
}

// Positive road gradient along the car's forward direction. Releasing the
// brakes on this grade should make the car roll back under its own weight.
{
  const { run, state } = rig((x, z) => ({ ...asphalt, height: -0.12 * z, slopeZ: -0.12 }));
  run(1.5, brake);
  near(state.pitch, Math.atan(0.12), 0.04, "Grade alignment");
  near(state.z, 0, 0.1, "Brake hold on grade");
  run(1.5, neutral);
  assert.ok(state.z > 0.45, "No automatic hill hold");
}

// A locked wheel can sustain lateral force at rest, up to the snow's grip
// limit. On a steeper cross slope the whole car must slide downhill.
for (const slopeX of [-0.2, -0.5, -0.9]) {
  const { run, state } = rig((x) => ({ ...snow, height: slopeX * x, slopeX }));
  run(2, brake);
  if (Math.abs(slopeX) <= 0.5) {
    near(speed(state), 0, 0.01, "No lateral drift on packed snow");
    near(state.x, 0, 0.08, "Small elastic displacement before settling");
  } else {
    assert.ok(state.vx > 0.5 && state.x > 0.5, "Slide when grade exceeds grip");
  }
}
