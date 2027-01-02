// node scripts/flagstaff/r5/scenery-check.mjs
// Round 5 scenery: shader hooks still find their anchors, reshaped pines
// stay inside the impostor tile and the triangle budget, and existing
// trunks stay where their collision posts are.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import * as THREE from "three";
import { root, source } from "../test-source.mjs";

const { r5Enabled } = await source("r5/optimize-switch");
const { sceneryActive } = await source("r5/scenery-common");
const { sceneryRock } = await source("r5/scenery-stone");
const { fleckField, sceneryCanopyCaster, sceneryLight } = await source("r5/scenery-light");
const { sceneryHabit, sceneryForest } = await source("r5/scenery-trees");
const { expandCanopyShadows } = await source("trees-canopy-shading");
const { canopyPine } = await source("trees-canopy");
const { surveyForest } = await source("forest");
const { canopyData } = await source("forest-shadows");
const { onSideRoad } = await source("road-junctions");
const { createCollisions } = await source("collisions");
const { outcrops } = await source("rocks");
const { survey } = await source("survey");

for (const q of ["?r5=0", "?scenery=0", "?gfx=0"]) assert.equal(r5Enabled("scenery", q), false, q);
globalThis.fetch = async (path) => new Response(readFileSync(new URL(path.slice(1), root)));
const data = await survey(new AbortController().signal);
const sun = new THREE.Vector3(.6, .5, .3).normalize();
const base = { ...data, mobile: false, camera: new THREE.PerspectiveCamera(51, 1.7, .24, 14500), scene: new THREE.Scene(),
  texture: () => new THREE.Texture(), wetness: { value: 0 }, sunDirection: sun, sky: { sun } };
const world = { ...base, renderer: { isWebGLRenderer: true }, collisions: createCollisions() };
const phone = { ...world, mobile: true };
assert.ok(sceneryActive(world) && !sceneryActive(phone) && !sceneryActive(base));

const shader = (kind) => ({ uniforms: {}, vertexShader: THREE.ShaderLib[kind].vertexShader, fragmentShader: THREE.ShaderLib[kind].fragmentShader });
const sane = (code) => {
  assert.ok(!/NaN|Infinity|undefined|\$\{/.test(code));
  assert.equal(code.split("{").length, code.split("}").length);
};

// Rock.
for (const map of ["color", "normal", "arm"]) assert.ok(existsSync(new URL(`flagstaff/r5/assets/cliff-blocky-${map}.webp`, root)));
await outcrops(base, new THREE.SpotLight(), new THREE.DirectionalLight());
const stone = base.scene.children.find(m => !m.castShadow).material;
await sceneryRock(world, stone, Promise.resolve({ color: new THREE.Texture(), normal: new THREE.Texture(), arm: new THREE.Texture() }));
assert.ok(stone.customProgramCacheKey().includes("/scenery-rock"), "Rock shader anchors moved");
const rock = shader("standard");
stone.onBeforeCompile(rock, world.renderer);
assert.ok(rock.uniforms.scnArm && rock.fragmentShader.includes("scnTiles"));
sane(rock.vertexShader); sane(rock.fragmentShader);

// Light.
const field = fleckField();
let open = 0;
for (let i = 0; i < field.length; i += 2) if (field[i] > 255 * .88) open++;
assert.ok(Math.abs(open / (field.length / 2) - .12) < .02, "Gap field is not equalised");
for (const [w, on] of [[world, true], [phone, false]]) {
  const depth = shader("depth");
  expandCanopyShadows(depth, 1.15);
  sceneryCanopyCaster(w, depth);
  assert.equal(depth.fragmentShader.includes("scnFleck"), on, "Canopy caster anchors moved");
  sane(depth.vertexShader); sane(depth.fragmentShader);
}
const { leanShadowFilter } = await source("shadow-filter");
const { indirectLight } = await source("ground-bounce");
const canopy = new THREE.DataTexture(new Uint8Array(8).fill(128), 2, 2, THREE.RGFormat);
canopy.userData.bounds = new THREE.Vector4(-100, -100, 200, 200);
const light = sceneryLight(world, () => ({ snow: 0, wetness: 0 }), canopy);
const lit = { uniforms: {}, vertexShader: "attribute float treeModel;", fragmentShader: leanShadowFilter + indirectLight };
light.bind(lit);
assert.ok(lit.fragmentShader.includes("scnReturn *"), "Shadow receiver anchors moved");
sane(lit.fragmentShader);
light.update(new THREE.Matrix4());
const back = lit.uniforms.scnReturn.value;
assert.ok(back.x > back.z && back.z > 0 && Number.isFinite(back.x));

// Clouds. The march is private to its module, so read it from source.
const { sceneryClouds } = await source("r5/scenery-clouds");
const volume = readFileSync(new URL("../components/flagstaff/clouds-volume.ts", root), "utf8");
assert.ok(volume.includes("fragmentShader: sceneryClouds(world, march)"));
const march = volume.slice(volume.indexOf("const march ="), volume.indexOf("interface Bake")).replace(/\$\{[^}]*\}/g, "1.");
const clouds = sceneryClouds(world, march);
assert.ok(clouds.includes("scnLobe"), "Cloud march anchors moved");
sane(clouds);
const taps = (code) => code.split("textureLod(").length + code.split("for (int").length;
assert.equal(taps(clouds), taps(march), "Cloud march gained samples");
assert.equal(sceneryClouds(phone, march), march);

// Tree forms.
const tris = (f) => (f.bark.index.count + f.sprays.index.count) / 3;
const cost = [[], []];
let reshaped = 0;
for (let i = 0; i < 9; i++) {
  assert.equal(sceneryHabit(phone, i), undefined);
  const habit = sceneryHabit(world, i);
  for (const k of [0, 1]) {
    if (k && !habit) { cost[1].push(cost[0][i]); continue; }
    const near = canopyPine(i, true, false, k ? habit : undefined), mid = canopyPine(i, false, false, k ? habit : undefined);
    cost[k].push([tris(near), tris(mid)]);
    if (!k) continue;
    reshaped++;
    for (const part of ["bark", "sprays"]) {
      assert.equal(near[part].userData.shadowCount, mid[part].userData.shadowCount);
      for (const a of Object.values(near[part].attributes)) for (let j = 0; j < a.count; j++) assert.ok(Number.isFinite(a.getX(j)));
    }
    const p = mid.sprays.attributes.position;
    for (let j = 0; j < p.count; j++) assert.ok(Math.hypot(p.getX(j), p.getZ(j)) < 5.2 && p.getY(j) < 13.2, "Crown leaves its impostor tile");
  }
}
assert.equal(reshaped, 9);

// Population.
assert.equal(sceneryForest(phone), null);
const cells = surveyForest(world, await canopyData(world));
const before = [...cells.values()].flat().map(t => ({ t, x: t.x, y: t.y, z: t.z, h: t.h, w: t.w, v: t.variant }));
const old = new Map(before.map(b => [b.t, b.v]));
const forest = sceneryForest(world);
forest.prepare(cells);
for (const b of before) assert.ok(b.t.x === b.x && b.t.y === b.y && b.t.z === b.z && b.t.h === b.h && b.t.w === b.w, "Surveyed tree moved");
const pines = [...cells.values()].flat().filter(t => t.species === "pine");
const added = pines.filter(t => !old.has(t));
assert.ok(added.length > 200 && added.length < 4000, added.length + " saplings");
for (const t of added) {
  assert.ok((world.nearest(t.x, t.z)?.distance ?? 99) >= 10 && !onSideRoad(t.x, t.z, 2), "Sapling on the road");
  assert.ok(Number.isFinite(t.y));
}
const m = new THREE.Matrix4(), c = new THREE.Color(1, 1, 1);
for (const t of pines) {
  m.identity(); c.setRGB(1, 1, 1);
  forest.apply(t, m, c);
  assert.ok(m.elements.every(Number.isFinite) && c.g > .6 && c.g < 1.4);
}
// Instance batches in forest.ts hold 96, 288 and 3072 per form.
let was = 0, now = 0;
for (let s = 0; s < world.length; s += 400) {
  const p = world.sample(s), far = Array(9).fill(0), mid = Array(9).fill(0), near = Array(9).fill(0);
  for (const t of pines) {
    const d = Math.hypot(t.x - p.x, t.z - p.z);
    if (d > 717) continue;
    far[t.variant]++;
    if (d > 125) continue;
    const close = d < 38, light = forest.apply(t, m.identity(), c);
    (close && !light ? near : mid)[t.variant]++;
    now += cost[1][t.variant][close && !light ? 0 : 1];
    if (old.has(t)) was += cost[0][old.get(t)][close ? 0 : 1];
  }
  assert.ok(Math.max(...far) < 2900 && Math.max(...mid) < 270 && Math.max(...near) < 90, "Tree batch near capacity");
}
assert.ok(now < was * 1.06, "Pine triangles grew " + (now / was).toFixed(3));
console.log(`scenery ok: ${added.length} saplings, pine triangles x${(now / was).toFixed(3)}`);
