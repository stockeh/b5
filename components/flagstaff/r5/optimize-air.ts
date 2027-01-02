import * as THREE from "three";
import type { World } from "../world";
import { r5Active } from "./optimize-switch";

// A leaner daylight form of the aerial perspective in the final pass.
//
// Above -5 degrees of sun only airlight.ts applies, yet the program
// still carries the night haze and blends the two. Pixels on a bush edge
// also run the whole evaluation twice inside a loop, once for the
// background and once for the twigs. The daylight program drops the
// night path and evaluates once: the haze is an affine map of the pixel
// colour, so the two depths are blended in its gain and offset.

function swap(src: string, from: string | RegExp, to: string | ((...m: string[]) => string)) {
  const out = src.replace(from, typeof to === "string" ? () => to : to);
  if (out === src) throw new Error("Daylight air anchor missing: " + from);
  return out;
}

const entry = /vec3 airlight\(vec3 col[\s\S]*?return o;\s*\}/;
const single = "col = airlight(col, pos * (hazeDepth / d), hazeDepth, random, glazing, image.a);";
const loop = /\{\s*vec3 bushRaw[\s\S]*?float bushAt = i == 0 \? hazeDepth : ([\d.]+);[\s\S]*?hazeDepth = 1\.[^;]*;\s*\}/;

const daylight = /* glsl */ `vec3 airlight(vec3 col, vec3 pos, float d, float jitter, float glazing, float mask) {
    bool sky = d >= 14100.;
    if (glazing > 0. || !sky) {
      vec3 n = airScatter(col, pos, d, glazing, sky, seated ? 1. : mask);
      return airGlare(n, pos, seated ? glazing : mix(.5, 1., mask));
    }
    return col;
  }`;

function fold(src: string, near: string) {
  let s = swap(src, "vec3 airScatter(", "float r5Cover = 0., r5Open = 1., r5Near = 1.;\n  vec3 airScatter(");
  s = swap(s, /(float amount = airMedium\.w \* path \* vis \* sp \+ )(airRays\.y \* airRays\.x) \* slab( \* vol\.z \* lobe \* broken);/,
    (m, _a, rays, tail) => `${m}
      if (r5Cover > 0.) {
        float r5Range = min(r5Near, airHeights.w);
        float r5Path = max(r5Range - 6., 0.) * (.4 + .6 * airMean(2., ray.y * r5Range, airHeights.z)) * shelter;
        float r5Slab = 1. - exp(-max(r5Near - 4., 0.) / 45.);
        amount = mix(amount, airMedium.w * r5Path * vis * sp + ${rays} * r5Slab${tail}, r5Cover);
        path = mix(path, r5Path, r5Cover);
      }`);
  s = swap(s, /if \(sunLight > 0\.\) \{\s*float inSun = mountainLight\(eye \+ ray \* dist\);\s*col \*= (mix\(vec3\(1\.\), vec3\(\.81, \.88, \.97\), \(1\. - inSun\) \* sunLight\));\s*\}/,
    (_m, tint) => `vec3 r5Shade = vec3(1.);
    if (sunLight > 0.) {
      float inSun = mountainLight(eye + ray * dist);
      r5Shade = ${tint};
    }`);
  s = swap(s, "vec3 tauB = airHaze * (basin + groundMist(eye, ray, min(dist, 48.)));",
    "float r5Mist = groundMist(eye, ray, min(dist, 48.));\n    vec3 tauB = airHaze * (basin + r5Mist);");
  s = swap(s, /(float keep = [^;]*;)/, m => `${m}\n    vec3 r5Source = S;`);
  s = swap(s, "col = col * T + S * (1. - T) * glazing;", /* glsl */ `vec3 r5Gain = r5Shade * T, r5Add = S * (1. - T) * glazing;
    if (r5Cover > 0.) {
      float r5Rise = ray.y * r5Near;
      vec3 tR = airRayleigh * (airMedium.x * r5Near * airMean(h0, r5Rise, 1. / 8000.));
      vec3 tM = airAngstrom * (airMedium.y * mix(1., .65, dry) * r5Near * airMean(h0, r5Rise, airHeights.x));
      float b2 = eye.y - airColumn(eye.xz).b;
      vec3 tB = airHaze * ((r5Near > 20. ? airMedium.z * r5Near * airMean(b2, r5Rise, airHeights.y) * mix(1., .6, dry) : 0.)
        + r5Mist * (r5Near / min(dist, 48.)));
      vec3 t2 = tR + tM + tB, T2 = exp(-t2);
      vec3 S2 = mix(r5Source * airNeutral(${near}), airRow(bearing, 1.).rgb, keep);
      float inSun = sunLight > 0. ? mountainLight(eye + ray * r5Near) : 1.;
      vec3 m2 = mix(vec3(1.), vec3(.81, .88, .97), (1. - inSun) * sunLight);
      r5Gain = mix(r5Gain, m2 * T2, r5Cover);
      r5Add = mix(r5Add, S2 * (1. - T2) * glazing, r5Cover);
    }
    col = col * mix(vec3(1.), r5Gain, r5Open) + r5Add * r5Open;
    shafts *= r5Open; mistT = mix(1., mistT, r5Open);`);
  // Outside the car the open sky takes no glare.
  s = swap(s, "return airGlare(n, pos, seated ? glazing : mix(.5, 1., mask));",
    "return airGlare(n, pos, seated ? glazing : mix(.5, 1., mask) * r5Open);");
  // Against the sky only the twigs' share takes land haze.
  return swap(s, loop, `{
          float bushAt = hazeDepth;
          if (bushCover > 0. && hazeDepth > ${near}) {
            if (hazeDepth >= 14100.) { bushAt = ${near}; r5Open = bushCover; }
            else { r5Cover = bushCover; r5Near = length(pos) * (${near} / d); }
            hazeDepth = 1. / mix(1. / hazeDepth, 1. / ${near}, bushCover);
          }
          col = airlight(col, pos * (bushAt / d), bushAt, random, glazing, image.a);
        }`);
}

/** Daylight-only source for the final pass, or null if it changed shape. */
export function daylightAir(src: string) {
  try {
    const s = swap(src, entry, daylight);
    const near = loop.exec(s)?.[1];
    if (near) return fold(s, near);
    return s.includes(single) ? s : null;
  } catch (error) {
    console.warn(error);
    return null;
  }
}

// Swaps the final pass between its full and daylight programs. Both are
// linked during warmup, so dusk never compiles mid-drive.
export function leanAir(world: Pick<World, "mobile" | "renderer">, mesh: THREE.Mesh, full: THREE.ShaderMaterial, screen: THREE.Camera) {
  const state = full.uniforms.airState?.value as THREE.Vector4 | undefined;
  if (!state || !r5Active("optimize", world)) return undefined;
  const source = daylightAir(full.fragmentShader);
  if (!source) return undefined;
  const lean = new THREE.ShaderMaterial({
    uniforms: full.uniforms, vertexShader: full.vertexShader, fragmentShader: source,
    depthTest: full.depthTest, depthWrite: full.depthWrite,
  });
  const spare = new THREE.Scene().add(new THREE.Mesh(mesh.geometry, lean));
  return {
    prepare: () => world.renderer.compileAsync(spare, screen),
    select() { mesh.material = state.x >= 1 ? lean : full; },
    dispose() { mesh.material = full; lean.dispose(); },
  };
}
