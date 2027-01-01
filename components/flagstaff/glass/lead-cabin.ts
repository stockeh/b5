import * as THREE from "three";

// Tinted glass hides how much open sky reaches the cabin. Through an empty
// window frame that fill looks flat and bright, so once a pane is gone,
// screen part of it by how much sky each point can see. Intact cars and
// the driver's own view are unchanged.

const trim = /^(B5 (leather|mottled|cloth|bump_plastic[23]?|plastic|headliner|overhead trim|solid|blue inlay|matte_colors|vent graphite|tweeters|bump_leather|wheel shroud|bump_stitching|rubber|horn embossing)|Embossed horn|A4 all-weather rubber|A4 raised ribs|A4 mat lettering)$/;

const shade = /* glsl */ `
if (glassCabin > 0. && glassTrim.x > 0.) {
  vec3 cabinAt = (cameraPosition - glassFrame[3].xyz) * mat3(glassFrame) - vViewPosition * mat3(viewMatrix * glassFrame);
  // Under the roof and below the beltline, little sky reaches the trim.
  float cabinRoof = smoothstep(-.8, -.25, cabinAt.x) * (1. - smoothstep(.8, 1.4, cabinAt.x));
  float cabinLow = 1. - smoothstep(.35, 1.05, cabinAt.y);
  float cabinOpen = mix(.8, .58, cabinRoof) * mix(1., .7, cabinLow);
  float cabinFill = mix(1., cabinOpen, glassCabin);
  // Glass still in place filters part of the sun.
  float cabinSun = mix(1., .82, glassCabin);
  reflectedLight.indirectDiffuse *= cabinFill;
  reflectedLight.indirectSpecular *= cabinFill;
  reflectedLight.directDiffuse *= cabinSun;
  reflectedLight.directSpecular *= cabinSun;
  if (glassTrim.y > 0.) {
    // Years of sun fade the fleece on the parcel shelf.
    float cabinFade = glassCabin * mix(.2, .4, smoothstep(.9, 1.25, cabinAt.x));
    const vec3 cabinLuma = vec3(.2126, .7152, .0722);
    reflectedLight.indirectDiffuse = mix(reflectedLight.indirectDiffuse, vec3(dot(reflectedLight.indirectDiffuse, cabinLuma)), cabinFade) * mix(1., .85, glassCabin);
    reflectedLight.directDiffuse = mix(reflectedLight.directDiffuse, vec3(dot(reflectedLight.directDiffuse, cabinLuma)), cabinFade) * mix(1., .85, glassCabin);
  }
}
`;

export function cabinShade(model: THREE.Group) {
  const amount = { value: 0 }, frame = { value: model.matrixWorld };
  const undo: (() => void)[] = [];
  const all = new Set<THREE.MeshStandardMaterial>(), keys = new Set<string>();
  model.traverse(o => {
    const m = (o as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined;
    if (!m?.isMeshStandardMaterial || m.transparent) return;
    all.add(m);
    if (trim.test(m.name)) keys.add(m.customProgramCacheKey());
  });
  // Trim shares programs with other finishes. Give every sharer the same
  // source and select per material, so merging of the intact car holds.
  for (const m of all) {
    const compile = m.onBeforeCompile, cache = m.customProgramCacheKey, key = cache.call(m);
    if (!keys.has(key)) continue;
    const on = trim.test(m.name);
    const uniforms = {
      glassCabin: amount, glassFrame: frame,
      glassTrim: { value: new THREE.Vector2(on ? 1 : 0, m.name === "B5 mottled" ? 1 : 0) },
    };
    m.customProgramCacheKey = () => key + "/cabin";
    m.onBeforeCompile = (shader, renderer) => {
      compile.call(m, shader, renderer);
      Object.assign(shader.uniforms, uniforms);
      shader.fragmentShader = "uniform float glassCabin;\nuniform vec2 glassTrim;\nuniform mat4 glassFrame;\n" +
        shader.fragmentShader.replace("#include <aomap_fragment>", () => "#include <aomap_fragment>\n" + shade);
    };
    undo.push(() => { m.onBeforeCompile = compile; m.customProgramCacheKey = cache; });
  }
  return { amount, dispose() { for (const u of undo) u(); } };
}
