import * as THREE from "three";
import path from "../../public/flagstaff/sky-path.json";

// March 13, 2023 in Boulder, MDT.
export const DEFAULT_MINUTES = 16 * 60 + 47;

// Topocentric directions sampled every ten minutes by scripts/flagstaff/sky.py.
// In UTM 13N +x is east, +z south. Interpolate the unit vectors so a body
// crossing grid north never travels the long way around the sky.
export function skyAt(minutes: number) {
  const time = THREE.MathUtils.clamp(minutes, 0, 1440) / 10;
  const i = Math.min(Math.floor(time), path.length - 2);
  function at(offset: number) {
    return new THREE.Vector3().fromArray(path[i], offset)
      .lerp(new THREE.Vector3().fromArray(path[i + 1], offset), time - i).normalize();
  }
  const sun = at(0), moon = at(3);
  return { sun, moon, minutes };
}

export type Sky = ReturnType<typeof skyAt>;

// The star file is calibrated at local midnight. Rotate about the north
// celestial pole by elapsed sidereal time, including UTM grid convergence.
export const pole = new THREE.Vector3().setFromSphericalCoords(
  1, THREE.MathUtils.degToRad(90 - 39.997), THREE.MathUtils.degToRad(180 - .193),
);
export const siderealRate = -2 * Math.PI / (23 * 60 + 56 + 4.09 / 60);
