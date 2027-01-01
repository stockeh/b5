import type { BarkRecipe } from "./materials-bark";
import type { C3 } from "./materials-core";

// Winter appearance of Front Range shrubs, after the Colorado Division
// of Wildlife "Winter Guide to Central Rocky Mountain Shrubs". Albedos
// are linear. Measured deciduous bark spans 0.07-0.40; these sit in the
// lower half so that thin stems stay distinct from sunlit dry grass.

const recipes: BarkRecipe[] = [];
const R = (name: string, style: BarkRecipe["style"], tile: number, mean: C3, outer: C3, inner: C3, depth: number, rough: number, more: Partial<BarkRecipe> = {}) =>
  recipes.push({ name, style, tile, mean, outer, inner, depth, rough, seed: 101 + recipes.length * 37, ...more }) - 1;

// Bark relief only resolves on stems thicker than about a centimetre,
// so layers are shared between forms and recoloured per form.
const L = {
  fissured: R("fissured", "fissured", .1, [.14, .125, .112], [.2, .185, .17], [.11, .085, .07], 1.1, .84,
    { cols: 12, gap: .14, cross: .25, patch: [.16, .14, .122], lichen: 3 }),
  scaly: R("scaly", "fissured", .1, [.105, .088, .08], [.15, .132, .124], [.085, .06, .052], 1.3, .8,
    { cols: 12, gap: .14, cross: .8, patch: [.125, .105, .1], lenticels: 24, lentLen: 3, lentCol: [.2, .16, .13] }),
  smooth: R("smooth", "smooth", .12, [.15, .138, .125], [.2, .186, .172], [.11, .09, .078], .3, .62,
    { cols: 4, patch: [.155, .142, .13], patchiness: .8, lenticels: 45, lentLen: 2.4, lentCol: [.27, .25, .22], scars: 3, lichen: 2 }),
  cherry: R("cherry", "smooth", .12, [.105, .082, .074], [.13, .098, .088], [.08, .058, .05], .3, .52,
    { bands: 1, patch: [.155, .145, .14], patchiness: .8, lenticels: 80, lentLen: 7, lentCol: [.27, .21, .16], scars: 2 }),
  aspen: R("aspen", "smooth", .14, [.24, .235, .205], [.34, .335, .3], [.08, .07, .06], .25, .66,
    { patch: [.26, .265, .225], patchiness: .8, lenticels: 40, lentLen: 4.5, lentCol: [.11, .095, .085], scars: 3 }),
  fibrous: R("fibrous", "shreddy", .12, [.14, .118, .102], [.22, .2, .185], [.14, .095, .072], 1.5, .88, { cols: 20, rows: 2, patch: [.17, .15, .135] }),
  peeling: R("peeling", "shreddy", .1, [.15, .105, .08], [.21, .17, .145], [.19, .115, .075], 1, .84, { cols: 15, rows: 2, patch: [.23, .2, .175] }),
  dead: R("dead", "dead", .12, [.19, .178, .163], [.3, .29, .27], [.15, .128, .108], .8, .88, { cols: 9, patch: [.24, .212, .182] }),
  twig: R("twig", "twig", .06, [.14, .095, .075], [.18, .122, .096], [.11, .072, .056], .2, .55,
    { patch: [.18, .15, .135], patchiness: .35, lenticels: 40, lentLen: .9, lentCol: [.27, .23, .2], scars: 3 }),
};
export const barkRecipes = recipes;

export type Slot = "dry" | "leaf" | "bud" | "catkin" | "fruit" | "litter";
export interface Wood { layer: number; a: C3; b: C3; rough: number; spec: number }
export type Look = Record<Slot, string> & {
  bark: Wood; twig: Wood; dead: Wood;
  mature: [number, number]; // radius (m) over which twig becomes bark
  // Recolouring of shared sprite sets: [hue 0, hue 1].
  tint?: Partial<Record<Slot, [C3, C3]>>;
  // Confine the young colour to the newest twigs of each plant.
  tips?: Tips;
};
// Colours at the `from` and `to` quantiles of a plant's twig hues.
export interface Tips { old: C3; young: C3; from: number; to: number }

const lum = (c: C3) => .2126 * c[0] + .7152 * c[1] + .0722 * c[2];
const grey = (c: C3, t: number, k: number): C3 => { const l = lum(c); return [0, 1, 2].map(i => Math.max(.01, (c[i] + (l - c[i]) * t) * k)) as C3; };
const through = (p: C3, hp: number, q: C3, hq: number): [C3, C3] => {
  const f = (h: number) => [0, 1, 2].map(i => Math.min(.9, Math.max(.012, p[i] + (q[i] - p[i]) * (h - hp) / (hq - hp)))) as C3;
  return [f(0), f(1)];
};
// Global trim on wood brightness, set against the integrated lighting.
const LIFT = 1.12;
const wood = (layer: number, [a, b]: [C3, C3], rough: number, spec: number): Wood =>
  ({ layer, a: a.map(v => v * LIFT) as C3, b: b.map(v => v * LIFT) as C3, rough, spec });

// Growth gives mature bark a hue near 0.25 and young twigs one near
// 0.85, varying by about 0.15 between limbs. Each ramp is pinned to the
// intended colour there and runs from weathered to fresh.
const bark = (layer: number, c: C3, young: C3, rough: number, spec = .4) =>
  wood(layer, through(c, .25, [0, 1, 2].map(i => c[i] + (young[i] - c[i]) * .6) as C3, .75), rough, spec);
const twig = (c: C3, rough: number, spec = .4, layer = L.twig) => wood(layer, through(grey(c, .45, 1.16), .55, grey(c, -.08, .96), .95), rough, spec);
const deadWood = (c: C3 = [.175, .163, .15], layer = L.dead) => wood(layer, through(grey([c[0] * 1.08, c[1], c[2] * .9], 0, .82), .2, c, .85), .88, .3);

type Spec = Partial<Look> & { old: C3; young: C3; layer: number; r?: [number, number]; s?: [number, number] };
const F = ({ old, young, layer, r = [.84, .75], s = [.38, .38], ...rest }: Spec): Look => ({
  bark: bark(layer, old, young, r[0], s[0]), twig: twig(young, r[1], s[1]), dead: deadWood(),
  mature: [.004, .012], dry: "ovate", leaf: "green", bud: "bud", catkin: "catkin", fruit: "capsule", litter: "litter", ...rest,
});

export const forms: Record<string, Look> = {
  // Silver-grey stems, russet hairy shoots.
  mahogany: F({ layer: L.fissured, old: [.142, .132, .124], young: [.14, .092, .07], r: [.84, .8],
    dry: "mahogany", bud: "budFuzzy", litter: "litterSmall" }),
  plum: F({ layer: L.scaly, old: [.098, .082, .078], young: [.118, .072, .061], r: [.78, .55], s: [.4, .45], bud: "budsPlum", fruit: "cherryFruit" }),
  willow: F({ layer: L.smooth, old: [.13, .108, .08], young: [.19, .122, .052], r: [.64, .42], s: [.45, .55],
    dry: "lance", bud: "budCap", catkin: "pussy", litter: "litterSmall" }),
  dogwood: F({ layer: L.smooth, old: [.125, .08, .068], young: [.175, .06, .05], r: [.6, .45], s: [.45, .5],
    bud: "budCap", fruit: "berry", tint: { bud: [[.1, .055, .05], [.13, .06, .055]], fruit: [[.34, .34, .32], [.4, .39, .36]] } }),
  chokecherry: F({ layer: L.cherry, old: [.105, .083, .076], young: [.118, .066, .054], r: [.55, .45], s: [.5, .55],
    bud: "budPoint", fruit: "gall" }),
  skunkbush: F({ layer: L.fissured, old: [.118, .108, .1], young: [.155, .118, .088], r: [.85, .78],
    dry: "trifoliate", catkin: "catkins", fruit: "drupe", litter: "litterSmall" }),
  // Glaucous, faintly violet canes.
  smoothsumac: F({ layer: L.cherry, old: [.118, .098, .092], young: [.15, .1, .102], r: [.65, .6], s: [.4, .45],
    mature: [.007, .018], dry: "lance", bud: "budWool", fruit: "sumacCone" }),
  maple: F({ layer: L.smooth, old: [.152, .143, .136], young: [.157, .067, .057], r: [.6, .45], s: [.45, .5],
    dry: "maple", bud: "budsMaple", fruit: "samara" }),
  aspen: F({ layer: L.aspen, old: [.25, .245, .212], young: [.16, .108, .08], r: [.66, .42], s: [.4, .55], dry: "aspen", bud: "budPoint", catkin: "pussy" }),
  commonjuniper: F({ layer: L.fibrous, old: [.13, .098, .08], young: [.12, .09, .064], r: [.88, .75], s: [.3, .35],
    dry: "needlesDead", leaf: "needles", fruit: "berry", litter: "litterNeedle" }),
  rockjuniper: F({ layer: L.fibrous, old: [.145, .125, .112], young: [.125, .1, .08], r: [.88, .75], s: [.3, .35],
    dry: "scalesDead", leaf: "scales", fruit: "berry", litter: "litterNeedle" }),
  currant: F({ layer: L.fibrous, old: [.132, .118, .108], young: [.15, .1, .074], r: [.86, .72],
    dry: "currant", fruit: "drupe", litter: "litterSmall", tint: { bud: [[.15, .1, .075], [.19, .12, .085]], fruit: [[.15, .055, .04], [.19, .065, .042]] } }),
  // Cinnamon under peeling skin.
  ninebark: F({ layer: L.peeling, old: [.155, .105, .075], young: [.175, .105, .064], r: [.86, .7], s: [.3, .35],
    dry: "currant", litter: "litterSmall", tint: { dry: [[.14, .092, .06], [.19, .118, .066]] } }),
  cliffbush: F({ layer: L.peeling, old: [.145, .1, .08], young: [.17, .088, .062], r: [.86, .8], s: [.3, .35],
    bud: "budWool", tint: { dry: [[.16, .098, .065], [.22, .128, .075]], bud: [[.2, .18, .16], [.25, .23, .2]], fruit: [[.1, .066, .048], [.14, .088, .06]] } }),
  rose: F({ layer: L.fibrous, old: [.118, .094, .084], young: [.14, .076, .066], r: [.75, .55], s: [.4, .45],
    dry: "rose", fruit: "hip", litter: "litterSmall", tint: { bud: [[.13, .055, .048], [.17, .06, .048]] } }),
  ceanothus: F({ layer: L.fibrous, old: [.15, .145, .135], young: [.185, .19, .162], r: [.88, .88], s: [.3, .3],
    bud: "budWool", fruit: "cup", litter: "litterSmall" }),
  yucca: F({ layer: L.fibrous, old: [.15, .128, .1], young: [.19, .16, .12], r: [.85, .8], s: [.3, .3],
    dead: deadWood([.2, .172, .135], L.twig), dry: "yuccaDead", leaf: "yucca", fruit: "raceme", litter: "litterBlade" }),
};
// Aspen suckers a few years old are olive grey-brown; the chalky white
// of mature trunks comes later.
forms.aspen.bark = wood(L.aspen, through([.134, .125, .103], .25, [.125, .108, .088], .75), .66, .4);
forms.aspen.twig = twig([.14, .1, .075], .42, .55);

// The contract's ramp is one straight line from hue 0 to 1. Fitted to
// the hues one plant really uses, it can run steeply between `h0` and
// `h1`. Below `lo`, the lowest hue in use, the line is never sampled.
export function tipRamp(t: Tips, h0: number, h1: number, lo = h0 - .1): [C3, C3] {
  const mid = (h0 + h1) / 2;
  let k = 1 / Math.max(.1, h1 - h0);
  const c = [0, 1, 2].map(i => (t.old[i] + t.young[i]) / 2), d = [0, 1, 2].map(i => t.young[i] - t.old[i]);
  const at = (h: number) => [0, 1, 2].map(i => c[i] + d[i] * k * (h - mid)) as C3;
  for (let n = 0; n < 60; n++) {
    const a = at(0), b = at(1), l = at(lo);
    const ok = l[0] >= l[1] && l[1] >= l[2] && b[0] <= b[1] * (t.young[0] / t.young[1]) * 1.3
      && Math.min(...a, ...b) > .01 && Math.max(...a, ...b) < .8;
    if (ok) break;
    k *= .95;
  }
  return [at(0).map(v => v * LIFT) as C3, at(1).map(v => v * LIFT) as C3];
}

// Quantiles of twig hue over a plant, averaged along short runs of
// segments the way renderers average hue over a twig spray.
export function twigHues(seg: Float32Array, from: number, to: number): [number, number, number] | null {
  const B = 64, hist = new Float64Array(B), raw = new Float64Array(B), RUN = 48;
  let total = 0, w = 0, h = 0, n = 0, unit = -1;
  const flush = () => { if (w > 0) { hist[Math.min(B - 1, Math.max(0, (h / w * B) | 0))] += w; total += w; } w = h = n = 0; };
  for (let o = 0; o + 15 < seg.length; o += 16) {
    if (seg[o + 8] !== 1) continue;
    if (seg[o + 11] !== unit || n >= RUN) { flush(); unit = seg[o + 11]; }
    const dx = seg[o + 3] - seg[o], dy = seg[o + 4] - seg[o + 1], dz = seg[o + 5] - seg[o + 2];
    const a = Math.sqrt(dx * dx + dy * dy + dz * dz) * (seg[o + 6] + seg[o + 7]);
    w += a; h += a * seg[o + 10]; n++;
    raw[Math.min(B - 1, Math.max(0, (seg[o + 10] * B) | 0))] += a;
  }
  flush();
  if (total <= 0) return null;
  const q = (f: number, H = hist) => { let s = 0; for (let i = 0; i < B; i++) { s += H[i]; if (s >= f * total) return (i + .5) / B; } return 1; };
  return [q(from), q(to), q(.08, raw)];
}

const tips = (form: string, t: Tips) => {
  // Without a plant to fit, keep the whole ramp plausible.
  const f = forms[form], [a, b] = tipRamp(t, .75, .95, 0);
  f.tips = t; f.twig = { ...f.twig, a, b };
};
// Red belongs to the youngest maple shoots only.
tips("maple", { old: [.148, .092, .082], young: [.158, .074, .061], from: .3, to: .92 });
// Woods' rose canes are a dull maroon-brown; shading adds chroma on wood.
tips("rose", { old: [.128, .098, .086], young: [.142, .078, .068], from: .2, to: .9 });

// Same order as FORMS in lead-types; the first entry is the default.
export const slotForms: string[][] = [
  ["mahogany"], ["plum"], ["willow", "dogwood"], ["chokecherry"], ["skunkbush", "smoothsumac"],
  ["maple", "aspen"], ["commonjuniper", "rockjuniper"], ["currant", "ninebark", "cliffbush", "rose"],
  ["ceanothus"], ["yucca"],
];

// Stand-ins chosen from the size of the cards a plant actually carries:
// [slot, replacement, test on mean card length (m) and aspect].
export const alternates: [string, string, (len: number, aspect: number) => boolean][] = [
  ["drupe", "drupe1", l => l < .014], ["berry", "berry1", l => l < .015], ["hip", "hip1", l => l < .017],
  ["gall", "cherryFruit", l => l < .03], ["raceme", "pod", l => l < .15],
  ["budsPlum", "bud", (_, a) => a < .75], ["budsMaple", "budRed", (_, a) => a < .75],
  ["catkins", "catkin", (_, a) => a < .5],
];
