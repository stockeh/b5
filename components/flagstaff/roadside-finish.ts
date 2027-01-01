import * as THREE from "three";
import type { World } from "./world";

type Shader = THREE.WebGLProgramParametersWithUniforms;

// One switch for every roadside improvement. `?roadside=0` or `?gfx=0`
// restores the original houses, barriers, signs and trailhead fixtures.
// The offline Blender export builds without a camera and keeps the
// original meshes, whose attributes its converter expects.
export function roadsideRealism(world: World) {
  if (!world.camera) return false;
  const query = new URLSearchParams(globalThis.location?.search ?? "");
  return query.get("roadside") !== "0" && query.get("gfx") !== "0";
}

function seeded(seed: number) {
  let s = seed >>> 0;
  return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296;
}

export function hash(x: number, y = 0, z = 0) {
  const v = Math.sin(x * 12.9898 + y * 78.233 + z * 37.719) * 43758.5453;
  return v - Math.floor(v);
}

// Tileable value noise on a wrapping lattice.
function lattice(period: number, rand: () => number) {
  const cells = Float32Array.from({ length: period * period }, rand);
  return (x: number, y: number) => {
    const i = Math.floor(x), j = Math.floor(y);
    let u = x - i, v = y - j;
    u = u * u * (3 - 2 * u); v = v * v * (3 - 2 * v);
    const a = i % period, b = (i + 1) % period, c = (j % period) * period, d = ((j + 1) % period) * period;
    const top = cells[c + a] + (cells[c + b] - cells[c + a]) * u;
    const bottom = cells[d + a] + (cells[d + b] - cells[d + a]) * u;
    return top + (bottom - top) * v;
  };
}

let weather: THREE.DataTexture | undefined;

/** Shared 256² tileable weathering field, generated once at load.
 * R broad fbm, G independent medium fbm, B fine grain. */
export function weatherMap() {
  if (weather) return weather;
  const size = 256, rand = seeded(20230313);
  const fbm = (base: number, octaves: number) => {
    const layers = Array.from({ length: octaves }, (_, o) => ({ p: base << o, f: lattice(base << o, rand) }));
    return (x: number, y: number) => {
      let sum = 0, amp = .5, total = 0;
      for (const { p, f } of layers) { sum += amp * f(x * p, y * p); total += amp; amp *= .55; }
      return sum / total;
    };
  };
  const broad = fbm(4, 5), medium = fbm(8, 4), fine = fbm(32, 3);
  const field = [new Float32Array(size * size), new Float32Array(size * size), new Float32Array(size * size)];
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const k = y * size + x, u = x / size, v = y / size;
    field[0][k] = broad(u, v);
    field[1][k] = medium(u, v);
    field[2][k] = .7 * fine(u, v) + .3 * rand();
    data[4 * k + 3] = 255;
  }
  // Standardise each channel to mean .5 and deviation .16.
  field.forEach((f, c) => {
    let mean = 0, sq = 0;
    for (const v of f) { mean += v; sq += v * v; }
    mean /= f.length;
    const sd = Math.sqrt(sq / f.length - mean * mean);
    f.forEach((v, k) => { data[4 * k + c] = THREE.MathUtils.clamp(Math.round(255 * (.5 + .16 * (v - mean) / sd)), 0, 255); });
  });
  const map = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.magFilter = THREE.LinearFilter;
  map.minFilter = THREE.LinearMipmapLinearFilter;
  map.generateMipmaps = true;
  map.anisotropy = 4;
  map.needsUpdate = true;
  return (weather = map);
}

/** Keep a custom sampler reachable by the central scene release. */
export function own(material: THREE.Material, ...textures: THREE.Texture[]) {
  for (const t of textures) {
    let i = 0;
    while ("roadsideMap" + i in material) i++;
    Object.assign(material, { ["roadsideMap" + i]: t });
  }
}

const finishGLSL = /* glsl */ `
uniform sampler2D rsWeather;
uniform float rsWet;
float rsHash(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * .1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}
float rsHash1(float p) { return rsHash(vec2(p, p * 1.37 + 11.1)); }
// Weathering in standard deviations around zero.
vec4 rsNoise(vec2 uv) { return (texture2D(rsWeather, uv) - .5) * vec4(6.25, 6.25, 6.25, 2.); }
// Box-filtered coverage of a periodic groove of width w in a unit cell.
float rsGroove(float x, float w, float fw) {
  fw = max(fw, 1e-4);
  float a = x - .5 * fw, b = x + .5 * fw;
  vec2 t = vec2(a, b) + .5 * w;
  vec2 s = floor(t) * w + min(fract(t), w);
  return clamp((s.y - s.x) / fw, 0., 1.);
}
// Fade a pattern toward its mean once a cell nears a pixel.
float rsResolve(float fw) { return 1. - smoothstep(.25, .8, fw); }
// Surface-gradient bump from a height in metres (Mikkelsen 2010).
vec3 rsBump(vec3 n, float h) {
  vec3 p = -vViewPosition;
  vec3 dx = dFdx(p), dy = dFdy(p);
  vec3 r1 = cross(dy, n), r2 = cross(n, dx);
  float det = dot(dx, r1);
  vec3 g = sign(det) * (dFdx(h) * r1 + dFdy(h) * r2);
  vec3 b = abs(det) * n - g;
  float s = max(max(abs(b.x), abs(b.y)), abs(b.z));
  return s > 1e-20 ? normalize(b / s) : n;
}
`;

// Lighting-dependent helpers, valid after lights_pars_begin.
const lightGLSL = /* glsl */ `
vec3 rsSun() {
  #if NUM_DIR_LIGHTS > 0
    return directionalLights[0].color;
  #else
    return vec3(0.);
  #endif
}
vec3 rsSunDir() {
  #if NUM_DIR_LIGHTS > 0
    return normalize((vec4(directionalLights[0].direction, 0.) * viewMatrix).xyz);
  #else
    return vec3(0., 1., 0.);
  #endif
}
vec3 rsSky() {
  #if NUM_HEMI_LIGHTS > 0
    return hemisphereLights[0].skyColor;
  #else
    return vec3(1.);
  #endif
}
// The sky probe has no hills or trees. Replace the band around the
// horizon with the canyon wall and ponderosa silhouettes that surround
// these surfaces. r is a world-space reflection, blur widens the edge.
vec3 rsSurround(vec3 probe, vec3 r, float ridge, float blur, float trees) {
  vec2 dir = r.xz / max(length(r.xz), 1e-3);
  float up = r.y / max(length(r.xz), .05);
  vec4 n = textureLod(rsWeather, dir * .31 + .5, 1. + blur * 6.);
  float crest = ridge + (n.r - .5) * .9;
  // A ragged conifer skyline. Low frequencies only, so it stays stable.
  vec4 t1 = textureLod(rsWeather, dir * 1.1 + .37, 2. + blur * 8.);
  float top = crest + trees * (.16 * (t1.g - .5) + .04);
  float w = .02 + blur * .6;
  float land = 1. - smoothstep(top - w, top + w, up);
  vec3 sun = rsSun();
  vec3 l = rsSunDir();
  float facing = saturate(.35 - .65 * dot(dir, normalize(l.xz + 1e-4)));
  vec4 g = textureLod(rsWeather, dir * .7 + vec2(0., up * .8), 2.5 + blur * 6.);
  vec3 albedo = mix(vec3(.20, .15, .10), vec3(.035, .05, .03), saturate(trees * smoothstep(.38, .62, g.g) + .5 * trees * smoothstep(crest - .12, crest, up)));
  albedo *= .75 + .5 * g.r;
  vec3 lit = albedo * (rsSky() * .55 + sun * (.08 + .22 * facing) * saturate(l.y * 4. + .3));
  return mix(probe, lit, land);
}
`;

export interface Patch {
  key: string;
  uniforms?: Record<string, THREE.IUniform>;
  vertexHead?: string;
  vertex?: string; // after begin_vertex
  vertexUv?: string; // replaces uv_vertex
  head?: string;
  surface: string; // after normal maps; may edit diffuseColor, roughnessFactor, metalnessFactor, normal
  light?: string; // after lights_fragment_end
  radiance?: string; // after lights_fragment_maps, may edit radiance
  sun?: boolean; // exposes rsSunVis after the direct lights
  direct?: (chunk: string) => string;
  physical?: string; // after lights_physical_fragment
  replace?: [string, string][];
}

/** Attach a surface model to a standard material. The surface block
 * sets rsAO to occlude indirect light. */
export function finish(world: World, material: THREE.MeshStandardMaterial, patch: Patch) {
  const map = weatherMap();
  own(material, map);
  material.customProgramCacheKey = () => "roadside/" + patch.key + (world.mobile ? "/m" : "");
  material.onBeforeCompile = (shader: Shader) => {
    Object.assign(shader.uniforms, { rsWeather: { value: map }, rsWet: world.wetness ?? { value: 0 } }, patch.uniforms);
    let v = (patch.vertexHead ?? "") + "\n" + shader.vertexShader;
    if (patch.vertexUv) v = v.replace("#include <uv_vertex>", patch.vertexUv);
    if (patch.vertex) v = v.replace("#include <begin_vertex>", "#include <begin_vertex>\n" + patch.vertex);
    shader.vertexShader = v;
    let f = shader.fragmentShader;
    for (const [a, b] of patch.replace ?? []) f = f.replace(a, b);
    f = f.replace("#include <common>", "#include <common>\n" + (world.mobile ? "#define RS_MOBILE\n" : "") + finishGLSL + (patch.head ?? ""));
    f = f.replace("#include <shadowmap_pars_fragment>", lightGLSL + "\n#include <shadowmap_pars_fragment>");
    f = f.replace("#include <normal_fragment_maps>", `#include <normal_fragment_maps>
      float rsAO = 1.;
      ${patch.surface}
      roughnessFactor = clamp(roughnessFactor, .05, 1.);`);
    if (patch.physical) f = f.replace("#include <lights_physical_fragment>", "#include <lights_physical_fragment>\n" + patch.physical);
    let direct = THREE.ShaderChunk.lights_fragment_begin;
    if (patch.sun) {
      const at = direct.indexOf("RE_Direct(", direct.indexOf("getDirectionalLightInfo("));
      direct = "float rsSunVis = 1.;\n" + direct.slice(0, at) +
        "rsSunVis = saturate(directLight.color.g / max(directionalLight.color.g, 1e-4));\n" + direct.slice(at);
    }
    if (patch.direct) direct = patch.direct(direct);
    if (patch.sun || patch.direct) f = f.replace("#include <lights_fragment_begin>", direct);
    if (patch.radiance) f = f.replace("#include <lights_fragment_maps>", "#include <lights_fragment_maps>\n" + patch.radiance);
    f = f.replace("#include <aomap_fragment>", `
      reflectedLight.indirectDiffuse *= rsAO;
      reflectedLight.indirectSpecular *= rsAO;
      ${patch.light ?? ""}`);
    shader.fragmentShader = f;
  };
  return material;
}

/** Indexed box with a single chamfer on every edge (44 triangles).
 * Normals follow the adjacent faces so the chamfer shades as a round. */
export function chamferBox(w = 1, h = 1, d = 1, bevel: number | [number, number, number] = .03, bottom = true) {
  const half = [w / 2, h / 2, d / 2];
  const b = typeof bevel === "number" ? [bevel, bevel, bevel] : bevel;
  const pos: number[] = [], nor: number[] = [], uv: number[] = [], idx: number[] = [];
  const corner = (s: number[], axis: number) => {
    // Vertex on the face of `axis` nearest corner s.
    const p = [0, 1, 2].map(i => s[i] * (i === axis ? half[i] : half[i] - Math.min(b[i], half[i] * .9)));
    const n = [0, 0, 0]; n[axis] = s[axis];
    pos.push(...p); nor.push(...n);
    const [u, v] = axis === 0 ? [2, 1] : axis === 1 ? [0, 2] : [0, 1];
    uv.push(p[u] / (2 * half[u]) + .5, p[v] / (2 * half[v]) + .5);
    return pos.length / 3 - 1;
  };
  const table = new Map<string, number>();
  const get = (s: number[], axis: number) => {
    const k = s.join() + ":" + axis;
    if (!table.has(k)) table.set(k, corner(s, axis));
    return table.get(k)!;
  };
  const A = new THREE.Vector3(), B = new THREE.Vector3(), C = new THREE.Vector3();
  const tri = (i: number, j: number, k: number) => {
    A.fromArray(pos, 3 * i); B.fromArray(pos, 3 * j).sub(A); C.fromArray(pos, 3 * k).sub(A);
    B.cross(C);
    const c = new THREE.Vector3().fromArray(pos, 3 * i).add(C.fromArray(pos, 3 * j)).add(C.fromArray(pos, 3 * k));
    if (B.dot(c) < 0) idx.push(i, k, j); else idx.push(i, j, k);
  };
  const quad = (a: number, b: number, c: number, d: number) => { tri(a, b, c); tri(a, c, d); };
  const signs = [-1, 1];
  for (let axis = 0; axis < 3; axis++) {
    const u = (axis + 1) % 3, v = (axis + 2) % 3;
    for (const s of signs) {
      if (axis === 1 && s < 0 && !bottom) continue;
      const at = (su: number, sv: number) => { const c = [0, 0, 0]; c[axis] = s; c[u] = su; c[v] = sv; return c; };
      quad(get(at(-1, -1), axis), get(at(1, -1), axis), get(at(1, 1), axis), get(at(-1, 1), axis));
      // Edges running along v, between faces `axis` and `u`.
      for (const su of signs) {
        if (!bottom && ((axis === 1 && s < 0) || (u === 1 && su < 0))) continue;
        quad(get(at(su, -1), axis), get(at(su, 1), axis), get(at(su, 1), u), get(at(su, -1), u));
      }
    }
  }
  for (const x of signs) for (const y of signs) for (const z of signs) {
    if (!bottom && y < 0) continue;
    tri(get([x, y, z], 0), get([x, y, z], 1), get([x, y, z], 2));
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  return g;
}
