// Exercise the exported meshes and the same impacts as the crash room.
import assert from "node:assert/strict";
import { Box3, Group, Vector3 } from "three";
import { source } from "./test-source.mjs";
import { loadCarScene } from "./car-geometry.mjs";

const { crumple } = await source("crumple");
const { crashTest } = await source("crash-test");
const { variants } = await import("../../cars/1998b5a4/app/b5/variants.ts");
const model = await loadCarScene();
variants(model, new Group())({ scan: false, donor: [] }, "Exterior", "");
const hidden = [];
model.traverse(p => {
  if (!p.visible && p.name !== "Powertrain" && p.name !== "Hood") hidden.push(p);
});
for (const p of hidden) p.removeFromParent();
// Damage coordinates must stay attached to the car around a turn.
model.position.set(530, 118, -72);
model.rotation.set(.03, -2.1, .12);
const skin = crumple(model);
function part(group, finish) {
  let result;
  model.getObjectByName(group).traverse(p => {
    if (p.material?.name === finish) result = p;
  });
  assert(result, group + " / " + finish);
  return result;
}

const front = part("A4Front", "A4 bumper");
const rear = part("A4Rear", "A4 bumper");
const bonnet = part("A4Bonnet", "B5 body");
const sill = part("A4Sills", "Sill stone guard");
const wheel = part("WheelFL", "Tire tread");
const engine = model.getObjectByName("Powertrain");
const initial = [front, rear, bonnet, sill, wheel].map(m => m.geometry);
const start = engine.position.clone();
const rest = initial[0].attributes.position.array.slice();
const bounds = mesh => new Box3().setFromBufferAttribute(mesh.geometry.attributes.position);
const cracks = () => model.getObjectByName("Glass fractures");
function strike(scenario, speed = 64) {
  const test = crashTest(scenario, speed);
  test.advance(2);
  const damage = test.state.damage;
  assert(damage.hits.length);
  skin.update(damage);
  return damage;
}
function reset() {
  skin.update(undefined);
  [front, rear, bonnet, sill, wheel].forEach((mesh, i) => assert.equal(mesh.geometry, initial[i]));
  assert.deepEqual(initial[0].attributes.position.array, rest, "Showroom changed");
  assert(engine.position.equals(start) && !cracks());
}

strike("front", 15);
assert(bounds(front).min.x > -2.24 && bounds(front).min.x < -2.09);
assert(!cracks() && bounds(bonnet).max.y < .95);
reset();
const offset = strike("offset");
assert(cracks()?.geometry.drawRange.count > 24);
assert(bounds(bonnet).max.y > 1.06 && engine.position.x !== start.x);
assert.equal(rear.geometry, initial[1], "Front hit should leave rear bumper untouched");
assert.equal(wheel.geometry, initial[4], "The hubs move independently");
const { position, normal } = front.geometry.attributes;
const p = new Vector3();
let near = 0, far = 0;
for (let i = 0; i < position.count; i++) {
  assert(Math.abs(p.fromBufferAttribute(normal, i).length() - 1) < 1e-5, "Invalid surface normal");
  p.fromBufferAttribute(position, i);
  if (Math.abs(p.y - .43) > .1) continue;
  if (Math.abs(p.z - .51) < .15) near = Math.min(near, p.x);
  if (Math.abs(p.z + .51) < .15) far = Math.min(far, p.x);
}
assert(near > far + .27 && far < -1.8, "The struck side must shorten more");
const bent = position.array.slice();
skin.update(offset);
assert.deepEqual(position.array, bent, "A repeated display frame deepened the dent");
reset();

const side = strike("side");
const strip = sill.geometry.attributes.position;
let span = 0;
for (let i = 0; i < strip.count; i++) {
  if (Math.abs(strip.getX(i) - side.hits[0].x) < .08) span = Math.max(span, strip.getZ(i));
}
assert(span > .2 && span < .5, "The rocker must bend around the pole");
reset();
strike("rear");
assert(bounds(rear).max.x < 1.9 && front.geometry === initial[0]);
skin.dispose();
assert(!cracks() && rear.geometry === initial[1]);
console.log("B5 bonnet, offset crush, glazing, rocker, rear isolation and reset passed");
