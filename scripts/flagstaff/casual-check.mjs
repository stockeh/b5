// Replay keyboard and slider inputs through the shared Flagstaff session.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { root, source } from "./test-source.mjs";

const { survey } = await source("survey");
const { session } = await source("session");
const { hubLayout } = await source("contact-light");
const { stepSeconds: dt } = await source("game");
const { meters, start } = await source("course");
globalThis.fetch = async path => new Response(readFileSync(new URL(path.slice(1), root)));
const data = await survey(new AbortController().signal);

const coast = { throttle: 0, brake: 0, steer: 0, handbrake: false };
const gas = { ...coast, throttle: 1 };
const speed = s => Math.hypot(s.vx, s.vz);

for (const mobile of [false, true]) {
  const wet = { value: 0 };
  const world = { ...data, mobile, wetness: wet, collisions: { resolve() {} } };
  const drive = session(world);
  const { state } = drive;
  const label = mobile ? "Mobile" : "Desktop";

  // Check the original keyboard curve on both road meshes. Measure
  // perpendicular to the initial heading, independent of road curvature.
  function launchOffset(steer) {
    drive.place(meters(94.25));
    const { x, z, yaw } = state;
    let distance = 0;
    for (let i = 0; i < 1200 && distance < 18; ++i) {
      drive.advance({ ...gas, steer }, dt, "casual");
      distance += dt * speed(state);
    }
    assert.ok(distance >= 18);
    return (state.x - x) * Math.cos(yaw) + (state.z - z) * Math.sin(yaw);
  }
  for (const sign of [-1, 1]) {
    const offsets = [.062, .10, .14, .18].map(request => sign * launchOffset(sign * request));
    assert.ok(offsets[0] > .1 && offsets[0] < .25 && offsets[3] < .85, "Gentle launch corrections");
    assert.ok(offsets.slice(1).every((value, i) => value > offsets[i]), "Progressive partial lock");
    if (sign > 0) console.log(label, "18 m launch offsets", offsets.map(m => m.toFixed(2)));
  }

  // Replay seven seconds of fixed inputs at 60 Hz, lifting off the gas
  // on entry to the bend. Each record is [first frame, end frame, steering].
  const replay = mobile
    ? [[137, 191, -.12], [191, 235, -.14], [235, 291, -.18], [291, 332, -.12], [332, 379, -.04]]
    : [[135, 152, -1], [179, 193, -1], [215, 234, -1], [261, 279, -1], [314, 327, -1]];
  drive.place(start);
  for (let i = 0; i < 420; i++) {
    const command = replay.find(([first, end]) => i >= first && i < end)?.[2] ?? 0;
    const steer = mobile && command ? command + .03 * Math.sin(i * .6) : command;
    drive.advance({ ...coast, throttle: i < 222 ? 1 : 0, steer, analogSteer: mobile }, 1 / 60, "casual");
    const point = data.nearest(state.x, state.z);
    assert.ok(Math.abs(point.lateral - 1.61) < 0.8, "Stay within the lane on the first bend");
  }
  assert.ok(drive.station - start > 65 && state.gear === 2, "Exit the bend in second gear");
  drive.place(start);
  drive.advance(gas, 4.2, "casual");
  assert.ok(data.nearest(state.x, state.z).lateral > 2.8, "No automatic road following");

  // The tight right at 1.10%. Half slider on approach, then near full
  // travel throughout the long turn. No position or speed feedback.
  drive.place(meters(.61));
  let apex = 0, min = Infinity, max = 0, roll = 0;
  for (let i = 0; i < 480 && drive.percent < 1.6; i++) {
    const right = mobile ? .95 : 1;
    const approach = mobile ? .5 : 1;
    const steer = i >= 248 && i < 410 ? right : i >= 155 && i < 173 ? approach : 0;
    const throttle = Number(i < 294 || i >= 334);
    drive.advance({ ...gas, steer, throttle, analogSteer: mobile }, 1 / 60, "casual");
    const mph = speed(state) / .44704;
    if (drive.percent >= 1.1 && !apex) apex = mph;
    if (drive.percent >= 1 && drive.percent < 1.38) {
      min = Math.min(min, mph);
      max = Math.max(max, mph);
    }
    roll = Math.max(roll, Math.abs(state.roll));
    assert.ok(state.wheels.every(w => w.surface === "asphalt"), "Keep all wheels on pavement");
    if (i === 277) assert.ok(state.yawRate > .65, "Respond within the first half second");
    if (i === 425) assert.ok(Math.abs(state.yawRate) < .1, "Unwind on exit");
  }
  assert.ok(drive.percent >= 1.6 && apex >= 50 && min > 46 && max < 56, "Carry speed through the right");
  assert.ok(roll < .11, "No excessive roll");
  console.log(`${label} at 1.10%, ${apex.toFixed(2)} mph, bend ${min.toFixed(1)}–${max.toFixed(1)} mph, peak roll ${(roll * 180 / Math.PI).toFixed(1)}°`);

  // Replay the sweeping left under fixed inputs. The previous Realism
  // tune ran out to the edge stripe, 2.60 m from the road centerline.
  drive.place(2826, 45 * .44704);
  for (let i = 0; i < 210; i++) {
    const steer = i < 24 ? 0 : -.45;
    drive.advance({ ...coast, throttle: .35, steer, analogSteer: true }, 1 / 60, "realism");
    const { lateral } = data.nearest(state.x, state.z);
    assert.ok(Math.abs(lateral - 1.61) < .6, "Hold the right lane through the 45 mph left");
  }
  assert.ok(Math.abs(speed(state) / .44704 - 44) < .5, "Carry speed through the left");
  console.log(label, "Realism left, meters from centerline", data.nearest(state.x, state.z).lateral.toFixed(2));

  // A quick steering correction on the descent. With one full step per
  // frame the displayed pose corresponds to the previous solver state.
  for (const mode of ["realism", "casual"]) {
    drive.place(meters(94.25), 20);
    let last = state.roll, lastShown = last;
    let peak = 0, shown = 0, rate = 0, shownRate = 0;
    for (let i = 0; i < 1 / dt; i++) {
      const { roll, yaw, pitch } = state;
      const travel = state.wheels.map(w => w.travel);
      drive.advance({ ...coast, steer: i * dt < .22 ? -1 : 0, analogSteer: mobile }, dt, mode);
      const pose = drive.renderState;
      assert.equal(pose.yaw, yaw);
      assert.equal(pose.pitch, pitch);
      if (i === 0) assert.equal(pose.roll, roll, "Discard previous bank on seek");
      for (const [j, wheel] of pose.wheels.entries()) {
        const left = (j % 2 ? -1 : 1) * (j < 2 ? hubLayout.leftFront : hubLayout.leftRear);
        const height = (r, y) => left * Math.sin(r) + y * Math.cos(r);
        assert.ok(Math.abs(height(roll, travel[j]) - height(pose.roll, wheel.travel)) < .0002,
          "Keep tread height within 0.2 mm while the body rolls");
      }
      peak = Math.max(peak, Math.abs(roll));
      shown = Math.max(shown, Math.abs(pose.roll));
      rate = Math.max(rate, Math.abs(roll - last) / dt);
      shownRate = Math.max(shownRate, Math.abs(pose.roll - lastShown) / dt);
      last = roll;
      lastShown = pose.roll;
    }
    assert.ok(shown > .45 * peak && shown < .8 * peak, "Retain some lean in the turn");
    assert.ok(shownRate < .75 * rate, "Dampen rapid body movement");
  }

  // Start each comparison with the very same tire, suspension, engine and
  // chassis state. Only switch to the requested mode at maneuver entry.
  function maneuver(mode, input, duration) {
    drive.place(meters(94.25));
    const target = 20;
    for (let t = 0; t < 6 && speed(state) < target; t += dt) drive.advance(gas, dt);
    assert.ok(speed(state) >= target, "Reach the prescribed entry speed");
    const { x, z, yaw } = state;
    const release = { ...coast, analogSteer: input.analogSteer };
    let peakYaw = 0;
    for (let step = 0; step < 240; step++) {
      drive.advance(step < Math.round(duration / dt) ? input : release, dt, mode);
      peakYaw = Math.max(peakYaw, Math.abs(state.yawRate));
    }
    const lateral = (state.x - x) * Math.cos(yaw) + (state.z - z) * Math.sin(yaw);
    return { lateral, peakYaw, state: structuredClone(state) };
  }

  // Preserve the pre-slider baselines on both road meshes.
  const input = mobile
    ? { ...coast, throttle: 0.75, steer: -0.4 }
    : { ...coast, steer: -1 };
  const duration = mobile ? 0.65 : 0.22;
  const real = maneuver("realism", input, duration);
  const casual = maneuver("casual", input, duration);
  assert.deepEqual(maneuver(undefined, input, duration), real, "Default stays Realism after reset");
  assert.ok(casual.lateral < -.5 && Math.abs(casual.lateral) < .55 * Math.abs(real.lateral));
  assert.ok(casual.peakYaw < 0.8 * real.peakYaw, "Reduce abrupt steering at speed");
  console.log(`${label}, lateral travel after 1 s, Casual ${Math.abs(casual.lateral).toFixed(2)} m, Realism ${Math.abs(real.lateral).toFixed(2)} m`);

  if (mobile) {
    for (const mode of ["realism", "casual"]) {
      const offsets = [.1, .25, .5].map(steer =>
        maneuver(mode, { ...coast, analogSteer: true, steer }, .65).lateral);
      assert.ok(offsets[0] > .35 && offsets[0] < .85, mode + " small slider correction");
      assert.ok(offsets[1] > 1 && offsets[1] < 1.9, mode + " quarter travel");
      assert.ok(offsets[2] > offsets[1] + .6 && offsets[2] < 3, mode + " half travel");
      console.log(mode, "slider travel after 1 s (m)", offsets.map(x => x.toFixed(2)));
    }
  }

  // Straight-line acceleration, coasting and handbrake should still match
  // exactly. Service brake behavior is tested separately in brakes-check.
  const other = session(world);
  for (const [station, wetness] of [[meters(94.25), 0], [meters(94.25), 1], [8180, 0], [6422, 0]]) {
    wet.value = wetness;
    drive.place(station);
    other.place(station);
    for (const [frames, controls] of [
      [60, { ...gas, throttle: 0.65 }], [150, gas], [30, coast], [24, { ...coast, handbrake: true }],
    ]) {
      for (let i = 0; i < frames; ++i) {
        drive.advance(controls, 1 / 60, "realism");
        other.advance(controls, 1 / 60, "casual");
        assert.deepEqual(other.state, state, label + " pedal response at " + station);
      }
    }
  }
}

const { createVehicle } = await source("dynamics");

// Recover the center steering angle from the two front tires as the
// cockpit does. A quarter slide should give a quarter of parking lock.
for (const mode of ["realism", "casual"]) {
  const car = createVehicle(() => ({ height: 0, surface: "asphalt", wetness: 0 }));
  car.reset(0, 0, 0);
  function slide(steer, ticks) {
    const input = { ...coast, steer, analogSteer: true };
    for (let i = 0; i < ticks; i++) car.step(input, dt, false, mode);
    const [left, right] = car.state.wheels.map(w => Math.tan(w.steer));
    return left + right ? Math.atan(2 * left * right / (left + right)) : 0;
  }
  for (const sign of [-1, 1]) {
    const lock = slide(sign, 80);
    assert.ok(sign * lock > .5);
    assert.equal(slide(0, 32), 0, "Release from full lock within 133 ms");
    for (const amount of [.1, .25, .5, .75]) {
      const angle = slide(sign * amount, 20);
      assert.ok(Math.abs(angle / lock - amount) < .001, mode + " proportional parking angle");
    }
    assert.equal(slide(0, 32), 0);
  }
}

// Check that both modes also reach the same mechanical stops with keys.
for (const steer of [-1, 1]) {
  const car = createVehicle(() => ({ height: 0, surface: "asphalt", wetness: 0 }));
  function lock(mode) {
    car.reset(0, 0, 0);
    for (let i = 0; i < 156; i++) car.step({ ...coast, steer }, dt, false, mode);
    return car.state.wheels.slice(0, 2).map(w => w.steer);
  }
  const angles = lock("realism");
  assert.ok(angles.every(a => a * steer > .45));
  assert.deepEqual(lock("casual"), angles);
}

// Repeatable step steer on level ground. Enter each surface at 20 m/s,
// hold right a second, reverse for a second, release for a second.
// Measure actual chassis rotation, not just the rack or a UI value.
function countersteer(surface, analogSteer) {
  let entered = false;
  const asphalt = { height: 0, surface: "asphalt", wetness: 0 };
  const snow = { ...asphalt, surface: "snow" };
  const test = surface === "wet" ? { ...asphalt, wetness: 1 } : { ...asphalt, surface };
  const car = createVehicle((x) => !entered ? asphalt :
    surface === "split" ? (x > 0 ? snow : asphalt) : test);
  car.reset(0, 0, 0);
  const { state } = car;
  for (let i = 0; i < 2400 && speed(state) < 20; i++) car.step(gas, dt, false, "casual");
  assert.ok(speed(state) >= 20);
  entered = true;
  let delay = Infinity, slip = 0;
  for (let i = 1; i <= 720; i++) {
    car.step({ ...coast, steer: i <= 240 ? 1 : i <= 480 ? -1 : 0, analogSteer }, dt, false, "casual");
    if (i === 240) assert.ok(state.x > (surface === "asphalt" ? 2.2 : .5), "Keep turn-in on " + surface);
    if (i > 240 && state.yawRate <= 0) delay = Math.min(delay, (i - 240) * dt);
    const lateral = state.vx * Math.cos(state.yaw) + state.vz * Math.sin(state.yaw);
    slip = Math.max(slip, Math.abs(Math.asin(lateral / speed(state))));
  }
  assert.ok(delay < (surface === "asphalt" ? .225 : .43), "Respond to countersteer on " + surface);
  assert.ok(slip < .12 && Math.abs(state.yaw) < .16, "Recover from the turn on " + surface);
  assert.ok(state.wheels.every(w => w.steer === 0), "No automatic steering on release");
  console.log(analogSteer ? "Slider" : "Keys", surface, Math.round(delay * 1000), "ms to reverse yaw,", (slip * 180 / Math.PI).toFixed(1), "degrees peak sideslip");
}
for (const surface of ["asphalt", "snow", "gravel", "split", "wet"]) {
  countersteer(surface, false);
  countersteer(surface, true);
}

// Hold right for five seconds. Lose grip under all four wheels during
// peak rotation, either permanently or for a quarter-second snow patch.
for (const [snowTicks, throttle] of [[0, 0], [60, 0], [1200, 0], [1200, 1]]) {
  const pavement = { height: 1800, surface: "asphalt", wetness: 0 };
  const snow = { ...pavement, surface: "snow" };
  let tick = 0;
  const car = createVehicle(() => tick >= 192 && tick < 192 + snowTicks ? snow : pavement);
  car.reset(0, 0, 0);
  const { state } = car;
  for (let i = 0; i < 2400 && speed(state) < 50 * .44704; i++) car.step(gas, dt, false, "casual");
  assert.ok(speed(state) >= 50 * .44704);
  for (; tick < 1680; tick++) {
    car.step(tick < 1200 ? { ...coast, steer: 1, throttle } : coast, dt, false, "casual");
    const side = state.vx * Math.cos(state.yaw) + state.vz * Math.sin(state.yaw);
    const forward = state.vx * Math.sin(state.yaw) - state.vz * Math.cos(state.yaw);
    assert.ok(Math.abs(Math.atan2(side, forward)) < (throttle ? .075 : .12),
      "Recover when dry cornering grip disappears, including under power");
    if (throttle && tick === 1199) {
      assert.ok(speed(state) > 50 * .44704, "Maintain forward drive");
      assert.ok(state.wheels.every(w => w.slipRatio < .18), "Limit sustained wheelspin while turning");
    }
  }
  assert.ok(Math.abs(state.yawRate) < .05, "Settle after sustained steering");
}
