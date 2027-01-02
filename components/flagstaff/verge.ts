import * as THREE from "three";
import { vergeCuller } from "./r5/profile-verge";
import { canopyShadow, rootOcclusion } from "./forest-shadows";
import { landform } from "./landform-switch";
import { onSideRoad } from "./road-junctions";
import { scatterCoverage } from "./scatter-coverage";
import { evergreen, maxShrubDensity, shrub, shrubDensity } from "./shrub";
import { gradeRoad, snowCover, triangulatedHeight, walkerTrailDistance } from "./terrain-grade";
import { snowField } from "./terrain-snow";
import { undergrowth } from "./undergrowth";
import { useUndergrowth } from "./undergrowth-switch";
import { grassAroundBushes } from "./bush/grounding-grass";
import { revisedVegetation } from "./vegetation-switch";
import type { Layer, World } from "./world";
import { enrichVerge, groundCover } from "./r5/ground-cover";

// Seed by map location, so the same tuft grows back after a long jump.
function generator(seed: number) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}

type Habit = "upright" | "bent" | "flattened" | "stubble" | "rosette" | "duff" | "pasture" | "tussock";

function patch(habit: Habit, mobile: boolean) {
  const seeds = { upright: 39248, bent: 29162, flattened: 1362, stubble: 7236, rosette: 33517, duff: 7623,
    pasture: 300, tussock: 8319 };
  const random = generator(seeds[habit]);
  const positions: number[] = [], uv: number[] = [], colors: number[] = [], indices: number[] = [];
  const midrib: number[] = [];
  const stalks: number[] = [];
  let blade = 0;

  // Trace a photographed blade from root to tip. Long stalks finish with
  // a seed head, old leaves fall back to the soil and crushed straw lies flat.
  function ribbon(x: number, z: number, angle: number, height: number, reach: number, width: number,
    droop: number, kind: "leaf" | "stem" | "needle" | "broad" | "shoot" = "leaf") {
    const stem = kind === "stem";
    const shoot = kind === "shoot";
    const mat = habit === "pasture";
    const i = blade++, first = indices.length;
    // Keep complete blades at their true locations across both ranges.
    // Include the standing culms in the pasture and the low outer leaves
    // of a tussock so even a side view retains the same outline.
    const keep = habit === "stubble" ? !shoot :
      mat ? i % 6 === 4 || i % 8 === 1 :
      habit !== "duff" && habit !== "rosette" && !shoot && i % 4 === 1;
    // A long straw may project to only a fraction of a pixel by the
    // handoff. Broader leaves and the close pasture need less support.
    const support = kind === "broad" ? 1 : mat || habit === "stubble" || habit === "flattened" ? 1.4 : 2.1;
    const lean = (!mat && kind === "needle" ? 0.17 : 0.98) * (random() - 0.5);
    const strip = stem ? 5 : Math.floor(random() * 8);
    const tint = mat ? 0.76 + 0.31 * random() : 0.54 + 0.54 * random();
    // Spend the extra segment where an outer blade folds back over
    // itself. A two-segment arch there reads as a sharp elbow on phones.
    const knots = stem ? (mobile ? [0, .79, .88, 1] : [0, .5, .79, .85, .93, 1]) :
      shoot || (kind === "leaf" && droop < height * .12) ? [0, 1] :
      habit === "tussock" && !mobile && droop > height * .88 ? [0, .32, .6, .84, 1] :
      mat && !mobile && droop > height * .64 ? [0, .42, .73, 1] :
      kind === "needle" || habit === "rosette" || habit === "stubble" || droop < height * (mobile ? .68 : .45) ? [0, .57, 1] :
      [0, 0.43, 0.75, 1];
    for (const t of knots) {
      const r = reach * (kind === "needle" ? t : t * (0.28 + t * 0.72));
      const a = angle + lean * t;
      const y = height * t - droop * t ** 3 - Math.min(0.044, height * 0.24);
      const light = tint * (mat ? 0.5 + 0.47 * Math.sqrt(t) : 0.27 + 0.77 * Math.sqrt(t));
      const taper = t === 1 ? 0 : stem ? (t <= .79 ? .39 : t < .9 ? 1.36 : 1.04) :
        kind === "broad" ? 0.14 + Math.sin(Math.PI * t) : 1 - 0.88 * t ** 2;
      const start = positions.length / 3;
      for (const side of [-1, 1]) {
        const w = side * width * taper;
        // The paired tips of young shoots fan out from a shared foot.
        // Keep each tip on its own midrib through the distance fade.
        const heading = shoot ? a + side * (.41 + .31 * lean) : a;
        const length = shoot ? r * (1 + side * .34) : r;
        const cx = x + length * Math.cos(heading), cz = z + length * Math.sin(heading);
        positions.push(cx - w * Math.sin(a), y + w * lean, cz + w * Math.cos(a));
        midrib.push(cx, y, cz, keep ? support : 0);
        // Reserve the top fifth of strip 5 for the ripened seed head.
        uv.push((strip + .5 + (t === 1 ? 0 : side * .44)) / 8, strip === 5 && !stem ? .76 * t : t);
        if (habit === "rosette") colors.push(light * .39, light * .68, light * .14);
        else if (stem && t > .79) colors.push(light, light * .85, light * .67);
        else if (shoot && strip === 1) colors.push(light * .76, light, light * .81);
        else colors.push(light, light * (0.86 + 0.14 * t), light * (0.72 + 0.26 * t));
      }
      // Most edges meet at one tip. The two shoots share a root edge.
      if (t > 0) indices.push(start - 2, start, start - 1);
      if (shoot && t === 1) indices.push(start - 2, start + 1, start - 1);
      if (t > 0 && t < 1) indices.push(start - 1, start, start + 1);
    }
    if (keep) for (let k = first; k < indices.length; k++) stalks.push(indices[k]);
  }

  // New growth and short broken blades around a common crown. At this
  // scale a single triangle per straight blade leaves room for several
  // neighbours to emerge through the gaps in the taller straw.
  function shoots(x: number, z: number, angle: number, height: number) {
    for (let j = 0; j < (mobile ? 2 : 3); j++) {
      const a = angle + 2.4 * j + random() * .65;
      const spread = random();
      ribbon(x + .04 * Math.cos(a), z + .04 * Math.sin(a), a,
        height * (.64 + random() * .58 - .25 * spread), .036 + .12 * spread,
        .005 + .005 * random(), 0, "shoot");
    }
  }

  // A cupped flower and a smaller, still opening bud. The pale strip of
  // the blade atlas supplies veins. Keep the pollen and leaf colours in
  // separate vertex rings so the whole plant still uses one draw.
  function flower(x: number, y: number, z: number, bud: boolean) {
    function pair(cx: number, cy: number, cz: number, dx: number, dz: number,
      v: number, red: number, green: number, blue: number) {
      const start = positions.length / 3;
      for (const side of [-1, 1]) {
        positions.push(cx + side * dx, cy, cz + side * dz);
        midrib.push(cx, cy, cz, 0);
        uv.push((5.5 + side * .32) / 8, .76 * v);
        colors.push(red, green, blue);
      }
      return start;
    }
    // Cross the strips and run them into the pollen cone. At shallow
    // angles a gap of a centimetre can leave the blossom floating.
    for (const angle of [.5, .5 + Math.PI / 2]) {
      const dx = .004 * Math.cos(angle), dz = .004 * Math.sin(angle);
      const i = pair(0, -.025, 0, dx, dz, 0, .11, .16, .047);
      pair(x, y + .011, z, dx, dz, .72, .34, .46, .092);
      indices.push(i, i + 2, i + 1, i + 1, i + 2, i + 3);
    }
    const centre = pair(x, y + .012, z, 0, 0, .82, 1.25, .90, .026);
    const petals = bud ? 4 : 6;
    const base = bud ? .004 : .008;
    const half = base * Math.tan(Math.PI / petals);
    for (let k = 0; k < petals; k++) {
      const a = k * Math.PI * 2 / petals + .37;
      const c = Math.cos(a), s = Math.sin(a);
      const reach = (bud ? .012 : .036) * (.88 + .23 * random());
      const rise = (bud ? .036 : .023) * (.8 + .4 * random()) + reach * (.3 * s - .14 * c);
      const width = bud ? .008 : .014;
      const i = pair(x + c * base, y, z + s * base, -s * half, c * half, .58, .52, .31, .09);
      const r = (base + reach) * .55;
      pair(x + c * r, y + .41 * rise, z + s * r, -s * width, c * width, .72, .75, .83, .90);
      pair(x + c * reach, y + rise, z + s * reach, 0, 0, .92, 1, 1.08, 1.16);
      indices.push(centre, i, i + 1, i, i + 2, i + 1, i + 1, i + 2, i + 3, i + 2, i + 4, i + 3);
    }
  }

  if (habit === "tussock") {
    // Behind the gravel lip last year's bunches keep a tall centre.
    // Outer blades fan out and bend back over the base. Use a mix of
    // blade strips from Grass Medium 02 even within a single clump.
    for (let i = 0; i < (mobile ? 19 : 32); i++) {
      const angle = i * 2.4 + random() * 0.6;
      const spread = i % 5 === 0 ? 1.08 : random() ** 0.65;
      const radius = 0.107 * spread;
      const h = 0.35 + 0.19 * random() - 0.17 * spread;
      ribbon(radius * Math.cos(angle), radius * Math.sin(angle), angle, h,
        0.042 + 0.27 * spread ** 2, (mobile ? 0.006 : 0.0049) + 0.004 * random(), h * spread ** 3 * 0.83);
    }
    for (let i = 0; i < 3; i++) {
      const angle = 2.4 * i + random();
      ribbon(.04 * Math.cos(angle), .04 * Math.sin(angle), angle,
        0.41 + 0.23 * random(), 0.09 + 0.16 * random(), 0.005, 0.08, "stem");
    }
    shoots(.061, .024, 1.5, .225);
    shoots(-.087, -.06, .44, .17);
  } else if (habit === "pasture") {
    // In the Walker meadow a few stalks spring back above the mat of
    // crushed leaves. Keep the curved silhouettes at grazing angles.
    for (let i = 0; i < (mobile ? 23 : 34); i++) {
      const x = (random() - 0.68) * 0.37, z = (random() - 0.5) * 0.42;
      const standing = i % 6 === 4;
      const h = (standing ? .18 : .074) + random() * .133;
      ribbon(x, z, 2.2 * (random() - 0.5), h, 0.08 + 0.155 * random(),
        .0028 + .0038 * random(), h * ((standing ? .14 : .49) + .44 * random()), "needle");
    }
  } else if (habit === "duff") {
    // Paired ponderosa needles, small curled leaves and softened edges.
    for (let i = 0; i < (mobile ? 6 : 11); i++) {
      const x = (random() - 0.5) * 0.53, z = (random() - 0.5) * 0.36;
      const a = random() * 6.28;
      if (i % 3 === 0) ribbon(x, z, a, 0.093, 0.092, 0.025, 0.069, "broad");
      else for (let j = 0; j < 2; j++) ribbon(x, z, a + j * 0.24, 0.038, 0.13 + 0.07 * random(), 0.0036, 0.032, "needle");
    }
  } else if (habit === "rosette") {
    const leaves = mobile ? 6 : 7;
    for (let i = 0; i < leaves; i++) {
      const d = i / leaves;
      ribbon(0, 0, i * 2.4 + random(), .14 + random() * .055, .046 + .15 * d, .017 + .007 * d, .14 * d, "broad");
    }
    flower(.038, .215, -.028, false);
    if (!mobile) flower(-.055, .154, .026, true);
  } else if (habit === "flattened") {
    for (let i = 0; i < (mobile ? 10 : 20); i++) {
      const height = 0.067 + 0.125 * random();
      ribbon(0.38 * (random() - 0.75), 0.6 * (random() - 0.5), 2.1 * (random() - 0.5),
        height, 0.15 + 0.26 * random(), .005 + random() * .005, height * (.52 + .33 * random()), "needle");
    }
    shoots(-.068, .17, .6, .14);
    shoots(.09, -.06, -.5, .12);
  } else if (habit === "stubble") {
    // Loose triples, with a few wider outer blades curling down into
    // last year's thatch. Keep each crown close to its ground contact.
    for (let i = 0; i < 3; i++) {
      const a = i * 2.4 + random() * .6;
      const r = i * .091;
      const x = r * Math.cos(a), z = r * Math.sin(a);
      const h = .265 - i * .05;
      shoots(x, z, a, h);
      ribbon(x, z, a, h, .14 + random() * .06, .012, h * .62, "broad");
      if (!mobile || i === 0) ribbon(x, z, a + 2.3, h * .83, .16 + random() * .09, .009, h * .51);
    }
  } else {
    const bent = habit === "bent";
    const count = mobile ? 18 : 25;
    for (let i = 0; i < count; i++) {
      const a = i * 2.4 + random();
      const spread = random();
      const h = .20 + .27 * random();
      const length = 0.05 + spread * (bent ? 0.35 : 0.18);
      const r = spread * (bent ? 0.115 : 0.062);
      ribbon(r * Math.cos(a), r * Math.sin(a), a, h, length,
        .003 + random() * .0045, h * (0.05 + spread * (bent ? 0.95 : 0.62)));
    }
    if (habit === "upright") {
      for (let i = 0; i < 4; i++) {
        const angle = 2.5 * i + 0.51;
        ribbon(0.028 * Math.cos(angle), 0.028 * Math.sin(angle), angle,
          0.38 + 0.23 * random(), 0.22 * random(), 0.004, 0.07, "stem");
      }
    }
    shoots(.059, -.06, .69, .21);
  }
  const blades = geometry(positions, uv, colors, indices);
  const axes = new THREE.Float32BufferAttribute(midrib, 4);
  blades.setAttribute("midrib", axes);
  // Shade a shallow fold across the blade without tessellating along
  // its vein. This is baked once for each template, including the petals.
  const { normal } = blades.attributes;
  const n = new THREE.Vector3(), offset = new THREE.Vector3();
  for (let i = 0; i < normal.count; i++) {
    const j = i * 3;
    offset.fromArray(positions,j).sub(n.fromBufferAttribute(axes,i));
    n.fromBufferAttribute(normal, i).addScaledVector(offset.normalize(), .32).normalize();
    normal.setXYZ(i, n.x, n.y, n.z);
  }
  // Hand off projected area to the surviving stems before dropping the
  // finer blades. The distant draw uses a subset of the exact same mesh,
  // including vertex colours, normals, wind offsets and scanned strips.
  let distant: THREE.BufferGeometry | undefined;
  if (stalks.length) {
    distant = new THREE.BufferGeometry();
    Object.assign(distant.attributes, blades.attributes);
    distant.setIndex(stalks);
  } else {
    // Flowers and fallen needles have a single range.
    for (let i = 0; i < axes.count; i++) axes.setW(i, -1);
  }
  return { blades, distant };
}

function geometry(positions: number[], uv: number[], colors: number[], indices: number[]) {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  geometry.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

// The cambium shows through at broken ends of the woody litter.
function branch() {
  const positions: number[] = [], uv: number[] = [], colors: number[] = [], indices: number[] = [];
  const points = [
    [-0.27,-0.022,-0.021,0.02], [-0.12,0.022,0,0.018], [0.068,0.023,0.04,0.013],
    [0.23,0.016,0.058,0.01], [0.35,0.012,0.15,0.004], [0.15,0.052,-0.055,0.008],
    [0.21,0.08,-0.1,0.004], [-0.045,0.016,-0.12,0.006], [0.16,0.03,-0.14,0.002],
  ];
  for (const [i, j] of [[0,1],[1,2],[2,3],[3,4],[2,5],[5,6],[1,7],[5,8]]) {
    const a = new THREE.Vector3().fromArray(points[i]);
    const b = new THREE.Vector3().fromArray(points[j]);
    const axis = b.clone().sub(a).normalize();
    const across = new THREE.Vector3().crossVectors(axis, up).normalize();
    const vertical = new THREE.Vector3().crossVectors(axis, across);
    for (let k = 0; k <= 5; k++) {
      const angle = k * Math.PI * 0.4;
      const v = positions.length / 3;
      for (const p of [i, j]) {
        const pt = new THREE.Vector3().fromArray(points[p]);
        pt.addScaledVector(across, points[p][3] * Math.cos(angle));
        pt.addScaledVector(vertical, points[p][3] * Math.sin(angle));
        positions.push(pt.x, pt.y, pt.z);
        uv.push(k * 0.02, pt.x * 0.7 + 0.5);
        const tone = j >= 4 && p === j ? 1.6 : 0.9;
        colors.push(tone, tone * 0.86, tone * 0.74);
      }
      if (k) indices.push(v - 2, v, v - 1, v - 1, v, v + 1);
    }
  }
  return geometry(positions, uv, colors, indices);
}

// A fractured chip with an irregular bevel and a partially buried foot.
function chip() {
  const random = generator(335);
  const points: number[] = [], indices: number[] = [], uv: number[] = [], colors: number[] = [];
  const count = 7;
  for (let i = 0; i < count; i++) {
    const angle = i * Math.PI * 2 / count + random() * 0.44;
    const r = 0.68 + 0.52 * random();
    for (const top of [false, true]) {
      const d = r * (top ? 0.47 + 0.29 * random() : 1);
      const x = Math.cos(angle) * d, z = Math.sin(angle) * d;
      const y = top ? 0.24 + random() * 0.33 : -0.56;
      points.push(x, y, z);
      uv.push(0.78 + 0.042 * x, 0.46 + 0.042 * z);
      const value = top ? 1 : 0.5;
      colors.push(value, value, value);
    }
    const a = i * 2, b = (a + 2) % (2 * count);
    indices.push(a, a + 1, b, b, a + 1, b + 1);
    if (i > 0 && i < count - 1) indices.push(1, b + 1, a + 1);
  }
  return geometry(points, uv, colors, indices);
}

// Match the level-four displacement used by terrain-material.ts. A single
// 32/64 px lookup per terrain vertex keeps thin litter on the visible soil
// without reading the rendered framebuffer during a scrub.
function soilRelief(world: World) {
  const image = world.texture("ground", "arm").image as HTMLImageElement;
  if (!image || typeof document === "undefined") return () => 0;
  const size = image.width >> 4;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = image.width;
  const ctx = canvas.getContext("2d");
  if (!ctx) return () => 0;
  ctx.drawImage(image, 0, 0);
  const pixels = ctx.getImageData(0, 0, image.width, image.height).data;
  const mip = new Float32Array(size * size);
  for (let row = 0; row < image.height; row++) {
    const y = (image.height - 1 - row) >> 4;
    let index = row * image.width * 4 + 2;
    for (let i = 0; i < size; i++) {
      let total = 0;
      for (let k = 0; k < 16; k++, index += 4) total += pixels[index];
      mip[y * size + i] += total;
    }
  }
  canvas.width = canvas.height = 0;
  return (x: number, z: number, distance: number) => {
    if (distance <= 4.6) return 0;
    const u = x * size / 2.51 - 0.5, v = z * size / 2.51 - 0.5;
    const i = Math.floor(u), j = Math.floor(v), mask = size - 1;
    const north = (j & mask) * size, south = ((j + 1) & mask) * size;
    const west = i & mask, east = (i + 1) & mask;
    const a = THREE.MathUtils.lerp(mip[north + west], mip[north + east], u - i);
    const b = THREE.MathUtils.lerp(mip[south + west], mip[south + east], u - i);
    const h = THREE.MathUtils.lerp(a, b, v - j) / (256 * 255) - 0.5;
    return h * 0.14 * THREE.MathUtils.smoothstep(distance, 4.6, 6);
  };
}

// Six patches of fallen litter and two cells of evergreen cutouts. The
// same shader serves both. Pick the drifts by position so culling or
// reversing direction cannot reshuffle the texture under a tree.
function fallenLeaves(world: World) {
  const material = new THREE.MeshStandardMaterial({
    map: world.texture("litter", "color"),
    normalMap: world.texture("litter", "normal"),
    normalScale: new THREE.Vector2(0.72, 0.72),
    transparent: true, alphaTest: 0.055, depthWrite: false, roughness: 0.92,
  });
  material.onBeforeCompile = shader => {
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", `
        #include <common>
        uniform sampler2D map;
        attribute float vergeCover;
        varying vec2 vLeafCover;
      `)
      .replace("#include <uv_vertex>", `
        #include <uv_vertex>
        if (uv.x < 0.) {
          vMapUv = vec2(-uv.x, uv.y);
        } else {
          vec2 cell = mod(floor(instanceMatrix[3].xz * 24.), vec2(4.,2.));
          if (cell.y < .5) cell.x -= mod(cell.x,2.);
          vMapUv = (cell + mix(vec2(.02),vec2(.98),uv)) / vec2(4.,2.);
        }
        vNormalMapUv = vMapUv;
      `)
      .replace("#include <begin_vertex>", `
        #include <begin_vertex>
        // The centre of each low evergreen mound is shaded by its own
        // runners. Keep the exposed tips bright where they face the sky.
        vLeafCover = vec2(vergeCover, uv.x < 0. ? .48 + .52 * smoothstep(.015,.16,position.y) : 1.);
        if (uv.x >= 0.) transformed.y += .034 * textureLod(map, vMapUv, 3.).a - .008;
      `);
    shader.fragmentShader = "varying vec2 vLeafCover;\n" + shader.fragmentShader.replace("#include <map_fragment>", `
      #include <map_fragment>
      diffuseColor.a = smoothstep(.11, .69, diffuseColor.a) * vLeafCover.x;
      diffuseColor.rgb *= vLeafCover.y;
    `);
  };
  return material;
}

interface Sample {
  position: THREE.Vector3;
  contact?: number;
  footprint?: number[];
  reach?: number;
  horizon?: number;
  slot?: number;
  batch?: THREE.InstancedMesh;
  cover?: number;
  rotation: THREE.Quaternion;
  alignment: number;
  scale: THREE.Vector3;
  tint: THREE.Color;
  type: Habit | "chip" | "branch" | "leaves" | "scrub" | "thicket" | "juniper" | "bearberry";
}

const tile = 5;
const up = new THREE.Vector3(0, 1, 0);

// Give every kind of ground cover the same storage layout, including
// the cached values populated later in the per-frame visibility loop.
function sampleAt(type: Sample["type"], x: number, y: number, z: number, angle: number, alignment: number,
  scale: THREE.Vector3, tint: THREE.Color, reach?: number): Sample {
  return {
    position: new THREE.Vector3(x, y, z),
    rotation: new THREE.Quaternion().setFromAxisAngle(up, angle),
    alignment, scale, tint, type, reach, horizon: undefined,
    contact: undefined, footprint: undefined, slot: undefined, batch: undefined, cover: 0,
  };
}

// March thaw. Let the first flowers open on exposed lower banks, in
// small patches of lilac and ivory between last year's grass stems.
function thaw(y: number, snow: number, shade: number, rocky: number) {
  return (1 - THREE.MathUtils.smoothstep(snow, .025, .21))
    * (1 - THREE.MathUtils.smoothstep(y, 1870, 2100)) * (1 - shade) * (1 - rocky);
}

function bloom(plant: Sample, patch: number) {
  const pale = THREE.MathUtils.smoothstep(patch, .62, 1.63);
  const light = plant.tint.g;
  plant.tint.setRGB(.73 + .41 * pale, .56 + .64 * pale, 2.02 - .69 * pale).multiplyScalar(light);
  plant.type = "rosette";
  plant.alignment = .46;
  plant.scale.y = .35 + .78 * plant.scale.y;
}

// Adjacent tiles share corner values so patches of standing straw can
// run across their edges. One value per corner, in the range [-2, 2).
function shelter(i: number, j: number) {
  const seed = Math.imul(i, 73856093) ^ Math.imul(j, 19349663);
  return Math.imul(seed ^ (seed >>> 16), 0x85ebca6b) / 1073741824;
}

// Before sampling the DEM, bound the possible heights inside the camera
// frustum above each tile. Allow for the tile diagonal, offsets from each
// cluster centre and the 0.9 m sphere used for individual plants.
function columnVisible(planes: THREE.Plane[], x: number, z: number, stamp: boolean) {
  // Give the contact map an extra metre while it's being stamped. The
  // eye can move between stamps, even if the map origin hasn't shifted.
  const radius = Math.SQRT1_2 * tile + 0.81 + 0.9 + (stamp ? 1 : 0);
  let bottom = -Infinity, top = Infinity;
  for (const { normal, constant } of planes) {
    const d = normal.x * x + normal.z * z + constant + radius;
    if (normal.y > 0) bottom = Math.max(bottom, -d / normal.y);
    else if (normal.y < 0) top = Math.min(top, -d / normal.y);
    else if (d < 0) return false;
    if (bottom > top) return false;
  }
  return true;
}

export async function verge(world: World, samples = 0): Promise<Layer> {
  const { scene, mobile, camera } = world;
  const height = gradeRoad(world);
  const relief = soilRelief(world);
  // Nearby stems share corners of the 0.5 m grid. Keep a 64 m square of
  // recent heights, tagged with their map coordinates to allow large seeks.
  const corners = new Float64Array(128 * 128);
  const tags = new Int32Array(corners.length).fill(-2147483648);
  const triangle = triangulatedHeight(world, (x, z) => {
    const i = x * 2, j = z * 2;
    const slot = (i & 127) + (j & 127) * 128;
    const tag = i * 65536 + j;
    if (tags[slot] === tag) return corners[slot];
    const road = world.nearest(x, z);
    tags[slot] = tag;
    corners[slot] = height(x, z, road) + relief(x, z, road?.distance ?? 25);
    return corners[slot];
  });
  const roots = rootOcclusion(world);
  const canopy = await canopyShadow(world);
  // Baked slices carry the cover beyond the blades. Phones, which have
  // no blade shadows to save, and headless checks without a renderer
  // keep the full blade path.
  const grown = useUndergrowth && !mobile && !!world.renderer;
  // Place cover against the snow the terrain draws.
  const visualSnow = grown && landform ? (await snowField(world).catch(() => null))?.visual : undefined;
  const baked = grown ? await groundCover(world, canopy, visualSnow, samples, triangle) ?? await undergrowth(world, canopy, visualSnow, samples) : undefined;
  const { width, height: rows, data } = canopy.image;
  const boundsMap = canopy.userData.bounds as THREE.Vector4;
  function shadeAt(x: number, z: number) {
    const i = Math.floor((x - boundsMap.x) / boundsMap.z * width);
    const j = Math.floor((z - boundsMap.y) / boundsMap.w * rows);
    if (!data || i < 0 || j < 0 || i >= width || j >= rows) return 0;
    return 1 - data[(j * width + i) * 2 + 1] / 255;
  }

  let occlusionVersion = -1;
  const grass = new THREE.MeshLambertMaterial({
    map: world.texture("straw", "color"), side: THREE.DoubleSide, vertexColors: true,
  });
  // Thin each blade around its full 3D curve. A flat centreline at y = 0
  // makes every stem grow vertically out of the ground as the car nears it.
  function taperBlades(shader: THREE.WebGLProgramParametersWithUniforms, shadow = false) {
    shader.uniforms.windTime = world.windTime;
    shader.vertexShader = shader.vertexShader.replace("#include <common>", `
      #include <common>
      uniform float windTime;
      attribute vec4 midrib;
      attribute float vergeCover;
    `).replace("#include <begin_vertex>", `
      #include <begin_vertex>
      // 1 → .5 hands coverage to the persistent stalks, .5 → 0 fades
      // those stalks at the horizon. Retire the precise shadow on the
      // first ramp, leaving only the soft footprint at long range.
      float dense = max(0., 2. * vergeCover - 1.);
      float distant = 1. - abs(2. * vergeCover - 1.);
      float width = midrib.w < 0. ? vergeCover : dense${shadow ? "" : " + distant * midrib.w"};
      transformed = mix(midrib.xyz, transformed, width);
      // One slow wave crosses the bank. Tilt the tallest tips about
      // a centimetre and leave the roots and flattened litter still.
      // Transform the world breeze into each rotated clump's axes.
      float freeHeight = max(0., midrib.y - .055);
      float phase = dot(instanceMatrix[3].xz, vec2(.84,.47)) + midrib.x;
      float gust = sin(phase - 1.65 * windTime) * smoothstep(0., 1., windTime);
      vec3 wind = vec3(.037, 0., .021) * mat3(instanceMatrix);
      transformed += wind * (gust * freeHeight * freeHeight * min(1., width));
    `);
  }
  if (revisedVegetation) grass.userData.foliageTaps = 6;
  const bladeDepth = new THREE.MeshDepthMaterial();
  bladeDepth.onBeforeCompile = shader => taperBlades(shader, true);
  // Light also passes through dried blades. Reuse the shadowed sun term on
  // the reverse side to keep the translucence in step with the time of day.
  grass.onBeforeCompile = shader => {
    taperBlades(shader);
    shader.fragmentShader = shader.fragmentShader.replace("#include <lights_lambert_pars_fragment>", `
      #include <lights_lambert_pars_fragment>
      void illuminateBlade(IncidentLight light, vec3 p, vec3 n, vec3 eye, vec3 coat,
                           LambertMaterial leaf, inout ReflectedLight result) {
        RE_Direct_Lambert(light, p, n, eye, coat, leaf, result);
        light.color *= vec3(.54, .48, .38);
        RE_Direct_Lambert(light, p, -n, eye, coat, leaf, result);
      }
      #undef RE_Direct
      #define RE_Direct illuminateBlade
    `);
  };
  const stone = new THREE.MeshStandardMaterial({
    map: world.texture("rock", "color"), normalMap: world.texture("rock", "normal"),
    roughnessMap: world.texture("rock", "arm"), normalScale: new THREE.Vector2(0.52, 0.52),
    flatShading: true, vertexColors: true,
  });
  const wood = new THREE.MeshStandardMaterial({
    map: world.texture("bark", "color"), normalMap: world.texture("bark", "normal"),
    roughnessMap: world.texture("bark", "arm"), vertexColors: true,
  });
  const litterDepth = new THREE.MeshDepthMaterial();
  for (const material of [stone, wood, litterDepth]) {
    scatterCoverage(material, material === litterDepth ? 0 : samples, "vergeCover", "attribute float vergeCover;");
  }
  const radius = mobile ? 22 : 36;
  const bladeReach = baked ? .85 : 1;
  function instances(name: string, geometry: THREE.BufferGeometry, material: THREE.Material,
    limit: number, distant = false) {
    const mesh = new THREE.InstancedMesh(geometry, material, limit);
    const coverage = new THREE.InstancedBufferAttribute(new Float32Array(limit), 1);
    geometry.setAttribute("vergeCover", coverage.setUsage(THREE.DynamicDrawUsage));
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(limit * 3), 3);
    mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    mesh.name = name;
    mesh.count = 0;
    mesh.frustumCulled = false;
    mesh.receiveShadow = true;
    // Small plants leave their contact footprint and skip the shadow map.
    mesh.castShadow = !mobile && !material.transparent && !distant && !baked;
    if (mesh.castShadow) mesh.customDepthMaterial = material === grass ? bladeDepth : litterDepth;
    scene.add(mesh);
    return {
      mesh, coverage, slots: [] as Sample[],
      incoming: new Array<Sample | undefined>(limit), added: 0, ordered: material.transparent,
    };
  }
  function batch(name: string, model: THREE.BufferGeometry | ReturnType<typeof patch>, material: THREE.Material,
    range: number, contact: { radius: number; strength: number }, limit = mobile ? 480 : 1600, distantLimit = limit) {
    const blades = model instanceof THREE.BufferGeometry ? model : model.blades;
    const distant = model instanceof THREE.BufferGeometry || !model.distant ? undefined
      : instances(name + " · stems", model.distant, material, distantLimit, true);
    return { ...instances(name, blades, material, limit), range, contact, distant };
  }
  const grassBase = { radius: .36, strength: baked ? .8 : .69 };
  const brushBase = { radius: .18, strength: .69 };
  const lowBase = { radius: .32, strength: .39 };
  const floor = fallenLeaves(world);
  const batches = {
    bent: batch("Dry grass", patch("bent", mobile), grass, 1, grassBase),
    upright: batch("Bunchgrass", patch("upright", mobile), grass, 1, grassBase),
    tussock: batch("Shoulder tussocks", patch("tussock", mobile), grass, 1, grassBase),
    chip: batch("Loose granite", chip(), stone, .53, { radius: 1.2, strength: .39 }),
    flattened: batch("Winter thatch", patch("flattened", mobile), grass, .75, lowBase),
    rosette: batch("Early wildflowers", patch("rosette", mobile), grass, .8, lowBase),
    duff: batch("Fallen needles", patch("duff", mobile), grass, .48, lowBase),
    branch: batch("Deadwood", branch(), wood, .56, lowBase),
    stubble: batch("Grass stubble", patch("stubble", mobile), grass, .82, { radius: .32, strength: .45 }),
    leaves: batch("Windblown leaves", new THREE.PlaneGeometry(0.34, 0.34, 8, 8)
      .rotateX(-Math.PI / 2), floor, .46, { radius: .17, strength: .39 }),
    bearberry: batch("Bearberry runners", evergreen(mobile, false), floor, .74, lowBase, 128),
    juniper: batch("Low juniper", evergreen(mobile, true), floor, .83, lowBase, 128),
    pasture: batch("Frosted pasture", patch("pasture", mobile), grass, .47,
      { radius: .32, strength: .19 }, mobile ? 768 : 2304, mobile ? 1536 : 6144),
    scrub: batch("Foothill scrub", shrub(mobile, false), wood, .98, brushBase, 192),
    thicket: batch("Dormant thickets", shrub(mobile, true), wood, .98, brushBase, 192),
  };
  const groups = Object.values(batches).flatMap(g => g.distant ? [g, g.distant] : [g]);
  if (baked) {
    for (const g of [batches.scrub, batches.thicket]) { scene.remove(g.mesh); g.mesh.dispose(); g.mesh.geometry.dispose(); }
    // Ground litter lies under the blended cover.
    for (const g of [batches.leaves, batches.bearberry, batches.juniper]) g.mesh.renderOrder = -4;
  }

  function populate(i: number, j: number): Sample[] {
    const seed = Math.imul(i, 73856093) ^ Math.imul(j, 19349663);
    const random = generator(seed);
    const meadow = generator(seed ^ 89895237);
    const fringe = generator(seed ^ 408291);
    const edge = generator(seed ^ 9475123);
    const brush = generator(seed ^ 3381197);
    const runner = generator(seed ^ 82726);
    const samples: Sample[] = [];
    const patchiness = 0.36 + 0.64 * random();
    const nw = shelter(i, j), ne = shelter(i + 1, j);
    const sw = shelter(i, j + 1), se = shelter(i + 1, j + 1);
    let cx = 0, cz = 0, sheltered = 0;
    for (let n = 0; n < (mobile ? 88 : 144); n++) {
      if (n % 4 === 0) {
        const u = random(), v = random();
        cx = tile * (i + u);
        cz = tile * (j + v);
        sheltered = THREE.MathUtils.lerp(THREE.MathUtils.lerp(nw, ne, u), THREE.MathUtils.lerp(sw, se, u), v);
      }
      const x = cx + 1.35 * (random() - 0.5), z = cz + 0.86 * (random() - 0.5);
      // Foot traffic keeps the Panorama kiosk entrance clear.
      if ((x - 4.5) ** 2 + (z - 1553) ** 2 < 4) continue;
      const road = world.nearest(x, z);
      if (!road || road.distance < 4.4 || road.distance > 22 || onSideRoad(x, z, 0.25)) continue;
      const pasture = THREE.MathUtils.smoothstep(road.s, 10600, 11800);
      if (pasture && walkerTrailDistance(x, z) < 0.22 + 0.16 * meadow()) continue;
      const y = height(x, z, road);
      const dx = world.height(x + 0.5, z) - world.height(x - 0.5, z);
      const dz = world.height(x, z + 0.5) - world.height(x, z - 0.5);
      const slope = Math.hypot(dx, dz);
      const shoulder = 1 - THREE.MathUtils.smoothstep(road.distance, 4.4, 6.1);
      const rocky = THREE.MathUtils.smoothstep(slope, 0.45, 1.35);
      const snow = visualSnow ? visualSnow(x, y, z, road) : snowCover(world, x, y, z);
      const shade = shadeAt(x, z);
      // Wind dries exposed shoulders. In sheltered swales last year's bent
      // stalks and patches of dormant foliage survive between the snow.
      const wind = Math.sin(z * 0.75 + x * 0.23) + Math.sin(x * 1.35 + z * 0.47);
      const cover = (1 - 0.88 * snow) * (1 - rocky * 0.74);
      // A separate stream keeps the scrub out of the stone and flower
      // sequence. Give the wider crowns extra room beside the paths.
      const roll = road.distance > 5.1 && !baked ? brush() / (mobile ? 1.5 : 1) : 1;
      if (roll < maxShrubDensity && roll < shrubDensity(road.s, road.distance, y, slope, snow, shade, sheltered) &&
          !onSideRoad(x, z, .83) && walkerTrailDistance(x, z) > .84 &&
          (x - 4.5) ** 2 + (z - 1553) ** 2 > 8 &&
          !(road.s > 11945 && road.s < 11960 && road.lateral > 0 && road.lateral < 10)) {
        const thicket = brush() < .34 + .49 * shade + .13 * sheltered;
        const size = .55 + .7 * brush();
        samples.push(sampleAt(thicket ? "thicket" : "scrub", x, y, z, 2 * Math.PI * brush(), .29,
          new THREE.Vector3(.7 + .35 * brush(), 1, .76 + .26 * brush()).multiplyScalar(size),
          new THREE.Color(1, thicket ? .89 : 1, thicket ? .81 : 1).multiplyScalar(.65 + .75 * brush())));
      }
      // Creeping evergreens retain some colour while the higher scrub
      // is still bare. Break up the mounds with wind, soil and snow cover.
      const mat = runner() / (mobile ? 1.4 : 1);
      if (mat < .076 && road.distance > 4.97 && road.distance < 13 && snow < .6 && slope < 1) {
        const pocket = THREE.MathUtils.smoothstep(.48 * wind - sheltered + .62 * shade, -.25, 1.32);
        const growth = (.002 + .072 * pocket * pocket) * (1 - rocky) * (1 - .74 * pasture)
          * (1 - snow) ** 2 * THREE.MathUtils.smoothstep(road.distance, 4.97, 5.94);
        if (mat < growth && !onSideRoad(x, z, .73) && walkerTrailDistance(x, z) > .78 &&
            (x - 4.5) ** 2 + (z - 1553) ** 2 > 8) {
          const juniper = runner() < .46 + .38 * slope - .4 * shade;
          const size = (.65 + .73 * runner()) * (1 - .34 * snow);
          const tint = juniper ? new THREE.Color(1.27,1.19,.69)
            : new THREE.Color(1.06 + .37 * runner(), 1.15 + .14 * shade, .78);
          const scale = new THREE.Vector3(.92 + .37 * runner(), .7 + .62 * runner(), .9 + .27 * runner());
          samples.push(sampleAt(juniper ? "juniper" : "bearberry", x, y, z, runner() * 2 * Math.PI, .92,
            scale.multiplyScalar(size), tint.multiplyScalar((.81 + .55 * runner()) * (1 - .24 * shade))));
        }
      }
      // Bent straw catches along the irregular gravel lip. Share the
      // cluster centres with taller plants but give the shorter layer
      // its own offsets and random stream so the stones never move.
      if (road.distance > 4.58 && road.distance < 7.6 && snow < .78) {
        const patch = THREE.MathUtils.smoothstep(sheltered + .53 * wind - .26 * dz, -1, .82);
        const lip = 1 - THREE.MathUtils.smoothstep(road.distance, 4.9 + .59 * patch, 5.7 + 1.9 * patch);
        const soil = 1 - THREE.MathUtils.smoothstep(slope * (1 - .5 * shoulder), .5, 1.11);
        // In the open meadows some taller grass persists in the lee of
        // the bank even where the field beyond it has been pressed flat.
        const lee = THREE.MathUtils.smoothstep(road.s, 10100, 10800) * (1 - shade) * (1 - snow);
        const growth = lip * soil * (1 - .68 * shade) * (1 - snow) * (1 - .49 * snow)
          * (.14 + .79 * patch + .18 * lee);
        if (edge() < growth) {
          const ox = x + .24 * (edge() - .5), oz = z + .24 * (edge() - .5);
          const flat = edge() < .55 - .26 * patch + .36 * snow;
          const spring = thaw(y, snow, shade, rocky) * patch * edge();
          const straw = (.76 + .43 * edge()) * (1 - .24 * shade);
          const lift = (1 - .55 * snow) * (1 + lee * (.34 + .6 * patch));
          samples.push(sampleAt(flat ? "flattened" : "stubble", ox, y, oz,
            flat ? .64 * wind + edge() : 2 * Math.PI * edge(), 1,
            new THREE.Vector3(.87 + edge() * .55, (.65 + edge() * .74) * lift, .88 + .53 * edge()),
            new THREE.Color(1.12 - spring * .34, 1.08 + .16 * spring + .14 * lee, 1.02 - .16 * spring + .26 * snow + .3 * lee)
              .multiplyScalar(straw), radius * (.52 + edge() * .18)));
        }
      }
      // The downhill view past Panorama Point shows strips of blond grass
      // on the low banks, interrupted by exposed soil, shade and cut rock.
      // Follow the undulating lip on both sides, thinning on the upper climb.
      let tuft = false;
      if (road.s < 5200 && road.distance < 9 && slope < 1.25) {
        const pocket = THREE.MathUtils.smoothstep(sheltered + 0.32 * wind, -1.25, 0.75);
        const strip = 1 - THREE.MathUtils.smoothstep(road.distance, 4.85, 6.1 + 2.9 * pocket);
        const lower = 1 - THREE.MathUtils.smoothstep(road.s, 2900, 5200);
        const soil = 1 - THREE.MathUtils.smoothstep(slope * (1 - 0.55 * shoulder), 0.43, 0.92);
        const growth = strip * lower * soil * (1 - snow) * (1 - 0.55 * shade);
        const density = fringe();
        if (density < growth * (0.31 + 0.55 * pocket)) {
          const spread = 0.74 + 0.65 * fringe();
          const size = (0.62 + 0.56 * fringe()) * (0.64 + 0.48 * pocket) * (1 - 0.36 * snow);
          const straw = 0.72 + 0.41 * fringe() + 0.1 * wind;
          // The same bank carries flattened copper-coloured outer
          // bunches and paler, taller plants in the sheltered hollows.
          const dry = (1 - pocket) * (1 - snow);
          const plant = sampleAt("tussock", x, y, z, fringe() * 2 * Math.PI, .24,
            new THREE.Vector3(spread + .1 * dry, size, .72 + .6 * fringe()),
            new THREE.Color(1.07 + .10 * dry, 1.08 + .22 * fringe() - .30 * dry, 1.12 - .39 * dry)
              .multiplyScalar(straw));
          if (density < .065 * growth * pocket * thaw(y, snow, shade, rocky)) bloom(plant, wind + sheltered);
          samples.push(plant);
          tuft = true;
        }
      }
      const field = pasture * (1 - rocky) * (1 - shade) * (1 - 0.26 * shoulder);
      if (field > 0 && meadow() < field * (1.12 - 0.37 * snow)) {
        const frost = .74 + .35 * meadow() + wind * .04;
        const exposed = THREE.MathUtils.smoothstep(wind - sheltered, -.8, 1.7) * (1 - snow);
        samples.push(sampleAt("pasture", x, y, z, wind * .70 + meadow() * 2.3, 1,
          new THREE.Vector3(.98 + meadow() * .56, .61 + meadow() * .64 - .22 * exposed, 1.04 + meadow() * .59),
          new THREE.Color(1.22, 1.65 - .22 * exposed, 2.14 - .75 * exposed).multiplyScalar(frost)));
      }
      const granite = THREE.MathUtils.smoothstep(road.s, 2260, 2470)
        * (1 - THREE.MathUtils.smoothstep(road.s, 4500, 4810));
      const loose = random() < 0.09 + 0.52 * shoulder + 0.4 * rocky + granite * slope * 0.34;
      const debris = !loose && random() < 0.085 + shade * 0.79;
      const habitat = loose ? 0.95 * (1 - snow) : debris ? (1 - snow) * (1 - 0.55 * rocky)
        : cover * (0.36 + patchiness * 0.6 + wind * 0.18) * (1 - 0.83 * field);
      if (random() > habitat) continue;

      const choice = random();
      let type: Sample["type"];
      if (loose) type = "chip";
      else if (debris) type = choice < 0.15 ? "branch" : choice < 0.55 ? "leaves" : "duff";
      else if (choice < (0.078 + shade * 0.12) * (1 - snow) * (1 - rocky)) type = "rosette";
      else if (choice < 0.38 + 0.17 * snow) type = "flattened";
      else if (choice < 0.58) type = "stubble";
      else type = choice < 0.84 ? "bent" : "upright";
      const groundHugging = type !== "bent" && type !== "upright";
      const size = loose ? 0.018 + 0.089 * random() ** 3
        : (0.46 + 0.85 * random()) * (1 - 0.42 * shoulder) * (1 - 0.34 * field);
      const angle = (type === "flattened" && random() > 0.3) ? wind + random() : Math.PI * 2 * random();
      const slopeWeight = groundHugging ? 1 : 0.23 + 0.33 * random();
      const fade = 0.72 + 0.39 * random() + 0.07 * wind;
      const tint = loose ? new THREE.Color(1.38, 1.62, 1.83)
        : type === "rosette" ? new THREE.Color(0.57 + 0.24 * random(), 0.82 + 0.20 * random(), 0.81)
        : type === "duff" ? new THREE.Color(0.59, 0.45, 0.37)
        : type === "leaves" ? new THREE.Color(1.54, 1.43, 1.35)
        : new THREE.Color(1, 0.94 + random() * 0.22, 0.80 + 0.47 * random());
      const stretch = loose ? 1 : 0.72 + random() * 0.72;
      const scale = new THREE.Vector3(0.87 + random() * 0.54, 0.58 + random() * 0.69, stretch).multiplyScalar(size);
      if (tuft) continue; // Preserve the seeded sequence without doubling up on these roots.
      // Keep taller straw in sheltered pockets near the lip. The scan
      // supplies small stones under it. Cull after the last random draw
      // so the other roots and their fade distances stay put.
      if (shoulder > 0) {
        const clump = shoulder * cover * THREE.MathUtils.smoothstep(sheltered, -1, 0.4);
        if (loose && size < 0.018 + 0.027 * clump) continue;
        if (!groundHugging || type === "stubble") scale.y *= 1 + 0.72 * clump;
      }
      const plant = sampleAt(type, x, y, z, angle, slopeWeight, scale, tint.multiplyScalar(fade * (1 - .22 * shade)));
      // Keep the same seeded roots through all passes. Where snow lingers
      // the low plants have only basal leaves mixed in with dry stubble.
      if (type === "rosette" || type === "stubble") {
        const warmth = thaw(y, snow, shade, rocky);
        const pocket = THREE.MathUtils.smoothstep(sheltered - .45 * dz, -.85, .75);
        if (type === "rosette" && warmth * (.19 + .81 * pocket) > .24) {
          bloom(plant, wind + sheltered);
        } else {
          if (type === "rosette") scale.y *= .68;
          plant.type = "stubble";
          tint.r *= 1 - .24 * warmth;
          tint.g *= 1 + .16 * warmth;
          tint.b *= 1 - .20 * warmth;
        }
      } else if (debris) {
        // Hollow floors stay damp and dark. Litter in sunny gaps
        // bleaches towards the old grass.
        if (type === "leaves") {
          const bed = (1 - shoulder) * (1 - rocky) * (1 - snow);
          scale.x *= 1 + bed * (.27 + .39 * shade);
          scale.z *= 1 + bed * (.13 + .24 * shade);
        }
        tint.g *= .88 + .22 * patchiness;
        tint.b *= .76 + .33 * patchiness;
        tint.multiplyScalar(1.08 - .32 * shade);
      }
      samples.push(plant);
    }
    if (!baked) return samples;
    return grassAroundBushes(world, enrichVerge(world, samples, i * tile, j * tile, tile, (kind, x, y, z, angle, align, sx, sy, sz, r, g, b, reach) =>
      Object.assign(sampleAt(kind, x, y, z, angle, align, new THREE.Vector3(sx, sy, sz), new THREE.Color(r, g, b), reach), { footprint: [] })), i * tile, j * tile, tile, (kind, x, y, z, angle, align, sx, sy, sz, r, g, b) =>
      sampleAt(kind, x, y, z, angle, align, new THREE.Vector3(sx, sy, sz), new THREE.Color(r, g, b)));
  }

  // Include the entire transition plus the two metres of variation in
  // the original grass range. Close-up grass and stones stay in place.
  const horizon = 1.5 * radius + 2;
  const span = Math.ceil(horizon / tile);
  const frustum = new THREE.Frustum(), matrix = new THREE.Matrix4();
  const lastView = new THREE.Matrix4();
  let hadMirrors = false;
  const bounds = new THREE.Sphere(new THREE.Vector3(), 0.9);
  const forward = new THREE.Vector3();
  const slope = new THREE.Vector3(), tilt = new THREE.Quaternion();
  // A bounded rolling grid holds the last set of plants even when the
  // camera pans away. Tag each cell so long jumps need no special case.
  const stride = span * 2 + 1;
  const tiles = new Array<Sample[]>(stride * stride);
  const tileKeys = new Int32Array(tiles.length).fill(-2147483648);
  type Kind = (typeof batches)[Sample["type"]];
  function measure(sample: Sample, group: Kind = batches[sample.type], limit = radius * group.range) {
    const { range } = group;
    const variation = (sample.scale.x * 101 + sample.scale.z * 37) % 1;
    const reach = (sample.reach ?? limit + (range === 1 ? 2 : limit * .71 * (1 - range)) * variation)
      * (group.distant ? bladeReach : 1);
    const perennial = group === batches.bearberry || group === batches.juniper ||
      group === batches.scrub || group === batches.thicket;
    sample.reach = group.distant ? (baked ? .65 : .88) * reach : reach;
    sample.horizon = group.distant || perennial ? reach + radius * (.27 + .23 * variation) : reach;
  }
  function seat(sample: Sample) {
    sample.contact = triangle(sample.position.x, sample.position.z, slope);
    slope.set(-slope.x * sample.alignment, 1, -slope.z * sample.alignment).normalize();
    sample.rotation.premultiply(tilt.setFromUnitVectors(up, slope));
  }
  const culler = vergeCuller<Sample>(mobile, radius, batches, roots, measure, seat);
  return {
    update(_s, rear, cut) {
      baked?.update?.(_s, rear, cut);
      const { position } = camera;
      const cx = Math.floor(position.x / tile), cz = Math.floor(position.z / tile);
      // Reuse the forest's slope-corrected contact map. Stamp the overlap
      // beyond the camera edges too so turning into a corner won't reveal
      // a missing shadow or an abrupt change in snow around the same plant.
      const stamp = roots.texture.version !== occlusionVersion;
      occlusionVersion = roots.texture.version;
      camera.getWorldDirection(forward);
      matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      // Parked with the same view, the wind uniform alone moves the tips.
      if (!stamp && !rear && !hadMirrors && lastView.equals(matrix)) return;
      hadMirrors = !!rear;
      lastView.copy(matrix);
      frustum.setFromProjectionMatrix(matrix);
      for (const group of groups) group.mesh.count = group.added = 0;
      culler?.begin(position, frustum, rear, stamp, cut);
      for (let i = cx - span; i <= cx + span; i++) {
        const row = ((i % stride + stride) % stride) * stride;
        for (let j = cz - span; j <= cz + span; j++) {
          const x = (i + 0.5) * tile, z = (j + 0.5) * tile;
          const dx = x - position.x, dz = z - position.z;
          if (dx * dx + dz * dz > (horizon + tile) ** 2) continue;
          const ahead = dx * forward.x + dz * forward.z >= -tile - 1 && columnVisible(frustum.planes, x, z, stamp);
          if (!ahead && !rear?.views.some(v => columnVisible(v.frustum.planes, x, z, stamp))) continue;
          const key = i * 65536 + j;
          const cell = row + (j % stride + stride) % stride;
          if (tileKeys[cell] !== key) {
            tiles[cell] = populate(i, j);
            tileKeys[cell] = key;
          }
          if (culler) { culler.tile(cell, tiles[cell]); continue; }
          for (const sample of tiles[cell]) {
            const group = batches[sample.type];
            const { range } = group;
            const dx = sample.position.x - position.x, dz = sample.position.z - position.z;
            const distanceSq = dx * dx + dz * dz;
            // Stagger the transition of short plants and loose material.
            // Use existing variation so this never changes the sequence of
            // random draws, the root positions or the full-size near range.
            const limit = radius * range;
            if (sample.horizon === undefined) measure(sample, group, limit);
            if (distanceSq >= sample.horizon! ** 2) continue;
            const distance = Math.sqrt(distanceSq);
            const reach = sample.reach!;
            const sparse = group.distant && distance >= reach;
            const target = sparse ? group.distant! : group;
            const { mesh } = target;
            if (mesh.count === mesh.instanceMatrix.count) continue;
            const start = Math.min(limit, reach) * .60;
            const fade = 1 - THREE.MathUtils.smoothstep(distance, group.distant ? reach : start, sample.horizon!);
            if (fade < .01) continue;
            bounds.center.copy(sample.position);
            if (stamp) {
              const { radius, strength } = group.contact;
              sample.footprint ??= roots.footprint(sample.position.x, sample.position.z, radius * sample.scale.z, strength);
              roots.plant(sample.footprint, distance, fade);
            }
            if (!frustum.intersectsSphere(bounds) && !rear?.intersectsSphere(bounds)) continue;
            // Cache the fine grid contact only after the sample enters view.
            // On the cut slope even 2 cm can leave a pebble hanging in air.
            if (sample.contact === undefined) seat(sample);
            mesh.count++;
            const fine = group.distant ? 1 - THREE.MathUtils.smoothstep(distance,start,reach) : 0;
            sample.cover = Math.fround(group.distant ? .5 * (fade + fine) : fade);
            sample.batch = mesh;
            if (cut || target.ordered || sample.slot === undefined || target.slots[sample.slot] !== sample)
              target.incoming[target.added++] = sample;
          }
        }
      }
      culler?.end();
      for (const { mesh, coverage, slots, incoming, added, ordered } of groups) {
        // Reuse opaque instances in-place. Fill vacated slots with new
        // arrivals, then survivors from the tail if the batch shrank.
        // Blended leaves keep their original draw order. On a camera cut
        // restore seed order for opaque blades too, so equal-depth tips
        // resolve identically from either approach to the same station.
        const transforms = mesh.instanceMatrix;
        let tail = slots.length, next = 0, run = 0;
        let changed = Infinity, changedEnd = 0, faded = Infinity, fadedEnd = 0;
        for (let slot = 0; slot < mesh.count; slot++) {
          let sample = slots[slot];
          if (cut || ordered || !sample?.cover || sample.batch !== mesh) {
            if (next < added) {
              sample = incoming[next]!;
              incoming[next++] = undefined;
            } else {
              do sample = slots[--tail]; while (!sample.cover || sample.batch !== mesh);
            }
            if (slots[slot] !== sample) {
              // Roots enter along both edges of the view. Skip stretches
              // of at least 4 KiB of unchanged matrices between them,
              // keeping smaller edits together in a single GL update.
              if (changedEnd === 0) {
                transforms.clearUpdateRanges();
                changed = run = slot;
              } else if (slot - changedEnd >= 64) {
                transforms.addUpdateRange(16 * run, 16 * (changedEnd - run));
                run = slot;
              }
              changedEnd = slot + 1;
              slots[slot] = sample;
              sample.slot = slot;
              bounds.center.copy(sample.position);
              bounds.center.y = sample.contact!;
              mesh.setMatrixAt(slot, matrix.compose(bounds.center, sample.rotation, sample.scale));
              mesh.setColorAt(slot, sample.tint);
            }
          }
          if (coverage.getX(slot) !== sample.cover) {
            faded = Math.min(faded, slot);
            fadedEnd = slot + 1;
            coverage.setX(slot, sample.cover!);
          }
          sample.cover = 0;
        }
        slots.length = mesh.count;
        mesh.visible = mesh.count > 0;
        if (!mesh.visible) continue;
        if (changedEnd) {
          transforms.addUpdateRange(16 * run, 16 * (changedEnd - run));
          transforms.needsUpdate = true;
          const tint = mesh.instanceColor!;
          tint.clearUpdateRanges();
          tint.addUpdateRange(3 * changed, 3 * (changedEnd - changed));
          tint.needsUpdate = true;
        }
        if (fadedEnd) {
          coverage.clearUpdateRanges();
          coverage.addUpdateRange(faded, fadedEnd - faded);
          coverage.needsUpdate = true;
        }
      }
    },
    dispose() {
      baked?.dispose?.();
      bladeDepth.dispose();
      litterDepth.dispose();
    },
  };
}
