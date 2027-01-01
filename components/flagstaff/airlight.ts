import * as THREE from "three";
import { horizon } from "./atmosphere";
import { revisedLighting } from "./lighting-switch";
import { secondRound } from "./round-switch";
import type { World } from "./world";
import { finiteGuard } from "./finite-guard";

// Aerial perspective and shadowed in-scattering for the final pass.
//
// Each view ray integrates three media in closed form: air (Rayleigh),
// an aerosol layer and haze pooled in the basins. A small table, built
// once per frame from the sky model, splits the light in that air into a
// diffuse share and a direct share shaped by the phase functions. A
// low-resolution march shadows the direct share with the sun's shadow map
// and with the terrain, and the post pass upsamples it by depth.
// `?airlight=0`, `?gfx=1` or `?gfx=0` restores the earlier haze.
export function airlightEnabled(search = typeof location === "undefined" ? "" : location.search) {
  const query = new URLSearchParams(search);
  return revisedLighting && query.get("airlight") !== "0" && secondRound(query);
}

const { smoothstep, lerp, clamp } = THREE.MathUtils;

// The spectral atmosphere, when present, publishes the radiance of the
// low air and the direct beam. Otherwise both come from the dome.
const spectral = /\batmoHaze\s*\(/.test(horizon) && /\batmoGlow\b/.test(horizon);
const apparent = spectral && /\batmoSun\b/.test(horizon);
const glf = (x: number) => Number.isInteger(x) ? `${x}.` : String(x);

// Per-metre extinction at the reference height (1700 m) and the balance
// of light. `day` keeps midday near the earlier look; `low` applies
// below 8 degrees of solar elevation.
const day = { rayleigh: 5.2e-5, aerosol: 1.35e-4, basin: 5e-5, mist: 3e-4, shafts: .3, direct: .15, level: .95 };
const low = {
  rayleigh: 6.5e-5, aerosol: 1.5e-4, basin: 2.5e-4, mist: 2.3e-3, shafts: 3,
  direct: spectral ? .7 : .45, morningDirect: spectral ? .65 : .45,
  morning: spectral ? .65 : .8, evening: spectral ? .95 : 1,
  eveningHaze: spectral ? 1.15 : 1.25, morningHaze: spectral ? .6 : 1, morningShafts: spectral ? .75 : 1,
  // How much of the beam's colour the air keeps.
  chroma: spectral ? .75 : .6,
};
// Scale heights in metres and the reach of the shadow-mapped air.
const scale = { aerosol: 1000, basin: 90, mist: 25, near: 90 };
const cal = spectral
  ? { follow: .6, spread: .4, chill: 0, rim: .2, own: .8, leak: .3, skyTint: .3, keep: .15, neutral: .3, shade: .8, knee: 8, twilight: .85, headroom: .5, skirt: .02 }
  : { follow: .4, spread: .5, chill: .35, rim: .2, own: .5, leak: .15, skyTint: .5, keep: .12, neutral: 1, shade: .7, knee: 4, twilight: .5, headroom: .8, skirt: .035 };
const luma = (r: number, g: number, b: number) => .2126 * r + .7152 * g + .0722 * b;

// ---------------------------------------------------------------- terrain
// One coarse copy of the whole survey. Per column it holds the height
// below which the sun is hidden, the ground, and the floor of the
// surrounding basin where cold, hazy air settles.
const N = 512, SPAN = 28672, CELL = SPAN / N, X0 = -2048 - SPAN / 2, Z0 = 3584 - SPAN / 2, DATUM = 2000;

function boxBlur(src: Float32Array, r: number) {
  const tmp = new Float32Array(N * N), out = new Float32Array(N * N), k = 1 / (2 * r + 1);
  for (let j = 0; j < N; j++) {
    let s = 0;
    for (let i = -r; i <= r; i++) s += src[j * N + clamp(i, 0, N - 1)];
    for (let i = 0; i < N; i++) {
      tmp[j * N + i] = s * k;
      s += src[j * N + Math.min(N - 1, i + r + 1)] - src[j * N + Math.max(0, i - r)];
    }
  }
  for (let i = 0; i < N; i++) {
    let s = 0;
    for (let j = -r; j <= r; j++) s += tmp[clamp(j, 0, N - 1) * N + i];
    for (let j = 0; j < N; j++) {
      out[j * N + i] = s * k;
      s += tmp[Math.min(N - 1, j + r + 1) * N + i] - tmp[Math.max(0, j - r) * N + i];
    }
  }
  return out;
}

function reliefField(world: World) {
  const ground = new Float32Array(N * N);
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++)
    ground[j * N + i] = (world.height(X0 + (i + .5) * CELL, Z0 + (j + .5) * CELL) || 1600) - DATUM;
  // Basin floor: a running minimum over ~1 km, then smoothed.
  const low = new Float32Array(N * N), tmp = new Float32Array(N * N), R = 14;
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    let m = Infinity;
    for (let o = -R; o <= R; o += 2) m = Math.min(m, ground[j * N + clamp(i + o, 0, N - 1)]);
    tmp[j * N + i] = m;
  }
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    let m = Infinity;
    for (let o = -R; o <= R; o += 2) m = Math.min(m, tmp[clamp(j + o, 0, N - 1) * N + i]);
    low[j * N + i] = m;
  }
  const floor = boxBlur(boxBlur(low, 12), 12);
  const data = new Uint16Array(N * N * 4);
  const half = THREE.DataUtils.toHalfFloat;
  for (let k = 0; k < N * N; k++) {
    data[4 * k] = half(-1500);
    data[4 * k + 1] = half(ground[k]);
    data[4 * k + 2] = half(Math.min(floor[k], ground[k] + 60));
    data[4 * k + 3] = half(0);
  }
  const texture = new THREE.DataTexture(data, N, N, THREE.RGBAFormat, THREE.HalfFloatType);
  texture.minFilter = texture.magFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  const rays = new Float32Array(3 * N), reach = new Float32Array(3 * N);
  const sun = new THREE.Vector3(0, -1, 0), threshold = 4e-6;
  let next = 0;
  // One sweep away from the sun carries the shadow boundary across the grid.
  function sweep(budget: number) {
    const alongX = Math.abs(sun.x) >= Math.abs(sun.z);
    const major = alongX ? sun.x : sun.z, minor = alongX ? sun.z : sun.x;
    const inv = 1 / Math.max(Math.abs(major), 1e-4);
    const drop = CELL * Math.max(sun.y, .004) * inv, run = CELL * Math.hypot(sun.x, sun.z) * inv;
    if (next === 0) { rays.fill(-1500); reach.fill(0); }
    const end = Math.min(N, next + budget);
    for (let j = next; j < end; j++) {
      const row = major > 0 ? N - 1 - j : j;
      const start = N + Math.round(j * minor * inv);
      for (let i = 0; i < N; i++) {
        const k = alongX ? i * N + row : row * N + i;
        const incoming = rays[start + i] - drop, travel = reach[start + i] + run;
        const blocked = incoming > ground[k];
        rays[start + i] = blocked ? incoming : ground[k];
        reach[start + i] = blocked ? travel : 0;
        data[4 * k] = half(Math.max(incoming, -1500));
        // Penumbra of the half-degree solar disc.
        data[4 * k + 3] = half(Math.min(400, 6 + .0093 * (blocked ? travel : 0)));
      }
    }
    next = end === N ? 0 : end;
    if (!next) texture.needsUpdate = true;
  }
  return {
    texture,
    update(direction: THREE.Vector3) {
      // Spread slow solar motion over several frames; jumps finish at once.
      const moved = sun.distanceToSquared(direction);
      if (moved > (next ? 4 * threshold : threshold)) { sun.copy(direction); next = 0; }
      else if (!next) return;
      sweep(moved < 4 * threshold ? 64 : N);
    },
  };
}

// ---------------------------------------------------------------- shaders
const quad = "varying vec2 st; void main(){ st = uv; gl_Position = vec4(position.xy, 0., 1.); }";

const shared = /* glsl */ `
  uniform vec4 airMedium;   // rayleigh, aerosol, basin haze, near mist (per metre)
  uniform vec4 airState;    // share of this pass, low sun, beam, direct share
  uniform vec3 airBeam;     // beam chromaticity, unit luminance
  uniform vec4 airGlow;     // xy: sun uv, z: glare, w: aspect
  uniform vec4 airRays;     // x: epipolar weight, y: shaft gain, z: level
  const vec4 airHeights = vec4(${(1 / scale.aerosol).toFixed(6)}, ${(1 / scale.basin).toFixed(6)}, ${(1 / scale.mist).toFixed(6)}, ${glf(scale.near)});
  const vec3 airRayleigh = vec3(.46, 1., 2.37);
  const vec3 airAngstrom = vec3(.84, 1., 1.24);
  const vec3 airHaze = vec3(.95, 1., 1.06);
  const vec3 airLuma = vec3(.2126, .7152, .0722);
  float airY(vec3 c) { return max(dot(c, airLuma), 1e-5); }
  float airHG(float mu, float g) {
    float d = 1. + g * g - 2. * g * mu;
    return (1. - g * g) / (d * sqrt(d));
  }
  // Aerosol phase, normalised to a sphere average of one. A broad lobe
  // and a narrow forward peak, softly limited.
  float airPhase(float mu) {
    float p = .85 * airHG(mu, .72) + .15 * airHG(mu, .93);
    return p / (1. + p / 5.);
  }
  // Mean of exp(-k*h) along a segment from h0 rising by dh.
  float airMean(float h0, float dh, float k) {
    float a = clamp(h0 * k, -1.5, 30.), b = clamp((h0 + dh) * k, -1.5, 30.);
    float x = b - a, e = exp(-a);
    return abs(x) > .002 ? e * (1. - exp(-x)) / x : e * (1. - .5 * x);
  }
`;

const field = /* glsl */ `
  uniform sampler2D airRelief;
  vec4 airColumn(vec2 xz) {
    vec4 c = textureLod(airRelief, (xz - vec2(${X0}., ${Z0}.)) / ${SPAN}., 0.);
    return vec4(c.rgb + ${DATUM}., c.a);
  }
`;

const depthCode = /* glsl */ `
  uniform highp sampler2D depthBuffer;
  uniform mat4 invProj;
  float airDepth(vec2 p) {
    float z = textureLod(depthBuffer, p, 0.).x;
    return 1. / (invProj[2].w * (2. * z - 1.) + invProj[3].w);
  }
  vec3 airRay(vec2 p) {
    return vec3((p * 2. - 1.) * vec2(invProj[0][0], invProj[1][1]) + invProj[3].xy, -1.);
  }
`;

// Light in the air, once per frame, around the compass from the sun.
// Row 0: multiply scattered light. Row 1: the horizon far terrain
// dissolves into. Row 3: direct sunlight before the phase function.
// Row 2: mean dome, sun visibility, nearby cover and the sky by the sun.
function lightShader(gain: boolean) {
  return /* glsl */ `
  varying vec2 st;
  ${horizon}
  ${shared}
  ${depthCode}
  ${finiteGuard}
  uniform sampler2D colorBuffer;
  uniform bool seated;
  uniform mat4 driveToWorld;
  // Trees and walls standing above the eye's level.
  float standing(vec2 p, float far) {
    float z = airDepth(p);
    if (seated && z < 3.) return 0.;
    vec3 w = mat3(driveToWorld) * (airRay(p) * z);
    return (1. - smoothstep(far * .4, far, z)) * smoothstep(-1., 4., w.y);
  }
  vec3 dome(vec3 d) {
    float up = max(d.y, 0.);
    ${spectral ? `float band = exp(-mix(12., 60., skyGain.z) * up);
    return mix(clearSky(d), horizonLight(d), band * (1. - skyGain.z));` : gain ? `return mix(horizonLight(d), clearSky(d), skyGain.w * (1. - exp(-mix(12., 40., skyGain.z) * up)));`
      : `vec3 h = horizonLight(d); return mix(h, clearSky(d), physicalSky() * (1. - exp(-12. * up)));`}
  }
  vec3 bearing(float a, float up) {
    vec2 s = sun.xz / max(length(sun.xz), 1e-4);
    vec2 f = mat2(cos(a), sin(a), -sin(a), cos(a)) * s * sqrt(1. - up * up);
    return vec3(f.x, up, f.y);
  }
  vec3 lowAir(float a) {
    return mix(${spectral ? "atmoHaze" : "dome"}(bearing(a, .10)), horizonLight(bearing(a, .02)), ${glf(cal.rim)});
  }
  void main() {
    int row = int(gl_FragCoord.y), col = int(gl_FragCoord.x);
    float a = (float(col) / 63.) * 3.14159265;
    if (row == 1) { gl_FragColor = vec4(horizonLight(bearing(a, .02)), 1.); return; }
    if (row == 2) {
      if (col == 0) {
        vec3 sum = vec3(0.);
        for (int i = 0; i < 8; i++) {
          float b = (float(i) + .5) / 8. * 3.14159265;
          sum += dome(bearing(b, .15)) + dome(bearing(b, .5));
        }
        gl_FragColor = vec4(sum / 16., 1.);
        return;
      }
      if (col == 2) {
        // Share of nearby occluders around the sun and across the view.
        float cover = 0., wide = 0.;
        vec2 c = clamp(airGlow.xy, .1, .9);
        for (int i = 0; i < 64; i++) {
          float r = sqrt((float(i) + .5) / 64.);
          float t = float(i) * 2.39996;
          vec2 o = vec2(cos(t), sin(t)) * r;
          cover += standing(clamp(c + o * vec2(.4 / airGlow.w, .4), .001, .999), 600.);
          wide += standing(vec2(.5, .6) + o * vec2(.48, .38), 250.);
        }
        gl_FragColor = vec4(wide / 64., cover / 64., 0., 1.);
        return;
      }
      if (col == 3) { gl_FragColor = vec4(dome(normalize(vec3(sun.x, max(sun.y, .04), sun.z))), 1.); return; }
      if (col > 3) { gl_FragColor = vec4(0.); return; }
      // Visible share of the sun, over a footprint wide enough that
      // passing needles fade the glare smoothly.
      float seen = 0., total = 0.;
      vec3 tint = vec3(0.);
      if (airGlow.z > 0.) {
        for (int i = 0; i < 64; i++) {
          float q = (float(i) + .5) / 64., r = sqrt(q) * .02, w = 1. - .8 * q;
          float t = float(i) * 2.39996;
          vec2 p = airGlow.xy + vec2(cos(t) / airGlow.w, sin(t)) * r;
          total += w;
          if (any(lessThan(p, vec2(0.))) || any(greaterThan(p, vec2(1.)))) continue;
          float open = step(14100., airDepth(p)) * w;
          seen += open;
          tint += min(hdrClean(textureLod(colorBuffer, p, 0.).rgb), 12.) * open;
        }
      }
      gl_FragColor = vec4(tint / max(seen, 1e-3), seen / max(total, 1e-3));
      return;
    }
    vec3 ring = vec3(0.);${spectral ? "" : " vec3 high = vec3(0.);"}
    float meanPhase = 0.;
    for (int i = 0; i < 12; i++) {
      float b = (float(i) + .5) / 12. * 3.14159265;
      ring += lowAir(b);
      ${spectral ? "" : "high += dome(bearing(b, .4));"}
      meanPhase += airPhase(dot(bearing(b, 0.), sun));
    }
    ring /= 12.; ${spectral ? "" : "high /= 12.;"} meanPhase /= 12.;
    vec3 here = lowAir(a);
    float f = airState.w * airState.z;
    float ringY = airY(ring);
    if (row == 0) {
      // Multiple scattering keeps part of the dome's directionality.
      vec3 amb = mix(here, ring, ${glf(cal.spread)} * airState.z);
      ${spectral ? "" : `float y = airY(amb);
      vec3 cool = mix(dome(bearing(a, .35)), high, .5);
      amb = mix(amb, cool / airY(cool) * y, mix(.1, ${glf(cal.chill)} + .25 * (1. - airState.z), airState.y));`}
      gl_FragColor = vec4(amb * (1. - f) * airRays.z, 1.);
      return;
    }
    // Direct light. Its mean around the compass restores what the
    // ambient share gave up.
    vec3 tint = mix(here / airY(here), airBeam, ${glf(cal.own)});
    float y = mix(ringY, airY(here), ${glf(cal.follow)});
    gl_FragColor = vec4(tint / airY(tint) * (y * f * airRays.z / meanPhase), 1.);
  }`;
}

const lookup = /* glsl */ `
  uniform sampler2D airLight;
  vec4 airRow(float a, float row) { return textureLod(airLight, vec2((a * 63. + .5) / 64., (row + .5) / 4.), 0.); }
  float airBearing(vec3 ray) {
    vec2 f = ray.xz / max(length(ray.xz), 1e-4), s = sun.xz / max(length(sun.xz), 1e-4);
    return acos(clamp(dot(f, s), -1., 1.)) / 3.14159265;
  }
`;

function marchShader(rawDepth: boolean) {
  return /* glsl */ `
  varying vec2 st;
  ${shared}
  ${field}
  ${depthCode}
  uniform mat4 driveToWorld;
  uniform mat4 shadowProject;
  uniform highp ${rawDepth ? "sampler2D" : "sampler2DShadow"} lightDepth;
  uniform sampler2D occluders;
  uniform vec4 ridgeArea;
  uniform vec3 ridgeDecode;
  float fine(vec3 p, float wide) {
    vec2 uv = (p.xz - ridgeArea.xy) / ridgeArea.zw;
    vec2 e = min(uv, 1. - uv);
    float w = smoothstep(0., .06, min(e.x, e.y));
    if (w <= 0.) return wide;
    float h = dot(ridgeDecode, vec3(textureLod(occluders, uv, 0.).rg, 1.));
    return mix(wide, max(h, wide - 30.), w);
  }
  void main() {
    ivec2 c = ivec2(gl_FragCoord.xy);
    float d = airDepth(st);
    vec3 v = airRay(st);
    float stretch = length(v);
    vec3 ray = mat3(driveToWorld) * (v / stretch);
    vec3 eye = driveToWorld[3].xyz;
    float dist = min(d * stretch, 12000.);
    ivec2 q = c & 3;
    int index = ((q.x ^ q.y) & 1) * 8 + (q.y & 1) * 4 + (((q.x ^ q.y) >> 1) & 1) * 2 + ((q.y >> 1) & 1);
    float jitter = (float(index) + .5) / 16.;

    // Near: the sun's shadow map.
    float range = min(dist, airHeights.w);
    float nearLit = 0.;
    if (airState.z > 0. && range > 4.) {
      vec3 p0 = (shadowProject * vec4(eye, 1.)).xyz;
      vec3 dp = mat3(shadowProject) * ray;
      vec3 mid = eye + ray * range * .6;
      vec4 c0 = airColumn(eye.xz), c1 = airColumn((eye + ray * range).xz);
      float open = smoothstep(-6., 6., mid.y - fine(mid, mix(c0.r, c1.r, .6)));
      float sum = 0., total = 1e-4;
      const int steps = 20;
      if (open > 0.) for (int i = 0; i < steps; i++) {
        float u = (float(i) + jitter) / float(steps);
        float t = 4. + (range - 4.) * u;
        vec3 s = p0 + dp * t;
        vec3 e = min(s, 1. - s);
        float inside = smoothstep(.01, .12, min(e.x, e.y)) * smoothstep(.0, .06, e.z);
        float lit = ${rawDepth ? "step(s.z, textureLod(lightDepth, s.xy, 0.).r)" : "textureLod(lightDepth, s, 0.)"};
        float above = eye.y + ray.y * t - mix(c0.g, c1.g, u);
        float dens = .35 + .65 * exp(-max(above, 0.) * airHeights.z);
        float w = dens * (.05 + 2. * u * u) * smoothstep(4., 12., t) + 1e-3;
        sum += mix(.6, lit, inside) * w;
        total += w;
      }
      nearLit = open * sum / total;
    }

    // Far: walk the terrain shadow boundary. Each segment's lit share
    // comes from where it crosses the boundary, so no jitter is needed.
    float farLit = 0., weight = 0.;
    if (dist > 30. && airState.z > 0. && d < 14100.) {
      float t0 = 20.;
      vec3 a = eye + ray * t0;
      vec4 ca = airColumn(a.xz);
      float ha = a.y - fine(a, ca.r);
      float through = 1.;
      const int steps = 12;
      float grow = pow(dist / t0, 1. / float(steps));
      for (int i = 0; i < steps; i++) {
        float t1 = t0 * grow;
        vec3 b = eye + ray * t1;
        vec4 cb = airColumn(b.xz);
        float hb = b.y - fine(b, cb.r);
        float len = t1 - t0;
        float pen = max(cb.a, 4.);
        float lo = min(ha, hb), hi = max(ha, hb);
        float lit = clamp((hi + pen) / (hi - lo + 2. * pen), 0., 1.);
        float basin = airMean(a.y - ca.b, (b.y - cb.b) - (a.y - ca.b), airHeights.y) * airMedium.z;
        float mie = airMean(a.y - 1700., b.y - a.y, airHeights.x) * airMedium.y + airMedium.x;
        // Haze hugging the slopes carries the visible cutoff.
        float hug = airMean(a.y - ca.g, (b.y - cb.g) - (a.y - ca.g), 1. / 60.) * 2e-4;
        float tau = (basin + mie + hug) * len;
        float w = through * (1. - exp(-tau));
        farLit += lit * w;
        weight += w;
        through *= exp(-tau);
        t0 = t1; a = b; ca = cb; ha = hb;
      }
      farLit /= max(weight, 1e-6);
    } else if (d < 14100.) {
      vec3 m = eye + ray * min(dist, 200.);
      farLit = airState.z > 0. ? smoothstep(-6., 6., m.y - fine(m, airColumn(m.xz).r)) : 1.;
    }

    // Beyond the shadow map, crowns and crests between this air and the
    // sun lie along the epipolar line. Gather the open sky near the sun
    // along that line.
    float epi = 1.;
    if (airRays.x > 0.) {
      vec2 toSun = airGlow.xy - st;
      float scale = 2. * invProj[1][1];
      float len = length(toSun * vec2(airGlow.w, 1.)) * scale;
      if (len < 1.3) {
        float acc = 0., tot = 0.;
        for (int i = 0; i < 24; i++) {
          float u = (float(i) + jitter) / 24.;
          float s = u * (1.5 - .5 * u);
          vec2 p = st + toSun * s;
          float r = (1. - s) * len;
          float w = (1.5 - u) * (.3 + exp(-r / .25)) * exp(-s * len * 2.5);
          float z = airDepth(clamp(p, .001, .999));
          acc += w * smoothstep(1500., 6000., z);
          tot += w;
        }
        epi = acc / tot;
      }
    }
    gl_FragColor = vec4(nearLit, farLit, epi, d);
  }`;
}

// Average one period of the 4x4 jitter tile.
const blurShader = /* glsl */ `
  uniform highp sampler2D source;
  const float reach = ${glf(scale.near)};
  uniform vec4 airGlow;
  uniform vec4 airRays;
  varying vec2 st;
  void main() {
    ivec2 c = ivec2(gl_FragCoord.xy), size = textureSize(source, 0) - 1;
    vec4 m = texelFetch(source, c, 0);
    vec3 sum = vec3(0.);
    vec2 total = vec2(0.);
    float tol = 1. / (.15 * m.a + .5);
    float mn = min(m.a, reach);
    for (int y = -2; y < 2; y++) for (int x = -2; x < 2; x++) {
      vec4 s = texelFetch(source, clamp(c + ivec2(x, y), ivec2(0), size), 0);
      float w = max(0., 1. - abs(s.a - m.a) * tol);
      // Past the near range every ray crosses the same air.
      float wn = max(w, max(0., 1. - abs(min(s.a, reach) - mn) / (.15 * mn + .5)));
      sum += s.xyz * vec3(wn, w, 1.);
      total += vec2(wn, w);
    }
    vec3 o = sum / vec3(total, 16.);
    if (airRays.x > 0.) {
      // Contrast across neighbouring epipolar lines.
      vec2 dir = (airGlow.xy - st) * vec2(size);
      vec2 across = normalize(vec2(-dir.y, dir.x) + 1e-4) * float(size.y) * .07;
      float avg = 0.;
      for (int i = 1; i <= 4; i++) {
        vec2 k = across * float(i) * .5;
        avg += texelFetch(source, clamp(c + ivec2(k), ivec2(0), size), 0).z;
        avg += texelFetch(source, clamp(c - ivec2(k), ivec2(0), size), 0).z;
      }
      avg /= 8.;
      o.z = clamp(o.z * .6 + (o.z - avg) * 2., 0., 1.3);
    }
    gl_FragColor = vec4(o, m.a);
  }`;

const resolve = (graded: boolean) => /* glsl */ `
  ${shared}
  ${lookup}
  ${field}
  uniform highp sampler2D airVolume;
  vec3 airResolve(float d) {
    ivec2 size = textureSize(airVolume, 0);
    vec2 f = st * vec2(size) - .5;
    ivec2 b = ivec2(floor(f));
    f -= vec2(b);
    vec2 sum = vec2(0.), near = vec2(1.);
    float total = 0., gap = 1e9, tol = 1. / (.2 * d + 1.), epi = 0.;
    for (int i = 0; i < 4; i++) {
      ivec2 o = ivec2(i & 1, i >> 1);
      vec4 s = texelFetch(airVolume, clamp(b + o, ivec2(0), size - 1), 0);
      vec2 k = mix(1. - f, f, vec2(o));
      float off = abs(s.a - d) * tol;
      float w = (k.x * k.y + .01) * max(0., 1. - off);
      sum += s.xy * w;
      epi += s.z * k.x * k.y;
      total += w;
      if (off < gap) { gap = off; near = s.xy; }
    }
    return vec3(mix(near.xy, sum.xy / max(total, 1e-4), smoothstep(0., .15, total)), epi);
  }
  // Undo the land's white balance that follows, so air keeps its colour.
  vec3 airNeutral(float d) {
    ${graded ? `vec3 wb = mix(mix(balance, vec3(1.), grade.w * smoothstep(12000., 14000., d)), mix(vec3(1., 1.09, 1.13), vec3(1.), grade.w), smoothstep(350., 2400., d));`
      : `vec3 wb = mix(balance, vec3(1., 1.09, 1.13), smoothstep(350., 2400., d));`}
    return mix(vec3(1.), 1. / wb, ${glf(cal.neutral)});
  }
  vec3 airKnee(vec3 c, float knee) { return c / (1. + airY(c) / knee); }
  // Hold added light within what the display can show.
  float airKey(float level, float room) {
    #ifdef TONE_MAPPING
      float shown = level * toneMappingExposure;
    #else
      float shown = level;
    #endif
    return level * min(1., room / shown);
  }

  vec3 airScatter(vec3 col, vec3 pos, float d, float glazing, bool sky, float mask) {
    float dist = length(pos);
    vec3 ray = mat3(driveToWorld) * (pos / dist);
    vec3 eye = driveToWorld[3].xyz;
    vec3 vol = airResolve(d);
    float mu = dot(ray, sun);
    float level = airY(texelFetch(airLight, ivec2(0, 2), 0).rgb);
    vec3 wb = airNeutral(d);

    // Shafts: near air through the shadow map, farther air along epipolar lines.
    vec3 shafts = vec3(0.);
    float mistT = 1.;
    if (airState.z > 0. && glazing > 0.) {
      vec2 env = texelFetch(airLight, ivec2(2, 2), 0).xy;
      vec3 around = texelFetch(airLight, ivec2(3, 2), 0).rgb;
      vec3 tint = mix(airBeam, around / airY(around), ${glf(cal.skyTint)});
      float range = min(dist, airHeights.w);
      // Mist lingers among trees and in hollows.
      float shelter = mix(.1, 1., smoothstep(.08, .32, max(env.x, env.y * airRays.x)));
      float path = max(range - 6., 0.) * (.4 + .6 * airMean(2., ray.y * range, airHeights.z)) * shelter;
      float vis = smoothstep(.3, .92, vol.x);
      float sp = airHG(mu, .78) + .2 * airHG(mu, .9);
      sp /= 1. + sp / 14.;
      float slab = 1. - exp(-max(dist - 4., 0.) / 45.);
      float broken = mix(.1, 1., smoothstep(.08, .3, max(env.y, env.x)));
      float lobe = exp(-(1. - mu) * 10.) + .5 * exp(-(1. - mu) * 40.);
      float amount = airMedium.w * path * vis * sp + airRays.y * airRays.x * slab * vol.z * lobe * broken;
      float key = airKey(level, ${glf(cal.headroom)});
      shafts = tint * wb * (key * airState.z * glazing * amount * mix(.3, 1., mask));
      shafts = airKnee(shafts, key * 2.);
      mistT = exp(-airMedium.w * path * .6 * airState.z * glazing * mask);
    }
    if (sky) return col * mix(1., mistT, .5) + shafts * .5 / (1. + airY(col) / (level * 3.));

    if (sunLight > 0.) {
      float inSun = mountainLight(eye + ray * dist);
      col *= mix(vec3(1.), vec3(.81, .88, .97), (1. - inSun) * sunLight);
    }

    // Optical depth of each constituent, integrated in closed form.
    float h0 = eye.y - 1700., rise = ray.y * dist;
    // The dry eastern basin stays clearer.
    float dry = smoothstep(.04, .62, ray.x) * (1. - smoothstep(3050., 4900., eye.z)) * (1. - smoothstep(.01, .12, ray.y));
    vec3 tauR = airRayleigh * (airMedium.x * dist * airMean(h0, rise, 1. / 8000.));
    vec3 tauM = airAngstrom * (airMedium.y * mix(1., .65, dry) * dist * airMean(h0, rise, airHeights.x));
    float basin = 0.;
    if (dist > 20.) {
      vec4 c0 = airColumn(eye.xz), c1 = airColumn((eye + ray * dist).xz);
      float b0 = eye.y - c0.b, b1 = eye.y + rise - c1.b;
      basin = airMedium.z * dist * airMean(b0, b1 - b0, airHeights.y) * mix(1., .6, dry);
    }
    vec3 tauB = airHaze * (basin + groundMist(eye, ray, min(dist, 48.)));
    vec3 tau = tauR + tauM + tauB;
    vec3 T = exp(-tau);

    float bearing = airBearing(ray);
    vec3 amb = airRow(bearing, 0.).rgb;
    vec3 beam = airRow(bearing, 3.).rgb;
    float vis = vol.y;
    float shade = mix(1., vis, airState.z);
    // Shaded air loses some of its fill too, and turns cooler.
    amb *= mix(vec3(.86, .95, 1.08) * mix(.85, ${glf(cal.shade)}, airState.y), vec3(1.), shade);
    beam *= mix(${glf(cal.leak)}, 1., vis);

    float phaseR = .75 * (1. + mu * mu);
    float phaseM = airPhase(mu);
    vec3 sR = tauR, sM = tauM * .94 + tauB * .98;
    vec3 src = sR * (amb + beam * phaseR) + sM * (amb + beam * phaseM);
    // The illuminants came from saturated air; remove its spectrum.
    vec3 mixT = airRayleigh * airMedium.x + airAngstrom * airMedium.y + airMedium.z * .3;
    vec3 mixS = airRayleigh * airMedium.x + airAngstrom * airMedium.y * .94 + airMedium.z * .3 * .98;
    vec3 S = src / max(tau, vec3(1e-6)) * (mixT / mixS);
    S = airKnee(S, level * ${glf(cal.knee)}) * ${(1 + 1 / cal.knee).toFixed(4)};

    float distant = smoothstep(mix(mix(2500., 3500., airState.y), 5900., dry), 11500., dist);
    vec3 edge = distant > 0. && ray.x > .12 ? skylineLight(ray, eye) : airRow(bearing, 1.).rgb;
    float keep = mix(.23, ${glf(cal.keep)}, airState.y);
    S = mix(S * wb, edge, keep + (1. - keep) * distant);
    T *= 1. - distant;
    col = col * T + S * (1. - T) * glazing;
    return col * mistT + shafts / (1. + airY(col) / (level * 2.5));
  }

  vec3 airGlare(vec3 col, vec3 pos, float mask) {
    if (airGlow.z <= 0. || mask <= 0.) return col;
    vec4 seen = texelFetch(airLight, ivec2(1, 2), 0);
    if (seen.a <= 0.) return col;
    vec3 ray = mat3(driveToWorld) * normalize(pos);
    vec3 o = ray - ${apparent ? "atmoSun.xyz" : "sun"};
    float th2 = dot(o, o);
    if (th2 > 1.) return col;
    float level = airY(texelFetch(airLight, ivec2(0, 2), 0).rgb);
    // Veiling glare of the eye and lens: a tight core, a halo and a wide skirt.
    float core = 1. / (1. + th2 / .0003);
    float halo = 1. / pow(1. + th2 / .005, 1.5);
    float skirt = exp(-sqrt(th2) / .25) * (1. - smoothstep(.5, 1., th2));
    float g = 2.5 * core + .7 * halo + ${glf(cal.skirt)} * skirt;
    // Light leaking between needles is dimmer than an open disc.
    float cover = texelFetch(airLight, ivec2(2, 2), 0).y;
    g *= mix(1., .6, smoothstep(.15, .45, cover));
    // Clouds in front of the disc dim the glare.
    float bright = clamp(airY(seen.rgb) / (level * 4.), .4, 1.);
    float key = airKey(level, .6);
    return col + airBeam * (g * key * airGlow.z * seen.a * bright * mask);
  }

  vec3 airlight(vec3 col, vec3 pos, float d, float jitter, float glazing, float mask) {
    bool sky = d >= 14100.;
    vec3 o = col;
    if (airState.x < 1. && !sky) o = air(col, pos, jitter, glazing);
    if (airState.x > 0.) {
      if (glazing > 0. || !sky) {
        vec3 n = airScatter(col, pos, d, glazing, sky, seated ? 1. : mask);
        n = airGlare(n, pos, seated ? glazing : mix(.5, 1., mask));
        o = mix(o, n, airState.x);
      }
    }
    return o;
  }
`;

export function airlight(world: World, direct: THREE.DirectionalLight, post: THREE.ShaderMaterial) {
  const { renderer, camera, mobile } = world;
  const anchor = "if(hazeDepth < 14100.) col = air(col,pos*(hazeDepth/d),random,glazing);";
  const entry = "void main(){";
  if (mobile || !airlightEnabled() || !renderer.extensions.has("EXT_color_buffer_float")
    || !post.fragmentShader.includes(anchor) || !post.fragmentShader.includes(entry)) return undefined;
  const u = post.uniforms;
  const relief = reliefField(world);
  const rays = new THREE.Vector4(), medium = new THREE.Vector4(), state = new THREE.Vector4();
  const beam = new THREE.Vector3(1, 1, 1), glow = new THREE.Vector4();
  const common = {
    airMedium: { value: medium }, airState: { value: state },
    airBeam: { value: beam }, airGlow: { value: glow }, airRays: { value: rays },
  };
  const make = (w: number, h: number, filter: THREE.MagnificationTextureFilter) => new THREE.WebGLRenderTarget(w, h, {
    type: THREE.HalfFloatType, depthBuffer: false, minFilter: filter, magFilter: filter,
  });
  const table = make(64, 4, THREE.LinearFilter), volume = make(1, 1, THREE.NearestFilter), smooth = make(1, 1, THREE.NearestFilter);
  const geometry = new THREE.PlaneGeometry(2, 2);
  const lens = new THREE.Camera();
  const pass = (fragmentShader: string, uniforms: Record<string, THREE.IUniform>) => {
    const material = new THREE.ShaderMaterial({ vertexShader: quad, fragmentShader, uniforms, depthTest: false, depthWrite: false, toneMapped: false });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.frustumCulled = false;
    return { material, scene: new THREE.Scene().add(mesh) };
  };
  const pick = (...names: string[]) => Object.fromEntries(names.filter(n => u[n]).map(n => [n, u[n]]));
  // Share whichever uniforms the sky model declares.
  const declared = new Set([...horizon.matchAll(/uniform\s+(?:\w+p\s+)?\w+\s+([^;]+);/g)].flatMap(m => m[1].split(",").map(n => n.trim())));
  const lightPass = pass(lightShader(!!u.skyGain), {
    ...common, ...pick(...declared, "depthBuffer", "invProj", "colorBuffer", "seated", "driveToWorld"),
  });
  const marchPass = pass(marchShader(renderer.shadowMap.type === THREE.BasicShadowMap), {
    ...common, airRelief: { value: relief.texture },
    ...pick("depthBuffer", "invProj", "driveToWorld", "shadowProject", "lightDepth", "occluders", "ridgeArea", "ridgeDecode"),
  });
  const blurPass = pass(blurShader, { ...common, source: { value: volume.texture } });
  const passes = [lightPass, marchPass, blurPass];

  Object.assign(u, common, { airLight: { value: table.texture }, airVolume: { value: smooth.texture }, airRelief: { value: relief.texture } });
  post.fragmentShader = post.fragmentShader
    .replace(entry, () => resolve(!!u.grade) + entry)
    .replace(anchor, "col = airlight(col, pos * (hazeDepth / d), hazeDepth, random, glazing, image.a);");

  const projected = new THREE.Vector3(), disc = new THREE.Vector3();
  const draw = (target: THREE.WebGLRenderTarget, p: typeof lightPass) => {
    renderer.setRenderTarget(target);
    renderer.render(p.scene, lens);
  };
  return {
    prepare: () => Promise.all(passes.map(p => renderer.compileAsync(p.scene, lens))),
    render(width: number, height: number) {
      const sun = world.sky.sun;
      const deg = THREE.MathUtils.radToDeg(Math.asin(clamp(sun.y, -1, 1)));
      // Night keeps the earlier haze.
      const share = smoothstep(deg, -9, -5);
      state.x = share;
      if (share <= 0) return;
      const dusk = 1 - smoothstep(deg, 8, 24);
      const risen = smoothstep(deg, -2, 3);
      const morning = smoothstep(sun.x, -.2, .2);
      const c = direct.color, y = Math.max(luma(c.r, c.g, c.b), 1e-4);
      const power = sun.y > 0 ? direct.intensity * y * renderer.toneMappingExposure : 0;
      if (power > 0) {
        // Partial adaptation to the colour of the beam.
        const e = spectral ? lerp(.6, low.chroma, dusk) : .6;
        beam.set((c.r / y) ** e, (c.g / y) ** e, (c.b / y) ** e);
        beam.divideScalar(luma(beam.x, beam.y, beam.z));
      }
      // The spectral beam reaches full strength quickly, so ease its light in.
      const lit = smoothstep(power, 0, 1.2) * (spectral ? smoothstep(deg, 0, 3) : 1);
      if (lit > 0) relief.update(world.sunDirection);
      const eve = lerp(low.eveningHaze, low.morningHaze, morning);
      medium.set(lerp(day.rayleigh, low.rayleigh * eve, dusk), lerp(day.aerosol, low.aerosol * eve, dusk),
        lerp(day.basin, low.basin, dusk) * lerp(.6, 1, risen), lerp(day.mist, low.mist, dusk));
      state.set(share, dusk, lit, lerp(day.direct, lerp(low.direct, low.morningDirect, morning), dusk));

      const seen = apparent ? u.atmoSun?.value as THREE.Vector4 | undefined : undefined;
      if (seen) disc.set(seen.x, seen.y, seen.z); else disc.copy(sun);
      projected.copy(camera.position).addScaledVector(disc, 1000).project(camera);
      const off = projected.z < 1 ? Math.max(Math.abs(projected.x), Math.abs(projected.y)) : 9;
      const facing = 1 - smoothstep(off, .9, 1.05);
      glow.set(projected.x * .5 + .5, projected.y * .5 + .5, facing * lerp(.35, 1, dusk) * smoothstep(deg, -.5, 1.5), width / height);
      const level = lerp(day.level, lerp(low.evening, low.morning, morning), dusk) * lerp(cal.twilight, 1, risen);
      rays.set((1 - smoothstep(off, .9, 1.3)) * lit, lerp(day.shafts, low.shafts * lerp(1, low.morningShafts, morning), dusk), level, 0);

      // A third of the frame, capped so supersampling adds no marching.
      const h = Math.round(clamp(height / 3, 300, 400)), w = Math.round(h * width / height);
      volume.setSize(w, h); smooth.setSize(w, h);
      draw(table, lightPass);
      draw(volume, marchPass);
      draw(smooth, blurPass);
    },
    dispose() {
      relief.texture.dispose();
      for (const t of [table, volume, smooth]) t.dispose();
      for (const p of passes) p.material.dispose();
      geometry.dispose();
    },
  };
}
