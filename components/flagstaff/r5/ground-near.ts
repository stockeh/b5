import { g5Swap } from "./ground-scans";
import { useSurface } from "./surface";

// Close ground. The terrain cache hands pixels nearer than about 6 m to
// the full shader, which would then run every baked layer per pixel.
// Instead, soil there keeps the cached colour and gains only the fine
// grain of its top layer, read through the same tiling as the bake.
// Snow, rock and the gravel verge keep the earlier direct path.

// Layer, tile size and strength for each class the bake records:
// plain soil (the original scan), grit, rubble, thatch, duff.
const CLASSES: [string, number, number][] = [
  ["GRIT", 2.51, 1.2], ["GRIT", 3.4, 1], ["RUBBLE", 3.1, 1], ["THATCH", 1.9, 1.1], ["DUFF", 3.2, 1.15],
];
const SIZE = 1536, TEXEL = 1 / 64, LEVELS = 5, ROOT_LEVELS = 3;

// In the baked block, after roughnessNear.
export const g5Class = /* glsl */ `
    vec2 g5Rec = vec2(max(g5Top, 1.), max(max(bedrock, smoothstep(.2, .7, verge)), smoothstep(.1, .5, footpath)));
`;

// Hook for the bake's spare target. Away from snow it holds the class
// and the share left to the direct path. Near snow the melt line stays
// and the class rides in the low bits of blue.
export const groundBakeClass = `
    if (snowMargin > .5 && melt > .42) outUnder.b = (floor(outUnder.b * 31. + .5) * 8. + g5Rec.x) / 255.;
    else outUnder = vec4(0., g5Rec.y, g5Rec.x / 255., 0.);`;

export const g5NearFns = /* glsl */ `
const vec3 G5_CLASS[5] = vec3[5](${CLASSES.map(([n, t, k]) => `vec3(G5_${n}_COLOR, ${t.toFixed(2)}, ${k.toFixed(2)})`).join(", ")});
`;

// After the cache has chosen how much of the pixel it serves.
const gate = /* glsl */ `
    g5Near = 1. - cacheUse;
    if (g5Near > 0.) {
      float inside = 1. - smoothstep(${(LEVELS - 1 + .85).toFixed(2)}, ${LEVELS}., lodAt);
      float direct = 0.;
      if (lodAt < ${(ROOT_LEVELS - .2).toFixed(1)}) {
        float level = clamp(floor(lodAt + .3), 0., ${ROOT_LEVELS - 1}.);
        vec2 at = cp * (${(1 / TEXEL).toFixed(1)} * exp2(-level));
        float layer = ${LEVELS * 2}. + level;
        vec4 soft = textureLod(groundCache, vec3(at / ${SIZE}., layer), 0.);
        vec4 rec = texelFetch(groundCache, ivec3(ivec2(mod(floor(at), ${SIZE}.)), int(layer)), 0);
        g5Id = clamp(mod(floor(rec.b * 255. + .5), 8.), 1., 5.);
        direct = soft.a <= 0. ? soft.g : rec.a <= 0. ? rec.g : 0.;
        if (soft.a > 0.) {
          // Hand over inside the snow, where both paths agree, and
          // earlier around roots, which clear snow live.
          float m = (soft.a - .25) * .8;
          vec2 rootAt = (cp - nearBounds.xy) / nearBounds.zw;
          float rt = all(lessThan(abs(rootAt - .5), vec2(.5))) ? textureLod(nearOcclusion, rootAt, 0.).r : 0.;
          direct = max(direct, max(smoothstep(-.01, .05, m), smoothstep(.03, .2, rt) * smoothstep(-.07, -.03, m)));
        }
      } else g5Near = 0.;
      g5Near *= 1. - direct;
      cacheUse = mix(inside, cacheUse, direct);
    }
`;

const grain = /* glsl */ `
      if (g5Near > 0.) {
        vec3 cls = G5_CLASS[int(g5Id) - 1];
        vec2 sp = cp, sx = groundDx, sy = groundDy;
        vec3 su = vec3(1., 0., 0.), sv = vec3(0., 0., 1.);
        if (g5Id != 4. && groundUp < .8) {
          // The plane the bake chose on this bank.
          float bank = 1. - smoothstep(.6, .8, groundUp);
          vec2 facing = abs(normalize(vSlope).xz);
          float across = smoothstep(-.2, .2, facing.x - facing.y);
          vec3 k = vec3(bank * across, 1. - bank, bank * (1. - across));
          k -= min(k.x, min(k.y, k.z));
          k /= max(dot(k, vec3(1.)), 1e-4);
          int first = k.x >= k.z ? 1 : 2;
          int second = k.y > 0. ? 0 : 3 - first;
          float kb = second == 0 ? k.y : second == 1 ? k.x : k.z;
          bankFrame(kb < .5 ? first : second, su, sv);
          su *= 2.51 / .593; sv *= 2.51 / .593;
          sp = vec2(dot(vTerrain, su), dot(vTerrain, sv));
          sx = vec2(dot(worldDx, su), dot(worldDx, sv)); sy = vec2(dot(worldDy, su), dot(worldDy, sv));
        }
        float t = cls.y;
        // What the cached texel already holds of the same grain.
        float held = max(1.3 * ${TEXEL.toFixed(7)} * exp2(l0), foot) / t;
        float w = g5Near * cls.z * (1. - smoothstep(.3, .5, cacheColor.b));
        vec3 g; vec2 n; float ao;
        if (g5Id < 1.5) {
          vec2 uv = sp / t + .37;
          float size = float(textureSize(earthColor, 0).x);
          vec3 fine = textureGrad(earthColor, uv, sx / t * .7, sy / t * .7).rgb;
          vec3 coarse = textureLod(earthColor, uv, log2(max(held * size, 1.))).rgb;
          g = clamp((fine + .01) / (coarse + .01), .45, 2.2);
          g = mix(vec3(dot(g, vec3(.3, .6, .1))), g, .6);
          vec3 rel = textureGrad(terrainScans, vec3(uv, 0.), sx / t, sy / t).rga;
          vec3 rel0 = textureLod(terrainScans, vec3(uv, 0.), log2(max(held * 1024., 1.))).rga;
          n = (rel.rg - rel0.rg) * 2.; ao = (rel.b - rel0.b) * 3.;
          g *= clamp(1. + 2.5 * (rel.b - rel0.b), .6, 1.6);
        } else {
          R5Surface s = ${useSurface ? "r5Tiles(sp / t, sx / t, sy / t, 1.)" : "r5Plain(sp / t, sx / t, sy / t)"};
          vec2 gx = r5Turn(sx / t, s.ta.zw), gy = r5Turn(sy / t, s.ta.zw);
          vec3 atC = vec3(s.ta.xy, cls.x), atR = vec3(s.ta.xy, cls.x + 1.);
          float lodH = log2(max(held * 1024., 1.));
          vec3 fine = textureGrad(terrainScans, atC, gx * .8, gy * .8).rgb;
          vec3 rel = textureGrad(terrainScans, atR, gx * .8, gy * .8).rgb;
          vec3 coarse = textureLod(terrainScans, atC, lodH).rgb;
          vec3 rel0 = textureLod(terrainScans, atR, lodH).rgb;
          g = clamp((fine + .06) / (coarse + .06), .6, 1.6);
          g *= g;
          n = r5Unturn((rel.rg - rel0.rg) * 2., s.ta.zw); ao = rel.b - rel0.b;
        }
        cacheColor *= max(vec3(0.), 1. + (g - 1.) * w);
        vec3 dn = su * n.x + sv * n.y;
        cacheDetail += (dn - slope * dot(dn, slope)) * .85 * w;
        cacheAO = clamp(cacheAO + .45 * ao * w, 0., 1.);
      }
`;

// Rewrites the live half of the cached terrain shader.
export function groundNear(shade: string) {
  let s = g5Swap(shade, "float cacheUse = 0.;", "float cacheUse = 0., g5Near = 0., g5Id = 1.;");
  s = g5Swap(s, "if (cacheUse > 0.) {", gate + "    if (cacheUse > 0.) {");
  // The bake always tints with the aerial, which the live shader skips
  // nearer than 8 m outside the foothills.
  s = g5Swap(s, "float open = smoothstep(.012, .16, dot(photo, vec3(.28,.6,.12)));",
    "vec3 seen = soilTint > 0. || foothills > 0. ? photo : orthophoto(vTerrain, 14., groundDx, groundDy);\n      float open = smoothstep(.012, .16, dot(seen, vec3(.28,.6,.12)));");
  // The layers laid over the soil hide much of the stain roots leave.
  s = g5Swap(s, "(1.-smoothstep(.05,.54,shade))*bare);", "(1.-smoothstep(.05,.54,shade))*bare*mix(1., g5Id == 5. ? .2 : .4, g5Near));");
  return g5Swap(s, "cacheDetail = (ct*dd.x + cb*dd.y)*mix(.45,1.,nw);", "cacheDetail = (ct*dd.x + cb*dd.y)*mix(.45,1.,nw);" + grain);
}
