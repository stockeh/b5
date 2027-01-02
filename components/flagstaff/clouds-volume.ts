import * as THREE from "three";
import { compact } from "./assets";
import { sceneryClouds } from "./r5/scenery-clouds";
import { fittedDaylight, spectralAtmosphere } from "./lighting-switch";
import { ambientAt, atmosphereShare, morningLift } from "./atmosphere-model";
import { secondRound } from "./round-switch";
import { earthRadius, sunTransmittance, transmittanceLookup, transmittanceTable } from "./clouds-air";
import { bakeCloudNoise, fullscreen } from "./clouds-noise";
import type { World } from "./world";
import { r5Active } from "./r5/optimize-switch";
import { cloudDue } from "./r5/optimize-clouds";

// Volumetric clouds ray-marched through a curved shell and cached in a
// hemispherical panorama. The sky dome, the stars and the car
// reflections all read that one texture through cloudsAt/cloudLight.
//
// `?clouds=0`, `?gfx=1` or `?gfx=0` restore the earlier lit layer.
// Phones keep the earlier layer too.
export const volumetricClouds = fittedDaylight && typeof location !== "undefined" && typeof matchMedia !== "undefined" && (() => {
  const query = new URLSearchParams(location.search);
  return query.get("clouds") !== "0" && secondRound(query) && !matchMedia(compact).matches;
})();

const { smoothstep, lerp, clamp } = THREE.MathUtils;

// Balance of the clouds against the spectral sky: key and fill after
// sunrise, chroma of the low beam and its evening gain, how far the
// terminator is held open, the twilight glow and the share of the
// spectral ambient colour in the fill.
// Around sunset `twilight` sets the level of the beam (making up for
// the deeper shading), `pale` how far its colour is eased, `away` how
// much of it reaches cloud opposite the sun and `shade` the fill.
// `thin` is the coverage given up in twilight.
const cloudTune = { morning: .75, morningFill: .6, chroma: 1.15, golden: .45, hold: .022, glow: .9, ambient: .6,
  twilight: 1.5, pale: .22, away: .5, shade: 1.05, thin: .055 };
const luma = (r: number, g: number, b: number) => .2126 * r + .7152 * g + .0722 * b;

// A fair mid-March day over Flagstaff Road. Heights are kilometres above
// sea level; the road runs from 1.73 to 2.39 km and x points east.
//
// Cumulus bases follow the afternoon lifted condensation level and the
// ceilings reported at KDEN, KBJC and KBDU (4.1 to 4.7 km). With little
// instability in March the clouds stay shallow, under a kilometre deep.
const cumulusDepth = .75;
// Wavelength of the lee waves that organise cloud downwind of the Divide.
const waveLength = 12;
// Cirrus lies below the March tropopause near 10.3 km.
const cirrusHeight = 9;
// The Continental Divide runs north-south about 31 km west of the origin.
const divide = -31;
const weatherTile = 40, shapeTile = 2, detailTile = .625, cirrusTile = 64;
// Panorama size and vertical mapping. More rows go to the band drivers see.
const panoWidth = 4096, panoHeight = 1024;
const lowest = -.01;
// Frames over which one progressive bake is spread, then faded in.
const frames = 64, fadeFrames = 32;
const shadeSize = 128;

const f = (x: number) => x.toFixed(5);

const mapping = /* glsl */ `
  // v = e^.8 spreads texels toward the horizon.
  vec2 cloudDomeUV(vec3 d) {
    float e = asin(clamp(d.y, -1., 1.));
    float v = pow(clamp((e - ${f(lowest)})/(1.5707963 - ${f(lowest)}), 0., 1.), .8);
    return vec2(atan(d.z, d.x == 0. ? 1e-6 : d.x)/6.2831853, v);
  }
`;

export const cloudFieldVolume = /* glsl */ `
  uniform highp sampler3D cloudNoise;
  uniform sampler2D cloudDomeA, cloudDomeB;
  // xyz: offset in km from the bake origin to the eye, less the drift.
  // A.w: height of the reprojection plane. B.w: cross-fade weight.
  uniform vec4 cloudShiftA, cloudShiftB;
  // Haze is already applied in the bake, so cloudExtra stays zero.
  vec3 cloudRadiance = vec3(0.);
  const vec4 cloudExtra = vec4(0.);
  float hg(float mu, float g) {
    float g2 = g*g;
    return (1.-g2)/pow(max(1.+g2-2.*g*mu, 1e-3), 1.5);
  }
  ${mapping}
  // Reproject onto the cloud base so motion between bakes stays smooth.
  vec4 cloudDomeAt(sampler2D dome, vec4 shift, vec3 d) {
    float h = shift.w;
    float t = h/max(d.y, .03);
    t = min(t, 60.);
    vec3 p = d*t + shift.xyz;
    p.y = max(p.y, ${f(lowest)}*t);
    return textureLod(dome, cloudDomeUV(normalize(p)), 0.);
  }
  // Coverage, radiance (green), transmission. cloudLight returns the
  // premultiplied colour of the latest cloudsAt call.
  vec4 cloudsAt(vec3 d, vec3 lightDir) {
    cloudRadiance = vec3(0.);
    if (d.y <= ${f(lowest)}) return vec4(0., 0., 1., 0.);
    vec4 c = cloudDomeAt(cloudDomeA, cloudShiftA, d);
    if (cloudShiftB.w > 0.) c = mix(c, cloudDomeAt(cloudDomeB, vec4(cloudShiftB.xyz, cloudShiftA.w), d), cloudShiftB.w);
    cloudRadiance = c.rgb;
    return vec4(c.a, c.g, 1. - c.a, 0.);
  }
`;

export const cloudLightVolume = /* glsl */ `
  vec3 cloudLight(vec4 cloud, float forward, float moonGlow) { return cloudRadiance; }
`;

const march = /* glsl */ `
  varying vec2 st;
  uniform highp sampler3D shapeMap, detailMap;
  uniform sampler2D weatherMap, cirrusMap;
  uniform vec3 eye, lightDir, beam, fill, bounce, glowTint, night;
  uniform vec4 drift;   // xy cumulus, zw cirrus
  uniform vec4 climate; // x coverage over the plains, y growth, z cirrus, w evolution
  uniform vec4 layer;   // x cloud base, y extra coverage over the Divide, z lee-wave banding, w flattening of remnants
  uniform vec4 sweep;   // x shoulder, y stretch along the sun, z stretch with height, w elevation bias
  uniform vec4 extra;   // x lunar, y low sun, z cirrus gain, w underlighting
  uniform vec4 look;    // x gain, y haze, z lit, w chroma
  uniform float dusk;   // 1 late in twilight
  uniform vec4 after;   // x afterglow share, y easing of colour, z beam left opposite the sun
  ${transmittanceLookup}
  const float R = ${f(earthRadius)};
  #define H0 layer.x
  const float DEPTH = ${f(cumulusDepth)};
  const float SIGMA = 80.;

  float remap(float v, float a, float b) { return clamp((v - a)/(b - a), 0., 1.); }
  float hg(float mu, float g) { float g2 = g*g; return (1.-g2)/pow(max(1.+g2-2.*g*mu, 1e-4), 1.5); }
  // Draine phase, as in Jendersie & d'Eon's fit to Mie scattering.
  float draine(float mu, float g, float a) { return hg(mu, g)*(1. + a*mu*mu)/(1. + a*(1. + 2.*g*g)/3.); }
  float droplets(float mu, float c) { return mix(hg(mu, .8*c), draine(mu, -.35*c, 6.*c), .35); }

  // Distance to a shell at altitude h from radius r with cosine mu.
  float shell(float r, float mu, float h) {
    float b = r*mu, c = (r - R - h)*(r + R + h);
    return -b + sqrt(max(b*b - c, 0.));
  }
  float altitude(vec3 p) { vec3 q = p - eye; return p.y + dot(q.xz, q.xz)/(2.*R); }

  // Coverage and top height at a ground position.
  vec2 cover(vec2 xz, float lod) {
    vec4 w = textureLod(weatherMap, (xz - drift.xy)/${f(weatherTile)}, lod);
    // Heated slopes and orographic lift build cumulus over the high
    // country first. They thin out downwind over the plains.
    float lift = smoothstep(14., ${f(divide + 3)}, xz.x);
    // Outside convective hours, residual cloud gathers in bands over
    // the crests of standing lee waves east of the Divide.
    float crest = cos((xz.x - ${f(divide)} + 10.*(w.g - .5))*${f(2 * Math.PI / waveLength)});
    float lee = smoothstep(${f(divide - 8)}, ${f(divide + 12)}, xz.x)*(1. - smoothstep(25., 70., xz.x));
    float amount = climate.x + layer.y*lift + (w.g - .5)*.55 + layer.z*crest*lee;
    float c = remap(w.r, 1. - amount, 1.35 - amount);
    if (c <= 0.) return vec2(0., .1);
    // Only broad updrafts survive entrainment and build deeper cloud.
    float wide = remap(w.b, .92 - amount, 1.2 - amount);
    c *= smoothstep(.1, .5, wide);
    float top = mix(.6 - layer.w, 1., clamp(climate.y*(.55 + .45*lift + .8*(w.g - .5)), 0., 1.));
    return vec2(c, top*(.4 + .6*(.6*wide + .4*c)));
  }

  // Signed shape field: positive inside the cloud.
  float field(vec3 p, float h, vec2 cv, float lod, int fine) {
    if (cv.x <= 0. || h <= 0.) return -1.;
    float z = h/cv.y;
    if (z >= 1.25) return -1.;
    // Flat condensation base under a flattened crown, capped by stable air.
    float dome = sqrt(max(1. - z*z/1.5625, 0.));
    float body = cv.x*dome;
    // Westerly shear leans the tops downwind.
    vec3 q = vec3(p.x - drift.x - h*.3, h*DEPTH, p.z - drift.y);
    vec4 n = textureLod(shapeMap, q/${f(shapeTile)} + vec3(0., climate.w, 0.), lod);
    float s = n.r*.45 + n.g*.38 + n.b*.17;
    // Displacement is bounded so lobes stay attached to the core.
    float disp = (s - .5)*1.1;
    float d = (body - .3)*.9 + disp/(1. + 2.*abs(disp));
    d -= .3*(1. - smoothstep(0., .15, z)) + .35*(1. - smoothstep(0., .45, cv.x));
    if (d < -.25 || fine == 0) return d;
    float soft = clamp(lod*.35, 0., 1.);
    vec3 e3 = q/${f(detailTile)} + vec3(0., climate.w*4., 0.);
    vec4 m = textureLod(detailMap, e3*.5 + .71, max(lod - 2.5, 0.));
    vec4 e = textureLod(detailMap, e3, max(lod - 1.5, 0.));
    float crown = smoothstep(.05, .3, z);
    float lobes = mix((m.g - .5)*.7, m.r*.6 + m.b*.4 - .45, crown);
    float erode = mix((e.g - .5)*.6, e.r*.65 + e.b*.35 - .45, crown);
    d += (lobes*.3 + erode*.18)*(1. - .5*soft);
    if (fine > 1 && abs(d) < .2) {
      vec4 g = textureLod(detailMap, e3*2. + .37, max(lod - .5, 0.));
      d += ((g.r*.7 + g.b*.3) - .45)*.07*mix(.3, 1., crown)*(1. - soft);
    }
    return d;
  }
  float density(float d, float h, vec2 cv, float lod) {
    float z = h/cv.y;
    float edge = mix(10., 5., clamp(lod*.35, 0., 1.));
    // A crisp skin over a core that thickens with depth.
    float rho = .45*clamp(d*edge, 0., 1.) + .55*clamp(d*3., 0., 1.);
    return rho*mix(.55, 1., smoothstep(0., .5, z));
  }

  float lightDepth(vec3 p, float h, vec2 cv, float lod, float reach, out float far) {
    float tau = 0., s = .02, t = 0.;
    // Grazing light from below the horizon travels almost level through
    // the layer. A ray dropping out of the base would cut a hard band.
    vec3 L = lightDir.y < 0. ? normalize(vec3(lightDir.x, 0., lightDir.z)) : lightDir;
    for (int i = 0; i < 6; i++) {
      float m = t + .5*s;
      vec3 q = p + L*m;
      float hq = h + L.y*m/DEPTH;
      if (hq > 1.25 || hq < 0.) break;
      // The weather map is coarse next to the first few steps.
      if (i > 1) cv = cover(q.xz, lod);
      float rho = density(field(q, hq, cv, lod + max(float(i) - 1., 0.)*.7, i < 3 ? 1 : 0), hq, cv, lod);
      // Sparse far samples at low sun blend toward the broad coverage.
      if (i > 2) rho = mix(rho, .5*cv.x*(1. - smoothstep(.2*cv.y, 1.2*cv.y, hq)), .7*extra.y);
      tau += rho*s;
      t += s; s *= reach;
    }
    // Neighbouring banks cast long, soft shadows when the sun is low.
    far = 0.;
    if (extra.y > 0.) {
      for (int i = 0; i < 3; i++) {
        float m = t*(1.4 + 1.1*float(i));
        vec3 q = p + L*m;
        float hq = h + L.y*m/DEPTH;
        vec2 cv = cover(q.xz, lod + 3.);
        far += cv.x*smoothstep(-.6, .3, hq)*(1. - smoothstep(.1, cv.y*1.5 + .2, hq));
      }
      far *= extra.y*.9;
    }
    return tau*SIGMA;
  }

  // Map the physical beam into displayable colour: partial adaptation
  // toward white and a compressed range, as eyes and cameras apply.
  vec3 adapt(vec3 T) {
    float y = dot(T, vec3(.2126, .7152, .0722));
    if (y <= 1e-6) return vec3(0.);
    vec3 c = T/max(T.r, 1e-6);
    // Keep the ordering of the channels while lifting the floor, so
    // deep red stays red and higher, cleaner light stays golden.
    c = pow(c, vec3(look.w));
    c = vec3(1., .22 + .78*pow(c.g, 1.4), .08 + .92*pow(c.b, 1.15));
    c.b += .12*(1. - smoothstep(.22, .48, c.g));
    c /= dot(c, vec3(.2126, .7152, .0722));
    // Late twilight light is dimmer and reads less saturated.
    c = mix(c, vec3(1.), .04*extra.y + .16*dusk);
    c = mix(c, vec3(1.), after.y);
    return c*pow(y, mix(.5, .75, extra.y));
  }
  // Afterglow seen along a ray: 1 toward the sun, 0 opposite it.
  float sunward(vec3 d) {
    return .5 + .5*dot(normalize(d.xz + 1e-5), normalize(lightDir.xz + 1e-5));
  }
  // Light reaching cloud across the sky has crossed more of the layer
  // and the fringe of the Earth's shadow. It arrives dimmer and cooler.
  vec3 across(vec3 c, float side) {
    float y = dot(c, vec3(.2126, .7152, .0722));
    vec3 cool = mix(c, y*vec3(.95, .95, 1.2), .6*(1. - side));
    return mix(c, cool*mix(after.z, 1., smoothstep(0., .9, side)), after.x);
  }

  // Beam at a point. Near the terminator the gradient with height and
  // along the sun's bearing is stretched so the sweep reads on screen.
  vec4 beamAt(vec3 p, float alt) {
    vec2 o = (p.xz - eye.xz)*sweep.y;
    vec3 up = normalize(vec3(o.x, R + alt, o.y));
    float a = H0 + .4 + (alt - H0 - .4)*sweep.z;
    return beamAloft(clamp(a, 2.5, 13.), dot(up, lightDir) + sweep.w);
  }

  // Wrenninge octaves: each bounce loses energy, extinction and anisotropy.
  float scatter(float tau, float mu, vec4 ph) {
    float low = extra.y;
    float k = mix(1.5, mix(.95, .6, smoothstep(-.6, .6, mu)), low);
    return mix(ph.x, min(ph.x, 5.), low)*exp(-tau*k) + .6*ph.y*exp(-.3*tau*k) + .35*ph.z*exp(-.1*tau*k) + .15*ph.w*exp(-.035*tau*k);
  }

  void main() {
    float az = st.x*6.2831853;
    float e = ${f(lowest)} + pow(st.y, 1.25)*(1.5707963 - ${f(lowest)});
    vec3 d = vec3(cos(e)*cos(az), sin(e), cos(e)*sin(az));
    float r = R + eye.y;
    float mu = dot(d, lightDir);
    float t0 = shell(r, d.y, H0), t1 = min(shell(r, d.y, H0 + 1.25*DEPTH), t0 + 20.);
    float jitter = fract(52.982*fract(dot(gl_FragCoord.xy, vec2(.06711, .005838))));
    vec4 ph = vec4(min(droplets(mu, 1.), 12.), min(droplets(mu, .6), 5.), min(droplets(mu, .35), 2.5), droplets(mu, .15));
    float low = extra.y; // 1 near and below the horizon
    float side = sunward(d);
    float reach = mix(2.1, 2.3, low);

    vec3 L = vec3(0.);
    float T = 1., depth = 0., weight = 0., tau = -1., far = 0.;
    if (t0 < 100.) {
      float t = t0 + jitter*clamp(t0*.004, .015, .3);
      bool inside = false;
      int empty = 0, age = 0;
      for (int i = 0; i < 192; i++) {
        if (t > t1 || T < .03) break;
        vec3 p = eye + d*t;
        float alt = altitude(p);
        float h = (alt - H0)/DEPTH;
        float dt = clamp(t*.004, .012, .3);
        float lod = max(0., log2(t/5.));
        vec2 cv = cover(p.xz, lod);
        if (cv.x <= 0. || h > cv.y*1.25) { t += max(dt*5., .08); inside = false; tau = -1.; continue; }
        if (!inside) {
          if (field(p, h, cv, lod, 0) < -.25) { t += dt*2.5; continue; }
          inside = true; empty = 0;
          t = max(t0, t - dt*2.5);
          continue;
        }
        float rho = density(field(p, h, cv, lod, t < 14. ? 2 : 1), h, cv, lod);
        if (rho > .002) {
          empty = 0;
          float sigma = rho*SIGMA;
          float stepT = exp(-sigma*dt);
          vec4 air = beamAt(p, alt);
          float z = clamp(h/cv.y, 0., 1.);
          vec3 S = vec3(0.);
          if (look.z > 0.) {
            // Inside the body, and wherever little reaches the eye, reuse the last depth.
            if (tau < 0. || (T > .3 && (age++ & 1) == 0)) {
              tau = lightDepth(p, h, cv, lod, reach, far);
              tau += 45.*far;
            }
            float ms = scatter(tau, mu, ph);
            // Light diffused through the whole body lifts deep shadow at low sun.
            ms += low*(.07 + .1*dusk*(1. - z))*(.5 + .5*exp(-.012*tau))*(1. - .7*after.x);
            // Shadows cast by other clouds dim it only partly.
            ms *= mix(.6, .4, after.x) + mix(.4, .6, after.x)*exp(-far*2.);
            // Below the horizon the beam grazes in from beneath the base.
            ms *= mix(1., mix(1.6, .5, smoothstep(0., .9, z)), extra.w);
            // Front-lit twilight: relief carries the form.
            ms *= mix(1., .45 + .75*exp(-.05*tau), low*(1. - smoothstep(-.7, .3, mu)));
            if (after.x > 0.) {
              // Keep the range of the afterglow open so lobes read.
              float relief = .08 + 1.5*exp(-.07*tau) + .35*exp(-.015*tau);
              // Seen from below, the sunward flank and the thinner fringe
              // catch more light than the far side of the core.
              vec2 flank = cover(p.xz + normalize(lightDir.xz + 1e-5)*.35, lod + 1.5);
              float facing = clamp(.5 + 2.5*(cv.x - flank.x), 0., 1.);
              float lobe = textureLod(shapeMap, vec3(p.x - drift.x, h*DEPTH, p.z - drift.y)/${f(shapeTile)} + vec3(0., climate.w, .3), lod + 1.).g;
              relief *= mix(.4, 1.5, facing)*mix(.7, 1.3, smoothstep(.3, .7, lobe));
              ms = mix(ms, mix(ms, 1.1, .6)*relief, after.x);
            }
            // In-scattering probability builds up inside the medium.
            float powder = 1. - exp(-(rho*2. + tau*.6) - .35);
            ms *= mix(powder, 1., .55 + .45*smoothstep(0., .9, mu));
            vec3 sunC = adapt(air.rgb);
            // Multiply scattered light picks up the tint of the sky around it.
            sunC = mix(sunC, sunC*vec3(.92, .82, 1.12), low*(1. - exp(-.06*tau - far))*(1. - after.x));
            if (after.x > 0.) {
              // The lowest, longest path is amber; higher up and deep
              // inside the body the light turns rose and then lilac.
              float up = smoothstep(.05, .85, z);
              vec3 hue = mix(vec3(1.18, 1., .7), vec3(.88, .97, 1.4), up);
              hue = mix(hue, vec3(.82, .98, 1.4), .7*max(1. - exp(-.08*tau - far), 1. - smoothstep(.2, 1., ms)));
              sunC = across(sunC*mix(vec3(1.), hue, after.x), side);
            }
            if (extra.x > 0.) ms = .5*min(ms, 3.) + .8*exp(-.015*tau);
            S = beam*sunC*ms*look.x;
            // Diffuse twilight from the lit air toward the sun.
            float toward = .5 + .5*mu;
            S += glowTint*air.a*(.2 + .8*exp(-.05*tau))*toward*toward*toward*(1.3 - .9*z);
          }
          // Sky light from above, occluded by the cloud overhead.
          float above = max(cv.y - h, 0.)*DEPTH*cv.x;
          float open = exp(-above*4.5);
          float occ = mix(mix(.4, .52, low), 1.2, open)*(.75 + .5*z);
          if (after.x > 0.) {
            // Skylight models the shaded body from above.
            float sky = mix(.35, 1.5, open*open)*(.7 + .6*z);
            occ = mix(occ, sky, after.x);
          }
          S += fill*occ + bounce*(1. - z)*(1. - .6*cv.x);
          S += night*(.7 + .6*open);
          L += T*(1. - stepT)*S;
          depth += T*(1. - stepT)*t; weight += T*(1. - stepT);
          T *= stepT;
          t += dt*.8;
        } else {
          if (++empty > 6) { inside = false; tau = -1.; }
          t += dt;
        }
      }
    }
    if (T < .03) { L /= 1. - T; T = 0.; }
    float a = 1. - T;
    // Air between eye and cloud.
    if (weight > 0.) {
      float dist = depth/weight;
      float keep = exp(-dist*look.y)*(1. - smoothstep(60., 100., t0));
      L *= keep; a *= keep;
    }

    // Cirrus: an optically thin ice sheet.
    float tc = shell(r, d.y, ${f(cirrusHeight)});
    vec3 pc = eye + d*tc;
    vec2 cw = (pc.xz - drift.zw)/${f(cirrusTile)};
    vec2 cq = vec2(cw.x + cw.y, cw.y - cw.x);
    float clod = max(0., log2(tc/25.));
    float patchy = textureLod(weatherMap, cw + .3, clod).a;
    float mask = smoothstep(1. - climate.z - .05, 1. - climate.z + .2, patchy);
    if (mask > 0. && T > .02) {
      vec4 ci = textureLod(cirrusMap, cq, clod);
      vec4 ci2 = textureLod(cirrusMap, cq*3. + .02*ci.g, clod + 1.5);
      float v = ci.g*.6 + ci.r*.35 + ci.a*.15 + (ci.b - .5)*.18 + (ci2.b - .5)*.12 + (ci2.r - .5)*.12;
      float ice = mask*smoothstep(.5, 1.1, v);
      float tauC = ice*.3/max(d.y, .2);
      float aC = 1. - exp(-tauC*.6);
      vec4 airc = beamAt(pc, ${f(cirrusHeight)});
      float phC = mix(1., min(hg(mu, .7), 6.), .45);
      vec3 LC = (beam*across(adapt(airc.rgb), side)*phC*extra.z/(1. + .4*after.x) + glowTint*airc.a*.6 + fill*.8 + night)*aC;
      float keepC = exp(-tc*look.y*.3)*smoothstep(-.01, .08, d.y);
      L += T*LC*keepC;
      a += T*aC*keepC;
    }
    // Soft shoulder keeps bright linings from clipping to white.
    float peak = max(L.r, max(L.g, L.b))/max(a, 1e-3);
    float over = max(peak - sweep.x, 0.);
    L *= (min(peak, sweep.x) + over/(1. + over/sweep.x))/max(peak, 1e-5);
    gl_FragColor = vec4(L, a);
  }
`;

interface Bake { target: THREE.WebGLRenderTarget; eye: THREE.Vector3; drift: THREE.Vector2; minutes: number; sun: THREE.Vector3 }

// Daily cycle of surface heating, in hours after midnight MDT.
// Convection starts late in the morning, peaks mid-afternoon and dies
// away around sunset.
// Under the spectral sky it has largely died out by sunset at 19:00,
// as reported at KBJC, and only a few remnants last through twilight.
const [fadeFrom, fadeTo] = spectralAtmosphere ? [17, 19.5] : [17.3, 20.3];
const convectionAt = (minutes: number) => {
  const h = minutes / 60;
  return smoothstep(h, 10.5, 13.5) * (1 - smoothstep(h, fadeFrom, fadeTo));
};
const earlyAt = (minutes: number) => {
  const h = minutes / 60;
  return smoothstep(h, 9.5, 12.5) * (1 - smoothstep(h, fadeFrom + .2, fadeTo + .2));
};
// The condensation level climbs as the ground warms and dries.
const baseAt = (minutes: number) => {
  const h = minutes / 60;
  return 4.15 + .25 * smoothstep(h, 10, 15) * (1 - smoothstep(h, 20, 24));
};
// A few flattened remnants persist overnight and at dawn, as reported
// at KDEN on fair March days. Convection fills in the field by early afternoon.
const plainsAt = (minutes: number) => {
  const h = minutes / 60;
  const rest = lerp(.27, .335, smoothstep(h, 4, 7) * (1 - smoothstep(h, 20, 23)));
  const thin = spectralAtmosphere ? cloudTune.thin * (1 - smoothstep(h, 7.3, 9.5) * (1 - smoothstep(h, 17, 19))) : 0;
  return lerp(rest - thin, .385, convectionAt(minutes));
};
const liftAt = (minutes: number) => .03 + .06 * earlyAt(minutes);
const growthAt = (minutes: number) => convectionAt(minutes);
const bandingAt = (minutes: number) => .07 * (1 - .7 * convectionAt(minutes));

export function cloudVolume() {
  const shiftA = new THREE.Vector4(0, 0, 0, 2), shiftB = new THREE.Vector4();
  const uniforms = {
    cloudDomeA: { value: null as THREE.Texture | null }, cloudDomeB: { value: null as THREE.Texture | null },
    cloudShiftA: { value: shiftA }, cloudShiftB: { value: shiftB },
  };
  const input = { key: 0, fill: 0, ice: 1, tint: new THREE.Color() };
  let rig: ReturnType<typeof build> | undefined;
  // Whole tiles per day keep midnight continuous. West-northwesterly
  // flow carries the cumulus at about 10 m/s and the cirrus at 22 m/s.
  // The 5 km offset keeps the default afternoon start in sunlight.
  const wind = new THREE.Vector2(), high = new THREE.Vector2();
  function driftAt(minutes: number) {
    const day = minutes / 1440;
    const phase = 2 * Math.PI * day, lead = 2 * Math.PI * 15 / 24;
    const t = day + .3 * (Math.sin(phase - lead) + Math.sin(lead)) / (2 * Math.PI);
    wind.set(21 * weatherTile * t, 4 * weatherTile * t + 5);
    high.set(30 * cirrusTile * t, 3 * cirrusTile * t);
  }

  function build(world: World) {
    const { renderer } = world;
    const noise = bakeCloudNoise(renderer);
    const table = transmittanceTable();
    const vec3 = () => ({ value: new THREE.Vector3() }), vec4 = () => ({ value: new THREE.Vector4() });
    const u = {
      shapeMap: { value: noise.shape }, detailMap: { value: noise.detail },
      weatherMap: { value: noise.weather }, cirrusMap: { value: noise.cirrus }, airTable: { value: table },
      eye: vec3(), lightDir: vec3(), beam: vec3(), fill: vec3(), bounce: vec3(), glowTint: vec3(), night: vec3(),
      drift: vec4(), climate: vec4(), layer: vec4(), sweep: vec4(), extra: vec4(), look: vec4(), dusk: { value: 0 }, after: vec4(),
    };
    const material = new THREE.ShaderMaterial({
      uniforms: u, vertexShader: fullscreen, fragmentShader: sceneryClouds(world, march),
      depthTest: false, depthWrite: false, blending: THREE.NoBlending,
    });
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
    quad.frustumCulled = false;
    const camera = new THREE.Camera();
    // A is shown while B is baked, then B fades in over A.
    const bakes: Bake[] = [0, 1].map(() => {
      const target = new THREE.WebGLRenderTarget(panoWidth, panoHeight, { type: THREE.HalfFloatType, depthBuffer: false, wrapS: THREE.RepeatWrapping });
      return { target, eye: new THREE.Vector3(), drift: new THREE.Vector2(), minutes: NaN, sun: new THREE.Vector3() };
    });
    let slice = -1, fade = 0;
    const eye = new THREE.Vector3(), cool = new THREE.Vector3(), air = new THREE.Vector3();
    const ref = [0, 0, 0];
    const mask = noise.coarse(shadeSize);

    function prepare(b: Bake) {
      const { sun, moon, minutes } = world.sky;
      b.eye.copy(eye); b.drift.copy(wind); b.minutes = minutes; b.sun.copy(sun);
      const degrees = THREE.MathUtils.radToDeg(Math.asin(clamp(sun.y, -1, 1)));
      u.eye.value.copy(eye);
      u.drift.value.set(wind.x, wind.y, high.x, high.y);
      const base = baseAt(minutes);
      u.climate.value.set(plainsAt(minutes), growthAt(minutes), .49, (minutes / 1440) * 24);
      u.layer.value.set(base, liftAt(minutes), bandingAt(minutes), spectralAtmosphere ? .15 : 0);
      u.after.value.set(0, 0, 1, 0);
      const share = spectralAtmosphere ? atmosphereShare(degrees) : 0, t = cloudTune;
      const east = smoothstep(sun.x, -.2, .2), dawn = share * morningLift(degrees, east);
      const fillLevel = input.fill * lerp(1, t.morningFill, dawn);
      const tl = luma(input.tint.r, input.tint.g, input.tint.b) || 1;
      u.fill.value.set(input.tint.r / tl, input.tint.g / tl, input.tint.b / tl).multiplyScalar(fillLevel);
      // Colour of the multiply scattered light at cloud height.
      if (share > 0) {
        ambientAt(base + .4, Math.max(degrees, -8), air);
        air.divideScalar(Math.max(luma(air.x, air.y, air.z), 1e-12));
        u.fill.value.lerp(cool.copy(air).multiplyScalar(fillLevel), .5 * t.ambient * share);
      }
      u.night.value.set(.0054, .0084, .017);
      if (sun.y > -.14) {
        u.lightDir.value.copy(sun);
        const low = 1 - smoothstep(degrees, 1, 9), high = smoothstep(degrees, 0, 20);
        sunTransmittance(base + .4, Math.asin(clamp(sun.y + .008 * low, -1, 1)), ref);
        const y = luma(ref[0], ref[1], ref[2]) ** lerp(.75, .5, 1 - low);
        // Hold the level the scene asks for, within what physics allows.
        const after = share * (1 - smoothstep(degrees, -1, 4));
        const norm = 1 / Math.max(y, .15);
        // Keep enough key over fill for form to read in a bright sky.
        const key = Math.max(input.key * lerp(1, t.morning, dawn), 2.2 * fillLevel);
        u.beam.value.setScalar(key * norm * lerp(1, t.twilight, after));
        u.after.value.set(after, t.pale * after, t.away, 0);
        u.sweep.value.set(lerp(4, 7, after) * key, 1 + lerp(2, 3, after) * low, 1 + lerp(1.2, 4, after) * low, .008 * low + (spectralAtmosphere ? t.hold : .012) * (1 - smoothstep(degrees, -4, -1.5)));
        u.extra.value.set(0, low, lerp(1.3, 1.6, low) * Math.sqrt(input.ice), 1 - smoothstep(degrees, -1, 6));
        u.dusk.value = 1 - smoothstep(degrees, -2, 3);
        u.glowTint.value.set(1, .36, .3);
        if (after > 0) u.glowTint.value.lerp(cool.set(1, .6, .45), after);
        u.glowTint.value.multiplyScalar(1.6 * key * lerp(1, t.glow, share));
        // Cooler skylight on the shaded side at twilight.
        cool.set(.72, .8, 1.3);
        // In twilight the mean ambient carries the arch's red; shade sees the blue above.
        if (share > 0) cool.lerp(air, t.ambient * share * (1 - .8 * after));
        u.fill.value.lerp(cool.multiplyScalar(fillLevel * 1.15 * lerp(1, t.shade, after)), low);
        u.bounce.value.set(.9, .8, .65).multiplyScalar(.25 * input.key * smoothstep(degrees, 0, 30));
        const evening = (1 - east) * share * t.golden * (1 - smoothstep(degrees, 10, 18)) * (1 - after);
        u.look.value.set(lerp(5.5, 3.2, high), .024, 1, lerp(1, .6, smoothstep(degrees, 8, 25)) * lerp(1, t.chroma, share) + evening);
      } else {
        u.lightDir.value.copy(moon);
        const lunar = (.5 - .5 * sun.dot(moon)) * smoothstep(moon.y, 0, .3) * (1 - smoothstep(sun.y, -.2, -.14));
        u.beam.value.set(.55, .7, 1).multiplyScalar(.014 * lunar);
        u.sweep.value.set(1e3, 1, 1, 0);
        u.extra.value.set(1, 0, 1, 0);
        u.dusk.value = 0;
        u.glowTint.value.set(0, 0, 0);
        u.bounce.value.set(0, 0, 0);
        u.look.value.set(1.6, .022, lunar > 0 ? 1 : 0, .5);
      }
    }

    function draw(b: Bake, from: number, count: number) {
      const previous = renderer.getRenderTarget(), clear = renderer.autoClear;
      renderer.autoClear = false;
      const rows = panoHeight / frames;
      b.target.scissorTest = count < frames;
      b.target.scissor.set(0, from * rows, panoWidth, count * rows);
      renderer.setRenderTarget(b.target);
      renderer.render(quad, camera);
      renderer.setRenderTarget(previous);
      renderer.autoClear = clear;
    }

    function shift(b: Bake, out: THREE.Vector4) {
      out.set(eye.x - b.eye.x - (wind.x - b.drift.x), eye.y - b.eye.y, eye.z - b.eye.z - (wind.y - b.drift.y), baseAt(b.minutes) + .2 - eye.y);
    }
    const stale = (b: Bake) => !(b.eye.distanceToSquared(eye) < 1e-8) || b.minutes !== world.sky.minutes || !b.sun.equals(world.sky.sun);
    const due = r5Active("optimize", world) ? (b: Bake) => cloudDue(b, eye, wind, world.sky.minutes, world.sky.sun) : stale;

    function texel(x: number, y: number, ch: number) {
      const i = ((x % shadeSize) + shadeSize) % shadeSize, j = ((y % shadeSize) + shadeSize) % shadeSize;
      return mask[4 * (j * shadeSize + i) + ch] / 255;
    }
    function sample(u: number, v: number, ch: number) {
      const x = u * shadeSize - .5, y = v * shadeSize - .5, i = Math.floor(x), j = Math.floor(y);
      return lerp(lerp(texel(i, j, ch), texel(i + 1, j, ch), x - i), lerp(texel(i, j + 1, ch), texel(i + 1, j + 1, ch), x - i), y - j);
    }

    return {
      update(cut: boolean) {
        eye.copy(world.camera.position).multiplyScalar(.001);
        driftAt(world.sky.minutes);
        const [A, B] = bakes;
        const jump = !(Math.abs(world.sky.minutes - A.minutes) < 3) || A.eye.distanceTo(eye) > .5;
        if (jump || (cut && (stale(A) || fade > 0 || slice >= 0))) {
          // A cut shows a complete, deterministic sky on its first frame.
          prepare(A); draw(A, 0, frames);
          slice = -1; fade = 0; B.minutes = NaN;
        } else if (!cut) {
          if (slice < 0 && Number.isNaN(B.minutes) && due(A)) { prepare(B); slice = 0; }
          if (slice >= 0) {
            draw(B, slice++, 1);
            if (slice === frames) { slice = -1; fade = 0; }
          } else if (!Number.isNaN(B.minutes)) {
            fade += 1 / fadeFrames;
            if (fade >= 1) { bakes.reverse(); bakes[1].minutes = NaN; fade = 0; }
          }
        }
        uniforms.cloudDomeA.value = bakes[0].target.texture;
        uniforms.cloudDomeB.value = bakes[1].target.texture;
        shift(bakes[0], shiftA);
        if (fade > 0) { shift(bakes[1], shiftB); shiftB.w = fade; } else shiftB.w = 0;
      },
      // Share of sunlight the cumulus field blocks, from the same
      // weather map and coverage rule as `cover` in the shader.
      shade(position: THREE.Vector3, sun: THREE.Vector3) {
        if (sun.y <= .015) return 0;
        const { minutes } = world.sky;
        driftAt(minutes);
        const t = (baseAt(minutes) + .25 - position.y * .001) / sun.y;
        const x = position.x * .001 + sun.x * t, z = position.z * .001 + sun.z * t;
        const u = (x - wind.x) / weatherTile, v = (z - wind.y) / weatherTile;
        const g = sample(u, v, 1) - .5;
        const crest = Math.cos((x - divide + 10 * g) * 2 * Math.PI / waveLength);
        const lee = smoothstep(x, divide - 8, divide + 12) * (1 - smoothstep(x, 25, 70));
        const amount = plainsAt(minutes) + liftAt(minutes) * (1 - smoothstep(x, divide + 3, 14)) + g * .55 + bandingAt(minutes) * crest * lee;
        const wide = clamp((sample(u, v, 2) - (.92 - amount)) / .28, 0, 1);
        const c = clamp((sample(u, v, 0) - (1 - amount)) / .35, 0, 1) * smoothstep(wide, .1, .5);
        return smoothstep(sun.y, .015, .235) * smoothstep(c, .12, .45);
      },
      dispose() {
        for (const b of bakes) b.target.dispose();
        noise.dispose(); table.dispose(); material.dispose(); quad.geometry.dispose();
      },
    };
  }

  return {
    uniforms,
    /** Light from the scene, as passed to `weather.relight`: direct and
     * ambient levels in scene radiance, the ambient tint and a gain for cirrus. */
    relight(key: number, fill: number, tint: THREE.Color, ice: number) {
      input.key = key; input.fill = fill; input.tint.copy(tint); input.ice = ice;
    },
    attach(world: World) { rig = build(world); },
    update(cut = false) { rig?.update(cut); },
    shade: (position: THREE.Vector3, sun: THREE.Vector3) => rig?.shade(position, sun) ?? 0,
    dispose() { rig?.dispose(); rig = undefined; },
  };
}
