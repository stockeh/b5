import * as THREE from "three";
import { seeded } from "./forest-model";

const { smoothstep } = THREE.MathUtils;
const scattered = .0024, clustered = .039;
export const maxShrubDensity = scattered + clustered;

// Small evergreen sprays arch outwards from a common crown. The low
// runners spread across the soil, with the newest growth more upright.
// Negative U identifies a preselected rectangle in the litter atlas.
export function evergreen(mobile: boolean, juniper: boolean) {
  const random = seeded(juniper ? 754 : 724);
  const positions: number[] = [], uvs: number[] = [], faces: number[] = [];
  const count = juniper ? 15 : 11;
  for (let i = 0; i < count; i++) {
    const angle = 2.39996*i + .72*random();
    const x = Math.cos(angle), z = Math.sin(angle);
    const inner = (i + .5)/count;
    const height = (.74 + .52*random()) * (juniper ? .093 + .16*inner : .091 + .108*inner);
    const radius = (.75 + .5*random()) * (juniper ? .31 - .20*inner : .305 - .17*inner);
    const width = (.073 + .047*random()) * (juniper ? 1.04 : 1.05);
    const twist = random() - .5;
    const offset = random() * .036;
    if (mobile && i%3 === 1) continue;
    // Two bearberry stems, three juniper sprays and a bare fork.
    const cut = !juniper && i === 4;
    const pick = cut ? 3 : juniper ? i%3 : i%2;
    const left = (juniper || cut ? 768 : 256) + (pick%2)*128;
    const top = 256 + (pick > 1 ? 128 : 0);
    const depth = juniper || cut ? 128 : 256;
    const rows = mobile ? 2 : 3;
    const cols = mobile ? 1 : 2;
    for (let j = 0; j <= rows; j++) {
      const t = j/rows, bend = t*(1-t);
      for (let k = 0; k <= cols; k++) {
        const f = k/cols, edge = 2*f - 1;
        const across = width * (edge + twist*bend);
        const along = radius * (t - .21*bend) + offset;
        const y = height * (t + .90*bend) - .024 + width*t*(edge*twist - edge*edge*.23);
        positions.push(along*x - across*z, y, along*z + across*x);
        uvs.push(-(left + 2 + 124*f)/1024, 1 - (top + 2 + (depth-4)*(1-t))/512);
        if (j && k) {
          const b = positions.length/3 - 1;
          const a = b - cols - 2;
          faces.push(a,a+1,b, a,b,b-1);
        }
      }
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(faces);
  geometry.computeVertexNormals();
  return geometry;
}

// Chance per potential root, using the same shelter field as the grass.
// Colonies favour the lee of the roadside bank and gaps in the pine stand.
// Stand back from the gravel lip, trail and open hay meadow.
export function shrubDensity(s: number, distance: number, y: number, slope: number, snow: number,
  shade: number, sheltered: number) {
  if (distance < 5.04 || distance > 17 || slope > 1.22) return 0;
  const rim = smoothstep(distance, 5.04, 6.4) * (1 - .76 * smoothstep(distance, 9, 17));
  const gap = (1 - .73 * smoothstep(shade, .46, .92)) * (1 - smoothstep(slope, .69, 1.22));
  const valley = 1 - .48 * smoothstep(s, 10650, 11450);
  const exposure = (1 - .52 * smoothstep(y, 1930, 2280)) * (1 - .58 * snow);
  const colony = smoothstep(sheltered + .28 * slope + .22 * shade, -.36, 1.18);
  return rim * gap * valley * exposure * (scattered + clustered * colony * colony);
}

// Leafless, open fans on the rocky slopes and denser suckering canes in
// shelter. A triangular cross section keeps a twig visible from either
// driving direction. The finest tips taper to a single point.
export function shrub(mobile: boolean, thicket: boolean) {
  const random = seeded(thicket ? 29495 : 39085);
  const bark = seeded(thicket ? 151 : 983);
  const positions: number[] = [], colors: number[] = [], uvs: number[] = [], faces: number[] = [];
  const up = new THREE.Vector3(0, 1, 0);
  const axis = new THREE.Vector3(), across = new THREE.Vector3(), other = new THREE.Vector3();
  const normal = new THREE.Vector3();
  function cane(a: THREE.Vector3, b: THREE.Vector3, base: number, tip: number, warmth: number) {
    axis.subVectors(b, a).normalize();
    across.crossVectors(axis, up).normalize();
    other.crossVectors(axis, across);
    const start = positions.length / 3;
    const u = bark() * .95, v = bark() * .54;
    const light = (1.07 + .56 * bark()) * (thicket ? 1.1 : .94);
    const length = a.distanceTo(b);
    for (let i = 0; i < 3; i++) {
      const angle = i * Math.PI * 2 / 3;
      normal.copy(across).multiplyScalar(Math.cos(angle)).addScaledVector(other, Math.sin(angle));
      for (let j = 0; j < (tip ? 2 : 1); j++) {
        const pt = j ? b : a;
        const r = j ? tip : base;
        const f = light * (.48 + .90 * smoothstep(pt.y, -.02, .37));
        positions.push(pt.x + r * normal.x, pt.y + r * normal.y, pt.z + r * normal.z);
        uvs.push(u + .008 * i, v + .63 * j * length);
        colors.push(f * (.92 + .18 * warmth), f * (.97 - .16 * warmth), f * (.94 - .23 * warmth));
      }
      const p = start + i * (tip ? 2 : 1), q = start + ((i + 1) % 3) * (tip ? 2 : 1);
      if (tip) faces.push(p, q, p + 1, p + 1, q, q + 1);
      else faces.push(p, q, start + 3);
    }
    if (!tip) {
      positions.push(b.x, b.y, b.z);
      uvs.push(u + .008, v + .63 * length);
      colors.push(light * 1.47, light * (1.28 - .34 * warmth), light * (1.09 - .13 * warmth));
    }
  }
  function point(from: THREE.Vector3, angle: number, length: number, rise: number) {
    return new THREE.Vector3(from.x + Math.cos(angle) * length, from.y + rise, from.z + Math.sin(angle) * length);
  }
  const stems = thicket ? 11 : 8;
  const origin = new THREE.Vector3(0, -.045, 0);
  for (let i = 0; i < stems; i++) {
    const angle = i * 2.39996 + random() * .54;
    const outside = Math.sqrt((i + .5) / stems);
    const height = (.45 + .28 * random()) * (1 - outside * (thicket ? .25 : .42));
    const radius = (.15 + .25 * random()) * outside * (thicket ? .72 : 1.18);
    const base = point(origin, angle, radius * .18, 0);
    const knee = point(base, angle, radius * .43, height * .41);
    const joint = point(knee, angle - .49 + random(), radius * .31, height * .38);
    const tip = point(joint, angle + random() - .5, radius * .16, height * .30);
    const width = (thicket ? .0065 : .009) * (.83 + .48 * random());
    const hue = random() * .48 + (thicket ? .32 : 0);
    const keep = !mobile || i % 3 !== 1;
    // Advance the same seed on both tiers so the retained forks match.
    const fork = (a: THREE.Vector3, b: THREE.Vector3, r: number, end: number, tone: number, fine = false) => {
      if (keep && (!fine || !mobile)) cane(a, b, r, end, tone);
    };
    fork(base, knee, width, width * .7, hue);
    fork(knee, joint, width * .72, width * .46, hue);
    fork(joint, tip, width * .51, 0, hue + .26);
    for (let j = 0; j < (thicket ? 3 : 4); j++) {
      const side = j % 2 ? 1 : -1;
      const bearing = angle + side * (.53 + random() * 1.55);
      const from = j < 2 ? knee.clone().lerp(joint, .06 + .36 * j) : joint.clone().lerp(tip, random() * .53);
      const spur = point(from, bearing, .054 + random() * .089, .046 + random() * .09);
      const end = point(spur, bearing - .68 * side, .02 + random() * .06, .034 + random() * .052);
      const slender = j > 1 || thicket;
      fork(from, spur, width * .48, slender ? 0 : width * .25, hue, j > 1);
      if (!slender) fork(spur, end, width * .27, 0, hue + .21);
      const split = point(from.clone().lerp(spur, .64), bearing + 1.2 * side, .061, .086 * random());
      fork(from.clone().lerp(spur, .64), split, .0024, 0, hue, true);
      // Last year's tawny fruit clusters persist on a few exposed tips.
      if (!thicket && !slender && random() < .45) {
        const bud = point(end, bearing, .012, .032);
        fork(end, bud, .008, 0, 1.84, true);
      }
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  geometry.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(faces);
  geometry.computeVertexNormals();
  return geometry;
}
