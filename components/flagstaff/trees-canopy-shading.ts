import * as THREE from "three";
import { edgeSoftness } from "./forest-shading";
import { coverHi, coverLo, lateralAggregates } from "./trees-aggregate";

type Shader = THREE.WebGLProgramParametersWithUniforms;

// Shading for hierarchical crowns. tuftCard.w carries the role and the
// handoff phase of each card: below -1 a twig, 0..1 a close tuft, 1..2
// the aggregate that replaces its group. tuftLight holds the fitted
// first-order sun visibility of that point in the crown.

export const canopySun = { value: new THREE.Vector3(0, 1, 0) };

const pars = /* glsl */ `
  attribute vec4 tuftCard;
  attribute vec3 branchOffset;
  attribute vec4 tuftLight;
`;

// Which aggregate tiles have their shoots rising toward +x.
const lateralTest = `tile < ${lateralAggregates}.`;

function expand(scale: string, sway = "") {
  return /* glsl */ `
  #include <project_vertex>
  mat3 tuftFrame = mat3(modelViewMatrix);
  #ifdef USE_INSTANCING
    tuftFrame = tuftFrame * mat3(instanceMatrix);
  #endif
  bool tuftWood = tuftCard.w < 0.;
  bool tuftBig = tuftCard.w >= 1.;
  float tuftScale = ${scale};
  vec3 tuftAxis = tuftFrame * branchOffset;
  float tuftLen = max(length(tuftAxis), 1e-5);
  vec3 tuftDir = tuftAxis / tuftLen;
  float tuftWidth = tuftCard.z * length(tuftFrame[0]) * tuftScale;
  tuftLen *= tuftScale;
  vec3 tuftFace = (projectionMatrix[3][3] == 1.) ? vec3(0.,0.,1.) : normalize(-mvPosition.xyz);
  vec3 tuftSide = cross(tuftDir, tuftFace);
  float tuftOpen = length(tuftSide);
  vec3 tuftAlt = normalize(cross(tuftFace, abs(tuftFace.y) < .95 ? vec3(.31,.95,.1) : vec3(1.,0.,0.)));
  tuftSide = tuftOpen > 1e-3 ? tuftSide / tuftOpen : tuftAlt;
  vec3 tuftAlong = tuftDir;
  if (tuftWood) {
    float support = max(tuftWidth, -mvPosition.z * .0009);
    tuftCover = tuftWidth / max(support, 1e-6);
    tuftWidth = support;
  } else {
    vec3 flat_ = cross(tuftFace, tuftSide);
    if (tuftBig) {
      // Keep the shoots of a lateral limb pointing at the sky.
      float tile = floor(uv.x*4.) + 4.*floor(uv.y*4.);
      if ((${lateralTest}) && dot(tuftSide, tuftFrame[1]) < 0.) tuftSide = -tuftSide;
      // An aggregate is a stretch of limb, so it foreshortens.
      float held = max(tuftLen * tuftOpen, tuftLen * .62);
      tuftAlong = normalize(mix(flat_, tuftDir, .5 * smoothstep(.2, .8, tuftOpen)));
      tuftLen = held;
    } else {
      float held = max(tuftLen * tuftOpen, min(tuftLen, tuftWidth * .85));
      tuftAlong = normalize(mix(flat_, tuftDir, .5 * smoothstep(.2, .8, tuftOpen)));
      tuftLen = held;
    }
    vec3 tuftN = normalize(cross(tuftSide, tuftAlong));
    tuftFace = dot(tuftN, tuftFace) < 0. ? -tuftN : tuftN;
  }
  ${sway}
  vec3 tuftOffset = tuftSide * (tuftCard.x * tuftWidth) + tuftAlong * (tuftCard.y * tuftLen);
  mvPosition.xyz += tuftOffset;
  gl_Position = projectionMatrix * mvPosition;
  `;
}

export function shadeCanopy(shader: Shader, frostLine: string) {
  shader.uniforms.edgeSoftness = edgeSoftness;
  shader.uniforms.canopySun = canopySun;
  shader.vertexShader = pars + `
    varying vec3 vFrost; uniform float lowSun; uniform vec3 canopySun;
    varying vec4 vTuft; varying vec2 vHandoff;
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

const f = (x: number) => x.toFixed(3);

export function expandCanopy(shader: Shader, mobile: boolean, samples: number, bake = false) {
  const msaa = samples > 1;
  shader.vertexShader = shader.vertexShader.replace("#include <project_vertex>", `
    float tuftCover = 1.;
    float tuftRetreat = 1.;
    float tuftGust = 0.;
    float tuftFar = 1.;
    vec3 tuftSun = canopySun;
    #ifdef USE_INSTANCING
      tuftRetreat = treeModel < .5 ? smoothstep(.3*treeRanges.x, treeRanges.x-2., metres) : 1.;
      tuftFar = smoothstep(.2*treeRanges.x, .9*treeRanges.x, metres);
      float tuftPhase = dot(instanceMatrix[3].xz,vec2(.84,.47)) + dot(position, vec3(.9,.7,.6));
      tuftGust = sin(tuftPhase - 1.65*windTime) * smoothstep(0.,1.,windTime) * (1.-tuftRetreat);
      tuftSun = normalize(canopySun * mat3(instanceMatrix));
    #endif
    // Each limb hands over in its own window. The aggregate arrives
    // slightly ahead of the tufts leaving, so cover holds steady.
    float tuftStart = .62 * fract(abs(tuftCard.w) + .0005);
    float tuftT = saturate((tuftRetreat - tuftStart) / .38);
    float tuftShow = tuftCard.w >= 1. ? saturate(tuftT*1.6) : saturate(1.6 - tuftT*1.6);
    ${expand(`(tuftCard.w < 0. ? 1. : tuftShow <= 0. ? 0. : ${msaa ? ".7 + .3*tuftShow" : "sqrt(tuftShow)"})`, `
    if (tuftWood) { tuftCover *= tuftShow; mvPosition.xyz -= tuftFace * (.04 + .1*uv.y); }
    else if (!tuftBig) mvPosition.xyz += tuftSide * (.012 * tuftGust * (tuftCard.y*.5+.5));`)}
    if (tuftScale <= .001 || tuftCover <= .01) gl_Position = vec4(2.,2.,2.,1.);
    // Round close tufts. Aggregates take their form from the crown.
    vec3 tuftLocal = tuftSide * (sign(tuftCard.x) * 1.1) + tuftAlong * (tuftCard.y * .9) + tuftFace * .45;
    vNormal = tuftWood ? normalize(tuftSide * (uv.x * 1.2) + tuftFace * .6 + vNormal * .4)
                       : normalize(vNormal + tuftLocal * mix(.85, .25, tuftFar) + tuftFace * 1e-3);
    float tuftVis = saturate(tuftLight.w + dot(tuftLight.xyz, tuftSun));
    vTuft = vec4(color.a, tuftWood ? uv.x : tuftCard.y*.5+.5, tuftWood ? tuftCover : -1., tuftVis);
    vHandoff = vec2(tuftWood ? 1. : tuftShow, tuftFar);
  `).replace("#include <shadowmap_vertex>", `
    #if defined(USE_SHADOWMAP) && NUM_DIR_LIGHT_SHADOWS > 0
      // Sample the sun across the whole aggregate.
      if (tuftBig) worldPosition.xyz += (tuftOffset * .85) * mat3(viewMatrix);
    #endif
    #include <shadowmap_vertex>
    #if defined(USE_SHADOWMAP) && NUM_DIR_LIGHT_SHADOWS > 0
      vDirectionalShadowCoord[0].z -= (tuftBig ? .9 : .6) / 369.5;
    #endif
  `);

  const coverage = bake ? `if (cover < .3) discard;` : msaa ? `
      float soft = .06*edgeSoftness*(1.-vHandoff.y);
      float lo = ${f(coverLo)} - soft, hi = ${f(coverHi)} + soft;
      cover *= mix(.35, 1., vHandoff.x);
      diffuseColor.a = saturate((cover-lo)/(hi-lo)) * saturate(vHandoff.x*1.5);
      if (diffuseColor.a <= 0.) discard;` : `
      if (cover < ${mobile ? ".37" : ".39"}) discard;`;

  shader.fragmentShader = `
    uniform float edgeSoftness;
    varying vec3 vFrost; varying vec4 vTuft; varying vec2 vHandoff;
  ` + shader.fragmentShader
    .replace("#include <lights_lambert_pars_fragment>", `
      #include <lights_lambert_pars_fragment>
      float canopyOpen = 1.;
      float canopyThin = 0.;
      float canopyVis = 1.;
      float canopyGrain = 1.;
      float canopyFar = 0.;
      void RE_Direct_Canopy(const in IncidentLight light, const in vec3 p, const in vec3 n,
                            const in vec3 eye, const in vec3 coat, const in LambertMaterial m,
                            inout ReflectedLight result) {
        float facing = dot(n,light.direction);
        // Close tufts keep a wrapped lobe. With distance the response
        // moves to a broad lobe for a cloud of randomly oriented
        // needles, gated by the fitted visibility through the crown.
        float wrapped = saturate((facing+.35)/1.35);
        wrapped *= sqrt(wrapped);
        float cloud = .58 + .5*facing;
        float lobe = mix(wrapped*(.95+.4*canopyOpen), max(cloud,.2)*.88, canopyFar);
        float vis = 1.;
        #if NUM_DIR_LIGHTS > 0
          // Only the sun is gated by the fitted visibility.
          if (dot(light.direction, directionalLights[0].direction) > .999)
            vis = mix(mix(.7,1.12,canopyVis), mix(.4,1.1,canopyVis), canopyFar);
        #endif
        float forward = saturate(dot(eye,-normalize(light.direction+.35*n)));
        forward *= forward;
        float rim = saturate(dot(eye, -light.direction));
        float through = canopyThin*(.16*saturate(.4-facing) + 1.3*forward*forward + .14 + .9*rim*rim);
        vec3 albedo = BRDF_Lambert(m.diffuseColor);
        // Side light grazes the outer shoots of a crown.
        float graze = canopyThin*canopyFar*.25*saturate(1.-abs(facing));
        result.directDiffuse += light.color*albedo*(vis*(lobe*canopyGrain + through*vec3(1.05,1.1,.5)) + graze);
        vec3 hv = light.direction+eye; float h = saturate(dot(n, hv*inversesqrt(max(dot(hv,hv),1e-6))));
        h *= h; h *= h; h *= h;
        result.directDiffuse += light.color * (h*canopyThin*.012*vis) * vec3(.9,1.,.95);
      }
      #undef RE_Direct
      #define RE_Direct RE_Direct_Canopy`)
    .replace("#include <map_fragment>", `
      float bias = ${mobile ? ".1" : "mix(-.4,.1,edgeSoftness)"};
      vec4 texel = texture2D(map, vMapUv, bias);
      bool twig = vTuft.z > -.5;
      vec4 sampledDiffuseColor = twig ? vec4(vec3(.046,.038,.033) * (1.15 - .6*vTuft.y*vTuft.y), 1.) : texel;
      float cover = twig ? vTuft.z : texel.a;
      diffuseColor.rgb *= sampledDiffuseColor.rgb;`)
    .replace("#include <alphatest_fragment>", `
      cover *= diffuseColor.a;
      ${coverage}
      float needles = smoothstep(-.01,.012,sampledDiffuseColor.g-sampledDiffuseColor.r);
      float tip = twig ? 0. : vTuft.y;
      float vNeedleSky = vTuft.x;
      float lum = dot(diffuseColor.rgb,vec3(.2126,.7152,.0722));
      // Grey-olive winter needles.
      vec3 wax = mix(mix(vec3(.52,.76,.84),vec3(.74,.98,.66),tip*tip), mix(vec3(.58,.78,.74),vec3(.74,.93,.64),tip*tip), vHandoff.y);
      diffuseColor.rgb = mix(diffuseColor.rgb,lum*wax,.4*needles);
      diffuseColor.rgb = mix(diffuseColor.rgb,lum*vec3(.87,1.,1.04)+vec3(.012,.02,.029),vFrost.x*.51*needles);
      float fan = clamp(.65 + 1.62*sampledDiffuseColor.g + .14*sampledDiffuseColor.a, .72, 1.32);
      float frost = vFrost.y*needles*smoothstep(.02,.09,diffuseColor.g)*fan;
      diffuseColor.rgb = mix(diffuseColor.rgb,vec3(.54,.60,.68),.64*frost);
      canopyOpen = vNeedleSky;
      canopyVis = vTuft.w;
      canopyFar = vHandoff.y;
      // Bright texels are the exposed shoots inside an aggregate.
      canopyGrain = mix(1., clamp(.55 + 3.8*sampledDiffuseColor.g, .6, 1.3), canopyFar*needles);
      canopyThin = needles*(1.-frost)*(.25+.75*vNeedleSky)*(.5+.5*tip)*clamp(sampledDiffuseColor.g*5.,.5,1.3);`)
    .replace("#include <normal_fragment_begin>", `
      #include <normal_fragment_begin>
      normal *= faceDirection;`)
    .replace("#include <opaque_fragment>", `
      reflectedLight.indirectDiffuse *= mix(mix(vec3(.45,.5,.43),vec3(1.3,1.32,1.32),canopyOpen),
                                            mix(vec3(.46,.49,.47),vec3(1.08,1.1,1.12),canopyOpen) * mix(1.,canopyGrain,.6), canopyFar);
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

export function expandCanopyShadows(shader: Shader, grow: number) {
  shader.vertexShader = "attribute vec4 tuftCard;\n" + shader.vertexShader.replace("#include <project_vertex>", `
    float tuftCover = 1.;
    ${expand(grow.toFixed(3))}`);
  shader.fragmentShader = shader.fragmentShader.replace("#include <map_fragment>",
    "diffuseColor.a *= texture2D(map, vMapUv, .5).a;");
}

// Writes the directional visibility of each card in the view frame.
export function crownLightMaterial(map: THREE.Texture) {
  return new THREE.ShaderMaterial({
    uniforms: { map: { value: map } }, side: THREE.DoubleSide,
    vertexShader: pars + `
      varying vec2 vUv; varying vec3 vLobe;
      void main(){
        vec3 transformed = position;
        float tuftCover = 1.;
        ${expand("1.")}
        vUv = uv;
        vLobe = mat3(modelViewMatrix) * tuftLight.xyz;
      }`,
    fragmentShader: `uniform sampler2D map; varying vec2 vUv; varying vec3 vLobe;
      void main(){ if (texture2D(map, vUv).a < .3) discard; gl_FragColor = vec4(clamp(vLobe*.5+.5,0.,1.),1.); }`,
  });
}
