// Checks the round 3 pacing helpers: switch gating, the loading plan
// and the dark-lamp guard.
import assert from "node:assert/strict";
import { source } from "./test-source.mjs";

const { smoothEnabled } = await source("smooth-switch");
assert.equal(smoothEnabled(""), true);
for (const off of ["?smooth=0", "?gfx=1", "?gfx=0"]) assert.equal(smoothEnabled(off), false, off);

const { loadFeatures, loadPlan } = await source("smooth-loading");
for (const mobile of [false, true]) {
  const plan = loadPlan(loadFeatures(mobile, ""));
  const ids = plan.map(task => task[0]);
  assert.equal(new Set(ids).size, ids.length, "Unique loading tasks");
  for (const id of ["decode", "forest", "sky", "road", "shaders", "bake", "ground", "stand", "upload", "warm", "first"])
    assert(ids.includes(id), id);
  for (const [, cost, title, note] of plan) assert(cost > 0 && title && note);
}

const cost = search => loadPlan(loadFeatures(false, search)).find(task => task[0] === "verge")[1];
assert(cost("") > cost("?shrubs=0"), "Shrub growth has its share of the bar");

const { skipDarkLamps } = await source("smooth-lights");
const guarded = skipDarkLamps("void main(){\n#include <lights_fragment_begin>\n}");
assert(guarded.includes("if (spotLight.color != vec3(0.)) {"));
assert.equal(guarded.split("{").length, guarded.split("}").length, "Balanced braces");
const custom = "#define RE_Direct somethingNew\n#include <lights_fragment_begin>";
assert.equal(skipDarkLamps(custom), custom, "Unknown shading is left alone");

console.log("smooth-check passed");
