import { chassis, createVehicle } from "./dynamics";
import { stepSeconds, type DrivingMode } from "./game";
import { fullLoad, powertrain } from "./powertrain";

export const mph = 0.44704;
const quarterMile = 402.336;

export function dyno(altitude: number) {
  const { idle, redline } = powertrain;
  let power = fullLoad(idle, altitude), torque = power, boost = power;
  const samples = [power];
  // Power can peak between torque knots. Find peaks to the nearest rpm,
  // independently of how many points we draw.
  for (let rpm = idle + 1; rpm <= redline; rpm++) {
    const point = fullLoad(rpm, altitude);
    if (point.hp > power.hp) power = point;
    if (point.torque > torque.torque) torque = point;
    if (point.boost > boost.boost) boost = point;
    if (rpm % 25 === 0 || rpm === redline) samples.push(point);
  }
  return { samples, power, torque, boost, hpPerTonne: power.hp * 1000 / chassis.mass };
}

export const gears = powertrain.ratios.map((ratio, index) => {
  const shift = powertrain.upshift[index];
  const rpm = Number.isFinite(shift) ? shift : powertrain.redline;
  const speed = rpm * Math.PI * chassis.radius / (30 * ratio * powertrain.finalDrive);
  return { gear: index + 1, ratio, rpm, speed };
});

// Independent, undamaged car on a level strip. Use the actual pedal ramps,
// clutch, shift logic, turbo lag, tire forces, assists and simulation clock.
export function roadTest(altitude: number, mode: DrivingMode, targetSpeed: number) {
  const road = { height: altitude, surface: "asphalt" as const, wetness: 0 };
  const car = createVehicle(() => road);
  const pedals = { throttle: 1, brake: 0, steer: 0, handbrake: false };
  const { state } = car;
  car.reset(0, 0, 0);
  let acceleration, elapsed, terminalSpeed, braking;
  // Bound both runs in case a future tune can't reach the targets.
  for (let step = 1; step * stepSeconds <= 30; step++) {
    car.step(pedals, stepSeconds, false, mode);
    if (acceleration === undefined && -state.vz >= targetSpeed) acceleration = step * stepSeconds;
    if (-state.z >= quarterMile) {
      elapsed = step * stepSeconds;
      terminalSpeed = -state.vz;
      break;
    }
  }
  car.reset(0, 0, 0, targetSpeed);
  pedals.throttle = 0;
  pedals.brake = 1;
  for (let step = 1; step * stepSeconds <= 15; step++) {
    car.step(pedals, stepSeconds, false, mode);
    if (-state.vz < 0.08) {
      braking = -state.z;
      break;
    }
  }
  return { acceleration, elapsed, terminalSpeed, braking };
}
