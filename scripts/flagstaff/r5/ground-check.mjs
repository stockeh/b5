// node scripts/flagstaff/r5/ground-check.mjs
// Round 5 ground: gating, assets, shared fields, grass fade, debris
// placement and the edits to the terrain shader.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import * as THREE from "three";
import { root, source } from "../test-source.mjs";

const src = name => readFileSync(new URL(`../../../components/flagstaff/${name}.ts`, import.meta.url), "utf8");
const field = await source("r5/ground-field");
const macro = await source("r5/ground-macro");
const scans = await source("r5/ground-scans");
const shapes = await source("r5/ground-shapes");
const sward = await source("r5/ground-sward");
const debris = await source("r5/ground-debris");
const tufts = await source("r5/ground-tufts");
const cover = await source("r5/ground-cover");
const terrain = await source("r5/ground-terrain");
const { groundStream, REC } = await source("r5/ground-stream");
const { r5Enabled } = await source("r5/optimize-switch");

// Gating: phones and headless worlds keep the earlier ground.
for (const q of ["?r5=0", "?gfx=0", "?ground=0"]) assert.equal(r5Enabled("ground", q), false, q);
for (const world of [{ mobile: true, renderer: { isWebGLRenderer: true } }, { mobile: false }]) {
  assert.equal(scans.groundActive(world), false);
  assert.equal(scans.prefetchGround(world), undefined);
  assert.equal(scans.groundLayers(world), 0);
  const base = ["f", "s"];
  assert.equal(await terrain.groundTerrain(world, base), base);
  assert.equal(terrain.groundLive(world, "s"), "s");
  assert.equal(terrain.groundDirect(world), undefined);
  assert.equal(await cover.groundCover(world, null, undefined, 0, () => 0), null);
  const list = [];
  assert.equal(cover.enrichVerge(world, list, 0, 0, 8, () => null), list);
}

// Assets exist and fit the download budget.
const file = url => new URL("." + url, root);
const urls = [...scans.GROUND_SCANS.map(scans.groundScanUrl), sward.SWARD_URL,
  ...debris.DEBRIS_SETS.flatMap(s => ["color", "normal", "arm"].map(m => `/flagstaff/r5/${s}-${m}.webp`))];
const bytes = urls.reduce((n, u) => n + statSync(file(u)).size, 0);
assert.ok(bytes < 8e6, `download ${bytes}`);
const listed = new Set(urls.map(u => u.split("/").pop()));
for (const f of readdirSync(file("/flagstaff/r5/"))) if (f.startsWith("ground-")) assert.ok(listed.has(f), `unused ${f}`);

// Shared fields.
const mean = (fn, n = 400) => { let s = 0; for (let i = 0; i < n; i++) s += fn(-3000 + (i * 137.3) % 3000, 300 + (i * 911.7) % 7000); return s / n; };
for (const fn of [field.g5Drift, field.g5Warm, field.g5Tone, field.g9Region, field.g9Belt]) {
  const m = mean(fn);
  assert.ok(m > .4 && m < .6, `${fn.name} mean ${m}`);
  assert.equal(fn(-123.4, 2345.6), fn(-123.4, 2345.6));
}
// The GLSL copies carry the same salts and weights.
for (const salt of [1, 2, 3, 4, 5, 6, 7, 81, 83, 91, 92, 93, 94, 95, 96]) assert.ok(field.g5FieldGlsl.includes(`, ${salt}u)`), `salt ${salt}`);
const region = (text, re) => [...text.match(re)[0].matchAll(/(\.\d+) \* g5Noise\([^/]+\/ (\d+)/g)].map(m => m[1] + "/" + m[2]).join();
const code = src("r5/ground-field");
assert.equal(region(code, /return [^;]*, 91\)[^;]*/), region(field.g5FieldGlsl, /return [^;]*, 91u\)[^;]*/));
assert.equal(region(code, /=> [^;]*, 94\)[^;]*/), region(field.g5FieldGlsl, /float g9Belt[^;]*/));
const dry = text => text.match(/[\d.]+ \* \(region[^;]*?\)/)[0];
assert.equal(dry(code), dry(field.g5FieldGlsl));

// The hillside tint stays restrained.
for (const d of [-1, -.5, 0, .5, 1]) for (const b of [0, .5, 1]) {
  const t = field.g9Tint(d, b);
  assert.ok(t.every(v => v > .6 && v < 1.3), `tint ${t}`);
  assert.ok(Math.max(...t) / Math.min(...t) < 1.2, `hue ${t}`);
}
const hills = (x, z) => 1800 + 20 * Math.sin(x / 90) + 10 * Math.cos(z / 60);
const land9 = macro.landform(hills);
for (let i = 0; i < 200; i++) {
  const l = land9(-500 + i * 3.1, 2000 + i * 1.7);
  assert.ok(l.dry >= -1 && l.dry <= 1 && l.tint.every(Number.isFinite));
}

// Grass fade: about 4 m of travel near 15 m, and culling keeps every visible card.
const rank = sward.swardReach(15) - .2 * (14 / 15) ** 1.4;
let d0 = 5, d1 = 5;
while (sward.swardAlive(d0, rank) >= 1) d0 += .05;
while (sward.swardAlive(d1, rank) > 0) d1 += .05;
assert.ok(d1 - d0 > 3 && d1 - d0 < 6, `fade ${d1 - d0}`);
for (let d = 0; d < 80; d += 1.3) {
  assert.equal(sward.swardAlive(d, sward.swardReach(d) + 1e-6), 0);
  assert.ok(sward.swardReach(d + 1) <= sward.swardReach(d) + 1e-9);
}
for (let d = 5; d < 60; d += .7) {
  const k = debris.debrisKeep(d);
  if (k > 0 && k < 1 && k !== .5) assert.ok(Math.abs(debris.debrisReach(k) - d) < 1e-6, `debris keep at ${d}`);
}

// A straight road along z at x = 0, on a gentle slope.
const height = (x, z) => 1900 + .15 * Math.abs(x) + .5 * Math.sin(z / 7);
const camera = new THREE.PerspectiveCamera(60, 16 / 9, .1, 1000);
camera.position.set(0, 1902, 2000);
camera.lookAt(0, 1902, 2100);
camera.updateMatrixWorld();
const world = {
  camera, height, scene: new THREE.Scene(), wetness: { value: 0 }, windTime: { value: 0 }, sunDirection: new THREE.Vector3(.3, .8, .2).normalize(),
  nearest: (x, z) => ({ s: z, distance: Math.abs(x), lateral: x }),
  sample: s => ({ x: 0, y: 1900, z: s, dx: 0, dz: 1 }),
};
const habitat = (shade = .1) => ({
  world, ground: height, clearOf: () => true,
  sample: (x, z) => Math.abs(x) < 5 ? null : {
    y: height(x, z), gx: .15 * Math.sign(x), gz: 0, slope: .15, s: z, distance: Math.abs(x), side: Math.sign(x), rise: 0,
    wet: .5, sun: .6, shade, snow: 0, grass: .8, brush: .4, meadow: 0, foothill: 1,
  },
});
const ground = (x, z, slope) => { if (slope) { slope.x = .15 * Math.sign(x); slope.z = 0; } return height(x, z); };
const open = habitat(), wooded = habitat(.25);
const crowns = (x0, z0) => [x0 + 4, z0 + 4, 14, 6];

function records(a, check) {
  assert.equal(a.length % REC, 0);
  let last = -1;
  for (let k = 0; k < a.length; k += REC) {
    for (let i = 0; i < REC; i++) assert.ok(Number.isFinite(a[k + i]));
    assert.ok(a[k + 12] > last && a[k + 12] < 1, "ascending rank");
    last = a[k + 12];
    check(a.subarray(k, k + REC));
  }
  return a.length / REC;
}
let grass = 0, litter = 0;
for (let j = 240; j < 260; j++) for (const i of [-2, -1, 0, 1]) {
  const g = sward.plantSward(open, ground, i, j, 1.01);
  grass += records(g, r => { assert.ok(Math.abs(r[0]) >= 5.2); assert.ok(r[3] >= 0 && r[3] < 16 && r[4] > 0 && r[5] > 0); });
  const part = sward.plantSward(open, ground, i, j, .35);
  assert.deepEqual(part, g.subarray(0, part.length), "partial cells are a prefix");
  const l = debris.plantDebris(wooded, ground, crowns, i, j);
  litter += records(l, r => { assert.ok(Math.abs(r[0]) - .55 * r[4] >= debris.DEBRIS_CLEAR - 1e-3); assert.ok(r[7] >= 0 && r[7] < shapes.SHAPE_COUNT); });
  assert.deepEqual(l, debris.plantDebris(wooded, ground, crowns, i, j));
}
assert.ok(grass > 500, `grass ${grass}`);
assert.ok(litter > 200, `litter ${litter}`);

const make = (type, x, y, z, _a, _b, sx, sy, sz, r, g, b, reach) => ({ type, position: new THREE.Vector3(x, y, z), scale: new THREE.Vector3(sx, sy, sz), tint: new THREE.Color(r, g, b), reach });
let grown = 0;
for (let j = 0; j < 20; j++) for (const t of tufts.enrichTufts(open, [], 0, 2000 + 8 * j, 8, make)) {
  grown++;
  assert.ok(t.position.x >= 4.9 && t.scale.y > 0 && Number.isFinite(t.tint.r));
}
assert.ok(grown > 20, `tufts ${grown}`);

// Debris shapes.
for (const d of shapes.DETAIL) {
  const n = shapes.shapeVerts(d), idx = shapes.shapeIndex(d), data = shapes.buildShapes(d);
  assert.equal(data.length, n * shapes.TEXELS * 4 * shapes.SHAPE_COUNT);
  assert.ok(idx.every(i => i < n) && data.every(Number.isFinite));
  for (let s = 0; s < shapes.SHAPE_COUNT; s++) {
    let span = 0;
    for (let v = 0; v < n; v++) span = Math.max(span, Math.abs(data[(s * n + v) * 12]));
    assert.ok(span > .2 && span < 1, `shape ${s} span ${span}`);
  }
}

// Streaming.
const holder = new THREE.InstancedMesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial(), 3000);
const stream = groundStream(world, holder, { cell: 8, reach: 70, capacity: 3000, sorted: true, keep: sward.swardReach, make: (i, j, u) => sward.plantSward(open, ground, i, j, u) });
stream.update(undefined, true);
assert.ok(holder.count > 100 && holder.count <= 3000);
const A = holder.instanceMatrix.array, far = k => Math.hypot(A[k * 16] - camera.position.x, A[k * 16 + 2] - camera.position.z);
assert.ok(far(0) > far(holder.count - 1), "back to front");

// Materials build their shaders.
const glsl = s => {
  assert.ok(!/NaN|Infinity|undefined|\[object/.test(s));
  assert.equal(s.split("{").length, s.split("}").length);
};
const compile = (m, lib) => {
  const sh = { uniforms: {}, vertexShader: THREE.ShaderLib[lib].vertexShader, fragmentShader: THREE.ShaderLib[lib].fragmentShader };
  m.onBeforeCompile(sh, null);
  assert.ok(!sh.vertexShader.includes("#include <project_vertex>"));
  glsl(sh.vertexShader); glsl(sh.fragmentShader);
  return sh;
};
sward.sward(world, open, ground, new THREE.Texture()).update(0, undefined, true);
const sw = compile(world.scene.getObjectByName("Ground sward").material, "lambert");
assert.ok(sw.vertexShader.includes("gWin") && sw.fragmentShader.includes("RE_Direct_G5"));
const maps = { color: new THREE.Texture(), normal: new THREE.Texture(), arm: new THREE.Texture() };
const layer = debris.debris(world, wooded, ground, [maps, new DataView(new ArrayBuffer(0))]);
layer.update(0, undefined, true);
compile(world.scene.getObjectByName("Ground debris").material, "standard");
const decal = compile(world.scene.getObjectByName("Ground debris shade").material, "lambert").fragmentShader;
assert.ok(decal.indexOf("discard;") > 0 && decal.indexOf("discard;") < decal.indexOf("#include <lights_fragment_begin>"));
layer.dispose();

// Terrain edits land inside the block the cache bakes.
const { distantGrass } = await source("distant-grass");
const { distantRidges } = await source("ridge-light");
const { groundShader } = await source("terrain-gfx");
const { landformGround } = await source("landform-gfx");
const { gravelShader } = await source("gravel-shader");
const { cliffShader } = await source("terrain-material");
const material = src("terrain-material");
const template = head => new Function("distantGrass", "distantRidges", "gravelShader",
  "return `" + material.split(head + "/* glsl */ `")[1].split("`;")[0] + "`;")(distantGrass, distantRidges, gravelShader);
const [head, baked] = landformGround(groundShader(cliffShader + template("const functions = cliffShader + "), template("const shade = ")));
const [fns, edited] = terrain.groundTerrainEdits(scans.groundConstants(7), head, baked);
glsl(fns); glsl(edited);
const samplers = s => (s.match(/uniform\s+(?:\w+\s+)?sampler/g) ?? []).length;
assert.equal(samplers(fns + edited), samplers(head + baked), "no new samplers");
const from = edited.indexOf("if (farBlend < 1.) {"), to = edited.indexOf(distantGrass);
assert.ok(from > 0 && to > from);
for (const mark of ["float g5Mat", "float g9Soil", "float g2Mat", "float g9Far"]) {
  const at = edited.indexOf(mark);
  assert.ok(at > from && at < to, mark);
}
for (const id of scans.GROUND_SCANS) assert.ok((edited + macro.g9Fns).includes("G5_" + id.replace("-", "_").toUpperCase()), id);
glsl(terrain.groundLiveEdits(edited));

// Close ground: the direct path drops the baked layers, and the hooks
// into the cache still find their anchors.
const near = await source("r5/ground-near");
const lean = terrain.groundLeanEdits(baked);
glsl(lean);
assert.ok(lean.includes("if (farBlend < 1.) {") && lean.includes(distantGrass));
for (const mark of ["g5Mat", "g9Soil", "g2Mat", "g5Rec"]) assert.ok(!lean.includes(mark), mark);
const rec = edited.indexOf("vec2 g5Rec");
assert.ok(rec > from && rec < edited.indexOf("ambient = mix(mix(ambient*surfaceAO"));
glsl(near.groundBakeClass);
const cache = src("terrain-cache");
for (const k of ["const SIZE = 1536;", "const LEVELS = 5;", "const TEXEL = 1 / 64;", "const ROOT_LEVELS = 3;"]) assert.ok(cache.includes(k), k);
assert.ok(cache.includes("if (u.a > .2)"));
const live = cache.split("const live = /* glsl */ `")[1].split("`;")[0];
assert.ok(near.groundNear(live).includes("g5Near"));
assert.ok(head.includes("void bankFrame(") && baked.includes("vec3 worldDx") && head.includes("vec3 orthophoto("));

console.log(`ground ok (${grass} cards, ${litter} pieces, ${grown} tufts, ${(bytes / 1e6).toFixed(1)} MB)`);
