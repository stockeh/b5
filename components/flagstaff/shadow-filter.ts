// A leaner form of the two-scale sun shadow filter in sunlight.ts.
//
// The reference filter takes ten Vogel taps with three comparisons each.
// This keeps the same per-tap combination, so partial shade keeps its
// level, with fewer fixed taps. The tap positions were fitted offline to
// minimise the error against the ten-tap result on synthetic occluders.
// Far-blocker coverage under the tight disk changes slowly, so each pair
// of taps shares one test of it. Past the middle distance a shadow texel
// covers less than a pixel and four taps suffice.

type Tap = readonly [number, number];
const f = (v: number) => v.toFixed(4);

const nearTaps: Tap[] = [[-.036, .046], [.534, -.384], [-.166, .705], [-.376, -.697], [.753, .339], [-.833, .255]];
const farTaps: Tap[] = [[-.178, .589], [.051, -.503], [.733, .243], [-.765, -.058]];

// The reference staggers the split from 14 m at the centre to 26.6 m outside.
const split = ([x, y]: Tap) => ((14 + 14 * Math.min(1, x * x + y * y) - .7) / 369.5).toFixed(5);

function kernel(set: Tap[]) {
  let s = "";
  for (let i = 0; i < set.length; i += 2) {
    const a = set[i], b = set[i + 1];
    s += `held = shadowTap(depth, vec3(pos.xy + vec2(${f((a[0] + b[0]) / 2)},${f((a[1] + b[1]) / 2)})*tk, z0 - ${split(a)}));\n`;
    for (const t of [a, b]) {
      const o = `vec2(${f(t[0])},${f(t[1])})`;
      s += `visibility += min(shadowTap(depth, vec3(pos.xy + ${o}*tk, z0)) + 1. - held, shadowTap(depth, vec3(pos.xy + ${o}*wk, z0 - ${split(t)})));\n`;
    }
  }
  return s + `visibility /= ${set.length}.;`;
}

export const leanShadowFilter = /* glsl */ `float spread = max(kernel,.20*size.y/128.);
      float visibility = 0.;
      const int taps = 1;
      {
        float z0 = pos.z + bias, held;
        vec2 tk = kernel/size, wk = spread/size;
        if (range < 45.) {
          ${kernel(nearTaps)}
        } else {
          ${kernel(farTaps)}
        }
      }
      nearShade = mix(1.,visibility/float(taps),intensity);`;
