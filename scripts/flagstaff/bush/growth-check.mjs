// Validates the generated shrub library against the bush contract.
import assert from "node:assert/strict";
import { source } from "../test-source.mjs";

const { growBushes, growShrub, growthSpecies } = await source("bush/growth");
const { SPECIES, FORMS, SEG, CARD, S, C, PART_COUNT } = await source("bush/lead-types");

const t0 = performance.now();
const lib = growBushes();
const ms = performance.now() - t0;
assert.equal(lib.species.length, SPECIES.length);
const forms = new Set();
let segs = 0, cards = 0, maxSeg = 0, maxCard = 0;
lib.bySpecies.forEach((list, id) => {
  assert.ok(list.length > 0);
  assert.equal(lib.species[id].name, SPECIES[id]);
  for (const i of list) {
    const p = lib.plants[i], tag = `${p.form}#${p.variant}`;
    assert.equal(p.species, id);
    assert.ok(FORMS[id].includes(p.form), tag); forms.add(p.form);
    assert.ok(p.seg.length > 0 && p.seg.length % SEG === 0 && p.cards.length % CARD === 0, tag);
    assert.ok(p.seg.every(Number.isFinite) && p.cards.every(Number.isFinite), `${tag} finite`);
    assert.ok(p.height > .1 && p.radius > .1 && p.roots.length, tag);
    let low = 1;
    for (let o = 0; o < p.seg.length; o += SEG) {
      const s = p.seg;
      assert.ok(s[o + S.r0] > 0 && s[o + S.r1] > 0, `${tag} radius`);
      assert.ok(s[o + S.part] < PART_COUNT && s[o + S.unit] < p.units && s[o + S.order] <= 3, tag);
      assert.ok(s[o + S.hue] >= 0 && s[o + S.hue] <= 1 && s[o + S.along] >= 0 && s[o + S.along] <= 1.001, tag);
      low = Math.min(low, s[o + 1]);
    }
    assert.ok(low < 0, `${tag} rooted below ground`);
    for (let o = 0; o < p.cards.length; o += CARD) assert.ok(p.cards[o + C.part] >= 3 && p.cards[o + C.part] < PART_COUNT && p.cards[o + C.unit] < p.units, tag);
    const ns = p.seg.length / SEG, nc = p.cards.length / CARD;
    assert.ok((p.skeleton ?? ns) <= 6000 && ns <= 11000 && nc <= 1500, `${tag} budget ${ns} ${nc}`);
    // Expanded sprays follow the skeleton in attachment order, with fine twigs.
    let o = (p.skeleton ?? ns) * SEG, tl = 0, ta = 0;
    for (const a of p.attachments ?? []) {
      const m = lib.modules[a.module].seg;
      assert.ok(Math.abs(p.seg[o] - a.at[0]) < 1e-3 && Math.abs(p.seg[o + 6] / m[6] - a.scale) < 1e-3, `${tag} spray layout`);
      for (const e = o + m.length; o < e; o += SEG) { const l = Math.hypot(p.seg[o + 3] - p.seg[o], p.seg[o + 4] - p.seg[o + 1], p.seg[o + 5] - p.seg[o + 2]); tl += l; ta += l * (p.seg[o + 6] + p.seg[o + 7]); }
    }
    assert.equal(o, p.seg.length);
    if (p.form.endsWith("juniper")) {
      // Juniper sprites are painted for these card sizes.
      let n = 0, len = 0;
      for (let k = 0; k < p.cards.length; k += CARD) if (p.cards[k + C.part] === 4) {
        const l = Math.hypot(p.cards[k + 3], p.cards[k + 4], p.cards[k + 5]); n++; len += l;
        assert.ok(Math.abs(2 * Math.hypot(p.cards[k + 6], p.cards[k + 7], p.cards[k + 8]) / l - .75) < .01, `${tag} aspect`);
      }
      const want = p.form === "rockjuniper" ? .32 : .185;
      assert.ok(n > 600 && Math.abs(len / n / want - 1) < .12, `${tag} juniper cards ${n} ${len / n}`);
    }
    if (tl) assert.ok(ta / tl > .0018 && ta / tl < .006, `${tag} twig diameter ${ta / tl}`);
    let wood = 0; for (let o = 0; o < p.seg.length; o += SEG) wood += Math.hypot(p.seg[o + 3] - p.seg[o], p.seg[o + 4] - p.seg[o + 1], p.seg[o + 5] - p.seg[o + 2]) * (p.seg[o + 6] + p.seg[o + 7]);
    for (const a of p.attachments ?? []) assert.ok(lib.modules[a.module]?.species === id && a.unit < p.units && a.scale > 0, `${tag} attachment`);
    if (["mahogany", "plum", "chokecherry", "skunkbush", "currant", "willow"].includes(p.form)) assert.ok(wood / (2 * p.radius * p.height) > .1, `${tag} too sparse`);
    segs += ns; cards += nc; maxSeg = Math.max(maxSeg, ns); maxCard = Math.max(maxCard, nc);
    if (process.argv.includes("-v")) console.log(tag.padEnd(16), p.archetype.padEnd(9), `h=${p.height.toFixed(2)} r=${p.radius.toFixed(2)} seg=${ns} cards=${nc} fill=${(wood / (2 * p.radius * p.height)).toFixed(2)} wood=${wood.toFixed(2)}` + (tl ? ` sprays=${p.attachments.length} twig=${(ta / tl * 1000).toFixed(1)}mm` : ""));
  }
});
// Inside each spray no twig is thicker than the spray's base.
for (const m of lib.modules) for (let o = 0; o < m.seg.length; o += SEG) assert.ok(m.seg[o + 6] <= m.seg[6] + 1e-7 && m.seg[o + 7] <= m.seg[o + 6] + 1e-7, `${m.form} taper`);
assert.equal(forms.size, FORMS.flat().length, "every form is built");
const a = growBushes({ variants: 1 }), b = growBushes({ variants: 1 });
assert.deepEqual(a.plants[3].seg, b.plants[3].seg, "deterministic");
for (const s of growthSpecies) for (const age of [0, 1]) {
  const p = growShrub({ species: s.id, seed: 5, age, damage: age, detail: .5 });
  assert.ok(p.segments > 0 && Number.isFinite(p.height), s.id);
  for (const b of p.branches) if (b.parent >= 0) {
    const q = p.branches[b.parent].pos, o = 3 * b.at;
    assert.ok(b.parent < b.id && Math.hypot(q[o] - b.pos[0], q[o + 1] - b.pos[1], q[o + 2] - b.pos[2]) < .05, `${s.id} branch attached`);
  }
}
console.log(`growth ok: ${lib.plants.length} plants, ${forms.size} forms, ${ms.toFixed(0)} ms, ${segs} segments (max ${maxSeg}), ${cards} cards (max ${maxCard})`);
