import * as THREE from "three";
import { gradeRoad } from "./terrain-grade";
import type { World } from "./world";

// Survey coordinates in metres [east, south, half width]. Centerlines around
// the junctions follow Boulder County's road and street layers. The turnout
// edges are estimates digitized from the USGS orthoimage over the bare DEM.
type Node = [number, number, number];
const continuation: Node[] = [
  [-3851, 7287, 3.5],
  [-3853, 7293, 3.6],
  [-3857, 7300, 4],
  [-3862, 7305, 3.7],
  [-3870, 7307, 3.6],
  [-3878, 7306, 3.5],
  [-3893, 7300, 3.5],
  [-3914, 7290, 3.5],
  [-3950, 7276, 3.5],
];

const asphalt: Node[][] = [
  // Gregory Lane
  [
    [188, 2231, 4.3],
    [193, 2227, 2.6],
    [202, 2213, 2.4],
    [212, 2198, 2.4],
    [239, 2168, 2.4],
    [260, 2145, 2.2],
  ],
  // Flagstaff Summit Road at Realization Point
  [
    [-1371, 2511, 8],
    [-1376, 2503, 5.2],
    [-1378, 2495, 3.1],
    [-1377, 2486, 3.1],
    [-1361, 2450, 3],
    [-1356, 2441, 3],
    [-1333, 2412, 3],
    [-1309, 2395, 3],
  ],
  // The main road continues past the left turn onto Walker Ranch access.
  continuation,
];
const gravel: Node[][] = [
  // Gregory Canyon
  [
    [178, 2274, 5.7],
    [169, 2279, 3.6],
    [162, 2284, 3.2],
    [154, 2295, 3.1],
    [134, 2327, 3.1],
    [120, 2357, 3.1],
    [102, 2377, 3.1],
  ],
  // Driveways above Gregory Lane
  [
    [212, 2135, 2.3],
    [218, 2133, 1.6],
    [225, 2129, 1.5],
    [229, 2126, 1.5],
  ],
  [
    [210, 2112, 2.2],
    [214, 2110, 1.5],
    [217, 2108, 1.5],
    [219, 2106, 1.5],
    [220, 2102, 1.5],
    [220, 2096, 1.5],
    [219, 2089, 1.5],
  ],
  // Panorama Point and its short approach on the west side
  [
    [-3, 1562, 4],
    [8, 1560, 4],
    [20, 1555, 4],
    [25, 1548, 4],
    [28, 1534, 4],
    [21, 1524, 4],
    [7, 1522, 4],
    [-9, 1524, 5],
  ],
  [
    [-150, 1479, 4.5],
    [-155, 1496, 4.5],
    [-157, 1510, 4],
  ],
  [
    [-116, 1436, 4],
    [-125, 1429, 2.6],
    [-139, 1418, 2.6],
    [-150, 1400, 2.5],
  ],
  // Switchback pullouts
  [
    [-616, 2214, 5],
    [-624, 2226, 5],
    [-617, 2234, 4],
  ],
  [
    [-506, 1850, 5],
    [-502, 1841, 6],
    [-484, 1841, 7],
  ],
  [
    [-951, 2209, 4],
    [-946, 2195, 6],
    [-943, 2189, 5],
  ],
  // Realization Point, Pika Road, Walker Ranch
  [
    [-1380, 2501, 5],
    [-1383, 2509, 5],
    [-1397, 2517, 4],
  ],
  [
    [-1373, 2515, 5],
    [-1364, 2510, 6],
    [-1358, 2502, 4],
  ],
  [
    [-1386, 2522, 4],
    [-1406, 2509, 2.2],
    [-1433, 2494, 2.1],
    [-1447, 2489, 2],
  ],
  [
    [-3764, 7080, 5.8],
    [-3756, 7080, 3.1],
    [-3744, 7079, 3],
    [-3710, 7070, 3],
  ],
  [
    [-3825, 7328, 5],
    [-3805, 7314, 3],
    [-3790, 7306, 2.5],
    [-3775, 7304, 2.5],
    [-3700, 7309, 2.4],
  ],
  [
    [-3815, 7470, 4],
    [-3806, 7503, 3],
    [-3805, 7536, 3],
    [-3810, 7575, 4],
    [-3819, 7601, 5],
    [-3830, 7608, 6],
  ],
];

interface Segment {
  x: number;
  z: number;
  dx: number;
  dz: number;
  inverse: number;
  radius: number;
  growth: number;
  surface: number;
}

// A shared sparse spatial index lets all vegetation layers use exactly the
// same pavement boundary as the draped intersection meshes.
const tile = 24;
const bins = new Map<number, Segment[]>();
function index(x: number, z: number) {
  return Math.floor(x / tile) + 65536 * Math.floor(z / tile);
}

function addPath(points: Node[], surface: number) {
  for (let i = 1; i < points.length; i++) {
    const [x, z, radius] = points[i - 1];
    const [u, v, r] = points[i];
    const dx = u - x,
      dz = v - z;
    const segment = { x, z, dx, dz, radius, surface, inverse: 1 / (dx * dx + dz * dz), growth: r - radius };
    const reach = Math.max(radius, r) + 5;
    for (let a = Math.floor((Math.min(x, u) - reach) / tile); a <= (Math.max(x, u) + reach) / tile; a++) {
      for (let b = Math.floor((Math.min(z, v) - reach) / tile); b <= (Math.max(z, v) + reach) / tile; b++) {
        const key = index(a * tile, b * tile);
        const list = bins.get(key);
        if (list) list.push(segment);
        else bins.set(key, [segment]);
      }
    }
  }
}
for (const path of asphalt) addPath(path, 1);
for (const path of gravel) addPath(path, -1);

// At Walker Ranch the camera turns left onto gravel, while the double
// centerline follows the through road to the right. Project both meshes
// onto the same centerline in this overlap to keep the paint continuous.
const through = new THREE.CatmullRomCurve3([
  new THREE.Vector3(-3849.9, 0, 7277),
  ...continuation.map(([x, z]) => new THREE.Vector3(x, 0, z)),
]).getSpacedPoints(140);

export function throughRoad(x: number, z: number) {
  let nearest = Infinity,
    lateral = 0;
  for (let i = 1; i < through.length; i++) {
    const a = through[i - 1],
      b = through[i];
    const dx = b.x - a.x,
      dz = b.z - a.z;
    const px = x - a.x,
      pz = z - a.z;
    const t = THREE.MathUtils.clamp((px * dx + pz * dz) / (dx * dx + dz * dz), 0, 1);
    const sq = (px - t * dx) ** 2 + (pz - t * dz) ** 2;
    if (sq < nearest) {
      nearest = sq;
      lateral = (pz * dx - px * dz < 0 ? -1 : 1) * Math.sqrt(sq);
    }
  }
  return lateral;
}

function margin(segment: Segment, x: number, z: number) {
  const dx = x - segment.x,
    dz = z - segment.z;
  const t = Math.max(0, Math.min(1, (dx * segment.dx + dz * segment.dz) * segment.inverse));
  return segment.radius + t * segment.growth - Math.sqrt((dx - t * segment.dx) ** 2 + (dz - t * segment.dz) ** 2);
}

export function onSideRoad(x: number, z: number, padding = 0): boolean {
  const list = bins.get(index(x, z));
  if (list) for (const line of list) if (margin(line, x, z) >= -padding) return true;
  return false;
}

// Signed material fraction. Positive is unstriped asphalt, negative is gravel.
export function opening(x: number, z: number) {
  const list = bins.get(index(x, z));
  let weight = 0;
  if (list)
    for (const line of list) {
      const d = margin(line, x, z);
      if (d > -0.6) {
        const strength = THREE.MathUtils.smoothstep(d, -0.6, 0.6);
        if (strength > Math.abs(weight)) weight = line.surface * strength;
      }
    }
  return weight;
}

export function junctions(world: World) {
  const ground = gradeRoad(world);
  const tiles = new Map<number, {
    x0: number; z0: number; n: number; step: number;
    indices: Int32Array; geometry: THREE.BufferGeometry;
  }>();
  for (const [key, lines] of bins) {
    const x0 = (key - 65536 * Math.round(key / 65536)) * tile;
    const z0 = Math.round(key / 65536) * tile;
    const n = (world.mobile ? 24 : 48) * (z0 > 7220 && z0 < 7350 ? 2 : 1);
    const step = tile / n;
    const xyz: number[] = [],
      uv: number[] = [],
      face: number[] = [],
      finish: number[] = [];
    const indices = new Int32Array((n + 1) * (n + 1)).fill(-1);
    for (let j = 0; j <= n; j++)
      for (let i = 0; i <= n; i++) {
        const x = x0 + i * step,
          z = z0 + j * step;
        let edge = -2;
        let surface = 0;
        for (const line of lines) {
          const d = margin(line, x, z);
          if (d > edge) {
            edge = d;
            surface = line.surface;
          }
        }
        if (edge < -1.1) continue;
        const main = world.nearest(x, z);
        if (main && main.distance < 2) continue;
        // Rise through the lip of the main shoulder and bury the sides in
        // the terrain. All tiles sample the same vertices along shared edges.
        const rise = main ? THREE.MathUtils.smoothstep(main.distance, 3.35, 4.1) : 1;
        // Do not carry a digitized turnout up an adjacent rock wall.
        const slope =
          Math.hypot(
            world.height(x + 1, z) - world.height(x - 1, z),
            world.height(x, z + 1) - world.height(x, z - 1),
          ) * 0.5;
        const bench = 1 - THREE.MathUtils.smoothstep(slope, 0.26, 0.42);
        const taper = THREE.MathUtils.smoothstep(edge, -0.65, 0.28) * bench;
        const y = ground(x, z, main) + 0.118 * rise - 0.24 * (1 - taper);
        const k = j * (n + 1) + i;
        const v = (indices[k] = finish.length / 2);
        xyz.push(x, y, z);
        if (z > 7260 && x < -3840 && surface > 0) {
          uv.push(throughRoad(x, z), z - x);
          finish.push(0, 0);
        } else {
          uv.push(x, z);
          finish.push(surface > 0 ? 2 : 3, 0);
        }
        if (!i || !j) continue;
        const a = indices[k - 1],
          b = indices[k - n - 1],
          c = indices[k - n - 2];
        if (a >= 0 && b >= 0) {
          face.push(a, v, b);
          if (c >= 0) face.push(a, b, c);
        }
      }
    if (!face.length) continue;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(xyz, 3));
    geometry.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
    geometry.setAttribute("finish", new THREE.Float32BufferAttribute(finish, 2));
    geometry.setIndex(face);
    geometry.computeVertexNormals();
    geometry.computeBoundingSphere();
    // Keep the sparse grid lookup so tire contacts use the same triangles,
    // including the buried edges where a driveway meets the main shoulder.
    tiles.set(key, { x0, z0, n, step, indices, geometry });
  }
  return {
    tiles,
    tileAt: (x: number, z: number) => tiles.get(index(x, z)),
  };
}
