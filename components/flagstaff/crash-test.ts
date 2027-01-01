import { cg, createCollisions } from "./collisions";
import { createVehicle } from "./dynamics";
import { stepSeconds, type Ground } from "./game";

export const scenarios: Record<string, string> = {
  offset: "40% left",
  offsetRight: "40% right",
  front: "Full front",
  pole: "Center pole",
  wheel: "Wheel strike",
  rear: "Rear wall",
  rearStrike: "Rear strike",
  side: "Side pole",
};

const floor = { height: 0, surface: "asphalt", onRoad: true, wetness: 0 } as const;
const ground: Ground = () => floor;

export function crashTest(scenario: string, kmh: number) {
  const vehicle = createVehicle(ground);
  const { state } = vehicle;
  const speed = Math.max(5, Math.min(120, kmh)) / 3.6;
  const moving = scenario === "rearStrike";
  const rear = moving || scenario === "rear", side = scenario === "side";
  const offset = scenario === "offset" ? -1 : scenario === "offsetRight" ? 1 : 0;
  const pole = side || scenario === "pole" || scenario === "wheel";
  const width = pole ? .26 : moving ? 1.72 : offset ? 2.35 : 3.8;
  const depth = pole ? width : .52;
  const x = scenario === "wheel" ? .68 : offset * (width / 2 + .2 * .86);
  const height = pole ? 1.85 : .86;
  const barrier = {
    x, z: -depth / 2, width, depth, height, pole, yaw: 0,
    mass: moving ? 1500 : Infinity, vz: moving ? speed : 0,
  };
  const collisions = createCollisions(moving ? barrier : undefined);
  if (pole) collisions.post(x, 0, barrier.z, width / 2, height);
  else {
    const a = x - width / 2, b = x + width / 2;
    // The front edge is the test plane. Close the sides and back so a
    // rotating car or loose wheel cannot slip through the end of the block.
    const radius = .025;
    const corners = [
      { x: a + radius, y: 0, z: -radius }, { x: b - radius, y: 0, z: -radius },
      { x: b - radius, y: 0, z: radius - depth }, { x: a + radius, y: 0, z: radius - depth },
    ];
    corners.forEach((p, i) => collisions.wall(p, corners[(i + 1) % 4], radius, height));
  }
  const reach = side ? .86 : rear ? 2.25 + cg : 2.24 - cg;
  const runway = Math.min(moving ? 2 : 2.8, .4 * speed);
  vehicle.reset(0, reach + runway, side ? Math.PI / 2 : rear ? Math.PI : 0, side || moving ? 0 : rear ? -speed : speed);
  state.vz = moving ? 0 : -speed;
  const pedals = { throttle: 0, steer: 0, brake: 0, handbrake: false };
  let elapsed = 0, accumulator = 0;
  let contact = Infinity;

  function advance(seconds: number) {
    accumulator += seconds;
    while (accumulator + 1e-12 >= stepSeconds && elapsed < contact + 3.5) {
      accumulator -= stepSeconds;
      elapsed += stepSeconds;
      if (moving) {
        // Arrest the sled after separation, leaving the car free to roll.
        if (elapsed > contact + .12) barrier.vz = Math.max(0, barrier.vz - 12 * stepSeconds);
        barrier.z += barrier.vz * stepSeconds;
      }
      if (contact === Infinity) {
        // Constant-speed tow up to first touch. This also permits a pure
        // sideways test without scrubbing speed off on the approach.
        state.z += stepSeconds * state.vz;
        for (const wheel of state.wheels) wheel.spin += stepSeconds * wheel.omega;
      } else {
        pedals.brake = elapsed > contact + .2 ? 1 : 0;
        vehicle.step(pedals, stepSeconds, rear && !moving);
      }
      if (collisions.resolve(state) > 0 && contact === Infinity) contact = elapsed;
    }
  }

  return {
    state, ground, collisions, barrier, advance,
    get elapsed() { return elapsed; },
    get done() { return elapsed >= contact + 3.5; },
  };
}
