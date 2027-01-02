// Checks the wide tree shadow map: gating, its shader anchors and that the
// survey lookups stay inside the survey's share of the shared texture.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as THREE from "three";
import { source } from "../test-source.mjs";

const { r5Enabled } = await source("r5/optimize-switch");
assert.equal(r5Enabled("popping", "?r5=0"), false);

const H = await source("r5/handoff");
const renderer = {
  isWebGLRenderer: true, capabilities: { maxTextureSize: 16384 }, initTexture() {}, copies: 0,
  copyTextureToTexture() { this.copies++; },
};
const world = { mobile: false, renderer };
assert.equal(H.handoffActive(world), true);
assert.equal(H.handoffActive({ ...world, mobile: true }), false, "Mobile keeps its look");

const survey = () => {
  const t = new THREE.DataTexture(new Uint8Array(2048 * 1024 * 2), 2048, 1024, THREE.RGFormat);
  t.userData.bounds = new THREE.Vector4(-10, -20, 4096, 2048);
  return t;
};
const canopy = survey(), atlas = H.shadeAtlas(world, canopy);
assert(atlas, "Atlas made on desktop");
assert.equal(atlas.rows, 1024);
assert.equal(atlas.texture.image.height, 1024 + 2048);
assert.equal(atlas.bounds.w, 2048 * 3, "Survey keeps its scale on the ground");
assert.equal(canopy.userData.bounds.w, 2048, "Source bounds are untouched");
assert.equal(H.shadeAtlas(world, canopy), atlas, "One atlas per survey");
assert.equal(renderer.copies, 1);
assert.equal(H.shadeAtlas({ ...world, mobile: true }, survey()), null);
assert.equal(H.shadeAtlas({ ...world, renderer: { ...renderer, capabilities: { maxTextureSize: 2048 } } }, survey()), null);

// The receiver in sunlight.ts still has every line the map hooks into.
const sunlight = readFileSync(new URL("../../../components/flagstaff/sunlight.ts", import.meta.url), "utf8");
const shader = { uniforms: {}, fragmentShader: sunlight + "\nvoid main() {\n}" };
H.bindHandoff(atlas, shader);
for (const part of ["float farTrees(", "farTrees(range, farWeight)", "farDx = dFdx", "min(uv,vec2(1., "]) assert(shader.fragmentShader.includes(part), part);
assert.equal(shader.uniforms.crownShadow.value, atlas.texture);
assert.equal(shader.uniforms.farState.value.x, 0, "Off until first drawn");
const leaves = { uniforms: {}, fragmentShader: sunlight + "\nvoid main() {\n}" };
H.bindHandoff(atlas, leaves, true);
assert(leaves.fragmentShader.includes("min(uv,vec2(1., ") && !leaves.fragmentShader.includes("farTrees"), "Cutouts only follow the survey");
assert.equal(leaves.uniforms.crownShadow.value, atlas.texture);
const plain = { uniforms: {}, fragmentShader: "void main() {}" };
H.bindHandoff(atlas, plain);
assert.equal(plain.fragmentShader, "void main() {}", "Other shaders are left alone");
H.bindHandoff(null, plain);
const bake = { uniforms: { crownShadow: { value: canopy }, crownBounds: { value: canopy.userData.bounds } }, fragmentShader: "vec2 margin = min(shadowUV, 1. - shadowUV);" };
H.shareAtlas(world, bake);
assert.equal(bake.uniforms.crownShadow.value, atlas.texture, "The cache bake shares the atlas");
assert(bake.fragmentShader.includes("vec2(1., "));
assert(readFileSync(new URL("../../../components/flagstaff/terrain-cache.ts", import.meta.url), "utf8").includes("shareAtlas(world, bakeMaterial)"));
console.log("handoff checks passed");
