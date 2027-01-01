import { BANDS, GROWTH, R0, REACH, SPOKES } from "./laminated-web";
import { CULL_H, CULL_W } from "./laminated-cull";
import { GRID_H, GRID_W, MARGIN } from "./laminated-flex";

const f = (v: number) => (Number.isInteger(v) ? v.toFixed(1) : String(+v.toFixed(6)));
export const SLOTS = 3;

export function laminatedSource() {
  return /* glsl */ `
uniform highp sampler2D lamTable;
uniform sampler2D lamGrain;
uniform sampler2D lamCull;
// Per strike.
// Impact: [origin, cos, sin] [scale (sign mirrors), web radius, kind, row] [phases, stretch, sweep]
// Flex:   [shift, focus] [mirror, 0, kind, row] [warp, phase, 0, 0]
uniform vec4 lamS[${4 * SLOTS}];
uniform vec4 lamK[4];   // reach squared, 1 / bowl radius, bowl depth, broken radius
uniform vec4 lamO[12];  // per pair of strikes: earlier origin, axis | 1 / radius, weight, gate

#define LAM_N ${SPOKES}
#define LAM_R0 ${f(R0)}
#define LAM_LOGG ${f(Math.log(GROWTH))}
#define LAM_REACH ${f(REACH)}
#define LAM_TAU 6.2831853

struct LamHit { float cover; float top; float halo; vec2 tang; float rnd; float along; vec2 tilt; float haze; float crush; };

vec4 lamFetch(int x, int y) { return texelFetch(lamTable, ivec2(x, y), 0); }
float lamH1(float n) { n = fract(n * .1031); n *= n + 33.33; n *= n + n; return fract(n); }

float lamBorn(float onset, float r) {
  if (onset < 0.) {
    float quick = .03 + .12 * (-onset - 1.);
    return r < quick ? .08 * r / quick : .08 + pow(max(r - quick, 1e-6) / LAM_REACH, .7);
  }
  return onset + .9 * pow(max(r, 1e-6) / LAM_REACH, .75) * (1. - .6 * onset);
}
float lamSpoke(float i, vec4 sp, float q) {
  float sd = sp.w;
  return i + .5 + sp.x + .14 * sin(q * (8. + mod(sd, 8.)) + sd * .37) + .05 * sin(q * (21. + mod(sd, 5.) * 4.) + sd * .91);
}
// Box-filtered coverage of a line of half width w. Sub-pixel cracks keep
// some extra weight, as glinting fractures do in photographs.
float lamLine(float d, float w, float px) {
  float fw = max(w, .5 * px), x = abs(d), k = .75 * px;
  return clamp((min(x + k, fw) - max(x - k, -fw)) / min(2. * k, 2. * fw + .5 * px), 0., 1.) * pow(w / fw, .7);
}
// Each crack meets earlier damage at its own depth.
float lamPass(float occ, float rnd) { return occ <= 0. ? 1. : step(occ, .15 + .8 * fract(rnd * 7.31 + .13)); }
void lamAdd(inout LamHit h, float c, vec2 t, float rnd, float along) {
  if (c > h.top) { h.top = c; h.tang = t; h.rnd = rnd; h.along = along; }
  h.cover = max(h.cover, c);
}
// Half width of a visible crack: the 2.1 mm ply seen across its wall.
float lamWidth(vec2 Vt, vec2 t) { return .00016 + .0008 * abs(Vt.x * t.y - Vt.y * t.x); }

void lamChord(vec4 cell, float tt, float r, float slot, float sev, float w, float lp, float near, float occ,
              inout float cC, inout float halo, inout float rnd) {
  if (cell.z > sev) return;
  float id = lamH1(floor(cell.w / 4096.));
  if (lamPass(occ, id) == 0.) return;
  float rc = mix(cell.x, cell.y, tt);
  float sl = (cell.y - cell.x) / slot;
  float dc = abs(r - rc) * inversesqrt(1. + sl * sl);
  float c = lamLine(dc, w * (.7 + .6 * fract(id * 5.3)), lp);
  if (c > cC) { cC = c; rnd = id; }
  halo = max(halo, exp(-dc / (.0008 + .0022 * near)));
}

void lamWeb(inout LamHit h, vec2 d, vec4 A, vec4 B, vec4 C, float sev, float px, float occ, vec2 Vt) {
  float pass = 1. - occ;
  float sc = abs(B.x), fl = B.x < 0. ? -1. : 1.;
  vec2 q = vec2(A.z * d.x + A.w * d.y, (A.z * d.y - A.w * d.x) * fl) / sc;
  q.x /= 1. + (C.z - 1.) * smoothstep(-.02, .1, q.x);
  float r0 = max(length(q), 1e-4);
  float th = atan(q.y, q.x + 1e-7);
  // Rings follow the irregular outline of the pressure bulb.
  float r = r0 * (1. + .13 * cos(th - C.x) + .09 * cos(2. * th + C.y) + .05 * cos(3. * th - C.y * 2.) + .025 * sin(7. * th + C.x));
  if (r > LAM_REACH) return;
  float lp = px / sc;
  int row = int(B.w + .5);
  bool hard = B.z > 1.5;
  float sw = sqrt(r);
  float w1 = 2. * th + C.x, w2 = 3. * th + C.y, w3 = 5. * th + C.x * 1.7 + sw * 5.;
  float sweep = C.w * sw;
  float warp = 1.3 * sin(w1) + .7 * sin(w2) + .3 * sin(w3) + sweep * sin(th + C.y);
  float dw = (2.6 * cos(w1) + 2.1 * cos(w2) + 1.5 * cos(w3) + sweep * cos(th + C.y)) * (LAM_TAU / float(LAM_N));
  float u = th * (float(LAM_N) / LAM_TAU) + warp + 128.;
  float webR = B.y / sc;
  float reachNow = webR * clamp(.3 + sev, 0., 1.2);
  float slot = LAM_TAU * r0 / float(LAM_N) / max(1. + dw, .35);
  vec2 radP = d / max(length(d), 1e-5), tanP = vec2(-radP.y, radP.x);

  float open = hard ? smoothstep(.15, .45, sev) : smoothstep(0., .25, sev);
  float near = 1. - smoothstep(webR * .15, webR * 1.3, r);
  float wr = lamWidth(Vt, radP) / sc, wc = lamWidth(Vt, tanP) / sc;

  float fk = log(max(r, LAM_R0) / LAM_R0) / LAM_LOGG;
  int k = int(fk);
  float bandW = r * ${f(GROWTH - 1)};
  float blurR = smoothstep(.3, .9, lp / slot), blurC = smoothstep(.25, .8, lp / bandW);

  float cR = 0., cC = 0., rnd = .5, rndC = .5, halo = 0.;
  if (blurR < 1. || (blurC < 1. && k < ${BANDS})) {
    float fi = floor(u);
    int i0 = int(fi) & (LAM_N - 1);
    vec4 s0 = lamFetch(i0, row);
    float p0 = lamSpoke(fi, s0, sw);
    bool leftSide = u < p0;
    float fj = fi + (leftSide ? -1. : 1.);
    int i1 = int(fj) & (LAM_N - 1);
    vec4 s1 = lamFetch(i1, row);
    float p1 = lamSpoke(fj, s1, sw);
    for (int n = 0; n < 2; n++) {
      vec4 sp = n == 0 ? s0 : s1;
      if (r > sp.y) continue;
      float b = lamBorn(sp.z, r);
      if (b > sev || lamPass(occ, sp.w * (1. / 256.)) == 0.) continue;
      float dist = abs(u - (n == 0 ? p0 : p1)) * slot;
      float tip = clamp(min((sp.y - r) / (.015 + .2 * sp.y), (sev - b) * 12. + .25), 0., 1.);
      float heavy = (.7 + .5 * smoothstep(.1, .6, sp.y)) * (.3 + .7 * tip) * (1. + .6 * near);
      float c = lamLine(dist, wr * heavy, lp);
      if (c > cR) { cR = c; rnd = sp.w * (1. / 256.); }
      halo = max(halo, exp(-dist / (.0008 + .0022 * near)) * tip);
    }
    #ifndef GLASS_MOBILE
    // The far ply breaks along its own, fainter radials.
    if (r < webR && open > 0.) {
      float gseed = lamH1(float(i0) * 1.91 + C.x);
      float gEnd = webR * (.2 + .8 * gseed * gseed);
      if (r < gEnd && lamBorn(.12 + .2 * fract(gseed * 9.1) + (hard ? .18 : 0.), r) < sev) {
        float gp = fi + .5 + .38 * sin(gseed * 40. + sw * 7.);
        float c = lamLine((u - gp) * slot, wr * .7, lp) * .4 * (1. - smoothstep(gEnd * .6, gEnd, r));
        if (c > cR) { cR = c * pass; rnd = gseed; }
      }
    }
    #endif
    cR *= 1. - blurR;
    if (k < ${BANDS} && r > LAM_R0 && r < max(reachNow, webR * 1.35) + lp) {
      int left = leftSide ? i1 : i0;
      float tt = u - (leftSide ? fj : fi) - .5;
      vec4 cell = lamFetch(left, row + 2 + k);
      float w = wc * (1. + .6 * near);
      lamChord(cell, tt, r, slot, sev, w, lp, near, occ, cC, halo, rndC);
      #ifndef GLASS_MOBILE
        float fr = fk - float(k);
        int k2 = fr < .5 ? k - 1 : k + 1;
        if (min(fr, 1. - fr) * bandW < lp + .004 && k2 >= 0 && k2 < ${BANDS})
          lamChord(lamFetch(left, row + 2 + k2), tt, r, slot, sev, w, lp, near, occ, cC, halo, rndC);
      #endif
      cC *= 1. - blurC;
      float id = (cell.z <= sev && r > mix(cell.x, cell.y, tt)) ? floor(cell.w / 4096.) : mod(cell.w, 4096.);
      float a = lamH1(id) * LAM_TAU, m = lamH1(id * 1.37 + 17.31);
      float fall = (1. - smoothstep(reachNow * .4, reachNow, r)) * open * pass;
      // Fragments hinge about their chords, each a little differently.
      h.tilt += (radP * (m - .3) * 1.2 + vec2(cos(a), sin(a)) * .7) * fall;
      h.haze = max(h.haze, fall * m * m * m * .55 * (1. - smoothstep(reachNow * .1, reachNow * .7, r)));
    }
  }
  if (blurR > 0. || blurC > 0.) {
    // Unresolved: the mean coverage of the cracks tabulated here.
    int col = int(clamp(log(max(r, LAM_R0) / LAM_R0) / ${f(Math.log(REACH / R0))}, 0., 1.) * 63.);
    float alive = lamFetch(col, row + 1).x;
    float grown = 1. - smoothstep(sev - .15, sev + .1, lamBorn(hard ? .25 : .1, r));
    float ar = min(alive * 2. * wr / (LAM_TAU * r0), 1.) * grown * blurR;
    float ac = 0.;
    if (k < ${BANDS}) ac = min(lamFetch(k, row + 1).y * 2. * wc / bandW, 1.) * (1. - smoothstep(reachNow * .6, reachNow * 1.1, r)) * open * blurC;
    cR = max(cR, ar * .6 * pass); cC = max(cC, ac * .6 * pass);
  }
  if (cC > cR) lamAdd(h, cC, tanP, rndC, (q.x + q.y * .7) * 3.); else lamAdd(h, cR, radP, rnd, r);
  h.cover = max(h.cover, cR + cC - cR * cC);
  h.halo = max(h.halo, halo * near * (1. - blurR * .7));

  if (r > reachNow * .55 + .04) return;
  float core = (hard ? .003 + .007 * sev : .007 + .013 * sev) * (1. + .3 * sin(5. * th + C.y) + .2 * sin(11. * th + C.x));
  h.crush = max(h.crush, (1. - smoothstep(core * .3, core * 1.5, r)) * (.55 + .45 * sev));
  if (hard) {
    // Hertzian cone around a hard contact.
    float ring = .0075 + .0015 * sin(3. * th + C.x);
    float arc = smoothstep(-.6, .2, sin(th + C.y * 3.) + .6 * sin(2. * th + C.x));
    lamAdd(h, lamLine(r - ring, .0005, lp) * arc, tanP, .3, th * .01);
    h.haze = max(h.haze, .5 * (1. - smoothstep(ring * .6, ring * 1.1, r)));
  }
  h.haze = max(h.haze, (1. - smoothstep(0., reachNow * .55, r)) * .42 * open * (.3 + .7 * sev));
}

void lamFlex(inout LamHit h, vec2 p, vec2 size, int row, float sev, float px, float occ, vec2 Vt, float mirror) {
  ivec2 c = ivec2(clamp(p / size, vec2(0), vec2(.9999)) * vec2(${f(GRID_W)}, ${f(GRID_H)}));
  vec4 ids = lamFetch(c.x, row + c.y);
  if (ids.x == 0.) return;
  float lp = min(px, ${f(MARGIN * .8)});
  float best = 0., halo = 0., rnd = 0., along = 0.;
  vec2 bt = vec2(1, 0);
  for (int n = 0; n < 8; n++) {
    float v = ids[n >> 1];
    float hi = floor(v / 512.);
    int id = int((n & 1) == 0 ? v - hi * 512. : hi) - 1;
    if (id < 0) break;
    ivec2 at = ivec2((id * 2) & 63, row + ${GRID_H} + (id >> 5));
    vec4 g1 = lamFetch(at.x + 1, at.y);
    if (g1.z > sev) continue;
    vec4 g0 = lamFetch(at.x, at.y);
    float L = abs(g1.x);
    vec2 rel = p - g0.xy;
    float s = dot(rel, g0.zw), t = g0.z * rel.y - g0.w * rel.x;
    float rate = (g1.w - g1.z) / max(L, 1e-4);
    float lim = min(L, (sev - g1.z) / max(rate, 1e-4));
    float sc = clamp(s, 0., lim);
    float off = g1.y * sc * sc, sl = 2. * g1.y * sc;
    float dist = length(vec2(s - sc, (t - off) * inversesqrt(1. + sl * sl)));
    if (dist > ${f(MARGIN)}) continue;
    float tip = (g1.x < 0. || lim < L) ? clamp((lim - s) / .05, .15, 1.) : 1.;
    vec2 tg = (g0.zw + vec2(-g0.w, g0.z) * sl) * inversesqrt(1. + sl * sl);
    tg.x *= mirror;
    float w = lamWidth(Vt, tg) * (1.35 - .6 * g1.z) * (.35 + .65 * tip);
    float cv = lamLine(dist, w, lp) * lamPass(occ, lamH1(floor(rate * 400. + .5)));
    if (cv > best) { best = cv; bt = tg; rnd = .5; along = dot(p, vec2(.8, .6)) + dot(p, vec2(-.3, .5)); }
    halo = max(halo, exp(-dist / .0016) * tip);
  }
  lamAdd(h, best, bt, rnd, along);
  h.halo = max(h.halo, halo * .7 * (1. - occ));
}

GlassOut laminatedGlass(GlassIn g) {
  GlassOut o = glassIntact(g);
  // g.px spans the long axis of the footprint on this raked glass.
  float px = max(g.px * mix(.7, .55, g.inside), 1.2e-4);
  vec3 V = vec3(g.eyeLocal.xy, max(abs(g.eyeLocal.z), .05));
  vec2 Vt = V.xy / 1.52;
  Vt /= sqrt(max(1. - dot(Vt, Vt), .2));

  LamHit h = LamHit(0., 0., 0., vec2(1, 0), 0., 0., vec2(0), 0., 0.);
  vec2 dome = vec2(0);
  vec4 live = texelFetch(lamCull, ivec2(clamp(g.p / g.size, vec2(0), vec2(.9999)) * vec2(${f(CULL_W)}, ${f(CULL_H)})), 0) * (255. / 250.);
  if (px > .006) live = vec4(0);

  for (int i = 0; i < GLASS_MAX_STRIKES; i++) {
    if (i >= g.count) break;
    int b = i * ${SLOTS};
    vec4 B = lamS[b + 1];
    if (B.x == 0.) continue;
    int si = (g.pane * GLASS_MAX_STRIKES + i) * 3;
    vec4 st = glassStrikes[si], K = lamK[i];
    vec2 d = g.p - st.xy;
    float r2 = dot(d, d);
    bool flex = B.z > .5 && B.z < 1.5;
    if (!flex) {
      // The interlayer holds and stretches into a shallow bowl.
      float x2 = r2 * K.y * K.y;
      if (x2 < 4.) dome -= d * (K.z * K.y * exp(-2. * x2));
      if (r2 > K.x || live[i] > st.z) continue;
    }
    float age = glassStrikes[si + 1].y;
    vec4 A = lamS[b], C = lamS[b + 2];
    // Fracture runs across the pane in a few milliseconds.
    float sev = age > .05 ? st.z : st.z * mix(.35, 1., smoothstep(0., .05, age));
    float r = sqrt(r2) + 1e-5;

    // Later cracks stop where an earlier strike already broke the glass.
    float occ = 0.;
    for (int j = 0; j < GLASS_MAX_STRIKES - 1; j++) {
      if (j >= i) break;
      int q = i * (i - 1) + 2 * j;
      vec4 E = lamO[q + 1];
      if (E.y <= 0. || r < E.z) continue;
      vec4 P = lamO[q];
      vec2 fromE = g.p - P.xy;
      // Stretch the broken zone a little away from this strike.
      fromE -= P.zw * (max(dot(fromE, P.zw), 0.) * .45);
      float de2 = dot(fromE, fromE) * E.x * E.x;
      if (de2 < 1.1) occ = max(occ, (1. - smoothstep(.35, 1.05, sqrt(de2))) * E.y * smoothstep(E.z, E.w, r));
    }

    if (flex) {
      vec2 p = vec2(B.x < 0. ? g.size.x - g.p.x : g.p.x, g.p.y);
      float z = length((p - A.zw) * vec2(.8, 1.1));
      p -= A.xy;
      p.y -= C.x * sin(p.x * 4. + C.y) * smoothstep(.05, .4, z);
      lamFlex(h, p, g.size, int(B.w + .5), sev, px, occ, vec2(Vt.x * B.x, Vt.y), B.x);
      if (sev > .5 && z < .6) h.haze = max(h.haze, .55 * smoothstep(.5, 1., sev) * exp(-z * z * 22.));
    } else lamWeb(h, d, A, B, C, sev, px, occ, Vt);
  }

  if (h.cover + h.halo + h.haze + h.crush + dot(h.tilt, h.tilt) + dot(dome, dome) * 10. < 3e-3) return o;

  bool cabin = g.inside > .5;
  vec4 gr = textureLod(lamGrain, g.p * 2.3, log2(max(px * 590., 1.)));
  vec3 amb = g.fill * .3183, sun = g.beam * .3183;
  const vec3 LUMA = vec3(.2126, .7152, .0722);

  float zone = h.haze + h.crush * .8;
  float cz = zone > 0. ? smoothstep(.28, .7, zone + (gr.b - .5) * .5 * smoothstep(0., .2, zone)) : 0.;
  vec4 fine = vec4(.5);
  float sharp = 0.;
  if (cz > 0. || h.crush > 0.) {
    float lodF = log2(max(px * 2560., 1.));
    sharp = 1. - smoothstep(.5, 2.5, lodF);
    if (sharp > 0.) fine = textureLod(lamGrain, g.p * 10., lodF);
  }

  // Relief of the bowl and of each loosened fragment.
  vec2 micro = (vec2(fine.g, fract(fine.g * 7.7)) - .5) * cz * sharp;
  vec3 L = glassSafe(glassToCar(g, g.sunLocal), g.n);
  vec3 H = glassSafe(g.eye + L, g.n);
  if (cabin) {
    float tw = dot(h.tilt + micro * 2., vec2(.45, .9));
    o.alpha = clamp(o.alpha + .03 * max(tw, 0.), 0., 1.);
    o.color += amb * .015 * max(-tw, 0.);
  } else {
    vec2 bend = dome + h.tilt * .07 + micro * .3;
    float moved = smoothstep(.002, .03, length(bend));
    if (moved > 0.) {
      vec3 nT = glassSafe(glassToCar(g, vec3(bend, 1.)), g.n);
      float c1 = clamp(dot(nT, g.eye), 0., 1.), c0 = clamp(dot(g.n, g.eye), 0., 1.);
      float F1 = .04 + .96 * pow(1. - c1, 5.), F0 = .04 + .96 * pow(1. - c0, 5.);
      #ifdef GLASS_MOBILE
      vec3 e0 = amb * .8, e1 = e0;
      #else
      vec3 e0 = glassEnv(g, reflect(-g.eye, g.n), .1), e1 = glassEnv(g, reflect(-g.eye, nT), .1);
      #endif
      o.color = max(o.color + (e1 * F1 - e0 * F0) * 1.6 * moved, o.color * .4);
      float sp = max(dot(nT, H), 0.);
      if (sp > .99) o.color += g.beam * pow(sp, 700.) * .8 * moved * step(0., g.sunLocal.z);
    }
  }

  float grit = mix(1., .4 + 1.2 * fine.a * (.5 + fine.g), sharp);
  float milk = h.halo * (.04 + .14 * gr.b) + h.haze * (.08 + .36 * gr.b) * (.75 + .35 * g.damage) + h.crush * .5 * grit;
  milk = clamp(milk, 0., .75);
  // Crazing: a fine irregular net through crushed glass.
  float craze = 0.;
  if (cz > 0.) craze = mix(.18 * cz, smoothstep(.5, .9, fine.r) * step(fract(fine.g * 3.1), cz * .9), sharp) * cz;
  float cover = clamp(h.cover + craze * .45 * (1. - h.cover), 0., 1.);
  if (cover + milk < 2e-3) return o;

  // Optics of one crack wall inside the glass.
  vec2 wn = vec2(-h.tang.y, h.tang.x);
  float twist = (h.rnd - .5) * 1.2 + .6 * sin(h.along * 23. + h.rnd * 40.) + .35 * sin(h.along * 67. + h.rnd * 11.);
  vec3 inc = normalize(vec3(-Vt, -1.));
  vec3 wall = normalize(vec3(wn, .1 + .4 * twist));
  if (dot(wall.xy, inc.xy) > 0.) wall.xy = -wall.xy;
  float ci = clamp(-dot(wall, inc), 0., 1.);
  float tir = 1. - smoothstep(.70, .80, ci);   // cosine of the critical angle for n = 1.52
  float fr4 = (1. - ci) * (1. - ci);
  float refl = mix(.05 + .55 * fr4 * fr4, 1., tir);

  float hk = dot(glassToCar(g, vec3(h.tang, 0.)), H) + .15 * twist;
  float glint = exp(-hk * hk * 40.);
  // Walls turn along their length, so each crack glints in stretches.
  float vary = clamp(.58 + .45 * sin(h.along * 31. + h.rnd * 50.) * sin(h.along * 13. + h.rnd * 20.) + (gr.b - .5) * .9 + (fract(h.rnd * 3.7) - .5) * .5, .15, 1.3);
  float lit = (.35 + .65 * refl) * vary;

  vec3 face, scat;
  float la;
  // A white card in the same light anchors crack brightness to the scene.
  vec3 card = amb + sun * .6;
  float cap = dot(card, LUMA) + 1e-4;
  if (!cabin) {
    float sunUp = max(g.sunLocal.z, 0.);
    vec3 rl = reflect(inc, wall);
    vec3 env = glassEnv(g, glassToCar(g, vec3(rl.xy, abs(rl.z) + .3)), .35);
    env = mix(vec3(dot(env, LUMA)), env, .45);
    face = env * (.35 + .75 * refl) * vary + amb * (.22 + .2 * refl) * vary + sun * (.08 + .16 * sunUp) * lit
         + g.beam * glint * .12 * (.25 + .75 * sunUp) * vary;
    face /= 1. + dot(face, LUMA) / (2.2 * cap);
    scat = (amb * .8 + sun * (.08 + .4 * sunUp)) * .55;
    la = cover * clamp(.4 + .5 * lit, 0., .9);
  } else {
    // From the cabin the walls pipe in light from outside.
    float fwd = clamp(dot(-g.eye, L), 0., 1.);
    fwd *= fwd; fwd *= fwd * fwd;
    vec3 env = glassEnv(g, -g.eye + glassToCar(g, vec3(wn * .5 * twist, .25)), .6);
    env = mix(vec3(dot(env, LUMA)), env, .45);
    face = env * (.2 + .4 * refl) * vary + amb * (.16 + .2 * refl) * vary + sun * .035 * lit
         + g.beam * (fwd * .12 + glint * .02) * vary;
    face /= 1. + dot(face, LUMA) / (1.1 * cap);
    scat = env * .35 + amb * .2 + sun * .02 + g.beam * fwd * .025;
    scat /= 1. + dot(scat, LUMA) / (.8 * cap);
    // Keep the road ahead readable: thin the haze and the densest web
    // where the driver looks, and never close the glass off.
    vec3 look = -g.eye;
    float sight = (1. - smoothstep(.1, .32, abs(look.z))) * (1. - smoothstep(.05, .2, abs(look.y + .03))) * step(look.x, 0.);
    milk = min(milk, .5) * (1. - .6 * sight);
    la = cover * clamp(.3 + .45 * lit, 0., .75) * (1. - .45 * sight);
  }
  face *= vec3(.93, 1., .97);

  o.color = o.color * (1. - milk) + scat * milk;
  o.alpha += milk * (1. - o.alpha);
  o.color = o.color * (1. - la) + face * la;
  o.alpha += la * (1. - o.alpha);
  return o;
}
`;
}
