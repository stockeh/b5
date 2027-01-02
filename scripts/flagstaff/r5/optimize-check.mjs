import { readdirSync, readFileSync } from "node:fs";
import assert from "node:assert/strict";
import * as THREE from "three";
import { source } from "../test-source.mjs";

const { r5Enabled, r5Active } = await source("r5/optimize-switch");
const { compressedTexture, r5Encoder } = await source("r5/optimize-bc7");

assert.equal(r5Enabled(undefined, ""), true);
assert.equal(r5Enabled("ground", "?display=0"), true);
for (const off of ["?r5=0", "?gfx=0", "?gfx=1", "?ground=0"]) assert.equal(r5Enabled("ground", off), false);
assert.equal(r5Enabled("scenery", "?ground=0"), true);
assert.equal(r5Active("ground", { mobile: false, renderer: { isWebGLRenderer: true } }), true);
assert.equal(r5Active("ground", { mobile: true, renderer: { isWebGLRenderer: true } }), false);
assert.equal(r5Active("ground", { mobile: false, renderer: {} }), false);

assert.equal(r5Encoder({ extensions: { has: () => false } }), undefined);
const chain = fill => [{ data: new Uint8Array(16).fill(fill), width: 4, height: 4 }, { data: new Uint8Array(16).fill(fill + 1), width: 2, height: 2 }];
const flat = compressedTexture([chain(1)], false);
assert.ok(flat.isCompressedTexture && !flat.isCompressedArrayTexture);
assert.equal(flat.format, THREE.RGBA_BPTC_Format);
const stack = compressedTexture([chain(1), chain(5)], true);
assert.ok(stack.isCompressedArrayTexture);
assert.equal(stack.image.depth, 2);
assert.deepEqual([stack.mipmaps[1].data[0], stack.mipmaps[1].data[16]], [2, 6]);

const { webpHasAlpha } = await source("r5/optimize-textures");
const header = (tag, at, v) => { const b = new Uint8Array(32); b.set(Buffer.from(tag), 12); b[at] = v; return b; };
assert.equal(webpHasAlpha(header("VP8X", 20, 0x10)), true);
assert.equal(webpHasAlpha(header("VP8X", 20, 0x20)), false);
assert.equal(webpHasAlpha(header("VP8L", 24, 0x10)), true);
assert.equal(webpHasAlpha(header("VP8 ", 20, 0x10)), false);
assert.equal(webpHasAlpha(readFileSync("public/flagstaff/materials/litter-color.webp")), true);
assert.equal(webpHasAlpha(readFileSync("public/flagstaff/materials/rock-color.webp")), false);

const { cloudDue, cloudInterval, CLOUD_TRAVEL } = await source("r5/optimize-clouds");
const bake = { eye: new THREE.Vector3(0, 2, 0), drift: new THREE.Vector2(), minutes: 700, sun: new THREE.Vector3(0, 1, 0) };
const due = (x = 0, age = 0, wind = 0, sun = bake.sun) => cloudDue(bake, new THREE.Vector3(x, 2, 0), new THREE.Vector2(wind, 0), 700 + age, sun);
assert.equal(due(), false);
assert.equal(due(.01, .01), false);
assert.equal(due(CLOUD_TRAVEL * 1.1, .01), true);
assert.equal(due(CLOUD_TRAVEL * 1.1, .01, CLOUD_TRAVEL), false);
assert.equal(due(0, cloudInterval(1) * 1.01), true);
assert.ok(cloudInterval(.05) < cloudInterval(1));
assert.equal(due(0, 0, 0, new THREE.Vector3(1, 0, 0)), true);
assert.equal(cloudDue({ ...bake, minutes: NaN }, bake.eye, bake.drift, 700, bake.sun), true);

const { daylightAir, leanAir } = await source("r5/optimize-air");
const { bushCoverHaze } = await source("bush/lead-cover");
const air = readFileSync("components/flagstaff/airlight.ts", "utf8");
const body = air.slice(air.indexOf("vec3 airScatter("), air.indexOf("`;", air.indexOf("vec3 airlight(")));
const airState = new THREE.Vector4(1, 0, 1, 0);
const post = () => new THREE.ShaderMaterial({ uniforms: { airState: { value: airState } },
  fragmentShader: body + "void main(){ vec4 image = guardedPixel(st); col = airlight(col, pos * (hazeDepth / d), hazeDepth, random, glazing, image.a); }" });
const full = post();
assert.ok(!daylightAir(full.fragmentShader).includes("air(col"));
bushCoverHaze(full);
const lean = daylightAir(full.fragmentShader);
assert.ok(lean.includes("r5Cover = bushCover") && !lean.includes("bushPasses"));
const warn = console.warn; console.warn = () => {};
assert.equal(daylightAir("void main(){}"), null);
console.warn = warn;
const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), full);
const linked = [];
const world = { mobile: false, renderer: { isWebGLRenderer: true, compileAsync: async s => { linked.push(s.children[0].material); } } };
assert.equal(leanAir({ ...world, mobile: true }, mesh, full, new THREE.Camera()), undefined);
const swapper = leanAir(world, mesh, full, new THREE.Camera());
await swapper.prepare();
swapper.select();
assert.equal(mesh.material, linked[0]);
assert.equal(mesh.material.uniforms, full.uniforms);
airState.x = .5; swapper.select();
assert.equal(mesh.material, full);
airState.x = 1; swapper.select(); swapper.dispose();
assert.equal(mesh.material, full);

const { hiddenParts, mirrorTrim } = await source("r5/optimize-mirrors");
const part = (name, top = .5) => { const g = new THREE.BoxGeometry(1, top, 1).translate(0, top / 2, 0); return new THREE.Mesh(g, new THREE.MeshStandardMaterial({ name })); };
const group = (name, ...kids) => { const g = new THREE.Group(); g.name = name; if (kids.length) g.add(...kids); return g; };
const [paint, seat, lamp, cap, tyre, low, high] = [part("B5 body"), part("B5 leather"), part("B5 tail_light_lod0"), part("B5 body"), part("Tire tread"), part("Merged trim"), part("Merged trim", 1.3)];
low.name = high.name = "Merged trim";
const car = group("", group("B5Shell", paint, seat, lamp), group("A4Mirrors", cap), group("HubRL", group("WheelRL", tyre)), low, high);
const { hidden, trim } = hiddenParts(car);
assert.equal(trim, low);
assert.deepEqual([paint, seat, lamp, cap, tyre, low, high].map(o => hidden.get(o) ?? 0), [2, 0, 1, 1, 1, 1, 0]);
assert.equal(hiddenParts(group("", group("B5Shell", part("B5 body")), group("A4Mirrors"), group("S4Rear"))).hidden.size, 0);
{
  const scene = new THREE.Scene(), main = new THREE.PerspectiveCamera(), eye = new THREE.PerspectiveCamera();
  scene.add(car); main.position.set(.014, 1.12, .35);
  let drawn = [], target = { width: 512, height: 112 };
  const direct = (_c, _s, _g, _m, o) => { drawn.push(o); };
  const renderer = { isWebGLRenderer: true, getContext: () => ({ bindBuffer() {} }), getRenderTarget: () => target, renderBufferDirect: direct,
    render(root, cam) { for (const o of [paint, seat, tyre]) renderer.renderBufferDirect(cam, root, o.geometry, o.material, o); renderer.renderBufferDirect(cam, null, tyre.geometry, tyre.material, "shadow"); } };
  const render = renderer.render;
  assert.equal(mirrorTrim({ mobile: true, renderer, scene, camera: main }, car), null);
  const layer = mirrorTrim({ mobile: false, renderer, scene, camera: main }, car, true);
  const show = cam => { drawn = []; renderer.render(scene, cam); return drawn; };
  assert.equal(show(eye).length, 4);
  layer.update(0, { views: [{ camera: eye, frustum: new THREE.Frustum() }] });
  assert.deepEqual(show(eye), [seat, "shadow"]);
  assert.equal(show(main).length, 4);
  main.position.y = 1; assert.equal(show(eye).length, 4); main.position.y = 1.12;
  target = { width: 320, height: 192 };
  assert.deepEqual(show(eye), [paint, seat, "shadow"]);
  let later = 0;
  const filter = (...a) => { later++; direct(...a); };
  renderer.renderBufferDirect = filter;
  assert.deepEqual(show(eye), [paint, seat, "shadow"]);
  assert.equal(later, 3);
  assert.equal(renderer.renderBufferDirect, filter);
  low.visible = false;
  assert.equal(show(eye).length, 4);
  layer.dispose();
  assert.equal(renderer.render, render);
}

// An unanchored folder rule in .vercelignore drops matching folders at any depth.
const ignored = readFileSync(new URL("../../../.vercelignore", import.meta.url), "utf8").split("\n")
  .map(l => /^([\w.-]+)\/$/.exec(l.trim())?.[1]).filter(Boolean);
for (const f of readdirSync(new URL("../../../public/flagstaff/r5", import.meta.url), { recursive: true }))
  for (const dir of f.split(/[\\/]/).slice(0, -1)) assert.ok(!ignored.includes(dir), `${f} would be left out of the deployment`);

console.log("r5 optimize checks passed");
