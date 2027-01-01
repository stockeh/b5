// Builds the level-of-detail data without a GPU and checks it.
//   node scripts/flagstaff/bush/lod-check.mjs [-v] [--atlas out.rg]   (r coverage, g ramp)
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { source } from "../test-source.mjs";

const { growBushes } = await source("bush/growth");
const { bushMaterials } = await source("bush/materials");
const { bushShading } = await source("bush/shading");
const { readLook } = await source("bush/lod-look");
const { skeleton } = await source("bush/lod-skeleton");
const { bakeAtlas, BANDS, ACROSS } = await source("bush/lod-bake");
const { packAll, PRIM, DATA_W } = await source("bush/lod-pack");
const { BUDGET, VIEWS, LOD, keepAt } = await source("bush/lod-glsl");

const verbose = process.argv.includes("-v");
const library = growBushes({ density: 1.3 }), materials = await bushMaterials();
let plants = library.plants;
try {
  const { dressPlant } = await source("bush/grounding-dress");
  if (dressPlant) plants = plants.map(p => dressPlant(p, library, materials));
} catch { /* grounding is optional here */ }

let t = performance.now();
const lap = () => { const n = performance.now(), d = Math.round(n - t); t = n; return d; };
const look = readLook(materials);
const lookMs = lap();
const shading = bushShading({ library, materials, world: { sunDirection: { x: .3, y: .8, z: .5 } }, range: 100 });
const trs = plants.map(p => shading.transfer(p));
const trMs = lap();
const modules = library.modules ?? [];
const sks = plants.map((p, i) => skeleton(p, look, trs[i], BUDGET, modules));
const skMs = lap();
const atlas = bakeAtlas(sks, trs, look, VIEWS, modules);
const bakeMs = lap();
const packed = packAll(sks, trs, look, atlas);
const packMs = lap();

let kept = 0, most = 0, sum = 0, attached = 0, found = 0, fill = 0, tiles = 0;
sks.forEach((sk, i) => {
  const P = packed.plants[i];
  attached += sk.plant.attachments?.length ?? 0; found += sk.attached; kept += sk.sprays.length;
  most = Math.max(most, P.quads); sum += P.quads;
  for (let q = 1; q < sk.gone.length; q++) assert(sk.gone[q] <= sk.gone[q - 1] + 1e-9, "handed-over share falls");
  if (sk.hybrid) assert(sk.gone[0] > .999, "impostor takes over fully");
  for (const g of [...sk.stemGain, ...sk.leafGain]) assert(Number.isFinite(g) && g >= .999, "gain");
  for (const r of P.runs) for (let q = 1; q < r.ranks.length; q++) assert(r.ranks[q] >= r.ranks[q - 1], "ranks ascend");
  for (const tile of atlas.plants[i]) {
    assert(tile.x + tile.w <= atlas.width && tile.y + tile.h <= atlas.height, "tile inside atlas");
    assert.equal(tile.grid.length, BANDS * 2 * ACROSS);
    assert(tile.grid.flat().every(Number.isFinite), "finite grid");
    for (let b = 0; b < BANDS; b++) {
      const g = tile.grid.slice(b * 2 * ACROSS, (b + 1) * 2 * ACROSS);
      fill += ((g[ACROSS - 1][0] - g[0][0]) + (g[2 * ACROSS - 1][0] - g[ACROSS][0])) / 2 / BANDS;
    }
    tiles++;
  }
  if (verbose) console.log(sk.plant.form ?? sk.plant.species, `quads ${P.quads} sprays ${sk.sprays.length} gone ${sk.gone[6].toFixed(2)}/${sk.gone[16].toFixed(2)} k ${atlas.plants[i][0].k.toFixed(0)} tile ${atlas.plants[i][0].w}x${atlas.plants[i][0].h} cover ${atlas.plants[i][0].cover.toFixed(2)}`);
});
for (let l = 0; l < 40; l += .5) assert(keepAt(l + .5, true) <= keepAt(l, true), "keep falls");
assert.equal(keepAt(LOD.limbEnd, true), 0);
let sprayArea = 0;
for (const t of atlas.sprays) if (t) { sprayArea += t.w * t.h; assert(t.x + t.w <= atlas.width && t.y + t.h <= atlas.height); }
for (const v of packed.data) assert(Number.isFinite(v), "finite table");
assert.equal(packed.data.length, packed.rows * DATA_W * 4);
assert(found >= attached * .95, `found ${found} of ${attached} sprays`);
const bytes = atlas.colour.reduce((n, l) => n + l.data.length, 0) + packed.data.byteLength;
console.log(JSON.stringify({ plants: sks.length, lookMs, trMs, skMs, bakeMs, packMs, atlas: [atlas.width, atlas.height],
  sprays: `${found}/${attached}`, kept, meanQuads: Math.round(sum / sks.length), maxQuads: most, fit: +(fill / tiles).toFixed(2),
  prim: PRIM, sprayMpx: +(sprayArea / 1e6).toFixed(1), MB: +(bytes / 1048576).toFixed(1) }));
const out = process.argv.indexOf("--atlas");
if (out > 0) writeFileSync(process.argv[out + 1], atlas.colour[0].data);
