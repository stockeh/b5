// Run with Node 26. Check fixed outcrop transforms through camera motion, pans and reflections.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { root, source } from "./test-source.mjs";
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

const { survey } = await source("survey");

globalThis.fetch = async (path) => new Response(readFileSync(new URL(path.slice(1), root)));
const data = await survey(new AbortController().signal);
const { outcrops } = await source("rocks");
const { landform } = await source("landform-switch");
const { triangulatedHeight } = await source("terrain-grade");
const ground = triangulatedHeight(data);
const { rootOcclusion } = await source("forest-shadows");
const sourceGeometry = new Map();
let baked = false;
GLTFLoader.prototype.loadAsync = async function (url) {
  const file = readFileSync(new URL(url.slice(1), root));
  const gltf = await this.parseAsync(
    file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength),
    "",
  );
  for (const mesh of gltf.scene.children) sourceGeometry.set(mesh.name, mesh.geometry);
  baked = !!gltf.scene.children[0].userData.lod;
  return gltf;
};
// Collision capsules derive from these bounds, so both libraries share them.
await new GLTFLoader().loadAsync("/flagstaff/rocks.glb");
if (baked) {
  const current = new Map(sourceGeometry);
  await new GLTFLoader().loadAsync("/flagstaff/legacy/rocks.glb");
  for (const [name, geometry] of current) {
    const box = g => new THREE.Box3().setFromBufferAttribute(g.attributes.position);
    assert(box(geometry).equals(box(sourceGeometry.get(name))), name + " bounds moved");
  }
}
const initial = await (await fetch("/flagstaff/stations.json")).json();
const additional = JSON.parse(readFileSync(new URL("./observations-2.json", import.meta.url)));
const stops = [...initial, ...additional]
  .map((q) => q.s)
  .concat([666, 737, 2422, 2541, 4682, 5353, 7330])
  .sort((a, b) => a - b);
// The same anchor and model must keep the same full-precision WebGL
// transform across all camera positions, device profiles and seek orders.
const stable = new Map();
for (const mode of ["desktop", "mobile", "wet"]) {
  const mobile = mode === "mobile";
  const camera = new THREE.PerspectiveCamera(
    mobile ? 77 : 51.1,
    mobile ? 410 / 838 : 1440 / 850,
    0.24,
    14500,
  );
  const world = {
    ...data,
    camera,
    mobile,
    scene: new THREE.Scene(),
    texture: () => new THREE.Texture(),
    wetness: { value: mode === "wet" ? 0.8 : 0 },
    sunDirection: new THREE.Vector3(0.98, 0.087, 0.173).normalize(),
  };
  const direct = new THREE.DirectionalLight(), lamp = new THREE.SpotLight();
  lamp.intensity = 0;
  const rocks = await outcrops(world, lamp, direct);
  const contact = rootOcclusion(world);
  const { children } = world.scene;
  const meshes = children.filter((m) => !m.castShadow);
  const casters = children.filter((m) => m.castShadow);
  const lean = landform && baked && !mobile;
  assert.equal(meshes.length, casters.length * (lean ? 3 : mobile || baked ? 2 : 1));
  for (const [kind, caster] of casters.entries()) {
    const source = meshes[kind].geometry;
    // Weld only redundant seams. Check every original triangle corner,
    // including the Blender occlusion bake and intentional hard edges.
    const original = sourceGeometry.get("Rock" + kind);
    // The offline library arrives welded, with an index-only LOD.
    if (baked) assert.equal(source.attributes.position.count, original.attributes.position.count);
    else assert.ok(source.attributes.position.count < original.attributes.position.count);
    assert.equal(source.index.count, original.index.count);
    for (const name of ["position", "normal", "color"]) {
      const a = original.attributes[name], b = source.attributes[name];
      for (let i = 0; i < source.index.count; i++)
        for (let k = 0; k < a.itemSize; k++)
          assert.equal(a.getComponent(original.index.getX(i), k), b.getComponent(source.index.getX(i), k));
    }
    assert.equal(caster.geometry.attributes.position, source.attributes.position);
    if (mobile || lean) assert.ok(caster.geometry.index.count < source.index.count / 2);
    else assert.equal(caster.geometry, source);
  }
  const project = new THREE.Matrix4(),
    view = new THREE.Frustum(),
    sphere = new THREE.Sphere();
  const matrix = new THREE.Matrix4();
  const fissured = meshes[2].geometry.boundingBox.getSize(new THREE.Vector3());
  const scale = new THREE.Vector3();
  const keys = (kind, a, i) => [kind, a[i + 12], a[i + 14]].join("/");
  let tests = 0,
    shadows = 0,
    reflections = 0;
  function draw(s, turn = 0) {
    const p = world.sample(s),
      a = world.sample(s - 2),
      b = world.sample(s + 10);
    camera.position.set(p.x - p.dz * 1.52, p.y + 1.52, p.z + p.dx * 1.52);
    const yaw = Math.atan2(b.x - a.x, a.z - b.z) + turn;
    const pitch = (0.8 * (b.y - a.y)) / Math.hypot(b.x - a.x, b.z - a.z) + 0.065;
    camera.lookAt(
      camera.position.x + Math.sin(yaw),
      camera.position.y + pitch,
      camera.position.z - Math.cos(yaw),
    );
    camera.updateMatrixWorld();
    contact.reset(camera.position.x, camera.position.z);
    rocks.update(s);
  }
  function check(s, turn) {
    draw(s, turn);
    const visible = new Map(),
      cast = new Set();
    view.setFromProjectionMatrix(
      project.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse),
    );
    for (const [batch, mesh] of meshes.entries()) {
      const kind = batch % casters.length;
      const caster = casters[kind];
      assert.equal(caster.count, 0);
      caster.onBeforeShadow();
      for (let j = 0; j < caster.count; j++)
        cast.add(keys(kind, caster.instanceMatrix.array, j * 16));
      caster.onAfterShadow();
      assert.equal(caster.count, 0);
      const attr = mesh.geometry.attributes.retention;
      if (batch === kind) assert.equal(mesh.geometry.index.count, (baked ? 700 : 760) * 3);
      else {
        assert(mesh.geometry.index.count < 760 * 3);
        for (const attribute of ["position", "normal", "color"])
          assert.equal(mesh.geometry.attributes[attribute], meshes[kind].geometry.attributes[attribute]);
      }
      for (let j = 0; j < mesh.count; j++) {
        const key = keys(kind, mesh.instanceMatrix.array, j * 16);
        const alpha = attr.getY(j);
        mesh.getMatrixAt(j, matrix);
        if (stable.has(key))
          assert(matrix.equals(stable.get(key)), "Block moved or resized at " + s);
        else {
          stable.set(key, matrix.clone());
          if (kind === 2) {
            // Measure the fissured mesh after scaling. On the snowy bank
            // above 5353 m it used to stretch to over five times its height.
            scale.setFromMatrixScale(matrix);
            assert(fissured.x * scale.x <= 2.601 * fissured.y * scale.y, "Overstretched bedding at " + s);
          }
        }
        const d = Math.hypot(
          matrix.elements[12] - camera.position.x,
          matrix.elements[13] - camera.position.y,
          matrix.elements[14] - camera.position.z,
        );
        assert(alpha >= 0 && alpha <= 1);
        if (d < 60) assert.equal(alpha, 1, "In-range cliff faded at " + s);
        sphere.copy(mesh.geometry.boundingSphere).applyMatrix4(matrix);
        if (!view.intersectsSphere(sphere)) reflections++;
        if (d < 83) {
          assert(cast.has(key), "Missing local shadow at " + s);
          shadows++;
        }
        assert(!visible.has(key), "Two detail levels drawn together at " + s);
        if (batch >= 2 * casters.length) assert(d > sphere.radius * 4, "Very close rock simplified");
        else if (batch !== kind)
          assert(d > sphere.radius * 37.99 * camera.projectionMatrix.elements[5], "Close rock simplified");
        visible.set(key, alpha);
        tests++;
      }
    }
    return { visible, frustum: view.clone() };
  }
  function continuous(from, to, change, s) {
    for (const [key, alpha] of from.visible) {
      if (to.visible.has(key)) {
        assert(Math.abs(to.visible.get(key) - alpha) <= change, "Opacity jumped at " + s);
      } else if (alpha > change) {
        const mesh = meshes[Number(key.split("/")[0])];
        sphere.copy(mesh.geometry.boundingSphere).applyMatrix4(stable.get(key));
        assert(
          !to.frustum.intersectsSphere(sphere),
          "Visible rock appeared or disappeared at " + s,
        );
      }
    }
  }
  for (const s of stops) {
    const original = check(s, 0);
    const turned = check(s, 0.25);
    const moved = check(s + 0.1, 0);
    continuous(original, turned, 0, s);
    continuous(turned, original, 0, s);
    continuous(original, moved, 0.025, s);
    continuous(moved, original, 0.025, s);
  }
  // Check both sides of the actual half-metre terrain triangles at the
  // edges of the three boulder groups. No flake should hover or cover the road.
  for (const [s, turn] of [[2422, -.64], [2541, .72], [4683, .72]]) {
    draw(s, turn);
    let fragments = 0;
    for (const mesh of meshes) {
      const pos = mesh.geometry.attributes.position;
      const vertex = new THREE.Vector3();
      for (let i = 0; i < mesh.count; i++) {
        mesh.getMatrixAt(i, matrix);
        const m = matrix.elements;
        if (m[5] > .2) continue;
        const hit = world.nearest(m[12], m[14]);
        if (!hit || hit.distance > 6 || hit.s < s || hit.s > s + 10) continue;
        let low = Infinity, high = -Infinity;
        for (let j = 0; j < pos.count; j++) {
          const { x, y, z } = vertex.fromBufferAttribute(pos, j).applyMatrix4(matrix);
          const gap = y - ground(x, z);
          low = Math.min(low, gap);
          high = Math.max(high, gap);
          assert(world.nearest(x, z).distance > 4.4, "Loose granite on road at " + s);
        }
        assert(low < 0 && high > .02, "Loose granite above or under ground at " + hit.s);
        fragments++;
      }
    }
    assert(fragments, "Missing talus at " + s);
  }
  draw(705);
  const versions = () => children.map(mesh => mesh.instanceMatrix.version)
    .concat(meshes.map(mesh => mesh.geometry.attributes.retention.version));
  const before = versions();
  draw(705);
  assert.deepEqual(versions(), before, "Repeat views must reuse transforms and surface coverage");
  {
    // Aim the beam along a known view of the 4% bend. Its caster prefix
    // should survive both moonrise and a seek with the camera turned away.
    const bend = check(593, 0);
    lamp.shadow.getFrustum().copy(bend.frustum);
    lamp.intensity = 1;
    function prefix(shadow) {
      const ids = new Set();
      for (const [kind, caster] of casters.entries()) {
        caster.onBeforeShadow(null, null, camera, shadow.camera);
        for (let i = 0; i < caster.count; i++) ids.add(keys(kind, caster.instanceMatrix.array, 16 * i));
        caster.onAfterShadow();
      }
      return ids;
    }
    direct.shadow.autoUpdate = false;
    draw(593);
    const beam = prefix(lamp.shadow);
    assert(beam.size > 0);
    for (const id of beam) assert(bend.visible.has(id), "Rock outside the beam drew into the depth map");
    direct.shadow.autoUpdate = true;
    draw(593, Math.PI);
    assert.deepEqual(prefix(lamp.shadow), beam);
    const both = prefix(direct.shadow);
    assert(both.size > beam.size);
    for (const id of beam) assert(both.has(id));
  }
  assert(tests && shadows);
  if (mode === "wet") assert(reflections > 0, "Offscreen reflectors were omitted");
  console.log(
    mode,
    tests,
    "rock placements checked,",
    shadows,
    "near shadow checks,",
    reflections,
    "reflection-only checks",
  );
  rocks.dispose();
}
