import { ACROSS, FIELD } from "./lod-bake";
import { DATA_W, PRIM, VERT, VIEW } from "./lod-pack";
import { RANKS } from "./lod-skeleton";

export const VIEWS = 6;
export const BUDGET = { stems: 320, leaves: 720 };

// Distances in metres for a shrub of ordinary size.
export const LOD = {
  pruneFrom: 5, pruneTo: 11, keep: .32, fade: .1,
  // Bare crowns hand pruned twigs to the impostor and keep their
  // limbs as ribbons further out.
  limbFrom: 10, limbTo: 16, limbs: .13, limbEnd: 30,
  extraFrom: 4, extraTo: 6.5,
  farFrom: 11, farTo: 15, // leafy crowns crossfade here
  blend: .18, // half width of the crossfade between neighbouring views
  // grounding.ts follows this thinning.
  thinFrom: 34, thinKeep: .55, thinFade: .3,
  castNear: 44, castFar: 60, castFade: 20,
  // Load aimed for in one view: one per near quad plus `fill` per
  // steradian of card area.
  quads: 8500, fill: 4000,
  spare: 2.5,  // distance inside which the budget takes nothing
  most: 2.2,    // strongest pull of the budget
};
const f = (v: number) => v.toFixed(4);
const sm = (x: number, a: number, b: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
// In dense views distance counts for more beyond `spare`.
export const pressed = (l: number, p: number) => l > LOD.spare ? LOD.spare + (l - LOD.spare) * p : l;
// Rank below which primitives survive at LOD distance l.
export function keepAt(l: number, hybrid: boolean) {
  const k = 1 + LOD.fade + (LOD.keep - 1 - LOD.fade) * sm(l, LOD.pruneFrom, LOD.pruneTo);
  if (!hybrid) return k;
  const m = k + (LOD.limbs - k) * sm(l, LOD.limbFrom, LOD.limbTo);
  return m * (1 - sm(l, LOD.limbTo, LOD.limbEnd));
}
// The same under budget pressure `p`. Limbs give way more slowly.
export function keepUnder(l: number, p: number, hybrid: boolean, shift = 0) {
  const k = keepAt(pressed(l, p) + shift, hybrid);
  return hybrid && p > 1 ? Math.max(k, Math.min(LOD.limbs, keepAt(pressed(l, 1 + (p - 1) * .4) + shift, true))) : k;
}

export const INST_W = 6, INST_PER_ROW = 64;

export const varyings = /* glsl */ `
varying vec4 vLodA; // uv or (across, along), coverage exponent, kind
varying vec4 vLodB; // colour, aggregate
varying vec4 vLodC; // transfer
varying vec4 vLodD; // tangent (view), height
varying vec4 vLodE; // rough, trans, spec, leaf
varying vec4 vLodF; // per kind
flat varying vec3 vLodG; // snow, shade, seed
`;
export const vertexPars = /* glsl */ `
uniform highp sampler2D lodData;
uniform highp sampler2D lodInst;
uniform vec4 lodView;   // 2/viewport height, sprite base, bark base, spray base
uniform vec4 lodTune;   // near gain, min half width px, lod shift, far gain
uniform vec4 lodTune2;  // budget scale, far brightness, -, crispness
attribute vec4 lodChunk;
${varyings}
vec4 lodFetch(int i) { return texelFetch(lodData, ivec2(i & ${DATA_W - 1}, i >> ${Math.log2(DATA_W)}), 0); }
vec4 lodI(int s, int k) { return texelFetch(lodInst, ivec2((s & ${INST_PER_ROW - 1}) * ${INST_W} + k, s >> 6), 0); }
vec3 lodUnpack(float v) { float r = floor(v / 65536.); v -= r * 65536.; float g = floor(v / 256.); return vec3(r, g, v - g * 256.) / 255.; }
vec4 lodMat(float v, out float extra) {
  extra = mod(v, 32.); v = floor(v / 32.);
  float leaf = mod(v, 8.); v = floor(v / 8.);
  float spec = mod(v, 16.); v = floor(v / 16.);
  float tr = mod(v, 64.); v = floor(v / 64.);
  return vec4(v / 63., tr / 63., spec / 15., leaf / 7.);
}
vec3 lodSafe(vec3 v, vec3 fallback) { float l = dot(v, v); return l > 1e-12 ? v * inversesqrt(l) : fallback; }
vec3 lodRot;
vec3 lodW(vec3 p) { p.x *= lodRot.z; return vec3(p.x * lodRot.x + p.z * lodRot.y, p.y, p.z * lodRot.x - p.x * lodRot.y); }
vec3 lodL(vec3 p) { return vec3((p.x * lodRot.x - p.z * lodRot.y) * lodRot.z, p.y, p.x * lodRot.y + p.z * lodRot.x); }
vec3 lodOut, lodN, lodTan; vec4 lodT; bool lodShown; float lodSeat, lodLift, lodTrans, lodAgg;
float lodKeep(float L, bool hybrid) {
  float k = mix(${f(1 + LOD.fade)}, ${f(LOD.keep)}, smoothstep(${f(LOD.pruneFrom)}, ${f(LOD.pruneTo)}, L));
  if (!hybrid) return k;
  k = mix(k, ${f(LOD.limbs)}, smoothstep(${f(LOD.limbFrom)}, ${f(LOD.limbTo)}, L));
  return k * (1. - smoothstep(${f(LOD.limbTo)}, ${f(LOD.limbEnd)}, L));
}
vec3 lodGain(float base, float keep) {
  float g = clamp((keep - ${f(LOD.fade / 2)}) * ${f(RANKS)}, 0., ${f(RANKS - .001)});
  int gi = int(base + .5) + int(g);
  return mix(lodFetch(gi).xyz, lodFetch(gi + 1).xyz, fract(g));
}
vec3 lodPlace(vec3 p, vec3 scl, vec4 I2, float H, float gust) {
  vec3 o = lodW(p * scl);
  float y = max(o.y, 0.);
  o.xz += I2.xy * y;
  float rise = saturate(y / max(H, .3));
  o.xz += vec2(.012, .007) * gust * rise * rise * min(H, 3.) * .6;
  vec3 s = bushSeat(o, I2.zw, H);
  lodSeat = s.y - o.y;
  return s;
}
`;

// Shared placement. Leaves results in lod* globals.
export function place(range: number, shadow: boolean) {
  return /* glsl */ `
  int slot = int(lodChunk.x + .5), qi = int(position.z + .5);
  vec2 corner = position.xy;
  gl_Position = vec4(2., 2., 2., 1.);
  vLodA = vLodB = vLodC = vLodD = vLodE = vLodF = vec4(0.); vLodG = vec3(0.);
  lodOut = vec3(0.); lodN = vec3(0., 1., 0.); lodT = vec4(0., 0., 0., 1.); lodShown = false; lodLift = 0.; lodTan = vec3(0., 1., 0.); lodTrans = 0.; lodAgg = 1.;
  if (float(qi) < lodChunk.z) {
  vec4 I0 = lodI(slot, 0), I1 = lodI(slot, 1), I2 = lodI(slot, 2), I3 = lodI(slot, 3), I4 = lodI(slot, 4), I5 = lodI(slot, 5);
  lodRot = vec3(I1.xy, I1.z < 0. ? -1. : 1.);
  vec3 scl = vec3(abs(I1.z), I1.w, abs(I1.z));
  float dist = distance(bushEye.xz, I0.xz);
  float L0 = dist / I0.w, over = max(L0 - ${f(LOD.spare)}, 0.) * (lodTune2.x - 1.);
  float L = L0 + over + lodTune.z;
  float end = ${f(range)} * (.6 + .4 * I4.w);
  float cover = 1. - smoothstep(end * .72, end, dist);
  float left = mix(1., ${f(LOD.thinKeep)}, smoothstep(${f(LOD.thinFrom)}, ${f(range * .8)}, dist));
  float thin = saturate((left * ${f(1 + LOD.thinFade)} - I4.z) / ${f(LOD.thinFade)});
  cover *= thin * thin * (3. - 2. * thin);
  ${shadow ? `float castEnd = mix(${f(LOD.castNear)}, ${f(LOD.castFar)}, smoothstep(1.5, 5., I5.x));
  cover *= (1. - smoothstep(castEnd - ${f(LOD.castFade)}, castEnd, dist)) * smoothstep(.3, .8, I5.x);`
    : `cover *= smoothstep(.6, 1.8, dist);`}
  scl.xz *= min(1.12, inversesqrt(left));

  int at = int(lodChunk.y + .5);
  float mode = lodChunk.w;
  bool hybrid = I5.w > .5;
  float farW = hybrid ? 0. : smoothstep(${f(LOD.farFrom)}, ${f(LOD.farTo)}, L);
  float weight = 1. - farW, turnBy = 0.;
  vec4 P2 = vec4(0.);
  float kind = 3., rank = 0., keep = lodKeep(L, hybrid);
  if (hybrid && over > 0.) keep = max(keep, min(${f(LOD.limbs)}, lodKeep(L - over * .6, true)));
  if (mode > .5) {
    ${shadow ? `vec3 toEye = vec3(viewMatrix[0][2], viewMatrix[1][2], viewMatrix[2][2]);
    if (projectionMatrix[3][3] < .5) toEye = cameraPosition - I0.xyz;` : `vec3 toEye = cameraPosition - I0.xyz;`}
    vec2 eyeF = toEye.xz / max(length(toEye.xz), 1e-4);
    vec3 le = lodL(vec3(eyeF.x, 0., eyeF.y));
    float ang = mod(atan(le.x, le.z) / 6.2831853 * ${f(VIEWS)} + ${f(VIEWS)}, ${f(VIEWS)});
    float v0 = floor(ang), fr = ang - v0, pick;
    weight = ${shadow ? "1." : "hybrid ? lodGain(I5.z, keep).z : farW"};
    if (mode > 2.5) pick = mod(floor(ang + .5), ${f(VIEWS)});
    else {
      float b = smoothstep(${f(.5 - LOD.blend)}, ${f(.5 + LOD.blend)}, fr);
      bool odd = mod(v0, 2.) > .5, wantOdd = mode > 1.5;
      pick = odd == wantOdd ? v0 : mod(v0 + 1., ${f(VIEWS)});
      weight *= odd == wantOdd ? 1. - b : b;
    }
    at += int(pick + .5) * ${VIEW};
    turnBy = (ang - pick) / ${f(VIEWS)} * 6.2831853;
    turnBy -= 6.2831853 * floor(turnBy / 6.2831853 + .5);
  } else {
    at += qi * ${PRIM};
    P2 = lodFetch(at + 2);
    kind = floor(P2.z / 8.); rank = P2.z - kind * 8.;
    if (rank < 1.5) weight *= saturate((keep - rank) / ${f(LOD.fade)});
    else if (rank < 2.5) weight *= 1. - smoothstep(${f(LOD.extraFrom)}, ${f(LOD.extraTo)}, L);
  }

  if (weight * cover > .01) {
  lodShown = true;
  vec3 off, N, Tg;
  vec4 tr;
  float gust = sin(dot(I0.xz, vec2(.84, .47)) - 1.65 * bushWind) * smoothstep(0., 1., bushWind);
  float H = I5.x;
  #define LOD_PLACE(p) lodPlace(p, scl, I2, H, gust)
  #define LOD_PX(w) (max(-(V3 * ((w) - cameraPosition)).z, .05) * lodView.x / projectionMatrix[1][1])
  mat3 V3 = mat3(viewMatrix);
  float extra;
  vLodG = vec3(I4.x, I4.y, I3.w);
  vLodB = vec4(I3.rgb, 1.);
  float expo = weight * cover;

  if (kind > 2.5) {
    // ---- Impostor: one of several baked views on fitted bands.
    vec4 Hd = lodFetch(at), ends = lodFetch(int(I5.z + .5) + ${RANKS + 1});
    int vi = at + 1 + ((qi >> 1) * ${2 * ACROSS} + (qi & 1) + int(corner.x + .5) + int(corner.y + .5) * ${ACROSS}) * ${VERT};
    vec4 A = lodFetch(vi), B = lodFetch(vi + 2);
    tr = lodFetch(vi + 1);
    float c = cos(turnBy), s = sin(turnBy);
    mat2 R = mat2(c, -s, s, c);
    vec3 lp = A.xyz, tl = lodUnpack(B.z) * 2. - 1.;
    lp.xz = R * lp.xz; tl.xz = R * tl.xz; tr.xz = R * tr.xz;
    off = LOD_PLACE(lp);
    vec3 toC = cameraPosition - I0.xyz;
    Tg = normalize(lodW(tl));
    vec3 mixd = lodUnpack(B.w);
${shadow ? "" : `    if (mixd.z > .5) {
      // Stretch the sheet so a mat shows as much of its body as an
      // ellipsoid of its size would from this height above the slope.
      int gi = int(I5.z + .5);
      float ra = lodFetch(gi).w * scl.x, rb = lodFetch(gi + 1).w * scl.y, lean = lodFetch(gi + 2).w * scl.y / scl.x;
      float piv = lodFetch(gi + 3).w * scl.y, t0 = lodFetch(gi + 4).w * scl.y / scl.x;
      float dh = max(length(toC.xz), .1);
      vec2 eF = toC.xz / dh;
      float te = (toC.y - piv) / dh, tg = dot(I2.zw, eF) * .85, rel = te - tg;
      float want = sqrt(ra * ra * rel * rel + rb * rb) / max(sqrt(ra * ra * t0 * t0 + rb * rb), 1e-4) * (lean + t0);
      float have = lean + rel, along = dot(off.xz, eF);
      // Seen from below the slope the far rim still rises above the near.
      off.y -= (want - have) * along;
    }`}
    N = normalize(vec3(off.x, (off.y - H * .4) * .8, off.z) / max(I5.y, .3) + .45 * normalize(vec3(toC.x, 0., toC.z) + 1e-4) + vec3(0., .15, 0.));
    // One leaning axis would light the whole crown as a single limb.
    // Crowns fan out on every side, which an upright axis matches.
    lodTan = normalize(mix(Tg, vec3(0., 1., 0.), .8));
    // Bands laid along a mat meet the ground where its sprays do.
    vLodB.a = 1. - .06 * step(.5, mixd.z);
    vLodE = lodMat(Hd.w, extra);
    vLodE.y = mixd.y; vLodE.w = mixd.x;
    float body = hybrid ? mix(1., lodTune.w * ends.z, smoothstep(8., 30., dist) * (1. - mixd.x)) : ends.z;
    vLodA = vec4(A.w, B.x, ${shadow ? "cover" : "expo * body"}, ${shadow ? "3." : "hybrid ? 3. + .5 * (1. - weight) : 3."});
    vec3 g = lodUnpack(B.y) * 2. * lodTune2.y * ends.w * I3.rgb, c0 = lodUnpack(ends.x), c1 = lodUnpack(ends.y);
    vLodB.rgb = g * c0 * c0;
    vLodF = vec4(g * c1 * c1, Hd.z / scl.y * LOD_PX(I0.xyz + off));
  } else {
    vec4 P0 = lodFetch(at), P1 = lodFetch(at + 1), P4 = lodFetch(at + 4);
    tr = lodFetch(at + 3);
    vLodE = lodMat(P2.y, extra);
    vec3 col = lodUnpack(P2.x); col *= col;
    vec2 widen = rank < 1.5 ? lodGain(I5.z, keep).xy : vec2(1.);
    if (hybrid && dist > 8.) widen.x *= mix(1., lodFetch(int(I5.z + .5) + ${RANKS + 1}).z, smoothstep(8., 30., dist));
    vLodB.rgb *= col;
    if (kind < .5) {
      // ---- Stem: a ribbon facing the eye, shaded as a cylinder.
      bool tip = corner.y > .5;
      off = LOD_PLACE(tip ? P1.xyz : P0.xyz);
      vec3 W = I0.xyz + off;
      Tg = normalize(lodW((lodUnpack(tip ? P4.x : P2.w) * 2. - 1.) * scl) + vec3(0., 1e-5, 0.));
      vec3 V = normalize(cameraPosition - W);
      vec3 Sd = cross(Tg, V);
      float sl = length(Sd);
      Sd = sl > 1e-3 ? Sd / sl : vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
      float px = LOD_PX(W);
      float r = (tip ? P1.w : P0.w) * (scl.x + scl.y) * .5;
      // Thick limbs take less of the compensation than twigs.
      r *= mix(widen.x * lodTune.x, 1., smoothstep(.006, .02, r));
      float rpx = max(r / px, 1e-3), core = max(rpx, lodTune.y);
      float hw = core + .5 * smoothstep(lodTune.y, lodTune.y * 2., rpx);
      float s = corner.x * 2. - 1.;
      off += Sd * s * hw * px;
      N = lodSafe(cross(Sd, Tg), V);
      float len = length(P1.xyz - P0.xyz);
      vLodA = vec4(s * hw, P4.y + corner.y * len * P4.z, expo, 0.);
      vLodF = vec4(rpx, P4.w > .01 ? extra : 0., r * 3.14159 * P4.z, P4.w);
      vLodB.a = 1. - smoothstep(.6, 2.5, rpx);
    } else {
      vec3 b = LOD_PLACE(P0.xyz), t = LOD_PLACE(P1.xyz);
      vec3 ax = t - b;
      float al = max(length(ax), 1e-5);
      Tg = ax / al;
      vec3 W = I0.xyz + b + ax * .5;
      vec3 V = normalize(cameraPosition - W);
      vec3 face = cross(Tg, V); float fl = length(face);
      face = fl > 1e-3 ? face / fl : vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
      float px = LOD_PX(W), s = corner.x * 2. - 1.;
      if (kind > 1.5) {
        // ---- Twig spray: a shared baked module turning about its axis.
        int id = int(P0.w + .5);
        float ks = (scl.x + scl.y) * .5, wl = P1.w * ks;
        // Seen end-on, keep some of the spray's depth.
        float endOn = 1. - fl;
        vec3 up = cross(V, face);
        vec3 ext = ax + up * (endOn * endOn * wl * 1.2);
        vec3 o = b - (ext - ax) * .5;
        bool flip = (id & 2) != 0;
        vec3 c1 = lodUnpack(P4.x); c1 *= c1 * I3.rgb;
        {
          vec4 rc = lodFetch(int(lodView.w + .5) + (id >> 2));
          off = o + ext * corner.y + face * s * wl;
          N = V;
          float u = flip ? 1. - corner.x : corner.x;
          vLodA = vec4(rc.x + rc.z * u, rc.y + rc.w * corner.y, expo * P2.w * min(widen.x, 1.3) * lodTune.x, 2.);
          vLodF = vec4(c1, P4.y / scl.y * px);
        }
      } else {
        // ---- Leaf or foliage spray.
        bool tuft = extra > 2.5;
        vec3 sd = lodW(P4.xyz * scl) * widen.y;
        ax *= widen.y;
        float wl = max(length(sd), 1e-5);
        vec3 n0 = normalize(cross(sd, ax) + 1e-7);
        if (fl > 1e-3 && P1.w > 0.) {
          if (dot(face, sd) < 0.) face = -face;
          float edge = 1. - abs(dot(n0, V));
          sd = normalize(mix(sd / wl, face, P1.w * edge * edge) + 1e-6) * wl;
        }
        float cov = 1., minw = lodTune.y * px;
        if (wl < minw) { cov = wl / minw; sd *= minw / wl; }
        off = b + ax * corner.y + sd * s;
        vec3 Sd = sd / max(length(sd), 1e-6);
        N = lodSafe(cross(Sd, Tg), V);
        if (dot(N, V) < 0.) N = -N;
        vec3 outw = normalize(vec3(off.x, (off.y - H * .45) * .8 + .2, off.z) + 1e-4);
        float agg = extra > 1.5 && !tuft ? 0. : (1. - smoothstep(1., 5., wl / px)) * .8;
        float seedT = 0.;
        if (tuft) {
          // A spray of needles is a rounded tuft, lit as part of the
          // crown around it.
          vec3 tipT = lodUnpack(P4.w);
          seedT = tipT.z;
          tr.w = mix(tr.w, tipT.x, corner.y); tr.y = mix(tr.y, tipT.y * 2. - 1., corner.y);
          vec3 crownN = lodSafe(lodW(tr.xyz) + outw * .6 + vec3(0., .3, 0.), outw);
          vec3 face0 = dot(n0, crownN) < 0. ? -n0 : n0;
          vec3 dome = normalize(face0 * .8 + Sd * s * .5 + Tg * (corner.y - .3) * .7);
          N = normalize(mix(dome, crownN, .6));
          agg = max(agg, .35);
          vLodB.rgb *= mix(.9, 1.1, corner.y);
        } else N = normalize(mix(N, outw, .35 * vLodE.w));
        if (P0.w >= 0.) {
          int si = int(lodView.y + .5) + 2 * int(P0.w + .5);
          vec4 rc = lodFetch(si), gm = lodFetch(si + 1);
          vec2 cuv = corner;
          if (tuft && seedT > .5) { cuv.x = 1. - cuv.x; Sd = -Sd; }
          vLodA = vec4(rc.xy + rc.zw * cuv, expo * cov, tuft ? 1.1 : 1.);
          vLodB.rgb *= gm.rgb;
          vLodF = vec4(V3 * Sd, gm.a);
          vLodE.y = P2.w > .02 ? vLodE.y / P2.w : vLodE.y;
          if (P2.w <= .02) vLodF.w += 2.;
        } else vLodA = vec4(s, corner.y, expo * cov, 1.5);
        // Grounding recognises snow clumps only below aggregate .95.
        vLodB.a = agg;
      }
    }
  }
  lodAgg = kind > 2.5 ? 1. : vLodB.a;
  if (kind < 2.5) lodTan = Tg;
  lodTrans = kind > .5 && kind < 1.5 && vLodA.w < 1.25 && P2.w > .02 ? vLodE.y * P2.w : vLodE.y;
  lodOut = I0.xyz + off;
  lodN = N;
  lodT = vec4(lodW(tr.xyz), tr.w);
  vLodC = vec4(V3 * lodT.xyz, tr.w);
  vLodD = vec4(V3 * Tg, off.y - lodSeat);
  lodLift = max(1.2, .5 + I5.y);
  }
  }
`;
}

export const fragmentPars = /* glsl */ `
${varyings}
uniform sampler2D lodAtlas, lodSprite, lodSpriteN;
uniform highp sampler2DArray lodBark, lodBarkN;
uniform highp sampler2D lodData;
uniform vec4 lodView;
uniform vec4 lodTune;
uniform vec4 lodTune2;
vec3 lodSafe(vec3 v, vec3 fallback) { float l = dot(v, v); return l > 1e-12 ? v * inversesqrt(l) : fallback; }
float lodCover(float a, float e) { return abs(e - 1.) < .002 ? a : 1. - pow(1. - min(a, .99), e); }
float lodStem(float x, float rpx) {
  float core = max(rpx, lodTune.y);
  float soft = smoothstep(lodTune.y, lodTune.y * 2., rpx);
  return mix(min(1., rpx / core), saturate(core - abs(x) + .5), soft);
}
// Baked wood. Where texels are magnified, coverage is gathered back
// toward the centre of each twig so it reads as a line.
vec2 lodBaked(vec2 uv, float texels, float wood) {
  vec2 tx = texture2D(lodAtlas, uv, -.6).rg;
  float m = (1. - smoothstep(.5, 1.3, texels)) * wood * lodTune2.w;
  if (m > .01 && tx.r > .005) {
    float wide = texture2D(lodAtlas, uv, 1.6).r;
    float sharp = max(tx.r + (tx.r - wide) * 1.6, 0.) * .93;
    tx.r = mix(tx.r, min(sharp, 1.), m);
  }
  return tx;
}
// A spray: decoded from its distance field when magnified.
vec2 lodSpray(vec2 uv, float texels) {
  float lv = log2(max(texels, 1e-3)) - .4;
  vec2 tx = textureLod(lodAtlas, uv, clamp(lv, 1., 4.)).rg;
  float m = 1. - smoothstep(.6, 1.3, texels);
  if (m > 0.) {
    vec2 fl = textureLod(lodAtlas, uv, 0.).rg;
    float w = max(texels, .05);
    float sd = (fl.r - .5) * ${f(FIELD)};
    tx.r = mix(tx.r, saturate(sd / w + .5) * fl.g, m);
  }
  return tx;
}
`;

export const fragment = /* glsl */ `
float kind = vLodA.w;
vec3 T = normalize(vLodD.xyz + vec3(0., 1e-5, 0.));
vec3 N = bushSurface.normal;
float a;
vec3 col = vLodB.rgb;
bushSurface.roughness = vLodE.x; bushSurface.transmission = vLodE.y;
bushSurface.specular = vLodE.z; bushSurface.leaf = vLodE.w;
if (kind < .5) {
  float rpx = vLodF.x, core = max(rpx, lodTune.y);
  a = lodStem(vLodA.x, rpx);
  if (vLodB.a < .99) {
    vec3 V = normalize(-vViewPosition);
    vec3 S = cross(T, V); float sl = length(S);
    S = sl > 1e-3 ? S / sl : vec3(1., 0., 0.);
    float c = clamp(vLodA.x / core, -.97, .97);
    N = normalize(S * c + lodSafe(cross(S, T), V) * sqrt(1. - c * c));
    float bw = vLodF.w * smoothstep(1.5, 5., rpx);
    if (vLodF.y > .5 && bw > .01) {
      float layer = floor(vLodF.y + .5) - 1.;
      int gi = int(lodView.z + .5) + int(layer);
      vec4 g = texelFetch(lodData, ivec2(gi & ${DATA_W - 1}, gi >> ${Math.log2(DATA_W)}), 0);
      vec3 uv = vec3(asin(c) / 3.14159 * vLodF.z + vLodG.z, vLodA.y, layer);
      vec3 tx = texture(lodBark, uv).rgb;
      vec4 nm = texture(lodBarkN, uv);
      col *= mix(vec3(1.), min(tx * g.rgb, vec3(3.)), bw);
      vec2 d = (nm.xy * 2. - 1.) * bw;
      N = lodSafe(N + S * d.x + T * d.y, N);
      bushSurface.roughness = saturate(vLodE.x + (nm.b - g.a) * bw);
      bushSurface.ao = mix(1., nm.a, bw * .8);
    }
  }
} else if (kind < 1.25) {
  vec4 tx = texture2D(lodSprite, vLodA.xy);
  a = tx.a;
  if (a < .02) discard;
  vec4 nm = texture2D(lodSpriteN, vLodA.xy);
  col = min(col * tx.rgb, vec3(1.));
  vec2 d = nm.xy * 2. - 1.;
  bool plain = vLodF.w > 1.5;
  bushSurface.roughness = saturate(vLodE.x + nm.b - (plain ? vLodF.w - 2. : vLodF.w));
  if (!plain) bushSurface.transmission = saturate(vLodE.y * nm.a);
  if (kind > 1.05) {
    // Needles: a little relief from the sprite's own light and dark.
    vec4 soft = texture2D(lodSprite, vLodA.xy, 2.5);
    float rel = clamp(dot(tx.rgb, vec3(.3, .59, .11)) / max(dot(soft.rgb, vec3(.3, .59, .11)), 1e-3), .6, 1.6);
    col *= 1. + (rel - 1.) * .6;
    N = lodSafe(N + vLodF.xyz * d.x + T * d.y, N);
  } else N = lodSafe(N + vLodF.xyz * d.x * .7 + T * d.y * .7, N);
} else if (kind < 1.75) {
  a = smoothstep(0., .25, sin(3.14159 * saturate(vLodA.y)) - abs(vLodA.x));
} else {
  vec2 tx = kind < 2.5 ? lodSpray(vLodA.xy, vLodF.w) : lodBaked(vLodA.xy, vLodF.w, 1. - vLodE.w);
  if (kind > 3.001) {
    // A partial share arrives on the densest texels first, so it
    // reads as twigs and never as a veil.
    float g = min(1., (kind - 3.) * 2.4) * (1. - smoothstep(1., 2.5, vLodF.w));
    tx.r = mix(tx.r, min(1. / max(vLodA.z, .05), tx.r * tx.r * 2.6), g);
  }
  if (tx.r < .015) discard;
  a = tx.r;
  col = min(mix(col, vLodF.rgb, tx.g), vec3(1.));
  if (kind > 2.5 && vLodB.a < .97) {
    // Mats: bring out the relief between sprays that the coarse
    // light lattice and grazing views blur.
    float wide = texture2D(lodAtlas, vLodA.xy, 2.5).g;
    float rel = clamp((tx.g - wide) * 5., -1., 1.) * (1. - smoothstep(2., 5., vLodF.w));
    col *= 1. + .35 * rel;
    #ifdef BG_BAKED
    bgBaked = vec4(vLodA.xy * vec2(textureSize(lodAtlas, 0)) / 86., rel, 1.);
    #endif
  }
}
a = kind > 3.001 ? min(1., a * vLodA.z) : lodCover(a, vLodA.z);
if (a < .02) discard;
bushSurface.transfer = vLodC;
bushSurface.albedo = col;
bushSurface.normal = N;
bushSurface.tangent = T;
bushSurface.coverage = a;
bushSurface.height = vLodD.w;
bushSurface.snow = vLodG.x; bushSurface.shade = vLodG.y; bushSurface.seed = vLodG.z;
bushSurface.aggregate = vLodB.a;
`;
