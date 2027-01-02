import * as THREE from "three";
import { bushCrowns } from "../bush/grounding-grass";
import { canopyData, eachCrown, winterStand } from "../forest-shadows";
import type { Habitat, Site } from "../undergrowth-habitat";
import type { Layer, World } from "../world";
import { g5Hash, g5Noise, g5Random, g5Stony, smooth } from "./ground-field";
import { buildShapes, DETAIL, SHAPE_COUNT, shapeIndex, SHAPES, shapeVerts, TEXELS } from "./ground-shapes";
import { siteGrid, type Ground } from "./ground-sites";
import { groundStream, REC } from "./ground-stream";
import { loadR5Arrays, type R5Arrays } from "./optimize-textures";
import { surfaceGlsl, surfaceSun, useSurface } from "./surface";

// Fallen limbs, twigs, cones, bark flakes and half-buried stones in a
// few instanced draws. Wood gathers under crowns and stone collects at the
// foot of cuts. Visual only: nothing here collides.

export const DEBRIS_SETS = ["assets/stone-surface", "assets/bark-deadwood"];
// Linear mean albedo and mean occlusion of those sets.
const MEAN = [[.2635, .1676, .1008, .914], [.1903, .1525, .1179, .72]];

export const DEBRIS_CELL = 8;
const CELL = DEBRIS_CELL, END = 55, MID = 35.5, SMALL_END = 30, MIN = 13, FADE = 6;
// Contact shade fades out between these distances.
const SHADE_IN = 18, SHADE_OUT = 28;
// Nearest any part of a piece comes to the road centreline.
export const DEBRIS_CLEAR = 4.7;
// Candidates per cell. Low ranks are the large pieces seen from afar.
const LARGE = 16, SMALL = 110, SPLIT = .5, FINE = 14;

export const debrisReach = (rank: number) => rank < SPLIT
  ? END - (END - MID) * rank / SPLIT
  : SMALL_END - (SMALL_END - MIN) * (rank - SPLIT) / (1 - SPLIT);
export const debrisKeep = (d: number) => d >= MID ? Math.max(0, (END - d) / (END - MID) * SPLIT)
  : d >= SMALL_END ? SPLIT : Math.min(1, SPLIT + (SMALL_END - d) / (SMALL_END - MIN) * (1 - SPLIT));
// Distance inside which a large piece uses the fine mesh. Bigger stones
// hold it longer, so the swap moves their outline by few pixels.
export const debrisFine = (shape: number, size: number) => shape < 4 ? Math.max(FINE, 28 * size) : FINE;

export function loadDebris(world: World) {
  const task = Promise.all([loadR5Arrays(world, DEBRIS_SETS), canopyData(world)]);
  task.catch(() => {});
  return task;
}

// Crowns bucketed in 16 m bins: x, z, height, diameter.
export type Crowns = (x0: number, z0: number, size: number, pad: number) => number[];
export function crownIndex(data: DataView): Crowns {
  const bins = new Map<number, number[]>();
  eachCrown(data, (x, z, h, d) => {
    const k = Math.floor(x / 16) * 65536 + Math.floor(z / 16);
    const b = bins.get(k);
    if (b) b.push(x, z, h, d); else bins.set(k, [x, z, h, d]);
  });
  return (x0, z0, size, pad) => {
    const out: number[] = [];
    for (let i = Math.floor((x0 - pad) / 16); i <= Math.floor((x0 + size + pad) / 16); i++)
      for (let j = Math.floor((z0 - pad) / 16); j <= Math.floor((z0 + size + pad) / 16); j++) {
        const b = bins.get(i * 65536 + j);
        if (!b) continue;
        for (let k = 0; k < b.length; k += 4)
          if (b[k] > x0 - pad && b[k] < x0 + size + pad && b[k + 1] > z0 - pad && b[k + 1] < z0 + size + pad) out.push(b[k], b[k + 1], b[k + 2], b[k + 3]);
      }
    return out;
  };
}

// Pareto-like sizes: most pieces small, a few several times larger.
export const heavy = (u: number, lo: number, hi: number, alpha = 1.6) => {
  const top = 1 - (lo / hi) ** alpha;
  return lo / (1 - u * top) ** (1 / alpha);
};

const pick = <T,>(list: readonly T[], u: number) => list[Math.min(list.length - 1, Math.floor(u * list.length))];

// Linear albedos.
const STONES = [[.22, .165, .115], [.2, .168, .135], [.24, .175, .115], [.19, .155, .12], [.22, .185, .15]];
const WOODS = [[.115, .08, .055], [.095, .058, .036], [.14, .11, .082], [.08, .052, .035]];
const CONES = [[.16, .1, .065], [.14, .098, .07], [.18, .12, .078]];
const FLAKES = [[.19, .095, .05], [.14, .085, .058], [.13, .105, .088]];

interface Anchor { x: number; z: number; spread: number; weight: number; conifer: boolean; tone: number; dx: number; dz: number; heading: number }

const gauss = (q: () => number) => (q() + q() + q() - 1.5) * 1.6;

export function plantDebris(land: Habitat, ground: Ground, crowns: Crowns, ci: number, cj: number, upTo = 1.01) {
  const x0 = ci * CELL, z0 = cj * CELL;
  const at = siteGrid(land, x0, z0, CELL);
  if (!at) return new Float32Array(0);
  const mid = at(x0 + CELL / 2, z0 + CELL / 2);
  if (mid && mid.distance > 40) return new Float32Array(0);
  const trees = crowns(x0, z0, CELL, 8);
  const bushes = bushCrowns(land.world, x0, z0, CELL);
  const H = land.world.height;
  const r = g5Random(g5Hash(ci, cj, 808));

  const woods: Anchor[] = [], rocks: Anchor[] = [];
  const weigh = (x: number, z: number, spread: number, gate: number) => {
    const tone = r(), heading = r() * 6.283;
    const t = at(x, z);
    if (!t) return;
    let wood = .06 + .12 * t.brush + .5 * smooth(t.shade, .08, .45), conifer = false, best = 0;
    for (let k = 0; k < trees.length; k += 4) {
      const R = Math.max(3, trees[k + 3] * .8) + 2.5, d = Math.hypot(x - trees[k], z - trees[k + 1]);
      if (d > R * 1.4) continue;
      const w = (1 - smooth(d, R * .3, R * 1.4)) * Math.min(1, .4 + trees[k + 2] / 14);
      wood += w;
      if (w > best) {
        best = w;
        const kind = winterStand(trees[k], trees[k + 1], trees[k + 2], trees[k + 3], t.s);
        conifer = !kind.pale && !kind.creek;
      }
    }
    for (let k = 0; k < bushes.length; k += 4)
      if (Math.hypot(x - bushes[k], z - bushes[k + 1]) < bushes[k + 2] + 1.5) wood += .15;
    const s = Math.hypot(t.gx, t.gz);
    let ux = t.gx / (s || 1), uz = t.gz / (s || 1);
    if (s < .1) {
      const bx = H(x + 4, z) - H(x - 4, z), bz = H(x, z + 4) - H(x, z - 4), l = Math.hypot(bx, bz) || 1;
      ux = bx / l; uz = bz / l;
    }
    // Stone gathers where a steep face eases off below it.
    const h0 = H(x, z), face = Math.max((H(x + ux * 4, z + uz * 4) - h0) / 4, (H(x + ux * 9, z + uz * 9) - h0) / 9);
    const toe = smooth(face, .35, .8) * (1 - .6 * smooth(s, .8, 1.4));
    const stony = g5Stony(x, z);
    const rock = (.05 + .6 * stony + 1.1 * toe + .25 * smooth(s, .4, .9)) * (1 - .55 * t.meadow);
    const fall = smooth(g5Noise(x / 11, z / 11, 82), .3, .7);
    // Each anchor is on or off, which leaves clean gaps between tangles.
    const vigour = .5 + 1.2 * ((gate * 7.31) % 1);
    const base = { x, z, spread, conifer, tone, dx: -ux || 1e-3, dz: -uz, heading };
    const w = Math.min(1.4, wood) * (.3 + 1.1 * fall);
    if (gate < .25 + .75 * w) woods.push({ ...base, weight: w * vigour });
    const g2 = (gate * 3.77) % 1;
    if (g2 < .2 + .8 * rock) rocks.push({ ...base, weight: Math.min(1.5, rock) * vigour });
  };
  for (let k = 0; k < trees.length && k < 4 * 12; k += 4) {
    const q = g5Random(g5Hash(Math.round(trees[k] * 4), Math.round(trees[k + 1] * 4), 800 + ((ci * 7 + cj * 13) & 255)));
    for (let n = 0; n < 3; n++) {
      const a = q() * 6.283, d = .8 + (.2 + .8 * q()) * Math.max(2.5, trees[k + 3] * .7), sp = .6 + 1.2 * q(), gate = q();
      const x = trees[k] + Math.cos(a) * d, z = trees[k + 1] + Math.sin(a) * d;
      if (x > x0 && x < x0 + CELL && z > z0 && z < z0 + CELL) weigh(x, z, sp, gate);
    }
  }
  for (let k = 0; k < 7; k++) weigh(x0 + r() * CELL, z0 + r() * CELL, .4 + 1.5 * r() ** 1.5, r());
  const total = (l: Anchor[]) => l.reduce((s, a) => s + a.weight, 0);
  const W = total(woods), S = total(rocks);
  if (W + S <= 0) return new Float32Array(0);
  const choose = (l: Anchor[], sum: number, u: number) => {
    let v = u * sum;
    for (const a of l) if ((v -= a.weight) <= 0) return a;
    return l[l.length - 1];
  };
  // Expected pieces per cell.
  const wantWood = Math.min(1, W / 4), wantRock = Math.min(1, S / 5);

  const out: number[] = [];
  const slope = { x: 0, z: 0 };
  const fold = (v: number) => { const w = Math.abs(v) % (2 * CELL); return w < CELL ? w : 2 * CELL - w; };
  for (let k = 0; k < LARGE + SMALL; k++) {
    const large = k < LARGE;
    const rank = large ? (k + .5) / LARGE * SPLIT : SPLIT + (k - LARGE + .5) / SMALL * (1 - SPLIT);
    if (rank > upTo) break;
    const q = g5Random(g5Hash(ci, cj, 5000 + k));
    const isStone = q() < (large ? .45 : .35);
    if (q() > (isStone ? wantRock : wantWood)) continue;
    const A = isStone ? choose(rocks, S, q()) : choose(woods, W, q());
    const size = q(), form = q(), yaw0 = q(), tone = q(), lum = q(), seed = q();
    const g1 = gauss(q), g2 = gauss(q);
    let x: number, z: number;
    if (q() < .15) { x = x0 + q() * CELL; z = z0 + q() * CELL; }
    else {
      // Stone strings out downhill; wood lies where it fell.
      const sp = A.spread * (large ? 1.3 : 1), along = g1 * sp * (isStone ? 1.6 : 1.1), across = g2 * sp * (isStone ? .7 : 1);
      x = x0 + fold(A.x + A.dx * along - A.dz * across - x0); z = z0 + fold(A.z + A.dz * along + A.dx * across - z0);
    }
    const t: Site | null = at(x, z);
    if (!t || t.distance > 38) continue;
    // Within each class the biggest pieces tend to rank first.
    const tier = large ? 1 - rank / SPLIT : 1 - (rank - SPLIT) / (1 - SPLIT);
    const u = Math.min(.999, .6 * size + .4 * tier);

    let shape: number, L: number, sy = 1, sz = 1, col: readonly number[];
    const shared = q() < .6 ? A.tone : tone;
    if (isStone) {
      if (t.slope > 1.4) continue;
      shape = pick(SHAPES.stone, form);
      L = large ? heavy(u, .22, .85, 1.2) : heavy(u, .1, .28, 1.5);
      // Small stones lie flatter, so they do not read as dark pebbles.
      sy = (large ? .8 : .65) + .5 * q(); sz = .8 + .4 * q();
      col = pick(STONES, shared);
    } else {
      if (t.slope > 1.1) continue;
      const c = q();
      if (large) {
        shape = pick(SHAPES.limb, form);
        L = heavy(u, .7, 2.4, 1.3);
        // Long limbs are slimmer for their length, well short of a log.
        sy = sz = (.85 + .45 * q()) * Math.min(1.15, 1.3 / L ** .5);
        col = pick(WOODS, shared);
      } else if (A.conifer && c < .4) {
        shape = pick(SHAPES.cone, form); L = .12 + .07 * u; col = pick(CONES, tone);
      } else if (A.conifer && c < .62) {
        shape = pick(SHAPES.flake, form); L = heavy(u, .1, .24); col = pick(FLAKES, shared);
      } else if (c < (A.conifer ? .72 : .3)) {
        shape = pick(SHAPES.twigs, form); L = .8 + .7 * u; sy = 1.3; col = pick(WOODS, shared);
      } else {
        shape = pick(SHAPES.twig, form); L = heavy(u, .4, 1); sy = sz = 1 + .5 * q(); col = pick(WOODS, shared);
      }
    }
    // Snow buries the small stuff; a few limbs and stones stay proud.
    if (t.snow > .05 && q() < t.snow * (large ? (isStone ? .85 : .6) : 1.1)) continue;

    let inside = false;
    for (let b = 0; b < trees.length; b += 4) if (Math.hypot(x - trees[b], z - trees[b + 1]) < .35 + .02 * trees[b + 2] + L * .4) { inside = true; break; }
    if (inside) continue;

    let dist = t.distance;
    const half = L * .55;
    if (dist < 9 + half) { const road = land.world.nearest(x, z); if (road) dist = road.distance; }
    if (dist - half < DEBRIS_CLEAR + (large ? .4 : .1)) continue;
    t.distance = dist;
    if (!land.clearOf(x, z, t, half, false)) continue;

    // Pieces of one fall share a rough heading; some limbs on a slope
    // come to rest across it.
    let yaw = yaw0 * 6.283;
    if (!isStone && large) {
      if (seed < .35) yaw = A.heading + (yaw0 - .5) * 1.4;
      else if (seed < .55 && Math.hypot(t.gx, t.gz) > .3) yaw = Math.atan2(t.gx, t.gz) + (yaw0 - .5) * 1.6;
    }
    const near = dist < 26;
    let y = near ? ground(x, z, slope) : t.y;
    let gx = near ? slope.x : t.gx, gz = near ? slope.z : t.gz;
    if (large && near) {
      // Rest long pieces on both ends.
      const cx = Math.cos(yaw), cz = Math.sin(yaw), e = L * .4;
      const ya = ground(x + cx * e, z + cz * e), yb = ground(x - cx * e, z - cz * e);
      const fix = (ya - yb) / (2 * e) - (gx * cx + gz * cz);
      gx += fix * cx; gz += fix * cz;
      const chord = (ya + yb) / 2;
      y = isStone ? Math.min(y, chord) : (Math.min(y, chord) + chord) / 2;
    }
    const l = isStone ? (.85 + .3 * lum + (large ? 0 : .1)) * (1 - .06 * t.shade) : (.8 + .4 * lum) * (1 - .12 * t.shade);
    out.push(x, y, z, yaw, L, L * sy, L * sz, shape, col[0] * l, col[1] * l, col[2] * l, t.snow, rank, gx, gz, seed);
  }
  return new Float32Array(out);
}

const f = (v: number) => v.toFixed(4);

const vertexPars = /* glsl */ `
uniform vec3 g8Eye;
uniform highp sampler2D g8Shapes;
varying vec4 vG8Uv;    // uv, layer, accent
varying vec4 vG8Tint;  // albedo, snow
varying vec3 vG8Info;  // occlusion, height above soil, up
varying vec3 vG8Loc;   // position on the piece, in tiles
varying vec3 vG8Ax;    // normal on the piece
`;

const common = /* glsl */ `
vec4 gA = instanceMatrix[0], gB = instanceMatrix[1], gC = instanceMatrix[2], gD = instanceMatrix[3];
float gDist = distance(g8Eye.xz, gA.xz);
float gReach = gD.x < ${f(SPLIT)} ? ${f(END)} - ${f((END - MID) / SPLIT)} * gD.x
  : ${f(SMALL_END)} - ${f((SMALL_END - MIN) / (1 - SPLIT))} * (gD.x - ${f(SPLIT)});
float gLive = clamp((gReach - gDist) / ${f(FADE)}, 0., 1.);
int gRow = int(gB.w + .5);
float gc = cos(gA.w), gs = sin(gA.w);
`;

const place = common + /* glsl */ `
int gCol = int(position.x + .5) * ${TEXELS};
int gAt = gRow + int(position.y + .5);
vec4 s0 = texelFetch(g8Shapes, ivec2(gCol, gAt), 0);
vec4 s1 = texelFetch(g8Shapes, ivec2(gCol + 1, gAt), 0);
vec4 s2 = texelFetch(g8Shapes, ivec2(gCol + 2, gAt), 0);
vec3 gS = gB.xyz * mix(.35, 1., gLive);
// Thin wood keeps about a pixel of width in the distance.
if (s2.z > .5 && s2.z < 1.5 && gRow < 10) gS.y *= 1. + clamp((gDist - 10.) / 25., 0., 1.);
// Each piece sits at its own depth in the soil, deeper under snow.
float gSink = gB.y * ((gRow < 4 ? .03 + .1 * fract(gD.w * 13.7) : gRow >= 10 && gRow < 12 ? .06 : .004) + (gRow < 4 ? .12 : .03) * gC.w);
vec3 gL = s0.xyz * gS - vec3(0., gSink, 0.);
// Tip each stone its own way.
if (gRow < 4) gL.y += dot(gL.xz, vec2(fract(gD.w * 5.3), fract(gD.w * 9.1)) - .5) * .5;
vec2 gO = vec2(gL.x * gc - gL.z * gs, gL.x * gs + gL.z * gc);
vec3 gP = gA.xyz + vec3(gO.x, gL.y + dot(gD.yz, gO) - (1. - gLive) * .1 * gB.x, gO.y);
vec4 mvPosition = viewMatrix * vec4(gP, 1.);
gl_Position = gLive <= 0. ? vec4(2., 2., 2., 1.) : projectionMatrix * mvPosition;
vec3 gN = s1.xyz / max(gS, vec3(1e-3));
gN = vec3(gN.x * gc - gN.z * gs, gN.y, gN.x * gs + gN.z * gc);
gN = normalize(gN + vec3(0., 1e-5, 0.));
gN = normalize(gN - vec3(gD.y, 0., gD.z) * gN.y);
// Small or distant stones lean their shading toward the ground's, so
// their shaded flanks do not collapse into dark specks.
float gSmall = gRow < 4 ? max(1. - smoothstep(.15, .4, gB.x), smoothstep(10., 30., gDist)) : 0.;
gN = normalize(gN + vec3(-gD.y, 1., -gD.z) * .5 * gSmall);
vNormal = normalize(mat3(viewMatrix) * gN);
// Scans keep their real size whatever the piece measures.
vec2 gUv = s2.z > 1.5 ? s2.xy : s2.xy * gB.x * (s2.z < .5 ? 1.3 : 1.2) + gD.w * 7.;
vG8Uv = vec4(gUv, s2.z, s1.w);
vG8Tint = gC;
vG8Info = vec3(s0.w, gL.y / max(gB.x, .05) + .08 * gSmall, gN.y);
vG8Loc = gL * 1.2 + gD.w * 7.;
vG8Ax = s1.xyz;
`;

// Footprint of each shape for its contact shade: half length, half
// width, height, strength.
const FOOT = [[.42, .34, .36, 1], [.42, .36, .24, .9], [.46, .37, .38, 1], [.4, .28, .42, 1],
  [.45, .04, .05, .6], [.46, .05, .08, .7], [.42, .06, .06, .35], [.45, .045, .06, .55],
  [.44, .05, .05, .5], [.44, .05, .05, .5], [.46, .3, .4, .9], [.46, .25, .35, .9],
  [.45, .28, .08, .6], [.45, .28, .06, .6], [.5, .45, .05, .2], [.4, .35, .05, .2]];

const decalPars = /* glsl */ `
uniform vec3 g8Eye, g8Sun;
const vec4 G8_FOOT[16] = vec4[16](${FOOT.map(m => `vec4(${m.map(f).join(",")})`).join(",")});
varying vec4 vG8Q;   // local position in metres, half extents
varying vec4 vG8Cast; // shadow offset in local metres, strength, softness
`;

const decalPlace = common + /* glsl */ `
vec4 gF = G8_FOOT[gRow];
vec2 gE = vec2(gF.x * gB.x, gF.y * gB.z);
float gH = gF.z * gB.y;
vec2 gAway = -g8Sun.xz / max(g8Sun.y, .3) * gH * .8;
float gAl = length(gAway);
if (gAl > gH * 2.2) gAway *= gH * 2.2 / gAl;
vec2 gCast = vec2(gAway.x * gc + gAway.y * gs, -gAway.x * gs + gAway.y * gc);
float gSoft = .02 + .4 * min(gE.x, gE.y) + .15 * gH;
vec2 gLo = -gE - gSoft + min(gCast, 0.), gHi = gE + gSoft + max(gCast, 0.);
vec2 gQ = mix(gLo, gHi, position.xz * .5 + .5);
vec2 gO = vec2(gQ.x * gc - gQ.y * gs, gQ.x * gs + gQ.y * gc);
vec3 gP = gA.xyz + vec3(gO.x, dot(gD.yz, gO) + .01, gO.y);
vec4 mvPosition = viewMatrix * vec4(gP, 1.);
float gOn = gLive * (1. - smoothstep(${f(SHADE_IN)}, ${f(SHADE_OUT)}, gDist));
gl_Position = gOn <= 0. ? vec4(2., 2., 2., 1.) : projectionMatrix * mvPosition;
// Test depth a little nearer so uneven soil does not cut the patch.
vec4 gNear = projectionMatrix * vec4(mvPosition.xyz * (1. - min(.2, (.06 + .25 * gE.x) / max(-mvPosition.z, .2))), 1.);
if (gOn > 0.) gl_Position.z = gNear.z / gNear.w * gl_Position.w;
vNormal = normalize(mat3(viewMatrix) * normalize(vec3(-gD.y, 1., -gD.z)));
vG8Q = vec4(gQ, gE);
// Small pieces cast a fainter shade.
vG8Cast = vec4(gCast, gF.w * gOn * (gRow < 4 ? mix(.55, 1., smoothstep(.04, .15, gH)) : 1.), gSoft);
`;

const decalFrag = /* glsl */ `
varying vec4 vG8Q;
varying vec4 vG8Cast;
float g8Blob(vec2 q, vec2 e, float soft) {
  float r = min(e.x, e.y);
  vec2 d = max(abs(q) - (e - r), 0.);
  return 1. - smoothstep(r * .6, r + soft, length(d));
}
`;

// Blobs come before lighting, so empty corners skip the shadow lookups.
const decalMask = /* glsl */ `
float g8K = vG8Cast.z, g8Soft = vG8Cast.w;
float g8Contact = g8Blob(vG8Q.xy, vG8Q.zw, g8Soft);
float g8Shade = max(max(g8Blob(vG8Q.xy - vG8Cast.xy, vG8Q.zw * .9, g8Soft), g8Blob(vG8Q.xy - vG8Cast.xy * .5, vG8Q.zw, g8Soft)), .5 * g8Contact);
if (g8K * max(g8Contact, g8Shade) < .01) discard;
`;

const decalOut = /* glsl */ `
{
  vec3 ind = reflectedLight.indirectDiffuse, dir = reflectedLight.directDiffuse;
  vec3 lit = ind * (1. - .6 * g8K * g8Contact) + dir * (1. - .75 * g8K * g8Shade);
  gl_FragColor = vec4(clamp(lit / max(ind + dir, vec3(1e-4)), 0., 1.), 1.);
}
`;

const fragPars = /* glsl */ `
uniform highp sampler2DArray g8Color, g8Normal, g8Arm;
uniform float g8Wet;
varying vec4 vG8Uv;
varying vec4 vG8Tint;
varying vec3 vG8Info;
varying vec3 vG8Loc;
varying vec3 vG8Ax;
const vec4 G8_MEAN[2] = vec4[2](${MEAN.map(m => `vec4(${m.map(f).join(",")})`).join(",")});
`;

const fragColor = /* glsl */ `
float g8Kind = floor(vG8Uv.z + .5);
vec2 g8Uv = vG8Uv.xy, g8dx = dFdx(vG8Uv.xy), g8dy = dFdy(vG8Uv.xy);
vec3 g8lx = dFdx(vG8Loc), g8ly = dFdy(vG8Loc);
if (g8Kind < .5) {
  // Project stone along its dominant axis, with a ragged border.
  vec3 ax = abs(vG8Ax) + .08 * sin(vG8Loc.yzx * 23.);
  if (ax.y > max(ax.x, ax.z) * .8) { g8Uv = vG8Loc.xz; g8dx = g8lx.xz; g8dy = g8ly.xz; }
  else if (ax.x > ax.z) { g8Uv = vG8Loc.zy; g8dx = g8lx.zy; g8dy = g8ly.zy; }
  else { g8Uv = vG8Loc.xy; g8dx = g8lx.xy; g8dy = g8ly.xy; }
}
vec3 g8px = dFdx(-vViewPosition), g8py = dFdy(-vViewPosition);
float g8Layer = min(g8Kind, 1.);
vec4 g8Mean = G8_MEAN[int(g8Layer)];
R5Surface g8S = r5Plain(g8Uv, g8dx, g8dy);
vec3 g8N = normal;
vec3 g8C;
vec3 g8Arm3 = vec3(g8Mean.w, .85, .5);
if (g8Kind > 1.5) {
  // Overlapping scales in a spiral.
  vec2 q = vec2(vG8Uv.x * 9. + vG8Uv.y * 3., vG8Uv.y * 7.);
  q.x += .5 * mod(floor(q.y), 2.);
  vec2 c = fract(q) - .5;
  float scale = 1. - smoothstep(.25, .6, abs(c.x) * 1.1 + abs(c.y + .1));
  float aa = 1. - smoothstep(.3, .8, 8. * max(length(g8dx), length(g8dy)));
  scale = mix(.5, scale, aa);
  g8C = vG8Tint.rgb * mix(.5, 1.35, scale) * mix(vec3(1.), vec3(1.15, 1.1, 1.05), vG8Uv.w);
  g8Arm3.r = g8Mean.w * mix(.6, 1.1, scale);
} else {
  vec3 tex = r5Sample(g8Color, g8Layer, g8S).rgb / g8Mean.rgb;
  g8Arm3 = r5Sample(g8Arm, g8Layer, g8S).rgb;
  g8Arm3.b = clamp(g8Arm3.b, 0., 1.);
  if (g8Kind < .5) {
    // Crisper facets than the coarse mesh carries.
    vec3 fn = cross(g8px, g8py);
    float fl = dot(fn, fn);
    if (fl > 1e-24) { fn *= inversesqrt(fl); if (dot(fn, normal) < 0.) fn = -fn; g8N = normalize(mix(normal, fn, .6)); }
    tex = mix(vec3(dot(tex, vec3(.3, .6, .1))), tex, .8);
  } else {
    // Coarser bark and stripped, paler streaks along the grain.
    tex = clamp(1. + 1.7 * (tex - 1.), .25, 2.6);
    float strip = r5Sample(g8Arm, 1., r5Plain(g8Uv * vec2(.5, .16) + .61, g8dx * vec2(.5, .16), g8dy * vec2(.5, .16))).r;
    float bare = smoothstep(.74, .84, strip + .15 * (g8Arm3.b - .5));
    tex *= mix(vec3(.82, .8, .8), vec3(1.45, 1.38, 1.3), bare);
    g8Arm3.r = clamp(g8Mean.w + 1.5 * (g8Arm3.r - g8Mean.w), 0., 1.);
  }
  g8C = vG8Tint.rgb * clamp(tex, 0., 3.);
  if (g8Kind < .5) {
    // Weathering and lichen in broad blotches.
    float blot = r5Sample(g8Arm, 1., r5Plain(g8Uv * .23 + .37, g8dx * .23, g8dy * .23)).r;
    float lich = smoothstep(.74, .86, blot) * smoothstep(.2, .8, vG8Info.z);
    g8C *= mix(.75, 1.2, smoothstep(.55, .9, blot));
    g8C = mix(g8C, g8C * vec3(.85, .95, .7), lich * .6);
  }
  g8C = mix(g8C, vG8Tint.rgb * vec3(1.5, 1.3, 1.05), vG8Uv.w * .6);
  mat3 fr = r5Frame(g8N, g8px, g8py, g8dx, g8dy);
  vec3 mn = r5Normal(g8Normal, g8Layer, g8S);
  if (g8Kind > .5) mn.xy *= 1.8;
  g8N = normalize(fr * mn);
}
// Soil and contact shade at the foot.
float g8Foot = smoothstep(-.03, g8Kind < .5 ? .22 : .03, vG8Info.y + (g8Kind < .5 ? .25 : .06) * (g8Arm3.b - .5));
g8C *= mix(g8Kind < .5 ? vec3(.74, .64, .54) : vec3(.75, .7, .66), vec3(1.), g8Foot);
float g8Snow = smoothstep(.45, .8, vG8Info.z + .5 * (g8Arm3.b - .5) + .4 * (vG8Tint.a - .6)) * smoothstep(.15, .6, vG8Tint.a);
g8C = mix(g8C, vec3(.72, .75, .8), g8Snow);
diffuseColor.rgb = g8C * (1. - .35 * g8Wet);
float g8Ao = vG8Info.x * mix(g8Kind < .5 ? .68 : .6, 1., g8Foot) * clamp(g8Arm3.r / g8Mean.w, .4, 1.1);
`;

const worldPos = `
  #if defined( USE_ENVMAP ) || defined( DISTANCE ) || defined ( USE_SHADOWMAP ) || defined ( USE_TRANSMISSION ) || NUM_SPOT_LIGHT_COORDS > 0
  vec4 worldPosition = vec4(gP + vec3(0., .05, 0.), 1.);
  #endif`;
const shadowLift = `
  #include <shadowmap_vertex>
  #if defined(USE_SHADOWMAP) && NUM_DIR_LIGHT_SHADOWS > 0
    vDirectionalShadowCoord[0].z -= .12 / 369.5;
  #endif`;

// Large pieces near a tile as [x, z, radius, ...], so grass makes room.
export type Clearings = (x0: number, z0: number, size: number) => number[];

export function debris(world: World, land: Habitat, ground: Ground, [maps, data]: [R5Arrays, DataView]): Layer & { clearings: Clearings } {
  // Every level of detail shares one table, coarser rows below the fine.
  const width = shapeVerts(DETAIL[0]) * TEXELS * 4, table = new Float32Array(width * SHAPE_COUNT * DETAIL.length);
  DETAIL.forEach((d, n) => {
    const src = buildShapes(d), w = shapeVerts(d) * TEXELS * 4;
    for (let r = 0; r < SHAPE_COUNT; r++) table.set(src.subarray(r * w, r * w + w), (n * SHAPE_COUNT + r) * width);
  });
  const shapes = new THREE.DataTexture(table, width / 4, SHAPE_COUNT * DETAIL.length, THREE.RGBAFormat, THREE.FloatType);
  shapes.needsUpdate = true;
  const uniforms = {
    g8Eye: { value: world.camera.position }, g8Shapes: { value: shapes }, g8Wet: world.wetness,
    g8Color: { value: maps.color }, g8Normal: { value: maps.normal }, g8Arm: { value: maps.arm },
  };
  // One program for every batch; the coarser ones filter fewer shadow taps.
  const make = (taps: number) => {
    const material = new THREE.MeshStandardMaterial({ roughness: 1, metalness: 0 });
    material.name = "Ground debris";
    material.userData.foliageTaps = taps;
    material.customProgramCacheKey = () => "g8-debris";
    material.onBeforeCompile = shader => {
      Object.assign(shader.uniforms, uniforms);
      shader.vertexShader = vertexPars + shader.vertexShader
        .replace("#include <defaultnormal_vertex>", "vec3 transformedNormal = vec3(0., 1., 0.);")
        .replace("#include <project_vertex>", place)
        .replace("#include <worldpos_vertex>", worldPos)
        .replace("#include <shadowmap_vertex>", shadowLift);
      let src = surfaceGlsl({ steps: 0, shadowSteps: 0 }) + fragPars + shader.fragmentShader
        .replace("#include <normal_fragment_begin>", "")
        .replace("#include <map_fragment>", "#include <normal_fragment_begin>\n" + fragColor)
        .replace("#include <roughnessmap_fragment>", "float roughnessFactor = clamp(mix(max(g8Arm3.g, .85), .7, g8Snow) - .3 * g8Wet, .35, 1.);")
        .replace("#include <normal_fragment_maps>", "normal = g8N;")
        .replace("#include <aomap_fragment>", "reflectedLight.indirectDiffuse *= g8Ao; reflectedLight.indirectSpecular *= g8Ao * .25; reflectedLight.directSpecular *= .5;");
      if (useSurface) src = surfaceSun(src, `if (directLight.color != vec3(0.))
    directLight.color *= r5MicroShadow(g8Arm3.r, dot(geometryNormal, directLight.direction), .6, g8Mean.w) * mix(g8Kind < .5 ? .7 : .6, 1., g8Foot);`);
      shader.fragmentShader = src;
    };
    return material;
  };
  const material = make(4), cheap = make(2);

  const capacity = 4000;
  // Large pieces up close, large pieces farther off, then small pieces.
  const batches = DETAIL.map((d, n) => {
    const count = shapeVerts(d), geometry = new THREE.BufferGeometry();
    const pos = new Float32Array(count * 3), nrm = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) { pos[i * 3] = i; pos[i * 3 + 1] = n * SHAPE_COUNT; nrm[i * 3 + 1] = 1; }
    geometry.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    geometry.setAttribute("normal", new THREE.BufferAttribute(nrm, 3));
    geometry.setIndex(shapeIndex(d));
    const m = new THREE.InstancedMesh(geometry, n ? cheap : material, capacity);
    m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    m.name = ["Ground debris", "Ground debris far", "Ground debris small"][n];
    m.count = 0;
    m.frustumCulled = false;
    m.receiveShadow = true;
    world.scene.add(m);
    return m;
  });
  // The stream fills this holder; records are dealt out to the batches.
  const mesh = new THREE.InstancedMesh(new THREE.BufferGeometry(), material, capacity);
  // Soft contact shade and a short cast shadow under each piece. It is
  // lit like the soil, so it adds no second shadow inside tree shade.
  const shadeMat = new THREE.MeshLambertMaterial({
    transparent: true, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true,
    blending: THREE.CustomBlending, blendSrc: THREE.ZeroFactor, blendDst: THREE.SrcColorFactor,
    blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
  });
  shadeMat.name = "Ground debris shade";
  shadeMat.userData.foliageTaps = 2;
  shadeMat.customProgramCacheKey = () => "g8-debris-shade";
  shadeMat.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, { g8Eye: uniforms.g8Eye, g8Sun: { value: world.sunDirection } });
    shader.vertexShader = decalPars + shader.vertexShader
      .replace("#include <defaultnormal_vertex>", "vec3 transformedNormal = vec3(0., 1., 0.);")
      .replace("#include <project_vertex>", decalPlace)
      .replace("#include <worldpos_vertex>", worldPos)
      .replace("#include <shadowmap_vertex>", shadowLift);
    shader.fragmentShader = decalFrag + shader.fragmentShader
      .replace("#include <clipping_planes_fragment>", "#include <clipping_planes_fragment>\n" + decalMask)
      .replace("#include <normal_fragment_begin>", "#include <normal_fragment_begin>\nnormal *= faceDirection;")
      .replace("#include <dithering_fragment>", decalOut);
  };
  const quad = new THREE.PlaneGeometry(2, 2, 2, 2).rotateX(-Math.PI / 2);
  const shade = new THREE.InstancedMesh(quad, shadeMat, capacity);
  shade.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  const shaded = shade.instanceMatrix.array as Float32Array;
  shade.name = "Ground debris shade";
  shade.count = 0;
  shade.frustumCulled = false;
  shade.receiveShadow = true;
  shade.renderOrder = -5;
  world.scene.add(shade);

  let crowns: Crowns | undefined;
  // Cells are cheap, so each is grown whole once and shared with the grass.
  const cache = new Map<number, Float32Array>();
  const cell = (i: number, j: number) => {
    const key = i * 65536 + j;
    let c = cache.get(key);
    if (!c) {
      if (cache.size > 1500) cache.clear();
      cache.set(key, c = plantDebris(land, ground, crowns ??= crownIndex(data), i, j));
    }
    return c;
  };
  // Clearings need only the large pieces.
  const large = new Map<number, Float32Array>();
  const largeIn = (i: number, j: number) => {
    const key = i * 65536 + j;
    let c = cache.get(key) ?? large.get(key);
    if (!c) {
      if (large.size > 1500) large.clear();
      large.set(key, c = plantDebris(land, ground, crowns ??= crownIndex(data), i, j, SPLIT));
    }
    return c;
  };
  const clearings: Clearings = (x0, z0, size) => {
    const out: number[] = [];
    for (let i = Math.floor((x0 - 1) / CELL); i <= Math.floor((x0 + size + 1) / CELL); i++)
      for (let j = Math.floor((z0 - 1) / CELL); j <= Math.floor((z0 + size + 1) / CELL); j++) {
        const c = largeIn(i, j);
        for (let k = 0; k < c.length && c[k + 12] < SPLIT; k += REC) {
          const x = c[k], z = c[k + 2];
          if (x < x0 - 1 || z < z0 - 1 || x > x0 + size + 1 || z > z0 + size + 1) continue;
          if (c[k + 7] < 4) out.push(x, z, c[k + 4] * .75 + .15);
          else out.push(x, z, c[k + 4] * .3);
        }
      }
    return out;
  };
  const fill = batches.map(() => 0), to = batches.map(b => b.instanceMatrix.array as Float32Array);
  const upload = (m: THREE.InstancedMesh, n: number) => {
    m.count = n; m.visible = n > 0;
    if (!n) return;
    m.instanceMatrix.clearUpdateRanges();
    m.instanceMatrix.addUpdateRange(0, n * REC);
    m.instanceMatrix.needsUpdate = true;
  };
  const stream = groundStream(world, mesh, {
    cell: CELL, reach: END, capacity,
    keep: d => d > END ? -1 : debrisKeep(d),
    make: cell,
    onBuild(n, store) {
      const { x, z } = world.camera.position;
      fill.fill(0);
      let s = 0;
      for (let k = 0; k < n * REC; k += REC) {
        const d = Math.hypot(store[k] - x, store[k + 2] - z), shape = store[k + 7];
        const b = store[k + 12] >= SPLIT ? 2 : d < debrisFine(shape, store[k + 4]) ? 0 : 1;
        const o = fill[b]++ * REC, dst = to[b];
        for (let i = 0; i < REC; i++) dst[o + i] = store[k + i];
        // Loose twig clusters cast too little shade to draw.
        if (d < SHADE_OUT + 4.5 && shape < SHAPES.twigs[0]) {
          const q = s++ * REC;
          for (let i = 0; i < REC; i++) shaded[q + i] = store[k + i];
        }
      }
      batches.forEach((m, b) => upload(m, fill[b]));
      upload(shade, s);
    },
  });
  return {
    clearings,
    update(_s, rear, cut) { stream.update(rear, cut); },
    dispose() { shapes.dispose(); mesh.dispose(); },
  };
}
