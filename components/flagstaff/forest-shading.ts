import * as THREE from "three";
import { renderDensity } from "./render-density";

type Shader = THREE.WebGLProgramParametersWithUniforms;

// Needle shading for the revised pines. Vertex alpha carries the sky
// visibility traced through each crown in forest-canopy.ts.

export const needleVertex = /* glsl */ `
  #include <color_vertex>
  #ifdef USE_COLOR_ALPHA
    vNeedleSky = color.a;
    vColor.a = 1.;
  #else
    vNeedleSky = .6;
  #endif
`;

export const needleAlbedo = /* glsl */ `
  #include <alphatest_fragment>
  float needles = smoothstep(-.047,.014,sampledDiffuseColor.g-sampledDiffuseColor.r);
  float tip = fract(vMapUv.y*2.);
  float lum = dot(diffuseColor.rgb,vec3(.2126,.7152,.0722));
  // Ponderosa needles are a deep olive, warming toward new growth.
  vec3 wax = mix(vec3(.50,.74,.86),vec3(.74,.98,.66),tip*tip);
  diffuseColor.rgb = mix(diffuseColor.rgb,lum*wax,.46*needles);
  diffuseColor.rgb = mix(diffuseColor.rgb,lum*vec3(.87,1.,1.04)+vec3(.012,.02,.029),vFrost.x*.51*needles);
  float fan = clamp(.65 + 1.62*sampledDiffuseColor.g + .14*sampledDiffuseColor.a, .72, 1.32);
  float frost = vFrost.y*needles*smoothstep(.027,.124,diffuseColor.g)*fan;
  diffuseColor.rgb = mix(diffuseColor.rgb,vec3(.54,.60,.68),.64*frost);
  canopyOpen = vNeedleSky;
  // Fresh, bright needles pass more light than the crowded core.
  canopyThin = needles*(1.-frost)*(.25+.75*vNeedleSky)*(.45+.55*tip)*clamp(sampledDiffuseColor.g*5.,.5,1.3);
`;

// A tuft is a cloud of needles facing every way. Wrap the diffuse lobe
// past the terminator and add light scattered forward through the rim.
export const needleLight = /* glsl */ `
  #include <lights_lambert_pars_fragment>
  float canopyOpen = 1.;
  float canopyThin = 0.;
  void RE_Direct_Needles(const in IncidentLight light, const in vec3 p, const in vec3 n,
                         const in vec3 eye, const in vec3 coat, const in LambertMaterial m,
                         inout ReflectedLight result) {
    float facing = dot(n,light.direction);
    float wrapped = saturate((facing+.35)/1.35);
    wrapped *= sqrt(wrapped);
    float forward = saturate(dot(eye,-normalize(light.direction+.35*n)));
    forward *= forward;
    float through = canopyThin*(.16*saturate(.4-facing) + 1.2*forward*forward);
    vec3 albedo = BRDF_Lambert(m.diffuseColor);
    result.directDiffuse += light.color*albedo*(wrapped*(.95+.4*canopyOpen) + through*vec3(1.05,1.12,.42));
  }
  #undef RE_Direct
  #define RE_Direct RE_Direct_Needles
`;

export function needleOutput(mobile: boolean, samples: number) {
  return /* glsl */ `
    // Skylight reaches the core only through other needles, which
    // tint what little multiple scattering survives.
    reflectedLight.indirectDiffuse *= mix(vec3(.50,.55,.47),vec3(1.26,1.28,1.28),canopyOpen);
    outgoingLight = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse + totalEmissiveRadiance;
    #if NUM_DIR_LIGHTS > 0
      float forward = max(0.,-dot(geometryViewDir,directLight.direction));
      float back = max(0.,-dot(normal,directLight.direction));
      float through = vFrost.z * needles * (.18 + .56*back + .26*forward);
      outgoingLight += diffuseColor.rgb * directLight.color * through*vec3(1.34,.76,.17)
        + (vec3(.08,.05,.01) + vFrost.z*vec3(4.42,2.24,.36))*reflectedLight.directDiffuse
        + vec3(.08,.11,.10)*reflectedLight.indirectDiffuse;
      ${mobile && samples < 2 ? `
      outgoingLight += reflectedLight.indirectDiffuse * (.14+.72*(1.-sampledDiffuseColor.a))*needles;
      ` : ""}
    #endif
    #include <opaque_fragment>
  `;
}

// Look up the sun a little way toward the light. A tuft then stops
// speckling itself with its own card while branches above still shade it.
export function liftShadow(metres: number) {
  return /* glsl */ `
    #include <shadowmap_vertex>
    #if defined(USE_SHADOWMAP) && NUM_DIR_LIGHT_SHADOWS > 0
      vDirectionalShadowCoord[0].z -= ${(metres / 369.5).toFixed(6)};
    #endif
  `;
}

export function shadeNeedles(shader: Shader, mobile: boolean, samples: number) {
  shader.vertexShader = "varying float vNeedleSky;\n" + shader.vertexShader
    .replace("#include <color_vertex>", needleVertex)
    .replace("#include <shadowmap_vertex>", liftShadow(.6));
  shader.fragmentShader = "varying float vNeedleSky;\n" + shader.fragmentShader
    .replace("#include <lights_lambert_pars_fragment>", needleLight)
    .replace("#include <alphatest_fragment>", needleAlbedo)
    .replace("#include <opaque_fragment>", needleOutput(mobile, samples));
}

// ---- Distant crowns -------------------------------------------------

export const crownVaryings = "varying vec4 vCrownLight;\n";

// Light in the billboard frame: x right, y up, z toward the eye.
export const crownVertex = /* glsl */ `
  vCrownLight = vec4(dot(treeRay.xz,right), treeRay.y, facing, position.x);
`;

// ---- Coverage and edge filtering ------------------------------------

// 1 on a standard-density display, 0 once about 1.7 rendered pixels
// span each CSS pixel. Follows the resolution actually drawn, so any
// supersampling or render scale elsewhere relaxes the filtering.
export const edgeSoftness = { value: 0 };
export function followDensity(density = renderDensity.value) {
  edgeSoftness.value = 1 - THREE.MathUtils.smoothstep(density, 1, 1.7);
}

// Dense displays can afford to sharpen the nearest fans. Coarse pixels
// need the opposite: a slightly wider filter that gathers subpixel
// needles into stable tufts.
export const needleSample = /* glsl */ `
  float needleReach = smoothstep(25.,90.,vViewPosition.z);
  float bias = mix(-.556*(1.-smoothstep(5.,20.,vViewPosition.z)), mix(.35,.15,needleReach), edgeSoftness);
  vec4 sampledDiffuseColor = texture2D(map,vMapUv,bias);`;
export const crownBias = ",.3*edgeSoftness";

// Minified sprays lose coverage while the hard-cut atlas gains it. Close
// that gap from both sides so crowns keep their density at the handoff.
// On coarse pixels a straight ramp with the same midpoint spreads each
// edge over more of the available coverage steps.
function ramp(lo: string, hi: string, softLo: string, softHi: string) {
  return /* glsl */ `
  float firm = smoothstep(${lo}, ${hi}, diffuseColor.a);
  float soft = saturate((diffuseColor.a-(${softLo}))/((${softHi})-(${softLo})));
  diffuseColor.a = mix(firm, soft, edgeSoftness);
`;
}
export const needleCoverage = ramp(".4*alphaTest", "mix(.76,.5,needleReach)", "mix(.1,.05,needleReach)", "mix(.72,.5,needleReach)");
export const crownCoverage = ramp("mix(.4*alphaTest,.12,vTreeSun.z)", "mix(.69,.86,vTreeSun.z)",
  "mix(.06,.08,vTreeSun.z)", "mix(.7,.86,vTreeSun.z)");

export function crownFragment(profiles: number) {
  return /* glsl */ `
    // Rebuild a rounded crown per pixel. The baked brightness marks
    // exposed clumps, which take the sun first.
    float height = vMapUv.y*${profiles}.*16.-2.;
    float girth = 3.1*(1.-.62*smoothstep(6.,12.5,height));
    vec2 disc = vec2(clamp(vCrownLight.w/girth,-1.,1.), clamp((height-6.5)/7.,-.6,.9));
    float clump = smoothstep(.012,.075,rgb.g);
    vec3 shell = normalize(vec3(disc.x, disc.y*.8+.25, sqrt(max(.08,1.-dot(disc,disc)*.8))));
    float lit = saturate(dot(shell,vCrownLight.xyz)*.6+.45);
    float rim = saturate(-vCrownLight.z);
    float glow = rim*rim*rim*(.25+.75*clump)*(1.-.3*crown.a);
    float sun = smoothstep(-7.,-1.,vTreeSun.x) * (.45+.55*top)
              * clamp(.12 + .68*lit*lit*(.45+.9*clump) + .16*glow, .05, 1.);
    vec3 sky = diffuse*vec3(.95,1.,1.1)*(.9+.32*clump)*(1.+.15*vTreeSun.z);
    diffuseColor.rgb *= rgb * (sky + treeLight*sun*(1.+.25*vTreeSun.z));
  `;
}

// ---- Cheaper sun filtering on foliage -------------------------------

// Needles and blades break up any penumbra, so the scene's 30-tap
// contact-hardening filter buys little there. Swap in a fixed six-tap
// kernel when that exact filter is present and leave others alone.
const costlyFilter = /float spread = max\(kernel,[\s\S]*?nearShade = mix\(1\.,visibility\/float\(taps\),intensity\);/;

export function foliageShadows(scene: THREE.Object3D) {
  const seen = new Set<THREE.Material>();
  scene.traverse(object => {
    const material = (object as THREE.Mesh).material as THREE.Material | undefined;
    const taps: number | undefined = material?.userData?.foliageTaps;
    if (!material || !taps || seen.has(material)) return;
    seen.add(material);
    const prior = material.onBeforeCompile, key = material.customProgramCacheKey();
    material.customProgramCacheKey = () => `${key}/foliage${taps}`;
    material.onBeforeCompile = function (shader, renderer) {
      prior.call(this, shader, renderer);
      shader.fragmentShader = shader.fragmentShader.replace(costlyFilter, `
        float visibility = 0.;
        for (int i=0; i<${taps}; i++) {
          vec2 offset = vogelDiskSample(i,${taps},0.)/size;
          visibility += shadowTap(depth, vec3(pos.xy + offset*(kernel*1.6), pos.z + bias));
        }
        nearShade = mix(1.,visibility/${taps}.,intensity);`);
    };
  });
}
