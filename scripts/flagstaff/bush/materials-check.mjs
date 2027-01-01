// node scripts/flagstaff/bush/materials-check.mjs
import assert from "node:assert/strict";
import { load } from "./materials-load.mjs";

const T = await load("lead-types");
const { bushMaterials } = await load("materials");
const { slotForms, forms, barkRecipes } = await load("materials-species");
const { bakeBark } = await load("materials-bark");

const t0 = performance.now(), m = await bushMaterials(), ms = performance.now() - t0;
assert.equal(await bushMaterials(), m, "built once");
if (T.FORMS) assert.deepEqual(slotForms, T.FORMS, "forms match the contract");

const lin = Float32Array.from({ length: 256 }, (_, i) => { const c = i / 255; return c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4; });
const A = m.sprites.albedo, N = m.sprites.normal;
const bytes = [A, N, ...m.bark.albedo, ...m.bark.normal].reduce((s, p) => s + p.data.length, 0);
assert.ok(bytes * 4 / 3 <= 24 * 1048576, `texture memory ${bytes / 1048576} MB`);

const rects = new Map();
for (const [s, list] of slotForms.entries()) for (const form of list) for (const age of [.1, .5, 1]) {
  const plant = { species: s, form, age, vigor: 1 - age * .8 };
  const parts = m.partsFor(plant);
  assert.equal(parts.length, T.PART_COUNT);
  parts.forEach((p, k) => {
    const tag = `${form} part ${k}`;
    for (const c of [p.albedo, p.albedo2, p.texelMean]) assert.ok(c.every(v => v > 0 && v <= 1), `${tag} colour ${c}`);
    for (const v of [p.roughness, p.transmission, p.specular]) assert.ok(v >= 0 && v <= 1, `${tag} scalar ${v}`);
    if (k <= T.PART.dead) {
      assert.equal(p.transmission, 0, `${tag} opaque`); assert.ok(p.tile > 0 && !p.sprites.length);
      const l = m.barkLayerFor(plant, k); assert.ok(l >= 0 && l < m.bark.albedo.length);
    } else {
      assert.ok(p.sprites.length > 0 && p.coverage.every(c => c > .05 && c < .95), `${tag} coverage ${p.coverage}`);
      for (const r of p.sprites) { assert.ok(r[0] >= 0 && r[1] >= 0 && r[0] + r[2] <= 1 && r[1] + r[3] <= 1); rects.set(r.join(), r); }
    }
  });
}
assert.equal(m.partsFor({ species: 3, form: "nonsense" }), m.parts(3));

// Juniper sprays are full, and keep solid shoots and open notches at
// the 24 x 24 resolution of the distant bake.
for (const form of ["commonjuniper", "rockjuniper"]) {
  const p = m.partsFor({ species: 6, form })[T.PART.leaf];
  assert.ok(p.transmission < .35 && p.texelMean[1] > .09 && p.texelMean[1] < .16, `${form} foliage`);
  for (const [u, v, du, dv] of p.sprites) {
    let solid = 0, open = 0, sum = 0;
    for (let j = 0; j < 24; j++) for (let i = 0; i < 24; i++) {
      let a = 0;
      for (let q = 0; q < 16; q++) a += A.data[4 * (Math.floor((v + dv * (j + (q >> 2) / 4 + .125) / 24) * A.height) * A.width + Math.floor((u + du * (i + (q & 3) / 4 + .125) / 24) * A.width)) + 3] / 4080;
      sum += a; if (a > .75) solid++; if (a < .1) open++;
    }
    assert.ok(sum / 576 > .5 && sum / 576 < .7 && solid > 120 && open > 60, `${form} spray ${sum / 576} ${solid} ${open}`);
  }
}

// Sprites never overlap.
const boxes = [...rects.values()].map(([u, v, w, h]) => [u * A.width, v * A.height, (u + w) * A.width, (v + h) * A.height].map(Math.round));
boxes.forEach((a, i) => boxes.slice(i + 1).forEach(b => assert.ok(a[2] <= b[0] || b[2] <= a[0] || a[3] <= b[1] || b[3] <= a[1], "overlap")));

// Bark means hold and tiles wrap without a visible seam.
m.bark.albedo.forEach((p, l) => {
  const n = p.width, d = p.data, mean = [0, 0, 0];
  for (let i = 0; i < n * n; i++) for (let c = 0; c < 3; c++) mean[c] += lin[d[i * 4 + c]] / (n * n);
  mean.forEach((v, c) => assert.ok(Math.abs(v / m.barkMeans[l][c] - 1) < .04, `${barkRecipes[l].name} mean`));
  const diff = (f) => { let s = 0; for (let i = 0; i < n; i++) { const [a, b] = f(i); s += Math.abs(d[a * 4 + 1] - d[b * 4 + 1]); } return s / n; };
  const inX = diff(i => [i * n + 100, i * n + 101]), seamX = diff(i => [i * n + n - 1, i * n]);
  const inY = diff(i => [100 * n + i, 101 * n + i]), seamY = diff(i => [(n - 1) * n + i, i]);
  assert.ok(seamX < inX * 3 + 6 && seamY < inY * 3 + 6, `${barkRecipes[l].name} seam ${seamX}/${inX} ${seamY}/${inY}`);
});
assert.deepEqual(bakeBark(barkRecipes[2], 256).albedo.data, m.bark.albedo[2].data, "deterministic");

// Mips keep coverage.
const cover = p => { let s = 0; for (let i = 3; i < p.data.length; i += 4) s += p.data[i]; return s / (p.data.length / 4); };
const share = p => { let s = 0; for (let i = 3; i < p.data.length; i += 4) if (p.data[i] >= 127.5) s++; return s / (p.data.length / 4); };
const plain = m.spriteMips(), kept = m.spriteMips(.5);
assert.equal(plain.albedo.at(-1).width, 1);
assert.ok(Math.abs(cover(plain.albedo[3]) - cover(A)) < 2, "mean coverage");
assert.ok(Math.abs(share(kept.albedo[3]) - share(A)) < .03, "cutout coverage");

// Every card growth emits has a sprite.
let checked = 0;
try {
  const { growBushes } = await load("growth");
  for (const p of growBushes().plants) {
    if (p.form) assert.ok(forms[p.form], p.form);
    const parts = m.partsFor(p);
    for (let o = 0; o < p.cards.length; o += T.CARD) assert.ok(parts[p.cards[o + T.C.part]].sprites.length, `${p.form} card ${p.cards[o + T.C.part]}`);
    // Ramps fitted to one plant stay plausible over the hues it uses.
    if (forms[p.form]?.tips) {
      const t = parts[T.PART.twig]; let red = 0, n = 0, cool = 0;
      for (let o = 0; o < p.seg.length; o += T.SEG) if (p.seg[o + T.S.part] === T.PART.twig) {
        const h = p.seg[o + T.S.hue], [r, g] = [0, 1].map(c => t.albedo[c] + (t.albedo2[c] - t.albedo[c]) * h);
        n++; red += r / g; if (r < g * .97) cool++;
      }
      if (n) assert.ok(cool / n < .15 && red / n > 1.1 && red / n < 2.6, `${p.form} twig ramp ${red / n} ${cool / n}`);
    }
    checked++;
  }
} catch (e) { if (e.code !== "ERR_MODULE_NOT_FOUND") throw e; }

console.log(`materials ok: ${Math.round(ms)} ms, ${(bytes / 1048576).toFixed(1)} MB (${(bytes * 4 / 3 / 1048576).toFixed(1)} with mips), atlas ${A.width}x${A.height}, ${boxes.length} sprites, ${m.bark.albedo.length} bark layers, ${checked} plants`);
