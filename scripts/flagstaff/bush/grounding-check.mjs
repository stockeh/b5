import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import * as THREE from "three";
import { source } from "../test-source.mjs";

// Bush grounding: switches, deterministic dressing, bounded beds and
// grass response. Uses a synthetic plant so it runs without the others.
const T = await source("bush/lead-types");
const { groundingEnabled } = await source("bush/grounding-terrain");
const { dressPlant, stemsOf, extentOf } = await source("bush/grounding-dress");
const { stampBed, BedCache, BED_REACH } = await source("bush/grounding-map");
const { footing } = await source("bush/grounding-species");
const { bushGrounding } = await source("bush/grounding");
const { grassAroundBushes } = await source("bush/grounding-grass");
const { rootOcclusion } = await source("forest-shadows");
const { coverFrom } = await source("bush/grounding-snowpack");
assert.ok(coverFrom(.55, .15, 2300, 0) > .9 && coverFrom(.55, -.15, 2300, 0) < .1);

assert.ok(groundingEnabled(""));
for (const q of ["?bush=0", "?gfx=0", "?gfx=1", "?shrubs=0", "?grounding=0"]) assert.ok(!groundingEnabled(q), q);
assert.equal(footing.length, T.SPECIES.length);
assert.ok(existsSync(new URL("../../../public/flagstaff/bush/grounding-litter.webp", import.meta.url)));

function plant(species) {
  const seg = [], cards = [], roots = [];
  for (let i = 0; i < 5; i++) {
    const a = i * 1.3, x = Math.cos(a) * .2, z = Math.sin(a) * .2;
    roots.push([x, 0, z]);
    let p = [x, -.02, z];
    for (let j = 0; j < 8; j++) {
      const q = [p[0] + Math.cos(a) * .06, p[1] + .25, p[2] + Math.sin(a) * .06];
      seg.push(...p, ...q, .03 - j * .003, .027 - j * .003, 0, 1, .3, i % 2, 0, j / 8, .5, 0);
      if (j > 2) {
        const e = [q[0] + Math.cos(a + j) * .2, q[1] + .03, q[2] + Math.sin(a + j) * .2];
        seg.push(...q, ...e, .008, .005, 1, 1, .6, i % 2, 1, .8, .5, 0);
        cards.push(...e, .2, .05, 0, 0, 0, .08, T.PART.leaf, .5, 1, .5, i % 2, .8, .5);
      }
      p = q;
    }
  }
  return { species, variant: 0, seg: Float32Array.from(seg), cards: Float32Array.from(cards), units: 2, height: 2, radius: 1, collar: .25, roots, age: .8, vigor: .7 };
}
const species = T.SPECIES.map((name, id) => ({ id, name, height: 2, radius: 1, evergreen: id === 6 ? 1 : 0, tree: false }));
const library = { species, plants: species.map(s => plant(s.id)), bySpecies: species.map(s => [s.id]) };
const part = { albedo: [.5, .5, .5], albedo2: [.5, .5, .5], roughness: .8, transmission: 0, specular: .5, tile: 0, sprites: [[0, 0, 1, 1]] };
const materials = { parts: () => Array(T.PART_COUNT).fill(part) };

const count = (c, k) => { let n = 0; for (let o = 0; o < c.length; o += 16) if (c[o + 9] === k) n++; return n; };
for (const p of library.plants) {
  const d = dressPlant(p, materials);
  assert.deepEqual(d.seg, dressPlant(p, materials).seg, "Dressing is deterministic");
  assert.ok(d.seg.every(Number.isFinite) && d.cards.every(Number.isFinite));
  let low = 0; for (let o = 0; o < d.seg.length; o += 16) { low = Math.min(low, d.seg[o + 1]); assert.ok(d.seg[o + 11] < d.units); }
  for (let o = 0; o < d.cards.length; o += 16) assert.ok(d.cards[o + 13] < d.units);
  assert.ok(low <= -.14, "Stems reach below ground");
  if (footing[p.species].flare > .3) assert.ok(stemsOf(d.seg)[0].r > stemsOf(p.seg)[0].r * 1.1, "Stems flare");
  assert.ok(count(d.cards, T.PART.litter) > 0);
  assert.deepEqual(extentOf(d), extentOf(p));
}

{
  // Expanded spray copies after the skeleton are left untouched.
  const p = library.plants[1], skeleton = p.seg.length / 16 - 20;
  const d = dressPlant({ ...p, skeleton }, materials);
  assert.deepEqual(d.seg.subarray(d.skeleton * 16), p.seg.subarray(skeleton * 16));
}

const inst = (x, z, id = 1, snow = 0, gx = 0) => Float32Array.from([x, 0, z, id, .7, 1, 1, 0, 0, gx, 0, 1, 1, 1, .4, .2, snow, 0, 1, 1]);
const s = stampBed(4, inst(60, 60, 1, 0, .5), 0, library.plants[1]);
let w = 0, mx = 0;
for (let j = 0; j < s.h; j++) for (let i = 0; i < s.w; i++) {
  const x = (s.i0 + i + .5) / 4 - 60, z = (s.j0 + j + .5) / 4 - 60, v = s.b[i + j * s.w];
  if (v || s.g[i + j * s.w]) assert.ok(Math.hypot(x, z) <= BED_REACH + .01);
  w += v; mx += v * x;
}
assert.ok(mx / w < -.1, "Litter slides downhill");
const cache = new BedCache(1024), dst = new Uint32Array(512 * 512).fill(7), bytes = new Uint8Array(dst.buffer);
cache.follow(240, 240);
assert.ok(cache.claim(new Float32Array(20), [s.i0, s.j0, s.i0 + s.w, s.j0 + s.h]));
cache.lay(s); cache.lay(s);
cache.copyTo(dst, 512, 100, 90);
const o = ((240 - 90) * 512 + 240 - 100) * 4;
assert.equal(bytes[o], 7, "R channel survives");
assert.ok(bytes[o + 1] > 40 && bytes[o + 2] > 80);
assert.ok(Math.abs(bytes[o + 3] / bytes[o + 2] - footing[1].broad) < .15);
cache.follow(900, 240);
dst.fill(0); cache.copyTo(dst, 512, 100 + 1024, 90);
assert.ok(dst.every(v => v === 0), "Cells leaving the window are cleared");

// Runtime against the contact map.
const camera = new THREE.PerspectiveCamera(); camera.position.set(8, 2, 8);
const world = { camera, mobile: false, length: 0, sample: () => ({ x: 0, y: 0, z: 0 }), renderer: { isWebGLRenderer: true }, height: () => 0, nearest: () => null, scene: new THREE.Scene() };
const land = { sample: () => ({ distance: 10, grass: .8, wet: .5, shade: 0, slope: 0 }), ground: () => 0 };
const ctx = { world, land, library, materials, range: 100, samples: 0 };
const g = bushGrounding(ctx);
const layer = g.layer(ctx);
const cell = inst(8, 8, 6);
layer.rebuild({ cells: [cell], offsets: Int32Array.of(0), dist: Float32Array.of(0), count: 1, margin: 5 });
const roots = rootOcclusion(world);
roots.reset(8, 8); layer.update(0);
assert.ok(roots.bedMap);
assert.equal(g.bed(cell, 0, library.plants[6]), null);
const tuft = (kind, x, y, z) => ({ type: kind, position: new THREE.Vector3(x, y, z), scale: new THREE.Vector3(1, 1, 1), tint: new THREE.Color(1, 1, 1) });
const before = Array.from({ length: 40 }, (_, i) => tuft("bent", 8 + (i % 8 - 4) * .05, 0, 8 + (i >> 3) * .05));
const far = tuft("bent", 9.9, 0, 9.9);
const after = grassAroundBushes(world, [...before, far], 5, 5, 5, tuft);
assert.ok(after.includes(far));
assert.ok(after.filter(t => before.includes(t)).length < 30, "Grass thins under juniper");
layer.dispose();
const { foliageLuminance, groundGlslFor } = await source("bush/grounding-shader");
assert.ok(Math.abs(foliageLuminance(library, materials) - .5) < .01);
assert.ok(groundGlslFor(.2).includes("bgLeaf = 0.2000"));
console.log("grounding ok");
