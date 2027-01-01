// Run with Node 26. Exercise the real terrain mesh and survey without a GPU.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { root, source } from "./test-source.mjs";
import * as THREE from "three";

const { survey } = await source("survey");
const { readElevation } = await source("height-codec");
const { terrain } = await source("terrain");
const { roadBank } = await source("road-bank");
const { triangulatedHeight } = await source("terrain-grade");
const { meters } = await source("course");

globalThis.fetch = async (path) => new Response(readFileSync(new URL(path.slice(1), root)));
const signal = new AbortController().signal;
const data = await survey(signal);
const { readBoulder } = await source("boulder");
const basin = await readBoulder(signal);
// Compare streaming decode to the single-chunk fallback. The first grid
// crosses both row and byte-plane boundaries inside a native gzip chunk.
const { width, height } = data.grids[0];
const grid = "/flagstaff/elevation.dem";
const native = globalThis.DecompressionStream;
try {
  globalThis.DecompressionStream = undefined;
  assert.deepEqual(await readElevation(grid, width, height, signal), data.grids[0].data);
  assert.deepEqual(await readBoulder(signal), basin);
} finally {
  globalThis.DecompressionStream = native;
}
await assert.rejects(readElevation(grid, width, height, AbortSignal.abort()), { name: "AbortError" });
await assert.rejects(readElevation(grid, width + 0.5, height, signal), /Invalid elevation dimensions/);
await assert.rejects(readElevation(grid, 1, 1, signal), /Excess elevation data/);
await assert.rejects(readElevation(grid, width, height + 1, signal), /Incomplete elevation data/);
const { canopyData, eachCrown, rootOcclusion } = await source("forest-shadows");
const { plainsProfile } = await source("atmosphere");
const summits = [[-154.5,3290.5,2215], [-65.5,3350.5,2163], [-41.5,3609.5,2206.5]];
for (const [x,z,y] of summits) {
  assert(Math.abs(data.height(x,z)-y) < 3, "Flatiron tip lost in the regional DEM");
}
const clearings = [
  ...summits.map(([x,z]) => [x,z,50]),
  [-114,3215,32], [-33,3141,28], [5,3332,28], [47,3410,24], [77,3611,40],
];
function checkCrown(x, z, height, diameter) {
  if (x < -230 || x > 160 || z < 3060 || z > 3700) return;
  for (const [cx,cz,r] of clearings) {
    assert(Math.hypot(x-cx,z-cz) > r + diameter/2, `Crown overlaps sandstone at ${x}, ${z}`);
  }
}
const inventory = {
  signal,
  request(path, options) {
    assert.equal(path, "/flagstaff/forest/trees.bin");
    assert.equal(options.signal, signal);
    return fetch(path);
  },
};
const trees = canopyData(inventory);
assert.equal(canopyData(inventory), trees, "Forest and terrain must share the in-flight tree request");
eachCrown(await trees, checkCrown);
// A zero-height tree must never enter the height-dependent shadow loop.
eachCrown(new DataView(new ArrayBuffer(6)), (_x, _z, h) => assert(h > 0));
const { crowns, roofs } = basin;
for (let i = 0; i < crowns.byteLength; i += 6) {
  checkCrown(crowns.getInt16(i,true)/4, crowns.getInt16(i+2,true)/4,
    crowns.getUint8(i+4)/4, (crowns.getUint8(i+5) & 127)/4);
}
function landmark(x, z, height, tone) {
  for (let i = 0; i < roofs.byteLength; i += 9) {
    if (Math.hypot(roofs.getInt16(i,true)/4-x, roofs.getInt16(i+2,true)/4-z) < 5 &&
        Math.abs(roofs.getUint8(i+6)/4-height) < 2 && roofs.getUint8(i+8) === tone) return true;
  }
  return false;
}
assert(landmark(1087,2458,18,5), "Chautauqua Auditorium");
assert(landmark(2312,1233,50,3), "Tall east campus stand");
const profile = plainsProfile(data);
const east = profile.image.data.slice(512*4,512*4+3);
assert(east.every(y => y > 45 && y < 180), "Check the eastern plains elevation bands");
profile.dispose();
console.log(roofs.byteLength/9,"Boulder roofs,",crowns.byteLength/6,"distant crowns, three clear summits");
const stations = [
  ...(await (await fetch("/flagstaff/stations.json")).json()),
  ...JSON.parse(readFileSync(new URL("./observations-2.json", import.meta.url), "utf8")),
].sort((a, b) => a.seconds - b.seconds);

// Compare the accelerated query to every segment, including hairpins,
// shared endpoints, shoulder offsets, cell corners and the 25 m cutoff.
let queries = 0;
function checkNearest(x, z) {
  let expected = null,
    best = 25 ** 2;
  for (let i = 0; i + 1 < data.route.length; i++) {
    const a = data.route[i],
      b = data.route[i + 1];
    const dx = b.x - a.x,
      dz = b.z - a.z;
    const px = x - a.x,
      pz = z - a.z;
    const t = THREE.MathUtils.clamp((px * dx + pz * dz) / (dx * dx + dz * dz), 0, 1);
    const d = (px - dx * t) ** 2 + (pz - dz * t) ** 2;
    if (d >= best) continue;
    best = d;
    const distance = Math.sqrt(best);
    expected = {
      distance,
      lateral: pz * dx - px * dz < 0 ? -distance : distance,
      y: a.y + t * (b.y - a.y),
      s: a.s + t * (b.s - a.s),
    };
  }
  assert.deepEqual(data.nearest(x, z), expected);
  queries++;
}
for (const { s } of stations) {
  const p = data.sample(s);
  for (const d of [0, 3.22, 4.4, 14, 24.99999, 25, 25.00001, 36]) {
    for (const sign of [-1, 1]) checkNearest(p.x - sign * d * p.dz, p.z + sign * d * p.dx);
  }
  for (const dx of [-16, 0, 16])
    for (const dz of [-16, 0, 16]) {
      checkNearest(8 * Math.round(p.x / 8) + dx, 8 * Math.round(p.z / 8) + dz);
    }
}
for (let i = 0; i < data.route.length; i += 19) checkNearest(data.route[i].x, data.route[i].z);
console.log(queries, "road projections match an exhaustive segment search");

// The first uphill bank used to form a steep lip parallel to the left
// stripe. Check the actual half-metre triangles through the turn at 0.24%.
const ground = triangulatedHeight(data);
const bend = meters(.24);
let steepest = 0, largestChange = 0;
for (let s = bend; s < bend + 30; s++) {
  const p = data.sample(s);
  const left = d => ground(p.x + d * p.dz, p.z - d * p.dx);
  assert(left(9.5) - left(4.5) > 2, "Preserve the hillside above the shoulder");
  let slope = 2 * (left(4.5) - left(4));
  for (let d = 4.5; d < 9.5; d += .5) {
    const next = 2 * (left(d + .5) - left(d));
    steepest = Math.max(steepest, next);
    largestChange = Math.max(largestChange, Math.abs(next - slope));
    slope = next;
  }
}
console.log("Uphill shoulder at 0.24%", { steepest, largestChange });
assert(steepest < .9 && largestChange < .4, "Abrupt transition from gravel to the uphill bank");

// Bin the test points so each triangle only needs to check its own footprint.
const cell = (x) => Math.floor(x / 4);
const key = (i, j) => i + 65536 * j;
const a = new THREE.Vector3(),
  b = a.clone(),
  c = a.clone(),
  hit = a.clone();
const ray = new THREE.Ray(a.clone(), new THREE.Vector3(0, -1, 0));
// Evaluate the vertex shader's inter-level transition. The geometry holds
// both endpoints of each morph so it can follow fractional camera movement.
function projectedPositions(geometry, eye) {
  const { position, parentCell } = geometry.attributes;
  const p = new THREE.BufferAttribute(new Float32Array(position.count * 3), 3);
  const radius = geometry.userData.transitionRadius;
  for (let i = 0; i < p.count; i++) {
    const scale = parentCell.getW(i);
    p.setXYZ(i, position.getX(i), position.getY(i), position.getZ(i));
    if (!scale) continue;
    const dx = Math.abs(p.getX(i) - eye.x),
      dz = Math.abs(p.getZ(i) - eye.z);
    const weight = THREE.MathUtils.smoothstep(Math.max(dx, dz) * scale, radius * 0.67, radius - 1);
    for (let k = 0; k < 3; k++) {
      const a = position.getComponent(i, k),
        b = parentCell.getComponent(i, k);
      p.array[i * 3 + k] = a + weight * (b - a);
    }
  }
  return p;
}

function checkTriangles(geometry, bins, eye) {
  const p = projectedPositions(geometry, eye);
  const indices = geometry.index.array;
  for (let k = 0; k < indices.length; k += 3) {
    a.fromBufferAttribute(p, indices[k]);
    b.fromBufferAttribute(p, indices[k + 1]);
    c.fromBufferAttribute(p, indices[k + 2]);
    const area = (b.x - a.x) * (c.z - a.z) - (c.x - a.x) * (b.z - a.z);
    if (area === 0) continue; // Collapsed seam vertex.
    assert(area < 0, "Inverted terrain triangle");
    const right = cell(Math.max(a.x, b.x, c.x)),
      bottom = cell(Math.max(a.z, b.z, c.z));
    for (let i = cell(Math.min(a.x, b.x, c.x)); i <= right; i++) {
      for (let j = cell(Math.min(a.z, b.z, c.z)); j <= bottom; j++) {
        const points = bins.get(key(i, j));
        if (!points) continue;
        for (const q of points) {
          ray.origin.set(q.x, 3000, q.z);
          if (ray.intersectTriangle(a, b, c, true, hit)) q.ground = Math.max(q.ground, hit.y);
        }
      }
    }
  }
}

for (const mobile of [false, true]) {
  let uploaded;
  const world = {
    ...data,
    mobile,
    camera: new THREE.PerspectiveCamera(),
    scene: new THREE.Scene(),
    sunDirection: new THREE.Vector3(0.8, 0.5, 0.5),
    photo: () => new THREE.Texture(),
    texture: () => new THREE.Texture(),
    renderer: mobile ? {
      initTexture(texture) {
        assert.equal(texture.image.data.byteLength, texture.image.width * texture.image.height * 4);
        uploaded = texture;
      },
    } : undefined,
  };
  const vehicle = new THREE.Group();
  const layer = await terrain(world, vehicle, basin.exposure);
  if (mobile) assert.equal(uploaded.image.data, null, "Release the relief atlas after upload");
  const slabs = world.scene.getObjectByName("First, Second and Third Flatirons").geometry;
  const xyz = slabs.attributes.position;
  assert.equal(slabs.index.array.at(-1), xyz.count - 1, "Fit every slab vertex in the index buffer");
  for (const [x,z,y] of summits) {
    let peak = -Infinity;
    for (let i = 0; i < xyz.count; ++i) {
      if (Math.abs(xyz.getX(i)-x) <= 12 && Math.abs(xyz.getZ(i)-z) <= 12)
        peak = Math.max(peak,xyz.getY(i));
    }
    assert(Math.abs(peak-y) < 8, `Lost silhouette at ${x}, ${z}, mobile ${mobile}`);
  }
  let clearance = Infinity,
    count = 0;
  for (const { s } of stations) {
    const p = world.sample(s);
    const lane = 1.52 - 0.51 * (1 - THREE.MathUtils.smoothstep(s, 120, 197));
    world.camera.position.set(p.x - p.dz * lane, p.y + 1.52, p.z + p.dx * lane);
    vehicle.matrixWorld.setPosition(world.camera.position);
    layer.update(s);
    const bins = new Map();
    for (let t = s; t <= Math.min(s + 80, world.length); t++) {
      const pt = world.sample(t);
      for (const d of [-3.22, 0, 3.22]) {
        const x = pt.x - pt.dz * d,
          z = pt.z + pt.dx * d;
        const y = pt.y + d * roadBank(world, t) - 0.018 * Math.abs(d);
        const id = key(cell(x), cell(z));
        if (!bins.has(id)) bins.set(id, []);
        bins.get(id).push({ x, y, z, t, d, ground: -Infinity });
      }
    }
    // The first four rings cover at least 128 m from the camera.
    for (const mesh of world.scene.children.slice(0, 4))
      checkTriangles(mesh.geometry, bins, world.camera.position);
    for (const points of bins.values())
      for (const q of points) {
        assert(
          Number.isFinite(q.ground) && q.y > q.ground,
          `Road cut failure at ${q.t} m, lateral ${q.d}, camera ${s}, mobile ${mobile}`,
        );
        clearance = Math.min(clearance, q.y - q.ground);
        count++;
      }
  }
  console.log(
    `${mobile ? "Mobile" : "Desktop"} — ${stations.length} stations, ${count} probes, minimum clearance ${Math.floor(1000 * clearance)} mm`,
  );
  // Cross multiple lattice boundaries in the same 0.4 mm camera movement.
  // Each surveyed vertex that stays in view must keep its original slot.
  let maxJump = 0;
  for (const { s } of stations.filter((_, i) => i % 5 === 0)) {
    const point = world.sample(s);
    const eye = world.camera.position;
    const rings = world.scene.children.slice(0, 5);
    for (const axis of ["x", "z"]) {
      eye.copy(point);
      eye[axis] = Math.round(point[axis] / 8) * 8 - 0.0002;
      vehicle.matrixWorld.setPosition(eye);
      layer.update(s);
      const before = rings.map(({ geometry }) => ({
        positions: projectedPositions(geometry, eye),
        active: new Set(geometry.index.array),
      }));
      eye[axis] += 0.0004;
      vehicle.matrixWorld.setPosition(eye);
      layer.update(s);
      for (let i = 0; i < rings.length; i++) {
        const { geometry } = rings[i];
        const after = projectedPositions(geometry, eye);
        const previous = before[i];
        let checked = 0;
        for (const n of new Set(geometry.index.array)) {
          if (!previous.active.has(n)) continue;
          checked++;
          const jump = Math.abs(after.getY(n) - previous.positions.getY(n));
          maxJump = Math.max(jump, maxJump);
        }
        assert(checked > 0.9 * previous.active.size, "Retain rolling grid vertices");
      }
    }
  }
  console.log(`Largest height change crossing a grid boundary: ${(1000 * maxJump).toFixed(2)} mm`);
  assert(maxJump < 0.001, "Discontinuous terrain while moving");
  if (!mobile) {
    // Watch fixed survey points at the feet of the outcrops past the
    // pedestrian crossing. Check the same bank across the moving rings,
    // not just the instant when the grid recentres.
    const bins = new Map();
    for (let t = 3640; t <= 3700; t += 2) {
      const p = world.sample(t);
      for (const d of [5, 5.3, 5.7, 6, 7, 8]) {
        const x = p.x + p.dz * d, z = p.z - p.dx * d;
        const id = key(cell(x), cell(z));
        if (!bins.has(id)) bins.set(id, []);
        bins.get(id).push({ x, z, t, min: Infinity, max: -Infinity, ground: -Infinity });
      }
    }
    let shift = 0;
    for (let s = 3590; s <= 3700; s += 2) {
      const p = world.sample(s);
      const anchor = world.camera.position.set(p.x - 1.61 * p.dz, p.y, p.z + 1.61 * p.dx);
      vehicle.matrixWorld.setPosition(anchor);
      layer.update(s);
      for (const mesh of world.scene.children.slice(0, 3)) checkTriangles(mesh.geometry, bins, anchor);
      for (const points of bins.values()) for (const q of points) {
        if (q.t >= s && q.t - s <= 50) {
          assert(Number.isFinite(q.ground));
          q.min = Math.min(q.min, q.ground);
          q.max = Math.max(q.max, q.ground);
          shift = Math.max(shift, q.max - q.min);
        }
        q.ground = -Infinity;
      }
    }
    console.log("Maximum bank shift at 29.55–29.85%", shift);
    assert(shift < .17, "The hillside is overtaking the rocks");
  }
  // Looking back or orbiting a parked car must not resurvey any ring.
  const pivot = world.sample(593);
  vehicle.matrixWorld.setPosition(pivot.x, pivot.y, pivot.z);
  layer.update(593);
  const versions = () => world.scene.children.map(mesh => mesh.geometry.index.version);
  const parked = versions();
  const camera = world.camera;
  const frustum = new THREE.Frustum(), matrix = new THREE.Matrix4();
  const mirror = new THREE.PerspectiveCamera();
  let skipped = 0;
  for (let i = 0; i < 16; i++) {
    const angle = i * Math.PI / 8;
    camera.position.set(pivot.x + 11.5 * Math.cos(angle), pivot.y + 3, pivot.z + 11.5 * Math.sin(angle));
    camera.lookAt(pivot.x, pivot.y, pivot.z);
    camera.fov = i % 2 ? 89 : 58;
    camera.aspect = mobile ? 390 / 844 : 1440 / 850;
    if (i === 5) camera.rotateX(-1.1);
    if (i === 7) camera.rotateZ(.37);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    frustum.setFromProjectionMatrix(matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    layer.update(593);
    assert.deepEqual(versions(), parked);
    // Panning can only trim a tail outside the viewing cone. Test both
    // endpoints of each morph, then verify that every other pass is intact.
    for (const mesh of world.scene.children.slice(0, -1)) {
      const { index, attributes, drawRange } = mesh.geometry;
      mesh.onBeforeRender(null, null, camera);
      const count = Math.min(index.count, drawRange.count);
      assert.equal(count % 3, 0);
      skipped += index.count - count;
      for (let k = count; k < index.count; k++) {
        const n = index.array[k];
        assert(!frustum.containsPoint(a.fromBufferAttribute(attributes.position, n)));
        if (attributes.parentCell.getW(n))
          assert(!frustum.containsPoint(a.fromBufferAttribute(attributes.parentCell, n)));
      }
      mesh.onAfterRender();
      mesh.onBeforeRender(null, null, mirror);
      assert.equal(drawRange.count, Infinity);
      mesh.onAfterRender();
    }
  }
  assert.ok(skipped > 0, "Culled terrain behind the camera");
  const contact = rootOcclusion(world);
  assert.ok(contact.reset(0, 0));
  const revision = contact.texture.version;
  assert.equal(contact.reset(.01, .01), false);
  assert.equal(contact.texture.version, revision, "Reused contact map inside one texel");
  camera.rotateY(.02);
  assert.ok(contact.reset(.01, .01), "Turning exposes new ground");
  assert.ok(contact.reset(1, 0), "Crossed the snapped grid");
  assert.ok(contact.reset(1, 0, { views: [] }), "Mirrors move independently");
  assert.ok(contact.reset(1, 0), "Clear the reflected footprints on exit");
  layer.dispose();
}
