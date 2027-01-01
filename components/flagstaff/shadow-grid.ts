import type * as THREE from "three";

// Keep the dither that fades shadow casters fixed to the same cells as
// the sun's orthographic shadow camera, even as it follows the car.
export const shadowDensity = (mobile: boolean) => mobile ? 9 : 24;

export function shadowPixel(mobile: boolean) {
  return `(gl_FragCoord.w == 1.
    ? mod(gl_FragCoord.xy - round(viewMatrix[3].xy * ${shadowDensity(mobile)}. + shadowPhase), 2048.)
    : gl_FragCoord.xy)`;
}

export function castsIntoView(sphere: THREE.Sphere, target: THREE.Frustum, incoming: THREE.Vector3) {
  // Clip the full shadow ray against the receiving view expanded by
  // the caster radius. Keep offscreen objects whose shadows reach it.
  let start = 0,
    end = Infinity;
  for (const plane of target.planes) {
    const d = plane.distanceToPoint(sphere.center) + sphere.radius + 0.35;
    const rate = plane.normal.dot(incoming);
    if (rate > 0) end = Math.min(end, d / rate);
    else if (rate < 0) start = Math.max(start, d / rate);
    else if (d < 0) return false;
    if (end < start) return false;
  }
  return true;
}
