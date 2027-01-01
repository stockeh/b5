import * as THREE from "three";
import { bushCoverOn, markCover } from "./lead-cover";
import { BUSH_SURFACE, type BushContext, type Shader, type Uniforms } from "./lead-types";

export interface BushMaterialSpec {
  key: string;
  params?: THREE.MeshLambertMaterialParameters;
  uniforms?: Uniforms;
  vertexPars?: string;
  // Must assign bushWorld, bushNormal, bushTransfer, mvPosition and gl_Position.
  vertex: string;
  fragmentPars?: string;
  // Fills `bushSurface`.
  fragment: string;
  shadowLift?: number;
  // Set when `vertex` fills `bushVertex`, which lets shading run per vertex.
  vertexSurface?: boolean;
  // Coverage below which fragments are discarded after grounding.
  // Defaults to .5 for opaque materials without alphaTest or
  // alphaToCoverage, and to 0 otherwise.
  cutoff?: number;
}

// Blending that keeps the destination alpha, which marks the car for
// motion blur. `bushMaterial` also records coverage above 1 there, so
// the haze pass can spare thin twigs (see ./lead-cover).
export const bushBlend: THREE.MeshLambertMaterialParameters = {
  transparent: true, depthWrite: false,
  blending: THREE.CustomBlending, blendSrc: THREE.SrcAlphaFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
  blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
};

// Compose a lit bush material from one representation, the grounding
// hooks and the shading model. A Lambert host keeps the scene's sun
// shadows, mountain shade, ground bounce and headlamps.
export function bushMaterial(ctx: BushContext, spec: BushMaterialSpec) {
  const { shading, grounding, world } = ctx;
  const material = new THREE.MeshLambertMaterial({ side: THREE.DoubleSide, forceSinglePass: true, ...spec.params });
  material.name = "Bush " + spec.key;
  material.userData.foliageTaps = shading.taps ?? 2;
  const cutoff = spec.cutoff ?? (material.transparent || material.alphaTest > 0 || material.alphaToCoverage ? 0 : .5);
  const cover = material.transparent && material.blending === THREE.CustomBlending
    && material.blendSrc === THREE.SrcAlphaFactor && material.blendDst === THREE.OneMinusSrcAlphaFactor
    && material.blendSrcAlpha === THREE.ZeroFactor && material.blendDstAlpha === THREE.OneFactor && bushCoverOn(world);
  if (cover) markCover(material);
  const key = `bush/${spec.key}/${shading.key}/${grounding.key}/${cutoff}${spec.vertexSurface ? "/v" : ""}`;
  material.customProgramCacheKey = () => key;
  const shared = (spec.vertexSurface ? "#define BUSH_VERTEX_SURFACE\n" : "") + "varying vec4 vBushLight;\nvarying vec3 vBushWorld;\n";
  const vertexSurface = spec.vertexSurface ? `struct BushVertex { vec3 tangent; float aggregate, leaf, transmission, roughness, specular, height, snow, shade, seed; };
BushVertex bushVertex = BushVertex(vec3(0., 1., 0.), 0., 0., 0., .8, .5, 1., 0., 0., .5);
` : "";
  material.onBeforeCompile = (shader: Shader) => {
    Object.assign(shader.uniforms, shading.uniforms, grounding.uniforms, spec.uniforms, {
      bushSunDir: { value: world.sunDirection },
      bushEye: { value: world.camera.position },
      bushWind: world.windTime,
      bushWet: world.wetness,
    });
    const common = "uniform vec3 bushSunDir;\nuniform vec3 bushEye;\nuniform float bushWind;\nuniform float bushWet;\n";
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", () => `#include <common>
${common}${shared}${vertexSurface}${grounding.vertexPars}
${shading.vertexPars ?? ""}
${spec.vertexPars ?? ""}`)
      .replace("#include <project_vertex>", () => `
vec3 bushWorld = vec3(0.);
vec3 bushNormal = vec3(0., 1., 0.);
vec4 bushTransfer = vec4(0., 0., 0., 1.);
vec4 mvPosition = vec4(0., 0., 0., 1.);
{
${spec.vertex}
}
transformedNormal = mat3(viewMatrix) * bushNormal;
transformedNormal = dot(transformedNormal, transformedNormal) > 1e-12 ? normalize(transformedNormal) : vec3(0., 0., 1.);
vNormal = transformedNormal;
vBushWorld = bushWorld;
vBushLight = ${shading.vertexPars ? "bushVertexLight(bushWorld, bushNormal, bushTransfer, normalize(bushSunDir))" : "vec4(0.)"};`)
      .replace("#include <worldpos_vertex>", () => `
#if defined( USE_ENVMAP ) || defined( DISTANCE ) || defined ( USE_SHADOWMAP ) || defined ( USE_TRANSMISSION ) || NUM_SPOT_LIGHT_COORDS > 0
vec4 worldPosition = vec4(bushWorld, 1.);
#endif`)
      .replace("#include <shadowmap_vertex>", () => `
#include <shadowmap_vertex>
#if defined(USE_SHADOWMAP) && NUM_DIR_LIGHT_SHADOWS > 0
vDirectionalShadowCoord[0].z -= ${((spec.shadowLift ?? .3) / 369.5).toFixed(6)};
#endif`);
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <lights_lambert_pars_fragment>", () => `#include <lights_lambert_pars_fragment>
${common}${shared}${BUSH_SURFACE}
${grounding.pars}
${shading.pars}
${spec.fragmentPars ?? ""}
vec3 bushSafe(vec3 v, vec3 fallback) { float l = dot(v, v); return l > 1e-12 ? v * inversesqrt(l) : fallback; }
vec3 bushFinite(vec3 c) {
  uvec3 b = floatBitsToUint(c);
  uint keep = any(equal(b & uvec3(0x7f800000u), uvec3(0x7f800000u))) ? 0u : 0xffffffffu;
  return clamp(uintBitsToFloat(b & uvec3(keep)), 0., 256.);
}
void RE_Direct_Bush(const in IncidentLight light, const in vec3 p, const in vec3 n,
                    const in vec3 eye, const in vec3 coat, const in LambertMaterial m,
                    inout ReflectedLight result) {
  if (light.color == vec3(0.)) return;
  bool sun = false;
  #if NUM_DIR_LIGHTS > 0
  sun = dot(light.direction, directionalLights[0].direction) > .999;
  #endif
  result.directDiffuse += bushDirect(light.direction, eye, light.color, sun);
}
void RE_IndirectDiffuse_Bush(const in vec3 irradiance, const in vec3 p, const in vec3 n,
                             const in vec3 eye, const in vec3 coat, const in LambertMaterial m,
                             inout ReflectedLight result) {
  result.indirectDiffuse += bushAmbient(irradiance, eye);
}
#undef RE_Direct
#define RE_Direct RE_Direct_Bush
#undef RE_IndirectDiffuse
#define RE_IndirectDiffuse RE_IndirectDiffuse_Bush`)
      .replace("#include <map_fragment>", () => `
bushSurface = BushSurface(vec3(.12), bushSafe(vNormal, vec3(0., 0., 1.)), viewMatrix[1].xyz, vec4(0., 0., 0., 1.),
  .8, 0., .5, 1., 0., 1., 1., 0., 0., .5, 0.);
{
${spec.fragment}
}
bushGround(bushSurface, vBushWorld);
${cutoff > 0 ? `if (bushSurface.coverage < ${cutoff.toFixed(3)}) discard;` : ""}
bushPrepare(bushSurface);
diffuseColor = vec4(bushSurface.albedo, bushSurface.coverage * opacity);`)
      .replace("#include <normal_fragment_maps>", "normal = bushSurface.normal;")
      .replace("#include <opaque_fragment>", "outgoingLight = bushFinite(outgoingLight);\n#include <opaque_fragment>");
  };
  return material;
}
