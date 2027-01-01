import * as THREE from "three";
import { mergeGeometries, mergeVertices } from "three/addons/utils/BufferGeometryUtils.js";

// Millimetres in the face of the wheel, +Z towards the driver. The shaft
// and the centre of the round horn insert are about 12 mm apart.
const column = Math.atan(.308);
const center = new THREE.Vector3(-.25, -11.8, 0);
const curvature = .00173;
const crown = (r: number) => 19 - curvature * r * r;

// The smooth cap, two narrow reveals and the rounded annulus are one
// continuous turned surface. The outer flange sits under the shroud.
function hornPad() {
  const profile = [
    [64, 8.4], [62.2, 8.6], [61.9, 9.1], [61.75, 10.5], [61.35, 10.85],
    [59, 11.85], [55, 13.25], [50, 14.6], [46.3, 15.25], [44.9, 15.3],
    [44.2, 15.08], [43.7, 14.62], [43.45, 13.9], [42.95, 13.9],
    [42.8, 15.25], [42.35, 15.72], ...[41.6, 34, 26, 18, 10, 0].map(r => [r, crown(r)]),
  ];
  const geometry = new THREE.LatheGeometry(profile.map(([r, d]) => new THREE.Vector2(r, d)), 96);
  geometry.rotateX(Math.PI / 2);
  return geometry;
}

// The four half-round chrome shoulders run into the same recessed seat.
function emblem() {
  const section = [[10.49,-.48], [10.46,.32], [10.12,.99], [9.18,1.38],
    [8.24,.99], [7.9,.32], [7.87,-.48]].map(([r, d]) => new THREE.Vector2(r, d));
  const rings = [-3, -1, 1, 3].map(i => new THREE.LatheGeometry(section, 48)
    .rotateX(Math.PI / 2).translate(i * 7.06, 0, 0));
  const geometry = mergeGeometries(rings);
  const { position, normal } = geometry.attributes;
  const n = new THREE.Vector3();
  const crossing = Math.sqrt(9.18 ** 2 - 7.06 ** 2);
  for (let i = 0; i < position.count; i++) {
    const x = position.getX(i), y = position.getY(i);
    // The intersections are a single casting. Roll both shoulders
    // into a common highlight where the two arcs meet.
    const distance = Math.hypot(Math.min(Math.abs(x), Math.abs(Math.abs(x) - 14.12)),
      Math.abs(y) - crossing);
    const roll = THREE.MathUtils.smoothstep(distance, .72, 2.8);
    position.setZ(i, position.getZ(i) + crown(Math.hypot(x, y)));
    n.fromBufferAttribute(normal, i);
    n.multiplyScalar(roll);
    n.z += 1 - roll;
    n.x += n.z * 2 * curvature * x;
    n.y += n.z * 2 * curvature * y;
    n.normalize();
    normal.setXYZ(i, n.x, n.y, n.z);
  }
  return geometry;
}

// Trace the moulded horn with its flared bell and hollow oval bulb.
// Reflect the path itself to keep the mirrored stamp's winding correct.
function horn(side: number) {
  const x = (v: number) => side * (97.2 + v);
  const path = new THREE.Shape();
  path.moveTo(x(0), 12.2);
  path.lineTo(x(.65), 12.75);
  path.bezierCurveTo(x(4), 12.78, x(10.2), 12.4, x(10.75), 15);
  path.lineTo(x(11.1), 15);
  path.lineTo(x(11.1), 8.35);
  path.lineTo(x(10.75), 8.35);
  path.quadraticCurveTo(x(10.35), 10.1, x(8.6), 10.8);
  path.bezierCurveTo(x(9.3), 7.1, x(.4), 7.55, x(1.85), 11.47);
  path.lineTo(x(.65), 11.47);
  path.lineTo(x(0), 11);
  path.closePath();
  const hole = new THREE.Path();
  hole.absellipse(x(5.15), 10.46, 2.7, 1.18, 0, 2 * Math.PI, true, 0);
  path.holes.push(hole);
  return path;
}

// Wide, low capitals on the lower lobe. Each loop is a closed contour,
// with the counters punched through before rolling the edges of the die.
function lettering() {
  const shapes: THREE.Shape[] = [];
  function glyph(x: number, ...loops: number[][]) {
    const [outline, ...holes] = loops.map(loop => {
      const points = [];
      for (let i = 0; i < loop.length; i += 2)
        points.push(new THREE.Vector2(x + loop[i], -92.4 + loop[i + 1]));
      return new THREE.Shape(points);
    });
    outline.holes.push(...holes);
    shapes.push(outline);
  }
  for (const x of [-15, 4.35]) glyph(x,
    [0,0, 2.1,4.15, 3.35,4.15, 5.5,0, 4.45,0, 4,.86, 1.5,.86, 1.05,0],
    [1.82,1.53, 3.65,1.53, 2.72,3.45]);
  glyph(-8.8, [0,0, 0,4.15, .95,4.15, .95,0]);
  const counter = [.85,2.34, 3.4,2.34, 3.68,2.6, 3.68,3.16, 3.42,3.4, .85,3.4];
  glyph(-6.85, [0,0, 0,4.15, 4,4.15, 4.55,3.64, 4.55,2.32, 4.04,1.9,
    4.55,1.5, 4.55,0, 3.68,0, 3.68,1.25, 3.38,1.57, .85,1.57, .85,0], counter);
  glyph(-1.4, [0,0, 0,4.15, 4,4.15, 4.55,3.64, 4.55,2.47, 4.04,2,
    4.55,1.54, 4.55,.52, 4,0], counter, [.85,.75, 3.44,.75, 3.68,.95, 3.68,1.35, 3.4,1.61, .85,1.61]);
  glyph(10.45, [4.6,2.92, 4.6,3.45, 4.24,3.95, 3.55,4.15, 1,4.15,
    .35,3.95, 0,3.37, 0,.8, .35,.25, 1,0, 3.6,0, 4.22,.23, 4.6,.8,
    4.6,2.28, 2.2,2.28, 2.2,1.56, 3.73,1.56, 3.73,1.08, 3.36,.75,
    1.22,.75, .88,1.06, .88,3.07, 1.22,3.4, 3.36,3.4, 3.73,3.12, 3.73,2.92]);
  return shapes;
}

function stamps() {
  const die = new THREE.ExtrudeGeometry([horn(1), horn(-1), ...lettering()], {
    depth: .34, bevelThickness: .23, bevelSize: .21, bevelSegments: 2, curveSegments: 6,
  });
  die.deleteAttribute("uv");
  die.clearGroups();
  const geometry = mergeVertices(die);
  const { position, normal } = geometry.attributes;
  const n = new THREE.Vector3();
  const tone = new THREE.Float32BufferAttribute(position.count * 3, 3);
  // Seat each stamp on its local slope, shading the short return into
  // the moulding. The lower lobe curves away on both sides of its ridge.
  for (let i = 0; i < position.count; i++) {
    const x = Math.abs(position.getX(i)), y = position.getY(i), z = position.getZ(i);
    const dx = y < 0 ? -.035 : .006, dy = y < 0 ? .11 : -.07;
    const depth = y < 0 ? 8.63 + dy * (y + 90) + dx * x
      : 12.78 + dx * (x - 103) + dy * (y - 12);
    position.setZ(i, depth + z);
    n.fromBufferAttribute(normal, i);
    n.x -= n.z * dx * Math.sign(position.getX(i));
    n.y -= n.z * dy;
    n.normalize();
    normal.setXYZ(i, n.x, n.y, n.z);
    const light = z < .34 ? .12 : 1;
    tone.setXYZ(i, light, light, light);
  }
  geometry.setAttribute("color", tone);
  return geometry;
}

// The shroud slopes away just above the insert. Lower the back of
// the arch while preserving the circular seat and both shoulder joints.
function fitArch(mesh: THREE.Mesh, pivot: THREE.Vector3) {
  const source = mesh.geometry.attributes.position;
  const position = new THREE.Float32BufferAttribute(new Float32Array(source.count * 3), 3);
  const up = new THREE.Vector3(-Math.sin(column), Math.cos(column), 0);
  const p = new THREE.Vector3();
  for (let i = 0; i < source.count; ++i) {
    p.fromBufferAttribute(source, i).sub(pivot);
    const span = 1 - THREE.MathUtils.smoothstep(Math.abs(p.z), .045, .108);
    const rise = THREE.MathUtils.smoothstep(p.dot(up), .050, .072);
    p.addScaledVector(up, -.007 * rise * span).add(pivot);
    position.setXYZ(i, p.x, p.y, p.z);
  }
  mesh.geometry.setAttribute("position", position);
}

export function steeringHub(wheel: THREE.Group) {
  for (const part of wheel.children) {
    if (part instanceof THREE.Mesh && part.material.name === "B5 wheel shroud") fitArch(part, wheel.position);
  }
  function fit(name: string, geometry: THREE.BufferGeometry, color: number, roughness: number, metalness: number) {
    const material = new THREE.MeshStandardMaterial({
      name, color, roughness, metalness, vertexColors: !!geometry.attributes.color,
    });
    const mesh = new THREE.Mesh(geometry.scale(.001, .001, .001), material);
    mesh.name = name;
    mesh.rotation.order = "ZYX";
    mesh.rotation.z = column;
    mesh.rotation.y = Math.PI / 2;
    if (name !== "Embossed horn") {
      // The seat in the donor pad is very slightly skewed relative to the shaft.
      mesh.position.copy(center).multiplyScalar(.001).applyQuaternion(mesh.quaternion);
      mesh.rotateY(-.011);
      mesh.rotateX(.008);
    }
    wheel.add(mesh);
  }
  fit("B5 horn embossing", hornPad(), 0x343437, .36, .055);
  fit("B5 steering chrome", emblem(), 0xf5f4f1, .14, .96);
  fit("Embossed horn", stamps(), 0x404041, .28, .04);
}

// Seven staggered rows of shallow depressions. Resolve the closest of two
// adjacent rows per fragment and filter the relief at driving distances.
const recesses = `
  vec2 p = padPoint;
  float radius = length(p);
  float pixel = max(length(dFdx(p)), length(dFdy(p)));
  vec2 slope = vec2(0.);
  float shade = .16 + .84*smoothstep(.1,.95,abs(radius-43.18));
  shade *= 1.-.9*smoothstep(61.2,62.1,radius);
  if (radius > 45. && radius < 61.) {
    vec2 radial = p/radius;
    float sector = atan(p.x,p.y)*(60./6.2831853);
    float pitch = radius*(6.2831853/60.);
    float row = clamp(floor((radius-47.35)/1.77),0.,5.);
    vec2 a = vec2((fract(sector+.5*row+.5)-.5)*pitch, radius-47.35-1.77*row);
    vec2 b = vec2((fract(sector+.5*row)-.5)*pitch, a.y-1.77);
    vec2 d = dot(a,a)<dot(b,b) ? a : b;
    float r = length(d);
    float edge = .16 + .35*pixel;
    float detail = 1.-smoothstep(.48,1.7,pixel);
    float hollow = 1.-smoothstep(1.06-edge,1.06+edge,r);
    slope = -.32*(radial*d.y + vec2(radial.y,-radial.x)*d.x)*hollow*detail;
    shade *= 1.-.23*mix(.35,hollow,detail);
    roughnessFactor += .045*mix(.35,hollow,detail);
  } else if (radius < 39.) {
    // Pressed pocket beneath the four polished rings. Keep the plate
    // visible through each opening, with a fine shadow around the metal.
    float x = abs(p.x);
    vec2 q = vec2(x<14.12 ? x-7.06 : x-21.18,p.y);
    float r = length(q);
    float shoulder = 1.-smoothstep(.04,.82,abs(r-12.05));
    slope = -.55*vec2(sign(p.x),1.)*q/max(r,1.)*shoulder;
    shade *= .33+.67*smoothstep(11.15,12.8,r)+.63*(1.-smoothstep(6.,8.,r));
    roughnessFactor += .04*(1.-smoothstep(34.,39.,radius));
  }
  // Fine stipple of the injection-moulded face. Filter before the
  // stipple drops below a pixel and leave the turned rim smooth.
  vec3 seed = fract(floor(p.xyx*4.)*vec3(.127,.137,.171));
  seed += dot(seed,seed.yzx+19.3);
  float grain = (fract((seed.x+seed.y)*seed.z)-.5)*(1.-smoothstep(.11,.36,pixel))
    *(1.-smoothstep(40.,42.,radius));
  roughnessFactor += .045*grain;
  shade *= 1.+.08*grain;
  normal = normalize(normal + normalMatrix*vec3(slope,0.));
`;

export function steeringFinish(material: THREE.MeshStandardMaterial) {
  if (material.name !== "B5 horn embossing") return;
  const finish = material.onBeforeCompile;
  const key = material.customProgramCacheKey();
  material.customProgramCacheKey = () => key + "/horn-pad";
  material.onBeforeCompile = (shader, renderer) => {
    finish(shader, renderer);
    shader.vertexShader = "varying vec2 padPoint;\n" + shader.vertexShader.replace(
      "#include <begin_vertex>", "#include <begin_vertex>\npadPoint=position.xy*1000.;",
    );
    shader.fragmentShader = "varying vec2 padPoint;\nuniform mat3 normalMatrix;\n" +
      shader.fragmentShader.replace("#include <normal_fragment_maps>",
        "#include <normal_fragment_maps>\n" + recesses)
        .replace("#include <opaque_fragment>", "outgoingLight *= shade;\n#include <opaque_fragment>");
  };
}
