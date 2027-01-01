import * as THREE from "three";

// The donor coves sweep back into the wings. lamp_fit.py measured this
// cover every 20 mm. Undo that sweep on the inserts, retaining the moulded
// depth of the parabolic bowls, rolled bezels and convex projector glass.
const sweep = [
  -2083.9, -2077.05, -2070.2, -2062.3, -2053.9, -2044.9, -2034.9,
  -2023.9, -2010.6, -1994.7, -1973.9, -1945, -1908.4,
];
const { smoothstep, lerp, clamp } = THREE.MathUtils;

export function fitLamps(lights: THREE.Object3D) {
  const normal = new THREE.Vector3();
  lights.traverse(part => {
    if (!(part instanceof THREE.Mesh)) return;
    const name = part.material.name;
    if (name === "A4 bulb capsule" || name === "A4 indicator filament") {
      const filament = name === "A4 indicator filament";
      part.position.set(filament ? -1.935 : -1.929, filament ? .623 : .626,
        Math.sign(part.position.z) * (filament ? .700 : .699));
      if (filament) part.scale.set(.63, .42, .58);
      return;
    }
    const backing = name === "A4 indicator recess" || name === "A4 graphite shroud";
    const insert = /^A4 (projector glass|projector rim|beam facets|signal cup|lamp barrel)$/.test(name);
    if (!backing && !insert) return;
    // The moulded recess is satin black. Only the silvered bulb socket
    // should hold a crisp specular highlight behind the smoked corner.
    if (backing) part.material.roughness = .62;
    const geometry: THREE.BufferGeometry = part.geometry;
    const p = geometry.getAttribute("position");
    const n = geometry.getAttribute("normal");
    for (let i = 0; i < p.count; i++) {
      const u = Math.abs(p.getZ(i)), h = p.getY(i), x = p.getX(i);
      const side = Math.sign(p.getZ(i));
      let dh: number, du: number;
      if (backing) {
        // Give the now forward-facing indicator room behind its inner lip.
        const recess = smoothstep(u, .651, .676) * (1 - smoothstep(u, .72, .747)) *
          (1 - smoothstep(Math.abs(h - .626), .023, .053));
        p.setX(i, x + recess * Math.max(0, -1.898 - x));
        continue;
      } else if (name === "A4 beam facets" || u < .5) {
        // The main beam's shield sits square to the road. Retain the
        // swept perimeter where the reflector mates to the housing.
        const z = u - .463, y = h - .633;
        const r = Math.hypot(z / .06, y / .044);
        if (r >= .97) continue;
        const t = clamp((r - .27) / .7, 0, 1);
        const depth = .285 * z + .33 * y + .004;
        const plane = 1 - t * t * (3 - 2 * t);
        const slope = -6 * t * (1 - t) * depth / (.7 * Math.max(r, .01));
        p.setX(i, x - plane * depth);
        dh = .33 * plane + slope * y / (.044 * .044);
        du = .285 * plane + slope * z / (.06 * .06);
      } else {
        const t = (u - .5) * 50, v = h - .63;
        const k = clamp(Math.floor(t), 0, sweep.length - 2);
        const face = .001 * lerp(sweep[k], sweep[k + 1], t - k) + v * (.326 + .67 * v);
        if (u > .65) {
          p.setX(i, x - 1.952 - face);
          p.setZ(i, side * (u - .007));
        } else {
          // The shared graphite backplate is 52 mm behind the lens.
          // Keep it swept, moving only the barrel nested inside it.
          if (Math.hypot(u - .571, h - .637) > .05 || Math.abs(x - face - .052) < .001) continue;
          p.setX(i, x - 2.041 - face);
        }
        dh = .326 + 1.34 * v;
        du = .05 * (sweep[k + 1] - sweep[k]);
      }
      // Inverse transpose of the X shear preserves the baked highlights
      // on rolled lips, even at the tiny triangles at the bowl centres.
      normal.fromBufferAttribute(n, i);
      normal.y += normal.x * dh;
      normal.z += normal.x * du * side;
      normal.normalize();
      n.setXYZ(i, normal.x, normal.y, normal.z);
    }
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
  });
}
