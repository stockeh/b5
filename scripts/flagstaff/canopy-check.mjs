import assert from "node:assert/strict";
import * as THREE from "three";
import { source } from "./test-source.mjs";

// Hierarchical crowns: aggregates replace tufts in the middle tier,
// both tiers share casters, and the fitted light and mips hold up.
export async function checkCanopy(checkTreeAttributes) {
  const { canopyEnabled } = await source("trees-switch");
  assert.ok(canopyEnabled("") && canopyEnabled("?m=400"));
  assert.ok(!canopyEnabled("?canopy=0") && !canopyEnabled("?gfx=0"));

  const { grownPine } = await source("trees-grow");
  const { canopyPine } = await source("trees-canopy");
  const { tuftGeometry } = await source("trees-tufts");
  tuftGeometry();
  for (const mobile of [false, true]) {
    let cost = 0, prior = 0, middleCost = 0, priorMiddle = 0;
    for (let i = 0; i < 9; i++) {
      const near = canopyPine(i, true, mobile), middle = canopyPine(i, false, mobile);
      for (const part of ["bark", "sprays"]) {
        const a = near[part], b = middle[part];
        checkTreeAttributes(a);
        checkTreeAttributes(b);
        assert.ok(a.index.count > b.index.count, "Keep close canopy detail");
        assert.equal(a.userData.shadowCount, b.userData.shadowCount);
        for (let j = 0; j < a.userData.shadowCount; j++)
          for (let k = 0; k < 3; k++)
            assert.equal(a.attributes.position.getComponent(a.index.getX(j), k),
              b.attributes.position.getComponent(b.index.getX(j), k));
        cost += a.index.count + b.index.count;
      }
      const { tuftCard, tuftLight, uv } = middle.sprays.attributes;
      assert.ok(tuftLight.array.every(Number.isFinite));
      for (let j = 0; j < tuftCard.count; j++) {
        assert.ok(tuftCard.getW(j) >= 1 && tuftCard.getW(j) < 2, "Distant aggregate missing");
        assert.ok(uv.getY(j) < .5, "Distant card must use an aggregate tile");
      }
      middleCost += middle.sprays.index.count;
      const a = grownPine(i, true, mobile), b = grownPine(i, false, mobile);
      prior += a.bark.index.count + a.sprays.index.count + b.bark.index.count + b.sprays.index.count;
      priorMiddle += b.sprays.index.count;
    }
    assert.ok(middleCost < .5 * priorMiddle, "Aggregates should halve middle-tier cards");
    assert.ok(cost < 1.1 * prior, "Canopy pines exceed the triangle budget");
  }

  // Light from +x only: the fit must favour that side.
  const { CrownTransfer, fitTransfer, transferDirections } = await source("trees-transfer");
  const fit = fitTransfer(transferDirections.map(d => .5 + .4 * d[0]));
  assert.ok(Math.abs(fit[0] - .4) < .05 && Math.abs(fit[1]) < .05 && Math.abs(fit[3] - .5) < .05);
  const crown = new CrownTransfer();
  for (let y = 3; y < 9; y += .5) for (let z = -2; z <= 2; z += .5) crown.add(new THREE.Vector3(1.5, y, z), 1);
  assert.ok(crown.sample(new THREE.Vector3(0, 6, 0), [0, 0, 0, 0])[0] < -.05, "Foliage should block light from +x");

  // Sparse needles keep their coverage down the mip chain.
  const { canopyMips, coverLo, coverHi, growAggregate } = await source("trees-aggregate");
  assert.ok(growAggregate(0).pieces.length > 10);
  const size = 256, src = new Uint8Array(size * size * 4);
  let seed = 7;
  for (let i = 0; i < size * size; i++) {
    seed = (seed * 16807) % 2147483647;
    if (seed % 100 < 35) src.set([60, 90, 40, 255], 4 * i);
  }
  const mips = canopyMips(src, size, size);
  assert.equal(mips.length, 9);
  const cover = ({ data }) => {
    let s = 0;
    for (let i = 3; i < data.length; i += 4) s += Math.min(1, Math.max(0, (data[i] / 255 - coverLo) / (coverHi - coverLo)));
    return s / (data.length / 4);
  };
  for (const m of [1, 2]) assert.ok(Math.abs(cover(mips[m]) - cover(mips[0])) < .06, "Mip coverage drift " + cover(mips[m]));
}
