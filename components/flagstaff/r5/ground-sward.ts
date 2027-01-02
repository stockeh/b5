import * as THREE from "three";
import { bushCrowns } from "../bush/grounding-grass";
import { decodeScan } from "../scan";
import type { Habitat, Site } from "../undergrowth-habitat";
import type { Layer, World } from "../world";
import { g5Drift, g5Hash, g5Noise, g5Random, g5Stand, g5Tone, smooth, STRAW_BANK, STRAW_MEADOW } from "./ground-field";
import { G9_SHIFT, landformOf } from "./ground-macro";
import { siteGrid, type Ground } from "./ground-sites";
import { groundStream } from "./ground-stream";

// Dormant grass cover from a few metres out to the middle distance.
// One instanced draw of cards cut from an atlas composed of scanned
// blades and seed heads (scripts/flagstaff/r5/ground-bake.py). Closer
// in, the blade tufts of ground-tufts.ts carry the same drifts.

export const SWARD_URL = "/flagstaff/r5/ground-sward.webp";
export const SWARD_CELL = 8;
const CELL = SWARD_CELL, PER_CELL = 66, NEAR = 9, FULL = 14, END = 70, KEEP = .12, FADE = .08;
const COLS = 4, ROWS = 4;

// Tile height in metres for each atlas form. Tiles are 4:3.
// 0 grama, 1 bunch, 2 brome, 3 wheatgrass, 4-5 hay, 6-7 mat, 8-9 sparse,
// 10 forb, 11 tussock, 12-13 stubble, 14 lodged, 15 bluestem
export const SWARD_HEIGHT = [.62, .62, .7, .7, .46, .46, .32, .32, .55, .55, .64, .6, .3, .3, .42, .66];
const TALL = new Set([2, 3, 10, 11, 15]);
// Trimmed outline of each tile: half width below the waist, at the top, height.
const OUTLINE = [[.8, .45, .87], [.92, .6, .85], [1, .95, .93], [.99, .76, .95], [1, .5, .79], [1, 1, .83], [1, .5, .5], [1, .6, .74],
  [1, 1, .92], [1, .65, .86], [1, .95, .97], [1, .62, .97], [1, 1, .87], [1, 1, .85], [1, .5, .64], [.9, .5, .83]];

// Density falls roughly with the square of distance, so cards per pixel
// stay near constant.
// Cards fade over a window proportional to density, about 4 m of travel
// at 15 m, centred where the old fixed window was.
const swardRaw = (d: number) => Math.max(KEEP, (FULL / Math.max(d, 1)) ** 1.4);
const swardWindow = (k: number) => Math.max(FADE, .4 * k);
// Highest rank still visible at distance d.
export const swardReach = (d: number) => { const k = swardRaw(d); return k + FADE / 2 + .5 * swardWindow(k); };
export const swardAlive = (d: number, rank: number) => Math.min(1, Math.max(0, (swardReach(d) - rank) / swardWindow(swardRaw(d))));

export function loadSward(world: World) {
  const task = decodeScan(SWARD_URL, world.signal, true, world.request ?? fetch, "auto");
  task.catch(() => {});
  return task;
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

// Share of the ground that carries standing grass, 0..1.
export function swardDensity(t: Site, lush: number) {
  const region = Math.max(t.foothill, t.meadow, .6);
  const soil = 1 - smooth(t.slope, .65, 1.15);
  const open = 1 - .75 * smooth(t.shade, .2, .7);
  const bare = 1 - smooth(t.snow, .08, .45);
  return Math.min(1, region * soil * open * bare * (.38 + 1.1 * lush) * (.8 + .4 * t.wet));
}
export const swardLush = (x: number, z: number, dry = 0) => smooth(g5Drift(x, z) - G9_SHIFT * dry, .34, .66);

// How far bushes press the grass down here, 0..1.
export function pressed(crowns: number[], x: number, z: number) {
  let p = 0;
  for (let k = 0; k < crowns.length; k += 4) {
    const R = crowns[k + 2] * 1.15, dx = x - crowns[k], dz = z - crowns[k + 1], d2 = dx * dx + dz * dz;
    if (d2 < R * R) p = Math.max(p, (.35 + .65 * crowns[k + 3]) * (1 - smooth(Math.sqrt(d2) / R, .45, 1)));
  }
  return p;
}

// Which form grows here. Stands of one kind follow slow noise.
export function swardForm(t: Site, x: number, z: number, lush: number, pick: number, alt: number) {
  const kind = g5Noise(x / 11, z / 11, 21) * .75 + alt * .25;
  const odd = (alt * 7.13) % 1 < .5 ? 0 : 1;
  const edge = 1 - smooth(t.distance, 5.5, 10);
  if (t.meadow > .5) {
    if (pick < .04 + .1 * edge * lush) return kind < .5 ? 3 : 1;
    if (pick < .07 + .1 * edge * lush) return 10;
    if (pick < .3) return lush < .5 ? 8 + odd : 12 + odd;
    if (pick < .55) return 6 + odd;
    if (pick < .62) return 14;
    return kind < .6 ? 4 + odd : pick < .8 ? 0 : 8 + odd;
  }
  if (lush < .25) return pick < .5 ? 8 + odd : pick < .7 ? 12 + odd : 0;
  if (pick < .05) return 10;
  if (pick < .14) return 12 + odd;
  if (pick < .2) return 7;
  if (pick < .3) return 4 + odd;
  const wet = t.wet + (kind - .5) * .9 + (alt - .5) * .35;
  if (wet > .75) return alt < .6 ? 2 : 3;
  if (wet > .5) return alt < .45 ? 1 : alt < .75 ? 11 : 3;
  return t.sun > .5 ? (alt < .5 ? 15 : 0) : (alt < .6 ? 0 : 1);
}

// Whether a stone or limb lies here. `list` holds x, z, radius.
export function cleared(list: number[], x: number, z: number, roll: number) {
  for (let k = 0; k < list.length; k += 3) {
    const dx = x - list[k], dz = z - list[k + 1], R = list[k + 2] * (.8 + .6 * roll);
    if (dx * dx + dz * dz < R * R) return true;
  }
  return false;
}
export type Clearings = (x0: number, z0: number, size: number) => number[];

export function plantSward(land: Habitat, ground: Ground, ci: number, cj: number, upTo: number, clearings?: Clearings) {
  const x0 = ci * CELL, z0 = cj * CELL;
  const at = siteGrid(land, x0, z0, CELL);
  if (!at) return new Float32Array(0);
  const crowns = bushCrowns(land.world, x0, z0, CELL);
  // Every rank level clears the same gaps, so no card vanishes on approach.
  const bare = clearings?.(x0, z0, CELL) ?? [];
  const form9 = landformOf(land.world);
  const out: number[] = [];
  const r = g5Random(g5Hash(ci, cj, 77));
  // Cluster centres shared by every rank level of the cell.
  const centres: number[] = [];
  for (let k = 0; k < 5; k++) centres.push(r() * CELL, r() * CELL, .45 + 1.5 * r() ** 1.5, r(), .75 + .6 * r(), r());
  const slope = { x: 0, z: 0 };
  const count = Math.min(PER_CELL, Math.ceil(PER_CELL * upTo));
  for (let k = 0; k < count; k++) {
    const rank = (k + .5) / PER_CELL;
    const q = g5Random(g5Hash(ci, cj, 1000 + k));
    let u = q() * CELL, v = q() * CELL;
    const a = q(), b = q(), c = q(), d = q(), e = q(), f = q();
    let core = 0, alt = c, pick = b, vigour = .8 + .4 * q(), jitter = q();
    if (f < .6) {
      const m = 6 * Math.floor(q() * 5), s = centres[m + 2];
      const ox = (q() + q() + q() - 1.5) * 1.6 * s, oz = (q() + q() + q() - 1.5) * 1.6 * s;
      u = centres[m] + ox; v = centres[m + 1] + oz;
      if (u < 0 || v < 0 || u >= CELL || v >= CELL) { u = (u + CELL) % CELL; v = (v + CELL) % CELL; }
      else {
        // Members of a cluster mostly share form, vigour and tone.
        core = 1 - Math.min(1, Math.hypot(ox, oz) / (2 * s));
        if (e < .75) { alt = (centres[m + 3] + .2 * c) % 1; pick = (centres[m + 5] * 3.7 + .15 * b) % 1; }
        vigour = centres[m + 4]; jitter = .7 * centres[m + 5] + .3 * jitter;
      }
    }
    const x = x0 + u, z = z0 + v;
    const t = at(x, z);
    if (!t || t.distance > 60) continue;
    const hill = form9(x, z);
    const lush = Math.min(1, swardLush(x, z, hill.dry) + .45 * core);
    const dens = swardDensity(t, lush) * (1 - .25 * hill.dry) * (1 - .5 * smooth(t.distance, 35, 60));
    if (a > dens) continue;
    let dist = t.distance;
    if (dist < 9) { const road = land.world.nearest(x, z); if (road) dist = road.distance; }
    if (dist < 5.2 + 1.2 * g5Noise(x / 3, z / 3, 31)) continue;
    const press = crowns.length ? pressed(crowns, x, z) : 0;
    if (press > .15 + .6 * e) continue;
    if (bare.length && cleared(bare, x, z, e)) continue;
    t.distance = dist;
    if (!land.clearOf(x, z, t, .6, false)) continue;
    const form = swardForm(t, x, z, lush, pick, alt);
    // Heavy-tailed sizes: many small plants, a few large ones.
    const size = (.6 + .7 * d * d + .2 * lush) * lerp(vigour, 1, .5 * t.meadow) * (.9 + .2 * core);
    let h = SWARD_HEIGHT[form] * size * (.85 + .3 * t.wet) * (1 - .4 * t.snow) * lerp(.6, 1, smooth(dist, 5.2, 8)) * (1 - .5 * press);
    if (TALL.has(form)) h *= 1 - .3 * t.meadow;
    h *= 1.15 - .15 * t.meadow;
    const w = SWARD_HEIGHT[form] * 4 / 3 * (1.3 + .6 * e - .15 * t.meadow) * (.85 + .3 * size);
    const near = dist < 20;
    const y = near ? ground(x, z, slope) : t.y;
    const gx = near ? slope.x : t.gx, gz = near ? slope.z : t.gz;
    const [hr, hg, hb] = g5Stand(x, z, jitter, t.meadow);
    const l = (.8 + .36 * q()) * lerp(.8, 1.18, smooth(g5Tone(x, z), .3, .7)) * (.95 + .1 * lush) * (1 - .3 * t.shade);
    const R = lerp(STRAW_BANK[0], STRAW_MEADOW[0], t.meadow), G = lerp(STRAW_BANK[1], STRAW_MEADOW[1], t.meadow), B = lerp(STRAW_BANK[2], STRAW_MEADOW[2], t.meadow);
    const cover = lerp(1, .8, t.meadow) * (.8 + .2 * lush);
    // Follow the hillside tint on the ground below.
    const [tr, tg, tb] = hill.tint;
    out.push(x, y, z, form, w, h, gx, gz, R * l * hr * tr, G * l * hg * tg, B * l * hb * tb, cover, rank, q() * 2 - 1, q(), t.meadow);
  }
  return new Float32Array(out);
}

const f2 = (v: number) => v.toFixed(3);

const vertexPars = /* glsl */ `
uniform vec3 g5Eye;
uniform float g5Wind;
const vec3 g5Shape[16] = vec3[16](${OUTLINE.map(o => `vec3(${o.map(f2).join(",")})`).join(",")});
varying vec2 vG5Uv;
varying vec4 vG5Tint;
varying vec3 vG5Card; // height on the card, distance blend, across
`;

const place = /* glsl */ `
vec4 gA = instanceMatrix[0], gB = instanceMatrix[1], gC = instanceMatrix[2], gD = instanceMatrix[3];
float gDist = distance(g5Eye.xz, gA.xz);
float gRaw = max(${f2(KEEP)}, pow(${f2(FULL)} / max(gDist, 1.), 1.4));
float gKeep = min(gRaw, 1.);
float gWin = max(${f2(FADE)}, .4 * gRaw);
float gAlive = clamp((gRaw + ${f2(FADE / 2)} + .5 * gWin - gD.x) / gWin, 0., 1.);
float gFar = smoothstep(${f2(FULL)}, ${f2(END)}, gDist);
float gCover = gC.w * gAlive * (1. - smoothstep(${f2(END * .6)}, ${f2(END)}, gDist))
             * smoothstep(${f2(NEAR * .4)}, ${f2(NEAR)}, gDist - 3. * gD.z);
float gGrow = min(1.9, pow(gKeep, -.32));
vec3 gToEye = cameraPosition - gA.xyz;
float gRun = max(length(gToEye.xz), 1e-3);
vec2 gF = gToEye.xz / gRun;
// Each card turns partway off the view axis, so neighbours cross.
float gYaw = gD.y * mix(.6, .2, gFar);
float gcs = cos(gYaw), gsn = sin(gYaw);
vec2 gR2 = vec2(gF.y, -gF.x);
gR2 = vec2(gR2.x * gcs - gR2.y * gsn, gR2.x * gsn + gR2.y * gcs);
vec2 gSize = gB.xy * vec2(gGrow, mix(1., gGrow, .35)) * mix(.6, 1., gAlive);
float gForm = floor(gA.w + .5);
vec3 gO = g5Shape[int(gForm)];
float gU = position.x * mix(gO.x, gO.y, max(0., 2. * position.y - 1.)), gV = position.y * gO.z;
float gX = gU * .5 * gSize.x, gY = gV * gSize.y - .08 * gSize.y - .03;
// Lean back a little when seen from above so the card keeps its area.
float gPitch = clamp(gToEye.y / gRun, 0., 1.2);
float gBack = gY * gV * (.15 + .4 * gPitch) * (.6 + .8 * gD.z);
vec2 gOff = gR2 * gX - gF * gBack;
float gTilt = clamp(dot(gB.zw, gOff), -1., 1.);
vec3 gP = gA.xyz + vec3(gOff.x, gY * (1. - .15 * gPitch) + gTilt, gOff.y);
float gGust = sin(dot(gA.xz, vec2(.84, .47)) - 1.65 * g5Wind + gD.z * 2.) * smoothstep(0., 1., g5Wind);
gP.xz += vec2(.05, .028) * gGust * gV * gV * gSize.y;
vec4 mvPosition = viewMatrix * vec4(gP, 1.);
gl_Position = gCover < .01 ? vec4(2., 2., 2., 1.) : projectionMatrix * mvPosition;
if (gCover >= .01) {
  float pull = min(.3, (.25 + .02 * gRun) * (1. - .6 * gV) / max(-mvPosition.z, .1));
  vec4 nearer = projectionMatrix * vec4(mvPosition.xyz * (1. - pull), 1.);
  gl_Position.z = nearer.z / nearer.w * gl_Position.w;
}
vec2 gTile = vec2(mod(gForm, ${COLS}.), ${ROWS - 1}. - floor(gForm / ${COLS}.));
float gFlip = gD.z < .5 ? -1. : 1.;
vG5Uv = (gTile + vec2(.5 + .49 * gU * gFlip, .01 + .98 * gV)) / vec2(${COLS}., ${ROWS}.);
vG5Tint = vec4(gC.rgb, gCover);
vG5Card = vec3(gV, max(.7 * gD.w, gFar), gU);
vec3 gN = normalize(vec3(-gB.z, 1., -gB.w) + vec3(gF.x, 0., gF.y) * .3 + vec3(gR2.x, 0., gR2.y) * gU * .3);
vNormal = normalize(mat3(viewMatrix) * gN);
`;

const varyings = "varying vec2 vG5Uv; varying vec4 vG5Tint; varying vec3 vG5Card;\n";

export function sward(world: World, land: Habitat, ground: Ground, map: THREE.Texture, clearings?: Clearings): Layer {
  map.wrapS = map.wrapT = THREE.ClampToEdgeWrapping;
  map.minFilter = THREE.LinearMipmapLinearFilter;
  map.magFilter = THREE.LinearFilter;
  map.generateMipmaps = true;
  map.anisotropy = 4;
  map.needsUpdate = true;
  const uniforms = { g5Eye: { value: world.camera.position }, g5Wind: world.windTime, g5Wet: world.wetness };
  const material = new THREE.MeshLambertMaterial({
    map, side: THREE.DoubleSide, forceSinglePass: true, transparent: true, depthWrite: false,
    blending: THREE.CustomBlending, blendSrc: THREE.SrcAlphaFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
    blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
  });
  material.name = "Ground sward";
  material.userData.foliageTaps = 2;
  material.customProgramCacheKey = () => "g5-sward";
  material.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = vertexPars + shader.vertexShader
      .replace("#include <project_vertex>", place)
      .replace("#include <worldpos_vertex>", `
        #if defined( USE_ENVMAP ) || defined( DISTANCE ) || defined ( USE_SHADOWMAP ) || defined ( USE_TRANSMISSION ) || NUM_SPOT_LIGHT_COORDS > 0
        vec4 worldPosition = vec4(gP + vec3(0., .25, 0.), 1.);
        #endif`)
      .replace("#include <shadowmap_vertex>", `
        #include <shadowmap_vertex>
        #if defined(USE_SHADOWMAP) && NUM_DIR_LIGHT_SHADOWS > 0
          vDirectionalShadowCoord[0].z -= .3 / 369.5;
        #endif`);
    shader.fragmentShader = varyings + "uniform float g5Wet;\n" + shader.fragmentShader
      .replace("#include <lights_lambert_pars_fragment>", `
        #include <lights_lambert_pars_fragment>
        float gOpen = 1.;
        void RE_Direct_G5(const in IncidentLight light, const in vec3 p, const in vec3 n,
                          const in vec3 eye, const in vec3 coat, const in LambertMaterial m,
                          inout ReflectedLight result) {
          if (light.color == vec3(0.)) return;
          float nl = dot(n, light.direction);
          float back = saturate(-dot(eye, light.direction));
          float glow = back * back * back * gOpen;
          float sward = mix(.06 + .95 * saturate(nl * .9 + .1), saturate(nl), .6 * vG5Card.y) * mix(mix(.55, .75, vG5Card.y), 1.25, gOpen);
          result.directDiffuse += light.color * BRDF_Lambert(m.diffuseColor) * (vec3(sward) + vec3(1.1, 1., .8) * (.4 * glow));
        }
        #undef RE_Direct
        #define RE_Direct RE_Direct_G5`)
      .replace("#include <map_fragment>", `
        vec4 gT = texture2D(map, vG5Uv, -.8);
        float gA = 1. - pow(1. - min(gT.a, .999), mix(1.8, 2.2, vG5Card.y));
        gA = smoothstep(.12, .75, gA) * vG5Tint.a;
        if (gA < .04) discard;
        diffuseColor.a = gA;
        gOpen = mix(saturate(gT.b), .45 + .55 * gT.b, vG5Card.y);
        vec3 gHue = mix(vec3(.93, 1.02, 1.14), vec3(1.1, .95, .8), gT.g);
        vec3 gSeat = mix(vec3(.58, .52, .48), vec3(1.35, 1.35, 1.32), gOpen);
        diffuseColor.rgb = vG5Tint.rgb * gHue * mix(gT.r * 2., 1., .3 * vG5Card.y) * gSeat * mix(vec3(.9, .87, .88), vec3(1.3, 1.28, 1.24), vG5Card.y) * (1. - .35 * g5Wet);`)
      .replace("#include <normal_fragment_begin>", "#include <normal_fragment_begin>\nnormal *= faceDirection;")
      .replace("#include <aomap_fragment>", "reflectedLight.indirectDiffuse *= mix(mix(.35, .6, vG5Card.y), .95, gOpen);");
  };

  const geometry = new THREE.BufferGeometry();
  const rows = [0, .5, 1];
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(rows.flatMap(y => [-1, y, 0, 1, y, 0]), 3));
  geometry.setAttribute("normal", new THREE.Float32BufferAttribute(rows.flatMap(() => [0, 1, 0, 0, 1, 0]), 3));
  geometry.setAttribute("uv", new THREE.Float32BufferAttribute(new Array(12).fill(0), 2));
  geometry.setIndex([0, 1, 2, 2, 1, 3, 2, 3, 4, 4, 3, 5]);
  const capacity = 5000;
  const mesh = new THREE.InstancedMesh(geometry, material, capacity);
  mesh.name = "Ground sward";
  mesh.count = 0;
  mesh.frustumCulled = false;
  mesh.receiveShadow = true;
  mesh.renderOrder = -1;
  world.scene.add(mesh);
  const stream = groundStream(world, mesh, {
    cell: CELL, reach: END, capacity, sorted: true,
    keep: swardReach,
    make: (i, j, upTo) => plantSward(land, ground, i, j, upTo, clearings),
  });
  return { update(_s, rear, cut) { stream.update(rear, cut); } };
}
