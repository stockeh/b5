import { hubLayout } from "./contact-light";
import { start, end, percentage } from "./course";
import { chassis, createVehicle, limitTravel } from "./dynamics";
import { stepSeconds, type Controls, type DrivingMode, type VehicleState } from "./game";
import { ground, roadHalfWidth } from "./ground";
import { tripComputer } from "./trip";
import type { World } from "./world";

const shiftSpeed = 2 * 0.44704; // mph to m/s
// Change in speed normal to the obstacle (m/s). A fast parallel scrape
// transfers little momentum and shouldn't offer a reset.
const hardImpact = 3.5;
const resetDistance = 25;
const offRoadGraceSteps = Math.round(1 / stepSeconds); // One continuous second with all four tires off.
const deepDeparture = roadHalfWidth + 3; // Car center, metres from the road centerline.

const hubRight = [-hubLayout.leftFront, hubLayout.leftFront, -hubLayout.leftRear, hubLayout.leftRear];
const bankResponse = 1 - Math.exp(-stepSeconds / 0.07);
const maxCorrection = 2 * Math.PI / 180; // Leave large rotations on impacts intact.

export function session(world: World, startMinutes = 0, history: number | ReturnType<typeof tripComputer> = 0) {
  const contact = ground(world);
  const vehicle = createVehicle(contact);
  const trip = typeof history === "number" ? tripComputer(startMinutes, history) : history;
  const pedals: Controls = { throttle: 0, brake: 0, steer: 0, handbrake: false };
  let oppositeHeld = 0;
  let station = start;
  let accumulator = 0;
  let parked = true;
  let rival: ((state: VehicleState) => void) | undefined;
  let recovery: { station: number; speed: number; graceSteps: number; clearSeconds: number } | undefined;

  // Safari can deliver a steady 60 Hz as 16, 17, 17 ms. At 240 Hz that
  // still produces 3, 4 or 5 physics steps per picture. Interpolate just
  // the displayed pose one step behind, keeping contacts and inputs exact.
  const current = vehicle.state;
  const previous = { ...current, wheels: current.wheels.map(w => ({ ...w })) };
  const picture = { ...current, wheels: current.wheels.map(w => ({ ...w })) };
  const wheels = picture.wheels;
  const axes = ["x", "y", "z", "yaw", "pitch", "roll"] as const;
  const joints = ["steer", "spin", "travel"] as const;
  let hasPair = false;
  let bank = 0, previousBank = 0;

  // Estimate the plane through the four hubs. Average both axles and
  // smooth at physics rate so a single bump doesn't kick the whole cabin.
  function trackBank() {
    const [fl, fr, rl, rr] = current.wheels;
    const lean = ((fr.travel - fl.travel) / chassis.trackFront +
      (rr.travel - rl.travel) / chassis.trackRear) / 2;
    previousBank = bank;
    bank += (current.roll - lean - bank) * bankResponse;
  }

  function capturePose() {
    for (const k of axes) previous[k] = current[k];
    for (let i = 0; i < wheels.length; i++)
      for (const k of joints) previous.wheels[i][k] = current.wheels[i][k];
    hasPair = true;
  }

  function interpolate() {
    const t = accumulator / stepSeconds;
    Object.assign(picture, current);
    picture.wheels = wheels;
    // Body yaw and wheel spin are continuous in the physics integrator.
    for (const k of axes) picture[k] = previous[k] + t * (current[k] - previous[k]);
    for (let i = 0; i < wheels.length; i++) {
      const a = previous.wheels[i], b = current.wheels[i];
      Object.assign(wheels[i], b);
      for (const k of joints) wheels[i][k] = a[k] + t * (b[k] - a[k]);
    }

    // Reduce independent body lean for the H&R/Bilstein setup. Keep the
    // road bank and the solver's load transfer, steering and tire forces.
    const level = previousBank + t * (bank - previousBank);
    const correction = (level - picture.roll) * 0.58;
    let delta = Math.max(-maxCorrection, Math.min(maxCorrection, correction));
    // Counter-rotate at the mesh pivots to keep the tires planted. If
    // one strut runs out of travel, limit the correction for all four.
    for (let i = 0; i < wheels.length; i++) {
      const { travel, steer } = wheels[i];
      const target = travel + hubRight[i] * delta;
      const limited = limitTravel(target, steer, hubRight[i]);
      if (limited !== target) delta = (limited - travel) / hubRight[i];
    }
    picture.roll += delta;
    for (let i = 0; i < wheels.length; i++) wheels[i].travel += hubRight[i] * delta;
  }

  function place(meters: number, speed = 0) {
    station = Math.min(end, Math.max(start, meters));
    const p = world.sample(station);
    const lane = 1.61;
    vehicle.reset(p.x - p.dz * lane, p.z + p.dx * lane, Math.atan2(p.dx, -p.dz), speed);
    previousBank = bank = current.roll;
    parked = speed === 0;
    recovery = undefined;
    hasPair = false;
    world.collisions.takeImpact?.();
    accumulator = 0;
    oppositeHeld = 0;
  }

  function updateRecovery(preHitX: number, preHitZ: number, impact: number) {
    const roadWheels = vehicle.roadWheels;
    const hardHit = impact >= hardImpact;
    const disabled = current.damage?.wheels.some(value => value >= .5);
    if (recovery?.graceSteps === 0) {
      // Give a rebound time to settle. Keep the option while stuck.
      if (roadWheels === 4 && !impact && !disabled && Math.hypot(current.vx, current.vz) > 1)
        recovery.clearSeconds += stepSeconds;
      else recovery.clearSeconds = 0;
      if (recovery.clearSeconds >= 1.5) recovery = undefined;
    } else if (roadWheels === 0 || hardHit || disabled) {
      const road = world.nearest(current.x, current.z);
      // Keep the original departure pose and speed while deciding
      // whether this is just a short cut across the shoulder.
      recovery ??= {
        station: road?.s ?? station,
        speed: Math.hypot(preHitX, preHitZ),
        graceSteps: offRoadGraceSteps,
        clearSeconds: 0,
      };
      if (hardHit || disabled || !road || road.distance >= deepDeparture) recovery.graceSteps = 0;
      else recovery.graceSteps--;
    } else {
      // A tire made it back before the grace period ended.
      recovery = undefined;
    }
  }

  function advance(controls: Controls, dt: number, mode: DrivingMode = "realism") {
    // Hold the spawn pose until the driver takes the controls. Once underway
    // a stopped car is free to roll down the hill if the driver lets go.
    if (parked && !(controls.throttle || controls.steer || controls.brake || controls.handbrake))
      return false;
    parked = false;
    accumulator += dt;
    pedals.steer = controls.steer;
    pedals.analogSteer = controls.analogSteer;
    pedals.handbrake = controls.handbrake;
    while (accumulator >= stepSeconds) {
      // S / stick down brakes in forward gears. In R, W / stick up brakes.
      // A short hold below 2 mph lets the driver tap the brake to a stop.
      // In manual, W is always the accelerator and S always the brake.
      const { gear, vx, vz } = vehicle.state;
      let reverse = gear < 0 && !current.manual;
      const opposite = reverse ? controls.throttle : controls.brake;
      const same = reverse ? controls.brake : controls.throttle;
      if (!current.manual && opposite && !same && !controls.handbrake && Math.hypot(vx, vz) < shiftSpeed) {
        oppositeHeld += stepSeconds;
        // Leave time to lift after a hard stop before backing up in Casual.
        const hold = mode === "casual" && !reverse ? 0.55 : 0.2;
        if (oppositeHeld >= hold) {
          reverse = !reverse;
          oppositeHeld = 0;
        }
      } else {
        oppositeHeld = 0;
      }
      pedals.throttle = reverse ? controls.brake : controls.throttle;
      pedals.brake = reverse ? controls.throttle : controls.brake;
      if (accumulator < 2 * stepSeconds) capturePose();
      vehicle.step(pedals, stepSeconds, reverse, mode);
      rival?.(vehicle.state);
      const s = vehicle.state;
      const preHitX = s.vx, preHitZ = s.vz;
      const hit = world.collisions.resolve(s);
      trackBank();
      updateRecovery(preHitX, preHitZ, hit);
      // Both directions count. Ignore wheelspin, suspension heave, course
      // seeks and positional corrections from the collision solver.
      const climb = (s.vx * Math.sin(s.yaw) - s.vz * Math.cos(s.yaw)) * Math.tan(s.pitch);
      trip.travel(Math.hypot(s.vx, s.vz, climb) * stepSeconds);
      accumulator -= stepSeconds;
    }
    if (hasPair) interpolate();
    // Projection tracks course progress without steering the car.
    const { x, z } = vehicle.state;
    station = world.nearest(x, z)?.s ?? station;
    return true;
  }

  return {
    contact,
    trip,
    place,
    advance,
    setManual(on: boolean) {
      if (on === !!current.manual) return;
      vehicle.setManual(on);
      oppositeHeld = 0;
      if (hasPair) interpolate();
    },
    shift(step: 1 | -1) {
      if (!vehicle.shift(step)) return false;
      // Let the lever travel even before the car has moved off.
      parked = false;
      if (hasPair) interpolate();
      return true;
    },
    get canReset() { return recovery?.graceSteps === 0; },
    reset() {
      if (recovery?.graceSteps !== 0) return false;
      place(recovery.station - resetDistance, recovery.speed * 0.25);
      return true;
    },
    takeImpact: world.collisions.takeImpact,
    // Another car stepped in lockstep, which may push this one.
    setRival(step?: (state: VehicleState) => void) { rival = step; },
    // How far the clock is between the last two physics steps.
    get blend() { return hasPair ? accumulator / stepSeconds : 1; },
    get station() { return station; },
    get state() { return vehicle.state; },
    get renderState() { return hasPair ? picture : vehicle.state; },
    get percent() {
      return percentage(station);
    },
  };
}
