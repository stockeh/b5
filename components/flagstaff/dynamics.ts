import { casualCorner, casualLateralGain, casualRate, casualSteer, casualYawDrag } from "./casual";
import { advanceCrush } from "./damage";
import type { Controls, DrivingMode, Ground, Vehicle, VehicleState, WheelState } from "./game";
import { createPowertrain, wheelInertia } from "./powertrain";

// US six-speed B5 S4 sedan, including the driver. SI units.
// The estimates and the conventions behind these rates are in scripts/flagstaff/dynamics.md.
export const chassis = {
  mass: 1630 + 75,
  height: 0.485,
  frontFraction: 0.60,
  wheelbase: 2.607,
  trackFront: 1.498,
  trackRear: 1.490,
  radius: 0.315,
  yawInertia: 2850,
  pitchInertia: 2680,
  rollInertia: 660,
};

const gravity = 9.81;
const { mass, frontFraction, wheelbase, trackFront, trackRear, radius } = chassis;
const unsprungFront = 43, unsprungRear = 39;
const sprungMass = mass - 2 * (unsprungFront + unsprungRear);
const clamp = (x: number, low: number, high: number) => Math.max(low, Math.min(x, high));

// Clearance fitted to the rotating tire swept under the A4 arch.
// Either shoulder can reach the lip before the strut bottoms out.
export function limitTravel(travel: number, steer: number, right: number) {
  const inside = steer * right > 0;
  const lip = 0.049 + (inside ? 0.00021 : 0.00054) / (steer * steer + 0.002);
  return clamp(travel, -0.087, Math.min(0.065, lip));
}

function wheel(i: number): WheelState {
  return {
    steer: 0, spin: 0, omega: 0, travel: 0,
    load: mass * gravity * (i < 2 ? frontFraction : 1 - frontFraction) / 2,
    fx: 0, fy: 0, surface: "asphalt", slipRatio: 0, slipAngle: 0,
  };
}

function corner(i: number) {
  const front = i < 2;
  const kg = front ? unsprungFront : unsprungRear;
  const staticLoad = wheel(i).load;
  return {
    forward: wheelbase * ((front ? 1 : 0) - frontFraction),
    right: (i % 2 ? 0.5 : -0.5) * (front ? trackFront : trackRear),
    staticLoad, kg,
    rate: front ? 46000 : 36500,
    bar: front ? 15500 : 7800,
    bump: front ? 3200 : 2600,
    rebound: front ? 5700 : 4700,
    hub: 0, hubSpeed: 0, // hub elevation minus static loaded radius
    x: 0, z: 0, height: 0, roadSpeed: 0, suspension: 0, vertical: 0,
    relief: 0,
    stretchX: 0, stretchY: 0, // relaxed slip in the contact patch
    road: { height: 0, surface: "asphalt", wetness: 0 } as ReturnType<Ground>,
    sliding: 0, rolling: 0, loose: 0, peakX: 0, peakY: 0, lateralGrip: 0,
  };
}
type Corner = ReturnType<typeof corner>;

function contactSurface({ snow = 0, gravel = 0, surface }: Corner["road"]) {
  return snow > 0.5 ? "snow" : gravel > 0.5 ? "gravel" : surface;
}

// Blend each covered part of the tread halfway back toward pavement.
// Keep the actual coverage for surface identification and tire spray.
const surfaceEffect = 0.5;
function friction(c: Corner, load: number, speed: number) {
  const { wetness, surface, snow = Number(surface === "snow"), gravel = Number(surface === "gravel") } = c.road;
  // Snow covers the substrate. Only exposed gravel can add plowing drag.
  const packed = snow * surfaceEffect;
  const stones = (1 - snow) * gravel * surfaceEffect;
  const dirt = surface === "dirt" ? (1 - snow) * (1 - gravel) : 0;
  const loose = dirt + stones;
  const paved = 1 - loose - packed;
  const pavement = 1.08 - wetness * (0.23 + Math.min(0.24, speed * 0.006));
  const peak = pavement * paved + (0.53 - wetness * 0.13) * dirt + 0.56 * stones + 0.33 * packed;
  c.loose = loose;
  c.sliding = 0.81 + 0.02 * loose - 0.12 * packed;
  // Let the loaded front axle build lateral force a little sooner on dry
  // pavement. The rear keeps its reserve on lift-off.
  const dry = (1 - wetness) * paved;
  const front = c.forward > 0;
  c.lateralGrip = 1 - (front ? 0.025 : 0.033) * dry - 0.125 * loose + 0.09 * packed;
  c.rolling = 0.013 * paved + 0.084 * dirt + 0.068 * stones + 0.052 * packed;
  c.peakX = 0.133 + 0.09 * loose + 0.062 * packed;
  c.peakY = 0.171 - (front ? 0.015 : 0.012) * dry + 0.11 * loose + 0.065 * packed;
  // A doubling of Fz gives less than twice the cornering force.
  const sensitivity = clamp(1 - 0.09 * (load / 3700 - 1), 0.78, 1.07);
  return peak * sensitivity;
}

// Brush curve divided by normalized combined slip. The cubic adhesion
// branch reaches its peak with zero slope, then falls to sliding friction.
function brush(x: number, y: number, sliding: number) {
  const q = Math.sqrt(x * x + y * y);
  return q < 1
    ? 3 - 3 * q + q * q
    : (sliding + (1 - sliding) / (1 + 0.42 * (q - 1) ** 2)) / q;
}

function braked(omega: number, amount: number) {
  return omega - clamp(omega, -amount, amount);
}

function tire(
  w: WheelState, c: Corner, mu: number, u: number, v: number,
  drive: number, brake: number, dt: number,
) {
  const free = w.omega + dt * drive / wheelInertia;
  const retard = dt * brake / wheelInertia;
  const capacity = w.load * mu;
  // Transport the contact patch through a finite relaxation length. With
  // zero wheel speed the tread retains elastic shear, so a held brake can
  // support a car on a hill. No velocity snap or automatic parking brake.
  const transport = Math.max(Math.abs(u), Math.abs(v) * 0.5, Math.abs(w.omega) * radius * 0.5);
  // At standstill the contact behaves like an elastic bushing. A shorter
  // length on snow keeps its small breakaway force from requiring a large
  // displacement, while still allowing static friction to reach its peak.
  const rolling = Math.min(1, transport / 4);
  const elastic = 0.014 * mu * (1 - rolling);
  const lx = 0.2 * rolling + elastic / c.peakX;
  const ly = 0.285 * rolling + elastic / c.peakY;
  const damping = 0.034 / (1 + 0.38 * transport);
  const ax = (dt + damping) / (lx + dt * transport);
  const ay = (dt + damping) / (ly + dt * transport);
  const slipX = c.stretchX * (1 - transport * ax) - ax * u;
  const slipY = (c.stretchY * (1 - transport * ay) - ay * v) / c.peakY;

  // Solve I Δω = dt (drive - brake - R Fx(ω)) implicitly. Explicit slip
  // feedback chatters at walking speeds and can even add energy at rest.
  const reaction = dt * radius / wheelInertia;
  let low = -capacity, high = capacity;
  for (let k = 0; k < 13; k++) {
    const fx = (low + high) * 0.5;
    const omega = braked(free - reaction * fx, retard);
    const x = (slipX + ax * radius * omega) / c.peakX;
    const residual = capacity * x * brush(x, slipY, c.sliding) - fx;
    if (Math.abs(residual) < 0.0001) {
      low = high = fx;
      break;
    }
    if (residual > 0) low = fx;
    else high = fx;
  }
  const trial = braked(free - reaction * ((low + high) / 2), retard);
  const x = (slipX + ax * radius * trial) / c.peakX;
  const scale = capacity * brush(x, slipY, c.sliding);
  w.fx = clamp(scale * x, low, high);
  // Keep the rear planted on lift-off. The front scrub penalty builds
  // gradually beyond peak slip and reaches 12% at 1.4 times peak slip.
  const balance = c.forward < 0
    ? Math.min(1, slipY * slipY)
    : -clamp((Math.abs(slipY) - 1) * 2.5, 0, 1);
  w.fy = scale * c.lateralGrip * slipY * (1 + 0.12 * balance);
  w.omega = braked(free - reaction * w.fx, retard);
  w.spin += w.omega * dt;
  const slip = w.omega * radius - u;
  w.slipRatio = slip / Math.max(Math.abs(u), 0.5);
  w.slipAngle = Math.atan2(v, Math.max(Math.abs(u), 0.5));
  c.stretchX = capacity ? (lx * c.stretchX + dt * slip) / (lx + dt * transport) : 0;
  c.stretchY = capacity ? (ly * c.stretchY - dt * v) / (ly + dt * transport) : 0;
  // Sliding rubber cannot store the entire sliding distance elastically.
  // Bound its recoverable shear near rest to prevent a locked wheel from
  // recoiling a car backwards after a stop.
  if (transport < 6) {
    const limit = 0.86 + 0.4 * transport ** 2;
    const magnitude = Math.hypot(c.stretchX / c.peakX, c.stretchY / c.peakY);
    if (magnitude > limit) {
      c.stretchX *= limit / magnitude;
      c.stretchY *= limit / magnitude;
    }
  }
}

export function createVehicle(ground: Ground): Vehicle {
  const drive = createPowertrain(radius);
  const wheels = [0, 1, 2, 3].map(wheel);
  const corners = [0, 1, 2, 3].map(corner);
  const grip = [0, 0, 0, 0];
  const state: VehicleState = {
    x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0,
    yaw: 0, pitch: 0, roll: 0, yawRate: 0, pitchRate: 0, rollRate: 0,
    wheels, gear: drive.gear, rpm: drive.rpm, boost: drive.boost, braking: false,
    effectiveThrottle: drive.effectiveThrottle, clutchTorque: drive.clutchTorque,
    previousGear: drive.previousGear, shiftProgress: drive.shiftProgress, accelerator: 0, brakePedal: 0, handbrakePressure: 0,
  };
  let rack = 0, counterLock = 0, lowGrip = 0, cornerAssist = 0;

  function sample(sin: number, cos: number) {
    const sp = Math.sin(state.pitch), cp = Math.cos(state.pitch);
    const sr = Math.sin(state.roll), cr = Math.cos(state.roll);
    for (const c of corners) {
      c.x = c.forward * cp + c.right * sr * sp;
      c.z = c.right * cr;
      c.height = c.forward * sp - c.right * sr * cp;
      c.road = ground(state.x + sin * c.x + cos * c.z, state.z - cos * c.x + sin * c.z);
    }
  }

  function reset(x: number, z: number, yaw: number, speed = 0) {
    rack = counterLock = lowGrip = cornerAssist = 0;
    Object.assign(state, {
      x, z, yaw, damage: undefined, vx: speed * Math.sin(yaw), vz: -speed * Math.cos(yaw), pitch: 0, roll: 0,
      yawRate: 0, pitchRate: 0, rollRate: 0, braking: false,
      accelerator: 0, brakePedal: 0, handbrakePressure: 0,
    });
    // Fit the wheelbase to the local grade even when a tyre sits on a verge.
    for (let pass = 0; pass < 3; pass++) {
      sample(Math.sin(yaw), Math.cos(yaw));
      const [fl, fr, rl, rr] = corners.map((c) => c.road.height);
      const front = (fl + fr) / 2, rear = (rl + rr) / 2;
      state.pitch = Math.asin(clamp((front - rear) / wheelbase, -0.8, 0.8));
      state.roll = Math.asin(clamp(
        ((fl - fr) / trackFront + (rl - rr) / trackRear) / (2 * Math.cos(state.pitch)), -0.8, 0.8,
      ));
      state.y = frontFraction * front + (1 - frontFraction) * rear;
    }
    // Match a rolling restart to the road grade, including the clutch
    // and hubs, so the first step doesn't start with locked wheels.
    state.vy = speed * Math.tan(state.pitch);
    const omega = speed / (radius * Math.cos(state.pitch));
    drive.reset(omega);
    Object.assign(state, {
      gear: drive.gear, rpm: drive.rpm, boost: drive.boost,
      effectiveThrottle: drive.effectiveThrottle, clutchTorque: drive.clutchTorque,
      previousGear: drive.previousGear, shiftProgress: drive.shiftProgress, limiter: false,
    });
    corners.forEach((c, i) => {
      c.hub = c.road.height;
      c.hubSpeed = state.vy;
      c.relief = c.stretchX = c.stretchY = 0;
      Object.assign(wheels[i], wheel(i), {
        omega, contact: c.road, surface: contactSurface(c.road), travel: c.hub - state.y - c.height,
      });
    });
  }

  // The suspension is a compliant contact. When a bank or landing exhausts
  // both bump travel and tire deflection, the floor needs a hard contact
  // too. Leaving the springs buried in a cliff would launch the car.
  function floorContact(sin: number, cos: number) {
    let depth = 0;
    let corner = corners[0];
    for (const c of corners) {
      const overlap = c.road.height - (state.y + c.height + 0.115);
      if (overlap <= 0) continue;
      const d = overlap / Math.hypot(1, c.road.slopeX ?? 0, c.road.slopeZ ?? 0);
      if (d > depth) {
        depth = d;
        corner = c;
      }
    }
    if (!depth) return;
    const { slopeX = 0, slopeZ = 0 } = corner.road;
    const ny = 1 / Math.hypot(1, slopeX, slopeZ);
    const nx = -ny * slopeX, nz = -ny * slopeZ;
    const f = nx * sin - nz * cos, r = nx * cos + nz * sin;
    const h = chassis.height - corner.height - 0.115;
    const yaw = corner.x * r - corner.z * f;
    const pitch = corner.x * ny + h * f, roll = -corner.z * ny - h * r;
    const closing = nx * state.vx + ny * state.vy + nz * state.vz +
      yaw * state.yawRate + pitch * state.pitchRate + roll * state.rollRate;
    const inverseMass = 1 / mass + yaw ** 2 / chassis.yawInertia +
      pitch ** 2 / chassis.pitchInertia + roll ** 2 / chassis.rollInertia;
    const impulse = Math.max(0, -closing / inverseMass);
    state.vx += nx * impulse / mass;
    state.vy += ny * impulse / mass;
    state.vz += nz * impulse / mass;
    state.yawRate += yaw * impulse / chassis.yawInertia;
    state.pitchRate += pitch * impulse / chassis.pitchInertia;
    state.rollRate += roll * impulse / chassis.rollInertia;
    // Once an upright is gone the sill can drag on the ground. Limit
    // sliding friction by the supporting impulse and never reverse slip.
    if (state.damage?.wheels[corners.indexOf(corner)] === 1) {
      const u = state.vx * sin - state.vz * cos - corner.z * state.yawRate;
      const v = state.vx * cos + state.vz * sin + corner.x * state.yawRate;
      const slip = Math.hypot(u, v);
      const arm = (v * corner.x - u * corner.z) / (slip || 1);
      const drag = Math.min(.48 * impulse, slip / (1 / mass + arm ** 2 / chassis.yawInertia));
      state.vx -= (u * sin + v * cos) * drag / ((slip || 1) * mass);
      state.vz -= (-u * cos + v * sin) * drag / ((slip || 1) * mass);
      state.yawRate -= arm * drag / chassis.yawInertia;
    }
    state.x += depth * nx;
    state.y += depth * ny;
    state.z += depth * nz;
    for (const c of corners) c.hub += depth * ny;
    sample(sin, cos);
  }

  function suspensionStop(c: Corner, steer: number) {
    const base = state.y + c.height;
    const travel = c.hub - base;
    const limited = limitTravel(travel, steer, c.right);
    if (travel !== limited) {
      // A bottomed bump stop or a fully extended strut transmits a direct
      // impulse. Conserve momentum between the hub and the sprung body.
      c.hub = base + limited;
      const relative = c.hubSpeed - state.vy - c.x * state.pitchRate + c.z * state.rollRate;
      if (relative * travel > 0) {
        const inverseMass = 1 / c.kg + 1 / sprungMass +
          c.x ** 2 / chassis.pitchInertia + c.z ** 2 / chassis.rollInertia;
        const impulse = relative / inverseMass;
        c.hubSpeed -= impulse / c.kg;
        state.vy += impulse / sprungMass;
        state.pitchRate += c.x * impulse / chassis.pitchInertia;
        state.rollRate -= c.z * impulse / chassis.rollInertia;
      }
    }
    return limited;
  }

  function step(input: Controls, dt: number, reverse = false, mode: DrivingMode = "realism") {
    const damage = state.damage;
    if (damage) advanceCrush(damage, dt, mass, state);
    const sin = Math.sin(state.yaw), cos = Math.cos(state.yaw);
    sample(sin, cos);
    floorContact(sin, cos);
    const forward = state.vx * sin - state.vz * cos;
    const side = state.vx * cos + state.vz * sin;
    const speed = Math.hypot(forward, side);
    const ramp = clamp((speed - 7) / 6, 0, 1);
    const blend = ramp * ramp * (3 - 2 * ramp);
    // The lever takes 125 ms to pull fully. The cable returns twice as
    // fast. A tap can load the rear tires without locking both wheels.
    if (input.handbrake || state.handbrakePressure)
      state.handbrakePressure = clamp(state.handbrakePressure + dt * (input.handbrake ? 8 : -16), 0, 1);
    const handbrake = state.handbrakePressure > 0;
    // The steering stop at speed can leave both fronts pointing into
    // the turn even at full countersteer. Allow extra travel toward the
    // velocity vector until sideslip settles after releasing the lever.
    if (counterLock || (handbrake && Math.min(wheels[2].slipRatio, wheels[3].slipRatio) < -.2)) {
      const slip = Math.atan2(side, forward);
      counterLock = (slip - clamp(slip, -.03, .03)) * clamp((forward - 3) / 5, 0, 1);
    }
    const unwind = !input.steer || input.steer * rack < 0;
    let rate: number;
    if (input.analogSteer) {
      // Follow a continuous drag. Limit abrupt jumps more at parking lock,
      // and unwind from full lock in 125 ms to match the slider's spring.
      rate = unwind || Math.abs(input.steer) < Math.abs(rack) ? 8 : 3.5 + 3 * blend;
    } else {
      // A key always asks for full lock. Ease through center for short taps.
      const deflection = Math.abs(rack);
      const slowRate = unwind ? Math.min(3, 2 + 2 * deflection) : Math.min(2.15, 1 + 2.8 * deflection);
      const turnRate = 2.25 + 0.55 * clamp((21 - speed) / 7, 0, 1);
      const roadRate = unwind ? (input.steer ? 7 : 5) : turnRate;
      const baseRate = slowRate + (roadRate - slowRate) * blend;
      rate = mode === "casual" ? casualRate(rack, input.steer, forward, baseRate) : baseRate;
    }
    if (counterLock * input.steer > 0) rate = Math.max(rate, 7);
    rack += clamp(input.steer - rack, -dt * rate, dt * rate);
    // Animate the driver's foot independently of boost and automatic rev matching.
    state.accelerator += clamp(input.throttle - state.accelerator, -dt * 12, dt * 10);
    const boosted = mode === "casual" && !handbrake;
    state.brakePedal += clamp(input.brake - state.brakePedal, -dt * 10, dt * (boosted ? 16 : 10));
    // Quicker initial bite for short taps and diagonal stick pulls. Full
    // pressure and the mechanical handbrake keep their original limits.
    const pedal = state.brakePedal;
    const pressure = boosted ? pedal * (1 + .9 * (1 - pedal)) : pedal;
    const brakeAssist = boosted ? clamp(pressure * 4, 0, 1) * clamp((speed - 1.5) / 3, 0, 1) : 0;
    state.braking = input.brake > 0;
    const lock = 0.035 + 0.515 / (1 + (speed / 11) ** 1.7);
    const corner = mode === "casual" ? casualCorner(rack, forward, lowGrip) : 0;
    // Realism has the same speed-dependent stop for both inputs. Map the
    // slider linearly to that stop and ease keys into it near full lock.
    let angle = mode === "casual"
      ? casualSteer(rack, lock, wheelbase, state.yawRate, forward, side, lowGrip, corner, input.analogSteer)
      : lock * rack * (1 - 0.14 * blend * (input.analogSteer ? 1 : rack ** 4));
    if (counterLock * rack > 0) angle = clamp(angle + rack * Math.abs(counterLock), -.55, .55);
    const steer = Math.tan(angle);
    for (let i = 0; i < 4; i++) {
      const c = corners[i], w = wheels[i];
      const { slopeX = 0, slopeZ = 0 } = c.road;
      w.contact = c.road;
      w.surface = contactSurface(c.road);
      // Ackermann geometry, positive steering turns right.
      w.steer = i < 2 ? Math.atan2(steer, 1 - steer * c.right / wheelbase) : 0;
      const bent = damage?.wheels[i] ?? 0;
      if (bent === 1) {
        w.load = w.fx = w.fy = w.spin = w.omega = w.steer = w.travel = w.slipRatio = w.slipAngle = 0;
        grip[i] = 0;
        continue;
      }
      w.steer += Math.sign(c.right) * .27 * bent ** 2;
      w.travel = suspensionStop(c, w.steer);
      const vx = state.vx + state.yawRate * (cos * c.x - sin * c.z);
      const vz = state.vz + state.yawRate * (sin * c.x + cos * c.z);
      c.roadSpeed = vx * slopeX + vz * slopeZ;
      const deflection = c.staticLoad / 235000 + c.road.height - c.hub;
      w.load = deflection <= 0 ? 0 :
        clamp(235000 * deflection + 540 * (c.roadSpeed - c.hubSpeed), 0, 30000);
      grip[i] = friction(c, w.load, speed) * (1 - .55 * bent ** 2);
    }

    // Smooth the previous contact samples for the next steering command.
    // A single tire skimming the shoulder shouldn't jolt the rack.
    let yaw = 0, lateralGain = 0;
    if (mode === "casual") {
      const mean = (grip[0] + grip[1] + grip[2] + grip[3]) / 4;
      const loss = clamp((.98 - mean) / .65, 0, 1);
      lowGrip += (loss - lowGrip) * (1 - Math.exp(-dt / .1));
      // Rebuild the extra grip from zero after a slide.
      if (handbrake) cornerAssist = 0;
      else cornerAssist += (corner - cornerAssist) * (1 - Math.exp(-dt / (corner > cornerAssist ? .04 : .18)));
      if (!corner && cornerAssist < .0001) cornerAssist = 0;
      if (cornerAssist) {
        lateralGain = casualLateralGain(cornerAssist, mean);
        yaw -= chassis.yawInertia * casualYawDrag(cornerAssist, mean, speed, state.yawRate);
      }
    } else cornerAssist = 0;
    let throttle = input.throttle;
    if (mode === "casual" && !reverse && !handbrake && throttle && !pressure && forward > 0) {
      // Ease power if the driven wheels spin away lateral grip in a turn.
      const slip = Math.max(wheels[0].slipRatio, wheels[1].slipRatio, wheels[2].slipRatio, wheels[3].slipRatio);
      const trim = clamp((slip - .065) * 6.5, 0, .82);
      throttle *= 1 - trim * clamp(lowGrip * 3, 0, 1) * clamp(Math.abs(rack) * 3, 0, 1);
    }
    const torques = drive.step(dt, throttle, pressure, handbrake, forward, wheels, grip, state.y, reverse);
    state.gear = drive.gear;
    state.previousGear = drive.previousGear;
    state.shiftProgress = drive.shiftProgress;
    state.rpm = drive.rpm;
    state.boost = drive.boost;
    state.effectiveThrottle = drive.effectiveThrottle;
    state.clutchTorque = drive.clutchTorque;
    state.limiter = drive.limiter;

    let along = 0, across = 0, thrust = 0, frontSide = 0, rearSide = 0, brakingForce = 0;
    for (let i = 0; i < 4; i++) {
      const c = corners[i], w = wheels[i];
      if (damage?.wheels[i] === 1) continue;
      // Progressive wheel rate, paired anti-roll bar, and digressive dampers.
      const travel = w.travel;
      const bump = Math.max(0, travel - 0.037);
      const droop = Math.min(0, travel + 0.072);
      const velocity = c.hubSpeed - state.vy - c.forward * state.pitchRate + c.right * state.rollRate;
      // Damp the difference in left/right suspension speeds during slow
      // slaloms. Equal and opposite forces leave heave and pitch alone.
      // Limit the coupling over sharp bumps and fade it out by 13 m/s.
      const rateDiff = c.hubSpeed - corners[i ^ 1].hubSpeed + 2 * c.right * state.rollRate;
      const rollDamper = 2800 * (1 - blend) * clamp(rateDiff, -0.45, 0.45);
      const damper = velocity * (velocity > 0 ? c.bump : c.rebound)
        * (0.37 + 0.63 / (1 + Math.abs(velocity) / 0.36));
      const spring = c.rate * travel * (1 + 4 * Math.max(0, travel)) + 180000 * bump + 250000 * droop;
      c.suspension = spring + damper;
      if (damage?.wheels[i ^ 1] !== 1) c.suspension += rollDamper + c.bar * (travel - wheels[i ^ 1].travel);

      // Orthogonal wheel axes in the road tangent plane. p and q are world
      // gradients resolved in the steered frame before projecting onto it.
      const a = Math.cos(w.steer), b = Math.sin(w.steer);
      const { slopeX = 0, slopeZ = 0 } = c.road;
      const dirX = sin * a + cos * b, dirZ = -cos * a + sin * b;
      const p = slopeX * dirX + slopeZ * dirZ;
      const q = -slopeX * dirZ + slopeZ * dirX;
      const t = 1 / Math.sqrt(1 + p * p), n = 1 / Math.sqrt(1 + p * p + q * q);
      const u = forward - state.yawRate * c.z, v = side + state.yawRate * c.x;
      const lateral = -u * b + v * a;
      const longitudinal = (u * a + v * b) / t + lateral * p * q * t;
      // Four-channel ABS can only release requested service pressure.
      // Measure braking slip in the direction of travel, including reverse.
      const slip = -Math.sign(longitudinal) * w.slipRatio;
      if (Math.abs(longitudinal) < 1.4 || !pressure) c.relief = 0;
      else {
        const rate = slip > .95 * c.peakX ? 12 : slip < .65 * c.peakX ? -4 : 0;
        c.relief = clamp(c.relief + rate * dt, 0, pressure);
      }
      let service = (pressure - c.relief) * (i < 2 ? 2080 : 595);
      if (brakeAssist) {
        // Anticipate the ABS release on unloaded wheels. Leave more lateral
        // grip at the rear as steering builds, accounting for engine drag.
        const fraction = .995 - Math.abs(rack) * (i < 2 ? .16 : .32);
        const capacity = w.load * grip[i] * radius * fraction + torques[i] * Math.sign(longitudinal);
        service -= brakeAssist * Math.max(0, service - Math.max(0, capacity));
      }
      const brake = service + (i >= 2 ? 2350 * state.handbrakePressure : 0);
      tire(w, c, grip[i], longitudinal, lateral * t / n, torques[i], brake, dt);

      // Loose material piles up in front of a sliding wheel. Drag acts at
      // each individual patch, pulling the car toward a soft shoulder.
      const plow = 0.065 * c.loose * clamp(slip, 0, 1);
      const drag = w.load * (c.rolling + plow) / Math.max(0.45, Math.hypot(longitudinal, lateral * t / n));
      const fx = w.fx - drag * longitudinal;
      const fy = w.fy - drag * lateral * t / n;
      const normal = w.load * n;
      const x = fx * t - fy * p * q * t * n - normal * p;
      const z = fy * n / t - normal * q;
      c.vertical = normal + fx * p * t + fy * q * t * n;
      const f = x * a - z * b, r = x * b + z * a;
      along += f;
      across += r;
      // Grade produces a horizontal normal force through the support
      // plane. Only tire shear at the CG lever arm drives load transfer.
      thrust += fx * a - fy * b;
      if (i < 2) frontSide += fx * b + fy * a;
      else rearSide += fx * b + fy * a;
      yaw += c.x * r - c.z * f;
      if (brakeAssist && fx * longitudinal < 0) {
        // Cancel the pull toward the grippier side under braking.
        brakingForce += Math.max(0, -Math.sign(longitudinal) * w.fx);
        yaw += brakeAssist * c.z * fx * a;
      }
      // Add a horizontal cornering force at CG height. It follows the
      // contact's actual lateral force without adding a rollover moment.
      if (lateralGain) {
        const extra = lateralGain * w.fy;
        along -= extra * b;
        across += extra * a;
        yaw += extra * (c.x * a + c.z * b);
      }
    }

    if (brakingForce) {
      // Oppose travel at CG height in proportion to the braking force the
      // tires actually developed. Catch a slide without steering the wheels.
      // Scale the actual tire braking force so the boost follows grip
      // and ABS modulation on each surface.
      const drag = .51 * brakeAssist * brakingForce / speed;
      along -= drag * forward;
      across -= drag * side;
      if (forward > 0) {
        const slip = clamp(Math.atan2(side, forward), -.16, .16);
        yaw += brakeAssist * chassis.yawInertia * 62 * (slip - clamp(slip, -.025, .025));
      }
    }

    // Some load transfer is geometric. The suspension links carry these
    // forces directly through the roll centres and anti-dive geometry,
    // leaving the springs to react the balance of the ground-level moment.
    const anti = thrust * chassis.height * (thrust < 0 ? 0.25 : 0.14) / (2 * wheelbase);
    const frontRoll = frontSide * 0.065 / trackFront;
    const rearRoll = rearSide * 0.105 / trackRear;
    let lift = 0, pitch = chassis.height * thrust, roll = -chassis.height * (frontSide + rearSide);
    for (let i = 0; i < 4; i++) {
      const c = corners[i];
      const link = (i < 2 ? -anti : anti) + (i % 2 ? -1 : 1) * (i < 2 ? frontRoll : rearRoll);
      // The normal equations use deviations from static spring preload.
      // Removing the spring leaves the unsupported sprung corner weight.
      const missing = damage?.wheels[i] === 1;
      const force = missing ? c.kg * gravity - c.staticLoad : c.suspension + link;
      lift += force;
      pitch += c.x * force;
      roll -= c.z * force;
      if (missing) continue;
      c.hubSpeed += dt * (c.vertical - c.staticLoad - force) / c.kg;
      c.hub += dt * c.hubSpeed;
    }
    const drag = 0.5 * 1.01 * 0.63 * speed;
    state.vx += dt * (along * sin + across * cos - drag * state.vx) / mass;
    state.vz += dt * (-along * cos + across * sin - drag * state.vz) / mass;
    state.vy += dt * lift / sprungMass;
    state.yawRate += dt * yaw / chassis.yawInertia;
    state.pitchRate += dt * pitch / chassis.pitchInertia;
    state.rollRate += dt * roll / chassis.rollInertia;
    state.x += dt * state.vx;
    state.y += dt * state.vy;
    state.z += dt * state.vz;
    state.yaw += dt * state.yawRate;
    state.pitch += dt * state.pitchRate;
    state.roll += dt * state.rollRate;
    // Outside the road's envelope a near-vertical bank can catch the
    // bodywork. Limit this upright model before its wheel rays invert.
    if (Math.abs(state.pitch) > 0.95) {
      state.pitch = Math.sign(state.pitch) * 0.95;
      state.pitchRate = 0;
    }
    if (Math.abs(state.roll) > 1.05) {
      state.roll = Math.sign(state.roll) * 1.05;
      state.rollRate = 0;
    }
  }

  return {
    state, reset, step,
    setManual(on) {
      drive.setManual(on);
      state.manual = on;
    },
    shift(direction) {
      const forward = state.vx * Math.sin(state.yaw) - state.vz * Math.cos(state.yaw);
      if (!drive.select(direction, forward)) return false;
      state.gear = drive.gear;
      state.previousGear = drive.previousGear;
      state.shiftProgress = drive.shiftProgress;
      return true;
    },
    get roadWheels() {
      let count = 0;
      for (let i = 0; i < 4; i++) {
        if (corners[i].road.onRoad && state.damage?.wheels[i] !== 1) count++;
      }
      return count;
    },
  };
}
