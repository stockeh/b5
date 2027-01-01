import type { World } from "./world";

const cache = new WeakMap<World, Float32Array>();

// Survey the crossfall between two points 2 m either side of the alignment.
// The symmetric baseline cancels the crown. Stay inside both fog lines to
// avoid drainage ditches. A 9 m triangular filter suppresses DEM stair steps
// without flattening short transitions at the mouths of the switchbacks.
function crossSections(world: World) {
  const last = Math.ceil(world.length);
  const slope = new Float32Array(last + 1);
  for (let i = 0; i <= last; i++) {
    const { x, z, dx, dz } = world.sample(i);
    const right = world.height(x - 2 * dz, z + 2 * dx);
    const left = world.height(x + 2 * dz, z - 2 * dx);
    slope[i] = Math.max(-0.085, Math.min(0.085, (right - left) / 4));
  }
  const profile = new Float32Array(last + 2);
  for (let i = 0; i <= last; i++) {
    let sum = 0;
    for (let j = -4; j <= 4; j++) {
      sum += slope[Math.max(0, Math.min(last, i + j))] * (5 - Math.abs(j));
    }
    profile[i] = sum / 25;
  }
  profile[last + 1] = profile[last];
  cache.set(world, profile);
  return profile;
}

// Signed rise per metre to the right of the centerline.
export function roadBank(world: World, s: number) {
  const profile = cache.get(world) ?? crossSections(world);
  const at = Math.max(0, Math.min(world.length, s));
  const i = Math.floor(at);
  return profile[i] + (profile[i + 1] - profile[i]) * (at - i);
}
