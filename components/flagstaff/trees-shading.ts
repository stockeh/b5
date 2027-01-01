import * as THREE from "three";
import { edgeSoftness, liftShadow, needleLight } from "./forest-shading";

type Shader = THREE.WebGLProgramParametersWithUniforms;

// Each needle cluster is one quad that turns about its own shoot axis
// to face the viewer. A ponderosa tuft is radially symmetric, so the
// turn is invisible and no cluster is ever seen edge-on.

const pars = /* glsl */ `
  attribute vec4 tuftCard;
  attribute vec3 branchOffset;
`;

// Expects mvPosition at the cluster centre. Leaves the frame in
// tuftSide, tuftAlong, tuftFace (view space).
function expand(scale: string, sway = "") {
  return /* glsl */ `
  #include <project_vertex>
  mat3 tuftFrame = mat3(modelViewMatrix);
  #ifdef USE_INSTANCING
    tuftFrame = tuftFrame * mat3(instanceMatrix);
  #endif
  bool tuftWood = tuftCard.w < 0.;
  float tuftScale = ${scale};
  vec3 tuftAxis = tuftFrame * branchOffset;
  float tuftLen = max(length(tuftAxis), 1e-5);
  vec3 tuftDir = tuftAxis / tuftLen;
  float tuftWidth = tuftCard.z * length(tuftFrame[0]) * tuftScale;
  tuftLen *= tuftScale;
  vec3 tuftFace = (projectionMatrix[3][3] == 1.) ? vec3(0.,0.,1.) : normalize(-mvPosition.xyz);
  vec3 tuftSide = cross(tuftDir, tuftFace);
  float tuftOpen = length(tuftSide);
  // Looking straight down a shoot, fall back to a stable side vector.
  vec3 tuftAlt = normalize(cross(tuftFace, abs(tuftFace.y) < .95 ? vec3(.31,.95,.1) : vec3(1.,0.,0.)));
  tuftSide = tuftOpen > 1e-3 ? tuftSide / tuftOpen : tuftAlt;
  vec3 tuftAlong = tuftDir;
  if (tuftWood) {
    float support = max(tuftWidth, -mvPosition.z * .0009);
    tuftCover = tuftWidth / max(support, 1e-6);
    tuftWidth = support;
  } else {
    // A cluster keeps most of its bulk when seen end-on.
    vec3 flat_ = cross(tuftFace, tuftSide);
    float held = max(tuftLen * tuftOpen, min(tuftLen, tuftWidth * .95));
    tuftAlong = normalize(mix(flat_, tuftDir, .5 * smoothstep(.2, .8, tuftOpen)));
    tuftLen = held;
    tuftFace = cross(tuftSide, tuftAlong);
  }
  ${sway}
  mvPosition.xyz += tuftSide * (tuftCard.x * tuftWidth) + tuftAlong * (tuftCard.y * tuftLen);
  gl_Position = projectionMatrix * mvPosition;
  `;
}

export function shadeTufts(shader: Shader, frostLine: string) {
  shader.uniforms.edgeSoftness = edgeSoftness;
  shader.vertexShader = pars + `
    varying vec3 vFrost; uniform float lowSun;
    varying vec3 vTuft;
  ` + shader.vertexShader
    .replace("#include <uv_vertex>", `
      #include <uv_vertex>
      vFrost = vec3(0.);
      #ifdef USE_INSTANCING
        ${frostLine}
        float top = smoothstep(1.,10.,position.y);
        float facing = .2+.8*smoothstep(.0,.6,normal.y);
        vFrost = vec3(upland,cold*facing*(.26+.74*top),lowSun*upland*(.24+.76*shelf)*(.14+.86*top));
      #endif`)
    .replace("#include <color_vertex>", `
      #include <color_vertex>
      vColor.a = 1.;`);
}

// Runs after blendModels has declared treeRanges, viewerEye and windTime.
export function expandTufts(shader: Shader, mobile: boolean, samples: number, bake = false) {
  const msaa = samples > 1;
  const scale = "mix(1., max(tuftCard.w, 0.), tuftRetreat)";
  shader.vertexShader = shader.vertexShader.replace("#include <project_vertex>", `
    float tuftCover = 1.;
    float tuftRetreat = 1.;
    float tuftGust = 0.;
    #ifdef USE_INSTANCING
      tuftRetreat = treeModel < .5 ? smoothstep(.36*treeRanges.x, treeRanges.x-2., metres) : 1.;
      float tuftPhase = dot(instanceMatrix[3].xz,vec2(.84,.47)) + dot(position, vec3(.9,.7,.6));
      tuftGust = sin(tuftPhase - 1.65*windTime) * smoothstep(0.,1.,windTime) * (1.-tuftRetreat);
    #endif
    ${expand(`(tuftCard.w < 0. ? 1. : ${scale})`, `
    // Hold twigs just behind the needles they carry.
    if (tuftWood) { tuftCover *= 1. - tuftRetreat; mvPosition.xyz -= tuftFace * (.04 + .1*uv.y); }
    else mvPosition.xyz += tuftSide * (.012 * tuftGust * (tuftCard.y*.5+.5));`)}
    if (tuftScale <= .001 || tuftCover <= .01) gl_Position = vec4(2.,2.,2.,1.);
    // Splay the corners outward so each flat card shades as a rounded
    // tuft, blended with the crown's outward normal.
    vec3 tuftLocal = tuftSide * (sign(tuftCard.x) * 1.1) + tuftAlong * (tuftCard.y * .9) + tuftFace * .45;
    vNormal = tuftWood ? normalize(tuftSide * (uv.x * 1.2) + tuftFace * .6 + vNormal * .4)
                       : normalize(vNormal + tuftLocal * .9 + tuftFace * 1e-3);
    vTuft = vec3(color.a, tuftWood ? uv.x : tuftCard.y*.5+.5, tuftWood ? tuftCover : -1.);
  `).replace("#include <shadowmap_vertex>", liftShadow(.75));

  const coverage = bake ? `if (cover < .24) discard;` : msaa ? `
      float reach = smoothstep(20.,90.,vViewPosition.z);
      float lo = mix(.1,.06,reach), hi = mix(mix(.66,.78,edgeSoftness), .56, reach);
      diffuseColor.a = saturate((cover-lo)/(hi-lo));
      if (diffuseColor.a <= 0.) discard;` : `
      if (cover < ${mobile ? ".36" : ".4"}) discard;`;
  shader.fragmentShader = `
    uniform float edgeSoftness;
    varying vec3 vFrost; varying vec3 vTuft;
  ` + shader.fragmentShader
    .replace("#include <lights_lambert_pars_fragment>", needleLight + `
      void RE_Direct_Tufts(const in IncidentLight light, const in vec3 p, const in vec3 n,
                           const in vec3 eye, const in vec3 coat, const in LambertMaterial m,
                           inout ReflectedLight result) {
        RE_Direct_Needles(light, p, n, eye, coat, m, result);
        // Exposed rims pass sunlight from behind the crown.
        float rim = saturate(dot(eye, -light.direction));
        result.directDiffuse += light.color * BRDF_Lambert(m.diffuseColor) * vec3(1.05,1.1,.6)
          * (canopyThin * (.18 + .9*rim*rim));
        // Waxy cuticle: a broad, faint sheen on sunlit needles.
        vec3 hv = light.direction+eye; float h = saturate(dot(n, hv*inversesqrt(max(dot(hv,hv),1e-6))));
        h *= h; h *= h; h *= h;
        result.directDiffuse += light.color * (h*canopyThin*.014) * vec3(.9,1.,.95);
      }
      #undef RE_Direct
      #define RE_Direct RE_Direct_Tufts`)
    .replace("#include <map_fragment>", `
      float bias = ${mobile ? ".2" : "mix(-.4,.1,edgeSoftness)"};
      vec4 texel = texture2D(map, vMapUv, bias);
      bool twig = vTuft.z > -.5;
      vec4 sampledDiffuseColor = twig ? vec4(vec3(.046,.038,.033) * (1.15 - .6*vTuft.y*vTuft.y), 1.)
                                      : vec4(texel.rgb / max(texel.a, .02), texel.a);
      float cover = twig ? vTuft.z : texel.a;
      diffuseColor.rgb *= sampledDiffuseColor.rgb;`)
    .replace("#include <alphatest_fragment>", `
      cover *= diffuseColor.a;
      ${coverage}
      float needles = smoothstep(-.01,.012,sampledDiffuseColor.g-sampledDiffuseColor.r);
      float tip = twig ? 0. : vTuft.y;
      float vNeedleSky = vTuft.x;
      float lum = dot(diffuseColor.rgb,vec3(.2126,.7152,.0722));
      vec3 wax = mix(vec3(.52,.76,.84),vec3(.74,.98,.66),tip*tip);
      diffuseColor.rgb = mix(diffuseColor.rgb,lum*wax,.40*needles);
      diffuseColor.rgb = mix(diffuseColor.rgb,lum*vec3(.87,1.,1.04)+vec3(.012,.02,.029),vFrost.x*.51*needles);
      float fan = clamp(.65 + 1.62*sampledDiffuseColor.g + .14*sampledDiffuseColor.a, .72, 1.32);
      float frost = vFrost.y*needles*smoothstep(.02,.09,diffuseColor.g)*fan;
      diffuseColor.rgb = mix(diffuseColor.rgb,vec3(.54,.60,.68),.64*frost);
      canopyOpen = vNeedleSky;
      canopyThin = needles*(1.-frost)*(.25+.75*vNeedleSky)*(.5+.5*tip)*clamp(sampledDiffuseColor.g*5.,.5,1.3);`)
    .replace("#include <normal_fragment_begin>", `
      #include <normal_fragment_begin>
      normal *= faceDirection;`)
    .replace("#include <opaque_fragment>", `
      reflectedLight.indirectDiffuse *= mix(vec3(.45,.5,.43),vec3(1.3,1.32,1.32),canopyOpen);
      outgoingLight = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse + totalEmissiveRadiance;
      #if NUM_DIR_LIGHTS > 0
        float forward = max(0.,-dot(geometryViewDir,directLight.direction));
        float back = max(0.,-dot(normal,directLight.direction));
        float through = vFrost.z * needles * (.18 + .56*back + .26*forward);
        outgoingLight += diffuseColor.rgb * directLight.color * through*vec3(1.34,.76,.17)
          + (vec3(.08,.05,.01) + vFrost.z*vec3(4.42,2.24,.36))*reflectedLight.directDiffuse
          + vec3(.08,.11,.10)*reflectedLight.indirectDiffuse;
        ${mobile && !msaa && !bake ? `outgoingLight += reflectedLight.indirectDiffuse * (.14+.72*(1.-sampledDiffuseColor.a))*needles;` : ""}
      #endif
      ${bake ? "outgoingLight *= vec3(1.22,1.2,1.12);" : ""}
      #include <opaque_fragment>`);
}

// Shadows use one fixed cluster size in both tiers.
export function expandTuftShadows(shader: Shader, grow: number) {
  shader.vertexShader = "attribute vec4 tuftCard;\n" + shader.vertexShader.replace("#include <project_vertex>", `
    float tuftCover = 1.;
    ${expand(grow.toFixed(3))}`);
  shader.fragmentShader = shader.fragmentShader.replace("#include <map_fragment>",
    "diffuseColor.a *= texture2D(map, vMapUv, 1.).a;");
}
