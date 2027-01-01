// Run the production driveline on four constant-speed rollers, then on the chassis.
import assert from "node:assert/strict";
import { source } from "./test-source.mjs";

const { createPowertrain, wheelInertia, powertrain, fullLoad } = await source("powertrain");
const { dyno, roadTest, gears, mph } = await source("performance");
const { createVehicle, chassis } = await source("dynamics");
const { stepSeconds: dt } = await source("game");
const { radius } = chassis;
const first = 3.5 * 37 / 9;
const grip = [1, 1, 1, 1];
function rollers(rpm, altitude = 0) {
  const motor = createPowertrain(radius);
  const omega = (rpm * Math.PI) / (first * 30);
  const wheels = grip.map(() => ({ load: 4000, omega }));
  function run(seconds, throttle = 1, traction = grip) {
    let output;
    for (let i = 0; i < Math.round(seconds / dt); i++) {
      output = motor.step(dt, throttle, 0, false, omega * radius, wheels, traction, altitude);
    }
    return output;
  }
  return { motor, run };
}

// Read approximately from the *power* trace. The simulation stores torque.
for (const [rpm, hp] of [[2500, 135], [3000, 237], [3500, 322], [4250, 372], [5250, 413], [6000, 388]]) {
  const { motor, run } = rollers(rpm);
  const output = run(3);
  const crank = output.reduce((a, b) => a + b) / (first * 0.85);
  const result = crank * (Math.PI * rpm / 30) / 745.7;
  assert.ok(Math.abs(motor.rpm - rpm) < 2, "Clutch did not synchronize");
  assert.ok(Math.abs(result - hp) < 4, `Dyno at ${rpm} rpm produced ${result} hp`);
}

// Read the actual axle output back through the gearing. At steady state
// it should agree with the showroom, even between table knots at altitude.
for (const altitude of [1740, 2391]) {
  const curve = dyno(altitude);
  assert.equal(curve.samples[0].rpm, powertrain.idle);
  assert.equal(curve.samples.at(-1).rpm, powertrain.redline);
  for (const rpm of [2500, 3175, curve.torque.rpm, curve.power.rpm, 6000]) {
    const { motor, run } = rollers(rpm, altitude);
    const output = run(5);
    const crank = output.reduce((a, b) => a + b) / (first * powertrain.efficiency);
    const point = fullLoad(rpm, altitude);
    assert.ok(Math.abs(point.torque - crank) < 0.01);
    assert.ok(Math.abs(point.boost - motor.boost) < 0.0001);
    assert.ok(Math.abs(point.hp - crank * rpm * Math.PI / 30 / 745.7) < 0.01);
  }
  for (const delta of [-1, 1]) {
    assert.ok(curve.power.hp >= fullLoad(curve.power.rpm + delta, altitude).hp);
  }
}

const start = roadTest(1740, "realism", 60 * mph);
const summit = roadTest(2391, "realism", 60 * mph);
assert.ok(start.acceleration < start.elapsed && start.terminalSpeed > 60 * mph);
assert.ok(summit.acceleration > start.acceleration && summit.elapsed > start.elapsed);
assert.ok(start.braking > roadTest(1740, "casual", 60 * mph).braking);
assert.ok(roadTest(1740, "realism", 100 / 3.6).acceleration > start.acceleration);
assert.equal(powertrain.shiftTime, powertrain.selectorTime + powertrain.clutchTime);
for (const { gear, speed } of gears.slice(0, -1)) {
  const drive = createPowertrain(radius);
  drive.reset((speed - 0.01) / radius);
  assert.equal(drive.gear, gear);
  drive.reset((speed + 0.01) / radius);
  assert.equal(drive.gear, gear + 1);
}

{
  const { motor, run } = rollers(3500);
  run(0.2);
  const rising = motor.boost;
  const [fl, fr, rl, rr] = run(2);
  assert.ok(rising > 0 && rising < motor.boost * 0.8, "Turbo lag");
  assert.ok(fl > 0 && fl === fr && rl === rr && fl === rl, "Nominal open axle split");
  for (const i of [0, 1, 2, 3]) {
    const split = grip.slice();
    split[i] = 0.02;
    const torques = run(0.1, 1, split);
    assert.equal(torques[i], torques[i ^ 1], "Axle should remain open");
    assert.ok(Math.abs(torques[i ^ 2] / torques[i] - 2) < 0.001, "Torsen 2:1 limit");
    assert.ok(Math.abs(torques[0] + torques[2] - fl - rl) < 1, "Preserve shaft torque");
  }
  const summit = rollers(3500, 2391).run(3)[0];
  assert.ok(summit < fl && summit > 0.85 * fl, "Partial boost compensation");
  assert.ok(run(1, 0).every((t) => t < 0) && motor.boost < 0.01, "Overrun");
  motor.reset();
  assert.deepEqual([motor.gear, motor.rpm, motor.boost], [1, 850, 0]);
  assert.ok(rollers(0).run(2, 0).every((t) => t === 0), "Idle must not creep");
}

// One wheel in the air, three on stationary rollers. Once the free wheel
// reaches constant speed, the opposite axle has no reaction torque to bias.
{
  const motor = createPowertrain(radius);
  const wheels = grip.map((_, i) => ({ load: i === 0 ? 0 : 4000, omega: 0 }));
  for (let t = 0; t < 3; t += dt) {
    const torques = motor.step(dt, 1, 0, false, 0, wheels, grip);
    wheels[0].omega += (torques[0] * dt) / wheelInertia;
    if (t > 2) assert.ok(Math.abs(torques[2]) < 1, "No sustained torque through a lifted wheel");
  }
  assert.ok(wheels[0].omega > 100 && motor.gear === 1);
}

const gas = { throttle: 1, brake: 0, steer: 0, handbrake: false };
const brake = { ...gas, throttle: 0, brake: 1 };

// Compare closed-throttle downshifts under braking and coasting. The
// selector should cross neutral while the clutch is open in either case.
function downshiftSpeeds(pedal) {
  const car = createVehicle(() => ({ height: 0, surface: "asphalt", wetness: 0 }));
  car.reset(0, 0, 0);
  const s = car.state;
  const mph = () => -s.vz / .44704;
  for (let t = 0; mph() < 70 && t < 15; t += dt) car.step(gas, dt);
  assert.equal(s.gear, 3);
  const speeds = [];
  for (let t = 0; t < 40 && (s.gear > 1 || s.shiftProgress < 1); t += dt) {
    const gear = s.gear, progress = s.shiftProgress;
    car.step(pedal, dt);
    if (s.gear !== gear) {
      assert.equal(s.previousGear, gear);
      assert.equal(s.shiftProgress, 0);
      speeds.push(mph());
    } else if (progress < 1) assert.ok(s.shiftProgress > progress);
  }
  assert.equal(speeds.length, 2);
  assert.equal(s.shiftProgress, 1);
  return speeds;
}
const coasting = downshiftSpeeds({ ...brake, brake: 0 });
assert.ok(downshiftSpeeds(brake).every((speed, i) => speed > coasting[i]));

// The 38:11 reverse pair turns the wheels backward while the crank still
// turns forward. Stay in R at the limiter even at first's upshift speed.
{
  const car = createVehicle(() => ({ height: 0, surface: "asphalt", wetness: 0 }));
  car.reset(0, 0, 0);
  for (let t = 0; t < 6; t += dt) car.step(gas, dt, true);
  const { gear, rpm, vz, wheels } = car.state;
  assert.ok(gear === -1 && vz > 15.5 && rpm > 7000 && rpm < 7100);
  const meanOmega = wheels.reduce((sum, w) => sum + w.omega, 0) / 4;
  assert.ok(Math.abs(rpm + meanOmega * (38 / 11) * (37 / 9) * (30 / Math.PI)) < 2);
}

for (const surface of ["asphalt", "snow"]) {
  const car = createVehicle(() => ({ height: 2000, surface, wetness: 0 }));
  car.reset(0, 0, 0);
  const { state } = car;
  const shifts = [];
  let peak = 0;
  for (let t = 0; t < 20; t += dt) {
    const prior = state.gear;
    car.step(gas, dt);
    peak = Math.max(peak, state.rpm);
    if (state.gear !== prior) {
      assert.equal(state.gear, prior + 1, "No hunting on a level pull");
      shifts.push(-state.vz);
      if (state.gear === (surface === "snow" ? 3 : 6)) break;
    }
  }
  assert.ok(peak < 7300 && shifts[0] > 14, "Overrev or premature shift on wheelspin");
  if (surface === "snow") {
    assert.equal(shifts.length, 2, "Must leave limiter on slippery surface");
    assert.ok(peak > 7000, "Allow wheelspin into the limiter on snow");
  } else {
    assert.equal(shifts.length, 5);
    for (let t = 0; t < 10; t += dt) car.step(brake, dt);
    assert.equal(state.gear, 1);
    assert.ok(Math.abs(state.vz) < 0.05 && state.rpm < 900, "Stop and declutch");
  }
  console.log(`${surface} upshifts in mph`, shifts.map((s) => Math.round(s / 0.44704)));
}
