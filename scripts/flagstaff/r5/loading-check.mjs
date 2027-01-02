// Round 5 loader: switch, worker queue and fallback, stream order,
// simplification cache, and parity of worker bakes with the page's own.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import * as THREE from "three";
import { root, source } from "../test-source.mjs";

const { r5Enabled } = await source("r5/optimize-switch");
assert(r5Enabled("loading", ""));
for (const off of ["?r5=0", "?gfx=0", "?gfx=1", "?loading=0"]) assert(!r5Enabled("loading", off), off);

// ---- queue ----
const { workerPool, poolSize } = await source("r5/loading-pool");
assert.equal(poolSize(1), 1); assert.equal(poolSize(16), 6);
const ran = [];
const fake = (mode = "ok") => () => {
  const w = { terminate() { w.dead = true; }, postMessage({ kind }) {
    ran.push(kind);
    if (mode === "hang") return;
    setTimeout(() => !w.dead && w.onmessage({ data: kind === "bad" ? { error: "x" } : { value: kind, ms: 1 } }), 5);
  } };
  setTimeout(() => mode === "broken" ? w.onerror({}) : w.onmessage({ data: { boot: true } }), 1);
  return w;
};
let pool = workerPool(fake(), 1, new AbortController().signal);
const results = await Promise.all([pool.run("c", 0, { priority: 3 }), pool.run("a", 0, { priority: 1 }),
  pool.run("bad", 0, { priority: 2 }), pool.run("gone", 0, { priority: 9 }), pool.withdraw("gone")]);
assert.deepEqual(ran, ["a", "bad", "c"], "Lowest priority number first");
assert.deepEqual(results.map(r => r?.value ?? r), ["c", "a", null, null, true]);
pool.close();
for (const spawn of [fake("broken"), () => { throw new Error("blocked"); }]) {
  pool = workerPool(spawn, 2, new AbortController().signal);
  assert.equal(await pool.run("a", 0), null, "A worker that cannot start falls back");
  assert(!pool.alive);
}
pool = workerPool(fake("hang"), 1, new AbortController().signal, 1000, 10);
assert.equal(await pool.run("a", 0), null, "A hung job falls back");
pool.close();
const stop = new AbortController();
pool = workerPool(fake("hang"), 1, stop.signal);
const cut = [pool.run("a", 0), pool.run("b", 0)];
await delay(10); stop.abort();
assert.deepEqual(await Promise.all(cut), [null, null]);

// ---- streams ----
const store = new Map();
globalThis.localStorage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
const { streamRequests, priorityOf } = await source("r5/loading-stream");
assert.equal(priorityOf("/flagstaff/elevation.dem"), "high");
assert.equal(priorityOf("/flagstaff/materials/asphalt-arm.webp"), "low");
const asked = [];
let fail = false;
const net = async url => { asked.push(url); if (fail) { fail = false; throw new Error("down"); } return new Response(url); };
const signal = new AbortController().signal;
let stream = streamRequests(net, signal, [], "");
stream.building();
await stream.request("/flagstaff/r5/x-color.webp", {});
stream.finish();
asked.length = 0;
stream = streamRequests(net, signal, [], "");
stream.ahead();
assert.deepEqual(asked, ["/flagstaff/r5/x-color.webp"], "Late files start early next visit");
assert.equal(await (await stream.request("/flagstaff/r5/x-color.webp", {})).text(), "/flagstaff/r5/x-color.webp");
assert.equal(asked.length, 1);
fail = true; stream.prefetch("/flagstaff/y");
assert.equal(await (await stream.request("/flagstaff/y", {})).text(), "/flagstaff/y", "A failed head start is retried");

// ---- cache ----
const { digest, recall, keep } = await source("r5/loading-cache");
assert.equal(await recall("k", "1"), null); assert.equal(await keep("k", "1", 0), false);
const words = new Float32Array(1000).fill(.5), key = digest().view(words).end();
assert.equal(digest().view(words.slice()).end(), key);
words[700] = .25;
assert.notEqual(digest().view(words).end(), key);
const { MeshoptSimplifier } = await import("three/addons/libs/meshopt_simplifier.module.js");
const { rememberSimplification } = await source("r5/loading-simplify");
await MeshoptSimplifier.ready;
const sphere = new THREE.SphereGeometry(1, 32, 16);
const args = [new Uint32Array(sphere.index.array), sphere.attributes.position.array, 3, 300, .05, []];
const plain = MeshoptSimplifier.simplify, expected = plain(...args);
const memo = await rememberSimplification();
assert.deepEqual(MeshoptSimplifier.simplify(...args), expected);
assert.equal(memo.stats.misses, 1);
await memo.save();
assert.equal(MeshoptSimplifier.simplify, plain);

// ---- fused kernels and trace ----
const { fuseGeometry } = await source("r5/loading-kernels");
const shapes = () => {
  const bumpy = new THREE.IcosahedronGeometry(3, 3), p = bumpy.attributes.position;
  for (let i = 0; i < p.count; i++) p.setXYZ(i, p.getX(i) * 1.3 + 900.1, p.getY(i) + Math.sin(i), p.getZ(i) * .7);
  const flat = new THREE.BufferGeometry().setAttribute("position", new THREE.BufferAttribute(new Float32Array(18), 3));
  const reused = new THREE.TorusKnotGeometry(2, .5, 64, 8);
  return [bumpy, flat, reused, new THREE.PlaneGeometry(5, 3, 20, 10)];
};
const bake = () => shapes().map(g => { g.computeVertexNormals(); g.computeBoundingSphere(); return g; });
const stock = bake(), restore = fuseGeometry(), fused = bake();
restore();
stock.forEach((g, i) => {
  assert.deepEqual(new Uint32Array(fused[i].attributes.normal.array.buffer), new Uint32Array(g.attributes.normal.array.buffer), "Normals " + i);
  assert(fused[i].boundingSphere.equals(g.boundingSphere), "Bounds " + i);
});
const { startupTrace, MAIN } = await source("r5/loading-trace");
const trace = startupTrace(), meter = trace.meter({ step() {}, done() {} });
meter.step("car"); meter.done("car"); meter.done("car");
assert.equal(trace.events.filter(e => e.ph === "X" && e.tid === MAIN).length, 1);

// ---- bakes ----
const read = path => { const b = readFileSync(new URL(path.slice(1), root)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.length); };
globalThis.fetch = async path => new Response(read(path));
const { jobs, buffersOf } = await source("r5/loading-jobs");
const { openSession, closeSession, prepared, loadingActive } = await source("r5/loading-ready");
const { survey } = await source("survey");
const { readBoulder } = await source("boulder");
const { canopyShadow } = await source("forest-shadows");
const { reliefMap } = await source("terrain-relief");
const { snowField } = await source("terrain-snow");
const { surveySnow } = await source("smooth-snow");
const send = v => structuredClone(v, { transfer: [...buffersOf(v)] });
const data = await survey(signal), { exposure } = await readBoulder(signal);
const sun = new THREE.Vector3(.8, .3, .5).normalize();
// The coarser phone grid keeps this quick; both share the same code.
const land = { points: JSON.parse(new TextDecoder().decode(read("/flagstaff/route.json"))), grids: data.grids,
  trees: read("/flagstaff/forest/trees.bin"), sun: sun.toArray(), mobile: true };
const direct = { ...data, mobile: true, sunDirection: sun };
const baked = { canopy: send(await jobs.canopy(land)), snow: send(await jobs.snow(land)) };
const g = [data.grids[0], data.grids.find(x => x.step === 8), data.grids.find(x => x.step === 1 && x.z > 4800)];
baked.relief = { bytes: send(await jobs.relief({ land, exposure })), grids: g, exposure };
const session = new AbortController();
openSession(session.signal, { take: n => Promise.resolve(baked[n]), peek: n => baked[n], settle: () => undefined });
const early = { ...direct, signal: session.signal };
const same = (a, b, what) => assert(Buffer.from(a.buffer, a.byteOffset, a.byteLength).equals(Buffer.from(b.buffer, b.byteOffset, b.byteLength)), what);
const canopy = (await canopyShadow(early)).image.data;
assert.equal(canopy, baked.canopy);
same(canopy, (await canopyShadow(direct)).image.data, "Canopy parity");
const r1 = reliefMap(...g, early, exposure), r2 = reliefMap(...g, direct, exposure);
assert.equal(r1.texture.image.data, baked.relief.bytes);
same(r1.texture.image.data, r2.texture.image.data, "Relief parity");
for (const k of ["bounds", "regionalBounds", "walkerBounds", "slabBounds", "detailedPeaks"]) assert.deepEqual(r1[k], r2[k], k);
await surveySnow(early, async () => {}); await surveySnow(direct, async () => {});
const t1 = (await snowField(early)).tiles, t2 = (await snowField(direct)).tiles;
assert(t1.size > 0 && t1.size === t2.size);
for (const [k, t] of t2) same(t1.get(k), t, "Snow parity");
closeSession(session.signal);
assert(!loadingActive() && prepared(session.signal, "canopy") === undefined);

// Bushes: the worker's plain data must rebuild what the page builds.
const { adoptBushes } = await source("r5/loading-bush");
const { growBushes } = await source("bush/growth");
const { dressPlant, extentOf } = await source("bush/grounding-dress");
const { bakeLod } = await source("bush/lod");
const { bushShading } = await source("bush/shading");
const library = growBushes({ variants: 1, density: .5 }), pixels = await jobs.pixels();
// Copied, since transferring would detach buffers this process reuses.
const got = adoptBushes(structuredClone(await jobs.bushes({ library: structuredClone(library), pixels: structuredClone(pixels), dress: true })));
assert.deepEqual(got.library, library);
const ctx = { library, materials: got.materials };
ctx.shading = bushShading(ctx);
library.plants = library.plants.map(p => dressPlant(p, got.materials));
assert.deepEqual(got.dressed, library.plants);
got.dressed.forEach((p, i) => assert.deepEqual(extentOf(p), extentOf(library.plants[i])));
const lod = bakeLod(ctx);
same(got.lod.packed.data, lod.packed.data, "Bush table parity");
same(got.lod.atlas.colour[0].data, lod.atlas.colour[0].data, "Bush atlas parity");
assert.deepEqual(got.lod.packed.plants, lod.packed.plants);
console.log("loading-check passed");
