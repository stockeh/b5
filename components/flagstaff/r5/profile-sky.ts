import * as THREE from "three";
import { fuse } from "./profile-switch";

// The game clock moves the sun about 0.0001 degrees per frame, and the
// live sky table was rebuilt for each step. While the sun drifts
// steadily, hold the table until it has moved this far. Any jump, and
// any repeated request for the same sun, rebuilds exactly.
export const SKY_HOLD = 0.004 * Math.PI / 180;
const DRIFT = 0.001 * Math.PI / 180;

export function pacedSky(update: (sun: THREE.Vector3) => void, on = fuse("sky")) {
  if (!on) return update;
  const built = new THREE.Vector3(NaN, NaN, NaN), seen = new THREE.Vector3(NaN, NaN, NaN);
  return (sun: THREE.Vector3) => {
    const step = sun.distanceTo(seen), drift = sun.distanceTo(built);
    seen.copy(sun);
    if (step > 0 && step < DRIFT && drift < SKY_HOLD) return;
    built.copy(sun);
    update(sun);
  };
}
