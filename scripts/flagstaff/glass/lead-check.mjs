// Pane split, impact mapping and damage state on the exported glass.
import assert from "node:assert/strict";
import { Group, Scene, Vector3 } from "three";
import { source } from "../test-source.mjs";
import { loadCarScene } from "../car-geometry.mjs";

const { crumple } = await source("crumple");
const { crashTest, scenarios } = await source("crash-test");
const { variants } = await import("../../../cars/1998b5a4/app/b5/variants.ts");
const model = await loadCarScene();
variants(model, new Group())({ scan: false, donor: [] }, "Exterior", "");
const hidden = [];
model.traverse(p => { if (!p.visible && p.name !== "Powertrain" && p.name !== "Hood") hidden.push(p); });
for (const p of hidden) p.removeFromParent();
const scene = new Scene(), pose = new Group(), pool = new Group();
scene.add(pose); pose.add(model, pool);
const t0 = performance.now();
const skin = crumple(model, pool);
console.log(`crumple setup ${(performance.now() - t0).toFixed(0)} ms`);
const glass = skin.glass;
assert(glass, "glass runtime missing");
const state = id => glass.states.find(s => s.pane.id === id);
for (const { pane } of glass.states) {
  assert(pane.outline.length > 5 && pane.area > .02, pane.id);
  const [x, y] = pane.inside(pane.width / 2, pane.height / 2, .05);
  assert(pane.edge(x, y) > .03, pane.id + " interior");
  assert(pane.axisY.y > 0);
  const p = pane.surface(x, y, new Vector3());
  assert(p.y > .85 && p.y < 1.35);
  if (process.env.VERBOSE) console.log(pane.id, pane.width.toFixed(2), pane.height.toFixed(2), pane.area.toFixed(3));
}
const broken = () => glass.states.filter(s => s.strikes.length).map(s => s.pane.id);
function run(name, kmh) {
  const test = crashTest(name, kmh);
  let worst = 0;
  for (let i = 0; i < 150; i++) {
    test.advance(1 / 60);
    skin.update(test.state.damage);
    const t = performance.now();
    if (test.state.damage) glass.update(test.state.damage.hits, test.state.damage);
    glass.frame(test.state, test.ground);
    worst = Math.max(worst, performance.now() - t);
  }
  return { test, worst };
}
run("front", 15);
assert.deepEqual(broken(), []);
run("offset", 64);
assert(state("windshield").strikes.length >= 1);
assert(state("windshield").strikes[0].x > state("windshield").pane.width / 2, "left offset cracks the left side");
skin.update(undefined);
assert(!glass.overlay.visible);
run("side", 50);
assert(broken().includes("frontLeft") && !broken().includes("frontRight"), broken().join());
run("rear", 64);
assert(broken().includes("rear") && !broken().includes("windshield"));
run("front", 100);
assert(state("windshield").strikes.some(s => s.cause === "occupant"));
assert(state("windshield").strikes.find(s => s.cause === "occupant").y > state("windshield").pane.height * .7, "head strike clears the sightline");
for (const name of Object.keys(scenarios)) for (const kmh of [40, 64, 100]) {
  run(name, kmh);
  if (process.env.VERBOSE) console.log(name, kmh, glass.states.filter(s => s.strikes.length)
    .map(s => s.pane.id + ":" + s.strikes.map(k => k.cause[0] + k.severity.toFixed(2)).join("/")).join(" "));
  for (const s of glass.states) for (const k of s.strikes)
    assert([k.x, k.y, k.severity, k.dirX, k.dirY].every(Number.isFinite) && s.pane.edge(k.x, k.y) > 0);
}
skin.dispose();
console.log("glass panes, impact mapping and reset passed");
