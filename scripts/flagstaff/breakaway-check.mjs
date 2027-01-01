// Run the real batched driving model and collision room without WebGL.
import assert from "node:assert/strict";
import { resolveObjectURL } from "node:buffer";
import { readFileSync } from "node:fs";
import { createRequire, registerHooks } from "node:module";
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { root, source } from "./test-source.mjs";

// The standalone showroom can have its own node_modules. Use one copy
// of Three for instanceof checks, as in the bundled app.
registerHooks({
  resolve(name, context, next) {
    if (name === "three" || name.startsWith("three/")) context = { ...context, parentURL: import.meta.url };
    return next(name, context);
  },
});
globalThis.fetch = async path => new Response(readFileSync(new URL(path.slice(1), root)));
globalThis.location = new URL("http://localhost/crash?wheels=v710");
// Node has no DOM image decoder. Exercise the same blob URL lifetime as
// the browser and check the independent upholstery map before batching.
const sharp = createRequire(import.meta.resolve("next"))("sharp");
globalThis.Image = class {
  async decode() {
    const blob = resolveObjectURL(this.src);
    assert(blob, "Upholstery URL revoked before decode");
    const { info } = await sharp(await blob.arrayBuffer()).raw().toBuffer({ resolveWithObject: true });
    assert.deepEqual([info.width, info.height, info.channels], [1024, 1024, 3]);
    this.width = info.width;
    this.height = info.height;
  }
};
const parse = GLTFLoader.prototype.parseAsync;
GLTFLoader.prototype.parseAsync = function (...args) {
  this.register(() => ({ name: "skipImages", loadTexture: async () => new THREE.Texture() }));
  return parse.apply(this, args);
};

const { crashTest } = await source("crash-test");
const { crashCar } = await source("car");
const scene = new THREE.Scene();
const car = await crashCar(scene, new AbortController().signal);
const pose = scene.children[0];
// Exercise the fitted car after batching. Both parking lights should
// originate at the centre of the inner cap, behind the swept glass.
const { parkingBulb } = await import("../../cars/1998b5a4/app/b5/lenses.ts");
const body = pose.getObjectByName("B5");
scene.updateMatrixWorld(true);
function trace(group, origin, direction) {
  const ray = new THREE.Raycaster(origin, direction);
  ray.ray.applyMatrix4(body.matrixWorld);
  return ray.intersectObject(body.getObjectByName(group));
}
for (const side of [-1, 1]) {
  const [x, y, z] = parkingBulb;
  const bulb = new THREE.Vector3(x, y, z * side);
  const [lens, cap] = trace("A4Lights", new THREE.Vector3(-2.5, y, bulb.z), new THREE.Vector3(1, 0, 0));
  assert.equal(lens.object.material.name, "B5 A4 lens");
  assert.equal(cap.object.material.name, "A4 lamp barrel");
  assert.ok(body.worldToLocal(cap.point).distanceTo(bulb) < .0005);
  assert.ok(cap.normal.x < -.98, "Inner bulb faces forward");
}
// The original visor must remain continuous under all three removed buttons.
for (const z of [.219, .239, .261]) {
  const [visor] = trace("B5Shell", new THREE.Vector3(-.243, 1.15, z), new THREE.Vector3(0, 1, 0));
  assert.equal(visor.object.material.name, "B5 headliner");
}
const bay = pose.getObjectByName("Powertrain");
const hub = pose.getObjectByName("HubFR");
const initial = hub.position.clone();
// Broken glass shares one pooled group in world space for the car's lifetime.
const loose = () => scene.children.filter(child => child !== pose && child.name !== "Glass debris");
const names = () => loose().map(child => child.name);
const draw = test => car.update(test.state, test.ground, test.collisions);
const home = test => car.update({ ...test.state, damage: undefined }, test.ground, test.collisions);

function run(scenario, speed, seconds = 1.3, fps = 60) {
  const test = crashTest(scenario, speed);
  draw(test);
  assert.equal(loose().length, 0, "A replay removes the previous fragments");
  assert.equal(hub.position.x, initial.x);
  assert.equal(hub.position.z, initial.z);
  assert.equal(hub.rotation.x, 0);
  assert(!bay.visible);
  for (let i = 0; i < Math.round(seconds * fps); i++) {
    test.advance(1/fps);
    draw(test);
  }
  return test;
}

const parking = run("front", 12);
assert.deepEqual(names(), [], "A parking impact should not shed parts");
assert.equal(parking.collisions.takeImpact()?.parts, undefined, "Keep intact mounts quiet");
run("offset", 64);
assert(bay.visible && hub.rotation.x === 0);
assert(names().includes("left headlamp") && names().includes("Front bumper"));
assert(!names().includes("right headlamp") && !names().includes("Rear bumper"));

const wheel = run("wheel", 64, .34);
assert(names().includes("HubFR") && !names().includes("HubFL"));
assert.equal(wheel.collisions.takeImpact().parts, names().length, "Report each actual release once");
const tire = loose().find(p => p.name === "HubFR");
assert(tire.children.some(m => m.material.name === "V710 alloy • Hyper Silver"));
assert(!tire.children.some(m => m.material.name === "Avus gunmetal"));
const start = tire.position.clone(), rotation = tire.quaternion.clone();
wheel.advance(.4);
draw(wheel);
assert(tire.position.distanceTo(start) > .4 && tire.quaternion.angleTo(rotation) > .01);
assert(tire.position.x > 1 && tire.position.y > .09, "Keep the wheel outside the bay and above the ground");
const paused = tire.position.clone();
wheel.collisions.takeImpact();
home(wheel);
assert(!loose().length && !bay.visible && hub.position.x === initial.x);
draw(wheel);
assert(loose().includes(tire) && tire.position.equals(paused), "Resume debris without relaunching it");
assert.equal(wheel.collisions.takeImpact(), undefined, "Resuming debris must not replay a release");

run("rear", 85, 3.5);
assert(!bay.visible && names().includes("Rear bumper") && names().includes("Deck lid"));
assert(!names().includes("Front bumper") && !names().includes("Bonnet"));
for (const piece of loose()) {
  // Unused vertices in simplified or split buffers can belong to the
  // opposite side. Only measure triangles actually drawn.
  piece.updateWorldMatrix(true, true);
  const point = new THREE.Vector3();
  let lowest = Infinity;
  for (const { geometry, matrixWorld } of piece.children) {
    for (const vertex of geometry.index.array) {
      point.fromBufferAttribute(geometry.attributes.position, vertex).applyMatrix4(matrixWorld);
      lowest = Math.min(lowest, point.y);
    }
  }
  assert(Math.abs(lowest) < .035, piece.name + " should settle against the floor");
}
run("side", 40);
assert.deepEqual(names(), ["left mirror"]);
const stopped = [20, 120].map(fps => {
  const { state, barrier } = run("rearStrike", 96, 4, fps);
  const bumper = loose().find(p => p.name === "Rear bumper");
  assert(bumper && bumper.position.z > barrier.z + barrier.depth / 2 && bumper.position.z < state.z - 1,
    "Keep the separated fascia between the sled and the struck car");
  return bumper.position.clone();
});
assert(stopped[0].distanceTo(stopped[1]) < .3, "Moving barrier contact should survive slow frames");

// Swing the rear into a second pole. Sampling only displayed shapes must
// still freeze the front pieces on exactly the same 120 Hz release tick.
function spin(interval) {
  const test = crashTest("offset", 64);
  test.collisions.post(3.1, 0, 2.5, .13, 1.85);
  draw(test);
  for (let i = 1; i <= 144; i++) {
    test.advance(1 / 120);
    car.update(test.state, test.ground, test.collisions, i % interval === 0);
  }
  assert.deepEqual(test.state.damage.hits.map(hit => hit.side), ["front", "rear"]);
  return loose().map(part => ({
    name: part.name, position: part.position.clone(), rotation: part.quaternion.clone(),
    shapes: part.children.map(mesh => mesh.geometry.attributes.position.array.slice()),
  }));
}
const everyTick = spin(1);
assert(everyTick.some(part => part.name === "Front bumper"));
assert.deepEqual(spin(6), everyTick, "Skipped renders must preserve shape and flight");

// At high speed the folded hood brushes the far side of the rotating
// cabin. It used to jump almost a metre and repeatedly spin over the roof.
for (const scenario of ["offset", "offsetRight"]) {
  const test = crashTest(scenario, 120);
  draw(test);
  let previous, rotation, turn = 0;
  while (!test.done && test.elapsed < 4) {
    test.advance(1 / 120);
    draw(test);
    const hood = loose().find(part => part.name === "Bonnet");
    if (!hood) continue;
    if (previous) {
      assert(hood.position.y - previous.y < .06, scenario + " hood snapped upward");
      turn += rotation.angleTo(hood.quaternion);
    }
    previous = hood.position.clone();
    rotation = hood.quaternion.clone();
  }
  assert(previous && previous.y < .5, scenario + " hood should fall clear");
  assert(turn > 1 && turn < 2 * Math.PI, scenario + " hood should tumble without spinning repeatedly");
}
car.dispose();
assert.equal(scene.children.length, 0);
console.log("B5 panel separation, wheel motion, ground contact, pause and replay checks passed");
