import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as THREE from "three";
import route from "../../public/flagstaff/route.json" with { type: "json" };
import { root, source } from "./test-source.mjs";
import "./display-check.mjs";

const { shutter } = await source("motion");
const { snowMist } = await source("atmosphere");
const { alignment } = await source("survey");
const { film, mobileSamples, sunshine } = await source("lighting");
const { tireMarks } = await source("tire-marks");
const { spray } = await source("spray");
const { createVehicle } = await source("dynamics");

// Safari can deliver a mixture of 16, 17 and 19 ms callbacks at 60 Hz.
// Only a sustained slowdown should change the size of the driving buffer.
const { mobileRenderScale } = await source("render-scale");
const restored = mobileRenderScale(true);
assert.equal(restored.scale, .75);
for (let i = 0; i < 1000; i++) restored.update(1 / 60);
assert.equal(restored.scale, 1, "Stable driving restores full resolution after context loss");
const budget = mobileRenderScale();
const pace = (frames, times) => {
  const changes = [];
  for (let i = 0; i < frames; i++)
    if (budget.update(times[i % times.length] / 1000)) changes.push(budget.scale);
  return changes;
};
assert.deepEqual(pace(1200, [16, 17, 17, 15, 19, 16]), []);
assert.deepEqual(pace(240, [8, 8, 9]), []);
assert.deepEqual(pace(120, [120, 0, 50, 50, 0]), [], "Seeks and on-demand redraws");
assert.deepEqual(pace(1, [95]), []);
assert.deepEqual(pace(120, [16, 17, 17]), [], "One hitch at full speed");
// Reproduce 20 fps with a 70 ms tail, then hold a steady clock through
// the next few seconds. A failed recovery should delay the next probe.
budget.update(0);
assert.deepEqual(pace(80, [50, 50, 30, 70]), [.75, .625]);
assert.deepEqual(pace(340, [16, 17, 17]), []);
assert.deepEqual(pace(100, [16, 17, 17]), [.75]);
assert.deepEqual(pace(50, [25]), [.625]);
assert.deepEqual(pace(580, [16, 17, 17]), []);
assert.deepEqual(pace(2400, [16, 17, 17]), [.75, .875, 1]);

// A straight road along -Z makes the expected rear contact coordinates exact.
for (const mobile of [false, true]) {
  let uploads = 0, projections = 0;
  const wetness = { value: 0 };
  const marks = tireMarks({
    mobile, wetness,
    nearest(x, z) { projections++; return { lateral: x, s: -z }; },
    renderer: {
      copyTextureToTexture(source, texture, rect, origin) {
        assert.equal(source.image.data, texture.image.data);
        assert.notEqual(source, texture);
        assert.ok(origin.equals(rect.min));
        assert.ok(!rect.isEmpty() && rect.max.y - rect.min.y < texture.image.height / 2);
        uploads++;
      },
    },
  });
  const { tireInk, tireStrip } = marks.uniforms;
  const wheels = Array.from({ length: 4 }, () => ({
    surface: "asphalt", load: 3200, slipRatio: -.08, slipAngle: .04,
  }));
  const car = { x: 0, yaw: 0, pitch: 0, roll: 0, vx: 0, vz: -20, wheels };
  function tick(s, dt = 1 / 60) {
    car.z = -s - 2.607 * .6;
    marks.update(car, dt);
  }
  function ink(s, x = -.745) {
    const { data, width } = tireInk.value.image;
    return data[Math.floor(16 * (s - tireStrip.value.x)) * width + Math.floor((x / 8 + .5) * width)];
  }
  tick(99);
  tick(99.3);
  assert.equal(projections, 0, "Normal driving skips projection and allocation");
  assert.equal(tireInk.value, null);
  wheels[2].slipRatio = wheels[3].slipRatio = -1;
  tick(100);
  tick(100.3);
  assert.equal(uploads, 1, "Both tracks share one partial upload");
  assert.equal(ink(100.15), 255);
  assert.equal(ink(100.15, .745), 255);
  assert.equal(ink(100.15, 0), 0);
  wheels[2].load = 0;
  wheels[3].surface = "gravel";
  tick(100.6);
  tick(100.9);
  assert.equal(uploads, 1, "Airborne wheels and gravel leave no rubber");
  wheels[2].load = 3200;
  wheels[2].slipRatio = 0;
  wheels[2].slipAngle = .5;
  wetness.value = 1;
  tick(101);
  tick(101.3);
  assert.equal(ink(100.7), 0, "No link after losing contact");
  assert.equal(ink(101.15), 64, "Less rubber in wet slides");
  tick(101.6, 0);
  tick(101.9);
  assert.equal(ink(101.6), 0, "Pause breaks the trail");
  tick(105);
  tick(105.3);
  assert.equal(ink(103), 0, "A seek cannot draw a stripe between locations");
  const edge = mobile ? 128 : 144;
  tick(edge);
  tick(edge + .3);
  assert.equal(ink(100.15), 255, "A forward shift retains marks in the overlap");
  car.vz = 20;
  tick(100);
  tick(99.7);
  assert.equal(ink(edge + .15), 64, "A reverse shift preserves later marks");
  tick(1000);
  tick(1000.3);
  assert.equal(ink(1000.15, .745), 0, "No repeated marks after a distant seek");
  marks.dispose();
}

for (const mobile of [false, true]) {
  const scene = new THREE.Scene(), wetness = { value: 0 };
  const particles = spray({ mobile, scene, wetness, camera: new THREE.PerspectiveCamera() },
    () => assert.fail("Smoke must not request extra terrain samples"));
  const mist = scene.getObjectByName("Tire spray");
  const chips = scene.getObjectByName("Ejected aggregate");
  const car = createVehicle(() => ({ height: 0, surface: "asphalt", wetness: 0, onRoad: true }));
  const { state } = car;
  function slide({ speed = 20, angle = .35, ratio = -1, load = 3400, lever = 1, wet = 0, frames = 16 } = {}) {
    car.reset(0, 0, 0, speed);
    particles.update(state, 0);
    wetness.value = wet;
    state.handbrakePressure = lever;
    for (const w of state.wheels) Object.assign(w, { slipAngle: angle, slipRatio: ratio, load });
    for (let i = 0; i < frames; i++) particles.update(state, 1 / 60);
    return mist.count;
  }
  for (const input of [{ lever: 0 }, { angle: 0 }, { load: 0 }, { speed: 2 }, { wet: 1 }, { frames: 1 }])
    assert.equal(slide(input), 0, "No smoke for " + JSON.stringify(input));
  assert.equal(mist.instanceMatrix.version, 0, "No uploads for inactive spray");
  const light = slide({ angle: .15, ratio: -.32 });
  const heavy = slide();
  assert.ok(heavy > light && light > 0, "More sustained slip emits more smoke");
  assert.equal(chips.count, 0);
  assert.equal(scene.children.length, 2, "Smoke shares the mist batch");
  assert.equal(mist.instanceMatrix.updateRanges[0].count, heavy * 16);
  assert.equal(mist.geometry.attributes.color.updateRanges[0].count, heavy * 4);
  assert.ok(slide({ wet: .4 }) < heavy);
  assert.ok(slide({ load: 900 }) < heavy);
  particles.update(state, 0);
  assert.equal(mist.visible, false, "Seeking clears smoke");

  // Same inputs as the handbrake replay, sampled once per display frame.
  car.reset(0, 0, 0, 20);
  assert.equal(state.handbrakePressure, 0);
  wetness.value = 0;
  let emitted = false;
  for (let i = 0; i < 125; i++) {
    const handbrake = i >= 21 && i < 36;
    const controls = { throttle: handbrake ? 0 : .15, brake: 0, steer: i < 36 ? 1 : i < 57 ? -1 : 0, handbrake };
    for (let step = 0; step < 4; step++) car.step(controls, 1 / 240);
    particles.update(state, 1 / 60);
    if (i < 21) assert.equal(mist.count, 0);
    emitted ||= mist.visible;
  }
  assert.ok(emitted && !mist.visible, "A handbrake slide produces a short-lived trail");
  particles.dispose();
}

// The scene needs a matched pair of color and depth renderbuffers.
function samples(color, depth, hdr = true, direct = true) {
  const gl = {
    getExtension(name) {
      assert.equal(name, "WEBGL_multisampled_render_to_texture");
      return direct ? {} : null;
    },
    RENDERBUFFER: 1, SAMPLES: 2, RGBA16F: 3, RGBA8: 4, DEPTH_COMPONENT24: 5,
    getInternalformatParameter(target, format, parameter) {
      assert.equal(target, this.RENDERBUFFER);
      assert.equal(parameter, this.SAMPLES);
      if (format === this.DEPTH_COMPONENT24) return Int32Array.from(depth);
      assert.equal(format, hdr ? this.RGBA16F : this.RGBA8);
      return Int32Array.from(color);
    },
  };
  return mobileSamples(gl, hdr);
}
assert.equal(samples([4], [4]), 0, "Avoid 4x-only multisample targets on phones");
assert.equal(samples([4, 2], [4, 2], true, false), 0, "No separate mobile resolve blit");
assert.equal(samples([4, 2], [4, 2]), 2);
assert.equal(samples([4, 2], [4], false), 0);
assert.equal(samples([2], [4]), 0);
assert.equal(samples([], []), 0);

// A driver can stop reporting shader completion after WebGL context loss.
// All three passes must be queued together and abort must release the wait.
{
  const prior = new THREE.WebGLRenderTarget();
  let bound = prior;
  const passes = [];
  const renderer = {
    extensions: { has: () => false },
    getContext: () => ({ getExtension: () => null }),
    shadowMap: { type: THREE.PCFShadowMap },
    getDrawingBufferSize: size => size.set(742, 1615),
    getRenderTarget: () => bound,
    setRenderTarget(target) { bound = target; },
    compileAsync() { passes.push(bound); return new Promise(() => {}); },
  };
  globalThis.matchMedia = () => ({ matches: false });
  const scene = new THREE.Scene();
  const frame = film({
    renderer, mobile: true, scene, camera: new THREE.PerspectiveCamera(),
    sky: { sun: new THREE.Vector3(0, 1, 0) }, sunDirection: new THREE.Vector3(1, 1, 0),
    height: () => 1600,
    grids: [{ step: 8, x: 0, z: 0, width: 1, height: 1, offset: 1500, scale: 1, data: [0] }],
  }, sunshine());
  delete globalThis.matchMedia;
  const controller = new AbortController();
  const preparing = frame.prepare(controller.signal);
  assert.equal(passes.length, 3);
  assert.ok(passes[0] && passes[0] === passes[1] && passes[2] === null);
  assert.equal(bound, prior);
  controller.abort();
  await assert.rejects(preparing, { name: "AbortError" });
  await assert.rejects(frame.prepare(controller.signal), { name: "AbortError" });
  assert.equal(passes.length, 3);

  // Include hidden and nested surfaces exactly once without reparenting.
  const meshes = Array.from({ length: 40 }, () => new THREE.Mesh());
  scene.add(...meshes.slice(1));
  meshes[1].add(meshes[0]);
  meshes[1].visible = false;
  const groups = [];
  renderer.info = { programs: [] };
  renderer.compileAsync = async (group, camera, target) => {
    if (target !== scene) return;
    const objects = [];
    group.traverse(object => { if (meshes.includes(object)) objects.push(object); });
    if (objects.length) groups.push(objects);
  };
  const progress = [];
  await frame.prepare(new AbortController().signal, undefined, undefined, async (done, total) => {
    progress.push([done, total]);
  });
  assert.deepEqual(progress, [[1, 3], [2, 3]]);
  assert(groups.length > 1 && groups.every(group => group.length <= 16));
  assert.equal(groups.flat().length, meshes.length);
  assert.deepEqual(new Set(groups.flat()), new Set(meshes));
  assert.equal(meshes[0].parent, meshes[1]);
  assert.equal(bound, prior);
  frame.dispose();
  prior.dispose();
}

// KHR drivers finish links out of order. A slow first pane must not
// hold up the rest, or resolve uniforms before both sides are ready.
{
  const { shaderQueue } = await source("shader-queue");
  const scene = new THREE.Scene(), model = new THREE.Group(), reserve = new THREE.Group();
  const local = new THREE.Mesh(), remote = new THREE.Mesh();
  const car = Array.from({length: 28}, () => new THREE.Mesh());
  model.add(...car);
  reserve.add(remote);
  reserve.visible = false;
  local.visible = false;
  scene.add(model, local, reserve);
  const target = new THREE.WebGLRenderTarget(), prior = new THREE.WebGLRenderTarget();
  const camera = new THREE.Camera(), post = new THREE.Scene(), variants = new THREE.Group();
  const controller = new AbortController();
  const programs = [], seen = [], resolved = new Set();
  let bound = prior, stalled = false, peak = 0;
  const gl = {
    flush() {},
    isContextLost: () => false,
    getProgramParameter(id, flag) {
      assert.equal(flag, 42);
      assert.equal(bound, prior);
      return !stalled && (id !== 0 || programs.length >= 20);
    },
  };
  const renderer = {
    getContext: () => gl, info: { programs },
    getRenderTarget: () => bound,
    setRenderTarget(value) { bound = value; },
    compile(group, view, lights) {
      if (group === post) return assert.equal(bound, null);
      assert.equal(bound, target);
      assert.equal(lights, scene);
      group.traverse(mesh => {
        seen.push(mesh);
        const add = () => {
          const id = programs.length;
          programs.push({ program: id, getUniforms() {
            assert(gl.getProgramParameter(id, 42));
            assert(!resolved.has(id));
            resolved.add(id);
          } });
        };
        add();
        if (mesh === car[0]) add();
        peak = Math.max(peak, programs.length - resolved.size);
      });
    },
  };
  const prepare = shaderQueue(renderer, scene, camera, target, { COMPLETION_STATUS_KHR: 42 }, controller.signal);
  const settle = Promise.resolve().then(() => {
    assert(seen.length > 0, "Queue starts before CPU settlement");
    model.visible = false;
    local.visible = true;
  });
  const more = await prepare(variants, post, camera, model, settle);
  assert.deepEqual(seen, [...car, local]);
  assert.equal(resolved.size, car.length + 2);
  assert(peak <= 12 && peak >= 4);
  await more();
  assert.equal(seen.at(-1), remote);
  assert.equal(remote.parent, reserve);
  assert.equal(reserve.visible, false);
  assert.equal(bound, prior);
  stalled = true;
  const blocked = prepare(variants, post, camera, model, Promise.resolve());
  controller.abort();
  await assert.rejects(blocked, { name: "AbortError" });
  assert.equal(bound, prior);
  prior.dispose();
  target.dispose();
}

// A wrapper can separate materials that once shared an effect table.
// A spare outside the body still needs its original uniform slot.
{
  const { bodywork } = await import("../../cars/1998b5a4/app/b5/finishes.ts");
  const trim = bodywork(new THREE.Matrix4());
  const car = new THREE.Group(), reserve = new THREE.Group();
  reserve.visible = false;
  const parts = ["Shut line", "Carrier graphite", "B5 black"].map(name => {
    const material = new THREE.MeshStandardMaterial({ name });
    trim.finish(material);
    return new THREE.Mesh(new THREE.BufferGeometry(), material);
  });
  const key = parts[1].material.customProgramCacheKey();
  parts[1].material.customProgramCacheKey = () => key + "/crush";
  car.add(parts[0], parts[1]);
  reserve.add(parts[2]);
  trim.indexFinishes(new THREE.Scene().add(car, reserve));
  for (const [i, { material }] of parts.entries()) {
    const shader = {
      ...THREE.ShaderLib.standard, uniforms: {}, customProgramCacheKey: material.customProgramCacheKey(),
      normalMap: false, vertexAlphas: false, doubleSided: false,
    };
    material.onBeforeCompile(shader);
    assert.equal(shader.uniforms.finishId.value, i);
    const ids = Array.from(shader.fragmentShader.matchAll(/finishId == (\d+)/g), match => Number(match[1]));
    assert.deepEqual(ids, i === 1 ? [1] : [0, 2]);
  }
}

// The car and the world must share exactly the same pixel grid, including
// at fractional resolutions with Safari's asymmetric toolbar inset.
const { carDetail } = await source("car-detail");
for (const [width, height] of [[464, 1009], [742, 1615], [1192, 552]]) {
  const scene = new THREE.Scene(), car = new THREE.Group(), sun = new THREE.DirectionalLight();
  const glass = new THREE.MeshBasicMaterial({
    transparent: true, blending: THREE.CustomBlending, blendDstAlpha: THREE.ZeroFactor,
  });
  const panel = new THREE.Mesh(new THREE.BoxGeometry(), glass);
  car.add(panel);
  car.position.set(3600, 2340, -5870);
  scene.add(car, sun);
  const camera = new THREE.PerspectiveCamera(79, width / height, .24, 14500);
  camera.setViewOffset(width, height - 27, 0, -12, width, height);
  camera.position.copy(car.position).add(new THREE.Vector3(9.5, 2.6, .4));
  camera.lookAt(car.position.clone().add(new THREE.Vector3(0, 1, 0)));
  camera.updateMatrixWorld();
  const target = new THREE.WebGLRenderTarget(width, height);
  let bound, lens, tile, allocations = 0;
  const renderer = {
    initRenderTarget(rt) { tile = rt; allocations++; },
    setRenderTarget(rt) { bound = rt; },
    render(root, eye) {
      assert.equal(root, scene);
      assert.equal(eye.layers.test(panel.layers), eye !== camera);
      assert(sun.layers.test(eye.layers) && sun.shadow.camera.layers.test(panel.layers));
      if (eye !== camera) {
        lens = eye;
        lens.updateMatrixWorld();
        assert.equal(bound, tile);
        assert.equal(glass.blendDstAlpha, THREE.OneMinusSrcAlphaFactor);
      }
    },
  };
  const detail = carDetail({ camera, renderer, scene }, car, true);
  detail.resize(width, height);
  detail.resize(width, height);
  assert.equal(allocations, 1);
  assert(detail.draw(target));
  assert.equal(bound, target);
  assert(tile.width * tile.height <= 768 * 768);
  const patch = scene.children.at(-1);
  const { rect, columns, slant } = patch.material.uniforms;
  assert.equal(columns.value, width === 742 ? 1 : 2);
  assert.equal(slant.value, width === 742 ? 1 : 0);
  const p = car.position.clone().add(new THREE.Vector3(2.18, .76, -.6));
  const a = p.clone().project(camera), b = p.clone().project(lens);
  const x = (a.x + 1) * width / 2 - rect.value.x;
  const y = (a.y + 1) * height / 2 - rect.value.y;
  const u = x * columns.value + slant.value * (y - .5);
  assert(Math.abs(u - (b.x + 1) * tile.viewport.z / 2) < 1e-6);
  assert(Math.abs(y - (b.y + 1) * tile.viewport.w / 4) < 1e-6);
  assert(Math.abs(a.z - b.z) < 1e-8);
  assert.equal(panel.layers.mask, 1);
  assert.equal(glass.blendDstAlpha, THREE.ZeroFactor);
  assert(!patch.visible && scene.matrixWorldAutoUpdate);
  detail.dispose();
  assert(!scene.children.includes(patch));
  target.dispose();
  glass.dispose();
  panel.geometry.dispose();
}

const camera = new THREE.PerspectiveCamera(45, 16 / 9, .24, 14500);
const world = alignment(route);
const state = {
  vx: 0, vz: -30,
  wheels: [22, -22, 0, 93].map((omega) => ({ omega, steer: .12 })),
};
const blur = shutter(camera);
const { exposure, sweep, cameraTravel, cameraTurn, centers, axes, wheelOffset } = blur.uniforms;
const rolling = {
  offset: .01,
  hubs: state.wheels.map(({ steer }, i) => {
    const hub = new THREE.Group();
    hub.rotation.y = i < 2 ? -steer : 0;
    hub.position.set(-3000, 2320.315, 4196);
    hub.updateMatrixWorld();
    return hub;
  }),
};

function frame(dt, reduced = false) {
  camera.updateMatrixWorld();
  blur.update(state, dt, reduced, rolling);
}

function travel(fps) {
  camera.focus = 0;
  camera.position.set(-3000, 2320, 4200);
  frame(0);
  assert.equal(exposure.value, 0);
  assert.deepEqual(sweep.value.toArray(), [0, 0, 0, 0]);
  camera.position.z += state.vz / fps;
  frame(1 / fps);
  assert.equal(sweep.value.w, 93 * .009, "Wheel exposure is independent of frame rate");
  return cameraTravel.value.length() * exposure.value;
}

const distance = travel(120);
assert.ok(Math.abs(distance - 30 * .0045) < 1e-10);
assert.ok(Math.abs(travel(30) - distance) < 1e-10, "Same shutter travel at 30 and 120 Hz");

// Project the camera displacement along an eye ray as in the scenery shader.
// Translation falls off with depth, rotation carries even a distant skyline.
function horizontal(x, z) {
  const ray = new THREE.Vector3(x, 0, -1);
  const v = cameraTurn.value.clone().cross(ray).addScaledVector(cameraTravel.value, 1 / z);
  return (v.x + x * v.z) * exposure.value;
}
assert.equal(horizontal(0, 3), 0, "No streak at the vanishing point");
assert.ok(Math.abs(horizontal(.7, 3) - 10 * horizontal(.7, 30)) < 1e-10);
camera.rotation.y += .02;
frame(1 / 60);
assert.ok(Math.abs(horizontal(0, 3) + .02 * 60 * .0045) < 1e-9);
assert.equal(horizontal(0, 3), horizontal(0, 14000));
camera.quaternion.set(...camera.quaternion.toArray().map(v => -v));
frame(1 / 60);
assert.ok(cameraTurn.value.length() < 1e-10, "Equivalent quaternions cannot introduce a pan");
frame(.15);
assert.equal(exposure.value, 0, "Reject a stalled frame");
frame(1 / 30, true);
assert.equal(exposure.value, 0);
state.vz = -6;
camera.rotation.y += .035;
frame(1 / 30);
assert.ok(exposure.value > 0, "A quick turn should carry the background");
state.vz = 0;
camera.rotation.y += .035;
frame(1 / 30);
assert.equal(exposure.value, 0, "Parked orbits finish on a sharp frame");
camera.focus = 5;
state.vz = -24;
frame(1 / 30);
assert.ok(exposure.value > 0, "Rolling portrait carries the near road through the exposure");
assert.equal(camera.focus, 5, "Preserve portrait focus");
const [fl, fr, rl, rr] = sweep.value.toArray();
assert.deepEqual([fl, fr, rl, rr], [22 * .009, 22 * .009, 0, 93 * .009]);
assert.equal(wheelOffset.value, .01);
const eyeFromHub = camera.matrixWorldInverse.clone().multiply(rolling.hubs[0].matrixWorld);
assert.ok(centers.value[0].distanceTo(new THREE.Vector3().setFromMatrixPosition(eyeFromHub)) < 1e-8);
const outward = new THREE.Vector3(0, 0, 1).transformDirection(eyeFromHub);
assert.ok(axes.value[0].distanceTo(outward) < 1e-8);
assert.ok(axes.value[1].distanceTo(outward.negate()) < 1e-8);
state.wheels[0].omega = 6;
state.wheels[1].omega = 250;
state.damage = { wheels: [0, 0, 0, 1] };
frame(1 / 60);
assert.deepEqual(sweep.value.toArray(), [6 * .009, 1.2, 0, 0], "Crawl, wheelspin, lockup and detachment");
camera.position.z -= 500;
frame(1 / 30);
assert.equal(exposure.value, 0);
assert.equal(sweep.value.length(), 0);

let queries = 0;
const mist = snowMist({ camera, nearest(x, z) {
  ++queries;
  return world.nearest(x, z);
} });
const { snowField, snowArea } = mist.uniforms;
function density(s, shift = 0) {
  const { x, y, z } = world.sample(s);
  camera.position.set(x + shift, y + 3, z);
  mist.update();
  const a = snowArea.value;
  if (!a.z) return 0;
  const { width, data } = snowField.value.image;
  const k = 4 * (Math.floor((x - a.x) * a.z * width) + width * Math.floor((z - a.y) * a.z * width));
  assert.ok(Math.abs((data[k] * 256 + data[k + 1]) / 32 + 1500 - y) < .4);
  return data[k + 2];
}
assert.equal(density(300), 0);
assert.ok(density(1730) > 0);
const crest = density(8840);
assert.ok(crest > density(7810) && density(7810) > 0);
assert.equal(density(8840, 32), crest, "Moving the patch should not move the mist");
assert.equal(density(9660), 0);
// The scrolling cache should match a fresh patch, including a diagonal
// crossing, reversing into the same cells and jumping to a remote patch.
const summit = world.sample(8840);
for (const [dx, dz, expected] of [[0, 0, 1024], [16, 0, 128], [32, 16, 240],
  [16, 0, 240], [16, -16, 128], [16, -16, 0], [-128, 0, 1024]]) {
  camera.position.set(summit.x + dx, summit.y + 3, summit.z + dz);
  queries = 0;
  mist.update();
  assert.equal(queries, expected);
  const fresh = snowMist({ camera, nearest: world.nearest });
  fresh.update();
  assert.deepEqual(snowField.value.image.data, fresh.uniforms.snowField.value.image.data);
  assert.deepEqual(snowArea.value, fresh.uniforms.snowArea.value);
  fresh.dispose();
}
mist.dispose();
console.log("Flagstaff shutter and low mist", { distance, sweep: [fl, fr, rl, rr], crest });

// Include the fine tips that are absent from the shared shadow
// geometry. Check the canopy bake before a bad sample reaches the GPU.
const { pine, brush, aspen, creekTree, bankTree } = await source("forest-model");
function checkTreeAttributes({ attributes: { position, normal, color } }) {
  assert.equal(normal.count, position.count);
  assert.equal(color.count, position.count);
  assert.ok(color.array.every(v => Number.isFinite(v) && v >= 0), "Invalid tree colour");
  for (let i = 0; i < normal.count; i++) {
    // The maximum unit-length error allows for half-float quantization.
    const length = Math.hypot(normal.getX(i), normal.getY(i), normal.getZ(i));
    assert.ok(Math.abs(1 - length) < .001, "Invalid tree normal");
  }
}
for (const tree of [bankTree(), creekTree(0), creekTree(1)]) checkTreeAttributes(tree);

// At the handoff two vertices of each woody triangle meet on its
// centreline. A spray uses the offset only to identify its shared
// wind anchor. All three vertices must take the same coverage path.
const ends = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
const offset = new THREE.Vector3();
function checkTaper(geometry, index, spray = false) {
  const { position, branchOffset } = geometry.attributes;
  for (let k = 0; k < 3; k++) {
    const v = geometry.index.getX(index + k);
    offset.fromBufferAttribute(branchOffset, v);
    if (spray) assert.ok(offset.lengthSq() > 0, "Only part of a needle spray fades");
    ends[k].fromBufferAttribute(position, v).add(offset);
  }
  const [a, b, c] = ends;
  const ab = a.distanceToSquared(b), ac = a.distanceToSquared(c);
  if (spray) assert.ok(Math.max(ab, ac) < 1e-10, "Inconsistent spray anchor");
  else assert.ok(Math.min(ab, ac, b.distanceToSquared(c)) < 1e-10, "Solid pine twig at handoff");
}

// A change of pine detail must not open new gaps in a road shadow.
// Compare the indexed silhouette, coverage and lighting, even though
// the fine model interleaves extra vertices between branches.
for (const revised of [false, true]) for (const mobile of [false, true]) for (let i = 0; i < 9; i++) {
  const near = pine(i, true, true, mobile, revised), middle = pine(i, false, true, mobile, revised);
  const desktop = mobile && pine(i, true, true, false, revised);
  if (revised) {
    // Revised needles carry traced sky visibility in vertex alpha.
    const { color } = middle.sprays.attributes;
    assert.equal(color.itemSize, 4);
    let low = 1, high = 0;
    for (let j = 0; j < color.count; j++) {
      low = Math.min(low, color.getW(j)); high = Math.max(high, color.getW(j));
    }
    assert.ok(low >= 0 && high <= 1 && high - low > .4, "Flat canopy visibility");
  }
  for (const part of ["bark", "sprays"]) {
    const a = near[part], b = middle[part];
    checkTreeAttributes(a);
    checkTreeAttributes(b);
    assert.equal(a.userData.shadowCount, b.userData.shadowCount ?? b.index.count);
    assert.ok(a.index.count > b.index.count, "Keep close pine detail");
    if (desktop) assert.ok(a.index.count < .75 * desktop[part].index.count);
    // Some small mobile sprays are colour-only in both tiers. Include
    // these in the comparison even when interleaved with fine tips.
    const { branchOffset } = a.attributes;
    const shared = [];
    for (let j = 0; j < a.index.count; j += 3) {
      const triangle = a.index.array.subarray(j, j + 3);
      if (triangle.every(v => offset.fromBufferAttribute(branchOffset, v).lengthSq() === 0)) {
        shared.push(...triangle);
        continue;
      }
      // The breeze and the close fade must leave the shared shadow
      // geometry alone.
      assert.ok(j >= a.userData.shadowCount);
      if (part === "bark") {
        for (const v of triangle)
          assert.ok(offset.fromBufferAttribute(branchOffset, v).length() < .06, "Twig retracts along its length");
      }
      checkTaper(a, j, part === "sprays");
    }
    assert.equal(shared.length, b.index.count);
    for (const name of ["position", "uv", "normal", "color"]) {
      const p = a.attributes[name], q = b.attributes[name];
      for (let j = 0; j < b.index.count; j++) {
        for (let k = 0; k < p.itemSize; k++)
          assert.equal(p.getComponent(shared[j], k), q.getComponent(b.index.getX(j), k));
      }
    }
    if (mobile && part === "bark") {
      // The last frame of the taper must leave no solid triangles to
      // pop off when the atlas takes over.
      for (let j = 0; j < b.index.count; j += 3) checkTaper(b, j);
    }
  }
}

// Grown pines: both tiers share their shadow casters and survivors,
// and stay inside the earlier triangle budget.
const { treesEnabled } = await source("trees-switch");
assert.ok(treesEnabled("") && treesEnabled("?m=400"));
assert.ok(!treesEnabled("?trees=0") && !treesEnabled("?gfx=0"));
const { grownPine } = await source("trees-grow");
const { tuftGeometry, tuftExtent } = await source("trees-tufts");
const { grownAspen } = await source("trees-aspen");
const { crownMaskData } = await source("trees-mask");
const maskData = crownMaskData();
let maskCover = 0;
for (let i = 3; i < maskData.length; i += 4) maskCover += maskData[i] / 255;
maskCover /= maskData.length / 4;
assert.ok(maskCover > .17 && maskCover < .27, "Distant crown mask coverage " + maskCover);
assert.ok(tuftGeometry().attributes.position.array.every(Number.isFinite));
for (const [l0, r0, l1, r1, top] of tuftExtent)
  assert.ok(l0 >= -.5 && l1 >= -.5 && r0 <= .5 && r1 <= .5 && l0 < r0 && l1 < r1 && top <= 1);
for (const mobile of [false, true]) {
  let grownCost = 0, priorCost = 0;
  for (let i = 0; i < 9; i++) {
    const near = grownPine(i, true, mobile), middle = grownPine(i, false, mobile);
    for (const part of ["bark", "sprays"]) {
      const a = near[part], b = middle[part];
      checkTreeAttributes(a);
      checkTreeAttributes(b);
      assert.ok(a.index.count > b.index.count, "Keep close grown pine detail");
      assert.equal(a.userData.shadowCount, b.userData.shadowCount);
      const p = a.attributes.position, q = b.attributes.position;
      for (let j = 0; j < a.userData.shadowCount; j++)
        for (let k = 0; k < 3; k++)
          assert.equal(p.getComponent(a.index.getX(j), k), q.getComponent(b.index.getX(j), k));
      grownCost += a.index.count + b.index.count;
    }
    const { tuftCard, branchOffset } = middle.sprays.attributes;
    for (let j = 0; j < tuftCard.count; j++) {
      assert.ok(tuftCard.getW(j) >= 1, "Distant tuft missing");
      assert.ok(offset.fromBufferAttribute(branchOffset, j).lengthSq() > 0);
    }
    for (const detail of [true, false]) {
      const prior = pine(i, detail, true, mobile, true);
      priorCost += prior.bark.index.count + prior.sprays.index.count;
    }
  }
  assert.ok(grownCost <= priorCost, "Grown pines exceed the triangle budget");
}
for (const shape of [0, 1]) for (const [distant, mobile] of [[false, false], [false, true], [true, false]]) {
  const tree = grownAspen(shape, distant, mobile);
  checkTreeAttributes(tree);
  assert.ok(tree.index.count <= aspen(shape, distant, mobile).index.count, "Grown aspen exceeds budget");
  const { shadowCount } = tree.userData;
  assert.ok(shadowCount > 0 && shadowCount < tree.index.count);
  for (let i = 0; i < shadowCount; i++)
    assert.equal(offset.fromBufferAttribute(tree.attributes.branchOffset, tree.index.getX(i)).lengthSq(), 0);
}

await (await import("./canopy-check.mjs")).checkCanopy(checkTreeAttributes);
const { vegetationEnabled } = await source("vegetation-switch");
assert.ok(vegetationEnabled("") && vegetationEnabled("?m=400"));
assert.ok(!vegetationEnabled("?vegetation=0") && !vegetationEnabled("?gfx=0"));
const { edgeSoftness, followDensity } = await source("forest-shading");
for (const [ratio, soft] of [[.95, 1], [1, 1], [2, 0]]) {
  followDensity(ratio);
  assert.equal(edgeSoftness.value, soft);
}
const { setRenderDensity } = await source("render-density");
setRenderDensity(1.5);
followDensity();
assert.ok(edgeSoftness.value > 0 && edgeSoftness.value < .5, "Supersampling relaxes foliage filtering");
setRenderDensity(1);

const shoots = brush(1, true), scrub = brush(1);
checkTreeAttributes(shoots);
checkTreeAttributes(scrub);
assert.ok(shoots.index.count < .4 * scrub.index.count);
for (let j = 0; j < shoots.attributes.position.count; j += 2) {
  const { position, branchOffset } = shoots.attributes;
  const point = new THREE.Vector3().fromBufferAttribute(position, j);
  assert.ok(point.equals(new THREE.Vector3().fromBufferAttribute(position, j + 1)));
  const axis = new THREE.Vector3().fromBufferAttribute(branchOffset, j);
  assert.ok(axis.lengthSq() > 0 && axis.negate().equals(new THREE.Vector3().fromBufferAttribute(branchOffset, j + 1)));
}

// The long W-beam at 4% submits over a thousand fasteners at once.
// Preserve the hardware and placement while reducing the combined cost
// of the colour and directional shadow passes on phones.
const { rails } = await source("rails");
const { rootOcclusion } = await source("forest-shadows");
// A post on a graded turnout must retain its footprint after leaving
// the contact map, including across negative cell boundaries.
for (const mobile of [false, true]) {
  const camera = new THREE.PerspectiveCamera();
  const feet = rootOcclusion({ mobile, camera, height: () => 1800 });
  feet.post(-64.01, 63.99, .43);
  const data = feet.texture.image.data;
  assert.ok(feet.reset(-63, 65));
  const original = data.slice();
  assert.ok(original.some(v => v > 50));
  assert.equal(feet.reset(-63, 65), false);
  assert.ok(feet.reset(155, 65));
  assert.ok(data.every(v => v === 0));
  assert.ok(feet.reset(-63, 65));
  assert.deepEqual(data, original);
  // Reusing a tuft's cached contact across map shifts and a long seek
  // must land on the same texels as a fresh stamp, even on a slope.
  const slope = rootOcclusion({ mobile, camera, height: (x, z) => 1800 + .51*x - .24*z });
  const x = -3061.21, z = 4301.77, print = slope.footprint(x, z, .42, .63);
  assert.ok(print.length);
  const pixels = slope.texture.image.data;
  for (const dx of [2, 6, 120, -5, 2]) {
    assert.ok(slope.reset(x + dx, z - 2));
    if (dx === 120) continue;
    slope.plant(print, Math.hypot(dx, 2), .75);
    const cached = pixels.slice();
    pixels.fill(0);
    slope.stamp(x, z, .42, .63 * .75);
    assert.deepEqual(cached, pixels, "Moving grass contact");
  }
  slope.texture.dispose();
  feet.texture.dispose();
}
const { createCollisions } = await source("collisions");
// Skip painting the trailhead plaques in Node.
const context = new Proxy({}, { get: () => () => {} });
globalThis.document = { createElement: () => ({ getContext: () => context }) };
function hardware(mobile) {
  const scene = new THREE.Scene();
  rails({
    ...world, scene, mobile, height: () => 1800, collisions: createCollisions(),
    texture: () => new THREE.Texture(), wetness: { value: 0 },
  });
  const groups = scene.children.filter(g => g.name === "Roadside barrier");
  const meshes = groups.flatMap(g => g.children.filter(m => m.isInstancedMesh));
  const triangles = meshes.reduce((sum, mesh) => {
    const geometry = mesh.geometry;
    const faces = (geometry.index?.count ?? geometry.attributes.position.count) / 3;
    return sum + faces * mesh.count * (mesh.castShadow ? 2 : 1);
  }, 0);
  return { meshes, triangles };
}
const full = hardware(false), compact = hardware(true);
delete globalThis.document;
assert.ok(full.meshes.some(mesh => mesh.count > 1000));
assert.equal(compact.meshes.length, full.meshes.length);
for (const [i, mesh] of compact.meshes.entries()) {
  assert.deepEqual(mesh.instanceMatrix.array, full.meshes[i].instanceMatrix.array);
  assert.ok(mesh.receiveShadow);
  if (!mesh.castShadow) assert.ok(mesh.geometry instanceof THREE.SphereGeometry);
}
assert.ok(compact.triangles < .6 * full.triangles, "Mobile barrier geometry budget");
console.log("Instanced barrier triangles including shadows", { desktop: full.triangles, mobile: compact.triangles });

// Check the actual reduced draws for both the eye and a shorter beam.
// The next pass must get the full batch back, even after an empty draw.
const longRail = compact.meshes.find(mesh => mesh.count > 1000).parent;
const barrier = longRail.children.find(mesh => mesh.isInstancedMesh && mesh.castShadow);
const total = barrier.count;
const bend = world.sample(593), target = world.sample(605);
const beam = new THREE.PerspectiveCamera(90, 1, .18, 110);
beam.position.set(bend.x, bend.y + 1, bend.z);
beam.lookAt(target.x, target.y + 1, target.z);
beam.updateMatrixWorld();
const cone = new THREE.Frustum().setFromProjectionMatrix(
  new THREE.Matrix4().multiplyMatrices(beam.projectionMatrix, beam.matrixWorldInverse),
);
const transform = new THREE.Matrix4();
for (const pass of ["Render", "Shadow"]) {
  barrier["onBefore" + pass](null, null, beam, beam);
  assert.ok(barrier.count > 0 && barrier.count < total);
  for (let i = barrier.count; i < total; ++i) {
    barrier.getMatrixAt(i, transform);
    assert.ok(!cone.intersectsBox(barrier.geometry.boundingBox.clone().applyMatrix4(transform)));
  }
  barrier["onAfter" + pass]();
  assert.equal(barrier.count, total);
}

// The curved sheet can trim both ends of its index stream. Check every
// excluded triangle against the actual camera, then exercise the one-
// triangle upload pass with frustum culling temporarily switched off.
for (const layout of [compact, full]) {
  const group = layout.meshes.find(mesh => mesh.count > 1000).parent;
  const sheet = group.children.find(mesh => !mesh.isInstancedMesh);
  const { index, attributes: { position }, drawRange } = sheet.geometry;
  const bounds = new THREE.Box3(), point = new THREE.Vector3();
  for (const pass of ["Render", "Shadow"]) {
    sheet["onBefore" + pass](null, null, beam, beam);
    const { start, count } = drawRange;
    assert.ok(count > 0 && count < index.count && start % 3 === 0 && count % 3 === 0);
    for (let i = 0; i < index.count; i += 3) {
      if (i >= start && i < start + count) continue;
      bounds.makeEmpty();
      for (let j = i; j < i + 3; j++) bounds.expandByPoint(point.fromBufferAttribute(position, index.getX(j)));
      assert.ok(!cone.intersectsBox(bounds), "Clipped a visible section of the W-beam");
    }
    sheet["onAfter" + pass]();
    assert.deepEqual(drawRange, { start: 0, count: Infinity });
  }
  sheet.frustumCulled = false;
  sheet.geometry.setDrawRange(0, 3);
  sheet.onBeforeRender(null, null, beam);
  sheet.onAfterRender();
  assert.deepEqual(drawRange, { start: 0, count: 3 });
}

// The grove's distant stand retains the same main fork endpoints. The
// light draws only solid wood, never the view-facing twig strips.
for (const shape of [0, 1]) for (const mobile of [false, true]) {
  const near = aspen(shape, false, mobile), far = aspen(shape, true);
  assert.ok(far.index.count < (mobile ? .3 : .2) * near.index.count);
  if (mobile) assert.ok(near.index.count < .5 * aspen(shape).index.count);
  for (const tree of [near, far]) {
    checkTreeAttributes(tree);
    const { shadowCount } = tree.userData;
    assert.ok(shadowCount > 0 && shadowCount < tree.index.count);
    const { branchOffset } = tree.attributes;
    for (let i = 0; i < shadowCount; i++)
      assert.equal(new THREE.Vector3().fromBufferAttribute(branchOffset, tree.index.getX(i)).lengthSq(), 0);
  }
  const point = new THREE.Vector3();
  const tips = new Set();
  for (let i = near.userData.shadowCount; i < near.index.count; i++)
    tips.add(point.fromBufferAttribute(near.attributes.position, near.index.getX(i)).toArray().join());
  const branches = far.index.array.slice(far.userData.shadowCount);
  for (let i = 0; i < branches.length; i += 12)
    assert.ok(tips.has(point.fromBufferAttribute(far.attributes.position, branches[i+11]).toArray().join()));
}

// The shrub seed is independent of resident tiles. The compact variants
// keep their roots and only lose a subset of stems and spray divisions.
const { evergreen, shrub, shrubDensity, maxShrubDensity } = await source("shrub");
for (const model of [shrub, evergreen]) for (const variant of [false, true]) {
  const desktop = model(false, variant), compact = model(true, variant);
  assert.ok(compact.index.count < desktop.index.count * .5);
  for (const [mobile, mesh] of [[false, desktop], [true, compact]]) {
    const { position, normal, uv } = mesh.attributes;
    assert.deepEqual(position.array, model(mobile, variant).attributes.position.array);
    assert.ok(position.array.every(Number.isFinite));
    assert.ok(mesh.index.array.every(i => i < position.count));
    assert.equal(position.count, uv.count);
    const n = new THREE.Vector3();
    for (let i = 0; i < position.count; i++) {
      assert.ok(Math.abs(n.fromBufferAttribute(normal, i).lengthSq() - 1) < 1e-5);
      if (model === evergreen) {
        // Negative U selects the dedicated sprays in cells 5 and 7.
        const u = -uv.getX(i), v = uv.getY(i);
        assert.ok((u > .25 && u < .5) || (u > .75 && u < 1));
        assert.ok(v > 0 && v < .5);
      }
    }
    mesh.computeBoundingBox();
    assert.ok(mesh.boundingBox.min.y < 0 && mesh.boundingBox.max.y > .1);
    mesh.dispose();
  }
}
const sampleShrubDensity = (distance, slope = .25, snow = 0) =>
  shrubDensity(2400, distance, 1890, slope, snow, .25, .9);
assert.equal(sampleShrubDensity(5), 0);
assert.equal(sampleShrubDensity(18), 0);
assert.equal(sampleShrubDensity(8, 1.3), 0);
assert.ok(sampleShrubDensity(8) > sampleShrubDensity(8, .25, 1) && sampleShrubDensity(8) <= maxShrubDensity);

// Follow the same roadside objects through the 4% bend at 50 mph.
// The projected coverage may change, but each plant keeps its full height
// and the loose stones and sticks retain their original transforms.
const { verge } = await source("verge");
const { survey } = await source("survey");
const savedFetch = globalThis.fetch;
async function checkVerge(map, mobile) {
  const scene = new THREE.Scene();
  const eye = new THREE.PerspectiveCamera(62, mobile ? 402 / 714 : 1440 / 850, .24, 14500);
  const vergeLayer = await verge({
    ...map, camera: eye, scene, mobile,
    texture: () => new THREE.Texture(), sunDirection: new THREE.Vector3(.8, .5, .5),
  }, 4);
  const registered = new Map(), buffers = new Map();
  let stems = 0, litter = 0, handoffs = 0, splits = 0;
  for (let s = 571; s < 613; s += 50 * .44704 / 60) {
    const p = map.sample(s - 8), aim = map.sample(s + 5);
    eye.position.set(p.x - 1.54 * p.dz, p.y + 2.4, p.z + 1.54 * p.dx);
    eye.lookAt(aim.x - 1.54 * aim.dz, aim.y + .9, aim.z + 1.54 * aim.dx);
    eye.updateMatrixWorld();
    vergeLayer.update(s);
    for (const mesh of scene.children) {
      const { position, midrib, vergeCover } = mesh.geometry.attributes;
      if (midrib && s === 571) {
        for (let i = 0; i < position.count; i += 2)
          assert.ok(Math.abs(midrib.getY(i) - (position.getY(i) + position.getY(i + 1)) / 2) < 1e-6);
      }
      // Replay the ranges sent to the GPU, including holes left between
      // unrelated edits. A missed matrix can teleport a full plant.
      const matrix = mesh.instanceMatrix;
      if (!buffers.has(mesh)) buffers.set(mesh, new Float32Array(matrix.array.length));
      const gpu = buffers.get(mesh);
      if (matrix.updateRanges.length > 1) splits++;
      for (const { start, count } of matrix.updateRanges)
        gpu.set(matrix.array.subarray(start, start + count), start);
      matrix.clearUpdateRanges();
      assert.deepEqual(gpu.subarray(0, mesh.count * 16), matrix.array.subarray(0, mesh.count * 16));
      for (let i = 0; i < mesh.count; i++) {
        const pose = matrix.array.slice(i * 16, (i + 1) * 16);
        // The far draw indexes a subset of the same positions.
        const key = [position.id, pose[12], pose[14]].join();
        const previous = registered.get(key);
        const cover = vergeCover.getX(i);
        if (previous) {
          assert.notEqual(previous.s, s, "Plant drawn twice at handoff");
          if (previous.mesh !== mesh) {
            assert.ok(midrib && previous.mesh.geometry.attributes.midrib === midrib);
            assert.ok(Math.abs(cover - previous.cover) < .04, "Abrupt grass handoff");
            handoffs++;
          }
          if (previous.cover !== cover) {
            assert.deepEqual(pose, previous.pose);
            if (midrib) stems++;
            else litter++;
          }
        }
        registered.set(key, { pose, cover, mesh, s });
      }
    }
  }
  assert.ok(stems && litter && handoffs, "Drive through vegetation and debris fades");
  if (!mobile) assert.ok(splits, "Exercise disjoint matrix uploads");
  vergeLayer.dispose();
  console.log("50 mph verge coverage", { mobile, stems, litter, handoffs, splits });
}
try {
  globalThis.fetch = async path => new Response(readFileSync(new URL(path.slice(1), root)));
  const map = await survey(new AbortController().signal);
  for (const mobile of [false, true]) await checkVerge(map, mobile);
  await (await import("./undergrowth-check.mjs")).checkUndergrowth(map);
} finally {
  globalThis.fetch = savedFetch;
}
