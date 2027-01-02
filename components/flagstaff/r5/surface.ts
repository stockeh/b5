import * as THREE from "three";
import { secondRound } from "../round-switch";

// Shared surface relief for round 5 materials: anti-tiling, parallax
// occlusion mapping, self-shadowing and micro-shadowing.
// `?r5=0`, `?surface=0`, `?gfx=0` and `?gfx=1` turn it off.
//
// The GLSL declares no samplers, uniforms or varyings. Conventions:
//   uv     in tiles, textures repeat
//   depth  full 0..1 height range in uv units (metres / tile metres)
//   height 0.5 lies on the mesh
//   view, light  unit tangent-space vectors from the surface outward

export function surfaceEnabled(search = typeof location === "undefined" ? "" : location.search) {
  const query = new URLSearchParams(search);
  return secondRound(query) && query.get("r5") !== "0" && query.get("surface") !== "0";
}
export const useSurface = surfaceEnabled();

export interface SurfacePreset {
  /** Full 0..1 height range in metres. */
  depth: number;
  /** Relief is complete before [0] metres and gone after [1]. */
  fade: [number, number];
  /** 0 shifts tiles only, 1 turns them freely. */
  rotation: number;
  /** Strength of traced self-shadowing, 0..1. */
  shadow: number;
  /** Strength of micro-shadowing, 0..1. */
  micro: number;
}

// Starting points for height maps that fill the 0..1 range. Prefer a
// depth fitted to the scan when one is known.
export const surfacePresets = {
  asphalt: { depth: .006, fade: [3, 7], rotation: 1, shadow: .6, micro: .5 },
  gravel: { depth: .025, fade: [6, 14], rotation: 1, shadow: .85, micro: .7 },
  soil: { depth: .03, fade: [6, 14], rotation: 1, shadow: .8, micro: .6 },
  rock: { depth: .06, fade: [12, 30], rotation: 0, shadow: .85, micro: .7 },
  bark: { depth: .02, fade: [5, 12], rotation: 0, shadow: .85, micro: .7 },
  snow: { depth: .03, fade: [6, 14], rotation: 1, shadow: .6, micro: .3 },
  timber: { depth: .01, fade: [4, 10], rotation: 0, shadow: .7, micro: .5 },
} satisfies Record<string, SurfacePreset>;
export type SurfacePresetName = keyof typeof surfacePresets;

export interface SurfaceGlslOptions {
  mobile?: boolean;
  /** Most parallax steps. Desktop 8, mobile 3. 0 disables tracing. */
  steps?: number;
  /** Most self-shadow steps. Desktop 4, mobile 0. */
  shadowSteps?: number;
  /** Channel holding height. Default "b". */
  height?: "r" | "g" | "b" | "a";
  /** Default half width of the used height band around 0.5. */
  span?: number;
  /** Tile cells per texture repeat. Default 1.6. */
  cells?: number;
  /** Emit sampler2DArray overloads. Default true. */
  arrays?: boolean;
}

const f = (v: number) => {
  return (Number.isFinite(v) ? v : 0).toFixed(5).replace(/0+$/, "");
};
const count = (v: number, max: number) => Math.max(0, Math.min(max, Math.round(Number.isFinite(v) ? v : 0)));

export function surfaceGlsl(options: SurfaceGlslOptions = {}) {
  const mobile = !!options.mobile;
  const steps = count(options.steps ?? (mobile ? 3 : 8), 32);
  const shadowSteps = count(options.shadowSteps ?? (mobile ? 0 : 4), 16);
  const channel = ["r", "g", "b", "a"].includes(options.height ?? "b") ? options.height ?? "b" : "b";
  const span = Math.min(.5, Math.max(.02, options.span ?? .5));
  const cells = Math.min(6, Math.max(.25, options.cells ?? 1.6));
  const shared = { steps, shadowSteps, channel, span, mobile };
  return /* glsl */ `
#ifndef R5S_INCLUDED
#define R5S_INCLUDED
struct R5Surface {
  vec2 offset;
  float height;
  float blend;
  float fade;
  vec4 ta, tb, tc; // xy: texture uv, zw: cos and sin of the turn
  vec3 w;
  vec2 gx, gy;
  vec2 info;       // x: trace lod, y: span
  vec4 seam;       // x: band, y: gap per pixel, zw: raw gaps of tiles b, c
};

float r5Sat(float x) { return clamp(x, 0., 1.); }
vec3 r5Unit(vec3 v, vec3 fallback) {
  float l = dot(v, v);
  return l > 1e-20 ? v * inversesqrt(l) : fallback;
}
vec2 r5Turn(vec2 v, vec2 r) { return vec2(r.x * v.x - r.y * v.y, r.y * v.x + r.x * v.y); }
vec2 r5Unturn(vec2 v, vec2 r) { return vec2(r.x * v.x + r.y * v.y, r.x * v.y - r.y * v.x); }

float r5Fade(float dist, vec2 range) {
  float t = r5Sat((dist - range.x) / max(range.y - range.x, 1e-4));
  return 1. - t * t * (3. - 2. * t);
}

// Tangent frame whose x and y follow +u and +v.
mat3 r5Frame(vec3 n, vec3 dpx, vec3 dpy, vec2 dx, vec2 dy) {
  vec3 a = cross(dpy, n), b = cross(n, dpx);
  float side = dot(cross(dpx, dpy), n) < 0. ? -1. : 1.;
  vec3 t = (a * dx.x + b * dy.x) * side;
  vec3 u = (a * dx.y + b * dy.y) * side;
  vec3 other = r5Unit(cross(abs(n.y) < .99 ? vec3(0., 1., 0.) : vec3(1., 0., 0.), n), vec3(1., 0., 0.));
  // Rescale first so tiny derivatives keep their precision.
  float m = max(max(abs(t.x), abs(t.y)), max(abs(t.z), max(max(abs(u.x), abs(u.y)), abs(u.z))));
  if (m <= 0.) return mat3(other, cross(n, other), n);
  t /= m; u /= m;
  t = r5Unit(t, other);
  u = r5Unit(u, cross(n, t));
  return mat3(t, u, n);
}

// World direction into the tangent space of uv = p.xz.
vec3 r5Ground(vec3 dir, vec3 n) {
  vec3 t = r5Unit(vec3(1., 0., 0.) - n * n.x, vec3(0., 0., 1.));
  vec3 u = r5Unit(vec3(0., 0., 1.) - n * n.z, vec3(0., 1., 0.));
  return vec3(dot(dir, t), dot(dir, u), dot(dir, n));
}

vec3 r5Hash(vec2 cell) {
  uvec2 q = uvec2(ivec2(cell) + 65536);
  uint h = (q.x * 0x8da6b343u) ^ (q.y * 0xd8163841u);
  h ^= h >> 16; h *= 0x7feb352du; h ^= h >> 15; h *= 0x846ca68bu; h ^= h >> 16;
  uint g = h * 0x9e3779b9u; g ^= g >> 15; g *= 0x2c1b3c6du; g ^= g >> 12;
  return vec3(float(h & 0xffffu), float(h >> 16), float(g & 0xffffu)) / 65535.;
}

R5Surface r5Plain(vec2 uv, vec2 dx, vec2 dy) {
  R5Surface s;
  s.offset = vec2(0.); s.height = .5; s.blend = 0.; s.fade = 0.;
  s.ta = vec4(fract(uv), 1., 0.);
  s.tb = s.ta; s.tc = s.ta;
  s.w = vec3(1., 0., 0.);
  s.gx = dx; s.gy = dy;
  s.info = vec2(0., ${f(span)});
  s.seam = vec4(0.);
  return s;
}

vec4 r5Cell(vec2 uv, vec2 id, float rotation) {
  vec3 h = r5Hash(id);
  float a = (h.z - .5) * 6.2831853 * rotation;
  vec2 r = rotation > 0. ? vec2(cos(a), sin(a)) : vec2(1., 0.);
  vec2 centre = vec2(id.x + .5 * id.y, id.y * .8660254) * ${f(1 / cells)};
  // Local to the cell, so kilometre coordinates keep their precision.
  return vec4(r5Turn(uv - centre, r) + h.xy, r);
}

// Hexagonal cells on a triangle lattice. Seams are narrow, so most
// pixels read one tile and nearly all others two.
R5Surface r5Tiles(vec2 uv, vec2 dx, vec2 dy, float rotation) {
  R5Surface s = r5Plain(uv, dx, dy);
  vec2 g = uv * ${f(cells)};
  vec2 k = vec2(g.x - .57735027 * g.y, 1.15470054 * g.y);
  vec2 base = floor(k), q = k - base;
  float z = 1. - q.x - q.y;
  vec3 w; vec2 i0, i1, i2;
  if (z > 0.) { w = vec3(z, q.y, q.x); i0 = base; i1 = base + vec2(0., 1.); i2 = base + vec2(1., 0.); }
  else { w = vec3(-z, 1. - q.y, 1. - q.x); i0 = base + 1.; i1 = base + vec2(1., 0.); i2 = base + vec2(0., 1.); }
  // Order by weight.
  vec2 it; float wt;
  if (w.y > w.x) { wt = w.x; w.x = w.y; w.y = wt; it = i0; i0 = i1; i1 = it; }
  if (w.z > w.y) { wt = w.y; w.y = w.z; w.z = wt; it = i1; i1 = i2; i2 = it; }
  if (w.y > w.x) { wt = w.x; w.x = w.y; w.y = wt; it = i0; i0 = i1; i1 = it; }
  // Change of the weight gap across one pixel.
  float gapPx = 1.8 * sqrt(length(dx) * length(dy)) * ${f(cells)};
  // Seams widen with the footprint, then close again once a whole cell
  // spans a few pixels and every tile has filtered toward the mean.
  float band = max(${mobile ? ".12" : ".16"}, min(gapPx * 2., .3));
  band = mix(band, .02, smoothstep(.25, .6, gapPx));
  s.seam = vec4(band, gapPx, w.x - w.y, w.x - w.z);
  w = max(w - (w.x - band), 0.);
  s.w = w / (w.x + w.y + w.z);
  s.blend = 1. - s.w.x;
  s.ta = r5Cell(uv, i0, rotation);
  if (w.y > 0.) s.tb = r5Cell(uv, i1, rotation);
  if (w.z > 0.) s.tc = r5Cell(uv, i2, rotation);
  return s;
}

// Lets the higher tile win inside a seam. The height push plus the
// final edge stays inside the band, so a tile entering the band has no
// weight and cell borders never show.
vec3 r5Seam(vec3 w, vec3 h, float span, vec4 seam) {
  float band = seam.x;
  vec3 gap = vec3(0., -seam.zw);
  float edge = clamp(seam.y * 2., band * .3, band);
  float push = (band - edge) * .5;
  vec3 live = step(1e-6, w);
  vec3 score = gap + push * clamp((h - .5) / (span * .6), -1., 1.) - (1. - live) * 9.;
  float top = max(score.x, max(score.y, score.z));
  vec3 e = max(score - (top - edge), 0.);
  e /= max(e.x + e.y + e.z, 1e-6);
  return e;
}

void r5Shift(inout R5Surface s, vec2 d) {
  s.offset += d;
  s.ta.xy += r5Turn(d, s.ta.zw);
  s.tb.xy += r5Turn(d, s.tb.zw);
  s.tc.xy += r5Turn(d, s.tc.zw);
}

// Height-aware cover of layer b over layer a. t is the plain coverage.
float r5HeightBlend(float a, float b, float t, float soft) {
  t = r5Sat(t); soft = clamp(soft, .01, 1.);
  float d = (b - a) + (t * 2. - 1.) * (1. + soft);
  return r5Sat(.5 + .5 * d / soft);
}

// Micro-shadowing after Chan 2018. Occlusion is read against the mean
// of its map, since scans differ widely in how dark their AO is.
float r5MicroShadow(float ao, float NoL, float strength, float mean) {
  float open = r5Sat(.9 + 1.3 * (ao - mean));
  float v = r5Sat(abs(NoL) + 2. * open * open - 1.);
  return mix(1., v, r5Sat(strength));
}
float r5MicroShadow(float ao, float NoL, float strength) {
  return r5MicroShadow(ao, NoL, strength, .8);
}

float r5SunVisibility(float shadow, float micro) { return r5Sat(min(shadow, micro)); }

${sampling(false, shared)}
${options.arrays === false ? "" : sampling(true, shared)}
#endif
`;
}

interface Shared { steps: number; shadowSteps: number; channel: string; span: number; mobile: boolean }

function sampling(array: boolean, { steps, shadowSteps, channel, span, mobile }: Shared) {
  const P = array ? "highp sampler2DArray tex, float layer" : "sampler2D tex";
  const A = array ? "tex, layer" : "tex";
  const C = (uv: string) => array ? `vec3(${uv}, layer)` : uv;
  const grad = (t: string) => `textureGrad(tex, ${C(`s.${t}.xy`)}, r5Turn(s.gx, s.${t}.zw), r5Turn(s.gy, s.${t}.zw))`;
  const lod = (t: string, o: string, l: string) => `textureLod(tex, ${C(`s.${t}.xy + r5Turn(${o}, s.${t}.zw)`)}, ${l}).${channel}`;
  const N = Math.max(2, steps);
  const nrm = (t: string) => `r5Unturn(${grad(t)}.xy * 2. - 1., s.${t}.zw)`;
  return /* glsl */ `
// Average of the whole map, from its smallest mip.
vec4 r5Mean(${P}) { return textureLod(tex, ${C("vec2(.5)")}, 16.); }

vec4 r5Sample(${P}, R5Surface s) {
  vec4 c = ${grad("ta")};
  if (s.w.y > 0. || s.w.z > 0.) {
    c *= s.w.x;
    if (s.w.y > 0.) c += ${grad("tb")} * s.w.y;
    if (s.w.z > 0.) c += ${grad("tc")} * s.w.z;
  }
  return c;
}

vec3 r5Normal(${P}, R5Surface s) {
  vec2 n = ${nrm("ta")};
  if (s.w.y > 0. || s.w.z > 0.) {
    n *= s.w.x;
    if (s.w.y > 0.) n += ${nrm("tb")} * s.w.y;
    if (s.w.z > 0.) n += ${nrm("tc")} * s.w.z;
  }
  n *= min(1., .98 / max(length(n), 1e-4));
  return vec3(n, sqrt(max(1. - dot(n, n), .03)));
}

float r5Probe(${P}, R5Surface s, vec2 o) {
  float h = ${lod("ta", "o", "s.info.x")};
  if (s.w.y > 0. || s.w.z > 0.) {
    h *= s.w.x;
    if (s.w.y > 0.) h += ${lod("tb", "o", "s.info.x")} * s.w.y;
    if (s.w.z > 0.) h += ${lod("tc", "o", "s.info.x")} * s.w.z;
  }
  return clamp(h, .5 - s.info.y, .5 + s.info.y);
}

vec4 r5Trace(${P}, inout R5Surface s, vec3 view, float depth, float fade, float span) {
  span = clamp(span, .02, .5);
  float lx = length(s.gx), ly = length(s.gy);
  float size = float(textureSize(tex, 0).x);
  // Between the two footprint axes: grazing ground keeps its relief.
  float foot = max(sqrt(sqrt(lx * ly) * min(lx, ly)), max(lx, ly) * .2);
  float texel = max(foot, 1. / max(size, 1.));
  s.info = vec2(max(log2(max(size * texel, 1.)), 0.), span);
  fade = r5Sat(fade);
  depth = max(depth, 0.);

  vec2 slope = view.xy / max(view.z, .25) * depth;
  float reach = length(slope) * 2. * span;
  // Bound the smear at extreme angles.
  if (reach > .2) slope *= .2 / reach;
  ${steps > 0 ? `// Length of the whole ray on screen, in pixels.
  float big = max(max(lx, ly), 1e-12);
  vec2 ex = s.gx / big, ey = s.gy / big, ray = slope * (2. * span / big);
  float det = abs(ex.x * ey.y - ey.x * ex.y);
  float px = min(length(vec2(ey.y * ray.x - ey.x * ray.y, ex.x * ray.y - ex.y * ray.x)) / max(det, 1e-3), 4096.);
  fade *= smoothstep(1., 3., px) * smoothstep(.0, .12, view.z);
  // Keep each step short on screen; longer rays would show layers.
  float hold = min(1., ${f(Math.max(N, 6) * 6)} / max(px * fade, 1e-3));
  slope *= fade * hold;
  px *= fade * hold;` : "fade = 0.;"}
  s.fade = fade;

  vec4 c = vec4(0.);
  bool seam = s.w.y > 0.;
  if (seam) {
    vec4 a = ${grad("ta")}, b = ${grad("tb")}, d = vec4(0.);
    if (s.w.z > 0.) d = ${grad("tc")};
    vec3 w = r5Seam(s.w, vec3(a.${channel}, b.${channel}, d.${channel}), span, s.seam);
    // Keep the strongest tile first.
    vec4 t; float x;
    if (w.y > w.x) { x = w.x; w.x = w.y; w.y = x; t = s.ta; s.ta = s.tb; s.tb = t; t = a; a = b; b = t; }
    if (w.z > w.y) { x = w.y; w.y = w.z; w.z = x; t = s.tb; s.tb = s.tc; s.tc = t; t = b; b = d; d = t; }
    if (w.y > w.x) { x = w.x; w.x = w.y; w.y = x; t = s.ta; s.ta = s.tb; s.tb = t; t = a; a = b; b = t; }
    s.w = w;
    s.blend = 1. - w.x;
    c = a * w.x + b * w.y + d * w.z;
  }
${steps > 0 ? `  if (fade > 0.) {
    float top = .5 + span, bottom = .5 - span;
    float n = clamp(px * .4, ${f(Math.min(3, N))}, ${f(N)});
    float dh = 2. * span / n;
    // Nothing lies above the top, so the first probe is one step down.
    float before = top, level = top - dh;
    float h = r5Probe(${A}, s, slope * (level - .5));
    float gap = level - h, gapBefore = max(top - h, 1e-4);
    for (int i = 1; i < ${N}; i++) {
      if (gap <= 0. || level <= bottom) break;
      before = level; gapBefore = gap;
      level = max(bottom, level - dh);
      gap = level - r5Probe(${A}, s, slope * (level - .5));
    }
    float hit = level;
    if (gap < 0.) {
      hit = mix(level, before, r5Sat(-gap / max(gapBefore - gap, 1e-5)));
${mobile ? "" : `      // Safeguarded secant steps remove the layering of a plain linear
      // crossing for less than the cost of more layers.
      if (px > n) {
        int rounds = px > n * 2.5 ? 2 : 1;
        for (int i = 0; i < 2; i++) {
          if (i >= rounds) break;
          float at = i == 0 ? .5 * (hit + .5 * (level + before)) : hit;
          float g = at - r5Probe(${A}, s, slope * (at - .5));
          if (g > 0.) { before = at; gapBefore = g; } else { level = at; gap = g; }
          hit = mix(level, before, r5Sat(-gap / max(gapBefore - gap, 1e-5)));
        }
      }`}
    }
    r5Shift(s, slope * (hit - .5));
    c = r5Sample(${A}, s);
    s.height = hit;
    return c;
  }` : ""}
  if (!seam) c = ${grad("ta")};
  s.height = c.${channel};
  return c;
}

vec4 r5Trace(${P}, inout R5Surface s, vec3 view, float depth, float fade) {
  return r5Trace(${A}, s, view, depth, fade, ${f(span)});
}

float r5Shadow(${P}, R5Surface s, vec3 light, float depth) {
${shadowSteps > 0 ? `  // A high sun casts next to nothing at these depths.
  if (s.fade <= 0. || depth <= 0. || light.z <= .02 || light.z >= .75) return 1.;
  float span = s.info.y;
  float h0 = clamp(s.height, .5 - span, .5 + span);
  float rise = .5 + span - h0;
  if (rise < span * .04) return 1.;
  // Depths fitted to normals run shallow and four probes miss peaks,
  // so the shadow ray sees somewhat deeper relief.
  vec2 slope = light.xy / max(light.z, .14) * depth * 1.6 * s.fade;
  float len = max(length(slope), 1e-6);
  float texel = exp2(s.info.x) / max(float(textureSize(tex, 0).x), 1.);
  // Most occluders sit close to the hit. Space probes geometrically,
  // starting at least one filtered texel away.
  float up = max(span * .06, texel / len);
  float far = min(rise, .2 / len);
  float seen = smoothstep(1., 3., far * len / texel);
  if (seen <= 0.) return 1.;
  // Filtering flattens relief; restore part of the lost contrast.
  float gain = (1. + .45 * clamp(log2(texel * 1024.), 0., 4.)) / span;
  float occ = 0.;
  for (int i = 0; i < ${shadowSteps}; i++) {
    float u = min(up, far);
    float h = r5Probe(${A}, s, slope * u);
    // Near occluders cast harder shadows than far ones.
    occ = max(occ, (h - h0 - u) * gain * (1. - ${f(.4 / Math.max(shadowSteps, 1))} * float(i)));
    if (occ > .25 || up >= far) break;
    up *= ${f(10.6 ** (1 / Math.max(shadowSteps - 1, 1)))};
  }
  float v = 1. - smoothstep(.0, .25, occ);
  return mix(1., v, seen * s.fade * smoothstep(.02, .16, light.z) * (1. - smoothstep(.55, .75, light.z)));` : "  return 1.;"}
}
`;
}

const direct = "RE_Direct(";

// Runs `code` for each directional light after its shadow map lookup and
// before shading. Scale directLight.color there. Guard costly work with
// `if (directLight.color != vec3(0.))`.
export function surfaceSun(fragmentShader: string, code: string) {
  const source = fragmentShader.replace("#include <lights_fragment_begin>", () => THREE.ShaderChunk.lights_fragment_begin);
  const from = source.indexOf("getDirectionalLightInfo(");
  const at = from < 0 ? -1 : source.indexOf(direct, from);
  if (at < 0) return fragmentShader;
  const line = source.lastIndexOf("\n", at) + 1;
  return source.slice(0, line) + `{\n${code}\n}\n` + source.slice(line);
}

export interface SurfaceMaterialOptions extends Partial<SurfacePreset> {
  preset?: SurfacePresetName;
  /** Metres covered by one uv unit of the mesh. */
  tileMetres: number;
  span?: number;
  /** Mean occlusion of the map. Read from its smallest mip if omitted. */
  aoMean?: number;
  mobile?: boolean;
  /** Share of the occlusion applied to indirect light. Default 1. */
  occlusion?: number;
  /** Overrides the page switch. */
  enabled?: boolean;
}

// Adds the full effect to a MeshStandardMaterial that has map, normalMap
// and an ARM roughnessMap (R occlusion, G roughness, B height) on the
// same uv set. Returns the material untouched when disabled or unsuited.
export function surfaceMaterial<T extends THREE.MeshStandardMaterial>(material: T, options: SurfaceMaterialOptions): T {
  if (!(options.enabled ?? useSurface) || !material.map || !material.normalMap || !material.roughnessMap) return material;
  const p: SurfacePreset = { ...surfacePresets[options.preset ?? "gravel"] };
  for (const key of ["depth", "fade", "rotation", "shadow", "micro"] as const)
    if (options[key] !== undefined) Object.assign(p, { [key]: options[key] });
  const tile = options.tileMetres > 0 ? options.tileMetres : 1;
  const scale = options.mobile ? .6 : 1;
  const depth = f(p.depth / tile);
  const glsl = surfaceGlsl({ mobile: options.mobile, span: options.span, arrays: false });
  const occlusion = f(options.occlusion ?? 1);
  const prior = material.onBeforeCompile;
  const key = material.customProgramCacheKey();
  const tag = `/r5s:${[depth, p.fade.join(","), p.rotation, p.shadow, p.micro, options.span, options.aoMean, !!options.mobile, occlusion].join(":")}`;
  material.customProgramCacheKey = () => key + tag;
  material.onBeforeCompile = function (shader, renderer) {
    prior.call(this, shader, renderer);
    let src = shader.fragmentShader;
    const need = ["#include <common>", "#include <map_fragment>", "#include <normal_fragment_begin>",
      "#include <normal_fragment_maps>", "#include <roughnessmap_fragment>"];
    if (!need.every(n => src.includes(n))) return;
    src = src
      .replace("#include <common>", () => "#include <common>\n" + glsl)
      .replace("#include <normal_fragment_begin>", "")
      .replace("#include <map_fragment>", () => `#include <normal_fragment_begin>
vec2 r5dx = dFdx(vMapUv), r5dy = dFdy(vMapUv);
mat3 r5F = r5Frame(normal, dFdx(-vViewPosition), dFdy(-vViewPosition), r5dx, r5dy);
R5Surface r5S = r5Tiles(vMapUv, r5dx, r5dy, ${f(p.rotation)});
vec4 r5Arm = r5Trace(roughnessMap, r5S, normalize(vViewPosition) * r5F, ${depth},
  r5Fade(length(vViewPosition), vec2(${f(p.fade[0] * scale)}, ${f(p.fade[1] * scale)})));
vec4 sampledDiffuseColor = r5Sample(map, r5S);
diffuseColor *= sampledDiffuseColor;`)
      .replace("#include <roughnessmap_fragment>", "float roughnessFactor = roughness * r5Arm.g;")
      .replace("#include <normal_fragment_maps>", `vec3 mapN = r5Normal(normalMap, r5S);
mapN.xy *= normalScale;
normal = normalize(r5F * mapN);`)
      .replace("#include <aomap_fragment>", `reflectedLight.indirectDiffuse *= mix(1., r5Arm.r, ${occlusion});
reflectedLight.indirectSpecular *= mix(1., r5Arm.r, ${occlusion});`);
    if (material.metalnessMap === material.roughnessMap)
      src = src.replace("#include <metalnessmap_fragment>", "float metalnessFactor = 0.;");
    shader.fragmentShader = surfaceSun(src, `if (directLight.color != vec3(0.)) {
  float r5Sh = mix(1., r5Shadow(roughnessMap, r5S, directLight.direction * r5F, ${depth}), ${f(p.shadow)});
  float r5Mi = r5MicroShadow(r5Arm.r, dot(geometryNormal, directLight.direction), ${f(p.micro)}, ${options.aoMean ? f(options.aoMean) : "r5Mean(roughnessMap).r"});
  directLight.color *= r5SunVisibility(r5Sh, r5Mi);
}`);
  };
  material.needsUpdate = true;
  return material;
}
