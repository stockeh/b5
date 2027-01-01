// Run with Node 26. Scores the visual snow field in terrain-snow.ts against
// snow cover estimated by eye on each side of 44 reference stations
// (observations-2.json). -1 marks a side hidden from view.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { root, source } from "./test-source.mjs";

const labels = [
  [28,-1,.3], [29,.05,.05], [30,.05,0], [31,.05,0], [32,.1,0], [33,.1,.05], [34,.6,.15], [35,.6,.5],
  [36,.4,.8], [37,.3,.7], [38,.3,.05], [39,.1,.05], [40,.3,.25], [41,.5,.5], [42,.3,-1], [43,.15,.2],
  [44,.5,.2], [45,.6,.5], [46,.6,.6], [47,.5,.8], [48,.8,.6], [49,.85,.6], [52,.85,.6], [53,.9,.4],
  [54,.6,.25], [55,.85,.3], [56,.9,.3], [57,.6,.5], [58,.95,.7], [59,.9,.8], [60,.9,.8], [61,.9,.6],
  [62,.2,.15], [63,.1,.05], [64,.05,.1], [65,.4,.15], [66,.3,.1], [67,.2,.3], [68,.3,.6], [69,.2,.35],
  [70,.1,.2], [71,.2,.3], [72,.1,.25], [73,.15,.05],
];
const { survey } = await source("survey");
const { snowField } = await source("terrain-snow");
const { snowCover } = await source("terrain-grade");
globalThis.fetch = async (p) => new Response(readFileSync(new URL(p.slice(1), root)));
const world = await survey(new AbortController().signal);
const model = await snowField(world);
const stations = JSON.parse(readFileSync(new URL("./observations-2.json", import.meta.url)));
let before = 0, after = 0, n = 0;
const cover = (c) => 1 / (1 + Math.exp(-(c - .49) / .07));
for (const [i, left, right] of labels) for (const [side, seen] of [[-1, left], [1, right]]) {
  if (seen < 0) continue;
  let a = 0, b = 0, total = 0;
  for (let ahead = 10; ahead <= 70; ahead += 10) for (let l = 8; l <= 32; l += 6) {
    const p = world.sample(stations[i - 1].s + ahead), x = p.x - p.dz * l * side, z = p.z + p.dx * l * side;
    const y = world.height(x, z), w = Math.exp(-(l - 8) / 14);
    a += w * cover(snowCover(world, x, y, z));
    b += w * cover(model.visual(x, y, z, world.nearest(x, z)));
    total += w;
  }
  before += (a / total - seen) ** 2; after += (b / total - seen) ** 2; n++;
}
before = Math.sqrt(before / n); after = Math.sqrt(after / n);
console.log(`${n} roadside samples, snow cover RMSE ${before.toFixed(3)} -> ${after.toFixed(3)}`);
assert(after < before, "Visual snow field fits worse than snowCover");
