import type * as THREE from "three";

// Pacing for the progressive cloud bake. The dome is reprojected onto
// the cloud base every frame, so a bake stays usable for a while after
// the eye or the wind has moved. Rebaking on the slightest change kept
// the march running in two frames out of three.

// Relative travel, in km, before the next bake starts. The cumulus deck
// lies about 2 km overhead; 80 m shifts its tops by a fraction of a degree.
export const CLOUD_TRAVEL = .08;
// Game minutes before the next bake. Light changes fastest near the
// horizon, and cirrus drifts apart from the deck it is reprojected with.
export const cloudInterval = (sunY: number) => sunY < .2 ? .1 : .25;

type Bake = { eye: THREE.Vector3; drift: THREE.Vector2; minutes: number; sun: THREE.Vector3 };

export function cloudDue(b: Bake, eye: THREE.Vector3, wind: THREE.Vector2, minutes: number, sun: THREE.Vector3) {
  const age = Math.abs(minutes - b.minutes);
  if (!(age < cloudInterval(sun.y))) return true;
  const dx = eye.x - b.eye.x - (wind.x - b.drift.x), dy = eye.y - b.eye.y, dz = eye.z - b.eye.z - (wind.y - b.drift.y);
  if (dx * dx + dy * dy + dz * dz > CLOUD_TRAVEL * CLOUD_TRAVEL) return true;
  // A sun moved without the clock.
  return age < 1e-6 && b.sun.distanceToSquared(sun) > 1e-8;
}
