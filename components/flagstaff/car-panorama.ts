import * as THREE from "three";
import { horizon } from "./atmosphere";
import { fittedDaylight, revisedLighting, spectralAtmosphere } from "./lighting-switch";
import { cloudField, cloudLight } from "./clouds";
import { canopyShadow } from "./forest-shadows";
import { snowCover } from "./terrain-grade";
import { secondRound } from "./round-switch";
import type { carProbe } from "./car-probe";
import type { Ground } from "./game";
import type { sunshine } from "./lighting";
import type { World } from "./world";
import { crownBlocks, poppingActive } from "./r5/popping";

const { smoothstep, clamp } = THREE.MathUtils;
const turn = Math.PI * 2;
const eyeHeight = 1.0;
// The panorama spans -40° to +90°. Steeper downward rays meet the road,
// which every panel resolves analytically with correct parallax.
const low = -40 * Math.PI / 180;
const span = Math.PI / 2 - low;
const mapping = `
  const float panoLow = ${low.toFixed(6)};
  const float panoSpan = ${span.toFixed(6)};
`;

const grain = /* glsl */ `
  float panoHash(vec2 p) {
    vec3 q = fract(p.xyx * vec3(.1031, .1030, .0973));
    q += dot(q, q.yzx + 33.33);
    return fract((q.x + q.y) * q.z);
  }
  float panoNoise(vec2 p, float period) {
    vec2 c = floor(p), t = fract(p);
    t = t*t*(3.-2.*t);
    float a = mod(c.x, period), b = mod(c.x+1., period);
    return mix(mix(panoHash(vec2(a,c.y)), panoHash(vec2(b,c.y)), t.x),
               mix(panoHash(vec2(a,c.y+1.)), panoHash(vec2(b,c.y+1.)), t.x), t.y);
  }
`;

const lighting = /* glsl */ `
  uniform vec3 beamDir, beamColor, ambientSky, ambientGround;
  vec3 panoLit(vec3 albedo, vec3 n, float visible) {
    vec3 fill = mix(ambientGround, ambientSky, .5+.5*n.y);
    return albedo * (fill + beamColor * max(0., dot(n, beamDir)) * visible) * .3183;
  }
`;

// Round 2: the first panorama left the band around the horizon about 1.5x
// brighter than the scene it stands for. Its crowns were narrow cones, the
// forest beyond them was a thin fringe and distant land faded into the
// bright horizon. `?finish=0` or `?gfx=1` restores that version.
const finished = (() => {
  const query = new URLSearchParams(typeof location === "undefined" ? "" : location.search);
  return query.get("finish") !== "0" && secondRound(query);
})();
const pick = (revised: string, earlier: string) => finished ? revised : earlier;

// Radiance seen from the bodywork. `p` and `ray` are in car space.
const lookup = /* glsl */ `
  #define ROAD_PROBE
  #define CAR_ENV${pick("\n  #define CAR_FINISH", "")}
  ${mapping}
  uniform bool drivingSeat;
  uniform vec4 carShade;
  uniform float skyLight;
  uniform sampler2D carPano;
  uniform vec4 carLane;   // lateral offset, gradient in car xz, curvature
  uniform vec4 carGround; // road present, road snow, verge snow, wetness
  uniform vec3 carBeam, carBeamDir, carFill;
  uniform vec2 carSun;    // open sun at the car, panorama texels per radian
  float skyVisibility(vec3 n) {
    float blocked = carShade.y * max(n.y,0.) + carShade.w * (1.-abs(n.y))
                  + 1.25*dot(n.xz,carShade.xz);
    return 1.-.69*clamp(blocked,0.,.83);
  }
  vec3 panoFetch(vec3 d, float lod) {
    float u = atan(d.z, d.x == 0. ? .000001 : d.x) * .15915494;
    float v = (asin(clamp(d.y,-1.,1.)) - panoLow) / panoSpan;
    return textureLod(carPano, vec2(u, clamp(v,.004,.996)), lod).rgb;
  }
  float laneStripe(float d, float w, float aa) {
    return clamp((min(d+aa,w)-max(d-aa,-w))/(2.*aa),0.,1.);
  }
  vec3 carEnv(vec3 p, vec3 ray, float rough) {
    vec3 d = mat3(bodyFrame)*ray;
    // Correct near parallax against a 16 m sphere around the probe.
    vec3 o = mat3(bodyFrame)*(p-vec3(0.,${eyeHeight.toFixed(1)},0.));
    float b = dot(o,d);
    vec3 q = normalize(o + d*(sqrt(max(0.,b*b-dot(o,o)+256.))-b));
    float footprint = carSun.y*max(length(dFdx(d)),length(dFdy(d)));
    float lod = max(log2(max(1.,footprint)), log2(1.+rough*rough*carSun.y*1.3));
    vec3 distant = panoFetch(q, min(lod,7.));
    if (ray.y > .02) return distant;
    // Intersect the road plane under the car.
    float h = max(p.y,.08);
    float t = min(h/max(-ray.y,.004), 60.);
    vec2 g = p.xz + ray.xz*t;
    float aa = .02 + t*t*.004 + rough*rough*t*1.2;
    float along = dot(g, vec2(carLane.z,-carLane.y));
    float side = abs(carLane.x + dot(g,carLane.yz) + carLane.w*along*along);
    float paved = carGround.x*(1.-smoothstep(3.5-aa,4.2+aa,side));
    vec3 verge = mix(vec3(.15,.135,.115), ${pick("vec3(.62,.66,.72)", "vec3(.74,.78,.83)")}, carGround.z);
    vec3 tar = vec3(.12,.118,.115)*(1.-.4*carGround.w);
    float gold = laneStripe(side-.089,.051,aa) + laneStripe(side+.089,.051,aa);
    tar = mix(tar, vec3(.50,.36,.12), .55*min(gold,1.));
    tar = mix(tar, vec3(.62), .55*laneStripe(side-3.22,.051,aa));
    tar = mix(tar, ${pick("vec3(.6,.64,.69)", "vec3(.7,.74,.79)")}, carGround.y);
    vec3 albedo = mix(verge, tar, paved);
    // Shadow and occlusion cast by the car itself.
    vec2 under = max(abs(g-vec2(-.04,0.))-vec2(1.9,.62),0.);
    float open = 1.-.8*exp(-dot(under,under)*2.2);
    vec2 cast2 = g - carBeamDir.xz*(.7/max(carBeamDir.y,.12));
    vec2 box = max(abs(cast2-vec2(-.04,0.))-vec2(1.95,.7),0.);
    float lit = carSun.x*smoothstep(0.,.25+aa,length(box))*mix(.85,.6,1.-paved);
    vec3 ground = albedo*(carFill*open + carBeam*max(carBeamDir.y,0.)*lit)*.3183;
    if (carGround.w > 0.) {
      float f = .02+.98*pow(1.-clamp(-ray.y,0.,1.),5.);
      ground += carGround.w*paved*f*panoFetch(vec3(q.x,abs(q.y),q.z), lod+2.);
    }
    return mix(distant, ground, smoothstep(.0,.08,-ray.y)*(1.-smoothstep(${pick("8.,22.", "6.,16.")},t)));
  }
  vec3 windows(vec3 p, vec3 ray) {
    #ifdef USE_CLEARCOAT
      return carEnv(p, ray, .03);
    #else
      return carEnv(p, ray, .0);
    #endif
  }
`;

type Tree = { x: number; y: number; z: number; r: number; h: number; d: number; seed: number; snow: number };

export function carPanorama(
  world: World, lights: ReturnType<typeof sunshine>, base: ReturnType<typeof carProbe>,
  frame: THREE.Matrix4,
) {
  const { renderer, mobile } = world;
  const hdr = renderer.extensions?.has("EXT_color_buffer_float") ||
    renderer.extensions?.has("EXT_color_buffer_half_float");
  if (!hdr || !world.nearest) return undefined;

  const width = mobile ? 256 : 512, height = width / 2;
  const columns = mobile ? 64 : 128;
  const reach = finished ? (mobile ? 80 : 130) : mobile ? 48 : 70;
  const range = mobile ? 48 : 70;
  const capacity = finished ? (mobile ? 160 : 384) : mobile ? 96 : 192;
  const target = new THREE.WebGLRenderTarget(width, height, {
    type: THREE.HalfFloatType, depthBuffer: false, generateMipmaps: true,
    minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter,
    wrapS: THREE.RepeatWrapping,
  });
  target.texture.name = "Car panorama";

  // Four rows per azimuth column: two terrain layers, each with a
  // geometry row and a surface row.
  const cells = new Uint16Array(columns * 4 * 4);
  const strip = new THREE.DataTexture(cells, columns, 4, THREE.RGBAFormat, THREE.HalfFloatType);
  strip.wrapS = THREE.RepeatWrapping;
  strip.magFilter = strip.minFilter = THREE.LinearFilter;
  const raw = new Float32Array(cells.length);
  const put = (i: number, row: number, a: number, b: number, c: number, d: number) => {
    raw.set([a, b, c, d], 4 * (row * columns + i));
  };
  // Blur surface properties around the horizon so neighbouring columns
  // never form vertical streaks. Silhouettes keep a light filter.
  function upload() {
    const reach = columns / 32;
    for (let row = 0; row < 4; row++) for (let i = 0; i < columns; i++) for (let c = 0; c < 4; c++) {
      const n = row < 2 && c === 0 ? 1 : reach;
      let sum = 0, weight = 0;
      for (let j = -n; j <= n; j++) {
        const w = n + 1 - Math.abs(j);
        sum += w * raw[4 * (row * columns + (i + j + columns) % columns) + c];
        weight += w;
      }
      cells[4 * (row * columns + i) + c] = THREE.DataUtils.toHalfFloat(sum / weight);
    }
    strip.needsUpdate = true;
  }

  const beamDir = new THREE.Vector3(0, 1, 0);
  const shared = {
    // Carry over any sky inputs the base probe binds for `horizon`.
    ...base.uniforms,
    ...lights.weather.uniforms,
    sky: lights.reflection, sun: { value: world.sky.sun }, moon: { value: world.sky.moon },
    daylight: lights.daylight, skyLight: lights.skyLight, sunLight: lights.sunLight,
    beamDir: { value: beamDir }, beamColor: { value: new THREE.Vector3() },
    ambientSky: { value: new THREE.Vector3() }, ambientGround: { value: new THREE.Vector3() },
  };

  const backdrop = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
    uniforms: { ...shared, strip: { value: strip } },
    depthTest: false, depthWrite: false,
    vertexShader: `varying vec2 st; void main(){ st = uv; gl_Position = vec4(position.xy,0.,1.); }`,
    fragmentShader: /* glsl */ `
      varying vec2 st;
      uniform vec3 moon;
      uniform sampler2D strip;
      ${mapping}${grain}${lighting}${horizon}${cloudField}${cloudLight}
      vec3 land(vec4 shape, vec4 surf, float u, float e, vec3 air, float period) {
        // shape: top elevation, log distance, normal x, normal z
        float dist = exp2(shape.y);
        vec3 n = normalize(vec3(shape.z, 1., shape.w));
        vec2 c = vec2(u*period, e*period*.159);
        float mottle = .6*panoNoise(c, period) + .4*panoNoise(c*3., period*3.);
        float fleck = panoNoise(c*7., period*7.);
        float steep = smoothstep(.2,.8,length(shape.zw));
        vec3 soil = mix(${pick("vec3(.17,.135,.095), vec3(.21,.17,.135)", "vec3(.19,.155,.115), vec3(.24,.20,.17)")}, steep);
        soil *= .72+.56*mottle;
        float wood = smoothstep(.0,.5, surf.x + (mottle-.5)*.5 + (fleck-.5)*.3*step(.05,surf.x));
        vec3 needles = vec3(.045,.062,.036)*(.6+.8*fleck);
        vec3 albedo = mix(soil, needles, wood*.9);
        float snow = smoothstep(.3,.8, surf.y + (mottle-.5)*.5) * smoothstep(.0,.3,surf.y);
${pick(`        albedo = mix(albedo, vec3(.66,.7,.76), snow*(1.-.75*wood));
        // Rough ground and scrub shade part of every slope.
        vec3 col = panoLit(albedo, n, .85*surf.z);
        // Follow aerial.ts: thin air, scattering dimmer light than the horizon.
        return mix(col, air, 1.-exp(-dist/5500.));`, `        albedo = mix(albedo, vec3(.78,.82,.88), snow*(1.-.75*wood));
        vec3 col = panoLit(albedo, n, surf.z);
        return mix(col, air, 1.-exp(-dist/2600.));`)}
      }
      void main() {
        float az = st.x*6.2831853, e = panoLow + st.y*panoSpan;
        vec3 d = vec3(cos(e)*cos(az), sin(e), cos(e)*sin(az));
        float phase = max(0.,dot(sun,d));
        float up = max(0.,d.y);
        vec3 air = horizonLight(d);
        vec3 zenith = mix(vec3(.083,.17,.35),vec3(.045,.195,.49),daylight);
        zenith *= (1.-.36*up)*(1.+.38*phase*phase);
        zenith = mix(vec3(.0018,.0042,.014),zenith,skyLight);
        vec3 col = mix(zenith,air,exp(-8.6*up));
        float dawn = (1.-smoothstep(.1,.34,sun.y)) * exp(-up*9.);
        col += skyLight * dawn * vec3(.53,.2,.035) * smoothstep(-.16,.72,dot(sun,d));
${revisedLighting ? `        // Match the scattering sky drawn by the dome in lighting.ts.
        float physical = ${fittedDaylight ? "skyGain.w" : "physicalSky()"};
${spectralAtmosphere ? `        col = mix(clearSky(d), air, exp(-mix(12.,60.,skyGain.z)*up)*(1.-skyGain.z));` : `        if (physical > 0.) col = mix(col, mix(clearSky(d), air, exp(-${fittedDaylight ? "mix(12.,40.,skyGain.z)" : "12."}*up)), physical);`}
` : ""}        float moonPhase = max(0., .5-.5*dot(sun,moon));
        vec4 cloud = cloudsAt(d,sun.y < ${fittedDaylight ? "-.14" : "-.095"} ? moon : sun);
        float moonGlow = moonPhase * smoothstep(.0,.32,moon.y)
            * (1.-smoothstep(-.18,-.095,sun.y)) * (.48+1.84*pow(max(0.,dot(d,moon)),8.));
${fittedDaylight ? `        vec3 behind = col;
        col = col*(1.-cloud.r) + cloudLight(cloud,phase,0.);
        col = mix(col, behind, .5*cloudExtra.z*cloud.r);
` : `        col = col*(1.-cloud.r) + cloudLight(cloud,phase,moonGlow);
`}${spectralAtmosphere ? "        col += (1.-atmoGlow.w) *" : "        col +="} sunLight * vec3(1.,.75,.46) * ((.09+.20*cloud.b)*pow(phase,18.) * smoothstep(-.01,.065,d.y))${fittedDaylight ? "*skyGain.x" : ""};
        float aa = panoSpan/${height}.;
        vec4 farShape = textureLod(strip, vec2(st.x,.375), 0.);
        vec4 farSurf = textureLod(strip, vec2(st.x,.875), 0.);
        vec4 nearShape = textureLod(strip, vec2(st.x,.125), 0.);
        vec4 nearSurf = textureLod(strip, vec2(st.x,.625), 0.);
        float ragged = (panoNoise(vec2(st.x*400.,3.),400.)-.5);
${pick(`        vec3 haze = mix(mix(vec3(.004,.009,.021), vec3(.28,.37,.52), skyLight), air, .23);
${revisedLighting ? `        if (physical > 0.) haze = mix(haze, mix(${spectralAtmosphere ? "atmoHaze" : "clearSky"}(normalize(vec3(d.x, .10+.5*up, d.z)))*.85, air, .23), physical);
` : ""}        // Forest standing beyond the individual crowns, at its true height.
        float stand = farSurf.w*(.75+.5*ragged+.5*(panoNoise(vec2(st.x*160.,7.),160.)-.5));
        col = mix(col, land(farShape,farSurf,st.x,e,haze,160.), smoothstep(-aa,aa,farShape.x-e));
        float treeline = smoothstep(-aa,aa,farShape.x+stand-e)*smoothstep(.0,.004,stand);
        if (treeline > 0.) {
          float tuft = panoNoise(vec2(st.x*320., e*60.), 320.);
          vec3 facing = normalize(vec3(-d.x, .6, -d.z));
          vec3 leaves = panoLit(vec3(.045,.06,.034)*(.6+.8*tuft), facing, .7*farSurf.z);
          leaves = mix(leaves, haze, 1.-exp(-exp2(farShape.y)/5500.));
          col = mix(col, leaves, treeline*step(farShape.x-aa, e)*.92);
        }
        float nearTop = nearShape.x + .006*ragged;
        col = mix(col, land(nearShape,nearSurf,st.x,e,haze,64.), smoothstep(-aa,aa,nearTop-e));`, `        float farTop = farShape.x + farSurf.x*(.012+.012*ragged);
        col = mix(col, land(farShape,farSurf,st.x,e,air,160.), smoothstep(-aa,aa,farTop-e));
        float nearTop = nearShape.x + .006*ragged;
        col = mix(col, land(nearShape,nearSurf,st.x,e,air,64.), smoothstep(-aa,aa,nearTop-e));`)}
        gl_FragColor = vec4(col,1.);
      }`,
  }));
  backdrop.frustumCulled = false;
  backdrop.renderOrder = 0;

  // One camera-facing card per surveyed pine, drawn back to front.
  const card = new THREE.InstancedBufferGeometry();
  card.setAttribute("position", new THREE.Float32BufferAttribute([-1, 0, 0, 1, 0, 0, 1, 1, 0, -1, 1, 0], 3));
  card.setIndex([0, 1, 2, 0, 2, 3]);
  const place = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 2 * 4), 4);
  const form = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 2 * 4), 4);
  const face = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 2 * 4), 4);
  for (const a of [place, form, face]) a.setUsage(THREE.DynamicDrawUsage);
  card.setAttribute("place", place);
  card.setAttribute("form", form);
  card.setAttribute("face", face);
  const grove = new THREE.Mesh(card, new THREE.ShaderMaterial({
    uniforms: shared, transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      ${mapping}
      attribute vec4 place, form, face;
      varying vec2 local;
      varying vec4 vForm, vFace;
      varying float vDist;
      void main() {
        // place: azimuth, distance, base height, tree height
        float dist = place.y;
        float y = place.z + position.y*place.w;
        float az = place.x + atan(position.x*form.x*1.15, dist);
        float e = atan(y, dist);
        local = vec2(position.x*1.15, position.y);
        vForm = form; vFace = face; vDist = dist;
        gl_Position = vec4(az/3.14159265-1., 2.*(e-panoLow)/panoSpan-1., 0., 1.);
      }`,
    fragmentShader: /* glsl */ `
      ${grain}${lighting}${horizon}
      varying vec2 local;
      varying vec4 vForm, vFace;
      varying float vDist;
      void main() {
        // form: radius, height, seed, opacity. face: toward-car xz, visible sun, snow
        float r = vForm.x, h = vForm.y, seed = vForm.z;
        float x = local.x*r, y = local.y*h;
        float aa = vDist*${(turn / width).toFixed(5)};
        float start = mix(${pick(".16,.38", ".22,.45")},fract(seed*7.13));
        float t = (local.y-start)/(1.-start);
        float side = local.x < 0. ? 0. : 17.;
        float tier = y/(.9+.5*fract(seed*3.7)) + seed*31. + side;
        float bough = panoNoise(vec2(tier*.9, seed*50.+side), 4096.);
        float tuft = panoNoise(vec2(x*1.7+seed*90., y*2.1), 4096.);
${pick(`        // Mature ponderosas keep a broad, rounded crown (forest-model.ts).
        float profile = pow(clamp(1.-t,0.,1.),.4)*smoothstep(-.04,.14,t);
        float reach = r*profile*(.62+.5*bough)*(.88+.24*tuft);`, `        float profile = pow(clamp(1.-t,0.,1.),.62)*smoothstep(-.04,.16,t);
        float reach = r*profile*(.55+.6*bough)*(.85+.3*tuft);`)}
        float crown = t > -.05 ? 1.-smoothstep(reach-aa, reach+aa, abs(x)) : 0.;
        crown *= step(.001,reach)*mix(1., smoothstep(.12,.4,tuft+ .5*(1.-abs(x)/max(reach,.01))), .8);
        float stem = max(.08, r*.075)*(1.-.6*local.y);
        float trunk = (1.-smoothstep(stem-aa*.5, stem+aa*.5, abs(x)))*min(1.,stem*2./aa)*step(local.y,.8);
        vec3 toward = vec3(vFace.x,0.,vFace.y);
        vec3 across = vec3(vFace.y,0.,-vFace.x);
        float s = clamp(x/max(reach,.2),-1.,1.);
        vec3 n = normalize(across*s*.9 + toward*(1.1-abs(s)) + vec3(0.,.35+.5*(fract(tier)-.5),0.));
        vec3 needles = vec3(.05,.068,.038)*(.65+.7*tuft)*mix(.6,1.,smoothstep(0.,.7,t));
        needles = mix(needles, vec3(.7,.74,.8), vFace.w*smoothstep(.5,.9,tuft+fract(tier)*.3));
        vec3 leaf = panoLit(needles, n, vFace.z);
        // Backlit needles glow faintly at the rim.
        leaf += beamColor*vec3(.02,.024,.008)*max(0.,-dot(toward,beamDir))*vFace.z*.3183;
        vec3 bark = panoLit(vec3(.16,.10,.065), normalize(toward+across*clamp(x/stem,-1.,1.)), vFace.z*.6);
        float alpha = max(crown,trunk);
        vec3 col = mix(bark, leaf, crown);
        col = mix(col, horizonLight(-toward), 1.-exp(-vDist/2600.));
        gl_FragColor = vec4(col, alpha*vForm.w);
      }`,
  }));
  grove.frustumCulled = false;
  grove.renderOrder = 1;
  const stage = new THREE.Scene();
  stage.add(backdrop, grove);
  const lens = new THREE.PerspectiveCamera();
  // These two reflection shaders only depend on this private stage.
  // Queue them during assembly, well before the first sky bake draws.
  if (mobile && renderer.extensions.has("KHR_parallel_shader_compile")) {
    const previous = renderer.getRenderTarget();
    try {
      renderer.setRenderTarget(target);
      renderer.compile(stage, lens);
    } finally {
      renderer.setRenderTarget(previous);
    }
  }

  let canopy: { data: ArrayLike<number>; w: number; h: number; b: THREE.Vector4 } | undefined;
  let disposed = false;
  canopyShadow(world).then(map => {
    if (disposed) return;
    const { data, width: w, height: h } = map.image;
    if (data) canopy = { data, w, h, b: map.userData.bounds };
    sampled.setScalar(Infinity);
  }, () => {});
  function woods(x: number, z: number) {
    if (!canopy) return 0;
    const { data, w, h, b } = canopy;
    const i = Math.floor((x - b.x) * w / b.z), j = Math.floor((z - b.y) * h / b.w);
    if (i < 0 || j < 0 || i >= w || j >= h) return 0;
    return clamp((1 - data[2 * (j * w + i) + 1] / 255) * 2.2, 0, 1);
  }

  const eye = new THREE.Vector3(Infinity, 0, 0);
  const sampled = new THREE.Vector3(Infinity, 0, 0);
  const baked = new THREE.Vector3(Infinity, 0, 0);
  const bakedSun = new THREE.Vector3();
  let bakedBeam = -1, bakedWind = NaN;
  let ground: Ground | undefined;
  const near = [5, 8, 12, 18, 27, 40];
  const far = mobile ? [60, 100, 170, 300, 550, 1000] : [60, 90, 140, 220, 350, 600, 1100];
  const standSteps = mobile ? [75, 120, 200, 350] : [110, 150, 210, 300, 450, 700];
  const dirs = Array.from({ length: columns }, (_, i) => {
    const a = (i + .5) / columns * turn;
    return [Math.cos(a), Math.sin(a)];
  });

  function ridgeLight(x: number, y: number, z: number) {
    if (beamDir.y <= 0) return 0;
    let v = 1;
    for (const r of [30, 80, 200, 500, 1200]) {
      const gap = y + r * beamDir.y - world.height(x + beamDir.x * r, z + beamDir.z * r);
      const spread = 2 + .02 * r;
      v = Math.min(v, smoothstep(gap, -spread, spread));
      if (v <= 0) break;
    }
    return v;
  }

  function layer(i: number, row: number, steps: number[], open: number) {
    const [dx, dz] = dirs[i];
    let top = -1e9, at = steps[0];
    for (const r of steps) {
      const e = (world.height(eye.x + dx * r, eye.z + dz * r) - eye.y) / r;
      if (e > top) { top = e; at = r; }
    }
    top = Math.atan(top);
    // Shade the visible face a little below the crest.
    const r = at * .85, x = eye.x + dx * r, z = eye.z + dz * r;
    const k = Math.max(3, r * .12);
    const y = world.height(x, z);
    const nx = clamp((world.height(x - k, z) - world.height(x + k, z)) / (2 * k), -2, 2);
    const nz = clamp((world.height(x, z - k) - world.height(x, z + k)) / (2 * k), -2, 2);
    const wood = row === 0 ? woods(x, z) * .5
      : (woods(x, z) + woods(x + dx * k - dz * k, z + dz * k + dx * k) + woods(x + dz * k, z - dx * k)) / 3;
    const snow = smoothstep(snowCover(world, x, y, z), .45, .9);
    let stand = 0;
    if (finished && row === 1) {
      // The highest treetops along this bearing, beyond the drawn crowns.
      let crest = top;
      for (const s of standSteps) {
        const sx = eye.x + dx * s, sz = eye.z + dz * s, w = s * .04;
        const cover = (woods(sx, sz) + woods(sx - dz * w, sz + dx * w) + woods(sx + dz * w, sz - dx * w)) / 3;
        if (cover < .08) continue;
        crest = Math.max(crest, Math.atan((world.height(sx, sz) + 13 * smoothstep(cover, .08, .6) - eye.y) / s));
      }
      stand = crest - top;
    }
    put(i, row, top, Math.log2(at), nx, nz);
    put(i, row + 2, wood, snow, row === 0 ? open : .35 + .65 * open, stand);
  }

  const trees: Tree[] = [];
  let count = 0;
  function visit(x: number, y: number, z: number, r: number) {
    const d = Math.hypot(x, z);
    if (d > reach || d < 1.5) return;
    const wx = eye.x + x, wz = eye.z + z;
    const root = world.height(wx, wz);
    const h = y + eye.y - root;
    if (h < 1) return;
    const tree = trees[count] ??= { x: 0, y: 0, z: 0, r: 0, h: 0, d: 0, seed: 0, snow: 0 };
    count++;
    tree.x = wx; tree.y = root; tree.z = wz; tree.r = r; tree.h = h; tree.d = d;
    tree.seed = Math.abs(Math.sin(wx * 12.9898 + wz * 78.233) * 437.585) % 1;
  }
  const order: Tree[] = [];
  let sunOpen = 1, ridgeOpen = 1;
  const softSun = poppingActive(world);

  let cursor = 0, owed = 0;
  function gather() {
    sampled.copy(eye);
    ridgeOpen = ridgeLight(eye.x, eye.y, eye.z);
    count = 0;
    world.collisions.crowns(eye, reach, visit);
    order.length = 0;
    for (let i = 0; i < count; i++) order.push(trees[i]);
    order.sort((a, b) => a.d - b.d);
    if (order.length > capacity) order.length = capacity;
    for (const t of order) t.snow = clamp(snowCover(world, t.x, t.y, t.z) - .4, 0, 1) * .8;
  }
  function survey(budget: number) {
    for (let k = 0; k < budget; k++) {
      layer(cursor, 0, near, ridgeOpen);
      layer(cursor, 1, far, ridgeOpen);
      cursor = (cursor + 1) % columns;
    }
    owed = Math.max(0, owed - budget);
    upload();
  }

  function plant() {
    let n = 0;
    sunOpen = ridgeOpen;
    const flat = Math.hypot(beamDir.x, beamDir.z) || 1;
    for (let i = order.length - 1; i >= 0; i--) {
      const t = order[i];
      const x = t.x - eye.x, base = t.y - eye.y, z = t.z - eye.z, d = Math.hypot(x, z);
      if (d < 1.5 || d > reach) continue;
      // Does this crown stand between the car and the sun?
      const along = (x * beamDir.x + z * beamDir.z) / flat;
      if (along > 0 && d <= range) {
        const off = Math.abs(x * beamDir.z - z * beamDir.x) / flat;
        const y = along / flat * beamDir.y - base;
        if (softSun) sunOpen *= 1 - .85 * crownBlocks(along, y, off, d, t.r, t.h, range);
        else if (y > t.h * .25 && y < t.h) sunOpen *= 1 - .85 * (1 - smoothstep(off, t.r * .4, t.r * 1.1));
      }
      let az = Math.atan2(z, x);
      if (az < 0) az += turn;
      // Needle sprays reach past the surveyed crown.
      const r = finished ? t.r * 1.1 + .3 : t.r;
      const half = Math.atan(r * 1.15 / d);
      const fade = 1 - smoothstep(d, reach * (finished ? .8 : .7), reach * .95);
      const wrap = az < half ? turn : az > turn - half ? -turn : 0;
      for (let c = 0; c < (wrap ? 2 : 1); c++) {
        place.setXYZW(n, az + c * wrap, d, base, t.h);
        form.setXYZW(n, r, t.h, t.seed, fade);
        face.setXYZW(n, -x / d, -z / d, .25 + .75 * ridgeOpen, t.snow);
        n++;
      }
    }
    card.instanceCount = n;
    place.needsUpdate = form.needsUpdate = face.needsUpdate = true;
  }

  const uniforms = {
    carShade: base.uniforms.carShade, drivingSeat: base.uniforms.drivingSeat, skyLight: lights.skyLight,
    carPano: { value: target.texture },
    carLane: { value: new THREE.Vector4(0, 0, 1, 0) },
    carGround: { value: new THREE.Vector4() },
    carBeam: shared.beamColor,
    carBeamDir: { value: new THREE.Vector3(0, 1, 0) },
    carFill: { value: new THREE.Vector3() },
    carSun: { value: new THREE.Vector2(1, width / turn) },
  };
  const inverse = new THREE.Matrix3();
  const shaded = new THREE.Vector3(Infinity, 0, 0);

  function lane() {
    const m = frame.elements;
    const road = world.nearest(m[12], m[14]);
    const hit = ground?.(m[12], m[14]);
    const g = uniforms.carGround.value;
    g.set(0, hit?.snow ?? 0, smoothstep(snowCover(world, m[12], m[13], m[14]), .45, .9), world.wetness?.value ?? 0);
    if (!road) return;
    const here = world.sample(road.s), ahead = world.sample(road.s + 10), behind = world.sample(road.s - 10);
    // Right of travel is (-dz, dx). Express it in car coordinates.
    const rx = -here.dz, rz = here.dx;
    const gx = rx * m[0] + rz * m[2], gz = rx * m[8] + rz * m[10];
    const len = Math.hypot(gx, gz) || 1;
    // Curvature: how the centreline bends toward +lateral over 20 m.
    const bend = (ahead.dx - behind.dx) * rx + (ahead.dz - behind.dz) * rz;
    uniforms.carLane.value.set(road.lateral, gx / len, gz / len, -.5 * bend / 20);
    g.x = 1 - (hit?.gravel ?? 0);
    if (hit && hit.onRoad === false && hit.surface !== "asphalt" && road.distance < 3) g.x = 0;
  }

  const surveySun = new THREE.Vector3();
  const posed = new THREE.Matrix4();
  function pose() {
    inverse.setFromMatrix4(frame).transpose();
    uniforms.carBeamDir.value.copy(world.sunDirection).applyMatrix3(inverse).normalize();
    if (!posed.equals(frame)) {
      posed.copy(frame);
      lane();
    }
  }

  return {
    uniforms,
    fragment: lookup,
    update(x: number, y: number, z: number, surface?: Ground) {
      // The diffuse skyline term changes slowly; refresh it every metre.
      if (shaded.distanceToSquared(eye.set(x, y + eyeHeight, z)) > 1 || !Number.isFinite(shaded.x)) {
        shaded.copy(eye);
        base.update(x, y, z);
      }
      ground = surface;
    },
    // Runs after the lighting layer so a cut bakes the current sky.
    bake(cut = false) {
      if (!Number.isFinite(eye.x)) return;
      const { direct, skyLight, weather } = lights;
      const beam = direct.intensity;
      const wind = weather.uniforms.cloudWind.value.x;
      const moved = sampled.distanceToSquared(eye);
      const turned = bakedSun.distanceToSquared(surveySun);
      const travelled = baked.distanceToSquared(eye);
      const jump = !(moved < 100) || turned > 4e-4 || (cut && (moved > .01 || turned > 1e-6));
      const resurvey = jump || moved > 9;
      const relit = bakedSun.distanceToSquared(world.sunDirection) > 1e-6 ||
        Math.abs(beam - bakedBeam) > .05 || !(Math.abs(wind - bakedWind) < 5e-4);
      pose();
      if (!resurvey && !owed && !relit && travelled < (mobile ? .36 : .16)) return;
      beamDir.copy(world.sunDirection);
      shared.beamColor.value.set(direct.color.r, direct.color.g, direct.color.b).multiplyScalar(beam);
      const sky = skyLight.value;
      shared.ambientSky.value.set(.75, .95, 1.35).multiplyScalar(sky).addScalar(.06);
      shared.ambientGround.value.set(.5, .42, .34).multiplyScalar(sky).addScalar(.03);
      if (resurvey) {
        gather();
        surveySun.copy(world.sunDirection);
        owed = columns;
      }
      // Spread a rolling survey over several frames.
      if (owed) survey(jump ? columns : columns / 8);
      plant();
      uniforms.carFill.value.copy(shared.ambientSky.value);
      uniforms.carSun.value.x = sunOpen;
      lane();
      lens.position.copy(eye);
      const previous = renderer.getRenderTarget();
      const clear = renderer.autoClear;
      renderer.autoClear = false;
      renderer.setRenderTarget(target);
      renderer.render(stage, lens);
      renderer.setRenderTarget(previous);
      renderer.autoClear = clear;
      baked.copy(eye);
      bakedSun.copy(world.sunDirection);
      bakedBeam = beam;
      bakedWind = wind;
    },
    dispose() {
      disposed = true;
      target.dispose();
      strip.dispose();
      card.dispose();
      grove.material.dispose();
      backdrop.geometry.dispose();
      backdrop.material.dispose();
    },
  };
}
