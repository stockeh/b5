// Laminated windscreen: fracture tables, crack arrest, strike layout and budgets.
import assert from "node:assert/strict";
import { Group, Scene, Vector4 } from "three";
import { source } from "../test-source.mjs";
import { loadCarScene } from "../car-geometry.mjs";

const { crumple } = await source("crumple");
const { laminatedGlass, buildTable, buildGrain, webSpecs } = await source("glass/laminated-glass");
const web = await source("glass/laminated-web");
const flex = await source("glass/laminated-flex");
const { SLOTS } = await source("glass/laminated-shading");
const { variants } = await import("../../../cars/1998b5a4/app/b5/variants.ts");

const model = await loadCarScene();
variants(model, new Group())({ scan: false, donor: [] }, "Exterior", "");
const hidden = [];
model.traverse(p => { if (!p.visible && p.name !== "Powertrain" && p.name !== "Hood") hidden.push(p); });
for (const p of hidden) p.removeFromParent();
const scene = new Scene(), pose = new Group(), pool = new Group();
scene.add(pose); pose.add(model, pool);
const skin = crumple(model, pool);
const pane = skin.glass.states[0].pane;
assert.equal(pane.id, "windshield");

const ctx = { panes: [pane], mobile: false, road: false, light: {} };
const t0 = performance.now();
const mod = laminatedGlass(ctx);
buildGrain();
const loadMs = performance.now() - t0;
const { lamTable, lamGrain, lamS } = mod.uniforms;
const data = lamTable.value.image.data, S = lamS.value;
const bytes = data.byteLength + lamGrain.value.image.data.byteLength * 4 / 3;
assert(bytes < 8e6, "texture budget");
assert(Object.values(mod.uniforms).filter(u => u.value.isTexture).length <= 4);
assert(data.every(Number.isFinite), "table is finite");
assert.deepEqual(buildTable(pane).data, data, "tables are deterministic");
assert.equal(buildGrain(64).length, 64 * 64 * 4);

// Webs: spokes stay near their slots and chords open after the spokes they join.
const { SPOKES: N, ROWS, BANDS } = web;
webSpecs.forEach((spec, v) => {
  const at = (x, y, c) => data[((v * ROWS + y) * N + x) * 4 + c];
  let chords = 0, stars = 0, runners = 0;
  for (let i = 0; i < N; i++) {
    if (at(i, 0, 2) < 0) stars++;
    if (at(i, 0, 1) > spec.web * 1.5) runners++;
    for (let r = .02; r < web.REACH; r += .05) {
      const u = web.spokeAt(i, at(i, 0, 0), at(i, 0, 3), r) - i;
      assert(u > .05 && u < .95, "spoke stays in its slot");
      assert(web.born(at(i, 0, 2), r + .01) >= web.born(at(i, 0, 2), r), "cracks only grow");
    }
    for (let k = 0; k < BANDS; k++) {
      const b = at(i, k + 2, 2);
      if (b > 1) continue;
      chords++;
      for (const c of [0, 1]) {
        const r = at(i, k + 2, c);
        assert(r > web.bandEdge(k) * .85 && r < web.bandEdge(k + 1) * 1.1, `chord ${r} near band ${k}`);
      }
    }
  }
  assert(chords > N * 2 && runners > 0, `web ${v} has rings and runners`);
  assert.equal(stars > 0, spec.star > 0);
});

// Flex: cracks start on the rim, and every cell reference is valid.
for (const spec of flex.flexSpecs(pane.width)) {
  const pieces = flex.growFlex(spec, pane);
  assert(pieces.length > 20 && pieces.length <= flex.PIECES);
  assert(pane.edge(pieces[0].x, pieces[0].y) < .03, "flex crack starts at the rim");
  const seen = new Map();
  for (const p of pieces) {
    assert(p.len > 0 && p.b1 >= p.b0);
    const prev = seen.get(p.path);
    if (prev) {
      const v = prev.c * prev.len * prev.len;
      assert(Math.hypot(prev.x + prev.dx * prev.len - prev.dy * v - p.x, prev.y + prev.dy * prev.len + prev.dx * v - p.y) < 1e-6, "continuous path");
    }
    seen.set(p.path, p);
  }
  const out = new Float32Array(flex.FLEX_ROWS * N * 4);
  const dropped = flex.packFlex(pieces, pane, out, 0);
  assert(dropped < 200, `${dropped} dropped cell references`);
  console.log(`flex ${spec.seed}: ${pieces.length} pieces, ${seen.size} paths, ${dropped} dropped`);
}

// Strike layout.
const strike = (cause, x, y, seed, severity = .5) => ({ cause, x, y, seed, severity, time: 0, dirX: 0, dirY: 1, push: 1, speed: 20 });
const state = { pane, damage: .8, params: new Vector4(), strikes: [
  strike("flex", pane.width - .1, .05, .31), strike("object", .6, .15, .52),
  strike("occupant", 1, .44, .13), strike("occupant", .29, .41, .77)] };
mod.onStrike(state, state.strikes[3]);
const before = S.slice(), slot = (i, k, c) => S[(i * SLOTS + k) * 4 + c];
assert(S.every(Number.isFinite));
assert.deepEqual([0, 1, 2, 3].map(i => slot(i, 1, 2)), [1, 2, 0, 0]);
assert.notEqual(slot(2, 1, 3), slot(3, 1, 3), "successive head strikes differ");
for (const s of state.strikes) s.severity = 1;
const t1 = performance.now();
for (let i = 0; i < 1000; i++) mod.onStrike(state, state.strikes[0]);
const strikeMs = (performance.now() - t1) / 1000;
assert.deepEqual(S, before, "layout is stable as severity grows");
assert.equal(mod.uniforms.lamS.value, S);
assert(strikeMs < .3);
// The reach map fills in over later frames and keeps each web's centre live.
const { CULL_W, CULL_H } = await source("glass/laminated-cull");
const cells = mod.uniforms.lamCull.value.image.data;
assert(cells.every(v => v === 0), "nothing is culled before mapping");
for (let i = 0; i < 40; i++) mod.onFrame(state, i / 60);
for (const i of [1, 2, 3]) {
  const k = state.strikes[i], c = Math.floor(k.y / pane.height * CULL_H) * CULL_W + Math.floor(k.x / pane.width * CULL_W);
  assert.equal(cells[c * 4 + i], 0);
  assert(cells.some((v, q) => q % 4 === i && v === 255), "far cells are culled");
}
assert(mod.uniforms.lamK.value.every(Number.isFinite) && mod.uniforms.lamO.value.every(Number.isFinite));
mod.reset();
assert(S.every(v => v === 0));
mod.onStrike({ ...state, strikes: [strike("flex", .1, .05, .4), strike("flex", .6, .04, .9)] });
assert.equal(slot(0, 1, 0), -1, "passenger-side corner mirrors the pattern");
mod.dispose();
laminatedGlass({ ...ctx, panes: [] }).dispose();

assert(!/dFdx|dFdy|fwidth|\btexture\(|acos/.test(mod.glsl), "no implicit derivatives");
assert(/GlassOut laminatedGlass\(GlassIn g\)/.test(mod.glsl));
for (const m of mod.glsl.matchAll(/uniform\s+(?:highp\s+)?\w+\s+(\w+)/g)) assert(m[1].startsWith("lam"));
skin.dispose();
console.log(`laminated glass passed: load ${loadMs.toFixed(0)} ms, ${(bytes / 1e6).toFixed(2)} MB, onStrike ${(strikeMs * 1000).toFixed(1)} us`);
