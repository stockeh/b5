// No access to road alignment, position, or pedals.
function smooth(x: number) {
  const t = Math.min(1, Math.max(0, x));
  return t * t * (3 - 2 * t);
}

// Spread the transition into high-grip cornering over more stick travel.
export function casualCorner(rack: number, forward: number, lowGrip: number) {
  return smooth((Math.abs(rack) - .45) / .51) * smooth((forward - 8) / 13) * smooth(1 - 3 * lowGrip);
}

export function casualLateralGain(assist: number, mu: number) {
  // Fade extra grip as friction falls, even while the rack is unwinding.
  return 1.65 * assist * smooth((mu - .65) / .3);
}

// When the surface changes mid-corner, bleed off the rotation the arcade
// force generated beyond the new surface's cornering limit.
export function casualYawDrag(assist: number, mu: number, speed: number, yawRate: number) {
  const limit = 8 * mu / Math.max(5, speed);
  const excess = Math.max(0, Math.abs(yawRate) - limit);
  return Math.sign(yawRate) * excess * smooth((.98 - mu) / .25) * smooth(assist * 5) / .055;
}

// Blend the higher rack speeds in as the available steering lock falls.
function steeringBlend(forward: number) {
  return smooth((forward - 8) / 5);
}

export function casualRate(rack: number, command: number, forward: number, base: number) {
  const reversing = rack * command < 0;
  const returning = Math.abs(command) < Math.abs(rack);
  const quick = reversing ? 12 : returning ? 7 : 3.15;
  const slow = reversing ? 7 : returning ? base : 2.15;
  return slow + steeringBlend(forward) * (quick - slow);
}

export function casualSteer(
  rack: number, lock: number, wheelbase: number, yawRate: number, forward: number, side: number, lowGrip: number,
  corner: number, analogSteer = false,
) {
  if (!rack) return 0;
  const blend = steeringBlend(forward);
  const direction = Math.sign(rack);
  if (!analogSteer) {
    // Soften short key presses unless countersteering into a slide.
    const travel = Math.abs(rack);
    const launch = .9 * (1 - smooth((travel - .04) / .9));
    const fine = launch + (.75 * (1 - travel) - launch) * blend;
    const counter = smooth(-direction * yawRate / .25);
    rack *= 1 - fine * (1 - counter * blend);
    rack += (direction - rack) * smooth((travel - .78) / .18) * blend;
  }
  if (!blend) return lock * rack;
  // Let the slider use half the available cornering range from center.
  // The rest builds with the existing assist. Tire grip is unchanged.
  if (analogSteer) corner = (corner + casualCorner(1, forward, lowGrip)) / 2;
  const demand = 9.3 * (1 - .4 * lowGrip) + 12.6 * corner;
  const angle = Math.min(lock, Math.atan2(wheelbase * demand, forward * forward) + .009);
  // Ask for a little more angle while the body is still turning in. Unwind
  // it as yaw catches up and allow extra countersteer on a reversal.
  const target = Math.abs(rack) * angle;
  const actual = direction * Math.atan2(wheelbase * yawRate, forward);
  const slip = direction * Math.atan2(side, forward);
  const sliding = Math.min(0, slip + .032);
  const recovery = Math.min(Math.max(0, -actual * 3), Math.max(0, slip)) * lowGrip;
  const feedback = .55 * (target - actual) + (.85 + .9 * lowGrip) * sliding + recovery;
  const correction = Math.min(.06, target * 1.5, Math.max(-target, feedback));
  const assisted = direction * Math.min(lock, target + correction);
  return lock * rack + blend * (assisted - lock * rack);
}
