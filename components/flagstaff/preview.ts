import { start, end } from "./course";
import { chassis, createVehicle } from "./dynamics";
import type { Ground } from "./game";
import type { World } from "./world";

// A separate rolling portrait follows the right lane. Never step or reposition
// the driver's simulation while Home is visible, even mid-slide or in reverse.
export function roadPreview(world: World, ground: Ground) {
  const rig = createVehicle(ground);
  const { state } = rig;
  const { wheelbase, trackFront, trackRear, radius, frontFraction } = chassis;
  const lane = 1.61;
  const spin = [0, 0, 0, 0];
  let station = start;
  let speed = 0;
  // Each half of the idle sweep starts and ends at rest. A drag can
  // replace its starting pose without changing the car's path or speed.
  let center = -Math.PI / 2;
  let from = center + 1, to = center - 1;
  let height = 0;
  let elapsed = 0;
  let dragging = false;

  function azimuth() {
    return from + (to - from) * (1 - Math.cos(elapsed * Math.PI / 16)) / 2;
  }

  function elevation() {
    return height * (1 + Math.cos(Math.min(1, elapsed / 6) * Math.PI)) / 2;
  }

  function pan(dx: number, dy: number) {
    const angle = azimuth() + dx;
    from = Math.atan2(Math.sin(angle), Math.cos(angle));
    height = Math.max(-.06, Math.min(.28, elevation() + dy));
    elapsed = 0;
    dragging = true;
    // Stay on the chosen side and head toward the farther three-quarter view.
    center = from < 0 ? -Math.PI / 2 : Math.PI / 2;
    to = center + (from > center ? -1 : 1);
  }

  function begin(at: number) {
    station = Math.max(start, Math.min(end, at));
    speed = 6.5;
    center = -Math.PI / 2;
    from = center + 1;
    to = center - 1;
    height = elapsed = 0;
    dragging = false;
    spin.fill(0);
  }

  function advance(dt: number) {
    if (!dragging) elapsed += dt;
    if (elapsed >= 16) {
      elapsed -= 16;
      from = to;
      to = 2 * center - from;
      height = 0;
    }
    const before = world.sample(station - 4);
    const after = world.sample(station + 4);
    // Signed change in tangent per metre. A right bend shortens our lane.
    const bend = (before.dx * after.dz - before.dz * after.dx) / 8;
    const scale = 1 - lane * bend;
    const curvature = bend / scale;
    const cruise = Math.min(7.5, Math.sqrt(2.1 / Math.max(.001, Math.abs(curvature))));
    speed += (cruise - speed) * (1 - Math.exp(-dt * 2));
    const distance = speed * dt;
    station += distance / scale;
    if (station > end) station = start + (station - end);
    const p = world.sample(station);
    const yaw = Math.atan2(p.dx, -p.dz) - Math.atan(wheelbase * frontFraction * curvature);
    // The shared suspension setup fits all four contact patches to the
    // measured road, including grade, camber and individual wheel travel.
    rig.reset(p.x - lane * p.dz, p.z + lane * p.dx, yaw);
    state.vx = speed * p.dx;
    state.vz = speed * p.dz;
    state.yawRate = speed * curvature;
    for (const [i, wheel] of state.wheels.entries()) {
      const track = i < 2 ? trackFront : trackRear;
      const side = (i % 2 ? .5 : -.5) * track;
      const rolling = 1 - side * curvature;
      wheel.steer = i < 2 ? Math.atan2(wheelbase * curvature, rolling) : 0;
      wheel.omega = speed * rolling / (radius * Math.cos(wheel.steer));
      spin[i] += wheel.omega * dt;
      wheel.spin = spin[i];
    }
  }
  return {
    begin, advance, state,
    get station() { return station; },
    pan,
    release() { dragging = false; },
    get azimuth() { return azimuth(); },
    get elevation() { return elevation(); },
  };
}
