import { PART } from "./lead-types";
import type { BushTransfer, PartMaterial } from "./lead-types";
import { ACROSS, BANDS, sprayEnds, type Atlas } from "./lod-bake";
import { LEAFY, type Look } from "./lod-look";
import { RANKS, type Leaf, type Skeleton, type Spray, type Stem } from "./lod-skeleton";

// Packs every drawable of every plant into one float table that the
// vertex shader pulls from.

export const PRIM = 5, VERT = 3, CHUNK = 8, DATA_W = 2048;
export const VIEW = 1 + BANDS * 2 * ACROSS * VERT; // texels per impostor view
export const KIND = { stem: 0, leaf: 1, spray: 2 };
// Ranks of things outside the pruning order.
export const EXTRA = 2, SNOW = 3;

// A run of primitives drawn together, in ascending rank.
export interface Run { first: number; count: number; c: number[]; ranks: Float32Array; cost: Float32Array; solid: number; reach: number }

export interface Packed {
  runs: Run[]; extra: Run; snow: Run;
  view: number; gain: number;
  height: number; radius: number;
  quads: number; leafiness: number; hybrid: boolean;
}

const q8 = (v: number) => Math.max(0, Math.min(255, Math.round(v * 255)));
const qn = (v: number, n: number) => Math.max(0, Math.min(n, Math.round(v * n)));
const pack3 = (a: number, b: number, c: number) => q8(a) * 65536 + q8(b) * 256 + q8(c);
export const packColour = (c: number[]) => pack3(Math.sqrt(Math.max(0, c[0])), Math.sqrt(Math.max(0, c[1])), Math.sqrt(Math.max(0, c[2])));
// roughness 6, transmission 6, specular 4, leaf 3, extra 5
export const packMat = (rough: number, trans: number, spec: number, leaf: number, extra = 0) =>
  (((qn(rough, 63) * 64 + qn(trans, 63)) * 16 + qn(spec, 15)) * 8 + qn(leaf, 7)) * 32 + Math.max(0, Math.min(31, extra));
const packDir = (x: number, y: number, z: number) => pack3(x * .5 + .5, y * .5 + .5, z * .5 + .5);
const tag = (kind: number, rank: number) => kind * 8 + rank;

class Table {
  data: Float32Array = new Float32Array(1 << 20);
  n = 0;
  take(k: number) {
    while ((this.n + k) * 4 > this.data.length) { const d = new Float32Array(this.data.length * 2); d.set(this.data); this.data = d; }
    const at = this.n; this.n += k; return at;
  }
  set(t: number, a: number, b: number, c: number, d: number) {
    const o = t * 4, D = this.data; D[o] = a; D[o + 1] = b; D[o + 2] = c; D[o + 3] = d;
  }
}

export interface Tables { data: Float32Array; rows: number; plants: Packed[]; spriteBase: number; barkBase: number; sprayBase: number }

// `cost` is roughly the area the card covers, in square metres.
type Item = { rank: number; mid: number[]; cost?: number; emit: (at: number) => void };

export function packAll(sks: Skeleton[], trs: BushTransfer[], look: Look, atlas: Atlas): Tables {
  const T = new Table();
  const spriteBase = T.take(Math.max(1, look.sprites.length) * 2);
  look.sprites.forEach((s, i) => {
    T.set(spriteBase + 2 * i, ...s.rect);
    T.set(spriteBase + 2 * i + 1, 1 / s.mean[0], 1 / s.mean[1], 1 / s.mean[2], s.rough);
  });
  const barkBase = T.take(Math.max(1, look.bark.length));
  look.bark.forEach((b, i) => T.set(barkBase + i, 1 / b.mean[0], 1 / b.mean[1], 1 / b.mean[2], b.rough));
  const sprayBase = T.take(Math.max(1, atlas.sprays.length));
  atlas.sprays.forEach((s, i) => { if (s) T.set(sprayBase + i, s.x / atlas.width, s.y / atlas.height, s.w / atlas.width, s.h / atlas.height); });

  const t4 = [0, 0, 0, 1];
  const plants = sks.map((sk, pi): Packed => {
    const tr = trs[pi], parts = sk.look.parts, cards = sk.plant.cards;
    const mat = (pm: PartMaterial, part: number, extra = 0) => packMat(pm.roughness, pm.transmission, pm.specular, LEAFY[part] ?? 0, extra);
    const light = (at: number, x: number, y: number, z: number) => { tr.sample(x, y, z, t4, 0); T.set(at + 3, t4[0], t4[1], t4[2], t4[3]); };

    const stem = (st: Stem, out: Item[], rank = st.rank) => {
      const p = st.pts, n = p.length / 4, pm = parts[st.part];
      const layer = sk.look.bark[st.part], col = packColour(st.col);
      const m = mat(pm, st.part, st.bark > 0 ? Math.min(31, layer + 1) : 0);
      const tile = pm.tile > 0 ? pm.tile : .3;
      const dirs: number[] = [];
      for (let i = 0; i < n; i++) {
        let x = 0, y = 0, z = 0;
        for (let u = Math.max(0, i - 1); u < Math.min(n - 1, i + 1); u++) {
          const a = u * 4, dx = p[a + 4] - p[a], dy = p[a + 5] - p[a + 1], dz = p[a + 6] - p[a + 2], l = Math.hypot(dx, dy, dz);
          if (l > 1e-7) { x += dx / l; y += dy / l; z += dz / l; }
        }
        const l = Math.hypot(x, y, z) || 1; dirs.push(packDir(x / l, y / l, z / l));
      }
      let arc = st.seed * 3;
      for (let i = 0; i < n - 1; i++) {
        const a = i * 4, b = a + 4, len = Math.hypot(p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2]);
        const mid = [(p[a] + p[b]) / 2, (p[a + 1] + p[b + 1]) / 2, (p[a + 2] + p[b + 2]) / 2];
        const v0 = (arc / tile) % 64; arc += len;
        out.push({ rank, mid, emit(at) {
          T.set(at, p[a], p[a + 1], p[a + 2], p[a + 3]);
          T.set(at + 1, p[b], p[b + 1], p[b + 2], p[b + 3]);
          T.set(at + 2, col, m, tag(KIND.stem, rank), dirs[i]);
          light(at, mid[0], mid[1], mid[2]);
          T.set(at + 4, dirs[i + 1], v0, 1 / tile, st.bark);
        } });
      }
    };
    const leaf = (l: Leaf, out: Item[], rank = l.rank) => {
      const o = l.o, pm = parts[l.part], col = packColour(l.col);
      const tuft = l.tuft && sk.leafiness > .5;
      const m = mat(pm, l.part, l.part === PART.snow ? 2 : tuft ? 3 : 0);
      // How far the card turns toward the eye when seen edge-on.
      const slender = l.len / (2 * l.width);
      const turn = l.part === PART.litter ? 0 : l.part === PART.snow ? .5 : slender > 6 ? .45 : tuft ? .4 : l.part === PART.leaf ? .7 : l.part === PART.dryLeaf ? .35 : .8;
      const tx = cards[o] + cards[o + 3], ty = cards[o + 1] + cards[o + 4], tz = cards[o + 2] + cards[o + 5];
      out.push({ rank, mid: l.mid, cost: .6 * l.len * l.width, emit(at) {
        T.set(at, cards[o], cards[o + 1], cards[o + 2], l.sprite);
        T.set(at + 1, tx, ty, tz, turn);
        T.set(at + 2, col, m, tag(KIND.leaf, rank), l.sprite >= 0 ? look.sprites[l.sprite].trans : pm.transmission);
        let w4 = slender > 6 ? 1 : 0;
        if (tuft) {
          // Light differs from the buried base to the open tip.
          tr.sample(tx, ty, tz, t4, 0);
          w4 = pack3(t4[3], t4[1] * .5 + .5, l.seed);
          tr.sample(cards[o], cards[o + 1], cards[o + 2], t4, 0);
          T.set(at + 3, t4[0], t4[1], t4[2], t4[3]);
        } else light(at, l.mid[0], l.mid[1], l.mid[2]);
        T.set(at + 4, cards[o + 6], cards[o + 7], cards[o + 8], w4);
      } });
    };
    const spray = (sp: Spray, out: Item[]) => {
      const t = atlas.sprays[sp.module]!, k = sp.scale, d = sp.dir;
      const ends = sprayEnds(t, sk.plant.seg, sp.o, parts[sp.part]);
      const col = packColour(ends.a), col2 = packColour(ends.b), m = mat(parts[sp.part], sp.part);
      const pick = Math.floor(sp.seed * 4);
      out.push({ rank: sp.rank, mid: sp.mid, cost: 2 * t.half * (t.y1 - t.y0) * k * k, emit(at) {
        T.set(at, sp.at[0] + d[0] * t.y0 * k, sp.at[1] + d[1] * t.y0 * k, sp.at[2] + d[2] * t.y0 * k, sp.module * 4 + pick);
        T.set(at + 1, sp.at[0] + d[0] * t.y1 * k, sp.at[1] + d[1] * t.y1 * k, sp.at[2] + d[2] * t.y1 * k, t.half * k);
        T.set(at + 2, col, m, tag(KIND.spray, sp.rank), sp.gain / k / t.gain);
        light(at, sp.mid[0], sp.mid[1], sp.mid[2]);
        T.set(at + 4, col2, t.h / ((t.y1 - t.y0) * k), 0, 0);
      } });
    };

    const run = (items: Item[]): Run => {
      items.sort((a, b) => a.rank - b.rank);
      const first = T.take(items.length * PRIM), c = [0, 0, 0];
      const ranks = new Float32Array(items.length), cost = new Float32Array(items.length + 1);
      items.forEach((it, i) => {
        it.emit(first + i * PRIM);
        c[0] += it.mid[0]; c[1] += it.mid[1]; c[2] += it.mid[2];
        ranks[i] = it.rank; cost[i + 1] = cost[i] + (it.cost ?? 0);
      });
      // The leading chunks hold the stoutest wood.
      const solid = Math.ceil(items.length / CHUNK * (sk.leafiness > .5 ? .4 : .08));
      for (let q = 0; q < 3; q++) c[q] /= Math.max(1, items.length);
      let reach = 0;
      for (const it of items) reach = Math.max(reach, Math.hypot(it.mid[0] - c[0], it.mid[2] - c[2]));
      return { first, count: items.length, c, ranks, cost, solid, reach: reach + .6 };
    };

    const G = sk.radius > .7 ? 4 : 1;
    const groups: Item[][] = Array.from({ length: G }, () => []);
    const cx = (sk.lo[0] + sk.hi[0]) / 2, cz = (sk.lo[2] + sk.hi[2]) / 2;
    const grp = (m: number[]) => groups[G === 1 ? 0 : (m[0] > cx ? 1 : 0) + (m[2] > cz ? 2 : 0)];
    for (const st of sk.stems) stem(st, grp(st.mid));
    for (const l of sk.leaves) leaf(l, grp(l.mid));
    for (const sp of sk.sprays) spray(sp, grp(sp.mid));
    const extra: Item[] = [], snow: Item[] = [];
    for (const e of sk.extras) if ("pts" in e) stem(e, extra, EXTRA); else leaf(e, extra, EXTRA);
    for (const l of sk.snow) leaf(l, snow, SNOW);

    const gain = T.take(RANKS + 2), ramp = atlas.ramps[pi];
    const t0 = atlas.plants[pi][0], shape = t0?.body ? [...t0.body, t0.tilt] : [];
    for (let i = 0; i <= RANKS; i++) T.set(gain + i, sk.stemGain[i], sk.leafGain[i], sk.gone[i], shape[i] ?? 0);
    // Open crowns such as aspen suckers get a little body with
    // distance, where sub-pixel stems would otherwise vanish.
    let cover = 0;
    for (const t of atlas.plants[pi]) cover += t.cover / atlas.plants[pi].length;
    const body = sk.hybrid ? 1 + .6 * Math.min(1, Math.max(0, (.12 - cover) / .04)) : 1;
    // Needle sprays turned toward the eye and lit from their open
    // tips read fuller and brighter than the photograph of them.
    // Single blades do not.
    let tufts = 0, leafy = 0;
    for (const l of sk.allLeaves) { leafy += l.area; if (l.tuft && sk.leafiness > .5) tufts += l.area; }
    const needles = leafy > 0 ? sk.leafiness * tufts / leafy : 0, lying = atlas.plants[pi][0]?.mat ?? 0;
    const full = 1.1 + (t0?.tilt ?? 0) * (1 - .3 * lying);
    T.set(gain + RANKS + 1, packColour(ramp.a), packColour(ramp.b), sk.hybrid ? body : 1 + (full - 1) * Math.min(1, needles * 1.1), 1 + .12 * needles * needles + .05 * (sk.leafiness * sk.leafiness - needles * needles));

    let rough = 0, spec = 0, wsum = 0;
    for (const f of [...sk.allStems, ...sk.sprays, ...sk.allLeaves]) { const pm = parts[f.part]; rough += pm.roughness * f.area; spec += pm.specular * f.area; wsum += f.area; }
    rough = wsum > 0 ? rough / wsum : .8; spec = wsum > 0 ? spec / wsum : .5;

    const tiles = atlas.plants[pi], view = T.take(tiles.length * VIEW);
    tiles.forEach((t, v) => {
      const base = view + v * VIEW;
      T.set(base, t.face[0], t.face[2], t.k, packMat(rough, 0, spec, sk.leafiness));
      t.grid.forEach(([u, w, d, a, b, c, e, lf, ts, tx, ty, tz, gr, gg, gb], i) => {
        const x = t.x0 + (t.x1 - t.x0) * u, y = t.y0 + (t.y1 - t.y0) * w + t.tilt * d;
        const X = t.right[0] * x + t.face[0] * d, Z = t.right[2] * x + t.face[2] * d;
        const at = base + 1 + i * VERT;
        T.set(at, X, y, Z, (t.x + u * t.w) / atlas.width);
        T.set(at + 1, a, b, c, e);
        T.set(at + 2, (t.y + w * t.h) / atlas.height, pack3(gr / 2, gg / 2, gb / 2), packDir(tx, ty, tz), pack3(lf, ts, lying));
      });
    });

    const runs = groups.filter(g => g.length).map(run);
    return { runs, extra: run(extra), snow: run(snow), view, gain, height: sk.height, radius: sk.radius,
      quads: runs.reduce((n, r) => n + r.count, 0), leafiness: sk.leafiness, hybrid: sk.hybrid };
  });

  const rows = Math.max(1, Math.ceil(T.n / DATA_W)), data = new Float32Array(rows * DATA_W * 4);
  data.set(T.data.subarray(0, T.n * 4));
  return { data, rows, plants, spriteBase, barkBase, sprayBase };
}
