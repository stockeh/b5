import * as THREE from "three";

// V710 18 × 8½ ET35. Draw the casting in mm about the bead centre,
// with +Z outboard, then convert to the car's metres in the buffers.
const full = 2 * Math.PI;
const pitch = full / 7;
const origin = new THREE.Vector2();
type Point = THREE.Vector2;
type Profile = [radius: number, depth: number, shade?: number];

function circle(radius: number, count: number, centre = origin) {
  return Array.from({ length: count }, (_, i) =>
    new THREE.Vector2(radius, 0).rotateAround(origin, (i * full) / count).add(centre),
  );
}

// One indexed mesh per finish. Use a local brightness factor for the
// shadow inside the barrel, the backs of spokes and each counterbore.
class Surface {
  positions: number[] = [];
  colors: number[] = [];
  indices: number[] = [];
  normals = new Map<number, THREE.Vector3>();

  point(p: Point, z: number, shade: number) {
    this.positions.push(p.x * 0.001, p.y * 0.001, z * 0.001);
    this.colors.push(shade, shade, shade);
    return this.positions.length / 3 - 1;
  }

  bridge(from: number[], to: number[]) {
    for (let i = 0; i < from.length; i++) {
      const j = (i + 1) % from.length;
      this.indices.push(from[i], to[i], to[j], from[i], to[j], from[j]);
    }
  }

  // Listed from the centre outwards for visible front surfaces.
  turn(section: Profile[], count: number, centre = origin) {
    let last: number[] = [];
    for (const [r, z, shade = 1] of section) {
      const ring = circle(r, r ? count : 1, centre).map((p) => this.point(p, z, shade));
      if (last.length === 1) {
        ring.forEach((v, i) => this.indices.push(last[0], v, ring[(i + 1) % count]));
      } else if (last.length) this.bridge(last, ring);
      last = ring;
    }
  }

  mesh(name: string, color: number, metalness: number, roughness: number) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(this.positions, 3));
    geometry.setAttribute("color", new THREE.Float32BufferAttribute(this.colors, 3));
    geometry.setIndex(this.indices);
    geometry.computeVertexNormals();
    for (const [i, n] of this.normals) geometry.attributes.normal.setXYZ(i, n.x, n.y, n.z);
    const material = new THREE.MeshStandardMaterial({ color, metalness, roughness, vertexColors: true });
    material.name = name;
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = name;
    return mesh;
  }
}

// Half outlines from the parked side view. X runs radially outwards.
// The longer window has a round root. The other starts at the Y fork.
function windowOutline(fork: boolean) {
  const side = fork
    ? [[122.5, 0], [122.9, 2.9], [124.6, 5.2], [127.6, 7], [140, 14.5],
       [157, 24.9], [175, 36], [191, 46.1], [208, 56.8], [212, 58.4],
       [215.7, 58.2], [218.9, 56.1], [221, 52.3]]
    : [[78, 0], [78.4, 7.5], [79.7, 15], [82.6, 22.5], [87.1, 29.2],
       [93.4, 34.4], [101, 37.5], [110, 38.5], [121, 38.5], [137, 37.7],
       [157, 36.3], [177, 35.1], [197, 33.7], [212, 32.6], [220, 32.4],
       [223.4, 31.1], [225.4, 28.3]];
  const half = side.map(([x, y]) => new THREE.Vector2(x, y));
  const steps = fork ? 5 : 3;
  for (let i = steps - 1; i >= 0; i--) {
    const angle = (fork ? 0.232 : 0.124) * i / steps;
    half.push(new THREE.Vector2(227.3, 0).rotateAround(origin, angle));
  }
  return [...half].reverse().concat(half.slice(1, -1).map(({ x, y }) => new THREE.Vector2(x, -y)));
}

function dish(r: number) {
  // The cap sits ~40 mm behind the outer flange. Flatten the sweep where
  // the branches blend into the lip and again at the bolt seats.
  return 116.2 - 52 / (1 + Math.exp((r - 83) / 20));
}

function shoulder(r: number) {
  return 65 + 0.125 * (r - 74);
}

// The turned bead runs between the five bolt pockets. Taper the last
// millimetre of each segment into the casting at the counterbore.
function boltRing(silver: Surface, lugAngle: number) {
  const section = [[43, -1.4], [45, 0.35], [46.8, 1.8], [49.3, 2], [51, 0.45], [52, -1.4]];
  const steps = 10;
  let last: number[] = [];
  for (let i = 0; i <= steps; i++) {
    const a = lugAngle + 0.28 + (full / 5 - 0.56) * i / steps;
    const ring = section.map(([r, raised]) => {
      const p = new THREE.Vector2(r, 0).rotateAround(origin, a);
      return silver.point(p, dish(r) + (i === 0 || i === steps ? -1.4 : raised), 1);
    });
    for (let j = 1; j < last.length; j++) {
      silver.indices.push(last[j - 1], last[j], ring[j], last[j - 1], ring[j], ring[j - 1]);
    }
    last = ring;
  }
}

function casting(silver: Surface, dark: Surface) {
  const windows: Point[][] = [];
  const faceNormals = new Map<Point, THREE.Vector3>();
  for (let i = 0; i < 14; i++) {
    const opening = windowOutline(i % 2 === 1);
    windows.push(opening.map((p) => p.rotateAround(origin, (i * pitch) / 2)));
  }

  // Cut the front and rear skins separately. The draft leaves a wider
  // rib at the back, joined to the face by a rolled edge on both sides.
  function skin(outside: Point[], inside: Point[], holes: Point[][], rear = false) {
    const triangles = THREE.ShapeUtils.triangulateShape(outside, [inside, ...holes]);
    const points = [...outside, ...inside, ...holes.flat()];
    const ids = points.map((p) => {
      const r = p.length();
      const z = rear ? shoulder : dish;
      const slope = (z(r + 0.01) - z(r - 0.01)) / 0.02;
      const n = new THREE.Vector3(-p.x * slope / r, -p.y * slope / r, 1).normalize();
      const id = silver.point(p, z(r), rear ? 0.22 : 1);
      silver.normals.set(id, rear ? n.negate() : n);
      if (!rear) faceNormals.set(p, n);
      return id;
    });
    for (const [a, b, c] of triangles) {
      if (rear) silver.indices.push(ids[c], ids[b], ids[a]);
      else silver.indices.push(ids[a], ids[b], ids[c]);
    }
  }

  function recess(loop: Point[], cut = false) {
    const inward = loop.map((p, i) => {
      const next = loop[(i + 1) % loop.length];
      const previous = loop[(i + loop.length - 1) % loop.length];
      const tangent = p.clone().sub(previous).normalize().add(next.clone().sub(p).normalize());
      return new THREE.Vector2(-tangent.y, tangent.x).normalize();
    });
    const inset = (delta: number) => loop.map((p, i) => p.clone().addScaledVector(inward[i], delta));
    const rolled = inset(cut ? 1.55 : 1.35);
    const back = inset(cut ? 3.1 : 1.4);
    // The counterbores and the sides below the rolled edge see much less
    // of the sky. Give the unpolished surfaces a broader reflection.
    const face = loop.map((p) => silver.point(p, dish(p.length()), 1));
    const bevel = inset(0.85).map((p) => silver.point(p, dish(p.length()) - 0.32, 0.85));
    const edge = rolled.map((p) => silver.point(p, dish(p.length()) - 1.4, 0.46));
    // A shallow crown across each narrow spoke catches the studio strip
    // lights. Match the normals across both sides of the fillet seam.
    loop.forEach((p, i) => {
      const r = p.length();
      const crown = THREE.MathUtils.smoothstep(r, 110, 148) * (1 - THREE.MathUtils.smoothstep(r, 213, 224));
      const n = faceNormals.get(p)!;
      const side = new THREE.Vector3(inward[i].x, inward[i].y, 0);
      n.addScaledVector(side, 0.105 * crown).normalize();
      silver.normals.set(face[i], n);
      silver.normals.set(bevel[i], n.clone().lerp(side, 0.43).normalize());
      silver.normals.set(edge[i], side);
    });
    silver.bridge(bevel, face);
    silver.bridge(edge, bevel);
    const start = rolled.map((p) => dark.point(p, dish(p.length()) - 1.4, cut ? 0.97 : 0.16));
    const end = back.map((p) => dark.point(p, cut ? shoulder(p.length()) : 51, cut ? 0.22 : 0.045));
    dark.bridge(end, start);
    return back;
  }

  const rim = circle(230, 112);
  const boss = circle(73, 70);
  skin(rim, boss, windows);
  skin(rim, boss, windows.map((points) => recess(points, true)), true);
  const holes: Point[][] = [];
  for (let i = 0; i < 5; i++) {
    const angle = i * full / 5 - pitch / 5;
    const lug = new THREE.Vector2(56, 0).rotateAround(origin, angle);
    const pilot = new THREE.Vector2(59, 0).rotateAround(origin, angle + full / 10);
    boltRing(silver, angle);
    holes.push(circle(15.3, 24, lug), circle(4.4, 12, pilot));
    dark.turn([[0, 52, 0.02], [14.3, 52, 0.02]], 24, lug);
    dark.turn([[0, 52, 0.02], [3.3, 52, 0.02]], 12, pilot);
    dark.turn([[0, 64, 0.04], [5.4, 64, 0.09], [5.9, 65.6, 0.19], [8.6, 65.6, 0.18],
      [9.8, 64.6, 0.14], [9.8, 55, 0.09], [11, 54, 0.09], [11, 51, 0.06]], 6, lug);
  }
  skin(boss, circle(40.3, 56), holes);
  holes.forEach((hole) => recess(hole));
  silver.turn([[73, shoulder(73), 0.23], [70, 38, 0.2], [67, 35, 0.2],
    [28.55, 35, 0.2], [28.55, 64, 0.2], [39, 64, 0.2], [39, dish(39)]], 70);
}

function centreCap(silver: Surface) {
  // The badge, pressed surround and outer seat meet at sharp creases.
  // Separate their normals and lap each edge by a fraction of a millimetre
  // to preserve the circular highlights through road mesh simplification.
  silver.turn([[0, 80, 0.89], [25, 80, 0.89]], 40);
  silver.turn([[24.75, 79.93, 0.89], [28, 78.6, 0.9], [29.4, 77, 0.5]], 40);
  silver.turn([[29.2, 76.8, 0.48], [31, 78.3]], 40);
  silver.turn([[30.85, 78.12], [34.5, 78.3]], 40);
  silver.turn([[34.35, 78.22], [35.6, 74.8, 0.35]], 40);
  silver.turn([[35.52, 74.9, 0.22], [35.6, 71, 0.05], [37, 71, 0.05], [37, 75, 0.5]], 40);
  silver.turn([[36.9, 74.8, 0.5], [38.5, 75.4]], 40);
  silver.turn([[38.28, 75.23], [40.5, dish(40.5) - 0.2]], 40);

  // Tone-on-tone VMR lettering, kept in the same draw as the casting.
  const letters = [
    [[-22, 5], [-18, 5], [-14, -2], [-10, 5], [-6, 5], [-12.5, -5], [-16, -5]],
    [[-6.2, -5], [-6.2, 5], [-2.6, 5], [0.9, -0.5], [4.6, 5], [8, 5], [8, -5],
     [5, -5], [5, 0.5], [1.9, -4], [0, -4], [-3, 0.5], [-3, -5]],
    [[9.5, -5], [9.5, 5], [19.5, 5], [21.5, 3.5], [21.5, 0.5], [18.7, -1.1],
     [22, -5], [18, -5], [14.5, -0.9], [14.5, 1], [18, 1], [18, 2.5], [12.7, 2.5], [12.7, -5]],
  ];
  for (const letter of letters) {
    const path = letter.map(([x, y]) => new THREE.Vector2(x + 0.19 * y, y));
    const ink = path.map((p) => silver.point(p, 80.15, 0.36));
    for (const [a, b, c] of THREE.ShapeUtils.triangulateShape(path, [])) {
      silver.indices.push(ink[a], ink[b], ink[c]);
    }
  }
}

export function v710(): THREE.Group {
  const silver = new Surface();
  const dark = new Surface();
  casting(silver, dark);
  centreCap(silver);

  // Raised stepped lip, front and rear 8½-inch bead seats and drop centre.
  silver.turn([
    [230, dish(230)], [230.5, 115.6, 0.68], [231, 115.7, 0.79],
    [232, 117], [233, 119], [235, 120], [239.8, 120], [241.5, 119.5],
    [242, 118.4], [242, 113], [240, 111], [228.6, 107.95, 0.4],
    [228.6, 84, 0.4], [219, 65, 0.3], [219, 34, 0.3], [228.6, 12, 0.3],
    [228.6, -107.95, 0.3], [242, -112, 0.3], [242, -120, 0.3],
  ], 112);
  dark.turn([[242, -120, 0.1], [225, -120, 0.08], [222, -116, 0.065], [220, 10, 0.065],
    [204, 25, 0.1], [203, 28, 0.23], [203, 52, 0.3]], 112);
  silver.turn([
    [203, 52, 0.18],
    [204, 54, 0.6], [207, 54.7, 0.75], [209, 55.2, 0.4],
    [219, 64, 0.13], [220, 69, 0.15], [222, 86, 0.24],
    [224, shoulder(224), 0.2], [230, shoulder(230), 0.15],
  ], 112);

  const valve = new THREE.Vector2(209, 0).rotateAround(origin, 4 * pitch);
  dark.turn([[0, 88, 0.18], [3.6, 88, 0.2], [4.3, 87, 0.2], [4.3, 78, 0.2],
    [3.5, 78, 0.18], [3.5, 67, 0.28], [6.5, 64, 0.19], [6.5, 54, 0.12]], 12, valve);

  const rim = new THREE.Group();
  rim.name = "VMR V710";
  rim.add(
    silver.mesh("V710 alloy • Hyper Silver", 0xdde0e2, 0.82, 0.218),
    dark.mesh("V710 • recesses and hardware", 0x807f7f, 0.72, 0.398),
  );
  return rim;
}
