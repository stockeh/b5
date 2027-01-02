import type { World } from "../world";
import { edit, sceneryActive, type Edit } from "./scenery-common";

// Softer, less uniform cumulus in the volumetric march. Every change
// reworks terms the march already computes, so no samples are added.
// The coverage rule is untouched and cloud shade on the ground holds.

const edits: Edit[] = [
  // Neighbouring groups build to different heights.
  ["    return vec2(c, top*(.4 + .6*(.6*wide + .4*c)));",
   "    float own = smoothstep(.35, .65, w.a);\n    return vec2(c, min(1., top*(.4 + .6*(.6*wide + .4*c))*mix(1., mix(.65, 1.15, own), climate.y*(1. - extra.y))));"],
  // Reuse the shape noise for relief in the shaded body.
  ["  // Signed shape field: positive inside the cloud.",
   "  float scnLobe = .5, scnWisp = .5;\n  // Twilight and moonlit skies keep their tuned shape.\n  float scnDay = 0.;\n  vec3 scnK = vec3(1., 1., 0.);\n  // Signed shape field: positive inside the cloud."],
  ["    float s = n.r*.45 + n.g*.38 + n.b*.17;",
   "    float s = dot(n.rgb, mix(vec3(.45, .38, .17), vec3(.5, .34, .16), scnDay));\n    scnLobe = n.g*.6 + n.b*.4;"],
  ["    d += (lobes*.3 + erode*.18)*(1. - .5*soft);",
   `    // Some flanks stay billowy, others fray into wisps.
    scnWisp = smoothstep(.4, .62, m.g);
    float fray = (1. - 2.*abs(e.g - .5) - .8)*.9 + (e.g - .5)*.5;
    erode = mix(erode, fray, .6*scnWisp*scnDay);
    d += (lobes*mix(.3, .4, scnDay) + erode*mix(.18, .26, scnDay))*(1. - .5*soft);`],
  ["    float disp = (s - .5)*1.1;", "    float disp = (s - .5)*mix(1.1, 1.2, scnDay);"],
  // Uneven bases.
  ["    d -= .3*(1. - smoothstep(0., .15, z))", "    d -= .3*(1. - smoothstep(0., mix(.15, .08 + .2*n.r, scnDay), z))"],
  ["    float edge = mix(10., 5., clamp(lod*.35, 0., 1.));",
   "    float edge = mix(mix(10., mix(8., 5., scnWisp), scnDay), mix(5., 4., scnDay), clamp(lod*.35, 0., 1.));"],
  ["    float rho = .45*clamp(d*edge, 0., 1.) + .55*clamp(d*3., 0., 1.);",
   "    float skin = mix(.45, .32, scnDay);\n    float rho = skin*clamp(d*edge, 0., 1.) + (1. - skin)*clamp(d*mix(3., 3.8, scnDay), 0., 1.);"],
  ["    return mix(ph.x, min(ph.x, 5.), low)*exp(-tau*k) + .6*ph.y*exp(-.3*tau*k) + .35*ph.z*exp(-.1*tau*k) + .15*ph.w*exp(-.035*tau*k);",
   `    return mix(ph.x, min(ph.x, 5.), low)*exp(-tau*k*scnK.x) + .6*ph.y*exp(-.3*tau*k*scnK.x)
      + .35*ph.z*exp(-.1*tau*k*scnK.y) + .15*ph.w*exp(-.035*tau*k) + scnK.z*exp(-.012*tau);`],
  ["    vec4 ph = vec4(min(droplets(mu, 1.), 12.), min(droplets(mu, .6), 5.), min(droplets(mu, .35), 2.5), droplets(mu, .15));",
   `    vec4 ph = vec4(min(droplets(mu, 1.), 12.), min(droplets(mu, .6), 5.), min(droplets(mu, .35), 2.5), droplets(mu, .15));
    float day = (1. - extra.y)*(1. - extra.x);
    scnDay = day;
    // Toward the sun, move energy from the thin bright skin into
    // light that has diffused further through the body.
    float into = smoothstep(.3, .9, mu)*day;
    ph.x = mix(ph.x, min(droplets(mu, .85), 6.), day);
    ph *= mix(vec4(1.), vec4(.45, .5, .9, 1.3), into);
    scnK = vec3(mix(1., .5, into), mix(1., .6, into), .06*into);`],
  ["        float rho = density(field(p, h, cv, lod, t < 14. ? 2 : 1), h, cv, lod);",
   "        float rho = density(field(p, h, cv, lod, t < 14. ? 2 : 1), h, cv, lod);\n        float lobeHere = scnLobe;"],
  ["            float ms = scatter(tau, mu, ph);",
   `            // Sparse far samples leave terraces in backlit cloud. Blend
            // toward the smooth thickness of the column.
            float thick = smoothstep(.15, 1., cv.x)*(1. - .6*z);
            float ms = scatter(mix(tau, .5*tau + 70.*thick*thick + 1., .7*into), mu, ph);
            // A little more relief between lit crowns and shaded flanks.
            ms *= mix(1., mix(.7, 1.08, exp(-.06*tau)), day*(1. - into));
            // Linings gather on the upper, thinner flanks and break up along them.
            float lining = mix(.6, 1.3, smoothstep(.1, .8, z))*mix(.5, 1.5, smoothstep(.38, .62, lobeHere));
            ms *= mix(1., lining, into*(.5 + .5*exp(-.15*tau)));`],
  ["          float occ = mix(mix(.4, .52, low), 1.2, open)*(.75 + .5*z);",
   `          float occ = mix(mix(.4, .52, low), 1.2, open)*(.75 + .5*z);
          // Deeper shade under thick cores, modelled by the lobes.
          float deep = mix(.22, 1.3, open)*(.6 + .8*z)*mix(.7, 1.3, smoothstep(.32, .68, lobeHere));
          occ = mix(occ, deep, day);`],
  ["          S += fill*occ + bounce*(1. - z)*(1. - .6*cv.x);",
   "          S += fill*occ + bounce*(1. - z)*(1. - .6*cv.x)*mix(1., .6, day);"],
];

export function sceneryClouds(world: World, march: string) {
  if (!sceneryActive(world) || !edits.every(([from]) => march.includes(from))) return march;
  return edit(march, edits);
}
