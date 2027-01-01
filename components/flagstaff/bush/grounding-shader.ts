import * as THREE from "three";
import { rng } from "./grounding-species";
import { C, CARD, PART, type BushLibrary, type BushMaterials } from "./lead-types";

// Seating and surface response shared by every bush representation.

export const seatGlsl = /* glsl */ `
vec3 bushSeat(vec3 o, vec2 grad, float h) {
  // Each stem leaves the slope where it stands. Taller crowns grow
  // back toward level; low mats keep following the ground.
  float keep = mix(.85, .35, smoothstep(.6, 3., h));
  float knee = clamp(.3 * h, .25, .8);
  float hold = 1. - (1. - keep) * smoothstep(knee, knee + max(1., .6 * h), o.y);
  return vec3(o.x, o.y + dot(grad, o.xz) * hold, o.z);
}
`;

// Tileable noise. R broad warped clumps, G medium, B fine grain,
// A lumpy cells.
export function noiseTexture(N = 128) {
  const r = rng(5521), data = new Uint8Array(N * N * 4);
  const lattice = (cx: number, cy = cx) => {
    const g = Float32Array.from({ length: cx * cy }, r);
    return (x: number, y: number) => {
      const u = x / N * cx, v = y / N * cy, i = Math.floor(u), j = Math.floor(v);
      let a = u - i, b = v - j; a = a * a * (3 - 2 * a); b = b * b * (3 - 2 * b);
      const i0 = ((i % cx) + cx) % cx, j0 = ((j % cy) + cy) % cy, i1 = (i0 + 1) % cx, j1 = (j0 + 1) % cy;
      const p = g[j0 * cx + i0] + (g[j0 * cx + i1] - g[j0 * cx + i0]) * a, q = g[j1 * cx + i0] + (g[j1 * cx + i1] - g[j1 * cx + i0]) * a;
      return p + (q - p) * b;
    };
  };
  const fbm = (c: number, n = 4) => {
    const o = Array.from({ length: n }, (_, k) => lattice(c << k));
    return (x: number, y: number) => { let s = 0, w = .5, t = 0; for (const f of o) { s += w * f(x, y); t += w; w *= .55; } return s / t; };
  };
  const wx = fbm(4, 2), wy = fbm(4, 2), base = fbm(4), mid = fbm(8, 3), fine = fbm(32, 2), st = lattice(12, 16), st2 = lattice(24, 32);
  const ch = [
    (x: number, y: number) => base(x + (wx(x, y) - .5) * 60, y + (wy(x, y) - .5) * 60),
    mid, fine,
    (x: number, y: number) => .6 * st(x, y) + .4 * st2(x, y),
  ];
  // Equalise each channel so thresholds map evenly onto coverage.
  for (let c = 0; c < 4; c++) {
    const v = new Float32Array(N * N);
    for (let i = 0; i < N * N; i++) v[i] = ch[c](i % N, (i / N) | 0);
    const order = Array.from(v.keys()).sort((a, b) => v[a] - v[b]);
    order.forEach((i, k) => { data[i * 4 + c] = Math.round(255 * k / (N * N - 1)); });
  }
  const t = new THREE.DataTexture(data, N, N, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true; t.needsUpdate = true;
  return t;
}

// Mean luminance of the evergreen foliage, so the needle breakup below
// follows whatever the materials deliver without shifting coverage.
export function foliageLuminance(library?: BushLibrary, materials?: BushMaterials) {
  let sum = 0, n = 0;
  for (const p of library?.plants ?? []) {
    const c = p.cards, pm = (materials?.partsFor?.(p) ?? materials?.parts?.(p.species))?.[PART.leaf];
    if (!c || !pm?.albedo) continue;
    const a = pm.albedo, b = pm.albedo2 ?? a;
    const la = .3 * a[0] + .59 * a[1] + .11 * a[2], lb = .3 * b[0] + .59 * b[1] + .11 * b[2];
    for (let o = 0; o < c.length; o += CARD) if (c[o + C.part] === PART.leaf) {
      const h = Math.min(1, Math.max(0, c[o + C.hue]));
      sum += (la + (lb - la) * h) * (c[o + C.tone] > 0 ? c[o + C.tone] : 1); n++;
    }
  }
  return n && sum > 0 ? sum / n : .11;
}

export const groundGlsl = /* glsl */ `
uniform sampler2D bgNoise;
uniform float bgSnow;   // overall gain on branch snow
#define BG_BAKED
// Set by a renderer for baked mats: position on the photograph in
// metres (xy), relief of this texel against its surroundings (z), 1 (w).
vec4 bgBaked = vec4(0.);
const float bgLeaf = 0.1100;   // mean luminance of foliage

// Threshold on a unit normal field that leaves share of it above.
float bgCut(float share) { share = clamp(share, .004, .6); return -.58 * log(share / (1. - share)); }

// Must match meltOf in grounding-species.ts.
float bgMelt(float seed, float shade) { return saturate(fract(seed * 7.31 + .137) * 1.3 - .15 - .4 * shade); }

void bushGround(inout BushSurface s, vec3 p) {
  float snow = s.snow;
  bool low = s.height < .5;
  if (!low && snow < .1) return;

  vec3 up = viewMatrix[1].xyz;
  float agg = s.aggregate, leaf = s.leaf;
  float dist = length(p - cameraPosition);

  if (low) {
    vec4 n = textureLod(bgNoise, p.xz * .45 + s.seed * 3.1, 0.);
    float bare = 1. - snow;
    float heaped = 1. - smoothstep(.2, .6, bgMelt(s.seed, s.shade));
    // Far cards stand on one plane, so their stems emerge staggered.
    float card = step(.95, agg) * smoothstep(18., 30., dist);
    // Snow heaps a little against woody stems. Low foliage keeps its skirt.
    float bury = snow * heaped * (.03 + .08 * n.r) * (1. - .7 * leaf);
    float line = mix(-.08, -.02 + .1 * n.r, card) + (n.g - .5) * .04 + bury;
    if (card + bury > .005) {
      float soft = .01 + dist * .0012;
      s.coverage *= smoothstep(-soft, soft, s.height - line);
    }
    float h = max(s.height - bury, 0.);
    float seat = smoothstep(0., .3, h);
    // Splash of soil and damp, darker bark at the foot.
    float splash = (1. - smoothstep(0., .08 + .12 * n.g, h)) * bare * (1. - .6 * leaf);
    s.albedo = mix(s.albedo, vec3(.075, .056, .042) * (.7 + .6 * n.b), splash * .6);
    s.albedo *= mix(mix(.8, .92, snow), 1., seat);
    s.ao *= mix(mix(.55, .8, snow), 1., seat);
    // A little snow clings just above the drift.
    float cling = snow * heaped * (1. - leaf) * (1. - smoothstep(0., .03 + .05 * n.b, h)) * step(.4, n.g);
    s.albedo = mix(s.albedo, vec3(.7, .75, .82), cling * .7);
  }

  if (snow >= .1) {
    // By mid-March most bare twigs have shed their snow. Evergreens,
    // sheltered plants and a few high ones keep some.
    float own = fract(s.seed * 13.17 + .71);
    float cold = smoothstep(2000., 2350., p.y);
    float site = smoothstep(.3, .9, snow) * bgSnow;
    float load = site * mix(smoothstep(.45, .95, own + .35 * s.shade + .2 * cold - .1), .6 + .4 * own, leaf);
    load *= mix(smoothstep(.25, .6, s.height), smoothstep(.03, .15, s.height), leaf);
    if (load > .02) {
      float sky = saturate(s.transfer.w + .8 * dot(s.transfer.xyz, up));
      float open = smoothstep(.3, .85, sky);
      float facing = dot(s.normal, up);
      float tl = dot(s.tangent, s.tangent);
      vec3 T = tl > 1e-4 ? s.tangent * inversesqrt(tl) : up;
      float level = 1. - abs(dot(T, up));
      float lod = clamp(log2(max(dist * .2, 1.)), 0., 6.);
      float soft = .04 + .25 * smoothstep(10., 50., dist);

      // Seen from above, sheared with height so stacked sprays differ.
      vec2 q = (p.xz + vec2(.8, -.6) * p.y) * .55 + s.seed * 7.3;
      vec4 n = textureLod(bgNoise, q, lod);
      float lum = dot(s.albedo, vec3(.3, .59, .11));

      float amt, thick, farShare = load * open * .12;
      vec2 slope = vec2(0.);   // world xz rise of the snow surface
      float needles = 0., halo = 0.;
      if (leaf > .5) {
        // Snow settles in ragged saddles on sprays that lie fairly flat.
        // Upright sprays, as on Rocky Mountain juniper, shed most of it.
        bool far = agg > .9;
        vec3 Tw = T * mat3(viewMatrix);
        float hold = mix(.18, 1., smoothstep(.2, .6, level));
        // Baked views average their sprays and show mostly outer ones.
        if (far) hold = mix(.15, .6, smoothstep(.25, .6, level));
        float exposed = smoothstep(.45, .8, sky);
        // A mat holds snow over its whole top. Its averaged sky term
        // says little about single sprays.
        bool mat_ = far && bgBaked.w > .5;
        if (mat_) { hold = 1.; exposed = .22 + .12 * smoothstep(.3, .7, sky); }
        float share = load * hold * (.03 + .56 * exposed) * mix(.8 + .3 * saturate(facing + .3), 1., agg);
        farShare = load * hold * (.02 + .35 * exposed);

        // Snap to one of four headings so the frame holds still.
        float hd = floor(atan(Tw.z, Tw.x + 1e-4) / .7854 + .5) * .7854;
        vec2 ax = far ? vec2(1., 0.) : vec2(cos(hd), sin(hd)), side = vec2(-ax.y, ax.x);
        // Flat sprays carry saddles along their length. Upright ones
        // hold short shelves across it.
        bool upright = !far && level < .35;
        vec2 w = p.xz + vec2(.7, .8) * p.y;
        vec2 scale = far ? vec2(1.2, 1.6) : upright ? vec2(.8, 1.8) : vec2(.6, 1.3);
        vec2 frame = upright ? vec2(dot(p.xz, side), p.y + .3 * dot(p.xz, ax)) : vec2(dot(w, ax), dot(w, side));
        vec2 along = frame * scale + s.seed * 3.;
        float flod = min(lod + .7, far ? 1.5 : 3.);
        // Laid in the photograph, so clumps keep their shape however
        // the sheet is stretched.
        if (mat_) { along = bgBaked.xy * vec2(.7, 1.) + s.seed * 3.; flod = min(lod, 2.); }
        vec4 m = textureLod(bgNoise, along, flod);
        // Lighter needles carry snow, darker gaps show through. Measured
        // against the foliage mean, so it adds no snow overall.
        needles = clamp((lum / bgLeaf - 1.) * 2.2, -1., 1.);
        float field = (.1 * n.r + .5 * m.g + .4 * m.a + .15 * (m.b - .5) - .5) / .185;
        field += .35 * needles * (1. - .5 * agg);
        if (mat_) field = (.6 * m.g + .4 * m.a - .5) / .2 + 1. * bgBaked.z;
        // Thin fringe of a spray holds little.
        field -= .8 * (1. - smoothstep(.3, .9, s.coverage)) * (1. - agg);
        float z = field - bgCut(share);
        thick = z * .15;
        amt = mat_ ? smoothstep(-soft * .8, soft * .8, thick) * .85 : far ? smoothstep(-soft * .5, soft * .5, thick) * .8 : smoothstep(-soft * .4, soft * .6, thick);
        halo = smoothstep(-.06, 0., thick) * (1. - amt) * (1. - agg);
        if (!far && thick > -.03 && dist < 30.) {
          const float e = .04;
          vec4 mx = textureLod(bgNoise, along + vec2(e, 0.), flod);
          vec4 my = textureLod(bgNoise, along + vec2(0., e), flod);
          vec2 g = (vec2(mx.g + mx.a, my.g + my.a) - (m.g + m.a)) * scale;
          slope = (upright ? side * g.x + ax * g.y : ax * g.x + side * g.y) * 1.3 * (1. - smoothstep(15., 30., dist));
        }
      } else {
        // Wood: broken runs on the top of near-level limbs.
        float runs = smoothstep(.3, .75, level);
        float top = mix(smoothstep(.2, .65, facing), .8, agg);
        float share = load * (.4 + .6 * open) * mix(.5, .16 + .4 * runs, agg);
        thick = (.6 * n.g + .4 * n.b) - (1. - share);
        amt = smoothstep(-soft, soft, thick) * mix(runs * top, 1., agg * step(.95, agg));
        amt *= mix(1., top, .5);
      }
      float fade = smoothstep(30., 70., dist), on = smoothstep(.02, .2, load);
      amt = saturate(mix(amt, farShare, fade)) * on;
      // Foliage just outside a clump sits in its shade.
      s.albedo *= 1. - .3 * halo * on * (1. - fade);
      if (amt > .003) {
        // Model each clump as a rounded heap: a normal that leans out
        // toward its rim, a bright crown and a cool, shaded underside.
        float crown = saturate(thick * 6.);
        float under = saturate(.4 - facing) * (1. - agg);
        float rise = dot(slope, vec2(.6, .8));
        float relief = saturate(.55 + .4 * crown + .3 * (n.g - .5) + .15 * (n.a - .5) + .8 * rise + .12 * needles - .5 * under);
        vec3 white = mix(vec3(.56, .62, .72), vec3(.88, .9, .92), relief) * (.95 + .08 * n.b);
        s.albedo = mix(s.albedo, white, amt);
        if (leaf > .5) {
          vec3 dome = normalize(vec3(-slope.x * 2., 1., -slope.y * 2.));
          s.normal = normalize(mix(s.normal, normalize(mix(s.normal, mat3(viewMatrix) * dome, .6)), amt * (1. - agg)));
        }
        s.transmission *= 1. - .8 * amt;
        s.roughness = mix(s.roughness, .75, amt);
        s.ao = mix(s.ao, mix(.6, 1., relief), .7 * amt);
      }
    }
  }
}
`;

export const groundGlslFor = (leaf: number) => groundGlsl.replace("bgLeaf = 0.1100", `bgLeaf = ${leaf.toFixed(4)}`);
