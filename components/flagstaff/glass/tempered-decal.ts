// Footprint of the cut-vinyl "berg" mark in the driver's corner of the
// rear glass, in the layout units of _decal() in scripts/b5/donor_rear.py.
// The runtime draws the mark itself; this only says where its adhesive
// film bridges the cracks and ties the patch down to the frame.

// Extra depth in metres of glass held at car-space (x, z).
export function decalHold(x: number, z: number) {
  const v = (1.610 - .396 * z * z - x) / .0021;
  const u = (.469 - z) / .00148 - .21 * v;
  const a = (u - 34) / 64, b = Math.max(0, v + 4) / 34;
  return v > -80 ? .08 * Math.min(1, Math.max(0, 1 - a * a - b * b) * 2.5) : 0;
}

export const decalGlsl = /* glsl */ `
float tmpDecalHold(vec3 rest) {
  float v = (1.610 - .396 * rest.z * rest.z - rest.x) / .0021;
  float u = (.469 - rest.z) / .00148 - .21 * v;
  float a = (u - 34.) / 64., b = max(0., v + 4.) / 34.;
  return v > -80. ? .08 * min(1., max(0., 1. - a * a - b * b) * 2.5) : 0.;
}
`;
