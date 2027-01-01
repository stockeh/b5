import assert from "node:assert/strict";
import * as THREE from "three";
import { readFileSync } from "node:fs";
import { source, root } from "./test-source.mjs";

const { skyAt, DEFAULT_MINUTES, pole, siderealRate } = await source("astronomy");
const { aimHeadlamp, automaticHeadlights, headlamps, dippedBeams } = await source("headlamps");
const stars = readFileSync(new URL("flagstaff/stars.bin", root));
const angle = (v) => THREE.MathUtils.radToDeg(Math.asin(v.y));
const start = skyAt(DEFAULT_MINUTES);
assert.equal(DEFAULT_MINUTES, 16 * 60 + 47);
assert.ok(Math.abs(angle(start.sun) - 24.7) < .1 && start.sun.x < 0);
assert.ok(start.moon.y < 0);

// The sky must resume at the same place after a time-slider seek. The
// game clock crosses midnight at double speed, including between frames.
const { cloudDrift, cloudShade, cloudWeather } = await source("clouds");
const { tripComputer } = await source("trip");
const weather = cloudWeather();
const { cloudWind, cloudSpin, cloudNoise } = weather.uniforms;
const volume = cloudNoise.value;
assert.ok(volume.isData3DTexture && volume.image.data.byteLength <= 32 * 1024);
assert.equal(volume.format, THREE.RedFormat);
for (const wrap of [volume.wrapS, volume.wrapT, volume.wrapR]) assert.equal(wrap, THREE.RepeatWrapping);
const version = volume.version;
const trip = tripComputer(DEFAULT_MINUTES);
weather.update(trip.minutes);
const referenceWind = cloudWind.value.clone(), referenceSpin = cloudSpin.value.clone();
trip.tick(1000 / 120);
weather.update(trip.minutes);
assert.ok(cloudWind.value.x > referenceWind.x && cloudWind.value.y > referenceWind.y);
trip.setTime(30);
weather.update(trip.minutes);
trip.setTime(DEFAULT_MINUTES);
weather.update(trip.minutes);
assert.deepEqual(cloudWind.value, referenceWind);
assert.deepEqual(cloudSpin.value, referenceSpin);
const speed = minute => cloudDrift(minute + .5).sub(cloudDrift(minute - .5));
assert.ok(speed(15 * 60).x > speed(3 * 60).x);
assert.ok(speed(13 * 60).y > speed(1 * 60).y);
for (let minute = 0; minute < 1440; minute++) {
  const v = speed(minute);
  assert.ok(v.x > 0 && v.y > v.x, "Both layers should move, with faster cirrus");
}
weather.update(0);
const midnight = [...cloudWind.value, ...cloudSpin.value];
weather.update(1440);
for (const [i, value] of [...cloudWind.value, ...cloudSpin.value].entries()) {
  const delta = value - midnight[i];
  assert.ok(Math.abs(delta - Math.round(delta)) < 1e-10, "Discontinuous cloud position at midnight");
}
assert.ok(speed(0).distanceTo(speed(1440)) < 1e-10);
assert.equal(volume.version, version, "Clock updates should never re-upload the cloud volume");
volume.dispose();

// A half-covered panorama checks azimuth, vertical orientation, periodic
// interpolation at the wrap and repeatability after a time-of-day seek.
const center = new THREE.Vector3(-1600, 1940, 3900);
const light = new THREE.Vector3(.3, Math.sqrt(.91), 0);
const data = new Uint8ClampedArray(16 * 8 * 4);
for (let y = 0; y < 4; y++) {
  for (let x = 0; x < 8; x++) data[4 * (16 * y + x)] = 255;
}
const shade = cloudShade({ data, width: 16, height: 8 });
assert.equal(shade(center, light, .1), 1);
assert.equal(shade(center, light, .6), 0);
assert.equal(shade(center, new THREE.Vector3(1, 0, 0), .1), 0);
assert.equal(shade(center, light, -2.9), 1);
assert.ok(Math.abs(shade(center, light, -.15 - 1e-6) - shade(center, light, .85 + 1e-6)) < .0001);
assert.equal(shade(center, new THREE.Vector3(Math.sqrt(.91), .3, 0), .1), 0);

// Both devices can take multiple frames to sweep the DEM but the renderer must
// only see a complete map, computed for a single frozen direction.
const { ridgeShadows } = await source("atmosphere");
const grids = [{
  x: 0, z: 0, step: 8, scale: .02, offset: 1500, width: 251, height: 273,
  data: Uint16Array.from({ length: 251 * 273 }, (_, i) => (i * 37) % 32000),
}];
for (const direction of [[1, .25, -.32], [-.12, .3, -1]]) {
  const sunDirection = new THREE.Vector3(...direction).normalize();
  const mobile = ridgeShadows({ grids, sunDirection, mobile: true });
  const desktop = ridgeShadows({ grids, sunDirection, mobile: false });
  const map = mobile.uniforms.occluders.value;
  const reference = desktop.uniforms.occluders.value;
  const initial = map.version;
  sunDirection.y += .002;
  desktop.update();
  mobile.update();
  assert.equal(map.version, initial, "A partial mobile sweep should not upload");
  assert.equal(reference.version, initial, "A partial desktop sweep should not upload");
  sunDirection.y += .0001;
  for (let i = 0; i < 10; ++i) {
    mobile.update();
    desktop.update();
  }
  assert.equal(map.version, initial + 1);
  assert.equal(reference.version, initial + 1);
  assert.deepEqual(map.image.data, reference.image.data);
  sunDirection.y += .002;
  mobile.update();
  sunDirection.copy(start.sun);
  mobile.update();
  desktop.update();
  assert.equal(map.version, initial + 2, "Time jumps replace a pending sweep immediately");
  assert.deepEqual(map.image.data, reference.image.data);
  mobile.dispose();
  desktop.dispose();
}

function crossings(name, altitude) {
  const times = [];
  let previous = angle(skyAt(0)[name]) > altitude;
  for (let minute = 1; minute <= 1440; ++minute) {
    const dir = skyAt(minute)[name];
    assert.ok(Math.abs(dir.length() - 1) < 1e-6);
    const above = angle(dir) > altitude;
    if (above !== previous) times.push(minute);
    previous = above;
  }
  return times;
}
// Geometric solar center at conventional sunrise/sunset. NOAA's Boulder
// table gives about 07:15 / 19:06 MDT. Mountains obscure the disk sooner.
const [rise, set] = crossings("sun", -.833);
assert.ok(Math.abs(rise - 435) < 3 && Math.abs(set - 1146) < 3);
const [moonrise, moonset] = crossings("moon", 0);
assert.ok(moonrise > 45 && moonrise < 65 && moonset < 670);
assert.ok(stars.length > 8 * 3000 && stars.length % 8 === 0);
const star = new THREE.Vector3();
let brightest = Infinity, polar = Infinity;
for (let offset = 0; offset < stars.length; offset += 8) {
  star.fromArray([0,2,4].map((i) => stars.readInt16LE(offset+i) / 32767));
  assert.ok(Math.abs(star.length() - 1) < .00004);
  polar = Math.min(polar, star.angleTo(pole));
  const magnitude = stars.readInt8(offset+6) / 20;
  if (magnitude < -1.4) {
    brightest = magnitude;
    // Sirius is on the southwest side at local midnight, setting.
    assert.ok(star.x < 0 && star.z > 0 && star.clone().applyAxisAngle(pole, siderealRate*60).y < star.y);
  }
}
assert.ok(polar < .015 && brightest < -1.4);
const rig = new THREE.Group();
const beams = headlamps(rig, false);
const [front, rear] = rig.children.filter(x => x.isSpotLight);
assert.ok(front.color.b > front.color.g && front.color.g > front.color.r && front.color.r > .7);
assert.ok(front.angle > Math.PI / 4 && front.distance >= 100 && front.decay === 2);
// A changed Three.js shader chunk must not silently revert to a round spot.
assert.ok(dippedBeams.includes("lowBeam(p,-1.) + lowBeam(p,1.)"));
// Check the mobile crop against the former square map. Its lower half
// keeps the same texel pitch and the upper shelf stays inside on banks.
const body = new THREE.Group();
const mobile = headlamps(body, true);
const { lamp } = mobile;
const { camera, mapSize, normalBias } = lamp.shadow;
assert.equal(mapSize.x, 512);
assert.ok(mapSize.y < mapSize.x);
for (const roll of [0, 1.05, -.51, -.12, -1.05, .43, 0]) {
  body.position.set(20 * roll, 1700, 1560);
  body.rotation.set(roll, -.8, .23, "YZX");
  body.updateMatrixWorld();
  aimHeadlamp(lamp, body.matrixWorld);
  const frustum = lamp.shadow.getFrustum();
  for (const range of [.21, 2, 58]) {
    for (const side of [-.92, 0, .92]) {
      const edge = lamp.position.clone().add(new THREE.Vector3(-range, .007 * range + normalBias, side * range));
      assert.ok(frustum.containsPoint(edge.applyMatrix4(body.matrixWorld)), "Clipped beam at roll " + roll);
    }
  }
  if (roll === 0) {
    const pitch = mapSize.x / (2 * Math.tan(lamp.angle));
    const point = lamp.position.clone().add(new THREE.Vector3(-20, -2, 4));
    point.applyMatrix4(body.matrixWorld).project(camera);
    assert.ok(Math.abs(Math.abs(point.x) * mapSize.x / 2 - .2 * pitch) < 1e-6);
    assert.ok(Math.abs((1 + point.y) * mapSize.y / 2 - (256 - .1 * pitch)) < 1e-6);
  }
}
mobile.dispose();
for (let minute = 0; minute < 1440; minute++) {
  const on = minute < 455 || minute >= 1125;
  assert.equal(beams.update(automaticHeadlights(minute), false, false), Number(on));
  assert.equal(front.intensity, on ? 20000 : 0);
  assert.equal(rear.intensity, on ? .29 : 0);
}
const tail = rear.intensity;
assert.ok(tail > 0 && front.intensity > 0 && front.castShadow);
// Cross the probe grid in both directions, then change the light without
// moving. Cache reuse must not freeze the response or create a seam.
const { groundBounce } = await source("ground-bounce");
const canopy = new THREE.DataTexture(new Uint8Array([255, 255]), 1, 1, THREE.RGFormat);
canopy.userData.bounds = new THREE.Vector4(-100, -100, 200, 200);
const sun = new THREE.Vector3(.6, .8, 0);
let ridge = 0;
const probe = groundBounce({ sky: { sun }, height: () => ridge }, (x) => ({
  surface: x < 0 ? "asphalt" : "snow", height: 0, wetness: 0, snow: Number(x >= 0),
}), canopy);
const pose = new THREE.Matrix4();
function sample(x) {
  probe.update(pose.makeTranslation(x, 0, 0), front);
  return probe.uniforms.groundReturn.value.clone();
}
const dry = sample(-30);
const seam = sample(-1.50001);
assert.ok(seam.distanceTo(sample(-1.49999)) < .00001);
assert.ok(sample(30).z > dry.z * 6, "Snow should return more blue light than asphalt");
assert.ok(probe.uniforms.beamPatches.value.every(p => p.w > 0));
assert.deepEqual(sample(-1.50001), seam);
ridge = 100;
assert.equal(sample(-30).length(), 0, "An intervening ridge blocks the sun");
ridge = 0;
sun.set(.6, -.8, 0);
assert.equal(sample(-30).length(), 0, "No solar return below the horizon");
sun.set(.6, .8, 0);
assert.deepEqual(sample(-30), dry);
canopy.dispose();
beams.update(automaticHeadlights(DEFAULT_MINUTES), true, false);
assert.ok(rear.intensity > tail && rear.color.g < .1);
beams.update(automaticHeadlights(DEFAULT_MINUTES), false, true);
assert.ok(rear.color.g > .6);
beams.dispose();
console.log("Flagstaff sky", {rise, set, moonrise, moonset, stars: stars.length / 8});
