import * as THREE from "three";
import { DEFAULT_MINUTES } from "./astronomy";
import { fittedDaylight } from "./lighting-switch";
import { cloudFieldModel, cloudLightModel, cloudLighting } from "./clouds-model";
import { cloudFieldVolume, cloudLightVolume, cloudVolume, volumetricClouds } from "./clouds-volume";

const turn = 2 * Math.PI;

// Integrate a daily wind cycle analytically. The low banks accelerate
// around 15:00 and the upper wind leads by two hours. Whole turns bring
// both layers back to the same position and velocity across midnight.
export function cloudDrift(minutes: number, out = new THREE.Vector2()) {
  const t = (minutes - DEFAULT_MINUTES) / 1440;
  function travel(hour: number, range: number) {
    const phase = turn * (DEFAULT_MINUTES - 60 * hour) / 1440;
    return t + range * (Math.sin(turn * t + phase) - Math.sin(phase)) / turn;
  }
  return out.set(8 * travel(15, .34), 11 * travel(13, .2));
}

// A stationary, tileable 32 KiB moisture field. Hardware interpolation
// replaces procedural noise evaluation inside the ray integration.
export function cloudWeather() {
  const size = 32;
  const data = new Uint8Array(size ** 3);
  let seed = 1775;
  for (let i = 0; i < data.length; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    data[i] = seed >>> 24;
  }
  const noise = new THREE.Data3DTexture(data, size, size, size);
  noise.format = THREE.RedFormat;
  noise.wrapR = noise.wrapS = noise.wrapT = THREE.RepeatWrapping;
  noise.magFilter = noise.minFilter = THREE.LinearFilter;
  noise.needsUpdate = true;
  const drift = new THREE.Vector2();
  const spin = new THREE.Vector3();
  const relight = cloudLighting();
  const volume = volumetricClouds ? cloudVolume() : undefined;
  return {
    uniforms: {
      cloudWind: { value: drift }, cloudSpin: { value: spin }, cloudNoise: { value: noise },
      ...(fittedDaylight ? relight.uniforms : {}),
      ...volume?.uniforms,
    },
    volume,
    relight: volume ? ((_sun, _moon, key, fill, tint, ice = 1) => volume.relight(key, fill, tint, ice)) as typeof relight.update : relight.update,
    update(minutes: number) {
      cloudDrift(minutes, drift);
      // Rotate with the bank but let fresh moisture rise through it.
      // The third coordinate crosses 24 repeating tiles per day.
      spin.set(Math.cos(drift.x * turn), Math.sin(drift.x * turn), (minutes - DEFAULT_MINUTES) / 60);
    },
  };
}

// Average the reflection map into a 4 KiB mask once at load time. One
// bilinear CPU lookup per frame softens the direct light across the near
// scene as a bank crosses the sun, without drawing a second shadow map.
export function cloudShade({ data, width, height }: ImageData) {
  const w = width / 4, h = height / 4;
  const mask = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let coverage = 0;
      for (let row = 0; row < 4; row++) {
        const i = ((4 * y + row) * width + 4 * x) * 4;
        coverage += data[i] + data[i + 4] + data[i + 8] + data[i + 12];
      }
      mask[y * w + x] = Math.round(coverage / 16);
    }
  }

  const { lerp, clamp, smoothstep } = THREE.MathUtils;
  const p = new THREE.Vector3();
  return (camera: THREE.Vector3, sun: THREE.Vector3, wind: number) => {
    if (sun.y <= .015) return 0;
    // Match the ray intersection in cloudOffset and the texture's flipY.
    p.set(camera.x + 1600, camera.y - 1940, camera.z - 3900).divideScalar(22000);
    p.addScaledVector(sun, -p.dot(sun));
    p.addScaledVector(sun, Math.sqrt(Math.max(.01, 1 - p.lengthSq())));
    const u = (.15 + Math.atan2(p.z, p.x) / turn + wind) * w - .5;
    const v = clamp((1 - Math.asin(clamp(p.y, 0, 1)) * 4 / turn) * h - .5, 0, h - 1);
    const a = (Math.floor(u) % w + w) % w, b = (a + 1) % w;
    const i = Math.floor(v) * w, j = Math.ceil(v) * w;
    const t = u - Math.floor(u);
    const coverage = lerp(lerp(mask[i + a], mask[i + b], t),
      lerp(mask[j + a], mask[j + b], t), v - Math.floor(v));
    return smoothstep(sun.y, .015, .235) * smoothstep(coverage, 5, 236);
  };
}

// Sky, stars and vehicle share the same bank projection and wind.
export const cloudDome = /* glsl */ `
  uniform sampler2D sky;
  uniform vec2 cloudWind;
  vec2 skyUV(vec3 p) {
    return vec2(.15+atan(p.z,p.x == 0. ? .000001 : p.x)/6.2831853,
                asin(clamp(p.y,0.,1.))/1.5707963);
  }
  vec3 cloudOffset(vec3 d) {
    vec3 eye = (cameraPosition-vec3(-1600.,1940.,3900.))/22000.;
    return eye - d*dot(eye,d);
  }
  // Reverse the coverage compensation in sky.mjs before dropping
  // the red compression floor in clear sky.
  vec2 cloudBank(vec2 uv, float level) {
    vec2 bank = textureLod(sky,uv,level).rg;
    float exposure = clamp(bank.g+.5*bank.r-.4,0.,1.);
    return vec2(max(0.,bank.r-.035)/.965,exposure);
  }
`;

const legacyField = /* glsl */ `
  ${cloudDome}
  uniform highp sampler3D cloudNoise;
  uniform vec3 cloudSpin;
  // Coverage, low cloud scattering, disc transmission and high scattering.
  vec4 cloudsAt(vec3 d, vec3 lightDir) {
    // Fog hides distant banks over the plains. Skip the entire march
    // below the skyline, including stars in the opposite hemisphere.
    if (d.y <= .015) return vec4(0.,0.,1.,0.);
    float visible = smoothstep(.015,.235,d.y);

    // Intersect a thin spherical cloud bank centred above the survey.
    // The camera moves inside the 22 km radius dome, so nearby cumulus
    // shift against the more distant cirrus while driving.
    vec3 lateral = cloudOffset(d);
    float incidence = sqrt(max(.01,1.-dot(lateral,lateral)));
    vec3 p = lateral + d*incidence;
    vec2 base = skyUV(p) + vec2(cloudWind.x,0.);
    vec2 bank = cloudBank(base,0.);
    vec3 upper = .4*lateral + d*sqrt(max(.01,1.-.16*dot(lateral,lateral)));
    float veil = textureLod(sky,skyUV(upper)+vec2(cloudWind.y,0.),0.).b;

    float low = 0.;
    float brightness = 0.;
    if (bank.r > 0.) {
      // Three front-to-back cells span the bank. The photographed
      // footprint confines the 3D moisture, tapering at both faces.
      mat2 wind = mat2(cloudSpin.x,cloudSpin.y,-cloudSpin.y,cloudSpin.x);
      vec3 pos = vec3(wind*p.xz,p.y)*9.;
      pos.z += cloudSpin.z;
      vec3 stepRay = vec3(wind*d.xz,d.y)*(.071/incidence);
      vec3 water = vec3(textureLod(cloudNoise,pos-stepRay,0.).r,
                        textureLod(cloudNoise,pos,0.).r,
                        textureLod(cloudNoise,pos+stepRay,0.).r);
      // Scale the moisture by coverage so noise fades out continuously
      // at the rim and cannot create isolated droplets in clear sky.
      vec3 density = max(vec3(0.),bank.r*(1.+.86*(water-.5)) - vec3(.15,0.,.15));
      vec3 depth = density*vec3(1.15,1.9,1.15)/incidence;
      vec3 cellT = exp2(-depth);
      // Beer-Lambert transmission to each cell and scattered fraction.
      vec3 scatter = (1.-cellT)*vec3(1.,cellT.x,cellT.x*cellT.y);
      low = visible*dot(scatter,vec3(1.));

      // Skip directional lighting entirely on a moonless night.
      if (lightDir.y > -.095) {
        // One sample along the light ray estimates neighbouring shadow.
        // Project its offset onto the local spherical tangent.
        float r = max(.0001,length(p.xz));
        vec2 axis = p.xz/r;
        vec2 tangent = vec2(dot(vec2(-axis.y,axis.x),lightDir.xz)/max(.12,r),
                            4.*(r*lightDir.y-p.y*dot(axis,lightDir.xz)));
        // A rise towards a bright crown casts a deeper local shadow.
        // Both exposure and coverage come from the same shadow sample.
        vec2 neighbour = cloudBank(base+.0026*tangent,0.);
        float blocker = neighbour.r*(2.04+2.*(neighbour.g-bank.g));
        // In backlight the near face has the longest path to the light.
        float facing = dot(p,lightDir);
        vec3 path = vec3(.62) + vec3(.46,0.,-.46)*facing;
        vec3 direct = exp2(-path*(blocker + .56*density));
        float energy = dot(scatter,.39+direct);
        brightness = 3.35*max(.0,bank.g-.26)*visible*energy;
      }
    }
    // Taper faint residual colour bleed in clear blue, leaving the
    // contrast of the stronger filaments unchanged.
    float high = .40*veil*min(1.,7.*veil)*visible*(1.-low);
    return vec4(low+high,brightness,1.-low-.46*high,.73*high);
  }
`;

const legacyLight = /* glsl */ `
  vec3 cloudLight(vec4 cloud, float forward, float moonGlow) {
    vec3 shade = vec3(.12,.18,.27)*skyLight;
    vec3 light = mix(vec3(1.,.33,.115),vec3(1.,.96,.87),smoothstep(-.01,.35,sun.y));
    float grazing = .36 + .64*smoothstep(-.04,.22,sun.y);
    // High clouds stay lit briefly after geometric sunset. Fade this
    // warm band sooner on the opposite side of the sky.
    float angle = sun.y-.043*(1.-forward);
    float low = smoothstep(-.089,-.005,angle);
    float high = smoothstep(-.112,-.03,angle);
    // A narrow forward scattering lobe lights the rim around the sun.
    float glint = 1. + (.04+1.15*cloud.b)*pow(forward,14.);
    vec3 night = vec3(.008,.013,.024);
    return (night+shade)*cloud.r + night*moonGlow*(cloud.g+cloud.a)
         + light*glint*grazing*(cloud.g*low+cloud.a*high);
  }
`;

export const cloudField = volumetricClouds ? cloudDome + cloudFieldVolume : fittedDaylight ? cloudDome + cloudFieldModel : legacyField;
export const cloudLight = volumetricClouds ? cloudLightVolume : fittedDaylight ? cloudLightModel : legacyLight;
