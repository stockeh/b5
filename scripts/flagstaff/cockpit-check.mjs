import assert from "node:assert/strict";
import * as THREE from "three";
import { loadCarScene } from "./car-geometry.mjs";
import { source } from "./test-source.mjs";
import { rearView } from "../../cars/1998b5a4/app/b5/rear-view.ts";

const { cockpit } = await source("cockpit");
const { fitCenterStack, paintB5 } = await import("../../cars/1998b5a4/app/b5/assembly.ts");
const { fitSteeringWheel } = await import("../../cars/1998b5a4/app/b5/steering.ts");
const { fitBadges } = await import("../../cars/1998b5a4/app/b5/badges.ts");
const { bindUpholstery } = await import("../../cars/1998b5a4/app/b5/upholstery.ts");
const { powertrain } = await source("powertrain");
const { mountCar } = await source("car");
const { sunshine } = await source("lighting");
const { tripComputer } = await source("trip");
const { chase, MIN_FOV, MAX_FOV, DEFAULT_FOV, DEFAULT_DRIVER_FOV } = await source("chase");
const model = await loadCarScene();
const tail = model.getObjectByName("A4Tail");
fitBadges(model.getObjectByName("B5Shell"), tail, model.getObjectByName("A4Bonnet"));
model.updateMatrixWorld(true);
// All three raised scripts use one die. The red wedge must face out of
// the right side of the T, with chrome to its left and along the foot.
const scripts = [];
model.traverse(p => {
  if (p.material?.name === "B5 plaque enamel") scripts.push(p);
});
assert.equal(scripts.length, 3);
assert.ok(scripts.every(p => p.geometry === scripts[0].geometry));
const chrome = tail.children.find(p => p.material?.name === "Chrome.001").material;
for (const group of [model.getObjectByName("A4Bonnet"), model.getObjectByName("B5Shell"), tail]) {
  const panel = group.children.find(p => p.material === chrome &&
    (group !== tail || Math.abs(p.position.z + .402) < .001));
  assert.ok(panel, group.name + " plaque must match the chrome lettering");
}
assert.ok(tail.children.filter(p => p.material?.name === "Chrome.001").every(p => p.material === chrome));
const enamel = tail.children.find(p => p.material?.name === "Turbo insert");
function turboSurface(mm, height) {
  const origin = enamel.localToWorld(new THREE.Vector3(mm/1000, .025, -height/1000));
  const direction = new THREE.Vector3(0,-1,0).transformDirection(enamel.matrixWorld);
  return new THREE.Raycaster(origin, direction).intersectObject(tail)[0].object.material.name;
}
assert.equal(turboSurface(4, 10), "Turbo insert");
assert.equal(turboSurface(-2, 10), "Chrome.001");
assert.equal(turboSurface(4, .3), "Chrome.001");
assert.equal(turboSurface(7, 17), "Turbo insert");
assert.equal(turboSurface(6, 2), "Chrome.001");
function triangles() {
  let count = 0;
  model.traverse(p => { if (p.isMesh) count += p.geometry.index.count / 3; });
  return count;
}
const shell = model.getObjectByName("B5Shell");
const studioWheel = fitSteeringWheel(shell);
const initial = triangles();
fitCenterStack(shell);
assert.equal(triangles(), initial);
function stackHit(y, z) {
  const ray = new THREE.Raycaster(new THREE.Vector3(-.54, y, z), new THREE.Vector3(-1, 0, 0));
  return ray.intersectObject(shell)[0];
}
// The switch row shares the grain of the dash. Only the decorative
// strip behind the quattro plaque retains the smoother blue finish.
assert.equal(stackHit(.745, -.28).object.material.name, "B5 blue inlay");
const row = [stackHit(.741, -.061), stackHit(.733, .021)];
assert.ok(row.every(hit => hit.object.material.name === "B5 bump_plastic"));
assert.ok(row[0].uv.distanceTo(row[1].uv) > .03);
for (const z of [-.118, .127]) {
  const hit = stackHit(.65, z);
  assert.ok(hit.normal.dot(hit.face.normal) > .99, "Radio face must not pick up the side wall normal");
}
const upholstery = new THREE.Texture();
bindUpholstery(model, upholstery);
// The showroom and driving rig must both preserve the exported face culling.
const finishes = paintB5(model, () => {});
const covered = [...finishes].filter(material => material.upholstery);
assert.deepEqual(covered.map(m => m.name).sort(), [
  "B5 bump_leather", "B5 bump_plastic",
  "B5 bump_stitching", "B5 leather", "B5 mottled", "B5 wheel shroud",
]);
for (const material of covered) {
  const shader = { ...THREE.ShaderLib.standard, uniforms: {} };
  material.onBeforeCompile(shader);
  assert.equal(shader.uniforms.upholstery.value, upholstery);
  assert.match(shader.fragmentShader, /texture2D\(upholstery,/);
  if (material.name.endsWith("leather")) {
    assert.equal(shader.uniforms.steeringRim.value, material.name === "B5 bump_leather");
  }
  if (["B5 wheel shroud", "B5 bump_stitching"].includes(material.name)) {
    assert.equal(shader.uniforms.innerWrap.value, material.name === "B5 bump_stitching");
  }
  if (material.name === "B5 bump_plastic") assert.ok(material.normalMap, "Dash grain needs its exported UVs");
  if (material.name === "B5 mottled") assert.ok(material.map, "Carpet pile follows the original dye map");
}
const trim = new Map();
model.getObjectByName("B5Shell").traverse(part => {
  if (part.isMesh) trim.set(part.material.name, part);
});
const border = [trim.get("B5 windshield backing"), trim.get("B5 black_glass")];
const lenses = [];
model.traverse(part => {
  if (!part.isMesh) return;
  if (part.material.name === "B5 glass") lenses.push(part);
});
const lampOpacity = lenses[0].material.opacity;
const update = cockpit(model);
// Nine static boxes forming the old 0.0 are replaced by live pixels.
assert.equal(triangles(), initial - 9 * 12);
const wheel = model.getObjectByName("Steering wheel");
assert.equal(wheel, studioWheel, "The driver and showroom share the fitted wheel");
for (const name of ["B5 bump_leather", "B5 wheel shroud", "B5 bump_stitching"]) {
  assert.ok(wheel.children.some(part => part.material.name === name && part.material.upholstery === upholstery),
    `Keep the grain on the rotating ${name}`);
}
// The lower badge shares B5 metal with the pedal faces and other hardware.
// Its face mask must select the whole rotating island and nothing else.
const plaque = new THREE.Box3(
  new THREE.Vector3(-.463,.6395,.3368), new THREE.Vector3(-.451,.6575,.3708),
);
const badge = wheel.children.find(part => part.material.name === "B5 metal");
assert.ok(badge);
const pointOnBadge = new THREE.Vector3();
model.traverse(part => {
  if (part.material?.name !== "B5 metal") return;
  for (const index of new Set(part.geometry.index.array)) {
    pointOnBadge.fromBufferAttribute(part.geometry.attributes.position, index);
    assert.equal(plaque.containsPoint(pointOnBadge), part === badge);
  }
});
const tach = model.getObjectByName("Tachometer");
const speed = model.getObjectByName("Speedometer");
const fuel = model.getObjectByName("Fuel gauge");
assert.deepEqual(fuel.children.map(m => m.material.name).sort(), ["B5 gauge_needle", "B5 plastic"]);
const fuelAngle = fuel.quaternion.clone();
assert.equal(wheel.children.length, 7);
for (const name of ["B5 steering chrome", "B5 horn embossing", "Embossed horn"])
  assert.equal(wheel.children.filter(p => p.material.name === name).length, 1);
const skin = wheel.children.find(p => p.material.name === "B5 bump_leather");
const lace = wheel.children.find(p => p.material.name === "B5 bump_stitching");
assert.equal(skin.material.roughness, lace.material.roughness);
assert.ok(skin.material.color.equals(lace.material.color));
const p = new THREE.Vector3();
for (const mesh of [skin, lace]) {
  let outer = 0;
  for (const index of new Set(mesh.geometry.index.array)) {
    p.fromBufferAttribute(mesh.geometry.attributes.position, index).applyMatrix4(mesh.matrix);
    outer = Math.max(outer, Math.hypot(p.z, .956*p.y - .294*p.x));
  }
  if (mesh === skin) assert.ok(outer > .191 && outer < .195, "384 mm sport rim");
  else assert.ok(outer < .171, "Lacing stays on the inside of the grip");
}
assert.equal(tach.children.length, 1);
assert.equal(speed.children.length, 1);

const state = { x: 0, y: 0, z: 0, vx: 0, vz: 0, yaw: 0, yawRate: 0, pitch: 0, roll: 0, rpm: 0,
  gear: 1, previousGear: 1, shiftProgress: 1, accelerator: 0, brakePedal: 0,
  wheels: [{ steer: 0 }, { steer: 0 }] };

// Read the actual LCD textures. Time and distance must change independently,
// and steady readings should never resend texture data to the GPU.
const panels = new Map();
model.traverse(part => {
  if (part.material?.map?.isDataTexture) panels.set(part.material.name, part.material.map);
});
const clock = panels.get("B5 FIS LCD");
const mileage = panels.get("B5 display filter");
const trip = tripComputer(1439);
update(state, trip);
const versions = [clock.version, mileage.version];
assert.equal(trip.odometer, 255136);
trip.tick(29999);
trip.travel(160);
update(state, trip);
assert.deepEqual([clock.version, mileage.version], versions);
trip.tick(1);
assert.equal(trip.minutes, 0, "30 real seconds advance one game minute through midnight");
update(state, trip);
const midnight = clock.image.data.slice();
assert.equal(clock.version, versions[0] + 1);
assert.equal(mileage.version, versions[1]);
trip.setTime(720);
update(state, trip);
assert.notDeepEqual(clock.image.data, midnight, "Noon and midnight have different meridiems");
trip.tick(12 * 30 * 60 * 1000);
update(state, trip);
assert.deepEqual(clock.image.data, midnight);
trip.travel(1);
update(state, trip);
assert.equal(mileage.version, versions[1] + 1);
assert.equal(trip.odometer, 255136);
trip.beginRun();
assert.equal(trip.tripMiles, 0);
trip.travel(1448.344);
assert.equal(trip.odometer, 255137, "Whole miles accumulate across runs");
assert.ok(trip.tripMiles > .89 && trip.tripMiles < .91);
const resumed = tripComputer(770, trip.meters);
assert.equal(resumed.odometer, 255137);
assert.equal(resumed.tripMiles, 0);
update(state, resumed);
assert.ok(fuel.quaternion.equals(fuelAngle), "The fuel gauge is fixed");

const camera = new THREE.PerspectiveCamera(45, 1, .24, 14500);
const rig = chase({ camera, collisions: { clearance: () => 1 } }, () => ({ height: -1 }), model);
update(state);
model.updateMatrixWorld(true);
rig.update(state, "play", 0, 0, 0, DEFAULT_FOV, 810, "driver");
const driver = camera.position;
const ray = new THREE.Raycaster();
ray.set(driver, speed.position.clone().sub(driver).normalize());
const cover = ray.intersectObjects(lenses, false)[0].object;
assert.ok(cover.material.opacity > 0 && cover.material.opacity < lampOpacity / 2);
for (const lens of lenses) if (lens !== cover) assert.equal(lens.material.opacity, lampOpacity);

// Check the upper arc of each dial through the wheel with steering centred.
for (const dial of [speed, tach]) {
  for (const [rise, offset] of [[.035, -.03], [.043, 0], [.035, .03]]) {
    const tick = new THREE.Vector3(-.646 * rise, rise, offset).add(dial.position);
    ray.set(driver, tick.sub(driver).normalize());
    assert.equal(ray.intersectObject(wheel).length, 0, dial.name + " obscured by steering wheel");
  }
}

// The transparent shade strip runs under the narrow ceramic edge.
// Measure the edge along the curved screen at the centreline.
const frit = border[1].geometry.attributes.position;
const centre = [];
for (let i = 0; i < frit.count; i++) {
  const p = new THREE.Vector3().fromBufferAttribute(frit, i).applyMatrix4(border[1].matrixWorld);
  if (p.x < 0 && Math.abs(p.z) < .001) centre.push(p);
}
centre.sort((a, b) => a.y - b.y);
const roofEdge = centre.at(-1);
const cowl = centre[0];
const clear = trim.get("B5 window");
for (const [outer, inner, min, max] of [[roofEdge, centre.at(-2), .035, .055], [cowl, centre[1], .12, .14]]) {
  const fraction = outer.distanceTo(inner) / roofEdge.distanceTo(cowl);
  assert.ok(fraction >= min && fraction <= max, `Unexpected windshield frit fraction ${fraction}`);
  ray.set(inner.clone().lerp(outer, -.3).setY(1.4), new THREE.Vector3(0, -1, 0));
  assert.ok(ray.intersectObject(clear).length, "Glass must fill the aperture next to the frit");
}

// Each coincident face must be invisible from the opposite side, including
// around the mirror and wipers. Either face leaking through causes flicker.
for (const z of [.32, .16, 0, -.16, -.32, -.47]) {
  for (const [x, y] of [[-1.044 + .271 * z * z, .920 - .036 * z * z], [-.382 + .19 * z * z, 1.279 - .076 * z * z]]) {
    const toward = new THREE.Vector3(x, y, z).sub(driver).normalize();
    ray.set(driver, toward);
    const inside = ray.intersectObjects(border, false);
    assert.ok(inside.length && inside.every(hit => hit.object.material.name === "B5 windshield backing"));
    ray.set(driver.clone().addScaledVector(toward, 1.6), toward.negate());
    const outside = ray.intersectObjects(border, false);
    assert.ok(outside.length && outside.every(hit => hit.object.material.name === "B5 black_glass"));
  }
}

// Section the joint at the centre, above the vents and near each pillar.
// The dash and the recessed rubber return must both sit just under the frit.
for (const [z, x] of [[0, -1.026], [.32, -1.002], [.55, -.955]]) {
  for (const side of [-1, 1]) {
    for (const [offset, name] of [[.008, "B5 bump_plastic"], [-.024, "B5 rubber_trim"]]) {
      ray.set(new THREE.Vector3(x + offset, 1.1, side * z), new THREE.Vector3(0, -1, 0));
      const glass = ray.intersectObjects(border, false)[0];
      const joint = ray.intersectObject(trim.get(name))[0];
      const gap = joint?.distance - glass.distance;
      assert.ok(gap > 0 && gap < .015, `${name} to glass at z=${side * z}: ${gap} m`);
    }
  }
}

// The two parked connectors should be visible through the clear pane,
// outside it and close to the base, from the actual driving position.
const wipers = trim.get("B5 wiper graphite");
for (const [x, y, z] of [[-1.049, .941, .142], [-1.016, .932, -.388]]) {
  ray.set(driver, new THREE.Vector3(x, y, z).sub(driver).normalize());
  const hits = ray.intersectObjects([clear, ...border, wipers]);
  assert.equal(hits[0]?.object, clear, "Parked wiper hidden by the windshield border");
  assert.equal(hits[1]?.object, wipers, "Expected a connector outside the glass");
  assert.ok(hits[1].distance - hits[0].distance < .12);
}

// Look between the direction fins. Every register needs separate blades
// with open gaps in front of the recessed duct backing.
const vents = trim.get("B5 vent graphite");
for (const z of [.65, .103, .023, -.068, -.639]) {
  let gaps = 0, solid = false;
  for (let mm = 795; mm <= 860; mm++) {
    ray.set(new THREE.Vector3(-.5, mm / 1000, z), new THREE.Vector3(-1, 0, 0));
    const hit = ray.intersectObject(vents)[0];
    const blade = hit && hit.distance < (Math.abs(z) > .4 ? .165 : .194);
    if (solid && !blade) gaps++;
    solid = !!blade;
  }
  assert.ok(gaps >= 6, `Blocked air outlet at z=${z}`);
}
assert.ok(trim.get("B5 bump_plastic").material.normalMap);
assert.ok(trim.get("B5 tweeters").material.normalMap);

// Sample the upholstery itself so a separate, brighter door material
// cannot drift away from the seats in the showroom or on the road.
const leather = trim.get("B5 leather").material;
for (const side of [-1, 1]) {
  for (const x of [-.24, .65]) {
    ray.set(new THREE.Vector3(x, .73, side * .38), new THREE.Vector3(0, -1, 0));
    assert.equal(ray.intersectObject(shell)[0].object.material, leather);
    ray.set(new THREE.Vector3(x, .70, side * .646), new THREE.Vector3(0, 0, side));
    assert.equal(ray.intersectObject(shell)[0].object.material, leather);
  }
  // Include the armrest and the raised seam next to the window controls.
  for (const y of [.61, .63]) {
    ray.set(new THREE.Vector3(-.08, y, side * .646), new THREE.Vector3(0, 0, side));
    assert.equal(ray.intersectObject(shell)[0].object.material, leather);
  }
}

// Both mats follow the carpet from the seat to the toe board. The left
// one steps around the footrest, leaving the blue pile exposed there.
const carpet = trim.get("B5 mottled");
const rubber = trim.get("A4 all-weather rubber");
assert.ok(carpet.material.map && carpet.material.normalMap);
assert.ok(trim.get("B5 headliner").material.normalMap);
for (const side of [-1, 1]) {
  for (const x of [-.55, -.69, -.8, -.86]) {
    for (const z of [.26, .4, .49]) {
      ray.set(new THREE.Vector3(x, .45, side * z), new THREE.Vector3(0, -1, 0));
      const pile = ray.intersectObject(carpet)[0];
      const mat = ray.intersectObject(rubber)[0];
      const thickness = pile?.distance - mat?.distance;
      assert.ok(thickness > .002 && thickness < .016, `Mat fit at ${x}, ${side * z}: ${thickness} m`);
    }
  }
  ray.set(new THREE.Vector3(-.86, .45, side * .57), new THREE.Vector3(0, -1, 0));
  assert.equal(ray.intersectObject(rubber).length > 0, side === -1);
}

const still = new THREE.Quaternion();
const gas = model.getObjectByName("Accelerator");
const brake = model.getObjectByName("Brake pedal");
const lever = model.getObjectByName("Gear lever");
const boot = model.getObjectByName("Shift boot").children[0].geometry;
// Reproduce an initial load on the lower-profile tires. Neither the LCD
// coordinates nor the meshes attached to pivots should inherit the drop.
globalThis.location = { search: "?wheels=v710" };
const roadModel = await loadCarScene();
fitSteeringWheel(roadModel.getObjectByName("B5Shell"));
const mounted = mountCar({
  scene: new THREE.Scene(), sky: { sun: new THREE.Vector3() },
  renderer: { domElement: { dataset: {} } },
}, roadModel, sunshine());
delete globalThis.location;
assert.ok(mounted.model.position.y < -.01);
// Sunlight can pass through the panes. The dash and seats still cast
// moving shadows, independent of the baked ambient light in the footwells.
const casters = new Set();
mounted.model.traverse(part => {
  if (part.isMesh && part.castShadow) casters.add(part.material.name);
});
assert.ok(!casters.has("B5 window") && casters.has("B5 body"));
assert.ok(casters.has("B5 bump_plastic") && casters.has("B5 leather"));
function ambientAt(mesh, x, y, z) {
  ray.set(new THREE.Vector3(x, y, z), new THREE.Vector3(0, -1, 0));
  const { face, barycoord } = ray.intersectObject(mesh)[0];
  const color = mesh.geometry.attributes.color;
  assert.equal(color.itemSize, 4);
  return barycoord.dot(new THREE.Vector3(color.getW(face.a), color.getW(face.b), color.getW(face.c)));
}
for (const z of [-.4, .4]) {
  const dash = ambientAt(trim.get("B5 bump_plastic"), -.84, 1.1, z);
  for (const surface of [carpet, rubber]) {
    const floor = ambientAt(surface, -.69, .45, z);
    assert.ok(floor > 0 && floor < dash, "Footwell must receive less ambient light than the dash");
  }
}
for (const pivot of [wheel, tach, speed, fuel, gas, brake]) {
  const fitted = mounted.model.getObjectByName(pivot.name);
  assert.deepEqual(fitted.children.map(mesh => mesh.position), pivot.children.map(mesh => mesh.position),
    pivot.name + " must stay aligned with the body");
}
model.traverse(part => {
  if (!part.material?.map?.isDataTexture) return;
  const fitted = mounted.model.getObjectByName(part.name);
  assert.deepEqual(fitted.geometry.attributes.uv.array, part.geometry.attributes.uv.array, part.material.name);
});
mounted.dispose();

// The exterior pane used to sit over solid paint and a continuous liner.
// Check the driver's sightline and the full depth of the opening.
rig.update(state, "play", 0, 0, -1.65, DEFAULT_FOV, 810, "driver");
ray.setFromCamera(new THREE.Vector2(), camera);
const sunroof = ray.intersectObject(model)[0].object;
const overhead = sunroof.material;
assert.equal(overhead.name, "A4 solar glass");
assert.ok(overhead.transparent && overhead.opacity > 0 && overhead.opacity < 1);
assert.ok(sunroof.renderOrder > trim.get("B5 window").renderOrder, "Far window obscures roof reflection");
// A moving highlight must cross the centre of the pane without jumping
// between the original roof triangles. Sample the exported vertex normals.
for (const axis of ["x", "z"]) {
  const limit = axis === "x" ? 21 : 38;
  let last;
  for (let i = -limit; i <= limit; i++) {
    const origin = new THREE.Vector3(.089, 1.5, 0);
    origin[axis] += i * .01;
    ray.set(origin, new THREE.Vector3(0, -1, 0));
    const normal = ray.intersectObject(sunroof)[0].normal;
    assert.ok(normal.y > .95 && (!last || normal.angleTo(last) < .01), "Faceted sunroof reflection");
    last = normal;
  }
}
for (const x of [0, .09, .25]) {
  for (const z of [-.33, .01, .33]) {
    ray.set(new THREE.Vector3(x, 1.16, z), new THREE.Vector3(0, 1, 0));
    const hits = ray.intersectObject(model);
    assert.ok(hits.length && hits.every(hit => hit.object.material === overhead));
  }
}
ray.set(new THREE.Vector3(.09, 1.16, .45), new THREE.Vector3(0, 1, 0));
assert.equal(ray.intersectObject(model)[0].object.material.name, "B5 headliner");

// Check clearance above the raised rubber and the actual pad silhouettes
// from the driver's lowest look angle at both ends of pedal travel.
const matBounds = new THREE.Box3().setFromObject(trim.get("A4 raised ribs"), true);
rig.update(state, "play", 0, 0, .65, DEFAULT_FOV, 810, "driver");
for (const travel of [0, 1]) {
  update({ ...state, accelerator: travel, brakePedal: travel });
  model.updateMatrixWorld(true);
  for (const pedal of [gas, brake]) {
    const pad = pedal.children.find(mesh => mesh.material.name === "B5 rubber");
    assert.ok(new THREE.Box3().setFromObject(pad, true).min.y > matBounds.max.y,
      pedal.name + " must clear the mat");
    for (const i of new Set(pad.geometry.index.array)) {
      const point = new THREE.Vector3().fromBufferAttribute(pad.geometry.attributes.position, i);
      ray.set(driver, point.applyMatrix4(pad.matrixWorld).sub(driver).normalize());
      assert.equal(ray.intersectObject(wheel).length, 0, pedal.name + " obscured by wheel rim");
    }
  }
}
update(state);
for (const pedal of [gas, brake]) {
  assert.deepEqual(pedal.children.map(m => m.material.name).sort(), ["B5 metal", "B5 rubber"]);
  assert.equal(pedal.quaternion.angleTo(still), 0);
}
update({ ...state, accelerator: 1 });
const full = gas.rotation.z;
assert.ok(full < 0 && brake.rotation.z === 0);
update({ ...state, accelerator: .5 });
assert.equal(gas.rotation.z, full / 2);
update({ ...state, brakePedal: 1 });
assert.ok(brake.rotation.z < 0 && gas.rotation.z === 0);

const knob = () => new THREE.Vector3(0, .19, 0).applyMatrix4(lever.matrix);
const first = knob();
const collar = [...new Set(boot.index.array)].filter(i => boot.attributes.position.getY(i) > .51);
assert.ok(collar.length);
const point = i => new THREE.Vector3().fromBufferAttribute(boot.attributes.position, i);
const local = point(collar[0]).applyMatrix4(lever.matrix.clone().invert());
const gates = {};
for (const gear of [-1, 1, 2, 3, 4, 5, 6]) {
  update({ ...state, gear });
  gates[gear] = knob();
  assert.ok(point(collar[0]).distanceTo(local.clone().applyMatrix4(lever.matrix)) < 1e-6);
  assert.ok(gear % 2 ? gates[gear].x < lever.position.x : gates[gear].x > lever.position.x);
}
assert.ok(gates[-1].z > first.z && first.z > gates[3].z && gates[3].z > gates[5].z);
for (const gear of [1, 3, 5]) assert.equal(gates[gear].z, gates[gear + 1].z);
const originalThrow = 2 * .19 * Math.sin(.18);
assert.ok(Math.abs((gates[2].x - gates[1].x) / originalThrow - (1 - powertrain.shifter.reduction)) < 1e-6);
for (const [previousGear, gear] of [[2, 3], [5, 4], [-1, 1]]) {
  update({ ...state, previousGear, gear, shiftProgress: .5 });
  assert.equal(knob().x, lever.position.x, "Cross gates in neutral");
}
update(state);
assert.ok(knob().equals(first));
for (const part of [wheel, tach, speed]) assert.equal(part.quaternion.angleTo(still), 0);
state.wheels.forEach(w => { w.steer = .1; });
state.rpm = 3000;
state.vz = -26.8224;
update(state);
assert.ok(Math.abs(wheel.quaternion.angleTo(still) - 1.62) < .001 && wheel.quaternion.x < 0);
assert.ok(Math.abs(THREE.MathUtils.radToDeg(tach.quaternion.angleTo(still)) - 99) < .01);
assert.ok(Math.abs(THREE.MathUtils.radToDeg(speed.quaternion.angleTo(still)) - 87.8) < .01);

model.position.set(620, 2123, -400);
model.rotation.set(.15, -1.8, .21, "YZX");
for (const aspect of [390 / 844, 16 / 9]) {
  camera.aspect = aspect;
  for (const view of ["hood", "driver"]) {
    let lastFov = 0;
    for (const fov of [MIN_FOV, DEFAULT_FOV, MAX_FOV]) {
      rig.update(state, "play", 0, 0, 0, fov, 810, view);
      assert.ok(camera.fov > lastFov && camera.focus === 0);
      lastFov = camera.fov;
      const forward = camera.getWorldDirection(new THREE.Vector3()).applyQuaternion(model.quaternion.clone().invert());
      assert.ok(forward.x < -.98 && forward.y < 0);
      const eye = camera.position.clone();
      for (const side of [-1, 1]) {
        rig.update(state, "play", 1/60, side * 1.45, 0, fov, 810, view);
        const gaze = camera.getWorldDirection(new THREE.Vector3()).applyQuaternion(model.quaternion.clone().invert());
        assert.ok(side * gaze.z < -.97);
        assert.ok(camera.position.distanceTo(eye) < (view === "driver" ? .11 : .001));
      }
    }
  }
  rig.update(state, "play", 0);
  assert.equal(camera.near, .24);
}

// Measure the driver's head in the pitched and rolled car's coordinates.
// Camera motion must leave the original framing and chosen FOV intact.
camera.aspect = 16 / 9;
const rest = new THREE.Vector3(.014, 1.12, .3515);
function seat(speed, dt, yaw = 0, reduced = false) {
  const car = { ...state, yaw, vx: speed*Math.sin(yaw), vz: -speed*Math.cos(yaw) };
  rig.update(car, "play", dt, 0, 0, DEFAULT_DRIVER_FOV, 810, "driver", 0, 0, reduced);
  const offset = model.worldToLocal(camera.position.clone()).sub(rest);
  assert.ok(Math.abs(offset.x) < .014001 && Math.hypot(offset.y, offset.z) < 1e-8);
  return offset.x;
}
assert.ok(Math.abs(seat(0, 0)) < 1e-8);
const seatedAngle = camera.quaternion.clone(), seatedFov = camera.fov;
function load(start, acceleration, hz, reduced = false) {
  seat(start, 0);
  let travel = 0;
  for (let i = 1; i <= hz/2; i++) travel = seat(start + acceleration*i/hz, 1/hz, 0, reduced);
  assert.ok(camera.quaternion.angleTo(seatedAngle) < .003);
  assert.equal(camera.fov, seatedFov);
  return travel;
}
const pull = load(0, 6, 30);
assert.ok(pull > .006 && pull < .011, "Settle back slightly under acceleration");
assert.ok(Math.abs(load(0, 6, 120)-pull) < 1e-8, "Same response at 30 and 120 Hz");
assert.ok(load(16, -10, 60) < -.011, "Move forward under hard braking");
assert.ok(load(-6, 6, 60) > .006 && load(0, -5, 60) < -.005, "Reverse the effect when backing up");
assert.ok(Math.abs(seat(-2.5, 0)) < 1e-8, "Reset on a pause or seek");
assert.ok(Math.abs(load(16, -10, 60, true)) < 1e-8, "Disable head movement with reduced motion");
seat(20, 0);
for (let i = 1; i <= 90; i++) assert.ok(Math.abs(seat(20, 1/60, .01*i)) < 1e-8);
load(5, 6, 60);
rig.update(state, "play", 1/60, 0, 0, DEFAULT_FOV, 810, "hood");
assert.ok(Math.abs(seat(7.9, 1/60)) < 1e-8, "Restore the neutral eye after changing cameras");
load(5, 6, 60);
assert.ok(Math.abs(seat(0, 1/60)) < 1e-8, "Ignore discontinuous velocity after a jump");

// Follow a tight bend closely at road speed, leaving more room for
// low-speed manoeuvres and for the rear to step out in a slide.
function chaseLag(speed, slip = 0) {
  const car = { ...state, yawRate: .7 };
  for (let i = 0; i <= 60; i++) {
    car.yaw = car.yawRate * i / 60;
    car.vx = speed * Math.sin(car.yaw + slip);
    car.vz = -speed * Math.cos(car.yaw + slip);
    rig.update(car, "play", i ? 1 / 60 : 0);
  }
  const gaze = camera.getWorldDirection(new THREE.Vector3());
  return THREE.MathUtils.radToDeg(car.yaw - Math.atan2(gaze.x, -gaze.z));
}
const bendLag = chaseLag(12);
assert.ok(bendLag > 1 && bendLag < 2.5, "Track the bend without locking to the car");
assert.ok(chaseLag(4) > 3.5, "Keep the slower follow at low speed");
assert.ok(chaseLag(12, -.35) > 11.5, "Let the car rotate under the camera during a slide");

// Extending the scene behind Safari's bars must preserve the projection
// in the original 402 × 714 playable area, including Home's lens shift.
for (const view of ["home", "chase", "hood", "driver"]) {
  camera.aspect = 402 / 714;
  const args = [state, view === "home" ? "home" : "play", 0, .2, 0, DEFAULT_FOV, 714, view];
  rig.update(...args);
  const sample = new THREE.Vector3(.3, -.4, 0).unproject(camera);
  rig.update(...args, 64, 164);
  const extended = sample.clone().project(camera);
  assert.ok(Math.abs(extended.x - .3) < 1e-6);
  assert.ok(Math.abs((1 - extended.y) * 878 / 2 - 64 - .7 * 714) < 1e-6);
  rig.update(...args);
  assert.ok(Math.abs(sample.project(camera).y + .4) < 1e-6);
}
camera.aspect = 16 / 9;

// Use the actual pane on a pitched, rolled car. A point on the driver's
// side must land on the left of the glass, even though the camera faces aft.
const panes = ["Rear-view silver", "Driver mirror silver", "Passenger mirror silver"].map(name =>
  model.getObjectsByProperty("isMesh", true).find(p => p.material.name === name));
const [pane, driverSide, passengerSide] = panes;
const silver = panes.map(p => p.material);
const shared = pane.geometry.attributes.position;
let target = null;
const captures = new Map();
const prepared = new Set();
const mirror = rearView(model, {
  extensions: { has: () => true },
  initRenderTarget: value => prepared.add(value.texture),
  getRenderTarget: () => target,
  setRenderTarget: value => { target = value; },
  render(_scene, camera) {
    assert.ok(target.isWebGLRenderTarget);
    const hidden = panes.filter(p => !p.visible);
    assert.equal(hidden.length, 1, "Hide the pane being rendered to avoid feedback");
    captures.set(hidden[0], { camera, texture: target.texture });
  },
});
const variants = mirror.prepare();
assert.equal(prepared.size, panes.length);
for (const [i, p] of panes.entries()) {
  assert.equal(p.material, silver[i], "Preparing mirrors must leave the exterior glass unchanged");
  assert.equal(variants.children[i].geometry, p.geometry);
  assert.ok(prepared.has(variants.children[i].material.map));
}
assert.notEqual(pane.geometry.attributes.position, shared);
const { position, uv } = pane.geometry.attributes;
const across = Array.from({ length: position.count }, (_, i) => i)
  .sort((a, b) => position.getZ(b) - position.getZ(a));
const left = across[0], right = across.at(-1);
const edge = i => new THREE.Vector3().fromBufferAttribute(position, i);
assert.ok(Math.abs(edge(left).distanceTo(edge(right)) - .222) < .002, "222 mm of glass inside the 236 mm case");
assert.ok(uv.getX(left) > .99 && uv.getX(right) < .01);
rig.update(state, "play", 0, 0, 0, DEFAULT_FOV, 810, "driver");
const scene = new THREE.Scene();
const rear = mirror.aim(camera, true);
const behind = z => new THREE.Vector3(20, .75, z).applyMatrix4(model.matrixWorld);
rear.render(scene);
assert.deepEqual([...captures.keys()], [pane, driverSide]);
const center = captures.get(pane).camera;
assert.ok(rear.intersectsSphere(new THREE.Sphere(behind(0), .1)));
assert.ok(!rear.intersectsSphere(new THREE.Sphere(new THREE.Vector3(-20, .75, 0).applyMatrix4(model.matrixWorld), .1)));
assert.ok(behind(1).project(center).x > behind(-1).project(center).x);

// A small turn brings all three into view. Each door should show the
// nearby lane on its own side, with the car on the inner edge.
captures.clear();
rig.update(state, "play", 0, .25, 0, DEFAULT_FOV, 810, "driver");
const all = mirror.aim(camera, true);
all.render(scene);
assert.equal(new Set(panes.map(p => p.material.map)).size, 3);
for (const p of panes) {
  assert.ok(p.visible && p.material.map.isRenderTargetTexture);
  assert.ok(prepared.has(p.material.map), "The driver view should reuse the prepared targets");
  assert.equal(p.material.map, captures.get(p).texture);
}
for (const [side, sign] of [[driverSide, 1], [passengerSide, -1]]) {
  const lens = captures.get(side).camera;
  const view = all.views.find(v => v.camera === lens);
  assert.ok(view.frustum.containsPoint(behind(sign * 4)));
  assert.ok(!view.frustum.containsPoint(behind(-sign * 4)));
  assert.ok(all.intersectsSphere(new THREE.Sphere(behind(sign * 4), .1)));
  assert.ok(behind(sign * 4).project(lens).x > behind(sign * 4 - 1).project(lens).x);
  const { position, uv } = side.geometry.attributes;
  const order = Array.from({ length: position.count }, (_, i) => i)
    .sort((a, b) => position.getZ(b) - position.getZ(a));
  assert.ok(uv.getX(order[0]) > .95 && uv.getX(order.at(-1)) < .05);
}
assert.equal(target, null);
rig.update(state, "play", 0, -.7, 0, DEFAULT_FOV, 810, "driver");
captures.clear();
mirror.aim(camera, true).render(scene);
assert.deepEqual([...captures.keys()], [driverSide], "Skip the passes outside the driver's view");
assert.equal(mirror.aim(camera, false), undefined);
panes.forEach((p, i) => assert.equal(p.material, silver[i]));
mirror.dispose();

// Scheduled mirrors redraw in turn while moving and all at once on cuts.
let redraws = 0;
const scheduled = rearView(model, {
  domElement: { width: 1440, height: 810 },
  extensions: { has: () => true },
  getRenderTarget: () => target,
  setRenderTarget: value => { target = value; },
  render() { assert.ok(target.depthTexture); redraws++; },
}, false, true);
rig.update(state, "play", 0, .25, 0, DEFAULT_FOV, 810, "driver");
const ahead = new THREE.Vector3(-1, 0, 0).transformDirection(model.matrixWorld);
const frame = (dt, step = 0) => {
  model.position.addScaledVector(ahead, step); camera.position.addScaledVector(ahead, step);
  redraws = 0;
  const carried = scheduled.aim(camera, true).render(scene, dt);
  for (const p of panes) assert.ok(p.material.map?.isRenderTargetTexture);
  return carried;
};
assert.equal(frame(0), false); assert.equal(redraws, 3);
assert.equal(frame(1 / 60), false); assert.equal(redraws, 0);
let total = 0;
for (let i = 0; i < 12; i++) {
  assert.equal(frame(1 / 60, .2), true);
  assert.ok(redraws >= 1 && redraws < 3);
  total += redraws;
}
assert.ok(total <= 16);
let settling = 0;
while (frame(1 / 60)) assert.ok(++settling < 4, "Carried mirrors settle once motion stops");
assert.equal(frame(.12), false); assert.equal(redraws, 3);
assert.equal(frame(1 / 60, 50), false); assert.equal(redraws, 3);
scheduled.dispose();
console.log("Steering column, pedals, gear selector, gauges, rear-view and side mirrors, mounted camera transforms and FOV passed");
