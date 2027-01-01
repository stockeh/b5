import * as THREE from "three";

const center = new THREE.Vector3(-.5073, .7814, .3513);
const up = new THREE.Vector3(-.308, 1, 0).normalize();
const { smoothstep } = THREE.MathUtils;
type Sample = [point: THREE.Vector3, normal: THREE.Vector3];

// Coordinates on the plane of the wheel in mm. The photo gives a 34 mm
// grip on a 384 mm circle, narrowing above the spokes at the thumb rests.
function profile(z: number, y: number, depth: number) {
  const r = Math.hypot(z, y);
  const side = Math.sign(z);
  const x = Math.abs(z);
  const inner = 1 - smoothstep(r, 160, 185);
  const crown = smoothstep(y, 90, 115) * (.8 + 1.6 * smoothstep(y, 135, 161));
  const thumb = 1.6 * (1 - smoothstep(Math.abs(y - 82), 2, 20))
    - 1.1 * (1 - smoothstep(Math.abs(y - 48), 12, 27));
  const lower = .85 * (1 - smoothstep(Math.abs(y + 105), 11, 48)) * smoothstep(r, 137, 154);
  const flare = smoothstep(x, 130, 151) * (1 - smoothstep(Math.abs(y), 32, 64)) * inner;
  const radial = (thumb + lower - crown) * inner;
  const spread = flare * (1.9 - 7.1 * smoothstep(y, -6, 26));
  const rise = flare * (6.7 - 3.1 * smoothstep(y, -17, 17) * (1 - smoothstep(x, 150, 158)));

  // Keep the outside round over the moulded finger grips on the back.
  const offset = depth - (3.1 - y * y * (y > 0 ? .00013 : .00007));
  const outer = (192 - r - offset * offset / 34) * smoothstep(r, 183, 190);
  const scale = 1 + (radial + outer) / r;
  // The transverse joins on this wheel sit 25° either side of six.
  const split = .041 * side * smoothstep(-y, 120, 140)
    * smoothstep(x, 40, 68) * (1 - smoothstep(x, 93, 132));
  return new THREE.Vector2(z * scale + side * spread, y * scale + rise)
    .rotateAround({ x: 0, y: 0 }, -split);
}

// Soften the hard ridge where the original grip turns into a spoke. A
// shared neighbourhood keeps the seam and the leather tangent at the join.
function roundThumb(rest: Sample[]) {
  const field = rest.map(([p, n]) => {
    const grip = smoothstep(Math.abs(p.z - center.z), .131, .147)
      * (1 - smoothstep(Math.abs(p.y - center.y), .04, .065));
    if (!grip) return n;
    const sum = new THREE.Vector3();
    for (const [other, normal] of rest) {
      const distance = p.distanceToSquared(other);
      if (distance < .025 ** 2 && normal.dot(n) > 0)
        sum.addScaledVector(normal, (1 - distance / .025 ** 2) ** 2);
    }
    return sum.normalize().lerp(n, 1 - grip).normalize();
  });
  rest.forEach(([, n], i) => n.copy(field[i]));
}

// Interpolate curved edges once, including the material boundary at the
// inner return. Weld coincident normals first so the two skins stay joined.
export function steeringRim(wheel: THREE.Group) {
  const skins = wheel.children.filter((p): p is THREE.Mesh =>
    p instanceof THREE.Mesh && ["B5 bump_leather", "B5 bump_stitching"].includes(p.material.name));
  const welds = new Map<string, Sample>();
  const thumb: Sample[][] = [[], []];
  const parts = skins.map(mesh => {
    const { position, normal, color } = mesh.geometry.attributes;
    const points: THREE.Vector3[] = [], normals: THREE.Vector3[] = [];
    const colors: number[] = [];
    const seam: boolean[] = [];
    for (let i = 0; i < position.count; i++) {
      const p = new THREE.Vector3().fromBufferAttribute(position, i);
      const d = p.clone().sub(center).multiplyScalar(1000);
      const y = d.dot(up);
      const depth = d.x * up.y - d.y * up.x;
      const q = profile(d.z, y, depth);
      p.addScaledVector(up, (q.y - y) / 1000);
      p.z += (q.x - d.z) / 1000;
      seam.push(Math.abs(.886 * Math.abs(d.z) + .464 * y) < 3.5);
      const key = d.toArray().join();
      let sample = welds.get(key);
      if (!sample) {
        welds.set(key, sample = [p, new THREE.Vector3()]);
        if (Math.abs(q.x) > 106 && Math.abs(p.y - center.y) < .09)
          thumb[q.x < 0 ? 0 : 1].push(sample);
      }
      points.push(sample[0]);
      normals.push(sample[1].add(new THREE.Vector3().fromBufferAttribute(normal, i)));
      colors.push(color.getX(i), color.getY(i), color.getZ(i), color.getW(i));
    }
    return { mesh, points, normals, colors, seam };
  });
  for (const [, n] of welds.values()) n.normalize();
  thumb.forEach(roundThumb);
  for (const { mesh, points, normals, colors, seam } of parts) {
    const original = mesh.geometry.index!;
    const count = points.length;
    const edges = new Map<number, number>();
    const delta = new THREE.Vector3();
    function midpoint(i: number, j: number) {
      const key = Math.min(i, j) * count + Math.max(i, j);
      const existing = edges.get(key);
      if (existing !== undefined) return existing;
      const id = points.length;
      edges.set(key, id);
      // Cubic Hermite midpoint. Keep the narrow bevels on the cuts linear.
      delta.subVectors(points[j], points[i]);
      const bend = seam[i] && seam[j] ? 0 : .125;
      points.push(points[i].clone().lerp(points[j], .5)
        .addScaledVector(normals[i], -bend * delta.dot(normals[i]))
        .addScaledVector(normals[j], bend * delta.dot(normals[j])));
      normals.push(normals[i].clone().add(normals[j]).normalize());
      for (let k = 0; k < 4; k++) colors.push((colors[4 * i + k] + colors[4 * j + k]) * .5);
      return id;
    }
    const faces = [];
    for (let i = 0; i < original.count; i += 3) {
      const a = original.getX(i), b = original.getX(i + 1), c = original.getX(i + 2);
      const ab = midpoint(a, b), bc = midpoint(b, c), ca = midpoint(c, a);
      faces.push(a, ab, ca, ab, b, bc, ca, bc, c, ab, bc, ca);
    }
    const smooth = new THREE.Int16BufferAttribute(normals.length * 3, 3, true);
    normals.forEach((n, i) => smooth.setXYZ(i, n.x, n.y, n.z));
    mesh.geometry = new THREE.BufferGeometry().setFromPoints(points)
      .setAttribute("normal", smooth)
      .setAttribute("color", new THREE.Uint8BufferAttribute(colors.map(v => Math.round(v * 255)), 4, true))
      .setIndex(faces);
  }
}

// The two transverse cuts meet the wrapped bottom section at its actual
// bevels. Reduce the contrast of the groove as it becomes subpixel.
export const joints = `
  float joint = .9045*abs(d.z)+.4265*up-.105*(radius-.187);
  float width = .5*fwidth(joint);
  float seam = rim*(1.-smoothstep(.00010,.00063+width,abs(joint)))
             * min(1.,.0005/max(width,.00001));
`;

// The 16 mm-wide return is a separate strip inside the grip. Follow the
// varying offset of its centreline, leaving the front and back unstitched.
export const lacing = `
  if (innerWrap) {
    vec3 d = position - vec3(-.5073,.7814,.3513);
    float up = dot(d.xy,vec2(-.29436,.95569));
    stitch.x = 1000.*dot(d.xy,vec2(.95569,.29436)) + 1.8
             + .7*smoothstep(.035,.095,abs(up))
             + 2.6*smoothstep(.09,.16,up) + 1.5*smoothstep(.12,.15,-up);
    stitch.y = atan(d.z,up)*26.;
  }
`;

export const thread = `
  if (innerWrap) {
    // A dark cord bridges the cut between the two folded lips. Short
    // angled stitches enter punched holes on a 6 mm pitch on each side.
    float x = abs(stitch.x);
    float px = max(fwidth(stitch.x),6.*fwidth(stitch.y));
    float aa = .45*px;
    float fade = 1.-smoothstep(1.1,3.4,px);
    float gap = 1.-smoothstep(.15,1.1+aa,x);
    float crown = abs(fract(stitch.y)-.5);
    float lace = abs(fract(stitch.y-.077*x)-.5)*6.;
    float hole = length(vec2(x-3.65,lace));
    float puncture = 1.-smoothstep(.18,.76+aa,hole);
    float loop = (1.-smoothstep(.07,.46+aa,lace))*(1.-smoothstep(3.1,3.8,x));
    float cord = (1.-smoothstep(.08,.53+aa,x)) * smoothstep(.02,.24,crown);
    float strand = max(loop,cord)*fade;
    height += .00028*strand - .00018*gap - .00024*puncture*fade;
    diffuseColor.rgb *= 1.-.6*gap+.80*strand-.63*puncture*fade;
    roughnessFactor += .085*strand+.09*gap;
  }
`;
