import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import * as THREE from "three";
import { root, source } from "../test-source.mjs";

// Shrub placement: budget, clearance, determinism, species mix and
// repetition between neighbours. Uses growth.ts when present, or a
// stand-in library with `--fixture`.

globalThis.fetch = async path => new Response(readFileSync(new URL(path.slice(1), root)));
const { survey } = await source("survey");
const { habitat, plantBrush, RECORD, stature } = await source("undergrowth-habitat");
const { canopyShadow, canopyData, eachCrown } = await source("forest-shadows");
const { snowField } = await source("terrain-snow");
const { createCollisions } = await source("collisions");
const { foundations } = await source("houses");
const { SPECIES, INST, I, BUSH_CELL } = await source("bush/lead-types");
// DENSITY=0.8 tries another density without asserting on the budget.
const { bushPlacer, plantBushes, placementTuning } = await source("bush/placement");
if (process.env.DENSITY) placementTuning.density = +process.env.DENSITY;

const map = await survey(new AbortController().signal);
const world = { ...map, mobile: false, sunDirection: new THREE.Vector3(.8, .5, .5), collisions: createCollisions() };
eachCrown(await canopyData(world), (x, z, h, w) => {
  if (h > 1.6) world.collisions.post(x, map.height(x, z) - .2, z, w * .035, h + .2, w * .5, "wood");
});
const canopy = await canopyShadow(world), field = await snowField(world);
const land = habitat(world, canopy, field.visual);

// height, radius, evergreen, tree
const plan = [[1.6, 1, 0, 0], [2.5, 1.3, 0, 0], [2.4, 1.2, 0, 0], [3.2, 1.5, 0, 0], [1.2, 1, 0, 0],
  [4.5, 1.8, 0, 1], [.9, 1.1, 1, 0], [1.2, .9, 0, 0], [.9, .6, .6, 0], [.7, .45, 1, 0]];
function fixture() {
  const plants = [], bySpecies = [], species = [];
  SPECIES.forEach((name, id) => {
    const [height, radius, evergreen, tree] = plan[id] ?? [1.5, 1, 0, 0];
    species.push({ id, name, height, radius, evergreen, tree: !!tree });
    bySpecies.push([]);
    for (let v = 0; v < 5; v++) {
      const age = .2 + .2 * v, k = .7 + .6 * age * .9;
      const seg = new Float32Array(16);
      seg.set([0, 0, 0, radius * .2, height * k, 0, .02, .01]);
      bySpecies[id].push(plants.length);
      plants.push({ species: id, variant: v, seg, cards: new Float32Array(0), units: 1, height: height * k, radius: radius * k, collar: .3, roots: [[0, 0, 0]], age, vigor: .4 + .15 * (v % 4) });
    }
  });
  return { species, plants, bySpecies };
}
const real = !process.argv.includes("--fixture") && existsSync(new URL("../../../components/flagstaff/bush/growth.ts", import.meta.url));
const library = real ? (await source("bush/growth")).growBushes() : fixture();
const formOf = p => p.form ?? library.species[p.species].name;
const forms = [...new Set(library.plants.map(formOf))];
const perForm = forms.map(f => library.plants.filter(p => formOf(p) === f));
const meanH = perForm.map(l => l.reduce((t, p) => t + p.height, 0) / l.length);

const cells = [], seen = new Set();
for (let s = 0; s < map.length; s += 16) {
  const p = map.sample(s), ci = Math.floor(p.x / BUSH_CELL), cj = Math.floor(p.z / BUSH_CELL);
  for (let i = ci - 3; i <= ci + 3; i++) for (let j = cj - 3; j <= cj + 3; j++) {
    const key = i * 65536 + j;
    if (!seen.has(key)) { seen.add(key); cells.push([i, j, s]); }
  }
}

const zones = [[0, 1500], [1500, 3000], [3000, 6000], [6000, 10000], [10000, 1e9]];
const mix = zones.map(() => new Array(forms.length).fill(0));
const before = zones.map(() => 0), after = zones.map(() => 0);
const zoneOf = s => zones.findIndex(([a, b]) => s >= a && s < b);

let t0 = performance.now();
const placer = bushPlacer(land, library);
const setup = performance.now() - t0;
const all = [], times = [];
let lowH = 0, lowN = 0, lowOldH = 0, lowOldN = 0, midNew = 0, midOld = 0, hedgeNew = 0, hedgeOld = 0, areaNew = 0, areaOld = 0, nearNew = 0, nearOld = 0;
for (const [i, j, s] of cells) {
  t0 = performance.now();
  const c = placer.cell(i, j);
  times.push(performance.now() - t0);
  for (let k = 0; k < c.length; k += INST) {
    for (let f = 0; f < INST; f++) assert.ok(Number.isFinite(c[k + f]), "finite");
    const x = c[k], y = c[k + 1], z = c[k + 2], P = library.plants[c[k + I.plant]];
    assert.ok(x >= i * 16 - .01 && x <= (i + 1) * 16 + .01 && z >= j * 16 - .01 && z <= (j + 1) * 16 + .01, "inside its cell");
    assert.ok(Math.abs(c[k + I.mirror]) === 1 && c[k + I.rank] >= 0 && c[k + I.rank] < 1 && c[k + I.reach] >= 0 && c[k + I.reach] <= 1);
    const h = P.height * c[k + I.sy], r = P.radius * c[k + I.sx];
    const road = map.nearest(x, z);
    if (road) {
      assert.ok(road.distance >= 5.19, "off the road");
      if (road.distance < 8 && y > road.y - 1) assert.ok(h < 5.4, "tall growth stands back");
      if (road.s > 440 && road.s < 1300 && road.lateral > 0) assert.ok(y + h < road.y + .5, "overlook stays open");
      if (road.distance < 15) nearNew++;
      if (road.s > 1560 && road.s < 1700 && road.lateral < 0 && road.distance < 20) hedgeNew++;
    }
    for (const f of foundations) assert.ok(Math.hypot(x - f.x, z - f.z) > Math.min(f.w, f.d) + 8, "clear of houses");
    const zn = zoneOf(s);
    if (s < 5000) { lowH += h; lowN++; } else if (s < 6000) midNew++;
    const fi = forms.indexOf(formOf(P));
    mix[zn][fi]++; after[zn]++;
    areaNew += h * r * 2;
    all.push({ x, z, id: c[k + I.plant], sp: fi, m: c[k + I.mirror], rel: h / meanH[fi] });
  }
}
t0 = performance.now();
const old = [];
for (const [i, j, s] of cells) {
  const c = plantBrush(land, i, j);
  for (let k = 0; k < c.length; k += RECORD) {
    const f = c[k + 3], h = stature[f] * c[k + 5];
    before[zoneOf(s)]++;
    if (s < 5000) { lowOldH += h; lowOldN++; } else if (s < 6000) midOld++;
    areaOld += h * [.55, .55, .55, .5, .8, .4][f] * stature[f] * c[k + 4] * 2;
    const road = map.nearest(c[k], c[k + 2]);
    if (road && road.distance < 15) nearOld++;
    if (road && road.s > 1560 && road.s < 1700 && road.lateral < 0 && road.distance < 20) hedgeOld++;
    old.push({ x: c[k], z: c[k + 2], sp: f, rel: c[k + 5] });
  }
}
const oldMs = performance.now() - t0;

// Share of plants whose nearest same-species neighbour within 6 m is
// the same model, and the mean number of neighbours within 5 m.
function stats(list) {
  const grid = new Map();
  for (const p of list) { const key = Math.floor(p.x / 8) * 65536 + Math.floor(p.z / 8); (grid.get(key) ?? grid.set(key, []).get(key)).push(p); }
  let pairs = 0, same = 0, sameFace = 0, nb = 0, alone = 0, mixed = 0, chance = 0;
  for (const p of list) {
    let best, bd = 6, n = 0, other = 0;
    const ci = Math.floor(p.x / 8), cj = Math.floor(p.z / 8);
    for (let i = ci - 1; i <= ci + 1; i++) for (let j = cj - 1; j <= cj + 1; j++) for (const q of grid.get(i * 65536 + j) ?? []) {
      if (q === p) continue;
      const d = Math.hypot(q.x - p.x, q.z - p.z);
      if (d < 5) { n++; if (q.sp !== p.sp) other++; }
      if (q.sp === p.sp && d < bd) { bd = d; best = q; }
    }
    nb += n; if (!n) alone++; else mixed += other / n;
    if (best && p.id !== undefined) { pairs++; chance += 1 / perForm[p.sp].length; if (best.id === p.id) { same++; if (best.m === p.m) sameFace++; } }
  }
  const rel = list.map(p => p.rel).sort((a, b) => a - b), q = f => +rel[Math.floor(f * rel.length)].toFixed(2);
  return { neighbours: +(nb / list.length).toFixed(2), alone: +(alone / list.length).toFixed(3), otherSpecies: +(mixed / Math.max(1, list.length - alone)).toFixed(2),
    size: [q(.1), q(.5), q(.9)], ...(pairs ? { sameModel: +(same / pairs).toFixed(3), sameFace: +(sameFace / pairs).toFixed(3), randomPick: +(chance / pairs).toFixed(3) } : {}) };
}

const total = times.reduce((a, b) => a + b, 0);
const sorted = [...times].sort((a, b) => a - b);
const report = {
  plants: all.length, before: old.length, ratio: +(all.length / old.length).toFixed(2),
  areaRatio: +(areaNew / areaOld).toFixed(2), nearRoad: [nearOld, nearNew], hedge1600: [hedgeOld, hedgeNew], meanHeightLow: [+(lowOldH / lowOldN).toFixed(2), +(lowH / lowN).toFixed(2)], km5to6: [midOld, midNew],
  msPerCell: +(total / cells.length).toFixed(3), p99: +sorted[Math.floor(cells.length * .99)].toFixed(2), max: +sorted.at(-1).toFixed(1),
  oldMsPerCellWarm: +(oldMs / cells.length).toFixed(3), setupMs: +setup.toFixed(1),
  was: stats(old), now: stats(all),
  zones: zones.map(([a], n) => ({ from: a, before: before[n], after: after[n],
    mix: Object.fromEntries(mix[n].map((v, i) => [forms[i], Math.round(100 * v / Math.max(1, after[n]))]).filter(e => e[1] > 0)) })),
};
console.log(JSON.stringify(report, null, 1));

// Same cells from a fresh placer, in reverse order.
const again = bushPlacer(habitat(world, canopy, field.visual), library);
const sample = cells.filter((_, n) => n % 97 === 0);
// The snow field differs in the last bits depending on what it cached.
const same = (a, b) => a.length === b.length && a.every((v, n) => Math.abs(v - b[n]) <= 1e-3 * Math.max(1, Math.abs(v)));
for (const [i, j] of [...sample].reverse()) assert.ok(same(again.cell(i, j), placer.cell(i, j)), "independent of order");
assert.ok(same(plantBushes(land, library, ...sample[3]), placer.cell(sample[3][0], sample[3][1])));

if (!process.env.DENSITY) {
  assert.ok(report.ratio > .8 && report.ratio < 1.6, `plant count ${report.ratio}x`);
  assert.ok(hedgeNew > hedgeOld * .7, "the hedge at 1600 m keeps its mass");
  if (report.now.sameModel !== undefined) assert.ok(report.now.sameModel < report.now.randomPick, "neighbours avoid repeating a model");
}
console.log("placement ok");
