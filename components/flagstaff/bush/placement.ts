import type { Habitat, Site } from "../undergrowth-habitat";
import type { World } from "../world";
import { BUSH_CELL, I, INST, type BushLibrary, type BushPlant } from "./lead-types";
import { profileFor, suitability, viability, type Ground, type Profile } from "./placement-species";

// Shrub placement as a stand of colonies.
//
// Founders fall on a fixed jittered lattice and take root in proportion
// to how well the ground grows brush, gathered into patches with open
// ground between. Species compete for each founder by viability. The
// winner spreads over one to three generations, younger and smaller
// toward the rim, stretched down gullies, along contours and along the
// road. Companions settle in the fringe. Where colonies meet, the taller
// and larger plant wins. Nothing depends on the order cells are built in.

const LATTICE = 8;   // one founder per lattice square
const DRIFT = 3;     // how far a founder may be drawn from where it fell
const REACH = 10;    // furthest a member strays from its founder
const MARGIN = 3;    // furthest two members compete
const LIMIT = 50;    // furthest from the centreline
const TAU = Math.PI * 2;

/** Overall density, read when cells are built. */
export const placementTuning = { density: 1 };

const clamp = (v: number, a: number, b: number) => v < a ? a : v > b ? b : v;
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const smooth = (x: number, a: number, b: number) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

function hash(i: number, j: number, salt = 0) {
  let h = Math.imul(i, 0x27d4eb2d) ^ Math.imul(j, 0x165667b1) ^ Math.imul(salt + 0x51ed, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Gradient noise in about 0..1.
const GX = new Float32Array(64), GZ = new Float32Array(64);
for (let k = 0; k < 64; k++) { GX[k] = Math.cos(k * TAU / 64); GZ[k] = Math.sin(k * TAU / 64); }
function noise(x: number, z: number, salt: number) {
  const i = Math.floor(x), j = Math.floor(z), u = x - i, v = z - j;
  const a = hash(i, j, salt) & 63, b = hash(i + 1, j, salt) & 63, c = hash(i, j + 1, salt) & 63, d = hash(i + 1, j + 1, salt) & 63;
  const fu = u * u * u * (u * (u * 6 - 15) + 10), fv = v * v * v * (v * (v * 6 - 15) + 10);
  const n0 = lerp(GX[a] * u + GZ[a] * v, GX[b] * (u - 1) + GZ[b] * v, fu);
  const n1 = lerp(GX[c] * u + GZ[c] * (v - 1), GX[d] * (u - 1) + GZ[d] * (v - 1), fu);
  return clamp(.5 + .9 * lerp(n0, n1, fv), 0, 1);
}
// Two octaves, each turned off the axes.
const fbm = (x: number, z: number, salt: number) =>
  .68 * noise(x * .8 - z * .6, x * .6 + z * .8, salt) + .32 * noise((x * .28 + z * .96) * 2.13 + 17, (z * .28 - x * .96) * 2.13, salt + 1);

// Open views kept free of tall growth on the downhill side. These match
// `overlooks` in undergrowth-habitat.ts.
const overlooks: [number, number, number][] = [[430, 1320, 1], [1840, 2100, -1], [3900, 4740, -1]];
// Stretches where the reference drive shows brush filling the edge:
// [from, to, side, strength]. They follow `observed` in the same file.
const hedges: [number, number, number, number][] = [[150, 300, 1, .7], [1560, 1700, -1, 1], [1585, 1690, 1, .55]];
function hedge(s: number, side: number, distance: number) {
  if (distance > 20) return 0;
  for (const [a, b, k, g] of hedges) if (k === side && s > a - 20 && s < b + 20) {
    // Breaks of about ten metres keep it reading as separate thickets.
    const u = (s - a + (k > 0 ? 25 : 31)) % 52, open = smooth(u, 0, 5) * (1 - smooth(u, 12, 17));
    return g * smooth(s, a - 20, a + 10) * (1 - smooth(s, b - 10, b + 20)) * (1 - smooth(distance, 12, 20)) * (1 - (k > 0 && a > 1000 ? .95 : k < 0 ? 0 : .4) * open);
  }
  return 0;
}
// Ground inside the first bend, mostly hidden behind the front row.
const interior = (t: Site) => t.side > 0 && t.s > 120 && t.s < 330 ? smooth(t.distance, 11, 18) : 0;
// Aspen suckers gather around the grove.
const grove = (s: number) => smooth(s, 7950, 8080) * (1 - smooth(s, 8260, 8400));
const overlook = (s: number, side: number) => overlooks.some(([a, b, k]) => k === side && s > a && s < b);

// Rough distance from each cell's centre to the road, to skip empty ground.
const corridors = new WeakMap<World, Map<number, number>>();
function corridor(world: World) {
  let made = corridors.get(world);
  if (made) return made;
  const grid = new Map<number, number>();
  made = grid;
  const R = 5;
  for (let s = 0; s < world.length + 12; s += 12) {
    const p = world.sample(Math.min(s, world.length));
    const ci = Math.floor(p.x / 16), cj = Math.floor(p.z / 16);
    for (let i = ci - R; i <= ci + R; i++) for (let j = cj - R; j <= cj + R; j++) {
      const d = Math.hypot((i + .5) * 16 - p.x, (j + .5) * 16 - p.z), key = i * 65536 + j;
      if (d < (grid.get(key) ?? 1e9)) grid.set(key, d);
    }
  }
  corridors.set(world, made);
  return made;
}

interface Model { id: number; plant: BushPlant; age: number; vigor: number; face: number; faced: boolean; crown: number }
interface Kind {
  name: string; q: Profile; models: Model[]; friends: Kind[];
  height: number; radius: number; tree: boolean; evergreen: number; layer: number; salt: number; brood: number;
}
interface Member {
  x: number; y: number; z: number; kind: Kind; model: Model; mirror: number;
  yaw: number; sx: number; sy: number; lx: number; lz: number; gx: number; gz: number;
  r: number; g: number; b: number; seed: number; rank: number; snow: number; shade: number; reach: number;
  radius: number; priority: number; home: number; back: number;
}
interface Colony { home: number; x: number; z: number; vigour: number; warm: number; olive: number; light: number; yaw: number; phase: number; members: Member[] }

// Radius holding most of a crown. The furthest twig overstates it.
function crownOf(plant: BushPlant) {
  const s = plant.seg, n = s.length >> 4;
  if (n < 20) return plant.radius * .85;
  let sum = 0, w = 0;
  for (let o = 0; o < s.length; o += 16 * Math.max(1, n >> 9)) {
    if (s[o + 4] < plant.height * .25) continue;
    const m = Math.hypot(s[o + 3] - s[o], s[o + 4] - s[o + 1], s[o + 5] - s[o + 2]) * (s[o + 6] + s[o + 7]);
    sum += Math.hypot(s[o + 3], s[o + 5]) * m; w += m;
  }
  return w > 0 ? clamp(1.7 * sum / w, plant.radius * .55, plant.radius) : plant.radius * .85;
}

export function bushPlacer(land: Habitat, library: BushLibrary) {
  const world = land.world;
  const near = corridor(world);
  const roadGap = (x: number, z: number) => near.get(Math.floor(x / 16) * 65536 + Math.floor(z / 16)) ?? 1e9;

  // ---- Models --------------------------------------------------------
  const kinds: Kind[] = [];
  library.species.forEach((info, index) => {
    const groups = new Map<string, number[]>();
    for (const id of library.bySpecies[index] ?? []) {
      const P = library.plants[id];
      if (!P || !(P.height > 0)) continue;
      const key = P.form ?? "";
      const g = groups.get(key);
      if (g) g.push(id); else groups.set(key, [id]);
    }
    for (const [form, ids] of groups) {
      const plants = ids.map(id => library.plants[id]);
      // Rank age and vigour within the form, whatever range was authored.
      const ages = plants.map(m => m.age ?? .5), lo = Math.min(...ages), hi = Math.max(...ages);
      const vig = plants.map(m => m.vigor ?? .5), vlo = Math.min(...vig), vhi = Math.max(...vig);
      const models: Model[] = ids.map((id, n) => {
        const P = plants[n], f = P.facing;
        return {
          id, plant: P, crown: crownOf(P),
          age: hi - lo > .05 ? (ages[n] - lo) / (hi - lo) : -1,
          vigor: vhi - vlo > .05 ? (vig[n] - vlo) / (vhi - vlo) : -1,
          faced: !!f && Math.hypot(f[0], f[1]) > 1e-3, face: f ? Math.atan2(f[1], f[0]) : 0,
        };
      });
      const grown = plants.reduce((t, m) => t + m.height, 0) / plants.length;
      const crown = models.reduce((t, m) => t + m.crown, 0) / models.length;
      const q = profileFor(info.name, form || undefined, grown, crown, info.evergreen || 0, !!info.tree);
      // Size the stand in metres, so that it holds when models change.
      const height = q.stature ? clamp(q.stature, grown * .85, grown * 1.25) : grown;
      const radius = crown * height / grown;
      // Larger plants fill the same ground with fewer of them. Forms
      // with only a variant or two keep to smaller groups.
      const brood = q.brood * clamp(1.4 / Math.max(.5, radius), .6, 1.1) * (models.length < 3 ? .8 : 1);
      const tree = !!info.tree && height > 4;
      kinds.push({ name: q.name, q, models, friends: [], height, radius, tree, evergreen: info.evergreen || 0,
        layer: tree ? 2 : height < 1.05 ? 0 : 1, salt: 300 + hash(q.name.length, q.name.charCodeAt(0) * 31 + q.name.charCodeAt(q.name.length - 1), 5) % 9973, brood });
    }
  });
  const byName = (n: string) => kinds.find(k => k.name === n);
  for (const k of kinds) k.friends = k.q.friends.map(byName).filter((f): f is Kind => !!f && f !== k);
  const low = kinds.filter(k => !k.tree && !k.q.riparian && k.height < 1.9);
  const aspen = byName("aspen");
  const verge = low.filter(k => ["skunkbush", "currant", "mahogany", "cliffbush", "ninebark"].includes(k.name));

  // ---- Ground --------------------------------------------------------
  const coarseCache = new Map<number, Float32Array>();
  function coarse(x: number, z: number) {
    const i = Math.round(x / 4), j = Math.round(z / 4), key = i * 65536 + j;
    let c = coarseCache.get(key);
    if (c) return c;
    const X = i * 4, Z = j * 4, H = world.height, y = H(X, Z);
    const e = H(X + 5, Z), w = H(X - 5, Z), s = H(X, Z + 5), n = H(X, Z - 5);
    const hollow = clamp(((e + w + s + n) / 4 - y) / 1.2, -1, 1);
    const lee = clamp((H(X - 20, Z - 5) - y) / 8, -1, 1); // shelter from westerly chinooks
    c = new Float32Array([hollow, (e - w) / 10, (s - n) / 10, lee]);
    if (coarseCache.size > 40000) coarseCache.clear();
    coarseCache.set(key, c);
    return c;
  }

  // Depth below the surrounding land over 40 and 90 m, which tells a
  // valley floor from a notch in a hillside.
  const basinCache = new Map<number, number>();
  function basin(x: number, z: number) {
    const i = Math.round(x / 8), j = Math.round(z / 8), key = i * 65536 + j;
    let b = basinCache.get(key);
    if (b !== undefined) return b;
    const X = i * 8, Z = j * 8, H = world.height, y = H(X, Z);
    let sum = 0, lower = 0;
    for (let k = 0; k < 8; k++) {
      const cx = GX[k * 8], cz = GZ[k * 8];
      const far = H(X + 90 * cx, Z + 90 * cz) - y;
      sum += (H(X + 40 * cx, Z + 40 * cz) - y) + .5 * far;
      if (far < -6) lower++;
    }
    // A floor has high ground on most sides and little falling away.
    b = sum / 8 - 3 * Math.max(0, lower - 2);
    if (basinCache.size > 20000) basinCache.clear();
    basinCache.set(key, b);
    return b;
  }

  // Pine crowns around the founder being grown, from the collision index.
  const probe = { x: 0, y: 0, z: 0 };
  const crowns: number[] = [];
  const visit = (x: number, _y: number, z: number, r: number) => { crowns.push(probe.x + x, probe.z + z, r); };
  let edge = 0, awayX = 0, awayZ = 0;
  function survey(x: number, z: number, shade: number) {
    crowns.length = 0; awayX = awayZ = 0;
    edge = smooth(shade, .03, .12) * (1 - smooth(shade, .22, .38));
    if (!world.collisions?.crowns) return;
    probe.x = x; probe.y = 0; probe.z = z;
    world.collisions.crowns(probe, 14, visit);
    let cover = 0;
    for (let k = 0; k < crowns.length; k += 3) {
      const dx = x - crowns[k], dz = z - crowns[k + 1], r = crowns[k + 2], d = Math.hypot(dx, dz) || 1;
      if (d > 14) continue;
      cover += r * r / 196;
      const push = r / (d + 2);
      awayX += dx / d * push; awayZ += dz / d * push;
    }
    const l = Math.hypot(awayX, awayZ);
    if (l > 1e-3) { awayX /= l; awayZ /= l; }
    // An edge has trees mostly on one side.
    edge = Math.max(edge * .6, smooth(cover, .03, .15) * (1 - smooth(cover, .45, .8)) * (.5 + .5 * smooth(l, .2, 1.2)));
  }

  // Nearest fixed obstacle within `r`.
  const hit = { gap: 99, nx: 0, nz: 0, trunk: false };
  function obstacle(x: number, y: number, z: number, r: number) {
    hit.gap = 99; hit.nx = hit.nz = 0; hit.trunk = false;
    if (!world.collisions?.debris) return hit;
    probe.x = x; probe.y = y + .4; probe.z = z;
    const o = world.collisions.debris(probe, r);
    if (!o) return hit;
    hit.gap = r - o.depth; hit.nx = o.x; hit.nz = o.z;
    for (let k = 0; k < crowns.length; k += 3)
      if (Math.abs(Math.hypot(crowns[k] - x, crowns[k + 1] - z) - hit.gap) < .6) { hit.trunk = true; break; }
    return hit;
  }

  const G: Ground = { y: 0, s: 0, slope: 0, wet: 0, channel: 0, sun: 0, shade: 0, edge: 0, rock: 0, verge: 0, hollow: 0, snow: 0, meadow: 0 };
  function groundAt(x: number, z: number, t: Site) {
    const c = coarse(x, z), tan = Math.hypot(c[1], c[2]);
    G.y = t.y; G.s = t.s; G.slope = t.slope; G.sun = t.sun; G.shade = t.shade; G.snow = t.snow; G.meadow = t.meadow;
    G.hollow = c[0]; G.edge = edge;
    // Cut banks above the road expose rock as well.
    const cut = t.rise > 1 && t.distance < 14 ? smooth(t.slope, .5, .9) * .7 : 0;
    G.rock = clamp(Math.max(smooth(tan, .45, 1) * .8 + Math.max(0, -c[0]) * .4, cut, hit.trunk ? 0 : 1 - smooth(hit.gap, .3, 3)), 0, 1);
    G.verge = 1 - smooth(t.distance, 6, 13);
    // Sunny aspects dry out. Gullies and lee slopes hold water.
    G.wet = clamp(t.wet - .25 * (t.sun - .5) + .1 * c[0] + .05 * c[3], 0, 1);
    // Willows need a real channel or seep: the wettest ground, where
    // water lingers. The roadside ditch alone does not count.
    const soil = t.wet - .18 * (1 - smooth(t.distance, 5.5, 11));
    G.channel = 0;
    if (soil > .75 && tan < .45 && t.slope < .55) {
      const flat = (1 - smooth(tan, .28, .45)) * (1 - smooth(t.slope, .35, .55));
      // Low down only deep, shaded valley floors stay wet. Higher up
      // level meadows hold water too.
      const high = smooth(t.y, 2150, 2300);
      const floor = smooth(basin(x, z), lerp(6, -2, high), lerp(12, 2, high));
      const creek = x > 211 && x < 331 && z > 2180 && z < 2386 - .47 * x ? 1 : 0; // Gregory Creek grove
      const cool = 1 - .8 * smooth(t.sun, .5, .7) * (1 - high);
      const low = t.distance < 30 ? 1 - smooth(t.rise, .5, 3) : 1;
      G.channel = smooth(soil, .75, .95) * flat * Math.max(creek, floor * cool * low) * smooth(c[0] + .5 * high, -.1, .2);
    }
    return G;
  }

  // ---- Density -------------------------------------------------------
  function density(x: number, z: number, t: Site, g: Ground) {
    // Patches tens of metres across with warped outlines.
    const wx = x + 16 * (noise(x / 45, z / 45, 71) - .5), wz = z + 16 * (noise(x / 45, z / 45, 72) - .5);
    const m = fbm(wx / 30, wz / 30, 73);
    // Stretches the reference drive shows full of brush stay full.
    const islands = lerp(smooth(m + .2 * (t.brush - .35), .36, .64), 1, smooth(t.brush, .55, 1.1) * .85);
    // The envelope favours wet ground. Dry open slopes carry shrubland too.
    const dry = (1 - smooth(g.wet, .1, .45)) * smooth(g.sun, .3, .6) * (1 - smooth(t.shade, .15, .3)) * (1 - smooth(t.y, 2100, 2300)) * (1 - smooth(t.slope, 1, 1.5));
    // The envelope thins quickly above 2000 m. Carry some brush on
    // through the transition to the montane forest.
    const mid = smooth(t.y, 2040, 2080) * (1 - smooth(t.y, 2140, 2200)) * (1 - smooth(t.slope, 1, 1.5));
    let d = (t.brush * (1 + .2 * mid) + (.2 * dry + .02 * mid) * (1 - .5 * smooth(t.distance, 15, 40))) * (.15 + 1.7 * islands);
    d *= 1 + .4 * g.edge + .35 * Math.max(0, g.hollow) - .3 * Math.max(0, -g.hollow);
    // Fill below the road collects soil and water. Cuts shed them.
    if (t.distance < 20) d *= t.rise < -.5 ? 1.2 : t.rise > 1.5 ? .85 : 1;
    // The montane forest keeps a thin scatter of its own.
    const montane = smooth(t.y, 2050, 2250) * (1 - .8 * t.meadow) * (1 - smooth(t.slope, 1, 1.5));
    d += montane * .08 * (.3 + .7 * islands) * (.5 + g.wet + .8 * g.edge) * (1 - .4 * smooth(t.distance, 20, 45));
    d += .5 * hedge(t.s, t.side, t.distance) + .03 * grove(t.s) * (.4 + .6 * islands) * (1 - smooth(t.distance, 20, 40));
    return 1 - Math.exp(-.55 * d * placementTuning.density);
  }

  // ---- Competition between species -----------------------------------
  const scores = new Float64Array(kinds.length);
  function choose(x: number, z: number, g: Ground, roll: number, sharp: number, trees: boolean, only?: Kind[], not?: Kind, mass = 0) {
    let total = 0;
    for (let n = 0; n < kinds.length; n++) {
      const k = kinds[n];
      scores[n] = 0;
      if (k === not || (k.tree && !trees) || (only && !only.includes(k))) continue;
      const q = k.q;
      let v = viability(q, g, k.height);
      if (v <= 0) continue;
      // A continuous hedge is made of the tall thicket formers.
      if (mass > 0) v *= lerp(1, q.pack < .65 ? 4 : k.height > 1.6 ? 1.5 : .4, mass);
      // History: whichever species arrived first holds a hillside.
      const h = smooth(noise(x / 80, z / 80, k.salt), .3, .7);
      v *= (.4 + 1.2 * h) ** q.patchy;
      // Neighbouring colonies tend to share a species.
      v *= .3 + 2 * smooth(noise(x / 16, z / 16, k.salt + 1), .35, .65);
      scores[n] = v = Math.pow(v, sharp);
      total += v;
    }
    if (total < 1e-7) return undefined;
    let at = roll * total, last: Kind | undefined;
    for (let n = 0; n < kinds.length; n++) {
      if (scores[n] <= 0) continue;
      last = kinds[n];
      if ((at -= scores[n]) <= 0) break;
    }
    return last;
  }

  // ---- Variants ------------------------------------------------------
  const picked = { model: undefined as unknown as Model, mirror: 1 };
  function pickModel(col: Colony, k: Kind, x: number, z: number, age: number, vigor: number, want: number, r: number, sided: number, cap: number) {
    let low = Infinity;
    const n = k.models.length;
    for (let s = 0; s < n; s++) {
      const m = k.models[(s + col.phase) % n];
      let cost = ((r * 7.31 + s * .618) % 1) * .5;
      if (m.age >= 0) cost += Math.abs(m.age - age) * 1.6;
      if (m.vigor >= 0) cost += Math.abs(m.vigor - vigor) * .8;
      cost += Math.abs(Math.log(want / m.plant.height)) * 1.5; // little rescaling
      if (m.plant.height * .6 > cap) cost += 5;
      // Lopsided crowns belong on slopes and at the rim.
      if (m.faced) cost += .5 - sided;
      for (let f = 0; f < 2; f++) {
        const mirror = ((r < .5 ? 0 : 1) ^ f) ? -1 : 1;
        let c = cost + f * .08;
        for (const o of col.members) {
          if (o.model !== m) continue;
          c += (o.mirror === mirror ? 2.4 : 1.1) * 5 / (3 + Math.hypot(o.x - x, o.z - z));
        }
        if (c < low) { low = c; picked.model = m; picked.mirror = mirror; }
      }
    }
    return picked;
  }

  // ---- One plant -----------------------------------------------------
  function plant(col: Colony, k: Kind, q: Profile, x: number, z: number, age: number, r: () => number, strict: number, known?: Site) {
    const a = r(), b = r(), c = r(), d = r(), e = r(), f = r(), seed = r();
    const ox = x - col.x, oz = z - col.z, fromCore = Math.hypot(ox, oz);
    if (fromCore > REACH) return;
    // Reject crowded spots before sampling the ground.
    const guess = Math.min(2.4, k.radius * (.55 + .7 * age));
    for (const m of col.members) {
      const gap = .9 * (m.kind.layer !== k.layer ? .4 : m.kind === k ? q.pack : .7) * (guess + Math.min(m.radius, 2.4));
      if ((m.x - x) ** 2 + (m.z - z) ** 2 < gap * gap) return;
    }
    const t = known ?? land.sample(x, z);
    if (!t || t.distance > LIMIT) return;
    const view = overlook(t.s, t.side);
    const stand = 10 - clamp(-t.rise - 1, 0, 2.5);
    if (k.tree && (view || t.distance < stand)) return;
    const o = obstacle(x, t.y, z, 2.5);
    const g = groundAt(x, z, t);
    const fit = clamp(suitability(q, g, k.height), 0, 1.2);
    if (fit < (q.riparian ? Math.max(strict, .25) : strict)) return;

    // Many middling and small plants, a few veterans.
    let size = (.48 + .8 * age) * (.85 + .25 * Math.min(1, fit)) * col.vigour * (.9 + .2 * a);
    if (age > .75 && b < .15) size *= 1.2;
    size *= lerp(.85, 1, t.foothill) * (1 - .12 * smooth(t.slope, .8, 1.4));
    if (!view && t.rise < -.5 && t.distance < 18) size *= 1 + .1 * Math.min(6, -.5 - t.rise);
    const back = interior(t);
    size *= 1 + .15 * back;
    size = Math.min(size, k.tree ? lerp(.9, 1.25, smooth(t.distance, stand, 24)) : 1.7);

    const crowd = clamp((1 - fromCore / (q.spread * 1.3)) * (1.15 - q.pack) * 1.8, 0, 1);
    // Crowded and shaded plants reach up. Open-grown ones spread.
    const wide = (1.06 - .14 * crowd + .08 * (age - .5)) * (.87 + .26 * c);
    const tall = (.96 + .1 * crowd + .06 * t.shade) * (.92 + .16 * d);

    let height = k.height * size * tall;
    let cap = Infinity;
    if (k.tree) cap = k.height * 1.35;
    else if (t.distance < 11) cap = 2.6 + .8 * Math.max(0, t.distance - 5.5) + Math.max(0, -t.rise) * .7;
    if (view) cap = Math.min(cap, (.4 - t.rise - .06 * t.distance) / 1.1);
    if (height > cap) {
      if (cap < .4 || cap < height * .5) return;
      height = cap;
    }
    // Low plants far off the road cost more than they show.
    if (height < 1.1 && e < smooth(t.distance, 16, 32)) return;

    const vigor = clamp(fit * col.vigour - .1, 0, 1);
    const rim = clamp(fromCore / q.spread, 0, 1);
    const sided = clamp(t.slope * 1.2 + rim * .5 + (o.gap < 2.5 ? .6 : 0), 0, 1);
    const { model, mirror } = pickModel(col, k, x, z, age, vigor, height, f, sided, cap);
    const P = model.plant;
    // Modest rescaling keeps stems a believable thickness.
    let scale = clamp(height / (P.height * tall), .65, 1.6);
    if (P.height * scale * tall > cap) {
      scale = cap / (P.height * tall);
      if (scale < .5) return;
    }
    const sy = scale * tall, sx = scale * wide;
    height = P.height * sy;
    const radius = model.crown * sx;
    const foot = Math.min(radius, 2.4);
    if (t.distance < (k.tree ? 5.8 + foot * .5 : 5.2 + foot * .55)) return;
    if (o.gap < (o.trunk ? .25 : .1) + (k.tree ? .8 : .3 * foot)) return;
    for (const m of col.members) {
      const gap = (m.kind.layer !== k.layer ? .4 : m.kind === k ? q.pack : .7) * (1 + .5 * back) * (foot + Math.min(m.radius, 2.4));
      if ((m.x - x) ** 2 + (m.z - z) ** 2 < gap * gap) return;
    }
    if (!land.clearOf(x, z, t, foot, true)) return;

    // ---- Lean, as shear per metre of height
    let lx = -t.gx * q.align, lz = -t.gz * q.align;
    if (fromCore > .3) { const s = q.splay * (.3 + .9 * rim); lx += ox / fromCore * s; lz += oz / fromCore * s; }
    if (o.gap < 2.5) { const s = .14 * (1 - Math.max(0, o.gap) / 2.5); lx += o.nx * s; lz += o.nz * s; }
    lx += awayX * .06 * g.edge + .02 * (1 - t.shade); // toward light, and downwind
    lz += awayZ * .06 * g.edge;
    const ja = e * 23.2, jm = .05 * d;
    lx += Math.cos(ja) * jm; lz += Math.sin(ja) * jm;
    let l = Math.hypot(lx, lz);
    // A crown already grown lopsided needs less help.
    const most = (k.tree ? .12 : q.align >= .4 ? .36 : .26) * (model.faced ? .6 : 1);
    if (l > most) { lx *= most / l; lz *= most / l; l = most; }

    // ---- Yaw. three.js rotation.y turns a local angle `face` to face - yaw.
    let yaw: number;
    if (model.faced && l > .02) {
      const face = mirror < 0 ? Math.PI - model.face : model.face;
      yaw = face - Math.atan2(lz, lx) + (b - .5) * .9;
    } else if (q.pack < .7 && c < .5) yaw = col.yaw + (b - .5) * 2.5;
    else yaw = b * TAU + seed;
    yaw = ((yaw % TAU) + TAU) % TAU;

    // ---- Tint: the colony's own cast, then age, exposure and crowding.
    const warm = (col.warm + .35 * (.5 - age) + .3 * (t.sun - .5) + .3 * (c - .5)) * q.hue;
    const light = col.light * (.93 + .14 * e) * (1 - .06 * crowd) * (1 + .05 * (.5 - age));
    const w = clamp(warm, -1.2, 1.2) * .08;
    const ol = col.olive * q.olive * .1;
    const grey = smooth(age, .7, 1) * (1 - vigor * .6) * .05 * (1 - k.evergreen); // weathered wood

    const bulk = Math.sqrt(height * Math.max(.3, radius * 1.6));
    const m: Member = {
      x, y: t.y, z, kind: k, model, mirror, yaw, sx, sy, lx, lz,
      gx: clamp(t.gx, -1.2, 1.2), gz: clamp(t.gz, -1.2, 1.2),
      r: light * (1 + w - grey * .6 + ol * .3), g: light * (1 + ol), b: light * (1 - w + grey - ol),
      seed, snow: t.snow, shade: t.shade, radius, home: col.home, back,
      // Big plants outlast small ones in the distance.
      rank: clamp(.65 * (1 - smooth(bulk, .7, 3.5)) + .35 * a, 0, .999),
      reach: k.tree ? 1 : .4 + .6 * smooth(bulk, .6, 2.6),
      priority: k.layer * 10 + bulk + seed * .01,
    };
    col.members.push(m);
    return m;
  }

  // ---- One colony ----------------------------------------------------
  // Slot 1 holds an extra founder beside the road: more thicket inside
  // hedges, and elsewhere the odd small group of low shrubs.
  function grow(i: number, j: number, slot: number): Colony | null {
    const r = rng(hash(i, j, 11 + slot * 40));
    let x = (i + r()) * LATTICE, z = (j + r()) * LATTICE;
    if (roadGap(x, z) > LIMIT + 12) return null;
    const roll = r(), pick = r(), draw = r(), off = r(), lone = r(), mix = r();
    const x0 = x, z0 = z;

    // The cut and fill beside the road draw founders in broken runs.
    let roadside = false, ax = 1, az = 0;
    const road = world.nearest(x, z);
    const thick = road ? hedge(road.s, road.lateral < 0 ? -1 : 1, road.distance) : 0;
    const filler = slot === 1 && thick === 0;
    const suckers = filler && !!aspen && !!road && grove(road.s) > .3;
    if (slot && (filler ? !road || road.distance > 13 || road.distance < 3 || roll > (suckers ? .4 : .22) * placementTuning.density : roll > thick * .85)) return null;
    if (road && road.distance < 15) {
      const side = road.lateral < 0 ? -1 : 1;
      const run = smooth(noise(road.s / 20, side * 5.3, 81), .35, .65);
      const dist = clamp(7 + (slot ? (road.y > 2150 ? 8 * off : 6 * off * off) : 4 * off * off), road.distance - DRIFT, road.distance + DRIFT);
      // Higher up, growth keeps away from the ploughed edge.
      const pull = road.y > 2150 ? .3 : .35 + .6 * run;
      if ((draw < pull || slot) && dist > 6.2) {
        const at = world.sample(road.s);
        x = clamp(at.x - at.dz * dist * side, x0 - DRIFT, x0 + DRIFT);
        z = clamp(at.z + at.dx * dist * side, z0 - DRIFT, z0 + DRIFT);
        ax = at.dx; az = at.dz; roadside = true;
      }
    }
    let t = land.sample(x, z);
    if (!t || t.distance > LIMIT || t.brush < .01) return null;
    if (!slot && roll > (t.brush * 3 + .5) * placementTuning.density) return null;
    if (filler && !suckers && (t.brush < .12 || t.snow > .6 || t.y > 2150 || roll > t.brush * .8 * placementTuning.density)) return null;
    survey(x, z, t.shade);

    // Settle at the toe of a nearby outcrop.
    const o = obstacle(x, t.y, z, 3.5);
    if (!o.trunk && o.gap < 3.5 && off < .75) {
      const move = clamp(o.gap - (1 + .8 * mix), -DRIFT, DRIFT);
      const nx = clamp(x - o.nx * move, x0 - DRIFT, x0 + DRIFT), nz = clamp(z - o.nz * move, z0 - DRIFT, z0 + DRIFT);
      const moved = land.sample(nx, nz);
      if (moved && moved.distance <= LIMIT) { x = nx; z = nz; t = moved; }
      else t = land.sample(x, z)!;
      obstacle(x, t.y, z, 3.5);
    }
    const g = { ...groundAt(x, z, t) };
    const dens = Math.min(1, density(x, z, t, g) * (roadside && t.y < 2150 ? 1.3 : 1));
    if (!slot && roll > dens) return null;

    const mass = hedge(t.s, t.side, t.distance), back = interior(t);
    const view = overlook(t.s, t.side), stand = 10 - clamp(-t.rise - 1, 0, 2.5);
    const trees = !view && t.distance > stand + 1;
    const kind = suckers ? aspen : filler ? choose(x, z, g, pick, 1.3, false, verge.length ? verge : low) : choose(x, z, g, pick, 1.5, trees, undefined, undefined, mass);
    if (!kind) return null;
    const q = kind.q;

    const col: Colony = {
      home: (i * 65536 + j) * 2 + slot, x, z, members: [],
      vigour: .88 + .24 * r(), warm: (r() - .5) * 1.4 + (noise(x / 30, z / 30, 91) - .5) * .8,
      olive: r() < .5 ? r() : -.3 * r(), light: .92 + .16 * r(), yaw: r() * TAU, phase: Math.floor(r() * 64),
    };

    // Axis along which the colony spreads.
    const c = coarse(x, z), tan = Math.hypot(c[1], c[2]);
    let stretch = 1.1 + .4 * r();
    if (roadside && (q.verge >= 0 || mass > 0)) stretch = 1.6 + r() + mass;
    else if (tan > .08 && q.flow !== 0) {
      const fx = c[1] / tan, fz = c[2] / tan, turn = (r() - .5) * .6;
      const bx = q.flow > 0 ? fx : -fz, bz = q.flow > 0 ? fz : fx;
      ax = bx * Math.cos(turn) - bz * Math.sin(turn); az = bz * Math.cos(turn) + bx * Math.sin(turn);
      stretch = 1.4 + 1.8 * Math.abs(q.flow) * (.5 + .8 * r());
    } else { const a = r() * TAU; ax = Math.cos(a); az = Math.sin(a); stretch = 1.2 + 1.2 * r(); }
    const sa = Math.sqrt(stretch), sb = 1 / sa;
    const alongX = (u: number, v: number) => ax * u * sa - az * v * sb;
    const alongZ = (u: number, v: number) => az * u * sa + ax * v * sb;

    const solitary = lone < (q.lone + .15 * (1 - dens)) * (1 - mass);
    const founderAge = solitary ? .4 + .6 * Math.sqrt(r()) : .75 + .25 * r();
    let founder = plant(col, kind, q, x, z, founderAge, r, 0, t);
    for (let n = 0; !founder && n < 2; n++) {
      const u = (r() - .5) * 4, v = (r() - .5) * 3;
      founder = plant(col, kind, q, x + alongX(u, v), z + alongZ(u, v), founderAge, r, 0);
    }
    if (!founder) return null;

    const spread = q.spread * (.8 + .8 * r());
    if (!solitary) {
      // Many small groups and a few large thickets.
      const u = r();
      const budget = suckers ? 2 + Math.floor(u * 3) : filler ? 1 + Math.floor(u * 3) : clamp(Math.round(kind.brood * (.25 + 1.7 * u * u) * (.6 + .8 * dens) * (1 + .8 * mass) * (1 - .45 * back)), 1, 24);
      // One lower species shares the inside of larger thickets.
      const guest = budget >= 5 && !kind.q.riparian ? choose(x, z, g, r(), 1.3, false, low.filter(o => o.height < kind.height * .8), kind) : undefined;
      let front = [founder], made = 0;
      for (let gen = 1; gen <= q.gens && made < budget; gen++) {
        const next: Member[] = [];
        const quota = gen === q.gens ? budget - made : Math.ceil(budget * (gen === 1 ? .55 : .3));
        for (let n = 0, tries = 0; n < quota && tries < quota * 2 && made < budget; tries++) {
          const parent = front[Math.floor(r() * front.length)];
          const ang = r() * TAU, far = r();
          const step = (parent.radius + kind.radius * .9) * (q.pack + .15) * sb * 1.1 + spread * (.1 + .8 * far * far);
          const du = Math.cos(ang) * step, dv = Math.sin(ang) * step;
          const age = clamp(founderAge - gen * (.7 / (q.gens + .5)) + (r() - .5) * .4, .05, 1);
          const mx = parent.x + alongX(du, dv), mz = parent.z + alongZ(du, dv);
          if (guest && r() < .1) { if (plant(col, guest, guest.q, mx, mz, .4 + .5 * r(), r, .05)) { n++; made++; } continue; }
          const m = plant(col, kind, q, mx, mz, age, r, .08);
          if (m) { next.push(m); n++; made++; }
        }
        if (next.length) front = next;
      }
      // A stray seedling past the rim.
      if (r() < .6 && !filler) {
        const ang = r() * TAU, step = Math.min(REACH / sa * .95, spread * (1.1 + .6 * r()));
        const du = Math.cos(ang) * step, dv = Math.sin(ang) * step;
        plant(col, kind, q, x + alongX(du, dv), z + alongZ(du, dv), .05 + .3 * r(), r, .1);
      }
    }

    // Companions: roughly one plant in five is another species.
    const groups = filler ? 0 : solitary ? (mix < .2 ? 1 : 0) : (mix < .45 ? 1 : 0) + (col.members.length > 7 ? 1 : 0) + (kind.tree ? 1 : 0);
    for (let n = 0; n < groups; n++) {
      const friends = kind.friends.length && r() < .8 ? kind.friends : undefined;
      const other = choose(x, z, g, r(), 1.3, false, friends, kind) ?? (friends ? choose(x, z, g, r(), 1.3, false, undefined, kind) : undefined);
      if (!other) continue;
      const oq = other.q;
      const anchor = col.members[Math.floor(r() * col.members.length)];
      const ang = r() * TAU, gap = (anchor.radius + other.radius) * (.8 + .5 * r());
      const cx = anchor.x + Math.cos(ang) * gap, cz = anchor.z + Math.sin(ang) * gap;
      const count = 1 + (r() < .45 ? 1 : 0) + (other.layer === 0 && r() < .5 ? 1 : 0);
      for (let m = 0; m < count; m++) {
        const a2 = r() * TAU, d2 = m ? other.radius * (1.6 + r()) : 0;
        plant(col, other, oq, cx + Math.cos(a2) * d2, cz + Math.sin(a2) * d2, .2 + .6 * r(), r, .05);
      }
    }
    return col;
  }

  const colonies = new Map<number, Colony | null>();
  function colony(i: number, j: number, slot: number) {
    const key = (i * 65536 + j) * 2 + slot;
    let c = colonies.get(key);
    if (c === undefined) {
      if (colonies.size > 12000) colonies.clear();
      colonies.set(key, c = grow(i, j, slot));
    }
    return c;
  }

  function clash(a: Member, b: Member) {
    const k = (a.kind.layer !== b.kind.layer ? .45 : a.kind === b.kind ? a.kind.q.pack : .7) * (1 + .5 * Math.max(a.back, b.back));
    const gap = Math.min(MARGIN, k * (a.radius + b.radius));
    return (a.x - b.x) ** 2 + (a.z - b.z) ** 2 < gap * gap;
  }

  const own: Member[] = [], around: Member[] = [], kept: Member[] = [];
  function cell(ci: number, cj: number) {
    if ((near.get(ci * 65536 + cj) ?? 1e9) > LIMIT + 14) return new Float32Array(0);
    own.length = around.length = kept.length = 0;
    const x0 = ci * BUSH_CELL, z0 = cj * BUSH_CELL, x1 = x0 + BUSH_CELL, z1 = z0 + BUSH_CELL;
    const pad = REACH + DRIFT + MARGIN, slots = roadGap(x0 + 8, z0 + 8) < 45 ? 2 : 1;
    for (let i = Math.floor((x0 - pad) / LATTICE); i <= Math.floor((x1 + pad) / LATTICE); i++)
      for (let j = Math.floor((z0 - pad) / LATTICE); j <= Math.floor((z1 + pad) / LATTICE); j++) for (let slot = 0; slot < slots; slot++) {
        const col = colony(i, j, slot);
        if (!col) continue;
        for (const m of col.members) {
          if (m.x < x0 - MARGIN || m.x > x1 + MARGIN || m.z < z0 - MARGIN || m.z > z1 + MARGIN) continue;
          around.push(m);
          if (m.x >= x0 && m.x < x1 && m.z >= z0 && m.z < z1) own.push(m);
        }
      }
    for (const m of own) {
      let alive = true;
      for (const o of around) if (o.home !== m.home && o.priority > m.priority && clash(m, o)) { alive = false; break; }
      if (alive) kept.push(m);
    }
    const out = new Float32Array(kept.length * INST);
    for (let n = 0; n < kept.length; n++) {
      const m = kept[n], o = n * INST;
      let mirror = m.mirror;
      // When a larger neighbour from another colony shows the same
      // face, this one turns around.
      for (const q of around)
        if (!m.model.faced && q.home !== m.home && q.model === m.model && q.mirror === m.mirror && q.priority > m.priority
          && (q.x - m.x) ** 2 + (q.z - m.z) ** 2 < MARGIN * MARGIN) { mirror = -mirror; break; }
      out[o + I.x] = m.x; out[o + I.y] = m.y; out[o + I.z] = m.z; out[o + I.plant] = m.model.id;
      out[o + I.yaw] = m.yaw; out[o + I.sx] = m.sx; out[o + I.sy] = m.sy;
      out[o + I.leanX] = m.lx; out[o + I.leanZ] = m.lz; out[o + I.gx] = m.gx; out[o + I.gz] = m.gz;
      out[o + I.r] = m.r; out[o + I.g] = m.g; out[o + I.b] = m.b;
      out[o + I.seed] = m.seed; out[o + I.rank] = m.rank; out[o + I.snow] = m.snow; out[o + I.shade] = m.shade;
      out[o + I.reach] = m.reach; out[o + I.mirror] = mirror;
    }
    return out;
  }

  return { cell };
}

const placers = new WeakMap<Habitat, { library: BushLibrary; placer: ReturnType<typeof bushPlacer> }>();

/** Builds the shared tables ahead of the first cell. Optional. */
export function prepareBushes(land: Habitat, library: BushLibrary) {
  let entry = placers.get(land);
  if (!entry || entry.library !== library) placers.set(land, entry = { library, placer: bushPlacer(land, library) });
  return entry.placer;
}

/** Shrubs rooted in cell (ci, cj), INST floats each. */
export function plantBushes(land: Habitat, library: BushLibrary, ci: number, cj: number): Float32Array {
  return prepareBushes(land, library).cell(ci, cj);
}
