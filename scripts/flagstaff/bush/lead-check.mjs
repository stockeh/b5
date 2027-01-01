// Run with Node 26: node scripts/flagstaff/bush/lead-check.mjs [--report]
// Checks that every bush module honours the shared contract.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as THREE from "three";
import { root, source } from "../test-source.mjs";

const report = process.argv.includes("--report");
const problems = [];
const check = (ok, msg) => { if (ok) return; if (report) { if (problems.length < 60 && !problems.includes(msg)) problems.push(msg); } else assert.fail(msg); };
const finite = a => { for (let i = 0; i < a.length; i++) if (!Number.isFinite(a[i])) return false; return true; };
const time = f => { const t = performance.now(); const v = f(); return [v, Math.round(performance.now() - t)]; };

const { bushEnabled } = await source("bush/lead-switch");
assert.ok(bushEnabled("") && bushEnabled("?m=400"));
for (const q of ["?bush=0", "?shrubs=0", "?undergrowth=0", "?gfx=0", "?gfx=1"]) assert.ok(!bushEnabled(q), q);

const T = await source("bush/lead-types");
const { S, C, I, SEG, CARD, INST } = T;
globalThis.fetch = async path => new Response(readFileSync(new URL(String(path).replace(/^\//, ""), root)));

const { growBushes } = await source("bush/growth");
const [lib, growMs] = time(() => growBushes({ density: 1.3 }));
const again = growBushes({ density: 1.3 });
assert.equal(lib.species.length, T.SPECIES.length);
let maxSeg = 0, maxCard = 0;
const forms = {};
T.SPECIES.forEach((name, s) => {
  const info = lib.species[s];
  check(info.id === s && info.name === name, `species ${s} id/name`);
  check(lib.bySpecies[s]?.length > 0, `${name} has plants`);
  for (const i of lib.bySpecies[s] ?? []) check(lib.plants[i].species === s, `${name} bySpecies`);
});
lib.plants.forEach((p, i) => {
  const tag = `${T.SPECIES[p.species]}#${p.variant}`;
  forms[p.form ?? T.SPECIES[p.species]] = (forms[p.form ?? T.SPECIES[p.species]] ?? 0) + 1;
  if (p.form) check(T.FORMS[p.species].includes(p.form), `${tag} unknown form ${p.form}`);
  check(p.seg instanceof Float32Array && p.seg.length % SEG === 0 && finite(p.seg), `${tag} seg`);
  check(p.cards instanceof Float32Array && p.cards.length % CARD === 0 && finite(p.cards), `${tag} cards`);
  check(p.seg.length === again.plants[i].seg.length && p.seg.every((v, k) => v === again.plants[i].seg[k]), `${tag} deterministic`);
  check(p.height > .1 && p.height < 12 && p.radius > .05 && p.radius < 8 && p.collar >= 0, `${tag} size ${p.height} ${p.radius}`);
  check(p.roots?.length > 0, `${tag} roots`);
  maxSeg = Math.max(maxSeg, p.seg.length / SEG); maxCard = Math.max(maxCard, p.cards.length / CARD);
  let top = 0;
  for (let o = 0; o < p.seg.length; o += SEG) {
    const g = p.seg;
    check(g[o + S.part] >= 0 && g[o + S.part] < T.PART_COUNT, `${tag} seg part`);
    check(g[o + S.unit] >= 0 && g[o + S.unit] < p.units, `${tag} seg unit`);
    check(g[o + S.r0] > 0 && g[o + S.r0] < .5, `${tag} seg radius`);
    check(g[o + S.tone] > 0 && g[o + S.tone] < 4, `${tag} seg tone`);
    top = Math.max(top, g[o + 4]);
  }
  for (let o = 0; o < p.cards.length; o += CARD) {
    const g = p.cards;
    check(g[o + C.part] >= 0 && g[o + C.part] < T.PART_COUNT, `${tag} card part`);
    check(g[o + C.unit] >= 0 && g[o + C.unit] < p.units, `${tag} card unit`);
    check(g[o + C.tone] > 0 && g[o + C.tone] < 4, `${tag} card tone`);
    top = Math.max(top, g[o + 1] + g[o + 4]);
  }
  check(Math.abs(top - p.height) < .25 * p.height + .1, `${tag} height ${p.height.toFixed(2)} vs ${top.toFixed(2)}`);
});
console.log("growth", { plants: lib.plants.length, ms: growMs, maxSeg, maxCard, forms });

const { bushMaterials } = await source("bush/materials");
let t0 = performance.now();
const mat = await bushMaterials();
const px = (p, tag) => check(p && p.data.length === p.width * p.height * 4, `${tag} pixels`);
px(mat.sprites.albedo, "sprite albedo"); px(mat.sprites.normal, "sprite normal");
let bytes = mat.sprites.albedo.data.length + mat.sprites.normal.data.length;
check(mat.bark.albedo.length === mat.bark.normal.length && mat.bark.albedo.length > 0, "bark layers");
for (const p of [...mat.bark.albedo, ...mat.bark.normal]) { px(p, "bark"); check(p.width === mat.bark.size, "bark size"); bytes += p.data.length; }
for (const p of lib.plants) {
  const parts = mat.partsFor?.(p) ?? mat.parts(p.species), tag = p.form ?? T.SPECIES[p.species];
  check(parts.length >= T.PART_COUNT, `${tag} parts`);
  parts.forEach((m, k) => {
    check([...m.albedo, ...m.albedo2].every(v => v >= 0 && v <= 1), `${tag} part ${k} albedo`);
    for (const [u, v, du, dv] of m.sprites) check(u >= 0 && v >= 0 && du > 0 && dv > 0 && u + du <= 1.001 && v + dv <= 1.001, `${tag} part ${k} sprite rect`);
    if (k <= T.PART.dead) { const l = mat.barkLayerFor?.(p, k) ?? mat.barkLayer(p.species, k); check(l >= 0 && l < mat.bark.albedo.length, `${tag} bark layer`); }
  });
  const used = new Set();
  for (let o = 0; o < p.cards.length; o += CARD) used.add(p.cards[o + C.part]);
  for (const k of used) check(parts[k]?.sprites.length > 0, `${tag} no sprite for card part ${k}`);
}
console.log("materials", { ms: Math.round(performance.now() - t0), MB: +(bytes / 1048576).toFixed(1), sprites: `${mat.sprites.albedo.width}x${mat.sprites.albedo.height}`, bark: `${mat.bark.albedo.length}x${mat.bark.size}` });

const { survey } = await source("survey");
const map = await survey(new AbortController().signal);
const { habitat, plantBrush, RECORD } = await source("undergrowth-habitat");
const { canopyShadow } = await source("forest-shadows");
const { snowField } = await source("terrain-snow");
const { plantBushes } = await source("bush/placement");
const world = { ...map, mobile: false, sunDirection: new THREE.Vector3(.8, .5, .5), camera: new THREE.PerspectiveCamera(), scene: new THREE.Scene(),
  windTime: { value: 0 }, wetness: { value: 0 }, texture: () => new THREE.Texture() };
const land = habitat(world, await canopyShadow(world), (await snowField(world)).visual);
const seen = new Set(), mix = {};
let count = 0, old = 0, ms = 0, worst = 0, sample;
for (let s = 100; s < 11800; s += 150) {
  const p = map.sample(s), ci = Math.floor(p.x / 16), cj = Math.floor(p.z / 16);
  for (let i = ci - 2; i <= ci + 2; i++) for (let j = cj - 2; j <= cj + 2; j++) {
    const key = i * 65536 + j;
    if (seen.has(key)) continue;
    seen.add(key);
    const a = performance.now(), c = plantBushes(land, lib, i, j), d = performance.now() - a;
    ms += d; worst = Math.max(worst, d);
    old += plantBrush(land, i, j).length / RECORD;
    check(c instanceof Float32Array && c.length % INST === 0 && finite(c), "instances finite");
    if (c.length && !sample) { sample = c; assert.deepEqual(plantBushes(land, lib, i, j), c, "placement deterministic"); }
    for (let k = 0; k < c.length; k += INST) {
      count++;
      const pl = lib.plants[c[k + I.plant]];
      check(!!pl, "instance plant id");
      if (!pl) continue;
      const f = pl.form ?? T.SPECIES[pl.species]; mix[f] = (mix[f] ?? 0) + 1;
      check(c[k + I.sx] > .1 && c[k + I.sx] < 4 && c[k + I.sy] > .1 && c[k + I.sy] < 4, "instance scale");
      check(Math.abs(c[k + I.mirror]) === 1, "instance mirror");
      check(c[k + I.g] > .3 && c[k + I.g] < 2.5, "instance tint");
      for (const n of ["seed", "rank", "snow", "shade", "reach"]) check(c[k + I[n]] >= 0 && c[k + I[n]] <= 1, `instance ${n}`);
      check(Math.abs(c[k] - (i + .5) * 16) < 24 && Math.abs(c[k + 2] - (j + .5) * 16) < 24, "instance near its cell");
      const road = map.nearest(c[k], c[k + 2]);
      if (!road) continue;
      check(road.distance >= 4.8, "plants stay off the road");
      if (road.s > 440 && road.s < 1300 && road.lateral > 0) check(c[k + 1] + pl.height * c[k + I.sy] < road.y + .8, "overlook stays open");
    }
  }
}
console.log("placement", { count, old, ratio: +(count / old).toFixed(2), msPerCell: +(ms / seen.size).toFixed(3), worst: +worst.toFixed(1), mix });
check(count > old * .5 && count < old * 1.8, `plant count ${count} vs ${old}`);

const ctx = { world, samples: 4, land, library: lib, materials: mat, range: 100 };
const { bushShading } = await source("bush/shading");
ctx.shading = bushShading(ctx);
const out = [0, 0, 0, 0];
const [, trMs] = time(() => { for (const p of lib.plants) {
  const tr = ctx.shading.transfer(p);
  tr.sample(0, p.height * .5, 0, out, 0);
  check(finite(out) && out[3] >= -.1 && out[3] <= 1.2, "transfer range");
} });
for (const f of ["bushPrepare", "bushDirect", "bushAmbient"]) check(ctx.shading.pars.includes(f), f);
console.log("shading", { transferMs: trMs });

const { bushGrounding } = await source("bush/grounding");
ctx.grounding = bushGrounding(ctx);
check(ctx.grounding.vertexPars.includes("bushSeat") && ctx.grounding.pars.includes("bushGround"), "grounding glsl");
const [, dressMs] = time(() => { if (ctx.grounding.dress) for (const p of lib.plants) {
  const q = ctx.grounding.dress(p, lib);
  check(q.seg.length % SEG === 0 && q.cards.length % CARD === 0 && finite(q.seg) && finite(q.cards), "dressed plant");
  for (let o = 0; o < q.cards.length; o += CARD) check(q.cards[o + C.unit] < q.units, "dressed card unit");
} });
for (let k = 0; k < sample.length; k += INST) {
  const b = ctx.grounding.bed(sample, k, lib.plants[sample[k + 3]]);
  if (b) check(b.radius > 0 && b.radius <= 2.61 && b.strength >= 0, "bed");
}
console.log("grounding", { dressMs });
if (problems.length) { console.log(problems.join("\n")); process.exitCode = 1; } else console.log("bush contract ok");
