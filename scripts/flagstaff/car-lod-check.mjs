// The car's distance LOD must never stop the game from loading.
import assert from "node:assert/strict";
import * as THREE from "three";
import { MeshoptSimplifier } from "three/addons/libs/meshopt_simplifier.module.js";
import { loadCarScene } from "./car-geometry.mjs";
import { source } from "./test-source.mjs";

const { carLod } = await source("car-lod");
const { carMerge } = await source("car-merge");
await MeshoptSimplifier.ready;

const camera = new THREE.PerspectiveCamera(60, 16 / 9, .1, 100);
camera.position.set(8.45, 2.4, 0);
let height = 720;
const renderer = { getDrawingBufferSize: (size) => size.set(height * 16 / 9, height) };

const dense = (name = "Panel") => {
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(.6, .6, 40, 40), new THREE.MeshStandardMaterial({ name }));
  mesh.castShadow = true;
  return mesh;
};
const group = (...parts) => new THREE.Group().add(...parts);
const reduced = (mesh) => mesh.geometry.drawRange.count < mesh.geometry.index.count;
const drawn = (mesh, shadow = false) => {
  mesh[shadow ? "onBeforeShadow" : "onBeforeRender"]();
  const count = Math.min(mesh.geometry.drawRange.count, mesh.geometry.index.count);
  mesh[shadow ? "onAfterShadow" : "onAfterRender"]();
  return count;
};

// Meshopt may stop a triangle below the requested target.
const simplify = MeshoptSimplifier.simplifyWithAttributes;
const ball = dense(), full = ball.geometry.index.count;
MeshoptSimplifier.simplifyWithAttributes = (...args) => {
  const [indices, error] = simplify(...args);
  return [indices.subarray(0, Math.max(3, indices.length - 3)), error];
};
const lod = carLod(group(ball), camera, renderer, false);
MeshoptSimplifier.simplifyWithAttributes = simplify;
assert(reduced(ball));
lod.update(false, false);
assert(drawn(ball) < full * .05 && drawn(ball, true) < full);
assert.equal(ball.geometry.drawRange.count, full);
// A denser or supersampled buffer keeps full detail.
height = 4000;
lod.update(false, false);
assert.equal(drawn(ball), full);
// Supersampling beyond the canvas keeps the detail chosen for the canvas.
renderer.domElement = { height: 720 };
lod.update(false, false);
assert(drawn(ball) < full * .05);
delete renderer.domElement;
height = 720;
lod.update(true, false);
assert.equal(drawn(ball, true), full);

// Every mesh of the real car, including spare and hidden parts.
for (const mobile of [false, true]) {
  const car = await loadCarScene();
  const parts = [];
  car.traverse((part) => {
    part.visible = true;
    if (part.isMesh) { part.castShadow = true; parts.push(part); }
  });
  const warn = console.warn;
  console.warn = (...args) => assert.fail(args.join(" "));
  try {
    const real = carLod(car, camera, renderer, mobile);
    real.update(false, false);
    assert(parts.filter(reduced).length > 50);
    for (const part of parts) assert(drawn(part) > 0 && drawn(part, true) > 0);
  } finally { console.warn = warn; }
}

const warn = console.warn;
console.warn = () => {};
try {
  // Malformed geometry is skipped.
  const broken = dense(), empty = dense("Empty");
  broken.geometry.index.setX(0, 65000);
  empty.geometry.attributes.position.setX(0, NaN);
  assert(carLod(group(broken, empty), camera, renderer, false));
  assert(!reduced(broken) && !reduced(empty));

  // A simplifier failure leaves that mesh at full detail.
  MeshoptSimplifier.simplifyWithAttributes = () => { throw new Error("Assertion failed"); };
  const kept = dense(), index = kept.geometry.index;
  const spare = dense();
  spare.visible = false;
  const safe = carLod(group(kept, spare), camera, renderer, false);
  spare.visible = true;
  safe.refresh();
  safe.update(false, false);
  MeshoptSimplifier.simplifyWithAttributes = simplify;
  assert.equal(kept.geometry.index, index);
  assert.equal(kept.geometry.drawRange.count, Infinity);
  assert(!reduced(spare));

  // A failure partway through setup rolls everything back.
  const first = dense(), last = dense(), original = first.geometry.index;
  Object.defineProperty(last, "children", { get() { if (reduced(first)) throw new Error("boom"); return []; } });
  assert.equal(carLod(group(first, last), camera, renderer, false), undefined);
  assert.equal(first.geometry.index, original);
  assert.equal(first.geometry.drawRange.count, Infinity);
  assert.equal(first.onBeforeRender, THREE.Object3D.prototype.onBeforeRender);
} finally { console.warn = warn; }
// Merged trim follows part visibility and yields to the originals.
const trim = (id) => {
  const mesh = dense();
  mesh.material.customProgramCacheKey = () => "finish/false/false/false/car-env/solar";
  mesh.material.onBeforeCompile = (shader) => {
    shader.uniforms.finishId = { value: id };
    shader.fragmentShader = "uniform int finishId;\n" + shader.fragmentShader;
  };
  return mesh;
};
const a = trim(0), b = trim(1), body = group(a, group(b));
b.position.x = 1;
const levels = carLod(body, camera, renderer, false);
const merged = carMerge(body, renderer, levels);
assert.equal(merged.merged, 2);
const proxy = body.getObjectByName("Merged trim");
merged.update(true);
assert.equal(a.layers.mask, 1, "Originals stay visible until warmup");
proxy.geometry.setDrawRange(0, 3);
assert.equal(drawn(proxy), 3);
proxy.geometry.setDrawRange(0, 2 * full);
merged.update(true);
assert.equal(a.layers.mask + b.layers.mask, 0);
assert.equal(drawn(proxy), 2 * full);
levels.update(false, false);
assert.equal(drawn(proxy), drawn(a) + drawn(b));
assert.equal(drawn(proxy, true), drawn(a, true) + drawn(b, true));
b.parent.visible = false;
merged.update(true);
assert.equal(drawn(proxy), drawn(a));
merged.set(false);
assert(!proxy.visible && a.layers.mask === 1 && b.layers.mask === 1);
merged.dispose();
assert(!body.getObjectByName("Merged trim"));
// Body shading repairs keep shared attributes and the triangle budget,
// and the repaired meshes still take distance levels.
{
  const { carBody } = await source("car-body");
  const car = await loadCarScene();
  const find = (where, name) => {
    let hit;
    car.getObjectByName(where).traverse(p => { if (p.material?.name === name) hit = p; });
    return hit;
  };
  const shell = find("B5Shell", "B5 body"), bumper = find("A4Front", "A4 bumper"), sill = find("A4Sills", "A4 lower door rubber");
  const shared = shell.geometry.attributes.normal, saved = shared.array.slice();
  const faces = shell.geometry.index.count, dense = bumper.geometry.index.count;
  const repair = carBody(car);
  assert.deepEqual(shared.array, saved);
  assert.equal(shell.geometry.index.count, faces);
  const plain = (g) => () => {
    const [I] = MeshoptSimplifier.simplify(new Uint32Array(g.index.array), g.attributes.position.array, 3,
      3 * Math.floor(g.index.count / 15), .001, ["LockBorder", "ErrorAbsolute"]);
    g.setIndex(new THREE.BufferAttribute(I, 1));
  };
  assert(repair(bumper.geometry, plain(bumper.geometry)) && repair(sill.geometry, plain(sill.geometry)));
  assert(bumper.geometry.index.count <= dense * .21);
  // No end-cap normal runs along the length of a sill strip.
  const { position, normal } = sill.geometry.attributes, I = sill.geometry.index.array;
  for (let t = 0; t < I.length; t += 3) {
    const ids = [I[t], I[t + 1], I[t + 2]], xs = ids.map(i => position.getX(i));
    if (Math.max(...xs) - Math.min(...xs) > .3) for (const i of ids) assert(Math.abs(normal.getX(i)) < .1);
  }
  const n = shell.geometry.attributes.normal;
  for (let i = 0; i < n.count; i++) assert(Number.isFinite(n.getX(i) + n.getY(i) + n.getZ(i)));
  for (const m of [shell, bumper]) m.castShadow = true;
  assert(carLod(car, camera, renderer, false));
  assert(reduced(shell) && reduced(bumper));
}
console.log("car LOD ok");
