import { litterLayers } from "../bush/grounding-terrain";
import { distantGrass } from "../distant-grass";
import type { CacheDirect } from "../terrain-cache";
import type { World } from "../world";
import { prefetchCover } from "./ground-cover";
import { g2Duff, g2Fns } from "./ground-duff";
import { g5FieldGlsl } from "./ground-field";
import { G9_SHIFT, g9Baked, g9Far, g9Fns, g9Soil } from "./ground-macro";
import { g5Class, g5NearFns, groundBakeClass, groundNear } from "./ground-near";
import { g5Swap, groundGlsl, prefetchGround } from "./ground-scans";
import { surfaceGlsl, useSurface } from "./surface";

// Round 5 edits to the terrain shader. Nearly everything here sits inside
// the block terrain-cache.ts bakes. Outside it are the distant grass
// handoff, a cheap continuation of the hillside tint and micro-shadowing.

export function startGround(world: World) {
  if (prefetchGround(world)) prefetchCover(world);
}

const fns = /* glsl */ `
vec3 g5Lin(vec3 c) { return c * (c * (c * .305306011 + .682171111) + .012522878); }
// Coverage of the upper layer, led by height but tracking t closely.
float g5Cover(float below, float above, float t, float soft) {
  t = clamp(t, 0., 1.);
  return r5HeightBlend(.5, .5 + (above - below) * 4. * t * (1. - t), mix(.5 - .5 * soft / (1. + soft), .5 + .5 * soft / (1. + soft), t), soft);
}
// One anti-tiled ground set: linear colour, world XZ normal tilt, height.
void g5Set(float colour, float relief, vec2 p, vec2 dx, vec2 dy, float tile, float turn,
           out vec3 c, out vec2 n, out float h) {
  R5Surface s = ${useSurface ? "r5Tiles(p / tile, dx / tile, dy / tile, turn)" : "r5Plain(p / tile, dx / tile, dy / tile)"};
  h = r5Trace(terrainScans, relief, s, vec3(0., 0., 1.), 0., 0.).b;
  n = r5Normal(terrainScans, relief, s).xy;
  c = g5Lin(r5Sample(terrainScans, colour, s).rgb);
}
`;

const thatch = /* glsl */ `
    float g5Mat = 0., g5H = .5;
    vec3 g5N = vec3(0.);
    {
      float g5Meadow = smoothstep(5510., 6870., p.y);
      float g5Region = max(max(1. - smoothstep(2500., 3300., p.y), g5Meadow), .6);
      // Grass thickens in moist hollows and gives way on dry, stony ribs.
      float g5Lush = smoothstep(.34, .66, g5Drift(p) - ${G9_SHIFT.toFixed(2)} * g9L.x - .06 * g9M.g);
      float g5Site = g5Region * smoothstep(.55, .8, groundUp) * (1. - .8 * smoothstep(.15, .6, shade)) * (1. - .6 * rubble) * (1. - .55 * g9Bare) * (1. - bedrock);
      g5Site *= smoothstep(4.6, 5.6, vClimate.z);
      if (g5Site > .01) {
        vec3 c; vec2 n; float h;
        g5Set(G5_THATCH_COLOR, G5_THATCH_RELIEF, p, groundDx, groundDy, 1.9, 1., c, n, h);
        // A second, broader read keeps clumps legible past the fine grain.
        const mat2 g5Turn = mat2(.6, .8, -.8, .6);
        vec3 broadT = textureGrad(terrainScans, vec3(g5Turn * p / 4.7, G5_THATCH_RELIEF), g5Turn * groundDx / 4.7, g5Turn * groundDy / 4.7).rgb;
        float broadH = broadT.b - .5;
        float lie = g5Site * mix(mix(.35, .7, g5Meadow), mix(.85, 1., g5Meadow), g5Lush);
        float want = lie + .25 * (tuft - .5) * g5Site;
        g5Mat = g5Cover(mix(.5 + 1.2 * (data.b - .5), g9H, g9Soil), h + .4 * broadH, want, .5 + .5 * smoothstep(.01, .08, pixelSpan));
        vec3 straw = mix(G5_BANK, G5_MEADOW, g5Meadow) * g5Hue(g5Warm(p));
        vec3 m = c / vec3(.2, .155, .1) * straw;
        // Keep some of the soil's own patchiness under the mat.
        float under = clamp(dot(dirt, vec3(.3, .6, .1)) / mix(.11, .17, g5Meadow), .5, 1.5);
        m *= mix(.78, 1.08, g5Meadow) * (.9 + .18 * g5Lush) * (1. + .6 * broadH) * mix(1., under, .45)
           * mix(.85, 1.15, smoothstep(.3, .7, g5Tone(p)));
        // Tips bleach, hollows keep the warmer thatch.
        m *= mix(vec3(.95, .9, .85), vec3(1.04, 1.06, 1.08), smoothstep(.25, .75, h + broadH));
        n += (broadT.rg * 2. - 1.) * g5Turn * .35;
        m *= mix(vec3(1.), vec3(.85, .7, .62), duff);
        m *= mix(1., .63 + .46 * openGround, soilTint);
        dirt = mix(dirt, m, g5Mat);
        g5N = vec3(n.x, 0., n.y);
        g5H = h;
        if (lie > .4) g5Top = 4.;
      }
    }
`;

// Shared by the baked and the lean live shader.
function common(shade: string) {
  let s = shade;
  // The old painted stems smear into pale streaks down a slope.
  s = g5Swap(s, "float stem = clamp(8.4*(soil.z-.555),-1.,1.)*normalWeight;",
    "float stem = clamp(8.4*(soil.z-.555),-1.,1.)*normalWeight*mix(.25, .7, smoothstep(.8, .95, groundUp));");
  s = g5Swap(s, "dirt += vec3(.16,.109,.051)*(strawTip*matCover);", "dirt += vec3(.12,.085,.045)*(strawTip*matCover);");
  s = g5Swap(s, "dirt = mix(dirt, dirt*vec3(1.44,1.55,1.78) + vec3(.041,.043,.045), frost*(.44+.56*tuft));",
    "dirt = mix(dirt, dirt*vec3(1.4,1.45,1.55) + vec3(.035,.033,.03), frost*(.55+.3*tuft));");
  // Calm the streaky gravel and pale frost on open slopes.
  s = g5Swap(s, "dirt = mix(dirt, chips*(.47+.72*grains+.29*chip), rubble*.79);", "dirt = mix(dirt, chips*(.6+.4*grains+.15*chip), rubble*.6);");
  s = g5Swap(s, "float weave = clamp(1.+5.6*(clumps-.555)+.49*(stems-.5)+.53*(grains-.5),.17,1.9);", "float weave = clamp(1.+4.*(clumps-.555)+.4*(stems-.5)+.4*(grains-.5),.35,1.6);");
  s = g5Swap(s, "float grassCover = 1.;", "float grassCover = 1.;" + g9Far);
  return g5Swap(s, "vec3 winter = mix(ground*(1.-.37*wetness),", "vec3 winter = mix(ground*g9FarTint*(1.-.37*wetness),");
}

export function groundTerrainEdits(consts: string, functions: string, shade: string): [string, string] {
  const f = functions + surfaceGlsl({ steps: 0, shadowSteps: 0, cells: 1.2 }) + consts + g5FieldGlsl + fns + g9Fns + g2Fns + g5NearFns;
  let s = common(shade);
  s = g5Swap(s, "float bulk = clamp(1.8*mass,-.5,.5);", g9Soil + thatch + g2Duff + "    float bulk = clamp(1.8*mass,-.5,.5);");
  s = g5Swap(s, "detail = mix(roughSoil, roughStone, bedrock) * .86;", "detail = mix(mix(mix(mix(roughSoil, g9N, g9Soil), g5N * .9, g5Mat), g2N, g2Mat), roughStone, bedrock) * .86;");
  s = g5Swap(s, "float green = shoots*matCover", "float green = .8*(1. - .8 * max(g5Mat, g2Mat))*shoots*matCover");
  s = g5Swap(s, "float dormant = smoothstep(2150.,2300.,vTerrain.y)", "float dormant = (1. - max(g5Mat, .8 * g2Mat))*smoothstep(2150.,2300.,vTerrain.y)");
  s = g5Swap(s, "float roughnessNear = mix(", "surfaceAO = mix(surfaceAO, clamp(.62 + .5 * g9H, .65, 1.), g9Soil * (1. - snow));\n    surfaceAO = mix(surfaceAO, clamp(.68 + .42 * g5H, .7, 1.), g5Mat * (1. - snow));\n    surfaceAO = mix(surfaceAO, clamp(.66 + .45 * g2H, .7, 1.), g2Mat * (1. - snow));" + g5Class + "    float roughnessNear = mix(");
  s = g5Swap(s, "terrainColor *= 1. - .37*moisture;", g9Baked + "    terrainColor *= 1. - .37*moisture;");
  return [f, s];
}

// The direct path left beside the cache: snow, rock and verge up close.
// It carries the hillside tint and none of the baked layers.
const lean = /* glsl */ `
    {
      float w = smoothstep(4.4, 6.5, vClimate.z) * (1. - verge) * (1. - footpath) * (1. - formation) * (1. - .25 * bedrock)
              * (1. - smoothstep(500., 900., p.x)) * (1. - snow);
      if (w > .01) {
        vec2 fall = normalize(vSlope).xz;
        float steepL = smoothstep(.1, .5, length(fall));
        vec4 land = vec4(g9Dry(g9Region(p), clamp(4. * (.9 * fall.y - .3 * fall.x), -1., 1.), 0., steepL), steepL, 0., 1.);
        float grassy = smoothstep(.75, .93, groundUp) * (1. - smoothstep(.2, .6, shade));
        vec3 m = .6 * g9Macro(p, groundDx, groundDy, G9_WIDE, G9_B) + .9 * g9Macro(p, groundDx, groundDy, G9_FINE, G9_A);
        terrainColor *= mix(vec3(1.), g9Ground(land, m, grassy, g9Belt(p), .28), .85 * w);
      }
    }
`;
export function groundLeanEdits(shade: string) {
  let s = common(shade);
  s = g5Swap(s, "float green = shoots*matCover", "float green = .8*shoots*matCover");
  return g5Swap(s, "terrainColor *= 1. - .37*moisture;", lean + "    terrainColor *= 1. - .37*moisture;");
}

// Live edits, applied after the cache has split the shader.
export function groundLiveEdits(shade: string) {
  // The near ground carries its own hay and tint from the bake, so the
  // live fill is left to the far ground alone.
  let d = distantGrass;
  d = g5Swap(d, "vec3 hay = mix(vec3(.196,.135,.073),vec3(.215,.164,.102),meadow);", `
    vec3 hay = mix(mix(vec3(.196,.135,.073),vec3(.215,.164,.102),meadow), mix(G5_BANK, G5_MEADOW, meadow),
      1. - smoothstep(90., 260., viewDistance)) * g9FarTint;`);
  d = g5Swap(d, "float fill = (.66+.17*tips)", "float fill = farBlend*(.66+.17*tips)");
  d = g5Swap(d, "smoothstep(12.,48.,viewDistance)", "smoothstep(25.,70.,viewDistance)");
  let s = g5Swap(shade, distantGrass, d);
  if (!useSurface) return s;
  // The surface occlusion alone, without the canopy's share of ambient.
  const at = s.indexOf(";", s.indexOf("float ambient = ")) + 1;
  s = s.slice(0, at) + "\n  float g5Amb0 = ambient;" + s.slice(at);
  return g5Swap(s, d, d + micro);
}

// Hollows in the ground lose direct sun first when it is low.
const micro = /* glsl */ `
  {
    float g5Open = (1. - farBlend) * (1. - smoothstep(.3, .5, diffuseColor.b)) * (1. - smoothstep(30., 70., viewDistance));
    float g5NoL = max(dot(slope, summitSun), 0.);
    sunlight *= mix(1., r5MicroShadow(clamp(ambient / max(g5Amb0, .05), 0., 1.), g5NoL, .6, .87), g5Open);
  }
`;

const edited = new WeakMap<World, CacheDirect>();

export async function groundTerrain(world: World, base: [string, string]): Promise<[string, string]> {
  const consts = await groundGlsl(world, 5 + litterLayers(world));
  if (!consts) return base;
  try {
    const out = groundTerrainEdits(consts, base[0], base[1]);
    groundLiveEdits(out[1]);
    edited.set(world, { shade: groundLeanEdits(base[1]), bake: groundBakeClass, live: groundNear });
    return out;
  } catch (error) { console.warn(error); return base; }
}

// Lighter direct path for the cache to build its live half from.
export const groundDirect = (world: World) => edited.get(world);

export function groundLive(world: World, shade: string) {
  return edited.has(world) ? groundLiveEdits(shade) : shade;
}
