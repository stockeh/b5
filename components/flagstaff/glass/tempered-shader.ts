import { collapseGlsl } from "./tempered-collapse";
import { decalGlsl } from "./tempered-decal";
import { clumpReach, granule, pixels, tile } from "./tempered-pattern";

const f = (v: number) => v.toFixed(5);

// Shared by the pane and the debris: filtered coverage of the cracks.
export const diceGlsl = /* glsl */ `
uniform sampler2D tmpDice;
const float tmpTile = ${f(tile)};
const float tmpGrain = ${f(granule)};
float tmpLod(float px) { return log2(max(px * ${(pixels / tile).toFixed(2)}, 1.)); }
// Fraction of the pixel covered by light-scattering crack faces.
float tmpCrack(float d, float w, float px, float mean) {
  float cellsPx = px / tmpGrain;
  float aa = max(.5 * cellsPx, .02);
  float ww = max(w, aa);
  float line = (1. - smoothstep(ww - aa, ww + aa, d)) * (w / ww);
  return mix(line, mean * w / .12, smoothstep(.25, .9, cellsPx));
}
`;

export function paneGlsl() {
  return /* glsl */ `
${diceGlsl}
${collapseGlsl}
${decalGlsl}
uniform sampler2D tmpClumps;

float tmpH1(float a, float b) { return glassHash(vec2(a, b)); }

vec2 tmpH2(vec2 c) {
  uvec2 u = uvec2(ivec2(c) + 65536);
  uint h = glassHashU(u.x * 0x9e3779b9U ^ (u.y * 0x85ebca6bU));
  return vec2(float(h & 0xffffU), float(h >> 16)) / 65535.;
}

struct TmpCell {
  float along;   // metres to the nearest crack
  float radialness; // 1 when that crack runs radially
  vec2 id;       // per-cell random values
  vec2 mid;      // cell centre as (radius, turn)
  float size;
};

// Voronoi blocks seeded ring by ring around the origin. Blocks are
// stretched along the radius near the origin and turn equant outward.
TmpCell tmpCell(float r, float th, float salt) {
  TmpCell c;
  const float w = .0056;
  // Compressing the radial coordinate near the origin stretches blocks.
  const float A = .10;
  float u = r - A * log(1. + r / A) * .75;
  float stretch = 1. / (1. - .75 * A / (r + A));
  float circ = 6.2831853 * max(r, .002);
  float j0 = floor(u / w);
  vec2 pts[9];
  int n = 0;
  float best = 1e9; int bi = 0;
  vec2 a = vec2(0.), bid = vec2(.5), bmid = vec2(0., th);
  for (int dj = -1; dj <= 1; dj++) {
    float j = j0 + float(dj);
    if (j < 0.) { for (int z = 0; z < 3; z++) { pts[n] = vec2(1e3); n++; } continue; }
    // Invert u approximately for the ring's lane count.
    float uc = (j + .5) * w;
    float rc = uc + .75 * A * log(1. + (uc * 2.2 + .01) / A);
    rc = uc + .75 * A * log(1. + rc / A);
    float N = max(5., floor(6.2831853 * rc / w));
    float shift = tmpH2(vec2(j, salt)).x;
    float i0 = floor(th * N + shift);
    for (int di = -1; di <= 1; di++) {
      float i = i0 + float(di);
      vec2 h = tmpH2(vec2(mod(i, N) + salt * 7., j));
      float ts = (i + .15 + .7 * h.x - shift) / N;
      float us = (j + .15 + .7 * h.y) * w;
      vec2 d = vec2((ts - th) * circ, us - u);
      pts[n] = d;
      float l = dot(d, d);
      if (l < best) { best = l; bi = n; a = d; bid = h; bmid = vec2(us - u, ts); }
      n++;
    }
  }
  float edge = 1e3; vec2 en = vec2(1, 0);
  for (int k = 0; k < 9; k++) {
    if (k == bi) continue;
    vec2 d = pts[k] - a;
    float l2 = dot(d, d);
    if (l2 < 1e-12 || l2 > 1.) continue;
    vec2 dn = d * inversesqrt(l2);
    float e = dot(.5 * (a + pts[k]), dn);
    if (e < edge) { edge = e; en = dn; }
  }
  c.radialness = abs(en.x);
  c.along = max(edge, 0.) * mix(stretch, 1., c.radialness);
  c.id = fract(bid * vec2(37.13, 91.71) + bid.yx * 3.7);
  c.mid = vec2(max(0., r + bmid.x * stretch), bmid.y);
  c.size = w;
  return c;
}
// Brightness of radial streaks that stay resolved at any distance.
float tmpStreak(float r, float th, float n, float salt) {
  float x = th * n, k = floor(x);
  float a = tmpH1(mod(k, n), salt);
  float seg = r * (5. + 6. * a) + a * 20.;
  float v = mix(tmpH1(mod(k, n), floor(seg) + salt), tmpH1(mod(k, n), floor(seg) + 1. + salt), smoothstep(0., 1., fract(seg)));
  return v;
}

GlassOut temperedGlass(GlassIn g) {
  GlassStrike s = glassStrike(g, 0);
  GlassOut empty = GlassOut(vec3(0.), 0.);
  bool rear = g.kind == GLASS_REAR;
  bool done = s.age > TMP_SETTLED;
  float film = rear ? tmpDecalHold(g.rest) : 0.;
  float reach = min(TMP_MAX_HOLD, g.size.y * .3) + film * 1.3 + .02;
  bool rimZone = g.edge < reach;
  if (done && !rimZone) return empty;
  float salt = floor(s.seed * 997.) * 3.;
  float fringe = g.kind == GLASS_QUARTER ? .005 : rear ? .009 : .003;

  // Reject open glass before building any blocks.
  float release = 1e4;
  vec4 cl = vec4(.5);
  vec2 q = (g.p + tmpOffset(g.pane)) / tmpTile;
  if (!done) {
    cl = textureLod(tmpClumps, q, 0.);
    vec2 cc = g.p + (cl.xy * 2. - 1.) * ${f(clumpReach)};
    release = tmpRelease(g, s, cc, glassEdge(g, cc), cl.zw);
    if (s.age >= release && !rimZone) return empty;
  }
  if (rimZone && (done || s.age >= release)) {
    float rough = max(tmpHoldDepth(g, s, g.p) + film * 1.3, fringe * 1.6);
    if (g.edge > rough + .03) return empty;
  }

  vec2 rel = g.p - s.at;
  float r = length(rel);
  vec2 radial = rel / max(r, 1e-5);
  float sev = clamp(s.severity, 0., 1.);

  // Cracks wander a little as they run.
  vec2 wob = vec2(glassNoise(radial * 2.3 + vec2(r * 5., salt)), glassNoise(radial * 7. + vec2(salt, r * 16.))) - .5;
  float turn = atan(rel.y, abs(rel.x) + abs(rel.y) < 1e-7 ? 1. : rel.x) / 6.2831853 + .5;
  float bend = (wob.x * .018 + wob.y * .006) / (1. + r * 4.);
  float th = fract(turn + bend);
  float resolved = 1. - smoothstep(.35, 1.3, g.px / .006);

  // Survival never depends on g.px, so the sticker pass agrees exactly.
  TmpCell c;
  c.along = 1.; c.radialness = .5; c.id = vec2(.5); c.mid = vec2(r, th); c.size = .0056;
  if (rimZone || g.px < .0056 * .9) c = tmpCell(r, th, salt);

  // Glass kept by the frame, decided per block so outlines step.
  float margin = -1.;
  if (rimZone) {
    float ca = (c.mid.y - bend - .5) * 6.2831853;
    vec2 mid = s.at + c.mid.x * vec2(cos(ca), sin(ca));
    float e = glassEdge(g, mid);
    float hold = tmpHoldDepth(g, s, mid);
    if (film > 0.) hold += film * (.5 + .8 * tmpJag(mid * 22. + salt));
    hold = max(hold, fringe * (.4 + 1.2 * tmpJag(mid * 45. + salt)));
    margin = hold + (c.id.x - .5) * .004 - e;
  }
  bool held = margin > 0.;

  float loose = 0., seam = 0.;
  vec2 ctilt = vec2(0.);
  if (!held) {
    if (done || s.age >= release) return empty;
    loose = smoothstep(release - .1, release, s.age);
    ctilt = (cl.zw - .5) * (.015 + .12 * loose);
    if (loose > 0.) {
      float gap = textureLod(tmpDice, q, tmpLod(g.px)).a * tmpGrain;
      if (gap < .0025 * loose * loose) return empty;
      seam = glassLine(gap, .0008, g.px) * loose;
    }
  }

  #ifdef GLASS_STICKER
  return GlassOut(vec3(0.), 1.);
  #else
  // ---- lighting ----
  float face = g.inside > .5 ? -1. : 1.;
  vec3 nf = g.n * face;
  float facing = clamp(dot(g.eye, nf), 0., 1.);
  float graze = 1. - facing;
  vec3 light = (g.fill + g.beam * (.2 + .8 * abs(g.sunLocal.z))) * .3183;
  if (g.inside > .5) light *= .85;

  // Radial crack faces mirror light best when the half vector lies
  // across them, which lights whole wedges of the fan.
  vec3 hv = glassSafe(g.eyeLocal + g.sunLocal * vec3(1., 1., g.sunLocal.z * g.eyeLocal.z < 0. ? -1. : 1.), vec3(0, 0, 1));
  vec2 hxy = hv.xy / max(length(hv.xy), 1e-3);
  vec2 tang = vec2(-radial.y, radial.x);
  float align = abs(dot(tang, hxy));
  float wedge = .6 + .8 * align * align * align;

  // Streaks at a scale the pixel can resolve.
  float circ = 6.2831853 * max(r, .01);
  float sn = exp2(clamp(floor(log2(circ / max(.012, g.px * 3.))), 3., 10.));
  float streak = tmpStreak(r, th, sn, salt + 7.);
  #ifdef GLASS_MOBILE
  float streak2 = .5;
  #else
  float streak2 = tmpStreak(r * .6, th, max(8., sn * .25), salt + 11.);
  #endif
  float energy = (.55 + .9 * streak * streak) * (.75 + .5 * streak2);

  float near = 1. - smoothstep(.0, .25, r);
  // Long primary cracks between the blocks.
  float pn = 40.;
  float px40 = th * pn;
  float pk = floor(px40);
  float pr = tmpH1(mod(pk, pn), salt + 3.);
  float zig = (tmpJag(vec2(r * 60., pk + salt)) - .5) * .004 + (tmpJag(vec2(r * 14., pk * 3. + salt)) - .5) * .012 * smoothstep(0., .1, r);
  float pd = abs((fract(px40) - .3 - .4 * pr) * circ / pn + zig * min(1., circ / pn / .03));
  float plen = .15 + .55 * fract(pr * 9.7);
  float primary = glassLine(pd, .0004, g.px) * (1. - smoothstep(plen * .3, plen, r)) * step(.5, fract(pr * 3.3)) * smoothstep(.01, .04, r);

  float wc = .00028 + .00012 * near;
  float gain = mix(.55, 1.15, c.radialness * (.4 + .6 * near)) * (.55 + .6 * c.id.y);
  float blur = smoothstep(.25, .9, g.px / c.size);
  float fine = mix(glassLine(c.along, wc, g.px) * gain, min(1., 3.2 * wc / c.size) * .8, blur);
  vec2 cid = c.id;
  float spread = 1. + 1.6 * graze * graze;
  float core = (s.cause == GLASS_FLEX ? .25 : .8) * (1. - smoothstep(.002, .008 + .01 * sev, r + (c.id.x - .5) * .008));
  float crack = clamp((fine + primary * .5) * spread + seam + core * .7, 0., 1.);

  // Faint green of the long path through float glass.
  vec3 green = vec3(.86, .97, .95);
  float back = max(0., -dot(g.eyeLocal, g.sunLocal));
  back *= back; back *= back;
  vec3 scatter = light * (.5 + .4 * energy) * wedge * green + g.beam * back * .10 * green;

  // Each block tilts slightly and keeps the tint of the intact pane.
  vec2 tilt = (cid - .5) * (.05 + .1 * loose) * resolved + ctilt;
  vec3 n = glassSafe(glassToCar(g, vec3(tilt, face)), nf);
  vec3 rd = reflect(-g.eye, n);
  vec3 sunC = glassToCar(g, g.sunLocal);
  float om = 1. - clamp(abs(dot(g.eye, n)), 0., 1.);
  float om2 = om * om;
  float fres = .04 + .96 * om2 * om2 * om;
  vec3 env = g.inside > .5 ? g.fill * .06 : min(glassEnv(g, rd, mix(.5, .35, resolved)), vec3(2.));
  float sd = max(0., dot(rd, sunC));
  float glint = pow(sd, 300.) * 2. * resolved;

  // Sparse pin glints off individual facets.
  float view = dot(g.eyeLocal.xy, vec2(2.3, 3.1));
  float ph = fract(cid.x * 17.31 + cid.y * 5.13 + view);
  float spark = smoothstep(.975, 1., ph) * (.4 + wedge) * (.15 + 2.5 * fine);

  vec3 body = g.base + env * fres * .25 * resolved + g.beam * glint * .2;
  float bodyA = g.alpha;
  // A trace of haze from micro-fracture.
  float haze = (.02 + .05 * near + .035 * graze) * (.6 + .6 * energy);
  float cover = clamp(crack * .85 + haze, 0., .95);
  vec3 color = body * (1. - cover) + scatter * cover * (1. + .4 * energy);
  float alpha = bodyA + (1. - bodyA) * cover * .8;
  color += (light * 2. + g.beam * .8) * min(spark, 1.5) * resolved * .6;

  if (held) {
    // Remnants have loosened, so their cracks gape and catch more light.
    float gape = clamp(fine * (.6 + 1.2 * energy) + .03, 0., .8) * smoothstep(.1, .6, s.age);
    color = mix(color, scatter * 1.25, gape * .5);
    alpha = mix(alpha, .9, gape * .5);
    // The exposed 3.5 mm fracture edge of a remnant catches the light.
    float rim = 1. - smoothstep(0., max(.0035, g.px * 1.2), margin);
    rim *= smoothstep(.006, .02, g.edge);
    color = mix(color, scatter * 1.5 + light * .25 * green, rim * .75);
    alpha = mix(alpha, .95, rim * .75);
  }

  if (rear) {
    // Fired silver heater tracks break with the blocks they sit on.
    float wire = (g.rest.x - 1.04 + .09 * g.rest.z * g.rest.z) * 23. + (c.id.x - .5) * .025 * resolved;
    float w = glassLine((fract(wire) - .5) * .0475, .00055, g.px);
    float bus = glassLine(g.edge - .028, .0035, g.px) * smoothstep(.30, .34, abs(g.rest.z))
      * step(.1, g.p.y / g.size.y) * step(g.p.y / g.size.y, .9);
    w = max(w, bus * .7) * (1. - .7 * crack) * .85;
    color = mix(color, light * vec3(.16, .075, .06), w);
    alpha = mix(alpha, 1., w);
  }
  return GlassOut(clamp(color, 0., 32.), clamp(alpha, 0., 1.));
  #endif
}
`;
}
