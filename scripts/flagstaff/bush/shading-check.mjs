// node scripts/flagstaff/bush/shading-check.mjs
import assert from "node:assert/strict";
import { source } from "../test-source.mjs";

const { bushShading } = await source("bush/shading");
const { SEG, CARD, S, C, I, INST, PART } = await source("bush/lead-types");

// A ball of twigs and leaves, 2 m tall and 1 m in radius.
let seed = 7;
const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const inside = () => { for (;;) { const p = [rnd() * 2 - 1, rnd() * 2 - 1, rnd() * 2 - 1]; if (Math.hypot(...p) < 1) return [p[0], p[1] + 1, p[2]]; } };
const seg = new Float32Array(1500 * SEG), cards = new Float32Array(400 * CARD);
for (let o = 0; o < seg.length; o += SEG) {
  const p = inside();
  seg.set([...p, p[0] + .05, p[1] + .2, p[2], .006, .004], o); seg[o + S.part] = PART.twig; seg[o + S.tone] = 1;
}
for (let o = 0; o < cards.length; o += CARD) {
  cards.set([...inside(), 0, .1, 0, .04, 0, 0], o); cards[o + C.part] = PART.leaf;
}
const plant = { species: 6, variant: 0, seg, cards, units: 1, height: 2.2, radius: 1.1, collar: .2, roots: [[0, 0, 0]], age: .5, vigor: .5, form: "rockjuniper" };
const shading = bushShading({});

const tr = shading.transfer(plant);
assert.equal(shading.transfer(plant), tr, "transfer is cached");
const at = (x, y, z) => { const o = [0, 0, 0, 0]; tr.sample(x, y, z, o, 0); assert.ok(o.every(Number.isFinite)); return o; };
const vis = (t, d) => Math.min(1, Math.max(0, t[3] + t[0] * d[0] + t[1] * d[1] + t[2] * d[2]));
const east = at(.8, 1, 0), west = at(-.8, 1, 0), top = at(0, 1.8, 0), mid = at(0, 1, 0), south = at(0, 1, .8);
assert.ok(vis(east, [1, 0, 0]) > vis(east, [-1, 0, 0]) + .3, "east side sees east light");
assert.ok(vis(west, [-1, 0, 0]) > vis(west, [1, 0, 0]) + .3, "west side sees west light");
assert.ok(vis(south, [0, 0, 1]) > vis(south, [0, 0, -1]) + .3, "south side sees south light");
assert.ok(vis(top, [0, 1, 0]) > vis(mid, [0, 1, 0]) + .2, "top is more open than the core");
at(50, -5, -50);

// Empty plants and snow-only cards are harmless.
const empty = shading.transfer({ ...plant, seg: new Float32Array(0), cards: new Float32Array(0) });
const o = [9, 9, 9, 9, 9]; empty.sample(0, 0, 0, o, 1); assert.deepEqual(o, [9, 0, 0, 0, 1]);
const snowy = cards.slice(); for (let k = 0; k < snowy.length; k += CARD) snowy[k + C.part] = PART.snow;
const onlySnow = [0, 0, 0, 0]; shading.transfer({ ...plant, seg: new Float32Array(0), cards: snowy }).sample(0, 1, 0, onlySnow);
assert.ok(onlySnow.every(Number.isFinite) && onlySnow[3] > .95, "snow cards cast no shade");

// Tint stays modest and neighbours in a colony agree more than strangers.
const inst = new Float32Array(INST);
const tint = (x, z) => { inst[I.x] = x; inst[I.z] = z; const t = [1, 1, 1]; shading.tint(inst, 0, plant, t); return t; };
let near = 0, far = 0;
for (let i = 0; i < 300; i++) {
  const x = rnd() * 4000 - 2000, z = rnd() * 4000, a = tint(x, z), b = tint(x + .5, z), c = tint(x + 200, z + 90);
  assert.ok(a.every(v => v > .7 && v < 1.35), `tint ${a}`);
  near += Math.abs(a[0] - b[0]); far += Math.abs(a[0] - c[0]);
}
assert.ok(near < far * .5, "colony tint is coherent");

// Common juniper never drifts greener.
const mat = { ...plant, form: "commonjuniper" };
for (let i = 0; i < 200; i++) {
  inst[I.x] = rnd() * 4000; inst[I.z] = rnd() * 4000;
  const t = [1, 1, 1]; shading.tint(inst, 0, mat, t);
  assert.ok(t[0] >= t[1] && t[0] >= t[2] && t[0] < 1.35, `common juniper tint ${t}`);
}

for (const f of ["bushPrepare", "bushDirect", "bushAmbient"]) assert.ok(shading.pars.includes(f));
assert.ok(shading.vertexPars.includes("bushVertexLight"));
// Both stages declare the same varyings, and only the guarded branch
// reads the optional per-vertex inputs.
const varyings = src => src.match(/varying \w+ \w+/g);
assert.deepEqual(varyings(shading.pars), varyings(shading.vertexPars));
assert.ok(!shading.pars.includes("bushVertex"));
assert.ok(!shading.vertexPars.split("#else").at(-1).includes("bushVertex"));
console.log("shading ok");
