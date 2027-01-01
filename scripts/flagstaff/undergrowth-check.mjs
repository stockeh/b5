import assert from "node:assert/strict";
import * as THREE from "three";
import { source } from "./test-source.mjs";

// Baked grass and brush: switches, mips that keep coverage, placement
// clear of the road, and a stable far-to-near instance list.
export async function checkUndergrowth(map) {
  const { undergrowthEnabled } = await source("undergrowth-switch");
  assert.ok(undergrowthEnabled("") && undergrowthEnabled("?m=400"));
  assert.ok(!undergrowthEnabled("?undergrowth=0") && !undergrowthEnabled("?gfx=0") && !undergrowthEnabled("?gfx=1"));

  const { bakeForms } = await source("undergrowth-forms");
  const atlas = bakeForms(128);
  assert.equal(atlas.tiles.length, 14);
  for (const t of atlas.tiles) {
    assert.ok(t.coverage > .02 && t.coverage < .8, `${t.name} coverage ${t.coverage}`);
    assert.ok(t.outline.every(v => v > 0 && v <= 1), `${t.name} outline`);
  }
  const mean = ({ data }) => { let s = 0; for (let i = 3; i < data.length; i += 4) s += data[i]; return s / (data.length / 4) / 255; };
  for (const level of atlas.levels.slice(1, 5)) assert.ok(Math.abs(mean(level) - mean(atlas.levels[0])) < .01, "Mips keep coverage");

  // Grown shrubs: switches, reproducible growth, depth clusters and
  // visibility that opens toward the outside of the crown.
  const { shrubsEnabled } = await source("undergrowth-switch");
  assert.ok(shrubsEnabled(""));
  for (const q of ["?shrubs=0", "?undergrowth=0", "?gfx=0", "?gfx=1"]) assert.ok(!shrubsEnabled(q), q);
  const { growPlants, CLUSTERS } = await source("undergrowth-growth");
  const { bakePlants } = await source("undergrowth-bake");
  const { stature: tall } = await source("undergrowth-habitat");
  const grown = growPlants(), again = growPlants();
  grown.plants.forEach((p, i) => {
    assert.deepEqual(p.seg, again.plants[i].seg, "Growth follows its seed");
    assert.ok(Math.abs(p.height / tall[p.species] - 1) < .25, `Shrub ${i} height ${p.height}`);
    assert.equal(p.clusters.length, CLUSTERS);
    const zs = p.clusters.map(c => c.z);
    assert.ok(Math.max(...zs) - Math.min(...zs) > .2, `Shrub ${i} has depth`);
    const heart = p.field.fit(0, p.height * .55, 0), rim = p.field.fit(p.radius * .8, p.height * .6, 0);
    assert.ok(rim[3] > heart[3] && rim[0] > 0, `Shrub ${i} visibility opens outward`);
  });
  const baked = bakePlants(grown.plants, .5);
  assert.equal(baked.width, baked.height);
  for (const c of baked.cards) {
    assert.ok(c.cover > .03 && c.cover < .8, `Card coverage ${c.cover}`);
    assert.ok(c.x + c.w <= baked.width && c.y + c.h <= baked.height);
    for (const [l0, r0, l1, r1] of c.bands) assert.ok(l0 >= 0 && l0 <= r0 && r0 <= 1 && l1 >= 0 && l1 <= r1 && r1 <= 1);
    assert.ok(c.light.flat().every(Number.isFinite));
  }
  for (const level of baked.levels.slice(1, 5)) assert.ok(Math.abs(mean(level) - mean(baked.levels[0])) < .01, "Shrub mips keep coverage");

  const { verge } = await source("verge");
  const { FIRST_GRASS, RECORD } = await source("undergrowth-habitat");
  for (const mobile of [false, true]) {
    const scene = new THREE.Scene();
    const eye = new THREE.PerspectiveCamera(60, 16 / 9, .24, 14500);
    const wetness = { value: 0 };
    const layer = await verge({
      ...map, camera: eye, scene, mobile, renderer: {}, windTime: { value: 0 }, wetness,
      texture: () => new THREE.Texture(), sunDirection: new THREE.Vector3(.8, .5, .5),
    }, 4);
    const mesh = scene.getObjectByName("Undergrowth"), core = scene.getObjectByName("Undergrowth depth");
    if (mobile) {
      assert.ok(!mesh && !core && scene.getObjectByName("Foothill scrub"), "Phones keep the earlier cover");
      assert.ok(!scene.getObjectByName("Shrubs"));
      layer.dispose();
      continue;
    }
    assert.ok(mesh && core.instanceMatrix === mesh.instanceMatrix);
    assert.ok(!scene.getObjectByName("Foothill scrub") && !scene.getObjectByName("Dormant thickets"));
    assert.equal(mesh.material.blendDstAlpha, THREE.OneFactor, "Car mask survives blending");
    const place = s => {
      const p = map.sample(s - 8), aim = map.sample(s + 5);
      eye.position.set(p.x, p.y + 2.4, p.z);
      eye.lookAt(aim.x, aim.y + .9, aim.z);
      eye.updateMatrixWorld();
      layer.update(s, undefined, true);
      return mesh.instanceMatrix.array.slice(0, mesh.count * RECORD);
    };
    for (const s of [214, 395, 1597, 11268]) {
      const list = place(s);
      let brush = 0, grass = 0, prior = Infinity;
      for (let k = 0; k < list.length; k += RECORD) {
        for (let f = 0; f < RECORD; f++) assert.ok(Number.isFinite(list[k + f]));
        const woody = list[k + 3] < FIRST_GRASS;
        if (woody) brush++; else grass++;
        const road = map.nearest(list[k], list[k + 2]);
        if (road) assert.ok(road.distance >= (woody ? 5.3 : 5) - .01, "Plants stay off the road");
        const d = Math.hypot(list[k] - eye.position.x, list[k + 2] - eye.position.z);
        assert.ok(d < prior + .3, "Far to near");
        prior = Math.min(prior, d);
      }
      assert.ok(grass > 50 && (s > 10000 || brush > 5), `Cover at ${s} m: ${brush} brush, ${grass} grass`);
      assert.ok(mesh.count < mesh.instanceMatrix.count);
      assert.equal(core.count, mesh.count);
      const shrubMesh = scene.getObjectByName("Shrubs");
      const layered = shrubMesh.instanceMatrix.array.slice(0, shrubMesh.count * 16);
      let single = 0, parts = 0;
      for (let k = 0; k < layered.length; k += 16) {
        for (let f = 0; f < 16; f++) assert.ok(Number.isFinite(layered[k + f]));
        if (layered[k + 11] < 0) single++; else parts++;
      }
      assert.equal(parts % CLUSTERS, 0);
      assert.ok(s > 10000 || (single > 5 && parts > 0), `Shrubs at ${s} m: ${single} single, ${parts} clusters`);
      assert.equal(shrubMesh.material.blendDstAlpha, THREE.OneFactor);
      place(s + 40);
      assert.deepEqual(place(s), list, "Same cover after a cut");
      assert.deepEqual(shrubMesh.instanceMatrix.array.slice(0, shrubMesh.count * 16), layered, "Same shrubs after a cut");
      console.log("undergrowth", { mobile, s, brush, grass });
    }
    // Between rebuilds the list still holds every shrub that can cast a
    // shadow into view, including those beside and behind the eye.
    const keys = list => { const set = new Set(); for (let k = 0; k < list.length; k += RECORD) if (list[k + 3] < FIRST_GRASS) set.add(list[k] + "," + list[k + 2]); return set; };
    for (const s of [214, 1597, 2700]) {
      place(s);
      const p = map.sample(s - 5.2);
      eye.position.set(p.x, p.y + 2.4, p.z);
      eye.updateMatrixWorld();
      layer.update(s, undefined, false);
      const held = keys(mesh.instanceMatrix.array.slice(0, mesh.count * RECORD));
      const dir = eye.getWorldDirection(new THREE.Vector3());
      wetness.value = 1; layer.update(s, undefined, true); wetness.value = 0;
      const every = mesh.instanceMatrix.array.slice(0, mesh.count * RECORD);
      for (let k = 0; k < every.length; k += RECORD) {
        if (every[k + 3] >= FIRST_GRASS) continue;
        const dx = every[k] - p.x, dz = every[k + 2] - p.z, d = Math.hypot(dx, dz);
        const ahead = (dx * dir.x + dz * dir.z) / (d * Math.hypot(dir.x, dir.z));
        if (d < 28 || (d < 58 && ahead > .6 && every[k + 12] < .6))
          assert.ok(held.has(every[k] + "," + every[k + 2]), `Shrub at ${d.toFixed(1)} m missing before a rebuild`);
      }
    }
    layer.dispose();
  }

  // Placement follows the snow drawn on the terrain when given.
  const { habitat, plantGrass } = await source("undergrowth-habitat");
  const { canopyShadow } = await source("forest-shadows");
  const { snowField } = await source("terrain-snow");
  const world = { ...map, mobile: false, sunDirection: new THREE.Vector3(.8, .5, .5) };
  const canopy = await canopyShadow(world);
  const field = await snowField(world);
  const drawn = habitat(world, canopy, field.visual), buried = habitat(world, canopy, () => .95), bare = habitat(world, canopy, () => 0);
  let open = 0, covered = 0, matched = 0;
  for (let s = 6000; s < 11500; s += 250) {
    const p = map.sample(s), i = Math.floor((p.x - p.dz * 14) / 16), j = Math.floor((p.z + p.dx * 14) / 16);
    open += plantGrass(bare, i, j).length;
    covered += plantGrass(buried, i, j).length;
    matched += plantGrass(drawn, i, j).length;
  }
  assert.ok(open > 0 && covered === 0 && matched > 0 && matched < open, `Grass under drawn snow: ${matched} of ${open}`);

  // No tree cards beside the road, and nothing tall in front of the
  // view over the plains or around the houses.
  const { plantBrush, stature } = await source("undergrowth-habitat");
  const { foundations } = await source("houses");
  const seen = new Set();
  for (let s = 200; s < 2000; s += 60) {
    const p = map.sample(s), ci = Math.floor(p.x / 16), cj = Math.floor(p.z / 16);
    for (let i = ci - 3; i <= ci + 3; i++) for (let j = cj - 3; j <= cj + 3; j++) {
      if (seen.has(i * 65536 + j)) continue;
      seen.add(i * 65536 + j);
      const list = plantBrush(drawn, i, j);
      for (let k = 0; k < list.length; k += RECORD) {
        const x = list[k], z = list[k + 2], form = list[k + 3], road = map.nearest(x, z);
        for (const f of foundations) assert.ok(Math.hypot(x - f.x, z - f.z) > Math.min(f.w, f.d) + 8, "Brush clear of houses");
        if (!road) continue;
        if (form === 3 || form === 5) assert.ok(road.distance >= 8, "Trees stand back from the road");
        if (road.s > 440 && road.s < 1300 && road.lateral > 0)
          assert.ok(list[k + 1] + stature[form] * list[k + 5] < road.y + .5, "Overlook stays open");
      }
    }
  }
}
