// Exercise the wheel sampler independently of WebGL and vehicle dynamics.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { root, source } from "./test-source.mjs";
import * as THREE from "three";

const { survey } = await source("survey");
const { ground } = await source("ground");
const { road, roadGeometry } = await source("road");
const { looseGravel } = await source("road-gravel");
const { triangulatedHeight } = await source("terrain-grade");
const { createVehicle } = await source("dynamics");
const { session } = await source("session");
const { roadPreview } = await source("preview");
const { start, end } = await source("course");
const { spray } = await source("spray");
const { stepSeconds } = await source("game");

globalThis.fetch = async (path) => new Response(readFileSync(new URL(path.slice(1), root)));
const data = await survey(new AbortController().signal);

// Compare vertical tire support with an exhaustive ray test over the full
// near mesh. Bin test points in 2 m squares to skip distant triangles.
function rayTest(geometry, bins) {
  const position = geometry.attributes.position;
  const index = geometry.index.array;
  const count = Math.min(index.length, geometry.drawRange.count);
  const a = new THREE.Vector3(), b = a.clone(), c = a.clone(), hit = a.clone();
  const ray = new THREE.Ray(a.clone(), new THREE.Vector3(0, -1, 0));
  for (let k = 0; k < count; k += 3) {
    a.fromBufferAttribute(position, index[k]);
    b.fromBufferAttribute(position, index[k + 1]);
    c.fromBufferAttribute(position, index[k + 2]);
    const right = Math.floor(Math.max(a.x, b.x, c.x) / 2);
    const bottom = Math.floor(Math.max(a.z, b.z, c.z) / 2);
    for (let i = Math.floor(Math.min(a.x, b.x, c.x) / 2); i <= right; i++) {
      for (let j = Math.floor(Math.min(a.z, b.z, c.z) / 2); j <= bottom; j++) {
        const points = bins.get(i + j * 65536);
        if (!points) continue;
        for (const q of points) {
          ray.origin.set(q.x, 3000, q.z);
          if (ray.intersectTriangle(a, b, c, true, hit)) q.height = Math.max(q.height, hit.y);
        }
      }
    }
  }
}

for (const mobile of [false, true]) {
  const world = { ...data, wetness: { value: 0 }, mobile };
  const contact = ground(world);
  const terrain = triangulatedHeight(world);
  const { ribbons, junctions } = roadGeometry(world);
  const bins = new Map();
  function at(s, d) {
    const p = world.sample(s);
    const x = p.x - d * p.dz, z = p.z + d * p.dx;
    return contact(x, z);
  }
  function probe(x, z) {
    const key = Math.floor(x / 2) + Math.floor(z / 2) * 65536;
    if (!bins.has(key)) bins.set(key, []);
    bins.get(key).push({ x, z, height: terrain(x, z) });
  }
  for (let s = 0.1; s < world.length; s += 0.791) {
    const p = world.sample(s);
    const d = 4.68 * Math.sin(s * 5.2);
    probe(p.x - p.dz * d, p.z + p.dx * d);
    const edge = Math.sign(d) * (3.56 + 0.18 * Math.cos(s));
    probe(p.x - p.dz * edge, p.z + p.dx * edge);
  }
  for (const { geometry } of junctions.tiles.values()) {
    const p = geometry.attributes.position;
    for (let i = 0; i < p.count; i += 17) probe(p.getX(i) + 0.119, p.getZ(i) + 0.047);
  }
  for (const geometry of ribbons) rayTest(geometry, bins);
  for (const { geometry } of junctions.tiles.values()) rayTest(geometry, bins);
  let count = 0, error = 0;
  for (const points of bins.values()) {
    for (const { x, z, height } of points) {
      const q = contact(x, z);
      assert(Number.isFinite(q.slopeX) && Number.isFinite(q.slopeZ), "Non-finite contact slope");
      error = Math.max(error, Math.abs(height - q.height));
      assert(Math.abs(height - q.height) < 0.001, JSON.stringify({ x, z, height, q, road: world.nearest(x, z) }));
      count++;
    }
  }
  console.log(mobile ? "Mobile" : "Desktop", count, "contacts, maximum error", (error * 1000).toFixed(3), "mm");
  assert.equal(at(2500, 0.8).surface, "asphalt");
  assert.equal(at(2500, -3.9).surface, "gravel");
  const edge = at(2500, 3.55);
  assert(edge.gravel > 0 && edge.gravel < 1, "The tire straddles the chipped lip");
  assert(at(2500, 3.8).height < at(2500, 3.22).height - 0.02, "Pavement drops onto the shoulder");
  assert.equal(at(1738, 3.85).surface, "snow");
  assert(at(1738, 6).snow > 0.5, "Surveyed off-road snow");
  assert(at(7400, 1.61).snow > at(7400, 0.8).snow, "Snow clears in tire tracks");
  assert(at(7400, 1.61).snow > at(7800, 1.61).snow, "Exposed road near Bison Drive");
  assert(at(8180, 0).snow > 0.5, "Snow across the crown at the aspen grove");
  assert.equal(at(11942, 1.61).surface, "gravel");

  // Home can follow the road from any saved station, including a hairpin.
  // Verify right-lane position, steering, rotation and the end-of-road loop.
  const preview = roadPreview(world, contact);
  let steering = 0;
  for (let station = start; station < end - 2; station += 9) {
    preview.begin(station);
    preview.advance(0);
    assert.equal(preview.station, station);
    preview.advance(.08);
    const car = preview.state;
    const nearest = world.nearest(car.x, car.z);
    assert.ok(preview.station > station && Math.abs(nearest.distance - 1.61) < .01);
    assert.ok(car.wheels.every(w => w.spin > 0 && Number.isFinite(w.travel)));
    assert.ok(car.wheels[0].steer * car.yawRate >= 0);
    steering = Math.max(steering, Math.abs(car.wheels[0].steer));
  }
  assert.ok(steering > .05);
  preview.begin(end);
  preview.advance(.05);
  assert.ok(preview.station >= start && preview.station < start + 1);

  // Exercise the same direction selector on both versions of the road.
  const drive = session({ ...world, collisions: { resolve() {} } });
  const { state } = drive;
  const gas = { throttle: 1, brake: 0, steer: 0, handbrake: false };
  if (mobile) {
    // Reproduce Safari's millisecond timestamps through the first long
    // guardrail. Compare screen motion to the actual speed, including
    // frames whose duration isn't a multiple of the fixed physics step.
    const run = session({ ...world, collisions: { resolve: () => 0 } });
    run.place(573);
    const error = [0, 0];
    for (let i = 1; i <= 240; i++) {
      const dt = (Math.round(i * 1000 / 60) - Math.round((i - 1) * 1000 / 60)) / 1000;
      const prev = [run.state, run.renderState].map(({ x, z }) => ({ x, z }));
      run.advance(gas, dt);
      if (i <= 120) continue;
      const speed = Math.hypot(run.state.vx, run.state.vz);
      for (const [j, pose] of [run.state, run.renderState].entries()) {
        const motion = Math.hypot(pose.x - prev[j].x, pose.z - prev[j].z);
        error[j] += (motion / dt - speed) ** 2;
      }
    }
    assert.ok(run.station > 593);
    assert.ok(error[1] < error[0] * .05, "Suppress 240 Hz step jitter without changing speed");
    console.log("RMS speed error through 4% (m/s), physics and display", error.map(e => Math.sqrt(e / 120)));
    run.place(593);
    assert.equal(run.renderState, run.state, "No interpolating across a course seek");
  }

  // The scan supplies the fines. The remaining faceted stones should
  // share vertices and keep their poses through a cache refill.
  {
    const camera = new THREE.PerspectiveCamera();
    const { grid, span, offsets } = roadGeometry(world);
    const gravel = looseGravel({ ...world, camera, texture: () => new THREE.Texture() },
      ribbons.map(geometry => ({ geometry })), grid.rows, span, offsets, 4);
    const { geometry, material } = gravel.bed;
    assert.ok(material.flatShading);
    assert.equal(geometry.index.count, 21 * 3);
    assert.equal(geometry.attributes.position.count, 15);
    assert.equal(new Set(geometry.index.array).size, 15);
    assert.ok(geometry.index.array.every(i => i < 15));
    function sampleGravel(s) {
      const p = world.sample(s);
      camera.position.set(p.x, p.y + 2, p.z);
      gravel.update(s + 9.5);
      const { bed } = gravel;
      const nearby = [];
      for (let j = 0; j < bed.count; j++) {
        const m = new THREE.Matrix4();
        bed.getMatrixAt(j, m);
        if (new THREE.Vector3().setFromMatrixPosition(m).distanceTo(camera.position) < 11)
          nearby.push(m.elements);
      }
      return nearby;
    }
    const startPatch = sampleGravel(593);
    assert.ok(startPatch.length > 50);
    sampleGravel(597);
    assert.deepEqual(sampleGravel(593), startPatch);
    sampleGravel(8500);
    assert.deepEqual(sampleGravel(593), startPatch, "Gravel stays attached after a long seek");
  }
  const back = { ...gas, throttle: 0, brake: 1 };
  const coast = { ...gas, throttle: 0 };
  drive.place(2500);
  drive.advance(back, 0.12);
  assert.ok(state.gear === 1 && state.braking, "A short tap only brakes");
  assert.deepEqual([state.accelerator, state.brakePedal], [0, 1]);
  drive.advance(coast, 0.05);
  drive.advance(back, 0.12);
  assert.equal(state.gear, 1, "Releasing the pedal cancels the hold");
  drive.advance(gas, 1.75);
  for (const [controls, gear] of [[back, -1], [gas, 1]]) {
    assert.ok(Math.hypot(state.vx, state.vz) > 2, "Start above the shift threshold");
    for (let t = 0; t < 3 && state.gear !== gear; t += stepSeconds) {
      const speed = Math.hypot(state.vx, state.vz);
      drive.advance(controls, stepSeconds);
      if (state.gear === gear) assert.ok(speed < 2 * 0.44704, "Shift only below 2 mph");
      else assert.ok(state.braking, "Brake before switching direction");
    }
    assert.equal(state.gear, gear);
    assert.equal(state.shiftProgress, 0);
    assert.equal(state.braking, false);
    const before = drive.station;
    const traveled = drive.trip.meters;
    drive.advance(controls, 1.6);
    assert.deepEqual([state.accelerator, state.brakePedal, state.shiftProgress], [1, 0, 1]);
    drive.advance(coast, 0.1);
    assert.ok(gear * (drive.station - before) > 1, "Move in the selected direction");
    assert.ok(drive.trip.meters > traveled + 1, "Forward and reverse both accumulate mileage");
    assert.ok(state.wheels.every((w) => gear * w.omega > 0), "Wheels follow the selected direction");
    assert.equal(state.gear, gear, "Coasting keeps the selected gear");
  }
  const driven = drive.trip.meters;
  drive.place(2500);
  assert.equal(drive.trip.meters, driven, "Course seeks must not add distance");
  drive.advance({ ...back, brake: 0.6 }, 1.5);
  assert.ok(state.gear === -1 && drive.station < 2499, "Partial stick down reverses from rest");
  assert.deepEqual([state.accelerator, state.brakePedal], [.6, 0]);
  drive.place(2500);
  assert.deepEqual([state.accelerator, state.brakePedal], [0, 0]);
  assert.ok(state.gear === 1 && !state.braking, "Placement clears reverse and braking");

  drive.advance(gas, 1.75, "casual");
  for (let i = 0; i < 720 && Math.hypot(state.vx, state.vz) > 0.1; i++)
    drive.advance(back, stepSeconds, "casual");
  drive.advance(back, 0.32, "casual");
  assert.ok(state.gear === 1 && state.braking && Math.hypot(state.vx, state.vz) < 0.1,
    "Allow time to lift off the brake after a Casual stop");
  drive.advance(coast, 0.05, "casual");
  drive.advance(back, 0.4, "casual");
  assert.equal(state.gear, 1, "Restart the reverse hold after release");
  drive.advance(back, 0.17, "casual");
  assert.equal(state.gear, -1, "A deliberate hold still selects reverse");

  // Launch on the opening straight, on the drift and on Walker gravel.
  // A seek clears particles immediately, including during a wheelspin.
  world.scene = new THREE.Scene();
  world.camera = new THREE.PerspectiveCamera();
  const car = createVehicle(contact);
  const particles = spray(world, contact);
  for (const [station, lane, loose] of [[120.152, 1.61, false], [1738, 3.2, true], [11935, 1.5, true]]) {
    const p = data.sample(station);
    car.reset(p.x - p.dz * lane, p.z + p.dx * lane, Math.atan2(p.dx, -p.dz));
    particles.update(car.state, 0);
    assert(world.scene.children.every((m) => m.count === 0));
    let emitted = false;
    for (let tick = 1; tick <= 480; tick++) {
      car.step({ throttle: 1, steer: 0, brake: 0, handbrake: false }, stepSeconds);
      if (tick % 4) continue;
      particles.update(car.state, 4 * stepSeconds);
      emitted ||= world.scene.children.some((m) => m.visible && m.count > 0);
    }
    assert.equal(emitted, loose, "Unexpected tire spray at " + station);
  }
  particles.dispose();
  assert.equal(world.scene.children.length, 0);
  world.wetness.value = 0.74;
  assert.equal(at(2500, 0.8).wetness, 0.74);

  // The phone packs side roads into a single draw. Compare the actual
  // indices with the original tiles, including views behind the driver
  // and a return to the bend after visiting the far end of the course.
  if (mobile) {
    const camera = new THREE.PerspectiveCamera(80, 402 / 874, .24, 14500);
    world.camera = camera;
    world.texture = () => new THREE.Texture();
    const layer = road(world);
    const meshes = world.scene.getObjectByName("Flagstaff Road").children;
    const batch = meshes[ribbons.length];
    const { index, drawRange } = batch.geometry;
    const frustum = (camera) => new THREE.Frustum().setFromProjectionMatrix(
      new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse),
    );
    const { full } = roadGeometry(world).grid;
    const bounds = new THREE.Box3(), point = new THREE.Vector3();
    let reflected = false, skipped = 0;
    for (const s of [593, 1738, 8196, 11918, 593]) {
      const p = data.sample(s);
      camera.position.set(p.x, p.y + 2, p.z);
      camera.lookAt(p.x + p.dx, p.y + 2, p.z + p.dz);
      camera.updateMatrixWorld();
      const back = camera.clone().rotateY(Math.PI);
      back.updateMatrixWorld();
      const view = frustum(camera);
      for (const rear of [undefined, frustum(back), undefined]) {
        layer.update(s, rear);
        const expected = [];
        let vertex = 0;
        for (const { geometry } of junctions.tiles.values()) {
          const sphere = geometry.boundingSphere;
          if (sphere.distanceToPoint(camera.position) < 480 &&
              (view.intersectsSphere(sphere) || rear?.intersectsSphere(sphere))) {
            reflected ||= !view.intersectsSphere(sphere);
            for (const i of geometry.index.array) expected.push(vertex + i);
          }
          vertex += geometry.attributes.position.count;
        }
        assert.equal(batch.visible, expected.length > 0);
        if (batch.visible) {
          assert.equal(drawRange.count, expected.length);
          assert.deepEqual(Array.from(index.array.subarray(0, drawRange.count)), expected);
        }
        const version = index.version;
        layer.update(s, rear);
        assert.equal(index.version, version, "A fixed view must reuse the side-road index buffer");
      }

      // With the mirror closed, every trimmed triangle must lie outside
      // the view even after the vertex shader's ±11 mm displacement.
      for (const geometry of ribbons) {
        const range = geometry.boundingSphere.distanceToPoint(camera.position);
        if (range >= 480 || !view.intersectsSphere(geometry.boundingSphere)) continue;
        const { start, count } = geometry.drawRange;
        const first = range > 100 ? full : 0;
        const end = first + (range > 100 ? full / 4 : full);
        for (let i = first; i < end; i += 3) {
          if (i >= start && i < start + count) continue;
          bounds.makeEmpty();
          for (let j = i; j < i + 3; j++)
            bounds.expandByPoint(point.fromBufferAttribute(geometry.attributes.position, geometry.index.getX(j)));
          assert.ok(!view.intersectsBox(bounds.expandByScalar(.011)), "Clipped visible pavement");
          skipped++;
        }
      }
    }
    assert.ok(reflected, "Include tiles seen only in the mirror");
    assert.ok(skipped, "Trim out-of-view pavement");
    layer.dispose();
  }
}
