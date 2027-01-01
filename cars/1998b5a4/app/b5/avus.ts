import * as THREE from "three";

// B5 S4 Avus, 8D0 601 025 N. Millimetres from the wheel centre plane,
// +Z outboard. The mounting face is 45 mm outboard of the bead centre.
type Point = [number, number];
type Vertex = [number, number, number, number?]; // x, y, z, ambient occlusion
const { cos, sin, PI, hypot } = Math;
const sector = PI / 3;
const divisions = 120;

function rotate([x, y]: Point, a: number): Point {
  return [x * cos(a) - y * sin(a), x * sin(a) + y * cos(a)];
}

// Each finish contributes a single indexed draw to the wheel.
class Casting {
  positions: number[] = [];
  colors: number[] = [];
  indices: number[] = [];
  faceNormals = new Map<number, THREE.Vector3>();

  vertex([x, y, z, light = 1]: Vertex) {
    this.positions.push(x * 0.001, y * 0.001, z * 0.001);
    this.colors.push(light, light, light);
    return this.positions.length / 3 - 1;
  }

  // Successive closed loops. The bevels and returns share vertices so a
  // highlight travels continuously down the cast wall as the wheel turns.
  loft(profile: number[][], count: number, sample: (row: number[], i: number) => Vertex) {
    let previous: number[] = [];
    for (const row of profile) {
      const first = sample(row, 0), next = sample(row, 1);
      // Collapse an axial pole to one vertex at the centre of the cap.
      const pole = first.every((v, k) => v === next[k]);
      const ring = pole
        ? new Array<number>(count).fill(this.vertex(first))
        : Array.from({ length: count }, (_, i) => this.vertex(sample(row, i)));
      for (let i = 0; i < previous.length; i++) {
        const j = (i + 1) % count;
        if (ring[i] !== ring[j]) this.indices.push(previous[i], ring[i], ring[j]);
        if (previous[i] !== previous[j]) this.indices.push(ring[j], previous[j], previous[i]);
      }
      previous = ring;
    }
    return previous;
  }

  lathe(profile: number[][], segments = divisions) {
    this.loft(profile, segments, ([r, z, light], i) => {
      const a = 2 * PI * i / segments;
      return [r * cos(a), r * sin(a), z, light];
    });
  }

  mesh(name: string, color: number, metalness: number, roughness: number) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(this.positions, 3));
    geometry.setAttribute("color", new THREE.Float32BufferAttribute(this.colors, 3));
    geometry.setIndex(this.indices);
    geometry.computeVertexNormals();
    const normals = geometry.getAttribute("normal");
    this.faceNormals.forEach((n, i) => normals.setXYZ(i, n.x, n.y, n.z));
    const material = new THREE.MeshStandardMaterial({
      name, color, metalness, roughness, vertexColors: true,
    });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = name;
    return mesh;
  }
}

// Half contours traced in the local radial/tangential plane. There are
// six through openings and six smaller, blind pockets above the spokes.
const windowEdge: Point[] = [
  [82.3, 0], [82.6, 4.8], [83.8, 8.6], [86.2, 12.2], [90.2, 15.3],
  [97, 19.9], [113.8, 30.8], [135.4, 44.4], [152, 52.7], [160.8, 56.6],
  [168.6, 59.2], [175.5, 60.2], [182.3, 60.6], [190.1, 60.4], [196, 59.6],
  [200.1, 58.1], [203.2, 55.6], [205, 52.1], [206.5, 47.1],
  [208.5, 37.6], [210.3, 25.6], [211.5, 12.7], [211.9, 0],
];
const pocketEdge: Point[] = [
  [186, 0], [185.8, 9], [185.1, 16.7], [185.5, 20], [187, 22.6],
  [189.5, 24.3], [202, 30.3], [206, 31.5], [208.5, 31.1],
  [210.1, 29.3], [211, 26.5], [212.3, 17], [213, 8], [213.1, 0],
];
// The floor has tighter corner radii. An equal inset all around would
// fold the upper corners of the pocket over themselves.
const pocketFloor: Point[] = [
  [193.6, 0], [193.4, 8.7], [193, 15], [193, 15.8], [193.4, 16.7],
  [194.1, 17.3], [199.6, 19.6], [201.8, 20.4], [202.7, 20.7],
  [203.5, 20.5], [204, 19.7], [204.8, 14], [205.4, 7], [205.5, 0],
];

// The face crowns slightly beyond the cap and rolls back into the flange.
function crown(r: number) {
  const x = r - 77;
  return 109.67 + x * (-0.099 + x * (0.002292 - 0.00001448 * x));
}

function recess(metal: Casting, a: number, pocket: boolean) {
  const half = pocket ? pocketEdge : windowEdge;
  const loop = [...half, ...half.slice(1, -1).reverse().map(([x, y]): Point => [x, -y])];
  const count = loop.length;
  const edge = loop.map((p, i) => {
    if (pocket) {
      const [x, y] = pocketFloor[Math.min(i, count - i)];
      const dy = (i < half.length ? y : -y) - p[1];
      return { p: rotate(p, a), inward: rotate([(x - p[0]) / 7.6, dy / 7.6], a) };
    }
    const before = loop[(i + count - 1) % count], after = loop[(i + 1) % count];
    const dx = after[0] - before[0], dy = after[1] - before[1];
    const length = hypot(dx, dy);
    return { p: rotate(p, a), inward: rotate([dy / length, -dx / length], a) };
  });
  // Offset, depth below face and local occlusion. The opening flares
  // toward the back of the casting. The pocket has a rounded floor.
  const profile = pocket ? [
    [0, 0], [1.4, 0.15], [2.4, 0.7], [3.1, 1.7], [4.4, 8, 0.64],
    [5, 9.6, 0.45], [6.1, 10.7, 0.42], [7.6, 11, 0.49],
  ] : [
    [0, 0], [1.7, 0.15], [3.2, 0.78], [4.4, 2.2], [5.1, 4.8],
    [5.6, 9, 0.92], [6.3, 24, 0.72], [5.4, 36, 0.52], [4, 38.4, 0.4], [0, 39.5, 0.36],
  ];
  const sample = ([inset, depth, shade]: number[], i: number): Vertex => {
    const { p, inward } = edge[i];
    const x = p[0] + inset * inward[0], y = p[1] + inset * inward[1];
    return [x, y, crown(hypot(x, y)) - depth, shade];
  };
  const end = metal.loft(profile, count, sample);
  if (pocket) {
    const center = metal.vertex([...rotate([199, 0], a), crown(199) - 11, 0.65]);
    for (let i = 0; i < count; i++)
      metal.indices.push(center, end[(i + 1) % count], end[i]);
  }
}

function face(metal: Casting, angle: number, hand: number) {
  // A half-spoke extends from the centre of an opening to the centre
  // of a stamped pocket. Split the crown radially to keep its curvature.
  const arc = (r: number) => Array.from({ length: 11 }, (_, i) =>
    rotate([r, 0], i * sector / 20));
  const axis = (r: number) => rotate([r, 0], sector / 2);
  const pocket = pocketEdge.map(([x, y]) => rotate([x, -y], sector / 2));
  function panel(points: Point[], back = false) {
    const triangles = THREE.ShapeUtils.triangulateShape(
      points.map(([x, y]) => new THREE.Vector2(x, y)), [],
    );
    const indices = points.map(([u, v]) => {
      const [x, y] = rotate([u, v * hand], angle);
      const r = hypot(x, y);
      if (back) return metal.vertex([x, y, crown(r) - 39.5, 0.36]);
      const id = metal.vertex([x, y, crown(r)]);
      const slope = (crown(r - 0.5) - crown(r + 0.5)) / r;
      metal.faceNormals.set(id, new THREE.Vector3(x * slope, y * slope, 1).normalize());
      return id;
    });
    const reverse = (hand < 0) !== back;
    for (const [i, j, k] of triangles)
      metal.indices.push(indices[i], indices[reverse ? k : j], indices[reverse ? j : k]);
  }
  panel([...arc(77).reverse(), ...windowEdge.slice(0, 7), axis(116)]);
  panel([...windowEdge.slice(6, 9), axis(156), axis(116)]);
  panel([...windowEdge.slice(8, 12), ...pocket.slice(0, 6).reverse(), axis(156)]);
  panel([...windowEdge.slice(11), ...arc(220), ...pocket.slice(5).reverse()]);
  panel([...arc(77).reverse(), ...windowEdge, ...arc(213)], true);
}

function wheel(metal: Casting, dark: Casting) {
  // Barrel, bead seats, inboard flange and the rolled outer lip.
  metal.lathe([
    [220, crown(220)], [222, 99.5], [223.5, 99.6], [224.8, 100.3],
    [226.4, 102.3], [228, 104], [230.5, 104.7], [232.8, 104.2],
    [234, 102.8], [234, 100], [232, 98], [220, 96], [215.9, 95.25],
    [212, 51, 0.5], [210, 0, 0.4], [215.9, -95.25, 0.4], [233, -99, 0.5],
    [233, -104, 0.48], [209, -104, 0.42], [200, -20, 0.38], [196, 12, 0.4],
    [197, 40, 0.48], [201, 49, 0.52], [209, 60, 0.54], [213, crown(213) - 39.5, 0.36],
  ]);
  for (let i = 0; i < 6; i++) {
    const a = i * sector;
    recess(metal, a, false);
    recess(metal, a + sector / 2, true);
    face(metal, a, 1);
    face(metal, a, -1);
  }
  metal.lathe([[75.6, 101], [75.6, 108.6], [76, 109.3], [77, crown(77)]]);
  dark.lathe([
    [75, 104], [76.2, 104], [77, crown(77) - 39.5], [72, 45], [28.55, 45], [28.55, 81],
    [73, 81], [75, 104],
  ], 60);
}

function cap(metal: Casting, dark: Casting, chrome: Casting) {
  // The full circular cover conceals the five wheel bolts. Its inner
  // bevel dips into a dark annular bezel around the raised medallion.
  for (let i = 0; i < 5; i++) {
    const a = i * 2 * PI / 5;
    dark.loft([[0, 94], [8.8, 94], [9.8, 93], [9.8, 80]], 6, ([r, z], k) => [
      56 * cos(a) + r * cos(k * sector), 56 * sin(a) + r * sin(k * sector), z,
    ]);
  }
  metal.lathe([
    [32.5, 96, 0.65], [35, 97.6, 0.73], [46.6, 107.5, 0.94],
    [49, 108.6], [51, 109], [64, 109.15], [72.9, 108.9],
    [73.7, 108.5], [74.1, 107.6], [74.1, 101],
  ]);
  dark.lathe([
    [23, 96], [24.8, 98], [27, 99], [31.5, 98.8], [33.3, 98],
    [34.1, 96], [34, 93], [23, 93],
  ], 72);
  metal.lathe([
    [0, 100.3, 0.81], [14, 100.1, 0.8], [22.5, 99.6, 0.79],
    [24, 99.1, 0.77], [24.5, 98.3, 0.72], [24.5, 95, 0.58],
  ], 60);
  const badge = 92 * PI / 180;
  for (let i = 0; i < 4; i++) {
    const center = (i - 1.5) * 8.1;
    chrome.loft([[4.3, 0], [4.7, 0.95], [5.5, 1.35], [6.4, 1.1], [6.8, 0]], 28,
      ([r, h], k) => {
        const b = k * PI / 14;
        const p = rotate([center + r * cos(b), r * sin(b)], badge);
        return [...p, 100.15 - 0.0014 * (p[0] ** 2 + p[1] ** 2) + h];
      });
  }
  dark.loft([[0, 109.2], [4.8, 109.2], [5.5, 108.3]], 16, ([r, z], k) => [
    ...rotate([71.5 + 0.4 * r * cos(k * PI / 8), r * sin(k * PI / 8)], badge + PI / 2), z,
  ]);
}

// A half-millimetre grain follows the wheel through rotation. Mip levels
// average the flakes into a uniform metallic coat at driving distances.
function gunmetal(metal: Casting) {
  const mesh = metal.mesh("Avus gunmetal", 0xaeaeae, 0.72, 0.317);
  const size = 128;
  const pixels = new Uint8Array(size * size * 4);
  let seed = 17;
  for (let i = 0; i < pixels.length; i += 4) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    pixels.fill(209 + (seed >>> 27), i, i + 3);
    pixels[i + 3] = 255;
  }
  const grain = new THREE.DataTexture(pixels, size, size);
  grain.wrapS = grain.wrapT = THREE.RepeatWrapping;
  grain.generateMipmaps = true;
  grain.minFilter = THREE.LinearMipmapLinearFilter;
  grain.magFilter = THREE.LinearFilter;
  grain.needsUpdate = true;
  // Unfold the returns along their own normals to keep the grain round.
  const { position, normal } = mesh.geometry.attributes;
  const uv = new Float32Array(position.count * 2);
  for (let i = 0; i < position.count; i++) {
    const x = position.getX(i), y = position.getY(i);
    const depth = 0.001 * crown(1000 * hypot(x, y)) - position.getZ(i);
    uv[i * 2] = (x + normal.getX(i) * depth) / 0.064;
    uv[i * 2 + 1] = (y + normal.getY(i) * depth) / 0.064;
  }
  mesh.geometry.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  mesh.material.map = mesh.material.roughnessMap = grain;
  return mesh;
}

export function avus(): THREE.Group {
  const rim = new THREE.Group();
  rim.name = "B5 S4 Avus";
  const metal = new Casting(), dark = new Casting(), chrome = new Casting();
  wheel(metal, dark);
  cap(metal, dark, chrome);
  // Rubber valve exits the barrel inside one of the six openings.
  dark.loft([[9, 0], [8, 9], [5, 16], [4.8, 32], [5.1, 33], [5.1, 42], [4, 43], [0, 43]],
    16, ([r, t], i) => {
      const u = r * cos(i * PI / 8);
      return [207 - 0.58 * t + 0.815 * u, r * sin(i * PI / 8), 57 + t * 0.815 + u * 0.58];
    });
  rim.add(
    gunmetal(metal),
    dark.mesh("Avus bezel and valve", 0x202125, 0.21, 0.39),
    chrome.mesh("Chrome • Avus rings", 0xf6f7f8, 0.93, 0.17),
  );
  return rim;
}
