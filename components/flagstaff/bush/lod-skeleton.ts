import { C, CARD, PART, S, SEG } from "./lead-types";
import type { BushModule, BushPlant, BushTransfer, PartMaterial } from "./lead-types";
import { colourOf, pickSprite, texelGain, type Look, type PlantLook } from "./lod-look";

// Turns a plant's loose segments and cards into simplified stems, twig
// sprays and leaves, ranked so that any prefix is a fair, lighter copy
// of the plant.

export interface Stem {
  pts: number[];   // x y z r per point
  full: number[];  // before simplification
  len: number; area: number; r: number;
  part: number; col: number[]; seed: number; bark: number;
  mid: number[];
  rank: number;    // 0 kept longest .. 1 dropped first
  ground: boolean; // debris lying at the foot
}

export interface Leaf {
  o: number;       // offset into plant.cards
  part: number; sprite: number; col: number[];
  mid: number[]; area: number; len: number; width: number;
  rank: number; seed: number;
  ground: boolean;
  tiny: boolean;   // buds and the like, seen only up close
  tuft: boolean;   // a spray of evergreen needles
}

// One placement of a shared twig module, drawn as a single card.
export interface Spray {
  module: number;
  at: number[]; dir: number[]; scale: number;
  gain: number;    // twig thickness relative to the module
  o: number;       // offset of its expanded segments
  part: number; col: number[];
  hue: number; tone: number;
  mid: number[]; area: number;
  rank: number; seed: number;
}

export const RANKS = 16;

export interface Skeleton {
  plant: BushPlant;
  look: PlantLook;
  stems: Stem[]; leaves: Leaf[]; sprays: Spray[];
  attached: number; // sprays found before clumps were thinned
  extras: (Stem | Leaf)[]; // debris and buds, drawn only up close
  snow: Leaf[];            // clumps that exist only at snowy sites
  allStems: Stem[]; allLeaves: Leaf[];
  lo: number[]; hi: number[];
  height: number; radius: number;
  // Widening of survivors when `keep` = i / RANKS.
  stemGain: number[]; leafGain: number[];
  // Share of the plant's area gone when `keep` = i / RANKS. Bare
  // plants hand that share to the impostor while limbs stay ribbons.
  gone: number[];
  hybrid: boolean;
  leafiness: number;
  density: number; // projected area over the bounding rectangle
}


const hash = (n: number) => { const v = Math.sin(n * 127.1 + 311.7) * 43758.5453; return v - Math.floor(v); };

// Link segments end to start into chains, following the thickest
// continuation at each fork.
function chains(s: Float32Array) {
  const n = s.length / SEG;
  const key = (x: number, y: number, z: number) => (Math.round(x * 2000) * 73856093) ^ (Math.round(y * 2000) * 19349663) ^ (Math.round(z * 2000) * 83492791);
  const starts = new Map<number, number[]>();
  for (let i = 0; i < n; i++) {
    const o = i * SEG, k = key(s[o], s[o + 1], s[o + 2]);
    const l = starts.get(k); if (l) l.push(i); else starts.set(k, [i]);
  }
  const next = new Int32Array(n).fill(-1), prev = new Int32Array(n).fill(-1);
  // Thick parents choose first.
  const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => s[b * SEG + 7] - s[a * SEG + 7]);
  for (const i of order) {
    const o = i * SEG, l = starts.get(key(s[o + 3], s[o + 4], s[o + 5]));
    if (!l) continue;
    let best = -1, br = -1;
    for (const j of l) {
      const q = j * SEG;
      if (j === i || prev[j] >= 0 || s[q + S.part] !== s[o + S.part]) continue;
      if (Math.abs(s[q] - s[o + 3]) + Math.abs(s[q + 1] - s[o + 4]) + Math.abs(s[q + 2] - s[o + 5]) > 1e-3) continue;
      if (s[q + 6] > s[o + 7] * 1.6 + .002) continue;
      if (s[q + 6] > br) { br = s[q + 6]; best = j; }
    }
    if (best >= 0) { next[i] = best; prev[best] = i; }
  }
  const out: number[][] = [];
  for (let i = 0; i < n; i++) if (prev[i] < 0) {
    const c: number[] = [];
    for (let j = i; j >= 0 && c.length <= n; j = next[j]) c.push(j);
    out.push(c);
  }
  return out;
}

// Douglas-Peucker over x y z r.
function simplify(p: number[], tol: number, maxLen: number) {
  const n = p.length / 4;
  if (n <= 2) return p;
  const keep = new Uint8Array(n); keep[0] = keep[n - 1] = 1;
  const stack = [0, n - 1];
  while (stack.length) {
    const b = stack.pop()!, a = stack.pop()!;
    if (b - a < 2) continue;
    const ax = p[4 * a], ay = p[4 * a + 1], az = p[4 * a + 2], ar = p[4 * a + 3];
    const ex = p[4 * b] - ax, ey = p[4 * b + 1] - ay, ez = p[4 * b + 2] - az, er = p[4 * b + 3] - ar;
    const l2 = ex * ex + ey * ey + ez * ez || 1e-12;
    let worst = -1, at = -1;
    for (let i = a + 1; i < b; i++) {
      const qx = p[4 * i] - ax, qy = p[4 * i + 1] - ay, qz = p[4 * i + 2] - az;
      const t = Math.max(0, Math.min(1, (qx * ex + qy * ey + qz * ez) / l2));
      const d = Math.hypot(qx - ex * t, qy - ey * t, qz - ez * t) + Math.abs(p[4 * i + 3] - ar - er * t) * 1.5;
      if (d > worst) { worst = d; at = i; }
    }
    if (worst > tol || l2 > maxLen * maxLen) {
      if (worst <= tol) at = (a + b) >> 1;
      keep[at] = 1; stack.push(a, at, at, b);
    }
  }
  const out: number[] = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(p[4 * i], p[4 * i + 1], p[4 * i + 2], p[4 * i + 3]);
  return out;
}

// Bark relief shows on older stems; thin twigs are smooth.
export function barkWeight(pm: PartMaterial, r: number) {
  const m = (pm as PartMaterial & { mature?: [number, number] }).mature ?? [.004, .012];
  return Math.max(0, Math.min(1, (r - m[0]) / Math.max(1e-4, m[1] - m[0])));
}

export interface Twig { from: number; to: number; r: number; area: number }
const split = new WeakMap<BushModule, { twigs: Twig[]; crowd: number }>();
// Twigs of a module, split wherever a segment does not continue the
// last, and how bushy the module is. Sprays grown open, with few
// twigs, score 0 and are left as grown.
export function twigsOf(m: BushModule) {
  const had = split.get(m);
  if (had) return had;
  const s = m.seg, n = s.length / SEG, twigs: Twig[] = [];
  for (let i = 0; i < n; i++) {
    const o = i * SEG;
    if (!i || Math.abs(s[o] - s[o - SEG + 3]) + Math.abs(s[o + 1] - s[o - SEG + 4]) + Math.abs(s[o + 2] - s[o - SEG + 5]) > 1e-4 || s[o + 6] > s[o - SEG + 7] * 1.3)
      twigs.push({ from: i, to: i, r: s[o + 6], area: 0 });
    const t = twigs[twigs.length - 1]; t.to = i + 1; t.area += segLen(s, o) * (s[o + 6] + s[o + 7]) + 1e-10;
  }
  const out = { twigs, crowd: Math.min(1, Math.max(0, (twigs.length - 16) / 10)) };
  split.set(m, out);
  return out;
}

export interface Budget { stems: number; leaves: number }

function gains(list: { rank: number; area: number }[], lost: number, power: number, cap: number) {
  const acc = new Array<number>(RANKS + 1).fill(0);
  let total = lost;
  for (const f of list) { total += f.area; acc[Math.min(RANKS, Math.floor(f.rank * RANKS) + 1)] += f.area; }
  for (let i = 1; i <= RANKS; i++) acc[i] += acc[i - 1];
  return acc.map(a => total <= 0 || !list.length ? 1 : Math.min(cap, Math.pow(total / Math.max(a, total * .02), power)));
}

const segLen = (s: Float32Array, o: number) => Math.sqrt((s[o + 3] - s[o]) ** 2 + (s[o + 4] - s[o + 1]) ** 2 + (s[o + 5] - s[o + 2]) ** 2);

// Find where each attachment's expanded copy sits in `seg`. Copies
// that cannot be found stay ordinary stems.
function findSprays(plant: BushPlant, modules: BushModule[] | undefined) {
  const list = plant.attachments, s = plant.seg;
  const out: { a: NonNullable<BushPlant["attachments"]>[number]; o: number; gain: number }[] = [];
  if (!list?.length || !modules?.length) return out;
  let need = 0;
  for (const a of list) { const m = modules[a.module]; if (!m || m.seg.length < SEG || m.cards?.length) return []; need += m.seg.length; }
  const fits = (o: number, a: (typeof list)[number]) => {
    const m = modules[a.module].seg, last = m.length - SEG;
    if (o < 0 || o + m.length > s.length) return false;
    if (Math.abs(s[o] - a.at[0]) > 2e-3 || Math.abs(s[o + 2] - a.at[2]) > 2e-3 || Math.abs(s[o + 1] - a.at[1]) > .3) return false;
    // Copies may be lifted clear of the ground, so compare taper.
    const g0 = s[o + 6] / Math.max(1e-6, m[6]), g1 = s[o + last + 7] / Math.max(1e-6, m[last + 7]);
    return Math.abs(g0 - g1) < .03 * g0 + 1e-3;
  };
  // Copies usually sit together near the end, in order. Dressing may
  // slip a few segments in between.
  let o = Math.max(0, s.length - need);
  const seek = (a: (typeof list)[number], from: number, to: number) => {
    for (let q = Math.max(0, from); q <= Math.min(to, s.length - SEG); q += SEG) if (fits(q, a)) return q;
    return -1;
  };
  let start = seek(list[0], o - 200 * SEG, s.length);
  if (start < 0) start = seek(list[0], 0, s.length);
  if (start >= 0) o = start;
  for (const a of list) {
    const hit = fits(o, a) ? o : seek(a, o, o + 24 * SEG);
    if (hit < 0) continue;
    const m = modules[a.module].seg;
    out.push({ a, o: hit, gain: s[hit + 6] / Math.max(1e-6, m[6]) });
    o = hit + m.length;
  }
  return out;
}

export function skeleton(plant: BushPlant, look: Look, transfer: BushTransfer, budget: Budget, modules?: BushModule[]): Skeleton {
  const s = plant.seg, c = plant.cards ?? new Float32Array(0);
  const mine = look.of(plant), parts = mine.parts;
  const lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9];
  const grow = (x: number, y: number, z: number, r = 0) => {
    if (x - r < lo[0]) lo[0] = x - r; if (x + r > hi[0]) hi[0] = x + r;
    if (y - r < lo[1]) lo[1] = y - r; if (y + r > hi[1]) hi[1] = y + r;
    if (z - r < lo[2]) lo[2] = z - r; if (z + r > hi[2]) hi[2] = z + r;
  };
  const g3 = [0, 0, 0];
  const partOf = (v: number) => Math.max(0, Math.min(parts.length - 1, v | 0));

  const found = findSprays(plant, modules);
  const sprays: Spray[] = [];
  let own = s;
  if (found.length) {
    let taken = 0;
    for (const { a } of found) taken += modules![a.module].seg.length;
    own = new Float32Array(s.length - taken);
    let from = 0, to = 0;
    for (const { a, o } of found) { own.set(s.subarray(from, o), to); to += o - from; from = o + modules![a.module].seg.length; }
    own.set(s.subarray(from), to);
    for (const { a, o, gain } of found) {
      const m = modules![a.module], n = m.seg.length, part = partOf(s[o + S.part]);
      let area = 0, tone = 0, hue = 0;
      for (let q = o; q < o + n; q += SEG) {
        const w = segLen(s, q) * (s[q + 6] + s[q + 7]) + 1e-10;
        area += w; tone += w * (s[q + S.tone] > 0 ? s[q + S.tone] : 1); hue += w * s[q + S.hue];
        grow(s[q + 3], s[q + 4], s[q + 5], s[q + 7]);
      }
      const col = [0, 0, 0]; colourOf(parts[part], hue / area, tone / area, col);
      const h = m.length * a.scale * .5;
      sprays.push({ module: a.module, at: a.at, dir: a.dir, scale: a.scale, gain, o, part, col, hue: hue / area, tone: tone / area, area, rank: 0,
        mid: [a.at[0] + a.dir[0] * h, a.at[1] + a.dir[1] * h, a.at[2] + a.dir[2] * h],
        seed: hash(a.at[0] * 13.1 + a.at[1] * 7.7 + a.at[2] * 3.3 + a.roll) });
    }
  }

  const raw: Stem[] = [], debris: Stem[] = [];
  for (const ch of chains(own)) {
    const o = ch[0] * SEG;
    const pts = [own[o], own[o + 1], own[o + 2], own[o + 6]];
    let len = 0, area = 0, mx = 0, my = 0, mz = 0, tone = 0, hue = 0, top = own[o + 1];
    for (const i of ch) {
      const q = i * SEG, l = segLen(own, q);
      if (l < 1e-5) continue;
      const a = l * (own[q + 6] + own[q + 7]) + 1e-9;
      len += l; area += a;
      mx += a * (own[q] + own[q + 3]) / 2; my += a * (own[q + 1] + own[q + 4]) / 2; mz += a * (own[q + 2] + own[q + 5]) / 2;
      tone += a * (own[q + S.tone] > 0 ? own[q + S.tone] : 1); hue += a * own[q + S.hue];
      if (own[q + 4] > top) top = own[q + 4];
      pts.push(own[q + 3], own[q + 4], own[q + 5], own[q + 7]);
    }
    if (len <= 0) continue;
    const part = partOf(own[o + S.part]), pm = parts[part], col = [0, 0, 0];
    const r = area / len / 2;
    colourOf(pm, hue / area, tone / area, col);
    const layer = mine.bark[part], bark = layer >= 0 ? barkWeight(pm, r) : 0;
    if (bark > 0) {
      texelGain(pm, hue / area, tone / area, g3);
      for (let q = 0; q < 3; q++) col[q] += (g3[q] * look.bark[layer].mean[q] - col[q]) * bark;
    }
    const e = pts.length - 4;
    const ground = part === PART.litter || (top < .35 && own[o + S.along] === 0 && own[ch[ch.length - 1] * SEG + S.along] === 0 &&
      Math.hypot(pts[e] - pts[0], pts[e + 2] - pts[2]) > 1.5 * Math.abs(pts[e + 1] - pts[1]));
    if (!ground) for (let i = 0; i < pts.length; i += 4) grow(pts[i], pts[i + 1], pts[i + 2], pts[i + 3]);
    (ground ? debris : raw).push({ pts, full: pts, len, area, r, part, col, bark, ground,
      seed: hash(own[o + S.seed] * 91 + o * .013 + own[o] * 7), mid: [mx / area, my / area, mz / area], rank: 0 });
  }

  const all: Leaf[] = [], small: Leaf[] = [], snow: Leaf[] = [];
  for (let o = 0; o < c.length; o += CARD) {
    const len = Math.hypot(c[o + 3], c[o + 4], c[o + 5]), width = Math.hypot(c[o + 6], c[o + 7], c[o + 8]);
    if (len < 1e-4 || width < 1e-5) continue;
    const part = partOf(c[o + C.part]);
    const sprite = pickSprite(mine, part, c[o + C.variant]);
    const col = [0, 0, 0]; colourOf(parts[part], c[o + C.hue], c[o + C.tone], col);
    if (sprite >= 0) { texelGain(parts[part], c[o + C.hue], c[o + C.tone], col); for (let q = 0; q < 3; q++) col[q] *= look.sprites[sprite].mean[q]; }
    const fill = sprite >= 0 ? look.sprites[sprite].fill : .6;
    const ground = part === PART.litter, tiny = !ground && len < .016;
    const tuft = !ground && (part === PART.leaf || part === PART.dryLeaf) && len / (2 * width) < 3 && len > .06 && sprite >= 0;
    const leaf: Leaf = { o, part, sprite, col, len, width, area: 2 * len * width * fill * .6, ground, tiny, tuft,
      mid: [c[o] + c[o + 3] / 2, c[o + 1] + c[o + 4] / 2, c[o + 2] + c[o + 5] / 2],
      rank: 0, seed: hash(c[o + C.seed] * 57 + o * .0071) };
    if (part === PART.snow) { snow.push(leaf); continue; }
    if (ground || tiny) { small.push(leaf); continue; }
    grow(c[o], c[o + 1], c[o + 2], width * .7); grow(c[o] + c[o + 3], c[o + 1] + c[o + 4], c[o + 2] + c[o + 5], width * .7);
    all.push(leaf);
  }
  if (lo[0] > hi[0]) { lo.fill(-.1); hi.fill(.1); }
  const height = Math.max(.2, hi[1]);
  const radius = Math.max(.15, Math.max(-lo[0], hi[0], -lo[2], hi[2]));
  const span = Math.max(height, radius * 1.6);

  let woodArea = 0, leafArea = 0;
  const attached = sprays.length;
  for (const st of raw) woodArea += st.area;
  for (const sp of sprays) woodArea += sp.area;
  // Crowded crowns lose whole sprays in clumps. The gaps survive
  // minification, where thinning single twigs only greys the mass.
  let bushy = 0;
  for (const sp of sprays) bushy += twigsOf(modules![sp.module]).crowd / sprays.length;
  const clump = bushy * Math.min(.35, Math.max(0, (woodArea / Math.max(.05, 2 * radius * height) - .2) * 1.8));
  if (clump > 0 && sprays.length > 30) {
    const w = 7 / Math.max(1, span * .7), ph = sprays.length * .37;
    const val = sprays.map(({ mid: [x, y, z], seed }) => .7 * (.5 + .5 * Math.sin(x * w + ph + 1.3 * Math.sin(y * w * .8)) * Math.sin(z * w * 1.1 + y * w * .7 + ph * 2)) + .3 * seed);
    const cut = [...val].sort((a, b) => a - b)[Math.floor(clump * val.length)];
    let n = 0;
    sprays.forEach((sp, i) => { if (val[i] < cut) woodArea -= sp.area; else sprays[n++] = sp; });
    sprays.length = n;
  }
  for (const l of all) leafArea += l.area;
  const total = woodArea + leafArea, leafiness = total > 0 ? leafArea / total : 0;
  const hybrid = leafiness < .25 && raw.length > 20;

  // Thick, long and exposed stems survive longest. Jitter spreads the
  // survivors over the crown.
  const t4 = [0, 0, 0, 1];
  const score = new Map<object, number>();
  const open = (m: number[]) => { transfer.sample(m[0], m[1], m[2], t4, 0); return t4[3]; };
  // Limbs that carry the structure are chosen strictly by girth.
  for (const st of raw) score.set(st, st.r * Math.pow(st.len + .03, .6) * (.75 + .5 * st.seed) * (.8 + .4 * open(st.mid)));
  raw.sort((a, b) => score.get(b)! - score.get(a)!);

  // Wood buried in evergreen foliage needs little detail.
  // Small shrubs need fewer ribbons.
  // Shared sprays carry most of the twigs for far less, so crowns
  // that have them keep fewer ribbons.
  const cap = Math.round(budget.stems * (leafiness > .6 ? .2 : Math.min(1.15, Math.max(.6, .45 + .2 * span)) * (sprays.length ? 1 : 1.3)));
  let tol = span * .004, count = 0;
  const fit = () => {
    count = 0;
    // Only the leading limbs need fine curves.
    raw.forEach((st, i) => { st.pts = simplify(st.full, tol * (i < 12 ? 1 : 2) + st.r * .2, span * .6); count += st.pts.length / 4 - 1; });
  };
  fit();
  for (let i = 0; i < 2 && count > cap; i++) { tol *= 1.5; fit(); }
  let stems = raw, lost = 0;
  if (count > cap) {
    let used = 0, cut = 0;
    while (cut < raw.length && used + raw[cut].pts.length / 4 - 1 <= cap) used += raw[cut++].pts.length / 4 - 1;
    stems = raw.slice(0, cut); count = used;
    for (let i = cut; i < raw.length; i++) lost += raw[i].area;
  }
  // The first stretch of the order is limbs only. Beyond it sprays
  // and finer stems thin together.
  const lead = hybrid && sprays.length ? .12 : 0;
  let used = 0;
  for (const st of stems) {
    const k = st.pts.length / 4 - 1;
    // Fine stems go before the sprays, which cover more per quad.
    const u = (used + k * .5) / Math.max(1, count);
    st.rank = lead && u > lead ? lead + (1 - lead) * Math.pow((u - lead) / (1 - lead), .8) : u;
    used += k;
  }
  for (const sp of sprays) score.set(sp, (.2 + sp.seed) * (.7 + .6 * open(sp.mid)));
  sprays.sort((a, b) => score.get(b)! - score.get(a)!);
  sprays.forEach((sp, i) => { const u = (i + .5) / sprays.length; sp.rank = lead + (1 - lead) * (lead ? Math.pow(u, 1.5) : u); });

  for (const l of all) {
    // Mostly stochastic, favouring large and exposed leaves.
    score.set(l, (.25 + l.seed) * (.6 + .8 * open(l.mid)) * Math.pow(l.area + 1e-6, .25));
  }
  const sorted = [...all].sort((a, b) => score.get(b)! - score.get(a)!);
  const leaves = sorted.slice(0, budget.leaves);
  leaves.forEach((l, i) => { l.rank = (i + .5) / leaves.length; });
  let lostLeaf = 0;
  for (let i = leaves.length; i < sorted.length; i++) lostLeaf += sorted[i].area;

  for (const d of debris) d.pts = simplify(d.full, .006, 1);
  const flat = new Array<number>(RANKS + 1).fill(1);
  // Survivors make up a little of the wood that has no ribbon.
  const spare = Math.min(1.12, 1 + lost / Math.max(1e-6, woodArea - lost));
  return { plant, look: mine, stems, leaves, sprays, attached, extras: [...debris, ...small], snow, allStems: raw, allLeaves: all, lo, hi, height, radius,
    hybrid,
    gone: hybrid ? shares([...stems, ...sprays, ...leaves], lost + lostLeaf, spare) : flat.map(() => 0),
    stemGain: hybrid ? flat.map(() => spare) : gains([...stems, ...sprays], lost, .85, leafiness > .6 ? 1.3 : 2),
    // Leaves scale in two directions; overlap eats part of the gain.
    leafGain: hybrid ? flat : gains(leaves, lostLeaf, .3, 1.45),
    leafiness, density: total / Math.max(.05, 2 * radius * height) };
}

// Share of the area held by everything ranked at or above i / RANKS.
function shares(list: { rank: number; area: number }[], lost: number, spare: number) {
  const acc = new Array<number>(RANKS + 1).fill(0);
  let total = lost;
  for (const f of list) { total += f.area; acc[Math.min(RANKS, Math.floor(f.rank * RANKS) + 1)] += f.area; }
  for (let i = 1; i <= RANKS; i++) acc[i] += acc[i - 1];
  // What never had a ribbon joins in gradually as pruning proceeds.
  const kept = Math.max(1e-9, total - lost);
  return acc.map(a => {
    if (total <= 0) return 0;
    const cut = Math.max(0, Math.min(1, 1 - a / kept));
    return Math.max(0, Math.min(1, cut * kept * spare / total + Math.max(0, 1 - kept * spare / total) * Math.min(1, cut * 2.5)));
  });
}
