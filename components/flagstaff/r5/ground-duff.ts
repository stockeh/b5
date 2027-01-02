// Needle duff on the forest floor, inside the block the terrain cache
// bakes. One set holds litter in its hollows and a needle mat on top.
// Thin scatter at the edge of a stand thickens into a full, darker mat
// under the crowns, where the fallen limbs and cones also gather.

export const g2Fns = /* glsl */ `
// Canopy cover spread a few metres past the crowns, as needles drift.
float g2Canopy(vec2 uv, float here) {
  vec2 o = 3.5 / crownBounds.zw;
  float around = 4. - textureLod(crownShadow, uv + vec2(o.x, o.y * .4), 0.).g - textureLod(crownShadow, uv - vec2(o.x, o.y * .4), 0.).g
                    - textureLod(crownShadow, uv + vec2(-o.x * .4, o.y), 0.).g - textureLod(crownShadow, uv - vec2(-o.x * .4, o.y), 0.).g;
  return max(here, .5 * here + .15 * around);
}
`;

export const g2Duff = /* glsl */ `
    float g2Mat = 0., g2H = .5;
    vec3 g2N = vec3(0.);
    {
      float reach = (1. - smoothstep(.08, .16, pixelWidth)) * (1. - bedrock) * smoothstep(4.4, 5.2, vClimate.z) * edgeFade;
      float canopy = reach > .01 ? g2Canopy(shadowUV, shade) : 0.;
      // Canopy shade rarely passes .3, so the range is narrow.
      float depth = smoothstep(.03, .18, canopy + .07 * (soilNoise - .5) + .025 * g9M.r + .06 * (drift - .5)) * smoothstep(0., .04, canopy);
      depth *= smoothstep(.5, .75, groundUp) * (1. - .3 * rubble);
      if (depth > .02) {
        vec2 sp = p, sx = groundDx, sy = groundDy;
        vec3 su = vec3(1., 0., 0.), sv = vec3(0., 0., 1.);
        if (steep) {
          vec3 u = bankMix < .5 ? uA : uB, v = bankMix < .5 ? vA : vB;
          su = u * (2.51 / .593); sv = v * (2.51 / .593);
          sp = vec2(dot(vTerrain, su), dot(vTerrain, sv));
          sx = vec2(dot(worldDx, su), dot(worldDx, sv)); sy = vec2(dot(worldDy, su), dot(worldDy, sv));
        }
        vec3 c; vec2 n; float h;
        g9Set(G5_DUFF_COLOR, G5_DUFF_RELIEF, sp, sx, sy, 3.2, c, n, h);
        // A broader read gives drifts that hold up from the road.
        const mat2 turn = mat2(.28, .96, -.96, .28);
        vec3 wide = textureGrad(terrainScans, vec3(turn * sp / 7.3, G5_DUFF_RELIEF), turn * sx / 7.3, turn * sy / 7.3).rgb;
        float heap = wide.b - .5;
        float below = mix(mix(.5 + 1.2 * (data.b - .5), g9H, g9Soil), g5H, g5Mat);
        float want = depth * mix(1., .9, g5Mat) + .8 * heap * depth * (1. - depth);
        g2Mat = reach * g5Cover(below, h + .8 * heap, want, .35 + .5 * smoothstep(.01, .08, pixelSpan));
        // Fresh rusty needles at the fringe, darker rotted duff in deep shade.
        float deep = smoothstep(.1, .3, canopy + .15 * heap + .08 * (soilNoise - .5));
        vec3 tone = mix(vec3(.165, .098, .056), vec3(.115, .069, .042), deep);
        tone *= mix(vec3(1.), vec3(1.15, 1.25, 1.35), .6 * frost);
        float light = mix(1., .63 + .46 * openGround, soilTint);
        vec3 col = c * tone * light * (.85 + .3 * mottling) * (1. + .7 * heap) * (.92 + .16 * grains);
        // Keep part of the brightness of the soil it covers.
        float under = clamp(dot(dirt, vec3(.3, .6, .1)) / max(dot(tone, vec3(.3, .6, .1)) * light, 1e-3), .6, 1.8);
        col *= mix(1., under, .25);
        dirt = mix(dirt, col, g2Mat);
        n += (wide.rg * 2. - 1.) * turn * .3;
        g2N = su * n.x + sv * n.y;
        g2H = clamp(h + .5 * heap, 0., 1.);
        if (depth > .35) g5Top = 5.;
      }
    }
`;
