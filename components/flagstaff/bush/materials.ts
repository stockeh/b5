import { C, CARD, PART, PART_COUNT, type BushMaterials, type BushPlant, type PartMaterial, type Pixels, type RGB } from "./lead-types";
import { bakeAtlas, spriteMips, type BakedSet } from "./materials-atlas";
import { bakeBark } from "./materials-bark";
import { clearFields, luma, type C3 } from "./materials-core";
import { alternates, barkRecipes, forms, slotForms, tipRamp, twigHues, type Look, type Slot, type Wood } from "./materials-species";

// Generated PBR materials for the winter shrubs. Everything is built
// from code at load; nothing is downloaded.

export interface BushPartMaterial extends PartMaterial {
  texelMean: RGB;
  // Card parts only.
  aspect?: number;     // natural width / length of the sprite
  length?: number;     // natural card length in metres
  coverage?: number[]; // mean coverage of each sprite
  // Wood only: radius range (m) over which twig skin turns to bark.
  mature?: [number, number];
}

export interface BushMaterialSet extends BushMaterials {
  parts(species: number): BushPartMaterial[];
  partsFor(plant: BushPlant): BushPartMaterial[];
  barkLayerFor(plant: BushPlant, part: number): number;
  // Mean linear colour of each bark layer.
  barkMeans: RGB[];
  // Optional mip chains. Pass an alpha cutoff to preserve coverage.
  spriteMips(cut?: number): { albedo: Pixels[]; normal: Pixels[] };
}

const slots: [number, Slot | "plume" | "snow"][] = [
  [PART.dryLeaf, "dry"], [PART.leaf, "leaf"], [PART.bud, "bud"], [PART.catkin, "catkin"],
  [PART.plume, "plume"], [PART.fruit, "fruit"], [PART.snow, "snow"], [PART.litter, "litter"],
];
// Shading no longer adds chroma to foliage, so the share it used to add
// is carried here, weighted by how leafy each part is treated.
const leafy: Record<number, number> = { [PART.dryLeaf]: 1, [PART.leaf]: 1, [PART.bud]: .5, [PART.catkin]: .8, [PART.plume]: .6, [PART.fruit]: .3 };
const chroma = (c: C3, k: number): RGB => {
  const l = .3 * c[0] + .59 * c[1] + .11 * c[2], g = 1 + .2 * k;
  return [0, 1, 2].map(i => Math.min(1, Math.max(.004, l + (c[i] - l) * g))) as RGB;
};
const mul = (a: C3, b: C3): RGB => [Math.min(1, a[0] * b[0]), Math.min(1, a[1] * b[1]), Math.min(1, a[2] * b[2])];

// Weathering by plant: old and stressed plants carry greyer wood and
// more bronzed foliage; young vigorous ones are fresher.
function weather(c: C3, w: number, leafy: boolean): RGB {
  if (!w) return [c[0], c[1], c[2]];
  if (leafy) return [c[0] * (1 + .14 * w), c[1] * (1 - .02 * w), c[2] * (1 - .06 * w)];
  const l = luma(c[0], c[1], c[2]), t = .22 * w, k = 1 + .06 * w;
  return [0, 1, 2].map(i => Math.max(.005, (c[i] + (l - c[i]) * t) * k)) as RGB;
}

function build(look: Look, sets: Record<string, BakedSet>, w = 0): BushPartMaterial[] {
  const out = new Array<BushPartMaterial>(PART_COUNT);
  const wood = (m: Wood, k = 1): BushPartMaterial => {
    const r = barkRecipes[m.layer];
    return { albedo: weather(m.a, w * k, false), albedo2: weather(m.b, w * k, false), roughness: Math.min(1, m.rough + .04 * w * k),
      transmission: 0, specular: m.spec, tile: r.tile, sprites: [], texelMean: r.mean, mature: look.mature };
  };
  out[PART.bark] = wood(look.bark); out[PART.twig] = wood(look.twig, .7); out[PART.dead] = wood(look.dead, 0);
  for (const [part, slot] of slots) {
    const fixed = slot === "plume" || slot === "snow";
    const s = sets[fixed ? slot : look[slot]], tint = fixed ? undefined : look.tint?.[slot];
    let a = tint ? tint[0] : mul(s.mean, s.ramp[0]), b = tint ? tint[1] : mul(s.mean, s.ramp[1]);
    if (part === PART.leaf) { const k = look.leaf === "needles" || look.leaf === "scales" ? .5 : 1; a = weather(a, w * k, true); b = weather(b, w * k, true); }
    // Common juniper's colours were set for shading without that boost.
    const boost = part === PART.leaf && look.leaf === "needles" ? 0 : leafy[part] ?? 0;
    if (boost) { a = chroma(a, boost); b = chroma(b, boost); }
    out[part] = {
      albedo: a, albedo2: b,
      roughness: s.rough, transmission: s.trans, specular: s.spec, tile: 0, sprites: s.rects,
      texelMean: s.mean, aspect: s.aspect, length: s.size, coverage: s.cover,
    };
  }
  return out;
}

export function formOf(plant: { species: number; form?: string }) {
  const list = slotForms[plant.species] ?? slotForms[0];
  return plant.form && Object.prototype.hasOwnProperty.call(forms, plant.form) ? plant.form : list[0];
}

// Three weathering classes keep the number of distinct tables small.
const wearOf = (p: { age?: number; vigor?: number }) => {
  const w = ((p.age ?? .5) - .5) * 1.6 - ((p.vigor ?? .6) - .6) * 1.2;
  return w > .35 ? 1 : w < -.35 ? -1 : 0;
};

let cached: BushMaterialSet | null = null;

// The generated pixels, which may be baked in a worker.
export function bakeBushMaterials(size = 256) {
  const layers = barkRecipes.map(r => bakeBark(r, size));
  const atlas = bakeAtlas();
  clearFields();
  return { layers, atlas };
}

export function bushMaterials(baked?: ReturnType<typeof bakeBushMaterials>): BushMaterialSet {
  if (cached) return cached;
  const size = 256;
  const { layers, atlas } = baked ?? bakeBushMaterials(size);
  const table = new Map<string, BushPartMaterial[]>();
  const get = (form: string, w: number, swap = "") => {
    const key = `${form}/${w}/${swap}`; let t = table.get(key);
    if (!t) {
      let look = forms[form];
      if (swap) { look = { ...look }; for (const s of swap.split(",")) { const [slot, to] = s.split("="); look[slot as Slot] = to; } }
      table.set(key, t = build(look, atlas.sets, w));
    }
    return t;
  };
  const ramped = new WeakMap<Float32Array, BushPartMaterial[]>();
  const fitted = new WeakMap<Float32Array, string>();
  const fit = (form: string, cards: Float32Array | undefined) => {
    if (!cards?.length) return "";
    let hit = fitted.get(cards);
    if (hit !== undefined) return hit;
    const look = forms[form], out: string[] = [];
    for (const [part, slot] of slots) {
      if (slot === "plume" || slot === "snow") continue;
      const alt = alternates.find(a => a[0] === look[slot]); if (!alt) continue;
      let n = 0, len = 0, wid = 0;
      for (let o = 0; o < cards.length; o += CARD) if (cards[o + C.part] === part) {
        n++; len += Math.hypot(cards[o + C.ax], cards[o + C.ay], cards[o + C.az]); wid += 2 * Math.hypot(cards[o + C.sx], cards[o + C.sy], cards[o + C.sz]);
      }
      if (n && alt[2](len / n, wid / (len || 1))) out.push(`${slot}=${alt[1]}`);
    }
    fitted.set(cards, hit = out.join(","));
    return hit;
  };
  const layer = (form: string, part: number) => {
    const l = forms[form];
    return (part === PART.bark ? l.bark : part === PART.dead ? l.dead : l.twig).layer;
  };
  const sprites = { albedo: atlas.albedo, normal: atlas.normal };
  return cached = {
    parts: s => get(formOf({ species: s }), 0),
    partsFor: p => {
      const f = formOf(p), w = wearOf(p), t = get(f, w, fit(f, p.cards)), tips = forms[f].tips;
      if (!tips || !p.seg?.length) return t;
      let own = ramped.get(p.seg);
      if (!own) {
        const q = twigHues(p.seg, tips.from, tips.to);
        own = t;
        if (q) {
          const [a, b] = tipRamp(tips, q[0], q[1], q[2]);
          own = t.slice(); own[PART.twig] = { ...t[PART.twig], albedo: weather(a, w * .7, false), albedo2: weather(b, w * .7, false) };
        }
        ramped.set(p.seg, own);
      }
      return own;
    },
    sprites,
    bark: { size, albedo: layers.map(l => l.albedo), normal: layers.map(l => l.normal) },
    barkLayer: (s, part) => layer(formOf({ species: s }), part),
    barkLayerFor: (p, part) => layer(formOf(p), part),
    barkMeans: barkRecipes.map(r => r.mean),
    spriteMips: cut => ({ albedo: spriteMips(sprites.albedo, false, cut), normal: spriteMips(sprites.normal, true) }),
  };
}
