import * as THREE from "three";

// The headlamps and tail lamps stay in every lit program so that
// switching them never recompiles. By day they are black, yet each pixel
// still evaluates their cones and BRDFs and adds zero. Skip a lamp that
// is off, and skip shading where a lamp contributes nothing. The sum is
// unchanged. The sun runs last, so `directLight` still holds the sun
// after the loop.

const open = "spotLight = spotLights[ i ];";
const shade = "RE_Direct( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );";
const close = /\}\s*#pragma unroll_loop_end/;
// Shading functions known to add only multiples of the light colour.
// Undergrowth already returns early for a black light.
const known = new Set(["RE_Direct_Needles", "RE_Direct_Tufts", "RE_Direct_Canopy", "illuminateBlade", "RE_Direct_Bush"]);

export function skipDarkLamps(source: string) {
  for (const [, name] of source.matchAll(/#define\s+RE_Direct\s+(\w+)/g)) if (!known.has(name)) return source;
  const shader = source.replace("#include <lights_fragment_begin>", () => THREE.ShaderChunk.lights_fragment_begin);
  const start = shader.indexOf(open);
  if (start < 0) return source;
  const body = start + open.length;
  const end = shader.slice(body).search(close);
  if (end < 0) return source;
  let loop = shader.slice(body, body + end);
  if (!loop.includes(shade) || /fwidth|dFd[xy]/.test(loop)) return source;
  loop = loop.replace(shade, `if (directLight.color != vec3(0.)) ${shade}`);
  return shader.slice(0, body) + "\nif (spotLight.color != vec3(0.)) {" + loop + "}\n" + shader.slice(body + end);
}
