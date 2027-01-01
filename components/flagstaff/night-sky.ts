import * as THREE from "three";
import { pole, siderealRate } from "./astronomy";

// Night sky additions: the Milky Way in its true galactic frame, airglow,
// moonlit scattering and a shaded lunar disc.

// Galactic centre, l = 90 degrees and the north galactic pole in the
// local frame at midnight, from the same ephemeris as stars.bin.
const galacticCentre = new THREE.Vector3(.81389, -.55626, .16779).normalize();
const galacticPole = new THREE.Vector3(.54611, .83093, .10638).normalize();
const galacticSide = new THREE.Vector3().crossVectors(galacticPole, galacticCentre).normalize();

// The galactic band is baked once into a 1024x256 strip covering
// latitudes within 30 degrees, so drawing it costs one fetch.
const stripWidth = 1024, stripHeight = 256, reach = .5;

export function nightSky(renderer: THREE.WebGLRenderer, noise: THREE.Texture) {
  const frame = new THREE.Matrix3(), turn = new THREE.Matrix4(), basis = new THREE.Matrix4();
  const state = new THREE.Vector4();
  const strip = new THREE.WebGLRenderTarget(stripWidth, stripHeight, { depthBuffer: false });
  strip.texture.wrapS = THREE.RepeatWrapping;
  const material = new THREE.ShaderMaterial({
    uniforms: { cloudNoise: { value: noise } }, depthTest: false, depthWrite: false,
    vertexShader: "varying vec2 st; void main(){ st = uv; gl_Position = vec4(position.xy,0.,1.); }",
    fragmentShader: galaxyBake,
  });
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  quad.frustumCulled = false;
  const previous = renderer.getRenderTarget();
  renderer.setRenderTarget(strip);
  renderer.render(quad, new THREE.Camera());
  renderer.setRenderTarget(previous);
  quad.geometry.dispose(); material.dispose();
  return {
    uniforms: { galaxy: { value: frame }, nightState: { value: state }, galaxyMap: { value: strip.texture } },
    update(minutes: number, sun: THREE.Vector3, moon: THREE.Vector3) {
      // World to galactic: undo the sidereal rotation, then project.
      turn.makeRotationAxis(pole, -minutes * siderealRate);
      basis.set(galacticCentre.x, galacticCentre.y, galacticCentre.z, 0,
        galacticSide.x, galacticSide.y, galacticSide.z, 0,
        galacticPole.x, galacticPole.y, galacticPole.z, 0, 0, 0, 0, 1);
      frame.setFromMatrix4(basis.multiply(turn));
      const { smoothstep } = THREE.MathUtils;
      const lunar = (.5 - .5 * sun.dot(moon)) * smoothstep(moon.y, -.02, .3);
      // x: darkness, y: moonlight, z: share of the night background.
      state.set(1 - smoothstep(sun.y, -.26, -.12), lunar * (1 - smoothstep(sun.y, -.16, -.04)), 1 - smoothstep(sun.y, -.2, -.06), 0);
    },
    dispose() { strip.dispose(); },
  };
}

const noiseModel = /* glsl */ `
  float sq(float x) { return x*x; }
  // Smoothstep-filtered value noise from the 32^3 field, p in cells.
  float skyNoise(vec3 p) {
    vec3 i = floor(p), f = p-i;
    return textureLod(cloudNoise, (i + f*f*(3.-2.*f) + .5)/32., 0.).r;
  }
  float fbm(vec3 p) {
    float s = 0., a = .5;
    for (int i = 0; i < 5; i++) { s += a*skyNoise(p); p = p.yzx*2.03 + vec3(7.1,3.7,5.3); a *= .5; }
    return s/.97;
  }
`;

// Unresolved starlight of the galactic disc and bulge, cut by dust.
const galaxyBake = /* glsl */ `
  varying vec2 st;
  uniform highp sampler3D cloudNoise;
  ${noiseModel}
  void main() {
    float l = (st.x-.5)*6.2831853, b = (st.y*2.-1.)*${reach.toFixed(2)};
    vec2 ring = vec2(cos(l), sin(l));
    float inner = exp(-l*l/1.4);
    vec3 q = vec3(ring*5., b*9.);
    float warp = fbm(q*.6+3.);
    float clouds = fbm(q + (warp-.5)*2.5);
    float fine = fbm(q*4.+11.);
    float width = .11 + .08*inner;
    float off = b + .08*(warp-.5);
    float disc = exp(-sq(off/(width*1.3)))*(.55 + 1.1*inner);
    // Cygnus and Carina star clouds.
    disc *= 1. + .45*exp(-sq((l-1.35)/.25)) + .35*exp(-sq((l+1.3)/.3));
    float bulge = exp(-(l*l)/.1 - (b*b)/.02)*1.3;
    float glow = (disc + bulge)*(.45 + 1.1*smoothstep(.32,.7,clouds))*(.8+.4*fine);
    // The Great Rift runs just north of the plane from the centre to Cygnus.
    float lane = b - .03 - .02*sin(l*3.) + .06*(clouds-.5);
    float rift = exp(-sq(lane/.035))*smoothstep(-.6,-.1,l)*(1.-smoothstep(1.2,1.7,l));
    float dust = smoothstep(.45,.7,fbm(vec3(ring*8.,b*22.)+5.))*exp(-sq(b/.09));
    float tau = 1.3*rift*(.4+warp) + .9*dust;
    vec3 through = exp(-tau*vec3(.8,1.,1.25));
    vec3 tint = mix(vec3(.78,.86,1.), vec3(1.,.88,.74), clamp(inner*.8+bulge*.3,0.,1.));
    vec3 col = tint*glow*through*(1.-smoothstep(.3,.5,abs(b)));
    gl_FragColor = vec4(sqrt(col/4.), 1.);
  }
`;

// Expects sun, moon, cloudNoise and hg().
export const nightSkyModel = /* glsl */ `
  uniform mat3 galaxy;
  uniform vec4 nightState;
  uniform sampler2D galaxyMap;
  ${noiseModel}
  vec3 milkyWay(vec3 d) {
    vec3 g = galaxy*d;
    if (abs(g.z) >= ${reach.toFixed(2)}) return vec3(0.);
    vec2 uv = vec2(atan(g.y, g.x)/6.2831853+.5, g.z/${(2 * reach).toFixed(2)}+.5);
    vec3 c = textureLod(galaxyMap, uv, 0.).rgb;
    return 4.*c*c;
  }

  // Background of a moonless sky plus the light the moon scatters.
  vec3 nightGlow(vec3 d) {
    float up = max(d.y, 0.);
    float airmass = 1./(up + .12);
    // Faint green airglow brightens toward the horizon (van Rhijn).
    vec3 col = vec3(.0005,.0009,.0007)*min(airmass,5.)*.3*nightState.x;
    float mu = dot(d, moon);
    // Rayleigh and aerosol scattering of moonlight.
    float scatter = .75*(1.+mu*mu)*.6 + .06*hg(mu,.76);
    col += vec3(.0016,.0031,.0068)*nightState.y*scatter*(.6+.25*min(airmass,5.));
    vec3 extinction = exp(-vec3(.10,.16,.28)*min(airmass,8.));
    col += milkyWay(d)*.014*extinction*nightState.x*(1.-.75*nightState.y);
    return col;
  }

  // Approximate lunar maria as soft basins (x right on the disc, y north).
  float basin(vec2 p, vec2 c, vec2 r) { vec2 q = (p-c)/r; return exp(-dot(q,q)*1.6); }
  float lunarAlbedo(vec2 p) {
    vec2 w = p + .22*(vec2(fbm(vec3(p*2.5,3.)), fbm(vec3(p*2.5,17.)))-.5);
    float mare = basin(w,vec2(-.30,.52),vec2(.30,.24))   // Imbrium
      + basin(w,vec2(.27,.45),vec2(.17,.17))             // Serenitatis
      + basin(w,vec2(.45,.15),vec2(.22,.18))             // Tranquillitatis
      + basin(w,vec2(.80,.30),vec2(.11,.13))             // Crisium
      + basin(w,vec2(.70,-.12),vec2(.12,.18))            // Fecunditatis
      + basin(w,vec2(.52,-.27),vec2(.09,.09))            // Nectaris
      + basin(w,vec2(-.62,.15),vec2(.25,.42))*1.1        // Procellarum
      + basin(w,vec2(-.25,-.35),vec2(.18,.15))           // Nubium
      + basin(w,vec2(-.58,-.40),vec2(.10,.10))           // Humorum
      + basin(w,vec2(.0,.82),vec2(.40,.07))*.7;          // Frigoris
    float grain = fbm(vec3(p*5.,9.));
    float tycho = basin(p,vec2(-.15,-.68),vec2(.05));
    return mix(1., .5, smoothstep(.15,.8,mare))*(.8+.4*grain) + .3*tycho;
  }

  // Radiance of the lunar disc. Lommel-Seeliger reflectance keeps the
  // full disc evenly bright to the limb, as regolith does.
  vec3 lunarDisc(vec3 d, float r, float pixel, vec3 offset) {
    if (r > 1.5) return vec3(0.);
    float edge = 1.-smoothstep(1.-pixel,1.+pixel,r);
    vec3 north = normalize(vec3(${pole.x.toFixed(5)},${pole.y.toFixed(5)},${pole.z.toFixed(5)}) - moon*dot(moon,vec3(${pole.x.toFixed(5)},${pole.y.toFixed(5)},${pole.z.toFixed(5)})));
    vec3 east = cross(moon, north);
    vec2 p = vec2(dot(offset,east), dot(offset,north));
    float rr = min(dot(p,p), .999);
    float mu = sqrt(1.-rr);
    vec3 n = normalize(east*p.x + north*p.y - moon*mu);
    float mu0 = dot(n, sun);
    float rough = (skyNoise(vec3(p*9.,21.))-.5)*.1;
    float lit = max(mu0+rough, 0.);
    float ls = 2.*lit/(lit+mu+.05);
    float albedo = lunarAlbedo(p);
    float phase = .5-.5*dot(sun,moon);
    // Earthshine lights the dark limb, strongest at crescent phases.
    float earth = .012*(1.-phase)*(1.-phase)+.002;
    vec3 tint = mix(vec3(1.,.72,.45), vec3(1.,.95,.88), smoothstep(.0,.35,moon.y));
    return tint*albedo*(ls + earth)*edge;
  }
`;

// Stars fainter than the catalogue, generated once from a fixed seed.
// Counts grow with magnitude as in real star counts and crowd toward
// the galactic plane.
export function faintStars(count: number) {
  let seed = 0x5eed;
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const directions = new Float32Array(3 * count), photometry = new Float32Array(2 * count);
  const v = new THREE.Vector3();
  for (let i = 0; i < count;) {
    const b = 2 * random() - 1, l = 2 * Math.PI * random() - Math.PI;
    const inner = Math.exp(-l * l / 2);
    const density = .4 + (.6 + .5 * inner) * Math.exp(-Math.abs(b) / (.18 + .08 * inner));
    if (random() * 1.6 > density) continue;
    const c = Math.sqrt(1 - b * b);
    v.set(0, 0, 0).addScaledVector(galacticCentre, c * Math.cos(l))
      .addScaledVector(galacticSide, c * Math.sin(l)).addScaledVector(galacticPole, b);
    v.toArray(directions, 3 * i);
    // Inverse CDF of N(<m) ~ 10^(0.4 m) between 5.6 and 7.6.
    const lo = 10 ** (.4 * 5.6), hi = 10 ** (.4 * 7.6);
    photometry[2 * i] = Math.log10(lo + (hi - lo) * random()) / .4;
    photometry[2 * i + 1] = .1 + 1.3 * random() ** 1.2;
    i++;
  }
  return { directions, photometry };
}

export const starVertex = /* glsl */ `
  attribute vec2 star;
  uniform vec3 moon;
  uniform float strength, scale, clock, limit;
  varying vec3 intensity;
  varying vec2 spread;
  void main() {
    vec3 dir = mat3(modelMatrix) * position;
    gl_Position = (projectionMatrix * vec4(mat3(viewMatrix)*dir, 1.)).xyww;
    intensity = vec3(0.); spread = vec2(1., 0.); gl_PointSize = 0.;
    if (dir.y <= .01) { gl_Position = vec4(2., 2., 2., 1.); return; }
    // Kasten-Young airmass and wavelength-dependent extinction.
    float zen = degrees(acos(min(dir.y, 1.)));
    float X = min(1./(dir.y + .50572*pow(96.07995-zen, -1.6364)), 12.);
    vec3 through = exp(-vec3(.10,.16,.27)*(X-1.));
    float m = star.x + .17*(X-1.);
    // Twilight and moonlight raise the faintest visible magnitude.
    float seen = 1.-smoothstep(limit-1.2, limit+.3, m);
    float fade = seen*strength*smoothstep(.01,.12,dir.y)*smoothstep(.0046,.02,length(dir-moon));
    if (fade <= 0.) { gl_Position = vec4(2., 2., 2., 1.); return; }
    fade *= cloudsAt(dir, vec3(0.)).b;
    // Pogson's law, compressed as the eye perceives it.
    float flux = pow(10., -.4*.62*(star.x-2.));
    // Colour from B-V through Ballesteros' temperature.
    float bv = clamp(star.y, -.3, 1.8);
    float T = 4600.*(1./(.92*bv+1.7) + 1./(.92*bv+.62));
    vec3 tint = mix(vec3(1.,.62,.36), vec3(1.,.86,.72), smoothstep(3000.,5000.,T));
    tint = mix(tint, vec3(1.,.97,.95), smoothstep(5000.,6500.,T));
    tint = mix(tint, vec3(.68,.80,1.), smoothstep(6500.,14000.,T));
    // Rods carry faint stars, so they lose colour.
    tint = mix(vec3(.92,.96,1.), tint, smoothstep(5.5,1.5,star.x)*.85+.1);
    // Scintillation grows with airmass (Young's scaling).
    float h = fract(sin(dot(position, vec3(12.9898,78.233,37.719)))*43758.5453);
    float tw = sin(clock*(9.+7.*h)+h*40.)*.6 + sin(clock*(17.+5.*h)+h*90.)*.4;
    float amp = min(.35, .05*pow(X, 1.5))*smoothstep(6.,2.,star.x);
    float energy = .85*flux*(1.+amp*tw);
    intensity = tint*through*fade*energy;
    // Bright stars spread into a wider glare halo.
    float halo = smoothstep(.4, 3., flux);
    float size = 4. + 14.*halo;
    spread = vec2(size, halo);
    gl_PointSize = scale*size;
  }`;

export const starFragment = /* glsl */ `
  varying vec3 intensity;
  varying vec2 spread;
  void main() {
    vec2 q = (gl_PointCoord-.5)*spread.x;
    float r2 = dot(q,q);
    float core = exp(-r2/.75);
    float glare = spread.y*.05/(1.+r2*.35)*(1.-smoothstep(.5,1.,2.*sqrt(r2)/spread.x));
    gl_FragColor = vec4(intensity*(core+glare), 1.);
  }`;
