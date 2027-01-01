import * as THREE from "three";
import { daylightAloft, daylightLadder } from "./daylight-table";

// Relit cloud layers over the same photographed coverage and density.
//
// Cumulus: a short march toward the light through the coverage field
// gives the optical depth each point sits behind. Three scattering
// octaves (Wrenninge 2013) with a two-lobe droplet phase function turn
// it into radiance, so thin rims glow toward the sun while thick cores
// facing it go grey. The photographed radiance supplies fine relief.
// Cirrus: an optically thin ice layer with its own forward lobe.

const { smoothstep, lerp, clamp } = THREE.MathUtils;
const luma = (r: number, g: number, b: number) => .2126 * r + .7152 * g + .0722 * b;

function aloft(degrees: number, offset: number, out: THREE.Vector3) {
  const n = daylightLadder.length;
  let i = 1;
  while (i < n - 1 && daylightLadder[i] < degrees) i++;
  const t = clamp((degrees - daylightLadder[i - 1]) / (daylightLadder[i] - daylightLadder[i - 1]), 0, 1);
  const a = daylightAloft[i - 1], b = daylightAloft[i];
  return out.set(lerp(a[offset], b[offset], t), lerp(a[offset + 1], b[offset + 1], t), lerp(a[offset + 2], b[offset + 2], t));
}

// Hue of the light aloft. Raising transmittance to a power lengthens
// the path through the lower air, as for banks seen across tens of
// kilometres. The reddest light keeps a rose floor inside the gamut.
function hue(v: THREE.Vector3, degrees: number, gain: number, stretch: number) {
  const peak = Math.max(v.x, v.y, v.z, 1e-6);
  const e = lerp(stretch, .8, smoothstep(degrees, 4, 13));
  const rose = 1 - smoothstep(degrees, -4, 1.5);
  const g0 = Math.max((v.y / peak) ** e, .36), g = g0 * (1 - .12 * (1 - g0) * 1.5);
  const b = Math.max((v.z / peak) ** e, .16 + .12 * rose) + .3 * (1 - rose) * (1 - g0);
  const r = (v.x / peak) ** e;
  return v.set(r, g, b).multiplyScalar(gain / luma(r, g, b));
}

export function cloudLighting() {
  const low = new THREE.Vector3(), high = new THREE.Vector3(), fill = new THREE.Vector3(), moon = { value: 0 };
  return {
    uniforms: {
      cloudSun: { value: low }, cloudSunHigh: { value: high },
      cloudFill: { value: fill }, cloudMoon: moon,
    },
    // key and fillLevel are scene radiances.
    update(sun: THREE.Vector3, moonDir: THREE.Vector3, key: number, fillLevel: number, tint: THREE.Color, ice = 1) {
      const degrees = THREE.MathUtils.radToDeg(Math.asin(clamp(sun.y, -1, 1)));
      // Banks toward the sun stay lit past the local terminator.
      const stretch = sun.x > 0 ? 1.6 : 3;
      hue(aloft(Math.max(degrees - 1, -1), 0, low), degrees, key * smoothstep(degrees, -6.5, -1.5), stretch);
      hue(aloft(Math.max(degrees - 1.5, -1.5), 3, high), degrees, .8 * ice * key * smoothstep(degrees, -7.5, -2), stretch);
      // Thin warm ice over blue sky reads green unless it leans to rose.
      high.y *= lerp(.85, 1, smoothstep(degrees, 6, 16));
      fill.set(tint.r, tint.g, tint.b).multiplyScalar(fillLevel / luma(tint.r, tint.g, tint.b));
      const phase = .5 - .5 * sun.dot(moonDir);
      moon.value = phase * smoothstep(moonDir.y, 0, .3) * (1 - smoothstep(sun.y, -.2, -.14));
    },
  };
}

export const cloudFieldModel = /* glsl */ `
  uniform highp sampler3D cloudNoise;
  uniform vec3 cloudSpin;
  // x: photographed relief, y: open sky above, z: haze, w: cosine to the light.
  vec4 cloudExtra = vec4(0.);
  float hg(float mu, float g) {
    float g2 = g*g;
    return (1.-g2)/pow(max(1.+g2-2.*g*mu, 1e-3), 1.5);
  }
  // Coverage, scattered sunlight, disc transmission and cirrus light.
  vec4 cloudsAt(vec3 d, vec3 lightDir) {
    cloudExtra = vec4(.4, 1., 0., 0.);
    if (d.y <= .015) return vec4(0.,0.,1.,0.);
    float visible = smoothstep(.015,.235,d.y);
    vec3 lateral = cloudOffset(d);
    float incidence = sqrt(max(.01,1.-dot(lateral,lateral)));
    vec3 p = lateral + d*incidence;
    vec2 base = skyUV(p) + vec2(cloudWind.x,0.);
    vec2 bank = cloudBank(base,0.);
    vec3 upper = .4*lateral + d*sqrt(max(.01,1.-.16*dot(lateral,lateral)));
    float veil = textureLod(sky,skyUV(upper)+vec2(cloudWind.y,0.),0.).b;
    float mu = dot(d, lightDir);
    cloudExtra.z = exp(-max(d.y,0.)*8.);
    cloudExtra.w = mu;

    float low = 0., brightness = 0.;
    if (bank.r > 0.) {
      mat2 wind = mat2(cloudSpin.x,cloudSpin.y,-cloudSpin.y,cloudSpin.x);
      vec3 pos = vec3(wind*p.xz,p.y)*9.;
      pos.z += cloudSpin.z;
      vec3 stepRay = vec3(wind*d.xz,d.y)*(.071/incidence);
      vec3 water = vec3(textureLod(cloudNoise,pos-stepRay,0.).r,
                        textureLod(cloudNoise,pos,0.).r,
                        textureLod(cloudNoise,pos+stepRay,0.).r);
      vec3 density = max(vec3(0.),bank.r*(1.+.86*(water-.5)) - vec3(.15,0.,.15));
      float depth = dot(density, vec3(1.15,1.9,1.15))/incidence;
      low = visible*(1.-exp2(-depth));
      float relief = clamp((bank.g-.30)/.26, 0., 1.25);
      cloudExtra.x = relief;

      if (lightDir.y > -.14) {
        float r = max(.0001,length(p.xz));
        vec2 axis = p.xz/r;
        vec2 tangent = vec2(dot(vec2(-axis.y,axis.x),lightDir.xz)/max(.12,r),
                            4.*(r*lightDir.y-p.y*dot(axis,lightDir.xz)));
        vec2 s1 = cloudBank(base+.0026*tangent,0.);
        vec2 s2 = cloudBank(base+.009*tangent,0.);
        vec2 s3 = cloudBank(base+.024*tangent,0.);
        float tau = .8*s1.r + .7*s2.r + .5*s3.r;
        // Rising radiance toward the light marks a slope turned away from it.
        tau += 6.*max(0., s1.g-bank.g) + 3.*max(0., s2.g-bank.g);
        cloudExtra.y = 1.-.18*(s2.r+s3.r);
        // Looking into the light, the view ray itself crosses the core.
        float into = smoothstep(.5,.98,mu);
        float core = smoothstep(1.,3.8,depth)*(.4+.6*s1.r)*(.5+.5*s2.r);
        tau += 2.*core*into;
        // Three octaves of multiple scattering.
        float energy = 0., a = 1., b = 1., c = 1.;
        for (int i = 0; i < 3; i++) {
          float phase = mix(hg(mu,.75*c), hg(mu,-.3*c), .35);
          energy += a*exp(-b*tau)*mix(1., min(phase,10.), .45);
          a *= .6; b *= .35; c *= .5;
        }
        // Powder: edges seen with the light behind the viewer are darker.
        float powder = 1.-exp(-1.2*depth-.3);
        energy *= mix(powder, 1., .6+.4*smoothstep(-.2,.8,mu));
        // After sunset the undersides catch the light.
        float under = 1.-smoothstep(-.06,.04,lightDir.y);
        float shape = mix(.35, 1.75, relief);
        shape = mix(shape, mix(1.5,.7,relief)*(.6+.6*s1.r), .6*under);
        // Silver lining around a shaded core.
        energy *= mix(1., mix(1.5,.45,core), into);
        brightness = low*energy*shape;
      }
    }
    float high = .40*veil*min(1.,7.*veil)*visible*(1.-low);
    float ice = high*(.9+.1*min(hg(mu,.65),8.));
    return vec4(low+high, brightness, 1.-low-.46*high, ice);
  }
`;

export const cloudLightModel = /* glsl */ `
  uniform vec3 cloudSun, cloudSunHigh, cloudFill;
  uniform float cloudMoon;
  vec3 cloudLight(vec4 cloud, float forward, float moonGlow) {
    float mu = cloudExtra.w;
    vec3 fill = cloudFill*cloudExtra.y*(.7+.6*min(cloudExtra.x,1.));
    vec3 night = vec3(.0054,.0084,.0170)*(.75+.5*cloudExtra.x);
    // Moonlit cloud: dim body with a bright forward-scattered rim.
    float lunar = cloudMoon*(.007+.0012*min(hg(mu,.75),14.));
    vec3 moonlit = vec3(.55,.70,1.)*lunar*(cloud.g+cloud.a*.8+.35*cloud.r);
    // Afterglow lingers on the sunward side.
    float linger = mix(.06+.94*smoothstep(-.2,.85,.5+.5*mu+(sun.y+.01)*11.), 1., smoothstep(0.,.06,sun.y));
    vec3 lit = cloudSun*cloud.g*linger + cloudSunHigh*cloud.a*mix(.15,1.,linger);
    return (night+fill)*cloud.r + moonlit + lit;
  }
`;
