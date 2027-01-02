// node scripts/flagstaff/r5/surface-check.mjs
// Switches, generated GLSL and material hooks. surface-gpu.mjs runs the GLSL itself.
import assert from "node:assert/strict";
import * as THREE from "three";
import { load } from "./surface-load.mjs";

const { surfaceEnabled, surfaceGlsl, surfacePresets, surfaceSun, surfaceMaterial } = await load();

assert.equal(surfaceEnabled(""), true);
assert.equal(surfaceEnabled("?r5=1&m=20"), true);
for (const q of ["?r5=0", "?surface=0", "?gfx=0", "?gfx=1"]) assert.equal(surfaceEnabled(q), false, q);

for (const o of [{}, { mobile: true }, { steps: 0, shadowSteps: 0 }, { steps: 1, shadowSteps: 1, height: "a" }, { arrays: false, span: .1, cells: 3 }, { steps: NaN, cells: Infinity }]) {
  const g = surfaceGlsl(o);
  assert.ok(!/NaN|Infinity|undefined|\$\{/.test(g), JSON.stringify(o));
  assert.ok(!/\buniform\b|\bvarying\b|dFd|fwidth|texture2D\(/.test(g), "no bindings or implicit derivatives");
  for (const fn of ["r5Fade", "r5Frame", "r5Ground", "r5Tiles", "r5Plain", "r5Trace", "r5Sample", "r5Normal", "r5Shadow", "r5MicroShadow", "r5SunVisibility"])
    assert.ok(g.includes(fn + "("), fn);
  assert.equal(g.split("{").length, g.split("}").length);
  assert.equal(g.includes("sampler2DArray"), o.arrays !== false);
}

for (const [name, p] of Object.entries(surfacePresets)) {
  assert.ok(p.depth > 0 && p.depth < .5 && p.fade[0] < p.fade[1], name);
  for (const k of ["rotation", "shadow", "micro"]) assert.ok(p[k] >= 0 && p[k] <= 1, name);
}

// The sun hook lands in the directional loop, before any guard on the call.
const base = THREE.ShaderLib.standard.fragmentShader;
for (const src of [base, base.replace("#include <lights_fragment_begin>", () =>
  THREE.ShaderChunk.lights_fragment_begin.replaceAll("RE_Direct( directLight,", "if (directLight.color != vec3(0.)) RE_Direct( directLight,"))]) {
  const out = surfaceSun(src, "MARK;");
  const at = out.indexOf("MARK;");
  assert.ok(at > out.indexOf("getDirectionalLightInfo(") && at > out.indexOf("getShadow( directionalShadowMap"));
  assert.match(out.slice(at, at + 120), /^MARK;\n}\n\s*(if \(directLight\.color != vec3\(0\.\)\) )?RE_Direct\(/);
}
assert.equal(surfaceSun("void main(){}", "MARK;"), "void main(){}");

const make = () => { const arm = new THREE.Texture(); return new THREE.MeshStandardMaterial({ map: new THREE.Texture(), normalMap: new THREE.Texture(), roughnessMap: arm, metalnessMap: arm }); };
const off = make(), hook = off.onBeforeCompile;
surfaceMaterial(off, { tileMetres: 2, enabled: false });
assert.equal(off.onBeforeCompile, hook);
const bare = new THREE.MeshStandardMaterial();
surfaceMaterial(bare, { tileMetres: 2, enabled: true });
assert.equal(bare.onBeforeCompile, hook);

const on = make();
let chained = false;
on.onBeforeCompile = () => { chained = true; };
surfaceMaterial(on, { preset: "rock", tileMetres: 2, enabled: true });
const shader = { uniforms: {}, vertexShader: THREE.ShaderLib.standard.vertexShader, fragmentShader: base };
on.onBeforeCompile(shader, null);
assert.ok(chained);
assert.equal(shader.fragmentShader.split("#include <normal_fragment_begin>").length, 2);
assert.ok(shader.fragmentShader.indexOf("#include <normal_fragment_begin>") < shader.fragmentShader.indexOf("r5Trace(roughnessMap"));
assert.ok(!shader.fragmentShader.includes("#include <metalnessmap_fragment>"));
assert.notEqual(on.customProgramCacheKey(), surfaceMaterial(make(), { preset: "soil", tileMetres: 2, enabled: true }).customProgramCacheKey());
console.log("surface ok");
