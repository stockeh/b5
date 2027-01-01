import * as THREE from "three";
import barriers from "../../public/flagstaff/rails.json";
import { onLowerCliff } from "./forest-shadows";
import { foundations } from "./houses";
import { onSideRoad } from "./road-junctions";
import { gradeRoad, snowCover, walkerTrailDistance } from "./terrain-grade";
import { random } from "./undergrowth-forms";
import { grassHandoff } from "./undergrowth-switch";
import type { World } from "./world";

const { smoothstep, lerp, clamp } = THREE.MathUtils;

export const FORM = { mahogany: 0, oak: 1, willow: 2, tree: 3, sumac: 4, sapling: 5, bunch: 6, brome: 7, hay: 8, sparse: 9 };
export const FIRST_GRASS = 6;
export const CELL = 16;
// x y z form | width height gx gz | r g b cover | rank reach flip settled
// Woody records keep their snow and burial depth in the last slot.
export const packFoot = (snow: number, sink: number) => Math.round(snow * 15) * 4 + Math.min(sink, 3.9);
export const footSnow = (v: number) => Math.floor(v / 4) / 15;
export const RECORD = 16;

function hash(i: number, j: number, salt = 0) {
  let h = Math.imul(i, 0x27d4eb2d) ^ Math.imul(j, 0x165667b1) ^ Math.imul(salt, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

function noise(x: number, z: number, salt: number) {
  const i = Math.floor(x), j = Math.floor(z);
  let u = x - i, v = z - j;
  u = u * u * (3 - 2 * u); v = v * v * (3 - 2 * v);
  const at = (a: number, b: number) => hash(a, b, salt) / 4294967296;
  return lerp(lerp(at(i, j), at(i + 1, j), u), lerp(at(i, j + 1), at(i + 1, j + 1), u), v);
}

// Bark albedo per form, in linear light.
const bark: [number, number, number][] = [
  [.135, .092, .070], // mahogany, red brown
  [.135, .115, .098], // oak, ash grey
  [.14, .09, .066], // willow, red ochre
  [.135, .108, .092],
  [.135, .092, .074], // sumac
  [.140, .108, .090],
];

// Stretches where the reference drive shows thick leafless growth or an
// open, mown or paved margin: [from, to, side (0 both), gain].
const observed: [number, number, number, number][] = [
  [0, 120, 0, .5],
  [150, 300, 1, 1.5],
  [150, 300, -1, .5],
  [330, 520, -1, .2],  // open grassy bank below the houses
  [330, 470, 1, .8],
  [1060, 1200, 0, .25], // Panorama Point
  [1560, 1700, -1, 2.4],
  [1585, 1690, 1, 2.2],
];

function observedGain(s: number, side: number) {
  let gain = 1;
  for (const [a, b, k, g] of observed) {
    if (k && k !== side) continue;
    if (s < a - 30 || s > b + 30) continue;
    gain *= lerp(1, g, smoothstep(s, a - 30, a + 10) * (1 - smoothstep(s, b - 10, b + 30)));
  }
  return gain;
}

// Open views from the road, kept free of tall growth on the downhill
// side: [from, to, side].
const overlooks: [number, number, number][] = [
  [430, 1320, 1],   // the guardrail above Gregory Canyon, through Panorama Point
  [1840, 2100, -1], // the drop below the switchbacks
  [3900, 4740, -1], // the long uphill rail
];
const overlook = (s: number, side: number) => overlooks.some(([a, b, k]) => k === side && s > a && s < b);

// Height in metres of each woody form at unit scale.
export const stature = [1.6, 2.5, 2.4, 4.4, 1.1, 5.0];

// Clear distance from the centreline behind each barrier, per 4 m of road.
function barrierClearance(length: number) {
  const n = Math.ceil(length / 4) + 2;
  const clear = [new Float32Array(n), new Float32Array(n)];
  for (const span of barriers as { start: number; end: number; side: number; offsets?: number[][] }[]) {
    const row = clear[span.side < 0 ? 0 : 1];
    for (let i = Math.max(0, Math.floor(span.start / 4) - 1); i <= Math.min(n - 1, Math.ceil(span.end / 4) + 1); i++) {
      let d = 4.3;
      if (span.offsets) for (let k = 0; k < span.offsets.length; k++) {
        const [s, o] = span.offsets[k], next = span.offsets[Math.min(k + 1, span.offsets.length - 1)];
        if (s <= i * 4 + 8 && next[0] >= i * 4 - 8) d = Math.max(d, o, next[1]);
      }
      row[i] = Math.max(row[i], d);
    }
  }
  return (s: number, side: number) => clear[side < 0 ? 0 : 1][clamp(Math.round(s / 4), 0, n - 1)];
}

// world.nearest() stops at 25 m. Index a thinned centreline for the rest.
function corridor(world: World, limit: number) {
  const size = 32, bins = new Map<number, number[]>();
  const pts: number[] = [];
  for (let s = 0; s <= world.length; s += 6) {
    const p = world.sample(s);
    const id = pts.length;
    pts.push(p.x, p.z, s, p.dx, p.dz, p.y);
    for (let i = Math.floor((p.x - limit) / size); i <= Math.floor((p.x + limit) / size); i++)
      for (let j = Math.floor((p.z - limit) / size); j <= Math.floor((p.z + limit) / size); j++) {
        const key = i * 65536 + j, list = bins.get(key);
        if (list) list.push(id); else bins.set(key, [id]);
      }
  }
  const out = { s: 0, distance: 0, side: 1, y: 0 };
  return (x: number, z: number) => {
    const list = bins.get(Math.floor(x / size) * 65536 + Math.floor(z / size));
    if (!list) return null;
    let best = limit * limit, at = -1;
    for (const id of list) {
      const d = (pts[id] - x) ** 2 + (pts[id + 1] - z) ** 2;
      if (d < best) { best = d; at = id; }
    }
    if (at < 0) return null;
    out.s = pts[at + 2]; out.distance = Math.sqrt(best); out.y = pts[at + 5];
    out.side = (z - pts[at + 1]) * pts[at + 3] - (x - pts[at]) * pts[at + 4] < 0 ? -1 : 1;
    return out;
  };
}

export interface Site {
  y: number; gx: number; gz: number; slope: number;
  s: number; distance: number; side: number; rise: number;
  wet: number; sun: number; shade: number; snow: number;
  grass: number; brush: number; meadow: number; foothill: number;
}

// Snow retention as drawn on the terrain (see terrain-snow.ts).
export type VisualSnow = (x: number, y: number, z: number, road?: { distance: number; y: number } | null) => number;

export function habitat(world: World, canopy: THREE.DataTexture, visualSnow?: VisualSnow) {
  const ground = gradeRoad(world);
  const far = corridor(world, 70);
  const barrier = barrierClearance(world.length);
  const { width, height: rows, data } = canopy.image;
  const b = canopy.userData.bounds as THREE.Vector4;
  const shadeAt = (x: number, z: number) => {
    const i = Math.floor((x - b.x) / b.z * width), j = Math.floor((z - b.y) / b.w * rows);
    if (!data || i < 0 || j < 0 || i >= width || j >= rows) return 0;
    return 1 - data[(j * width + i) * 2 + 1] / 255;
  };
  const probe = { x: 0, y: 0, z: 0 };
  const blocked = (x: number, y: number, z: number, r: number) => {
    if (!world.collisions) return false;
    probe.x = x; probe.y = y + .5; probe.z = z;
    return world.collisions.clearance(probe, probe, r) < 1;
  };
  const yard = (x: number, z: number) => {
    if (x < 100 || x > 290 || z < 1920 || z > 2180) return 99;
    let d = 99;
    for (const h of foundations) {
      const dx = x - h.x, dz = z - h.z;
      d = Math.min(d, Math.hypot(Math.max(0, Math.abs(dx * h.c + dz * h.s) - h.w), Math.max(0, Math.abs(dz * h.c - dx * h.s) - h.d)));
    }
    return d;
  };

  // The ground between the road and each house, as a band around the
  // line joining them.
  const frontage = foundations.map(h => {
    let best = Infinity, rx = h.x, rz = h.z;
    for (let s = 200; s < 800; s += 2) {
      const p = world.sample(s), d = Math.hypot(p.x - h.x, p.z - h.z);
      if (d < best) { best = d; rx = p.x; rz = p.z; }
    }
    return { x: rx, z: rz, dx: h.x - rx, dz: h.z - rz, len2: Math.max(1, best * best), half: Math.max(h.w, h.d) + 4 };
  });
  const beforeHouse = (x: number, z: number, r: number) => {
    if (x < 90 || x > 300 || z < 1910 || z > 2200) return false;
    for (const f of frontage) {
      const u = clamp(((x - f.x) * f.dx + (z - f.z) * f.dz) / f.len2, 0, 1);
      if (Math.hypot(x - f.x - u * f.dx, z - f.z - u * f.dz) < f.half + r) return true;
    }
    return false;
  };

  const site = {} as Site;
  // Coarse terms vary slowly and are cached on a 4 m lattice.
  const lattice = new Map<number, Float32Array>();
  function coarse(x: number, z: number) {
    const i = Math.round(x / 4), j = Math.round(z / 4), key = i * 65536 + j;
    let c = lattice.get(key);
    if (c) return c;
    const X = i * 4, Z = j * 4, H = world.height, y = H(X, Z);
    // Topographic wetness: contributing area grows with convergence
    // (positive Laplacian over 12 and 30 m) and ln(a / tan b) with gentler slopes.
    let ring = 0, wide = 0;
    for (let k = 0; k < 8; k++) {
      const a = k * Math.PI / 4, cx = Math.cos(a), cz = Math.sin(a);
      ring += H(X + 12 * cx, Z + 12 * cz);
      if (!(k & 1)) wide += H(X + 32 * cx, Z + 32 * cz);
    }
    const hollow = (ring / 8 - y) / 12 + .7 * (wide / 4 - y) / 32;
    const bx = (H(X + 6, Z) - H(X - 6, Z)) / 12, bz = (H(X, Z + 6) - H(X, Z - 6)) / 12;
    const tan = Math.hypot(bx, bz);
    const twi = Math.log((20 * Math.exp(clamp(hollow * 9, -2.5, 3))) / (tan + .06));
    const wet = smoothstep(twi, 2.6, 6.6);
    // March insolation relative to level ground. +z is south.
    const sun = clamp(.5 - 1.3 * (bz * .9 - bx * .3) / Math.hypot(1, tan), 0, 1);
    c = new Float32Array([wet, sun, snowCover(world, X, y, Z), tan]);
    if (lattice.size > 60000) lattice.clear();
    lattice.set(key, c);
    return c;
  }

  function sample(x: number, z: number): Site | null {
    const road = world.nearest(x, z);
    let s: number, distance: number, side: number, roadY: number;
    if (road) { s = road.s; distance = road.distance; side = road.lateral < 0 ? -1 : 1; roadY = road.y; }
    else {
      const f = far(x, z);
      if (!f) return null;
      s = f.s; distance = Math.max(25, f.distance); side = f.side; roadY = f.y;
    }
    if (distance < 5 || onLowerCliff(x, z)) return null;
    // Keep off the road's continuation past either end of the survey.
    if ((s < 1 || s > world.length - 8) && distance < 70) {
      const e = world.sample(s < 1 ? 0 : world.length);
      const along = ((x - e.x) * e.dx + (z - e.z) * e.dz) * (s < 1 ? -1 : 1);
      if (along > 0 && Math.abs((z - e.z) * e.dx - (x - e.x) * e.dz) < 9) return null;
    }
    const y = road ? ground(x, z, road) : world.height(x, z);
    const e = .75;
    const gx = road && distance < 11 ? (ground(x + e, z) - ground(x - e, z)) / (2 * e) : (world.height(x + e, z) - world.height(x - e, z)) / (2 * e);
    const gz = road && distance < 11 ? (ground(x, z + e) - ground(x, z - e)) / (2 * e) : (world.height(x, z + e) - world.height(x, z - e)) / (2 * e);
    const slope = Math.hypot(gx, gz);
    const c = coarse(x, z);
    const shade = shadeAt(x, z);
    const up = 1 / Math.hypot(1, slope);
    const rock = 1 - smoothstep(up, .62, .86);
    // Sample the drawn snow per plant, since its ploughed berm is
    // narrower than the lattice. Upland, the terrain shader takes less
    // snow away under canopy.
    const upland = visualSnow ? smoothstep(y, 1960, 2040) : 0;
    const retention = visualSnow ? visualSnow(x, y, z, road) : c[2];
    const snow = smoothstep(retention - .45 * rock - lerp(.09, .03, upland) * shade, .36, .62);
    const foothill = 1 - smoothstep(z, 2500, 3300);
    const meadow = smoothstep(z, grassHandoff.meadowZ[0], grassHandoff.meadowZ[1]);
    // Runoff collects in the ditch.
    const ditch = 1 - smoothstep(distance, 5.5, 11);
    const wet = clamp(c[0] + .18 * ditch, 0, 1);
    const open = 1 - smoothstep(shade, .12, .55);
    const drift = noise(x / 23, z / 23, 1) * .65 + noise(x / 7, z / 7, 2) * .35;

    const soil = 1 - smoothstep(slope, .7, 1.2);
    const region = Math.max(foothill, meadow, .4);
    site.grass = clamp(region * soil * (1 - snow) * (.3 + .7 * (1 - smoothstep(shade, .25, .7))) * (.45 + .9 * smoothstep(drift, .25, .7)) * (.8 + .4 * wet)
      * smoothstep(distance, 5.0, 5.6), 0, 1);

    const perch = 1 - smoothstep(slope, 1.0, 1.5);
    const altitude = 1 - .8 * smoothstep(y, 1900, 2250);
    const gain = observedGain(s, side);
    const edge = .45 + .75 * (1 - smoothstep(distance, 10, 35));
    site.brush = clamp((.16 + .5 * wet + .25 * (1 - Math.abs(c[1] - .55) * 2)) * altitude * perch * edge * gain
      * (.45 + .55 * open) * (1 - .6 * snow) * (1 - .85 * meadow) * (.5 + 1.0 * noise(x / 40, z / 40, 3)), 0, 2);

    Object.assign(site, { y, gx, gz, slope, s, distance, side, rise: y - roadY, wet, sun: c[1], shade, snow, meadow, foothill });
    return site;
  }

  function clearOf(x: number, z: number, t: Site, r: number, woody: boolean) {
    const rail = barrier(t.s, t.side);
    if (rail && t.distance < rail + (woody ? .8 + .6 * r : .6)) return false;
    if (onSideRoad(x, z, woody ? 1 + r : .8)) return false;
    if (walkerTrailDistance(x, z) < (woody ? 2 : .7)) return false;
    if ((x - 5) ** 2 + (z - 1552) ** 2 < (woody ? (12 + r) ** 2 : 12)) return false;
    if (t.s > 11900 && t.s < 12000 && t.side > 0 && t.distance < 14 && woody) return false;
    if (yard(x, z) < (woody ? 8 + r : 1.5)) return false;
    if (woody && beforeHouse(x, z, r)) return false;
    return !blocked(x, t.y, z, woody ? .25 + .15 * r : .15);
  }
  return { sample, clearOf, ground, world };
}

export type Habitat = ReturnType<typeof habitat>;

function gauss(r: () => number) {
  return Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());
}

// One woody plant, if the site can hold it.
function sprout(h: Habitat, out: number[], x: number, z: number, kind: number, size: number, tint: number, kid: () => number) {
  const a = kid(), b = kid(), c = kid(), d = kid();
  const t = h.sample(x, z);
  if (!t || t.brush < .04 || t.distance > 50) return;
  const view = overlook(t.s, t.side);
  let tree = kind === FORM.tree || kind === FORM.sapling;
  // A flat tree card gives itself away up close. Beside the road and
  // in open views a shrub takes its place. Trees rooted well below the
  // shoulder may stand a little nearer.
  const stand = 11 - clamp(-t.rise - 2, 0, 3);
  if (tree && (t.distance < stand || view)) {
    tree = false;
    kind = c < .65 ? FORM.oak : FORM.mahogany;
    size *= 1.3;
  }
  size *= (.85 + .3 * t.wet) * lerp(.75, 1, t.foothill);
  // Growth rooted below the shoulder reaches up into the light.
  if (!view && t.rise < -.5 && t.distance < 18) size *= 1 + (tree ? .06 : .12) * Math.min(6, -.5 - t.rise);
  size = Math.min(size, tree ? lerp(.85, 1.2, smoothstep(t.distance, stand, 24)) : 2);
  // Hold back tall growth on the inside of the sight line.
  if (!tree && t.distance < 7) size = Math.min(size, .85 + .3 * (t.distance - 5.5) + Math.max(0, -t.rise) * .3);
  if (view) {
    // Keep the crown under the line of sight from the driver's eye.
    const room = .4 - t.rise - .06 * t.distance;
    size = Math.min(size, room / (stature[kind] * 1.1));
    if (size < .55) return;
  }
  const radius = (tree ? 1.8 : .8) * size;
  const setback = tree ? 5.8 + radius * .5 : 5.3 + radius * .7;
  if (t.distance < setback) return;
  // Overlapping crowns cost fill and add little. Leave each some room.
  for (let k = 0; k < out.length; k += RECORD) {
    const other = out[k + 3], gap = .55 * (radius + (other === FORM.tree || other === FORM.sapling ? 1.8 : .8) * out[k + 4]);
    if ((out[k] - x) ** 2 + (out[k + 2] - z) ** 2 < gap * gap) return;
  }
  if (!h.clearOf(x, z, t, radius, true)) return;
  const [R, G, B] = bark[kind];
  const l = tint * (.85 + .3 * d) * (1 - .25 * t.shade);
  // Whole stands lean red or grey.
  const warm = clamp((b - .5) * .16 + (noise(x / 11, z / 11, 10) - .5) * .35, -.2, .12);
  const sink = .1 + t.slope * radius * .4;
  out.push(x, t.y - sink, z, kind, size * (.85 + .3 * d), size * (.9 + .2 * a), t.gx, t.gz,
    R * l * (1 + warm), G * l, B * l * (1 - warm), 1, c, tree ? 1 : .55 + .45 * clamp(size, 0, 1), d < .5 ? -1 : 1, packFoot(t.snow, sink));
}

// Density saturates, so the richest ground fills in without piling up.
const settle = (v: number) => 1.35 * (1 - Math.exp(-1.05 * v));

// Species follow moisture and exposure.
function species(t: Site, pick: number) {
  if (t.wet > .62 && pick < .5) return FORM.willow;
  if (t.wet > .4) return pick < .75 ? FORM.oak : FORM.mahogany;
  if (t.sun > .55) return pick < .55 ? FORM.mahogany : pick < .8 ? FORM.sumac : FORM.oak;
  return pick < .5 ? FORM.oak : pick < .8 ? FORM.mahogany : FORM.sumac;
}

// Thomas-style cluster process: scattered parents, Gaussian offspring, thinned
// by the habitat. Each cell owns the offspring of its own parents.
export function plantBrush(h: Habitat, ci: number, cj: number) {
  const out: number[] = [];
  const r = random(hash(ci, cj, 11));
  for (let p = 0; p < 3; p++) {
    const px = (ci + r()) * CELL, pz = (cj + r()) * CELL;
    const roll = r(), pick = r(), spread = 1.6 + 2.6 * r(), brood = 2 + Math.floor(r() * 6), vigour = .8 + .5 * r();
    const kid = random(hash(ci, cj, 100 + p));
    const home = h.sample(px, pz);
    if (!home || roll > settle(home.brush)) continue;
    const form = species(home, pick);
    const trees = settle(home.brush) * (.7 + .8 * home.wet) * (.3 + .7 * home.foothill);
    const count = Math.round(brood * clamp(.45 + .7 * settle(home.brush), .55, 1.15));
    const tint = .85 + .3 * kid();
    for (let k = -2; k < count; k++) {
      const tree = k < 0;
      const ox = gauss(kid) * spread, oz = gauss(kid) * spread;
      const a = kid(), b = kid(), c = kid();
      if (tree && a > trees * (k === -1 ? 1 : .5)) continue;
      const kind = tree ? (b < .6 ? FORM.tree : FORM.sapling) : b < .15 ? (form === FORM.sumac ? FORM.mahogany : FORM.sumac) : form;
      // Offspring shrink toward the edge of the clone.
      const core = 1 - .35 * clamp(Math.hypot(ox, oz) / (2 * spread), 0, 1);
      sprout(h, out, px + (tree ? ox * .4 : ox), pz + (tree ? oz * .4 : oz), kind,
        (tree ? .85 + .5 * c : (.75 + .7 * c) * core) * vigour, tint, kid);
    }
  }
  // The cut and fill along the road are disturbed, well-watered ground
  // where scrub colonises in runs. Walk the stretch of road in this cell.
  const near = h.world.nearest((ci + .5) * CELL, (cj + .5) * CELL);
  if (near) {
    const gap = 2.5;
    for (let q = Math.floor((near.s - 30) / gap); q <= (near.s + 30) / gap; q++) {
      if (q < 0 || q * gap > h.world.length) continue;
      const at = h.world.sample(q * gap);
      if (Math.floor(at.x / CELL) !== ci || Math.floor(at.z / CELL) !== cj) continue;
      const kid = random(hash(q, 7, 31));
      for (const side of [-1, 1]) {
        const roll = kid(), off = kid(), pick = kid(), c = kid(), e = kid();
        const run = smoothstep(noise(q * gap / 16, side * 9.5, 8), .3, .7);
        const d = side * (5.8 + 6 * off * off);
        const x = at.x - at.dz * d, z = at.z + at.dx * d;
        const t = h.sample(x, z);
        if (!t || roll > settle(t.brush) * (.1 + .6 * run)) continue;
        const tree = e < (.25 + (t.rise < -1 ? .2 : 0)) * settle(t.brush) * (.3 + .7 * t.foothill);
        const kind = tree ? (pick < .6 ? FORM.tree : FORM.sapling) : species(t, noise(q * gap / 30, side * 3.5, 9) * .8 + .2 * pick);
        const push = tree ? side * (c < .5 ? 1.5 : 7) : 0;
        sprout(h, out, x - at.dz * push, z + at.dx * push, kind, tree ? .95 + .5 * c : .85 + .75 * c, 1, kid);
      }
    }
  }
  return new Float32Array(out);
}

export function plantGrass(h: Habitat, ci: number, cj: number) {
  const out: number[] = [];
  const r = random(hash(ci, cj, 23));
  // Matérn-like clusters over a jittered background keep cover continuous
  // while still gathering into drifts.
  const n = Math.round(130);
  const centres: number[] = [];
  for (let k = 0; k < 7; k++) centres.push(r() * CELL, r() * CELL, .6 + .8 * r());
  for (let k = 0; k < n; k++) {
    let u = r() * CELL, v = r() * CELL, boost = 1;
    const a = r(), b = r(), c = r(), d = r(), e = r();
    if (k % 3 === 0) {
      const m = 3 * Math.floor(e * 7);
      u = clamp(centres[m] + gauss(r) * 2.2, 0, CELL); v = clamp(centres[m + 1] + gauss(r) * 2.2, 0, CELL);
      boost = centres[m + 2];
    }
    const x = ci * CELL + u, z = cj * CELL + v;
    const t = h.sample(x, z);
    if (!t || t.distance > 48) continue;
    const g = t.grass * boost;
    if (a > g * (t.meadow > .5 ? .8 : 1) || t.snow > .4) continue;
    if (!h.clearOf(x, z, t, .8, false)) continue;
    let form: number;
    if (t.meadow > .5) form = b < .05 + .2 * (1 - smoothstep(t.distance, 6, 10)) ? FORM.sparse : FORM.hay;
    else if (g < .4) form = b < .6 ? FORM.sparse : FORM.bunch;
    else form = b < .15 + .6 * t.wet ? FORM.brome : FORM.bunch;
    const patch = noise(x / 9, z / 9, 5);
    const tall = (.7 + .5 * c) * (.75 + .5 * patch) * (.8 + .4 * t.wet) * (form === FORM.hay ? .9 : 1);
    const wide = .8 + .4 * d;
    const { bank, meadow } = grassHandoff;
    const l = lerp(.8 + .4 * e, 1.05 + .2 * e, t.meadow) * (.85 + .3 * noise(x / 17, z / 17, 6)) * (1 - .3 * t.shade);
    const warm = (noise(x / 13, z / 13, 7) - .5) * .3;
    // Frosted pasture straw is paler and greyer than the bank grass.
    const R = lerp(bank[0], meadow[0] * .95, t.meadow), G = lerp(bank[1], meadow[1] * 1.02, t.meadow), B = lerp(bank[2], meadow[2] * 1.3, t.meadow);
    out.push(x, t.y - .02, z, form + (c * 7 % 1 < .5 ? 0 : 4), wide, tall, t.gx, t.gz,
      R * l * (1 + warm * .5), G * l,
      B * l * (1 - warm), clamp(.75 + .5 * g, 0, 1) * (form === FORM.hay ? .75 : 1), (k * .618034 + d * .05) % 1, 1, e < .5 ? -1 : 1, t.meadow);
  }
  return new Float32Array(out);
}
