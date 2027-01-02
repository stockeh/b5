// The fused CPU paths must produce what the earlier paths produce.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as THREE from "three";
import { root, source } from "../test-source.mjs";

const { setFuse, fuse } = await source("r5/profile-switch");
const { rootOcclusion } = await source("forest-shadows");
assert.ok(fuse("stamps"));
const both = (name, make) => { setFuse(name, false); const a = make(); setFuse(name, true); return [a, make()]; };
let seed = 7;
const rand = () => (seed = Math.imul(seed, 1664525) + 1013904223 >>> 0) / 4294967296;

// Contact stamps.
{
  const camera = new THREE.PerspectiveCamera();
  const [a, b] = both("stamps", () => rootOcclusion({ mobile: false, camera, height: (x, z) => 1800 + .4 * x + 3 * Math.sin(z * .1) }));
  const items = Array.from({ length: 300 }, () => [-3000 + rand() * 200, 4000 + rand() * 200, .2 + rand() * 5, .5 + rand() * .5, rand() < .2]);
  for (const [x, z, r] of items) if (r < .5) { a.post(x, z, r); b.post(x, z, r); }
  let worst = 0, lit = 0;
  for (let f = 0; f < 40; f++) {
    const x = -2930 + f * 1.3, z = 4090 + f * .4;
    assert.ok(a.reset(x, z) && b.reset(x, z));
    for (const [i, j, r, s, g] of items) { const k = g ? s * (1 - f / 80) : s; a.stamp(i, j, r, k); b.stamp(i, j, r, k); }
    const p = a.texture.image.data, q = b.texture.image.data;
    for (let i = 0; i < p.length; i++) { if (p[i]) lit++; worst = Math.max(worst, Math.abs(p[i] - q[i])); }
  }
  assert.ok(lit > 10000 && worst <= 1, `Replayed stamps match (worst ${worst})`);
}

globalThis.fetch = async (path) => new Response(readFileSync(new URL(String(path).slice(1), root)));
const { survey } = await source("survey");
const map = await survey(new AbortController().signal);

// Verge selection.
{
  const { verge } = await source("verge");
  const build = async (on) => {
    setFuse("verge", on);
    const scene = new THREE.Scene(), eye = new THREE.PerspectiveCamera(60, 16 / 9, .24, 14500);
    const world = { ...map, camera: eye, scene, mobile: false, texture: () => new THREE.Texture(), sunDirection: new THREE.Vector3(.8, .5, .5) };
    const layer = await verge(world, 4);
    setFuse("verge", true);
    return { scene, eye, layer, roots: rootOcclusion(world) };
  };
  const sides = [await build(false), await build(true)];
  const back = new THREE.PerspectiveCamera(60, 16 / 9, .24, 14500), frustum = new THREE.Frustum();
  const rear = { views: [{ camera: back, frustum }], intersectsSphere: (s) => frustum.intersectsSphere(s) };
  let drawn = 0;
  const time = [0, 0];
  for (const [from, mirrors] of [[395, false], [11268, false], [1600, true]]) {
    for (let f = 0; f < 60; f++) {
      const s = from + f * .3, p = map.sample(s - 8), aim = map.sample(s + 5);
      back.position.set(p.x, p.y + 2.4, p.z); back.lookAt(2 * p.x - aim.x, p.y + 2, 2 * p.z - aim.z); back.updateMatrixWorld();
      frustum.setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(back.projectionMatrix, back.matrixWorldInverse));
      sides.forEach((side, i) => {
        side.eye.position.set(p.x, p.y + 2.4, p.z); side.eye.lookAt(aim.x, aim.y + .9, aim.z); side.eye.updateMatrixWorld();
        side.roots.reset(p.x, p.z, mirrors ? rear : undefined);
        const t = performance.now();
        side.layer.update(s, mirrors ? rear : undefined, f === 0);
        if (f > 5) time[i] += performance.now() - t;
      });
      sides[0].scene.children.forEach((m, i) => {
        const n = sides[1].scene.children[i];
        assert.equal(n.count, m.count, m.name);
        drawn += m.count;
        if (f % 10) return;
        assert.deepEqual(n.instanceMatrix.array.subarray(0, m.count * 16), m.instanceMatrix.array.subarray(0, m.count * 16), m.name);
        assert.deepEqual(n.geometry.attributes.vergeCover.array.subarray(0, m.count), m.geometry.attributes.vergeCover.array.subarray(0, m.count), m.name);
      });
      if (f % 10 === 0) assert.ok(Buffer.from(sides[0].roots.texture.image.data.buffer).equals(Buffer.from(sides[1].roots.texture.image.data.buffer)), "Verge contact map");
    }
  }
  assert.ok(drawn > 10000);
  console.log(`verge selection ${(time[0] / 162).toFixed(2)} -> ${(time[1] / 162).toFixed(2)} ms`);
  for (const side of sides) side.layer.dispose();
}

// Sky table pacing.
{
  const { pacedSky, SKY_HOLD } = await source("r5/profile-sky");
  let n = 0; const last = new THREE.Vector3();
  const update = pacedSky((s) => { n++; last.copy(s); }, true);
  const sun = new THREE.Vector3(), at = (a) => sun.set(Math.cos(a), Math.sin(a), 0);
  update(at(.5)); assert.equal(n, 1);
  for (let f = 1; f <= 600; f++) { update(at(.5 + f * 2.4e-6)); assert.ok(sun.distanceTo(last) <= SKY_HOLD); }
  assert.ok(n > 10 && n < 40, `Sky rebuilt ${n} times`);
  update(at(.5 + 600 * 2.4e-6 + 1e-6)); update(sun); assert.ok(last.equals(sun), "A repeated sun is exact");
  update(at(.9)); assert.ok(last.equals(sun), "Jumps are exact");
}

// Shadow grouping keeps every caster and restores the order.
{
  const { groupShadowCasters } = await source("r5/profile-shadows");
  const scene = new THREE.Scene(), mats = [new THREE.MeshDepthMaterial(), new THREE.MeshDepthMaterial()];
  scene.add(new THREE.Group());
  for (let i = 0; i < 8; i++) { const m = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial()); m.castShadow = true; m.customDepthMaterial = mats[i % 2]; scene.add(m); }
  const order = scene.children.slice(); let seen;
  const renderer = { shadowMap: { enabled: true, autoUpdate: false, needsUpdate: true, render(_l, root) { seen = root.children.slice(); } } };
  const layer = groupShadowCasters({ renderer, scene }, true);
  renderer.shadowMap.render([{}], scene, null);
  assert.deepEqual(scene.children.map((o) => o.id), order.map((o) => o.id));
  assert.equal(new Set(seen).size, order.length);
  assert.equal(seen.slice(2).filter((o, i) => o.customDepthMaterial !== seen[i + 1].customDepthMaterial).length, 1);
  layer.dispose();
}

// Terrain bands never drop a visible vertex.
{
  const { terrainBands } = await source("r5/profile-terrain");
  const radius = 48, width = 2 * radius + 3, stride = 19, step = 1;
  const vertices = new Float32Array(width * width * stride), rows = new Uint16Array(width), cols = new Uint16Array(width);
  for (let i = 0; i < width; i++) { rows[i] = i * width; cols[i] = i; }
  const cuts = [1, 25, 49, 73, 97], patches = [], idx = [];
  for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) {
    for (let r = cuts[j]; r < cuts[j + 1]; r++) for (let c = cuts[i]; c < cuts[i + 1]; c++) { const t = r * width + c, b = t + width; idx.push(t, b, t + 1, t + 1, b, b + 1); }
    patches.push({ i0: cuts[i], i1: cuts[i + 1], j0: cuts[j], j1: cuts[j + 1], end: idx.length });
  }
  const geometry = new THREE.BufferGeometry(); geometry.setIndex(new THREE.BufferAttribute(new Uint16Array(idx), 1));
  const mesh = new THREE.Mesh(geometry);
  let drawn = [];
  const proto = { drawElements(_m, n, _t, o) { drawn.push([o / 2, n]); } }, gl = Object.create(proto);
  const camera = new THREE.PerspectiveCamera(50, 1.6, .24, 5000);
  const bands = terrainBands({ renderer: { getContext: () => gl }, camera, wetness: { value: 0 } }, mesh, patches, vertices, stride, rows, cols, step, radius, true);
  let kept = 0, all = 0;
  for (let f = 0; f < 12; f++) {
    const ox = 100 + f * 3, oz = -50 + f;
    for (let r = 0; r < width; r++) for (let c = 0; c < width; c++) {
      const x = ox + c - radius - 1, z = oz + r - radius - 1, v = (r * width + c) * stride;
      vertices[v] = x; vertices[v + 1] = 8 * Math.sin(x * .1) + 5 * Math.cos(z * .13); vertices[v + 2] = z;
    }
    bands.moved(ox, oz);
    camera.position.set(ox, 12, oz); camera.lookAt(ox + Math.cos(f), 10, oz + Math.sin(f)); camera.updateMatrixWorld();
    drawn = [];
    mesh.onBeforeRender(null, null, camera, geometry);
    const { start, count } = geometry.drawRange;
    gl.drawElements(4, Math.min(count, idx.length - start), 0, start * 2);
    mesh.onAfterRender(null, null, camera, geometry);
    assert.equal(geometry.drawRange.count, Infinity); assert.equal(geometry.drawRange.start, 0);
    assert.ok(!Object.hasOwn(gl, "drawElements"));
    const on = new Uint8Array(width * width);
    for (const [s, n] of drawn) { kept += n; for (let i = s; i < s + n; i++) on[idx[i]] = 1; }
    all += idx.length;
    const fr = new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    const p = new THREE.Vector3();
    for (const i of idx) if (!on[i]) assert.ok(!fr.containsPoint(p.fromArray(vertices, i * stride)), "Visible terrain vertex dropped");
  }
  assert.ok(kept < all * .7, "Terrain bands cull");

}

// A ring that slid or jumped into place keeps every band that a ring
// built fresh at the same spot keeps.
{
  const { terrainBands } = await source("r5/profile-terrain");
  const radius = 48, width = 2 * radius + 3, stride = 19;
  const vertices = new Float32Array(width * width * stride), rows = new Uint16Array(width), cols = new Uint16Array(width);
  for (let i = 0; i < width; i++) { rows[i] = i * width; cols[i] = i; }
  const patches = [], idx = [];
  for (let i = 1; i < 97; i += 8) {
    for (let r = 1; r < 97; r++) for (let c = i; c < i + 8; c++) { const t = r * width + c, b = t + width; idx.push(t, b, t + 1, t + 1, b, b + 1); }
    patches.push({ i0: i, i1: i + 8, j0: 1, j1: 97, end: idx.length });
  }
  const camera = new THREE.PerspectiveCamera(20, 8, .24, 5000);
  const build = () => {
    const geometry = new THREE.BufferGeometry(); geometry.setIndex(new THREE.BufferAttribute(new Uint16Array(idx), 1));
    const mesh = new THREE.Mesh(geometry), on = new Uint8Array(idx.length / 6);
    const gl = Object.create({ drawElements(_m, n, _t, o) { on.fill(1, o / 12, (o / 2 + n) / 6); } });
    const bands = terrainBands({ renderer: { getContext: () => gl }, camera, wetness: { value: 0 } }, mesh, patches, vertices, stride, rows, cols, 1, radius, true);
    return { bands, draw() {
      on.fill(0);
      mesh.onBeforeRender(null, null, camera, geometry);
      gl.drawElements(4, Math.min(geometry.drawRange.count, idx.length - geometry.drawRange.start), 0, geometry.drawRange.start * 2);
      mesh.onAfterRender(null, null, camera, geometry);
      return on;
    } };
  };
  const hash = (x, z) => { let h = Math.imul(x, 0x27d4eb2d) ^ Math.imul(z, 0x165667b1); h = Math.imul(h ^ h >>> 15, 0x85ebca6b); return (h ^ h >>> 13) >>> 0; };
  const moved = build();
  let ox = -40, oz = 300, culled = 0;
  const legs = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1]];
  for (let f = 0; f < 144; f++) {
    const [dx, dz] = legs[Math.floor(f / 24)];
    if (f % 24 === 23) { ox += 23; oz -= 31; } else { ox += dx; oz += dz; }
    for (let r = 1; r <= 97; r++) for (let c = 1; c <= 97; c++) {
      const x = ox + c - radius - 1, z = oz + r - radius - 1, v = (r * width + c) * stride, h = hash(x, z);
      vertices[v] = x; vertices[v + 1] = h % 700 === 0 ? 400 : 0; vertices[v + 2] = z;
    }
    moved.bands.moved(ox, oz);
    if (f % 2) continue;
    const fresh = build(); fresh.bands.moved(ox, oz);
    for (let d = 0; d < 8; d++) {
      const a = d * Math.PI / 2, y = d < 4 ? 300 : 390;
      camera.position.set(ox - 60 * Math.cos(a), y, oz - 60 * Math.sin(a)); camera.lookAt(ox, y, oz); camera.updateMatrixWorld();
      const got = moved.draw(), want = fresh.draw();
      for (let i = 0; i < want.length; i++) { if (want[i] && !got[i]) assert.fail("Moved terrain ring dropped a band"); if (!want[i]) culled++; }
    }
  }
  assert.ok(culled > 100000);
}

// Copied terrain index rows match the ones filled quad by quad.
{
  const { indexRows } = await source("r5/profile-indices");
  const pitch = 104, column = (n) => (n & ~7) * 8 + (n & 7), row = (n) => (n & ~7) * pitch + (n & 7) * 8;
  const patches = [{ i0: 1, i1: 25, j0: 1, j1: 25, end: 0 }, { i0: 25, i1: 73, j0: 49, j1: 97, end: 0 }, { i0: 73, i1: 97, j0: 1, j1: 97, end: 0 }];
  const size = patches.reduce((n, p) => n + 6 * (p.i1 - p.i0) * (p.j1 - p.j0), 0), got = new Uint16Array(size);
  assert.equal(indexRows(true, got, patches, pitch, column, row), null);
  const refill = indexRows(false, got, patches, pitch, column, row);
  for (let f = 0; f < 30; f++) {
    const x0 = (f * 37) % pitch, z0 = (f * 53) % pitch, want = [], ends = [];
    patches.push(patches.shift());
    for (const p of patches) {
      for (let j = p.j0; j < p.j1; j++) for (let i = p.i0; i < p.i1; i++) {
        const t = row((z0 + j) % pitch), b = row((z0 + j + 1) % pitch), l = column((x0 + i) % pitch), r = column((x0 + i + 1) % pitch);
        want.push(t + l, b + l, t + r, t + r, b + l, b + r);
      }
      ends.push(want.length);
    }
    refill(x0, z0);
    assert.deepEqual(got, Uint16Array.from(want));
    assert.deepEqual(patches.map((p) => p.end), ends);
  }
}

console.log("profile checks passed");
