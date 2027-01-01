// Rules for driving the 01E by hand. The clutch stays automatic, so the
// engine never stalls. Tuning is in scripts/flagstaff/powertrain.md.

export const gaugeMax = 8000; // Last mark on the printed tachometer.
export const directionLimit = 5 * 0.44704; // m/s, fastest change between R and 1.
export const overRevLimit = 11000; // Refuse a downshift that would ask for more.
export const crankLimit = 8200; // The clutch slips rather than spin the crank faster.

const unit = (x: number) => Math.max(0, Math.min(1, x));

// -1 reverse, 1..count forward. Returns the same gear when refused.
export function nextGear(gear: number, step: 1 | -1, count: number) {
  const next = gear + step;
  if (next === 0) return step;
  return next < -1 || next > count ? gear : next;
}

export function canShift(gear: number, next: number, forward: number, nextRpm: number) {
  if (next === gear) return false;
  if (next < 0 || gear < 0) return Math.abs(forward) <= directionLimit;
  return next > gear || nextRpm <= overRevLimit;
}

// Closed-throttle drag in N·m. Firmer than the automatic driver's, and
// steep past the limiter so an over-revving downshift bites.
export function manualDrag(rpm: number, idle: number, cutoff: number) {
  const over = Math.max(0, rpm - cutoff);
  return unit((rpm - idle) / 300) * (34 + rpm * 0.014 + over * 0.16);
}

// Hard fuel cut held for a moment, which bounces off the limiter.
// Returns the seconds of cut remaining.
export function fuelCut(left: number, dt: number, rpm: number, redline: number, cutoff: number) {
  if (left > 0) return Math.max(rpm > redline ? 0.01 : 0, left - dt);
  return rpm >= cutoff - 30 ? 0.07 : 0;
}

// Cap engine braking (N·m at the crank) so the tires scrub instead of
// locking. `grip` is the torque all four tires can carry.
export function dragLimit(grip: number, ratio: number) {
  return Math.max(150, 1.05 * grip / Math.abs(ratio));
}
