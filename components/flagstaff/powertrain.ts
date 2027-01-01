// APR Stage III 2.7T with RS4 K04s. See scripts/flagstaff/powertrain.md for
// the source graph, gearbox codes, and the assumptions behind transients.
import { canShift, crankLimit, dragLimit, fuelCut, gaugeMax, manualDrag, nextGear } from "./shifting/manual";

export const lbFt = 1.35581795; // N·m per lb-ft
const rpmPerRad = 30 / Math.PI;
const idle = 850;
const redline = 7000, cutoff = 7100;
const shiftLimit = redline - 50;
const engineInertia = 0.21; // kg m² at the crank, including the flywheel
export const wheelInertia = 1.55; // kg m² per wheel, including brake rotor
const efficiency = 0.85;
// Gear selection includes synchronization. Lever travel alone doesn't
// determine its duration. Keep the two phases separate from the geometry.
const selectorTime = 0.18, clutchTime = 0.13;
const shiftTime = selectorTime + clutchTime;
const shifter = { name: "JHM short throw", reduction: 0.35 } as const;
const boostCompensation = 0.07;
const ratios = [28 / 8, 34 / 18, 32 / 26, 29 / 30, 29 / 36, 26 / 38] as const;
const reverseRatio = -38 / 11;
const finalDrive = 37 / 9;

// 250 rpm spacing from 750 through 7000. The plotted trace starts at 2500.
const torque = [
  105, 121, 136, 150, 166, 187, 223,
  280, 351, 415, 464, 483, 476, 468, 460, 450, 435,
  421, 413, 395, 366, 340, 318, 291, 268, 245,
];
// Approximate full-load sea level gauge pressure in bar on the same grid.
const pressure = [
  0, 0.01, 0.04, 0.08, 0.13, 0.22, 0.39,
  0.62, 0.93, 1.18, 1.37, 1.45, 1.44, 1.43, 1.42, 1.41, 1.39,
  1.37, 1.35, 1.32, 1.28, 1.23, 1.17, 1.1, 1.02, 0.95,
];

function interpolate(values: number[], rpm: number) {
  const x = Math.min(values.length - 1, Math.max(0, (rpm - 750) / 250));
  const i = Math.min(values.length - 2, Math.floor(x));
  return values[i] + (values[i + 1] - values[i]) * (x - i);
}

function fullTorque(rpm: number) {
  return interpolate(torque, rpm) * lbFt;
}

// The dyno holds each engine speed until boost settles. Share the manifold
// pressure and crank torque calculations with the transient simulation.
function ambient(altitude: number) {
  return Math.pow(1 - Math.max(0, altitude) / 44330, 5.256);
}

function boostTarget(nominal: number, air: number) {
  return nominal + Math.min(1 - air, boostCompensation * nominal);
}

function availableTorque(rpm: number, air: number, boost: number, nominal: number) {
  return fullTorque(rpm) * (air + boost) / (1 + nominal);
}

// Fully spooled, wide open, up to the start of the limiter. Mechanical hp
// is 550 ft·lbf/s. Torque is in N·m and gauge boost in bar.
export function fullLoad(rpm: number, altitude = 0) {
  const air = ambient(altitude);
  const nominal = interpolate(pressure, rpm);
  const boost = boostTarget(nominal, air);
  const torque = availableTorque(rpm, air, boost, nominal);
  return { rpm, boost, torque, hp: torque * rpm / (rpmPerRad * 550 * lbFt) };
}

// At equal road speed, maximize wheel thrust. The closer upper gears cross
// over sooner than 1→2. Recompute if the dyno curve changes.
const upshift = ratios.map((ratio, gear) => {
  const next = ratios[gear + 1];
  if (!next) return Infinity;
  for (let rpm = 5000; rpm < shiftLimit; rpm += 10) {
    if (fullTorque(rpm) * ratio <= fullTorque((rpm * next) / ratio) * next) return rpm;
  }
  return shiftLimit;
});

export const powertrain = {
  tune: "Stage III", engine: "2.7T V6", turbos: "Twin K04", transmission: "01E",
  idle, redline, cutoff, gaugeMax, ratios, reverseRatio, finalDrive, upshift, efficiency, boostCompensation,
  shifter, selectorTime, clutchTime, shiftTime,
} as const;

type Wheel = { omega: number; load: number };

export function createPowertrain(radius: number) {
  const output = [0, 0, 0, 0];
  let gear = 0, rpm = idle, boost = 0;
  let previousGear = 1;
  let shift = 0, hold = 0, down = false;
  let freeOmega = 0;
  let effectiveThrottle = 0, clutchTorque = 0;
  let manual = false, cut = 0, forced = false, limiting = 0;
  const current = () => gear < 0 ? -1 : gear + 1;

  function reset(omega = 0) {
    gear = 0;
    const road = omega * finalDrive * rpmPerRad;
    while (road * ratios[gear] >= upshift[gear]) gear++;
    previousGear = gear + 1;
    rpm = Math.max(idle, road * ratios[gear]);
    freeOmega = omega;
    boost = shift = hold = 0;
    effectiveThrottle = clutchTorque = 0;
    down = false;
    cut = 0;
    forced = false;
    limiting = 0;
    output.fill(0);
  }

  function setManual(on: boolean) {
    if (on === manual) return;
    manual = on;
    cut = 0;
    forced = false;
    limiting = 0;
  }

  // Move one gate up or down. `forward` is signed road speed in m/s.
  function select(step: 1 | -1, forward: number) {
    const from = current(), to = nextGear(from, step, ratios.length);
    const nextRpm = to > 0 ? Math.max(0, forward / radius) * rpmPerRad * finalDrive * ratios[to - 1] : 0;
    if (!manual || !canShift(from, to, forward, nextRpm)) return false;
    previousGear = from;
    gear = to < 0 ? -1 : to - 1;
    // The blip stops at redline. Beyond it the clutch has to drag the
    // engine up on its own.
    forced = step < 0 && nextRpm > redline;
    down = step < 0 && to > 0;
    shift = shiftTime;
    hold = 0;
    cut = 0;
    return true;
  }

  // Torques in N m before the individual brakes and tire reactions. The
  // wheel solver consumes this buffer immediately and returns new speeds.
  function step(
    dt: number,
    throttle: number,
    brake: number,
    handbrake: boolean,
    speed: number,
    wheels: readonly Wheel[],
    grip: readonly number[],
    altitude = 0,
    reverse = false,
  ) {
    const front = (wheels[0].omega + wheels[1].omega) / 2;
    const rear = (wheels[2].omega + wheels[3].omega) / 2;
    const omega = (front + rear) / 2;
    // Wheelspin should reach the limiter, not select sixth on the spot.
    // Evaluate thrust at road speed. Near the limiter allow a little slip.
    const road = Math.max(0, speed / radius) * rpmPerRad * finalDrive;
    shift = Math.max(0, shift - dt);
    hold = Math.max(0, hold - dt);
    if (manual) {
      reverse = gear < 0;
    } else if (reverse !== (gear < 0)) {
      previousGear = gear < 0 ? -1 : gear + 1;
      gear = reverse ? -1 : 0;
      down = false;
      shift = hold = clutchTime; // Engage the clutch as the brake pressure bleeds off.
    } else if (!reverse && !hold && !handbrake) {
      const current = road * ratios[gear];
      const shiftRpm = rpm > shiftLimit ? current * 1.08 : current;
      down = false;
      if (gear > 0) {
        const lower = Math.max(road, omega * finalDrive * rpmPerRad) * ratios[gear - 1];
        const kickdown = throttle > 0.7 && lower < upshift[gear - 1] - 850;
        const slow = current < (brake ? 2900 : 1900);
        down = (slow || kickdown) && lower < 6100;
      }
      if (down || (shiftRpm >= upshift[gear] && !brake)) {
        previousGear = gear + 1;
        gear += down ? -1 : 1;
        shift = shiftTime;
        hold = 0.52;
      }
    }

    const ratio = (reverse ? reverseRatio : ratios[gear]) * finalDrive;
    const targetRpm = omega * ratio * rpmPerRad;
    const engage = Math.max(0, 1 - shift / clutchTime);
    // Auto-operated clutch and a throttle blip on downshifts. Neither a
    // creeping converter nor a hill hold supplies torque with the pedals up.
    const blip = down && shift > clutchTime && rpm < targetRpm - 150 && !(forced && rpm > redline - 300);
    // Taper through the last 100 rpm. A binary cut can keep exciting the
    // free wheel's inertia and falsely sustain Torsen bias on a lifted axle.
    let limiter = Math.max(0, Math.min(1, (cutoff - rpm) / (cutoff - redline)));
    if (manual) {
      cut = fuelCut(cut, dt, rpm, redline, cutoff);
      limiter = cut ? 0 : 1;
      limiting = (cut && throttle > 0) || rpm > cutoff + 100 ? 0.2 : Math.max(0, limiting - dt);
    }
    const pedal = limiter * (blip ? 1 : throttle * engage);

    // Ambient pressure with elevation, normalized to sea level. Closed-loop
    // boost can recover part of the loss until the compressor reaches its limit.
    const air = ambient(altitude);
    const nominal = interpolate(pressure, rpm);
    const request = pedal * boostTarget(nominal, air);
    const lag = request > boost ? (0.12 + Math.max(0, 4100 - rpm) * 0.00011) / air : 0.14;
    boost += (request - boost) * (1 - Math.exp(-dt / lag));
    const available = availableTorque(rpm, air, Math.min(boost, request), nominal);
    const drag = manual ? manualDrag(rpm, idle, cutoff) : Math.min(1, (rpm - idle) / 300) * (28 + rpm * 0.009);
    const engine = pedal * available - (1 - pedal) * drag;

    // Solve the clutch impulse against the inertia of all four wheels
    // reflected through the selected ratio. Limit it by the friction plates'
    // capacity, ramped in as the engine comes off idle or finishes a shift.
    const launch = throttle * (Math.max(0, rpm - idle) / 1900) ** 2;
    const rolling = (targetRpm - idle - throttle * 750) / 700;
    let capacity = 770 * engage * Math.min(1, Math.max(rolling, launch));
    // Pulling the handbrake in manual also dips the clutch.
    if (manual && handbrake) capacity = 0;
    // The previous tire+brake impulse is the difference between each step's
    // free and measured shaft speeds. Include it so sustained load doesn't
    // leave a fictitious clutch slip, especially in the short first gear.
    const reactionOmega = omega - freeOmega;
    const freeSlip = (rpm - targetRpm) / rpmPerRad
      + (engine * dt) / engineInertia - reactionOmega * ratio;
    const drive = freeSlip >= 0 ? efficiency : 1 / efficiency;
    const invInertia = 1 / engineInertia + ratio ** 2 * drive / (4 * wheelInertia);
    let floor = capacity;
    if (manual) {
      let held = 0;
      for (let i = 0; i < 4; i++) held += wheels[i].load * grip[i] * radius;
      floor = Math.min(capacity, dragLimit(held, ratio * (1 / efficiency)));
      // Past the end of the dial the plates give way.
      if (rpm > crankLimit - 400) floor *= Math.max(0, Math.min(1, (crankLimit - rpm) / 400));
    }
    const clutch = Math.max(-floor, Math.min(capacity, freeSlip / (dt * invInertia)));
    effectiveThrottle = pedal;
    clutchTorque = clutch;
    rpm = Math.max(idle, rpm + ((engine - clutch) * dt * rpmPerRad) / engineInertia);

    // Torsen center, 50:50 at rest and at most 2:1 either way. The open
    // axle diffs apply equal torque left/right, so each axle's sustained
    // traction is limited by its weaker tire. Excess torque spins that tire.
    const total = clutch * ratio * drive;
    freeOmega = omega + (total * dt) / (4 * wheelInertia);
    const half = Math.abs(total) / 2;
    const limit = half / 3;
    const f = 2 * radius * Math.min(wheels[0].load * grip[0], wheels[1].load * grip[1]);
    const r = 2 * radius * Math.min(wheels[2].load * grip[2], wheels[3].load * grip[3]);
    const reaction = Math.sign(total) * (Math.min(f, half) - Math.min(r, half));
    const locking = ((rear - front) * wheelInertia) / dt;
    // Predict the needed transfer while both shafts turn together. Once
    // they differentiate, gear friction must oppose their relative motion.
    const spare = Math.max(0, limit - Math.abs(locking));
    const bias = Math.max(-limit, Math.min(limit, locking))
      + Math.max(-spare, Math.min(spare, reaction));
    output[0] = output[1] = (total / 2 + bias) / 2;
    output[2] = output[3] = (total / 2 - bias) / 2;
    return output;
  }

  return {
    step,
    reset,
    setManual,
    select,
    get manual() { return manual; },
    get limiter() { return manual ? limiting > 0 : rpm >= redline; },
    get rpm() { return rpm; },
    get gear() { return gear < 0 ? -1 : gear + 1; },
    get previousGear() { return previousGear; },
    get shiftProgress() {
      // The selector seats before clutch take-up, except for the short
      // reverse/first exchange which runs during the brake release.
      if (!manual && (previousGear < 0 || gear < 0)) return 1 - shift / clutchTime;
      return Math.min(1, (shiftTime - shift) / selectorTime);
    },
    get boost() { return boost; },
    get effectiveThrottle() { return effectiveThrottle; },
    get clutchTorque() { return clutchTorque; },
  };
}
