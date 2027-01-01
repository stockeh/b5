// Tempered fracture: budgets, finite debris and repeatable bursts.
import assert from "node:assert/strict";
import * as THREE from "three";
import { source } from "../test-source.mjs";
import { loadCarScene } from "../car-geometry.mjs";

const { splitPanes } = await source("glass/lead-panes");
const { temperedGlass } = await source("glass/tempered-glass");
const { holdDepth, releaseTime, settled, maxHold } = await source("glass/tempered-collapse");
const { cabinHeight } = await source("glass/tempered-cabin");

const model = await loadCarScene();
let glass;
model.traverse(o => { if (o.isMesh && o.material.name === "B5 window") glass = o; });
const panes = splitPanes(glass.geometry).panes.slice(1);
const light = {
  beam: { value: new THREE.Vector3(1, 1, 1) }, beamDir: { value: new THREE.Vector3(0, 1, 0) },
  fill: { value: new THREE.Vector3(1, 1, 1) }, car: { value: new THREE.Matrix4() },
};
const t0 = performance.now();
const mod = temperedGlass({ panes, mobile: false, road: true, light });
const setup = performance.now() - t0;

const textures = Object.values(mod.uniforms).map(u => u.value).filter(v => v?.isTexture);
assert(textures.length <= 4);
const bytes = textures.reduce((n, t) => n + t.image.data.byteLength * (t.generateMipmaps ? 4 / 3 : 1), 0);
assert(bytes < 8 * 2 ** 20, "texture budget");
assert(!/dFdx|dFdy|fwidth|[^a-zA-Z]texture\(/.test(mod.glsl), "implicit derivatives");
assert(mod.glsl.includes("GLASS_STICKER"));

const mesh = mod.debris.object;
assert(mesh.geometry.instanceCount >= 1, "warmup needs one instance");
assert.equal(mesh.material.blendDstAlpha, THREE.OneFactor);
assert.equal(mod.debris.update(0), false);
const data = mesh.geometry.attributes.a0.data.array;

const burst = (pane, i = 0) => {
  const [x, y] = pane.inside(pane.width * .4, .05, .04);
  return {
    pane, strike: { x, y, severity: .6, cause: i % 2 ? "object" : "flex", seed: .37 + i * .05, time: 1, dirX: 0, dirY: 1, push: i % 2 ? 1 : -.4, speed: 15 },
    toWorld: new THREE.Matrix4().makeRotationY(.7).setPosition(500, 120, -300),
    velocity: new THREE.Vector3(10, 0, 8), after: new THREE.Vector3(1, 0, 1),
    inward: new THREE.Vector3(0, 0, 1), groundY: 120, groundNormal: new THREE.Vector3(0, 1, 0),
  };
};

let outside = 0, inside = 0;
for (const [i, pane] of panes.entries()) {
  mod.debris.reset();
  const b = burst(pane, i);
  mod.debris.burst(b);
  assert(mod.debris.update(1.5));
  const n = mesh.geometry.instanceCount;
  assert(n > 5 && n <= 4000, pane.id + " shards " + n);
  const first = data.slice(0, n * 20);
  for (let k = 0; k < n; k++) {
    const o = k * 20;
    for (let c = 0; c < 20; c++) assert(Number.isFinite(data[o + c]));
    const t1 = data[o + 7], t2 = data[o + 11];
    assert(data[o + 3] >= 1 && data[o + 3] <= 1 + settled + .1);
    const y = data[o + 1] + data[o + 5] * t1 - 4.905 * t1 * t1 + data[o + 9] * t2 - 4.905 * t2 * t2;
    if (data[o + 14] === 0) { outside++; assert(Math.abs(y) < 1e-3, "rests on the road"); }
    else {
      inside++;
      const x = data[o] + data[o + 4] * t1, z = data[o + 2] + data[o + 6] * t1;
      assert(y > .1 && y < 1.3 && Math.abs(z) < .9 && cabinHeight(x, z) > 0, "rests in the car");
    }
  }
  mod.debris.reset();
  mod.debris.burst(b);
  assert.deepEqual(data.slice(0, n * 20), first, "repeatable");

  let held = 0, total = 0;
  for (let u = .01; u < pane.width; u += .01) for (let v = .01; v < pane.height; v += .01) {
    const e = pane.edge(u, v);
    if (e <= 0) continue;
    total++;
    const h = holdDepth(pane, b.strike, u, v);
    assert(h >= 0 && h <= maxHold);
    if (e < h) held++;
    assert(releaseTime(pane, b.strike, u, v, e, .95, .9) < settled);
  }
  assert(held / total < (pane.kind === "quarter" ? .45 : .3), `${pane.id} keeps ${(held / total).toFixed(2)}`);
}
assert(outside > 50 && inside > outside);

for (const [i, pane] of panes.entries()) mod.debris.burst(burst(pane, i));
assert(mesh.geometry.instanceCount <= 4000);
const times = panes.map((pane, i) => {
  const b = burst(pane, i);
  let best = Infinity;
  for (let r = 0; r < 40; r++) {
    const t = performance.now();
    mod.debris.burst(b);
    best = Math.min(best, performance.now() - t);
  }
  return `${pane.id} ${best.toFixed(3)}`;
});
mod.debris.dispose(); mod.dispose();
console.log(`tempered glass passed: setup ${setup.toFixed(0)} ms, ${(bytes / 2 ** 20).toFixed(1)} MB, burst ms ${times.join(", ")}`);
