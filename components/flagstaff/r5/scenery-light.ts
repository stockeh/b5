import * as THREE from "three";
import type { Ground } from "../game";
import type { World } from "../world";
import { glf, sceneryActive, type Edit } from "./scenery-common";

// Dappled sun under the pines and a wider, warmer return of light from
// sunlit ground.
//
// Gaps are cut through the canopy casters along the light ray, so one
// gap opens through every overlapping card. The cards cover a little
// more elsewhere to hold the average shade steady, which keeps the
// handoff to the distant canopy shadow matched.

type Shader = THREE.WebGLProgramParametersWithUniforms;
const { smoothstep, lerp } = THREE.MathUtils;

const TILE = 3.6;      // metres across one repeat of the gap field
const GAPS = .12;      // share of the ray plane opened through the crowns
const CLUSTER = .8;    // how strongly gaps gather in loose patches
const COUPLE = .08;    // dense needles resist opening
const RAGGED = .5;     // breakup of card edges
const FILL = .09;      // coverage returned outside the gaps
const GROW = .09;
const TIGHT = .65;     // near filter radius, relative
const WIDE = .09;      // penumbra radius of far blockers, metres
const CRISP = 1.35, PIVOT = .27;
const BOUNCE = 3.;

// Apply every edit or none, so a shader changed elsewhere keeps working.
function editAll(source: string, edits: Edit[]) {
  if (!edits.every(([from]) => source.includes(from))) return null;
  return edits.reduce((code, [from, to]) => code.replace(from, () => to), source);
}

// Tileable field. R holds gaps of mixed size, G their slow clustering.
// Both are equalised so a threshold selects a known share of the area.
export function fleckField(N = 128) {
  const count = N * N;
  let seed = 20270101;
  const rnd = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  const value = (cells: number, out: Float32Array, w: number) => {
    const g = Float32Array.from({ length: cells * cells }, rnd);
    for (let y = 0; y < N; y++) {
      const v = y / N * cells, j = Math.floor(v), b0 = v - j, b = b0 * b0 * (3 - 2 * b0);
      const r0 = j * cells, r1 = ((j + 1) % cells) * cells;
      for (let x = 0; x < N; x++) {
        const u = x / N * cells, i = Math.floor(u), a0 = u - i, a = a0 * a0 * (3 - 2 * a0), i1 = (i + 1) % cells;
        const top = g[r0 + i] + (g[r0 + i1] - g[r0 + i]) * a, low = g[r1 + i] + (g[r1 + i1] - g[r1 + i]) * a;
        out[y * N + x] += w * (top + (low - top) * b);
      }
    }
  };
  const gaps = new Float32Array(count), slow = new Float32Array(count);
  const blob = (cx: number, cy: number, r: number, s: number, stretch: number, turn: number) => {
    const c = Math.cos(turn), n = Math.sin(turn), R = Math.ceil(r * stretch * 2.5);
    for (let y = Math.floor(cy) - R; y <= cy + R; y++) for (let x = Math.floor(cx) - R; x <= cx + R; x++) {
      const dx = x - cx, dy = y - cy, u = (dx * c + dy * n) / (r * stretch), v = (dy * c - dx * n) / r;
      const i = (y & (N - 1)) * N + (x & (N - 1));
      gaps[i] = Math.max(gaps[i], s * Math.exp(-(u * u + v * v)));
    }
  };
  // Many small flecks, some stretched slits between boughs and fewer
  // ragged openings built from overlapping lobes.
  for (let k = 0; k < 34; k++) blob(rnd() * N, rnd() * N, 3 + 1.8 * rnd(), 1 + .1 * rnd(), 1 + .6 * rnd(), rnd() * 3.14);
  for (let k = 0; k < 14; k++) blob(rnd() * N, rnd() * N, 3 + 1.5 * rnd(), 1 + .1 * rnd(), 2 + 1.2 * rnd(), rnd() * 3.14);
  for (let k = 0; k < 9; k++) {
    const cx = rnd() * N, cy = rnd() * N, r = 4.5 + 2.5 * rnd(), s = 1.05 + .1 * rnd();
    for (let l = 0, m = 3 + Math.floor(rnd() * 3); l < m; l++)
      blob(cx + (rnd() - .5) * r * 1.8, cy + (rnd() - .5) * r * 1.8, r * (.6 + .5 * rnd()), s, 1 + .8 * rnd(), rnd() * 3.14);
  }
  value(16, gaps, .2); value(32, gaps, .25);
  value(3, slow, 1); value(6, slow, .5);
  const data = new Uint8Array(count * 2);
  [gaps, slow].forEach((f, c) => {
    let lo = Infinity, hi = -Infinity;
    for (const v of f) { if (v < lo) lo = v; if (v > hi) hi = v; }
    const bins = 1024, hist = new Float32Array(bins + 1), k = (bins - 1) / Math.max(1e-6, hi - lo);
    for (const v of f) hist[Math.floor((v - lo) * k) + 1]++;
    for (let i = 1; i <= bins; i++) hist[i] += hist[i - 1];
    for (let i = 0; i < count; i++) data[i * 2 + c] = Math.min(255, Math.floor(hist[Math.floor((f[i] - lo) * k)] / count * 256));
  });
  return data;
}

const fields = new WeakMap<World, THREE.DataTexture>();

// Extends expandCanopyShadows(). Only the orthographic sun pass changes.
export function sceneryCanopyCaster(world: World, shader: Shader) {
  if (!sceneryActive(world)) return;
  const scale = "float tuftScale = 1.150;", place = "gl_Position = projectionMatrix * mvPosition;";
  const read = "diffuseColor.a *= texture2D(map, vMapUv, .5).a;";
  const vertex = editAll(shader.vertexShader, [
    [scale, `float tuftScale = 1.150 + ${glf(GROW)} * projectionMatrix[3][3];`],
    // Removing the light camera's translation pins the field to the world.
    [place, `${place}
    vScnRay = vec3((mvPosition.xy - viewMatrix[3].xy) / ${glf(TILE)}, tuftWood ? 0. : projectionMatrix[3][3]);`],
  ]);
  const fragment = editAll(shader.fragmentShader, [[read, `${read}
    if (vScnRay.z > .5 && diffuseColor.a > .05) {
      vec2 scnF = textureLod(scnFleck, vScnRay.xy, 0.).rg;
      float scnGap = ${glf(GAPS)} * max(0., 1. + ${glf(CLUSTER)} * (scnF.g * 2. - 1.));
      diffuseColor.a = scnF.r > 1. - scnGap + ${glf(COUPLE)} * (diffuseColor.a - .6) ? 0.
        : diffuseColor.a + ${glf(FILL)} + ${glf(RAGGED)} * (.5 - scnF.r);
    }`]]);
  if (!vertex || !fragment) return;
  let field = fields.get(world);
  if (!field) {
    const made = field = new THREE.DataTexture(fleckField(), 128, 128, THREE.RGFormat);
    made.wrapS = made.wrapT = THREE.RepeatWrapping;
    made.magFilter = made.minFilter = THREE.LinearFilter;
    made.needsUpdate = true;
    fields.set(world, made);
    world.signal?.addEventListener("abort", () => made.dispose(), { once: true });
  }
  shader.uniforms.scnFleck = { value: field };
  shader.vertexShader = "varying vec3 vScnRay;\n" + vertex;
  shader.fragmentShader = "uniform sampler2D scnFleck;\nvarying vec3 vScnRay;\n" + fragment;
}

// Same taps as the lean filter, with radii and a contrast curve changed
// in place inside its near branch. Both ease back before 45 m.
function shadeReceiver(source: string, tree: boolean) {
  // Trunks and crowns take the full return. Stone and ground take less.
  const gain = tree ? "1." : ".45";
  const radii = "vec2 tk = kernel/size, wk = spread/size;";
  const close = "visibility /= 6.;";
  const local = "vec3 light = directionalLights[0].color * groundReturn * (.5 - .5*n.y) * local;";
  return editAll(source, [
    [radii, `float scnNear = 1. - smoothstep(26., 45., range);
        vec2 tk = kernel * mix(1., ${glf(TIGHT)}, scnNear) / size;
        vec2 wk = mix(spread, max(kernel * ${glf(TIGHT)}, ${glf(WIDE)}*size.y/128.), scnNear) / size;`],
    [close, `${close}
          #ifdef GROUND_CONTACT
            // Leave the car's own shadow alone.
            vec3 scnRel = vSolarPoint.xyz - lampFrame[3].xyz;
            float scnCrisp = scnNear * (1. - groundLight.b) * smoothstep(6.25, 20., dot(scnRel, scnRel));
            visibility = mix(visibility, clamp((visibility - ${glf(PIVOT)}) * ${glf(CRISP)} + ${glf(PIVOT)}, 0., 1.), scnCrisp);
          #endif`],
    ["vec3 groundIrradiance(", "uniform vec3 scnReturn;\n  vec3 groundIrradiance("],
    [local, `${local}
    {
      // Walls, trunks and undersides see the lit ground. Flat ground
      // only catches a little from its surroundings.
      float scnD2 = dot(delta, delta);
      float scnFace = ${gain} * (${tree ? ".3 + .7" : ".06 + .94"} * (.5 - .5 * n.y));
      float scnReach = smoothstep(5., 16., scnD2) * (1. - smoothstep(3600., 14400., scnD2)) * (.35 + .65 * vSolarPoint.w);
      light += directionalLights[0].color * scnReturn * (scnFace * scnReach * (.15 + .85 * vMountain));
    }`],
  ]) ?? source;
}

export function sceneryLight(world: World, ground: Ground, canopy: THREE.DataTexture) {
  const value = new THREE.Vector3();
  if (!sceneryActive(world)) return { bind() {}, update() {} };
  const uniform = { value };
  const { x: west, y: north, z: width, w: height } = canopy.userData.bounds as THREE.Vector4;
  const { data, width: cols, height: rows } = canopy.image;
  const opening = world.sunDirection.clone();
  const target = new THREE.Vector3(), lastSun = new THREE.Vector3();
  let lx = Infinity, lz = Infinity;

  function measure(x: number, z: number) {
    const sun = world.sky.sun;
    let snow = 0, wet = 0, sky = 0, through = 0, n = 0;
    for (let i = 0; i < 8; i++) {
      const a = i * 2.4, r = 5 + 2.2 * i, px = x + r * Math.cos(a), pz = z + r * Math.sin(a);
      if (i < 6) { const hit = ground(px, pz); snow += (hit.snow ?? 0) / 6; wet += (hit.wetness || 0) / 6; }
      const u = Math.floor((px - west) * cols / width), v = Math.floor((pz - north) * rows / height);
      if (data && u >= 0 && u < cols && v >= 0 && v < rows) {
        through += data[2 * (v * cols + u)] / 255; sky += data[2 * (v * cols + u) + 1] / 255; n++;
      }
    }
    const same = smoothstep(opening.dot(world.sunDirection), .985, .9999);
    const open = n ? lerp(sky, through, .6 * same) / n : 1;
    const dry = 1 - .4 * wet;
    // Dry grass and duff return a warm light, snow a neutral one.
    target.set(lerp(.26 * dry, .50, snow), lerp(.215 * dry, .52, snow), lerp(.17 * dry, .55, snow))
      .multiplyScalar(BOUNCE * lerp(1, open * open, .6) * smoothstep(sun.y, 0, .25) * (.45 + .55 * sun.y));
  }

  return {
    bind(shader: Shader) {
      shader.uniforms.scnReturn = uniform;
      shader.fragmentShader = shadeReceiver(shader.fragmentShader, shader.vertexShader.includes("attribute float treeModel"));
    },
    update(frame: THREE.Matrix4) {
      const sun = world.sky.sun, x = frame.elements[12], z = frame.elements[14];
      if (sun.y <= 0) { value.setScalar(0); lx = Infinity; return; }
      const moved = Math.hypot(x - lx, z - lz);
      if (moved > 3 || lastSun.distanceToSquared(sun) > 1e-5) {
        measure(x, z);
        if (!(moved < 30) || lastSun.distanceToSquared(sun) > 1e-3) value.copy(target);
        lx = x; lz = z; lastSun.copy(sun);
      }
      value.lerp(target, .05);
    },
  };
}
