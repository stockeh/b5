import * as THREE from "three";

// Density-aware coverage for two hard cutouts that read as stair steps
// or speckle on a 1x panel. Both move from a per-pixel discard to
// multisample coverage. The edits are applied to the compiled shaders
// here, and a shader whose anchor has changed is left alone.

const crownCut = "if (mass < .0 && (abs(x) > .025 || t > .43)) discard;";
const crownOut = "gl_FragColor = vec4(illuminate(tint,sunward,.75+.25*t),1.);";
const rockCut = "if (vExposure.z < 1. && cliffHash(floor(gl_FragCoord.xy)) >= vExposure.z) discard;";
const rockOut = "#include <opaque_fragment>";

// Distant crowns in boulder.ts: spread the silhouette over most of a pixel.
export function crownCoverage(source: string) {
  if (!source.includes(crownCut) || !source.includes(crownOut)) return null;
  return "uniform float softCoverage;\n" + source.replace(crownCut, `
      float crownCover = 1.;
      bool trunk = !(abs(x) > .025 || t > .43);
      float crownWidth = max(.8*fwidth(mass), 1e-4);
      if (softCoverage > 0.) {
        if (!trunk) crownCover = clamp(.5 + mass/crownWidth, 0., 1.);
        if (crownCover < .1) discard;
      } else if (mass < .0 && !trunk) discard;`).replace(crownOut,
    "gl_FragColor = vec4(illuminate(tint,sunward,.75+.25*t),crownCover);");
}

// Fading outcrops in rocks.ts: round the fade to quarter coverage.
export function rockCoverage(source: string) {
  if (!source.includes(rockCut) || !source.includes(rockOut)) return null;
  return "uniform float softCoverage;\n" + source.replace(rockCut, `
        float rockCover = 1.;
        if (vExposure.z < 1.) {
          if (softCoverage > 0.) {
            float rockGrain = fract(52.9829189*fract(dot(gl_FragCoord.xy,vec2(.06711056,.00583715))));
            rockCover = floor(4.*vExposure.z + rockGrain)/4.;
            if (rockCover <= 0.) discard;
          } else if (cliffHash(floor(gl_FragCoord.xy)) >= vExposure.z) discard;
        }`).replace(rockOut, `${rockOut}\n gl_FragColor.a = rockCover;`);
}

// Same treatment as the roadside foliage in forest.ts.
function cover(material: THREE.Material) {
  material.alphaToCoverage = true;
  material.needsUpdate = true;
}

export function displayShading(scene: THREE.Scene) {
  const soft = { value: 0 };
  let wanted = 0;
  const seen = new Set<THREE.Material>();
  scene.traverse(object => {
    const mesh = object as THREE.Mesh;
    const material = mesh.material as THREE.Material | undefined;
    if (!mesh.isMesh || !material || Array.isArray(material) || seen.has(material)) return;
    seen.add(material);
    if ((material as THREE.ShaderMaterial).isShaderMaterial) {
      const shader = material as THREE.ShaderMaterial;
      const source = crownCoverage(shader.fragmentShader);
      if (!source) return;
      shader.fragmentShader = source;
      shader.uniforms = { ...shader.uniforms, softCoverage: soft };
      cover(shader);
    } else if (mesh.geometry?.attributes.retention && !material.transparent) {
      const prior = material.onBeforeCompile, key = material.customProgramCacheKey();
      material.customProgramCacheKey = () => key + "/coverage";
      material.onBeforeCompile = function (shader, renderer) {
        prior.call(this, shader, renderer);
        const source = rockCoverage(shader.fragmentShader);
        shader.uniforms.softCoverage = soft;
        // Without OPAQUE the scan's alpha would reach the target.
        shader.fragmentShader = source ?? shader.fragmentShader.replace(rockOut, `${rockOut}\n gl_FragColor.a = 1.;`);
      };
      cover(material);
    }
  });
  // Mirrors and the wet reflection have one sample per pixel.
  const before = scene.onBeforeRender;
  const hook: typeof before = function (this: THREE.Scene, ...args) {
    before.apply(this, args);
    const target = args[0].getRenderTarget();
    soft.value = target && target.samples > 1 ? wanted : 0;
  };
  scene.onBeforeRender = hook;
  return {
    set(on: boolean) { wanted = on ? 1 : 0; },
    dispose() { if (scene.onBeforeRender === hook) scene.onBeforeRender = before; },
  };
}
