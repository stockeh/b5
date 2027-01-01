import { I, PART_COUNT, SPECIES } from "./lead-types";
import type { BushContext, BushMaterials, BushPlant, BushShading, BushTransfer, RGB } from "./lead-types";
import { shadingFragment, shadingVertex } from "./shading-glsl";
import { bakeTransfer, CARD_FILL } from "./shading-transfer";

// How far each kind of plant strays in hue between colonies, as an
// [r, g, b] shift at full strength. Willows run from olive to red and
// common juniper bronzes; grey-barked kinds vary less.
const drift: Record<string, RGB> = {
  mahogany: [.06, -.01, -.05], oak: [.08, -.02, -.03], plum: [.08, -.02, -.03],
  willow: [.14, -.03, -.1], dogwood: [.1, -.05, -.02], chokecherry: [.1, -.03, -.03],
  sumac: [.07, -.01, -.05], skunkbush: [.07, -.01, -.05], smoothsumac: [.1, -.04, .02],
  sapling: [.1, -.03, -.03], maple: [.1, -.03, -.03], aspen: [.03, .01, -.04],
  juniper: [.08, 0, -.06], commonjuniper: [.14, -.04, -.04], rockjuniper: [.04, .01, -.03],
  ninebark: [.1, -.02, -.07], currant: [.06, -.01, -.05], cliffbush: [.1, -.02, -.06], rose: [.12, -.05, 0],
  rabbitbrush: [.04, .01, -.04], ceanothus: [.04, .01, -.04], yucca: [.08, 0, -.08],
};

// Forms whose colonies lean to the warm side. Common juniper bronzes
// over winter wherever the sun reaches it. Its material is already
// bronze-olive, so the lean is slight.
const warm: Record<string, number> = { commonjuniper: .3 };

function hash(i: number, j: number, k: number) {
  let h = Math.imul(i, 374761393) ^ Math.imul(j, 668265263) ^ Math.imul(k, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
function noise(x: number, z: number, k: number) {
  const i = Math.floor(x), j = Math.floor(z);
  let u = x - i, v = z - j; u = u * u * (3 - 2 * u); v = v * v * (3 - 2 * v);
  const a = hash(i, j, k), b = hash(i + 1, j, k), c = hash(i, j + 1, k), d = hash(i + 1, j + 1, k);
  return (a + (b - a) * u) * (1 - v) + (c + (d - c) * u) * v;
}

// Share of each card that blocks light, measured from its sprites.
function coverage(materials: BushMaterials | undefined) {
  const rects = new Map<string, number>();
  const img = materials?.sprites?.albedo;
  const measure = (r: number[]) => {
    const key = r.join();
    let v = rects.get(key);
    if (v !== undefined) return v;
    let sum = 0; const n = 16;
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const x = Math.min(img!.width - 1, Math.max(0, Math.floor((r[0] + r[2] * (i + .5) / n) * img!.width)));
      const y = Math.min(img!.height - 1, Math.max(0, Math.floor((r[1] + r[3] * (j + .5) / n) * img!.height)));
      sum += img!.data[4 * (y * img!.width + x) + 3];
    }
    rects.set(key, v = sum / (n * n * 255));
    return v;
  };
  return (plant: BushPlant) => {
    if (!img?.data || !plant.cards?.length) return CARD_FILL;
    const parts = materials!.partsFor?.(plant) ?? materials!.parts(plant.species);
    const fill = CARD_FILL.slice();
    for (let p = 0; p < PART_COUNT; p++) {
      const m = parts[p];
      if (!m?.sprites?.length || !fill[p]) continue;
      let s = 0;
      if (m.coverage?.length) for (const c of m.coverage) s += c / m.coverage.length;
      else for (const r of m.sprites) s += measure(r) / m.sprites.length;
      // Thin parts let some light on through.
      fill[p] = Math.max(.05, s) * (1 - .5 * (m.transmission || 0));
    }
    return fill;
  };
}

export function bushShading(ctx: BushContext): BushShading {
  const cache = new WeakMap<BushPlant, BushTransfer>();
  const fill = coverage(ctx?.materials);
  return {
    key: "shading6",
    uniforms: {},
    taps: 2,
    transfer(plant) {
      let t = cache.get(plant);
      if (!t) cache.set(plant, t = bakeTransfer(plant, fill(plant)));
      return t;
    },
    // `out` arrives holding the placement tint.
    tint(inst, o, plant, out) {
      const x = inst[o + I.x], z = inst[o + I.z], sp = plant.species;
      // Clones share a colour over roughly ten metres.
      const colony = (noise(x / 11, z / 11, sp) - .5) * 2.6 + (noise(x / 37, z / 37, sp + 50) - .5);
      const d = drift[plant.form ?? ""] ?? drift[SPECIES[sp]] ?? drift.sapling;
      const age = plant.age ?? .5, vigor = plant.vigor ?? .5;
      // Ground falling toward +z faces south.
      const south = Math.max(-1, Math.min(1, -inst[o + I.gz] * 2.5));
      const sun = (1 - inst[o + I.shade]) * (.5 + .5 * south);
      const value = (.93 + .14 * noise(x / 7, z / 7, sp + 100)) * (.95 + .1 * vigor) * (.96 + .08 * sun);
      let shift = Math.max(-1.3, Math.min(1.3, colony + (vigor - .5) * .6 - (age - .5) * .8 + (sun - .5) * .4));
      const lean = warm[plant.form ?? ""];
      if (lean) shift = Math.max(0, lean * (.5 + .7 * sun) + .4 * shift);
      for (let c = 0; c < 3; c++) out[c] *= value * (1 + .8 * d[c] * shift);
    },
    pars: shadingFragment,
    vertexPars: shadingVertex,
  };
}
