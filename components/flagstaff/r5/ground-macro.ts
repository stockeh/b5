import { g9Belt, g9Dry, g9Region, g9Tint, smooth } from "./ground-field";
import { useSurface } from "./surface";

// Hillside-scale variation. One reading of the landform (slope, aspect,
// drainage) and the coarse shared fields chooses the bare soil and tints
// the ground, both inside the block the terrain cache bakes. Past that
// block one cheap read carries the same tint onto the far hills.

const SPAN = 24; // metres either side for the curvature estimate

// Landform on the CPU, close to g9Land below. The shape of the land is
// cached on an 8 m lattice; the shared fields are read where asked.
export interface Land { dry: number; belt: number; tint: number[] }
export function landform(height: (x: number, z: number) => number) {
  const cells = new Map<number, number>();
  const cell = (i: number, j: number) => {
    const k = i * 65536 + j;
    let c = cells.get(k);
    if (c !== undefined) return c;
    const x = i * 8, z = j * 8, e = 8;
    const n = (X: number, Z: number) => {
      const gx = (height(X - e, Z) - height(X + e, Z)) / (2 * e), gz = (height(X, Z - e) - height(X, Z + e)) / (2 * e);
      const l = Math.hypot(gx, 1, gz);
      return [gx / l, gz / l];
    };
    const [nx, nz] = n(x, z);
    const div = n(x + SPAN, z)[0] - n(x - SPAN, z)[0] + n(x, z + SPAN)[1] - n(x, z - SPAN)[1];
    const clamp = (v: number) => Math.min(1, Math.max(-1, v));
    c = g9Dry(.5, clamp(4 * (.9 * nz - .3 * nx)), clamp(2.5 * div), smooth(Math.hypot(nx, nz), .1, .5));
    if (cells.size > 40000) cells.clear();
    cells.set(k, c);
    return c;
  };
  const out: Land = { dry: 0, belt: .5, tint: [1, 1, 1] };
  return (x: number, z: number): Land => {
    const i = Math.floor(x / 8), j = Math.floor(z / 8), u = x / 8 - i, v = z / 8 - j;
    const a = cell(i, j), b = cell(i + 1, j), c = cell(i, j + 1), d = cell(i + 1, j + 1);
    const shape = (a + (b - a) * u) * (1 - v) + (c + (d - c) * u) * v;
    out.dry = Math.min(1, Math.max(-1, shape + g9Dry(g9Region(x, z), 0, 0, .3)));
    out.belt = g9Belt(x, z);
    g9Tint(out.dry, out.belt, out.tint);
    return out;
  };
}
export type Landform = ReturnType<typeof landform>;
const forms = new WeakMap<object, Landform>();
export function landformOf(world: { height: (x: number, z: number) => number }) {
  let l = forms.get(world);
  if (!l) forms.set(world, l = landform(world.height));
  return l;
}
// Shift of the drift field with dryness, as in the terrain shader.
export const G9_SHIFT = .14;

export const g9Fns = /* glsl */ `
// Landform from the 8 m survey: x dryness, y steepness, z rib, w weight.
vec4 g9Land(vec2 p, vec2 fall, out vec2 down) {
  vec2 uv = (p - ridgeBounds.xy) / ridgeBounds.zw;
  vec2 edge = min(uv, 1. - uv);
  float w = smoothstep(0., .03, min(edge.x, edge.y));
  vec2 px = 1. / vec2(textureSize(eastRelief, 0));
  vec2 at = (vec2(2048., 0.) + uv * ridgeBounds.zw / 8.) * px;
  vec2 o = ${SPAN / 8}. * px;
  vec2 n = fall;
  float div = 0.;
  if (w > 0.) {
    n = mix(fall, textureLod(eastRelief, at, 1.).rg * 2. - 1., w);
    div = w * 2. * (textureLod(eastRelief, at + vec2(o.x, 0.), 1.).r - textureLod(eastRelief, at - vec2(o.x, 0.), 1.).r
                  + textureLod(eastRelief, at + vec2(0., o.y), 1.).g - textureLod(eastRelief, at - vec2(0., o.y), 1.).g);
  }
  down = n;
  float steep = smoothstep(.1, .5, length(n));
  float rib = clamp(2.5 * div, -1., 1.);
  return vec4(g9Dry(g9Region(p), clamp(4. * (.9 * n.y - .3 * n.x), -1., 1.), rib, steep), steep, rib, w);
}
// Structure of the aerial scans about 0, in units of one deviation.
// The gain restores contrast lost to filtering.
vec3 g9Macro(vec2 p, vec2 dx, vec2 dy, float tile, mat2 turn) {
  float foot = sqrt(length(dx) * length(dy)) / tile * 1024.;
  float gain = 6.25 * (1. + .9 * smoothstep(6., 64., foot));
  return (textureGrad(terrainScans, vec3(turn * p / tile, G5_MACRO), turn * dx / tile, turn * dy / tile).rgb - .5) * gain;
}
const mat2 G9_A = mat2(.8, .6, -.6, .8), G9_B = mat2(.28, -.96, .96, .28);
const float G9_FINE = 37., G9_WIDE = 97.;
// Rills running down the fall line, from two fixed orientations.
float g9Rills(vec2 p, vec2 dx, vec2 dy, vec2 down) {
  vec2 f = abs(down) / max(abs(down.x) + abs(down.y), 1e-3);
  float k = smoothstep(.35, .65, f.x);
  const vec2 s = vec2(1. / 70., 1. / 16.);
  float r = 0.;
  if (k > 0.) r += k * (textureGrad(terrainScans, vec3(p * s, G5_MACRO), dx * s, dy * s).b - .5);
  if (k < 1.) r += (1. - k) * (textureGrad(terrainScans, vec3(p.yx * s + .37, G5_MACRO), dx.yx * s, dy.yx * s).b - .5);
  return r * 6.25;
}
// One anti-tiled soil set in two reads.
void g9Set(float colour, float relief, vec2 p, vec2 dx, vec2 dy, float tile, out vec3 c, out vec2 n, out float h) {
  R5Surface s = ${useSurface ? "r5Tiles(p / tile, dx / tile, dy / tile, 1.)" : "r5Plain(p / tile, dx / tile, dy / tile)"};
  vec4 r = r5Trace(terrainScans, relief, s, vec3(0., 0., 1.), 0., 0.);
  h = r.b;
  n = r5Unturn(r.xy * 2. - 1., s.ta.zw);
  c = g5Lin(r5Sample(terrainScans, colour, s).rgb) / vec3(.2, .15, .1);
}
// Tint of open ground from macro structure in deviations.
vec3 g9Ground(vec4 land, vec3 m, float grassy, float belt, float contrast) {
  float s = clamp(1.3 * mix(mix(m.r, m.b, land.y), m.g, grassy), -2.2, 2.2);
  // Firm up the borders so patches read from the road.
  float e = mix(s, 1.6 * (2. * smoothstep(-1.1, 1.1, s) - 1.), .55);
  vec3 tint = g9Tint(clamp(land.x + .5 * e, -1., 1.), belt + .1 * mix(m.b, m.r, land.y));
  // The pattern is carried mostly by the lows. Highs lift only a little,
  // so sunlit slopes keep their colour.
  tint *= exp2(contrast * (e > 0. ? .5 * e : e));
  tint *= mix(vec3(1.), vec3(1.03, .995, .96), clamp(-e, 0., 1.5) / 1.5);
  // Soft ceiling on the combined lift.
  float y = dot(tint, vec3(.3, .6, .1));
  if (y > 1.) tint *= (1. + .28 * (1. - exp(-(y - 1.) / .28))) / y;
  return max(tint, vec3(.4));
}
`;

// Before the straw mat: choose the bare soil.
export const g9Soil = /* glsl */ `
    vec2 g9Down;
    vec4 g9L = g9Land(p, normalize(vSlope).xz, g9Down);
    vec3 g9M = g9Macro(p, groundDx, groundDy, G9_FINE, G9_A);
    float g9Soil = 0., g9H = .5, g9Bare = 0., g5Top = 0.;
    vec3 g9N = vec3(0.);
    {
      float stony = g5Stony(p);
      float face = 1. - smoothstep(.75, .93, groundUp);
      float nearRock = 1. - smoothstep(0., .1, mantle);
      float rill = g9L.y > .05 ? g9Rills(p, groundDx, groundDy, g9Down) : 0.;
      float wantR = smoothstep(.35, .8, .6 * face + .5 * stony + .45 * nearRock + .2 * g9L.y + .25 * g9L.x + .25 * g9M.b + .3 * rill * g9L.y);
      float wantG = smoothstep(-.6, .5, g9L.x + .6 * g9M.r + .5 * (g5Tone(p) - .5) - .8 * duff);
      g9Bare = max(wantR, .7 * wantG);
      // Past the reach of the cache the tint alone carries the pattern.
      float reach = (1. - smoothstep(.07, .12, pixelWidth)) * (1. - bedrock) * smoothstep(4.3, 5., vClimate.z);
      if (reach > .01) {
        vec2 sp = p, sx = groundDx, sy = groundDy;
        vec3 su = vec3(1., 0., 0.), sv = vec3(0., 0., 1.);
        if (steep) {
          // On cut banks follow the dominant side plane.
          vec3 u = bankMix < .5 ? uA : uB, v = bankMix < .5 ? vA : vB;
          su = u * (2.51 / .593); sv = v * (2.51 / .593);
          sp = vec2(dot(vTerrain, su), dot(vTerrain, sv));
          sx = vec2(dot(worldDx, su), dot(worldDx, sv)); sy = vec2(dot(worldDy, su), dot(worldDy, sv));
        }
        float soft = .4 + .5 * smoothstep(.01, .08, pixelSpan);
        float below = .5 + 1.2 * (data.b - .5);
        float light = mix(1., .63 + .46 * openGround, soilTint) * mix(1., 1.3, frost);
        vec3 shadeDuff = mix(vec3(1.), vec3(.82, .62, .5), duff);
        float broad = (.85 + .3 * mottling) * (1. + .1 * g9M.r);
        if (wantG > .02 && wantR < .98) {
          vec3 c; vec2 n; float h;
          g9Set(G5_GRIT_COLOR, G5_GRIT_RELIEF, sp, sx, sy, 3.4, c, n, h);
          float k = reach * g5Cover(below, h, wantG, soft);
          vec3 col = c * mix(vec3(.16, .12, .084), vec3(.17, .124, .085), smoothstep(.35, .65, g9Belt(p))) * broad * light * shadeDuff;
          dirt = mix(dirt, col, k);
          g9Soil = k; g9H = h; g9N = su * n.x + sv * n.y; below = mix(below, h, k);
        }
        if (wantR > .02) {
          vec3 c; vec2 n; float h;
          g9Set(G5_RUBBLE_COLOR, G5_RUBBLE_RELIEF, sp, sx, sy, 3.1, c, n, h);
          float k = reach * g5Cover(below, h, wantR, soft);
          vec3 col = c * vec3(.155, .122, .094) * broad * light * mix(vec3(1.), shadeDuff, .6);
          dirt = mix(dirt, col, k);
          g9N = mix(g9N, su * n.x + sv * n.y, k); g9H = mix(g9H, h, k); g9Soil = max(g9Soil, k);
        }
        // The layer whose grain close ground shows, free of speckle.
        g5Top = wantR > .4 ? 3. : wantG > .4 ? 2. : 1.;
      }
    }
`;

// Inside the baked block, before moisture and snow. The hay that distant
// grass used to lay over the near ground is baked here too, so the tint
// survives it. The cache bakes each level at its usual viewing distance.
export const g9Baked = /* glsl */ `
    {
      float g9Far = smoothstep(25., 70., viewDistance) * (1. - smoothstep(92., 365., viewDistance));
      if (g9Far > 0.) {
        float meadowB = smoothstep(5510., 6870., p.y);
        float turfB = (1. - bedrock) * (1. - verge) * (1. - footpath) * (1. - duff) * (1. - .8 * rubble);
        float standB = turfB * max(meadowB, foothills * (1. - smoothstep(240., 590., p.x)))
          * smoothstep(.026, .119, dot(photo, vec3(.28, .6, .12))) * smoothstep(5., 8., vClimate.z)
          * smoothstep(.73, .93, slope.y) * (1. - shade) * (1. - formation) * g9Far;
        if (standB > 0.) {
          float lushB = smoothstep(.34, .66, g5Drift(p) - ${G9_SHIFT.toFixed(2)} * g9L.x);
          vec3 hayB = mix(G5_BANK, G5_MEADOW, meadowB) * g5Hue(g5Warm(p)) * (.9 + .2 * lushB)
            * mix(.88, 1.12, smoothstep(.3, .7, g5Tone(p))) * mix(1., .63 + .46 * openGround, soilTint) * 1.08;
          terrainColor = mix(terrainColor, hayB, clamp(standB * .745 * (.7 + .45 * lushB), 0., 1.));
        }
      }
      float g9W = smoothstep(4.4, 6.5, vClimate.z) * (1. - verge) * (1. - footpath) * (1. - formation) * (1. - .25 * bedrock)
                * (1. - smoothstep(500., 900., p.x));
      if (g9W > .01) {
        float grassy = smoothstep(.75, .93, groundUp) * (1. - smoothstep(.2, .6, shade));
        float away = smoothstep(15., 80., viewDistance);
        vec3 m = mix(.6, 1., smoothstep(15., 80., viewDistance)) * g9Macro(p, groundDx, groundDy, G9_WIDE, G9_B) + .9 * g9M;
        vec3 tint = g9Ground(g9L, m, grassy, g9Belt(p), mix(.28, .38, away));
        terrainColor *= mix(vec3(1.), tint, g9W * mix(.85, 1., smoothstep(6., 20., viewDistance)));
      }
    }
`;

// Past the baked block. Reuses the survey normal the shader already read
// and adds one macro read, paid for by dropping the live drift noise.
export const g9Far = /* glsl */ `
  vec3 g9FarTint = vec3(1.);
  if (farBlend > 0. && viewDistance < 900.) {
    float g9W = smoothstep(4.4, 6.5, vClimate.z) * (1. - formation) * (1. - smoothstep(500., 900., vTerrain.x))
              * (1. - smoothstep(450., 900., viewDistance));
    if (g9W > .01) {
      vec2 q = vTerrain.xz, n = mix(normalize(vSlope).xz, broad.rg * 2. - 1., recovered);
      float steepF = smoothstep(.1, .5, length(n));
      float rib = clamp((broad.b - .97) * 6., -1., .2) * recovered;
      vec4 land = vec4(g9Dry(g9Region(q), clamp(4. * (.9 * n.y - .3 * n.x), -1., 1.), rib, steepF), steepF, rib, 1.);
      float grassy = smoothstep(.75, .93, groundUp) * (1. - smoothstep(.2, .6, shade));
      vec3 m = g9Macro(q, groundDx, groundDy, G9_WIDE, G9_B) * 1.15;
      g9FarTint = mix(vec3(1.), g9Ground(land, m, grassy, g9Belt(q), .38), g9W);
    }
  }
`;
