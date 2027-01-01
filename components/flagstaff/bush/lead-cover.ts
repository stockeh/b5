import * as THREE from "three";
import { bushActive } from "./lead-switch";

// Blended twigs write no depth, so the haze pass would treat them as the
// distant ground behind them. Bushes therefore store their coverage in
// the scene alpha as 1 + (MARK - 1) * coverage, well above the car mask.
// The scale keeps faint twigs above 1 even through tinted glass.
const MARK = 1024;
// Nominal depth of a bush, in metres.
const NEAR = "24.";
// Bushes carry baked occlusion. Screen-space occlusion on their sparse
// depth would count it twice and darken near plants against far ones.
const OCCLUSION = ".35";

export function bushCoverOn(world: { mobile?: boolean; renderer?: THREE.WebGLRenderer }) {
  return bushActive(world) && !!world.renderer?.extensions?.has("EXT_color_buffer_float");
}

// Alpha becomes MARK * a + dst * (1 - a). The scale has to come from the
// blend constant, because the destination factor needs the true coverage.
export function markCover(material: THREE.Material) {
  material.blendSrcAlpha = THREE.ConstantAlphaFactor;
  material.blendDstAlpha = THREE.OneMinusSrcAlphaFactor;
  material.blendAlpha = MARK;
}

// Additive light must leave the scene alpha alone.
export function keepCover(material: THREE.Material) {
  if (material.blending !== THREE.AdditiveBlending) return;
  Object.assign(material, {
    blending: THREE.CustomBlending, blendSrc: THREE.SrcAlphaFactor, blendDst: THREE.OneFactor,
    blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
  });
}

const pars = /* glsl */ `
// Glass transmission near a covered pixel, read from uncovered neighbours.
float bushGlass(vec2 uv) {
  vec2 px = 1. / viewport;
  for (int i = 0; i < 8; i++) {
    float r = i < 4 ? 12. : 48.;
    vec2 o = vec2(i % 2 == 0 ? r : -r, (i / 2) % 2 == 0 ? r : -.5 * r);
    float a = textureLod(colorBuffer, uv + o * px, 0.).a;
    if (a > .1 && a <= 1.) return a;
  }
  return .5;
}
`;

// Apply the haze of the background only to the share bushes leave open.
export function bushCoverHaze(post: THREE.ShaderMaterial) {
  const read = "vec4 image = guardedPixel(st);";
  const haze = /(if\(hazeDepth < 14100\.\) col = air\([^;]*;|col = airlight\([^;]*;)/;
  const src = post.fragmentShader, call = src.match(haze)?.[0];
  if (!call || !src.includes(read)) return;
  const at = call.replaceAll("hazeDepth", "bushAt");
  post.fragmentShader = src
    .replace("void main(){", () => pars + "void main(){")
    .replace("weight = (1.-tap.a)*", "weight = (1.-min(tap.a, 1.))*")
    .replace(read, () => `${read}
        float bushCover = 0.;
        if (image.a > 1.004) {
          float open = seated ? bushGlass(st) : 1.;
          bushCover = clamp((image.a / open - 1.) / ${MARK - 1}., 0., 1.);
          image.a = open;
        }`)
    .replace(/(float weight = mix\(\.\d+,1\.,image\.a\)\*\(1\.-rolling\);)/, `$1 weight *= mix(1., ${OCCLUSION}, bushCover);`)
    .replace(call, () => `{
          vec3 bushRaw = col, bushSum = vec3(0.);
          int bushPasses = bushCover > 0. && hazeDepth > ${NEAR} ? 2 : 1;
          for (int i = 0; i < bushPasses; i++) {
            float bushAt = i == 0 ? hazeDepth : ${NEAR};
            col = bushRaw;
            ${at}
            bushSum += col * (bushPasses == 1 ? 1. : i == 0 ? 1. - bushCover : bushCover);
          }
          col = bushSum;
          if (bushPasses > 1) hazeDepth = 1. / mix(1. / hazeDepth, 1. / ${NEAR}, bushCover);
        }`);
}
