// Checks the round 5 level-of-detail smoothing: gating, the canopy
// shadow match, the bush bed fade, the car's sun test and rock morphs.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { root, source } from "../test-source.mjs";

const { r5Enabled } = await source("r5/optimize-switch");
assert.equal(r5Enabled("popping", ""), true);
for (const off of ["?popping=0", "?r5=0", "?gfx=0", "?gfx=1"]) assert.equal(r5Enabled("popping", off), false, off);

const P = await source("r5/popping");
const live = { mobile: false, renderer: { isWebGLRenderer: true } };
const sunlight = readFileSync(new URL("../../../components/flagstaff/sunlight.ts", import.meta.url), "utf8");
const matched = P.matchCanopyShadow(sunlight, live);
assert(matched.includes("r5Gain"), "Canopy handoff anchor found");
assert.equal(P.matchCanopyShadow(sunlight, { ...live, mobile: true }), sunlight);
assert.equal(P.matchCanopyShadow(sunlight, { mobile: false }), sunlight);
assert.equal(P.matchCanopyShadow("void main(){}", live), "void main(){}");
assert(P.canopyGain(.2) > P.canopyGain(.5) && P.canopyGain(.5) > P.canopyGain(.8));
assert.equal(P.bakedMatch(1), 1); assert.equal(P.bakedMatch(0), 0);
for (const y of [-1, 0, .5, 1]) assert(Number.isFinite(P.canopyGain(y)));

const { shrubBeds } = await source("undergrowth-ground");
assert(P.fadeBeds(shrubBeds, 52).includes("52.000"), "Beds fade before the rim");
for (const [world, on] of [[live, true], [{ ...live, mobile: true }, false], [{ mobile: false }, false]]) {
  const scene = new THREE.Scene(), geometry = new THREE.BufferGeometry(), material = new THREE.MeshStandardMaterial();
  geometry.setAttribute("parentCell", new THREE.BufferAttribute(new Float32Array(4), 4));
  scene.add(new THREE.Mesh(geometry, material));
  material.onBeforeCompile = shader => { shader.fragmentShader += shrubBeds; };
  P.fadeTerrainBeds({ ...world, scene }, 52);
  const shader = { fragmentShader: "" };
  material.onBeforeCompile(shader);
  assert.equal(shader.fragmentShader.includes("52.000"), on, "Bed fade is desktop only");
}

// Walking a crown past the sun ray changes its share gradually.
let prev = 0, worst = 0;
for (let y = 0; y < 14; y += .05) {
  const v = P.crownBlocks(20, y, 0, 20, 3, 12, 70);
  assert(v >= 0 && v <= 1);
  worst = Math.max(worst, Math.abs(v - prev)); prev = v;
}
assert(worst < .05, "Sun share jumped " + worst);
assert.equal(P.crownBlocks(20, 7, 0, 20, 3, 12, 70), 1);
assert.equal(P.crownBlocks(60, 7, 0, 70, 3, 12, 70), 0);

const R = await source("r5/popping-rocks");
const { lodReady } = await source("landform-lod");
const { bakedRockLod } = await source("baked-assets");
await lodReady();
assert(R.morphVertex(THREE.ShaderLib.standard.vertexShader), "Morph anchors found");
const bytes = readFileSync(new URL("flagstaff/rocks.glb", root));
const { scene } = await new GLTFLoader().parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), "");
for (const asset of scene.children) {
  const g = asset.geometry; g.computeBoundingSphere(); g.computeBoundingBox();
  const far = bakedRockLod(asset);
  if (!far) continue;
  const mid = R.nestedMiddle(g, far);
  assert(mid, asset.name + " has a nested middle level");
  const pos = g.attributes.position, key = i => [pos.getX(i), pos.getY(i), pos.getZ(i)].join();
  const kept = new Set(Array.from(mid.geometry.index.array, key));
  for (const i of far.index.array) assert(kept.has(key(i)), "Middle level keeps distant vertices");
  for (const [fine, coarse] of [[g, mid.geometry], [mid.geometry, far]]) {
    const t = R.morphTargets(fine, coarse), seen = new Map();
    for (const i of new Set(fine.index.array)) {
      const at = Array.from(t.pos.subarray(3 * i, 3 * i + 3));
      assert(at.every(Number.isFinite) && t.ao[i] > 0 && t.ao[i] <= 1.001);
      assert(Math.abs(Math.hypot(...t.nor.subarray(3 * i, 3 * i + 3)) - 1) < 1e-3);
      assert(Math.hypot(at[0] - pos.getX(i), at[1] - pos.getY(i), at[2] - pos.getZ(i)) < .1, "Short morph");
      const k = key(i);
      if (seen.has(k)) assert.deepEqual(at, seen.get(k), "Seam opened"); else seen.set(k, at);
    }
  }
}
console.log("popping-check passed");
