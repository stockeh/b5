import type { CameraView } from "./chase";
import type { VehicleState } from "./game";
import type { World } from "./world";

type Shot = CameraView | "home";
const soundSpeed = 340; // m/s, cool air
const unit = (n: number) => Math.max(0, Math.min(1, n));

// The listener is the actual eye, including chase boom lift, camera orbit and
// the driver's head movement. Keep the context's shared listener untouched.
export function spatialAudio(context: BaseAudioContext, output: AudioNode) {
  const mix = context.createGain();
  mix.connect(output);
  let last: Shot | undefined;
  let now = 0;
  const targets = new Map<AudioParam, number>();
  function glide(param: AudioParam, value: number, time = .038) {
    if (time && targets.get(param) === value) return;
    targets.set(param, value);
    if (last && time) param.setTargetAtTime(value, now, time);
    else param.setValueAtTime(value, now);
  }

  // Give the engine and exhaust an interaural time difference as well as
  // a level difference. The far ear trails by up to 20 cm of travel.
  function ears(pan: StereoPannerNode) {
    const split = context.createChannelSplitter(2);
    const merge = context.createChannelMerger(2);
    const left = context.createDelay(.001), right = context.createDelay(.001);
    pan.connect(split);
    split.connect(left, 0).connect(merge, 0, 0);
    split.connect(right, 1).connect(merge, 0, 1);
    merge.connect(mix);
    return (bearing: number) => {
      glide(left.delayTime, .1 * (1 + bearing) / soundSpeed);
      glide(right.delayTime, .1 * (1 - bearing) / soundSpeed);
    };
  }

  function channel(stereo = false, direct = false) {
    const input = context.createGain();
    // Preserve stereo field recordings. Point sources use equal power pan,
    // with unity per ear at centre like the stereo beds.
    input.channelCountMode = "explicit";
    input.channelCount = stereo ? 2 : 1;
    const filter = context.createBiquadFilter();
    filter.Q.value = -3;
    const pan = context.createStereoPanner();
    input.connect(filter).connect(pan);
    const timing = direct ? ears(pan) : undefined;
    if (!timing) pan.connect(mix);
    return {
      input,
      set(level: number, right: number, hz: number, time = .038) {
        glide(input.gain, level * (stereo ? 1 : Math.SQRT2), time);
        glide(filter.frequency, Math.min(hz, context.sampleRate * .46), time);
        glide(pan.pan, right);
        timing?.(right);
      },
    };
  }

  function emitter(stereo = false) {
    const input = context.createGain();
    const voice = channel(stereo, !stereo);
    // Most of the tailpipe's energy is below 1 kHz. Shape the harmonics
    // passing through the shell even when there's very little top end.
    const shell = context.createBiquadFilter();
    shell.type = "highshelf";
    shell.frequency.value = stereo ? 910 : 580;
    input.connect(shell);
    // A changing sound travel time gives a pitch ratio of 1 - d(range)/dt / c.
    // A tracking camera at fixed range hears the true engine speed. Keep two
    // taps warm to crossfade hard cuts without pitching through the whole jump.
    function tap() {
      const delay = context.createDelay(.25);
      const level = context.createGain();
      level.gain.value = 0;
      shell.connect(delay).connect(level).connect(voice.input);
      return { time: delay.delayTime, gain: level.gain };
    }
    let active = tap(), spare = tap(), previous = 0;
    return {
      input,
      set(range: number, cut: boolean, level: number, pan: number, hz: number, shelf: number) {
        const time = Math.min(.25, range / soundSpeed);
        if (!last || cut || Math.abs(previous - range) > 3) {
          [active, spare] = [spare, active];
          glide(active.time, time, 0);
          glide(spare.gain, 0, .013);
          glide(active.gain, 1, .013);
        } else {
          glide(active.time, time, .075);
        }
        previous = range;
        glide(shell.gain, shelf);
        voice.set(level, pan, hz);
      },
    };
  }

  const intake = emitter(), exhaust = emitter(), road = emitter(true);
  const ambience = channel(true), forest = channel(true);
  const send = context.createBiquadFilter();
  send.type = "highpass";
  send.frequency.value = 115;
  send.Q.value = -3;
  intake.input.connect(send);
  exhaust.input.connect(send);
  const tires = context.createGain();
  tires.gain.value = .45;
  road.input.connect(tires).connect(send);

  // Separate early returns from the road cut and softer, later scatter from
  // the opposite slope and tree line. Unequal paths avoid a centred slap echo.
  function reflection(meters: number) {
    const delay = context.createDelay(.25);
    delay.delayTime.value = 2 * meters / soundSpeed;
    const voice = channel();
    send.connect(delay).connect(voice.input);
    return voice;
  }
  const sides = [-1, 1].map(sign => ({
    sign, near: reflection(9.7 + sign), far: reflection(24 + sign * 2.6),
    bank: 0, hill: 0, trees: 0,
  }));
  let probeX = Infinity, probeZ = Infinity, probeYaw = 0;
  let density = 0, crownX = 0, crownZ = 0;
  function surroundings(world: World, state: VehicleState, rx: number, rz: number) {
    const { x, y, z, yaw } = state;
    if (Math.hypot(x - probeX, z - probeZ) < 1 && Math.abs(yaw - probeYaw) < .1) return;
    probeX = x;
    probeZ = z;
    probeYaw = yaw;
    for (const side of sides) {
      const slope = (d: number) =>
        (world.height(x + side.sign * d * rx, z + side.sign * d * rz) - y - .6) / d;
      side.bank = unit((slope(9) - .04) * 2.1);
      side.hill = unit((Math.max(slope(21), slope(38)) - .06) * 1.9);
      side.trees = 0;
    }
    density = crownX = crownZ = 0;
    world.collisions.crowns(state, 28, (dx, dy, dz, radius) => {
      if (dy <= 0) return;
      const distance = Math.hypot(dx, dz);
      // Weight nearby branches by angular width. Cache the direction in
      // world space so a head turn can rotate the bed without another query.
      const range = Math.max(3, distance);
      const weight = Math.max(0, 1 - distance / 28) * radius / range;
      density += weight;
      crownX += weight * dx / range;
      crownZ += weight * dz / range;
      const across = dx * rx + dz * rz;
      const side = sides[across > 0 ? 1 : 0];
      side.trees += weight * Math.abs(across) / range;
    });
  }

  function update(world: World, state: VehicleState, shot: Shot, dt: number) {
    now = context.currentTime;
    const { camera } = world;
    const eye = camera.position, axes = camera.matrixWorld.elements;
    const { x, y, z, yaw, pitch, roll } = state;
    const rx = Math.cos(yaw), rz = Math.sin(yaw);
    const cp = Math.cos(pitch), sp = Math.sin(pitch);
    const cr = Math.cos(roll), sr = Math.sin(roll);
    const driver = shot === "driver", hood = shot === "hood";
    const cut = shot !== last || dt > .25;

    // Same roll, pitch and yaw transform as mountCar. The tail point is the
    // midpoint between the two outlets on rebuilt.glb, relative to the CG.
    function place(front: number, up: number, right: number) {
      const h = up * cr - right * sr, r = right * cr + up * sr;
      const f = front * cp - h * sp;
      const dx = x + f * rz + r * rx - eye.x;
      const dy = y + front * sp + h * cp - eye.y;
      const dz = z - f * rx + r * rz - eye.z;
      const range = Math.max(.1, Math.hypot(dx, dy, dz));
      const pan = (dx * axes[0] + dy * axes[1] + dz * axes[2]) / range;
      const behind = unit((dx * axes[8] + dy * axes[9] + dz * axes[10]) / range);
      return { range, pan, focus: 1 - .46 * behind };
    }
    const motor = place(1.08, .65, 0), tips = place(-2.51, .214, -.414);
    const tread = place(-.26, .08, 0);
    const ahead = unit(.5 + .5 * ((eye.x - x) * rz - (eye.z - z) * rx) / Math.max(1, tread.range));
    const distance = Math.min(1.18, Math.sqrt(8.55 / tread.range));
    // Calibrate the exterior at normal chase distance. Looking over the
    // grille opens up induction detail while the shell masks the exhaust.
    const bay = driver ? 1.26 : hood ? 1.58 : distance * (.95 + .46 * ahead);
    const tail = driver ? .79 : hood ? .7 : distance * (1.03 - .36 * ahead);
    const width = driver ? .56 : .9;
    intake.set(motor.range, cut, bay, width * motor.pan,
      motor.focus * (driver ? 3300 : hood ? 14500 : 5700 + 7800 * ahead),
      (driver ? -3 : hood ? 1.3 : -2.7 + 4 * ahead) + 5 * (motor.focus - 1));
    exhaust.set(tips.range, cut, tail, width * tips.pan,
      tips.focus * (driver ? 2050 : hood ? 5900 : 13800 - 8800 * ahead),
      (driver ? -5 : hood ? -4 : -4 * ahead) + 5 * (tips.focus - 1));
    road.set(tread.range, cut, driver ? .86 : hood ? 1.05 : distance, .24 * tread.pan,
      driver ? 2400 : hood ? 14500 : 12200, driver ? -4 : 0);

    surroundings(world, state, rx, rz);
    const right = rx * axes[0] + rz * axes[2];
    let snow = 0;
    for (const wheel of state.wheels) if (wheel.surface === "snow") snow += .25;
    const reflect = (driver ? .23 : hood ? .75 : 1) * (1 - .55 * snow);
    let shelter = 0, opening = 0;
    for (const { sign, bank, hill, trees, near, far } of sides) {
      const canopy = unit(trees * .45);
      const cover = Math.max(bank, hill, canopy);
      shelter += cover * .5;
      opening -= cover * sign;
      const pan = sign * right;
      near.set(reflect * (.009 + .123 * bank + .04 * canopy), .74 * pan,
        driver ? 1470 : 2950 + bank * 2600, .11);
      far.set(reflect * (.006 + .064 * hill + .032 * canopy), .58 * pan,
        driver ? 950 : 1780 + hill * 900, .18);
    }
    const rush = unit(Math.hypot(state.vx, state.vz) / 34);
    const outside = (driver ? .38 : 1) * (1 - .6 * rush);
    ambience.set(outside * (1 - .35 * shelter),
      .21 * opening * right, driver ? 1830 : 15800 - 4100 * shelter, .16);
    const bearing = (crownX * axes[0] + crownZ * axes[2]) / Math.max(.65, density);
    forest.set(outside * (.55 + .6 * unit(density / 2)), .38 * bearing,
      driver ? 1830 : 14700, .25);
    last = shot;
    return right;
  }

  return {
    intake: intake.input, exhaust: exhaust.input, road: road.input, ambience: ambience.input,
    canopy: forest.input,
    update,
    dispose() {
      for (const voice of [intake, exhaust, road, ambience, forest]) voice.input.disconnect();
      mix.disconnect();
    },
  };
}
