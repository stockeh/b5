import * as THREE from "three";
import { rootOcclusion } from "../forest-shadows";
import type { Habitat } from "../undergrowth-habitat";
import type { Layer, World } from "../world";
import { bushGrounding } from "./grounding";
import { growBushes } from "./growth";
import { BUSH_CELL, I, INST, type BushContext, type BushGrounding, type BushRenderer, type BushSet, type BushShading, type RGB } from "./lead-types";
import { bushLod } from "./lod";
import { bushMaterials } from "./materials";
import { plantBushes, prepareBushes } from "./placement";
import { bushShading } from "./shading";
import { prepared } from "../r5/loading-ready";
import type { adoptBushes } from "../r5/loading-bush";

const RANGE = 100, STEP = 3, MARGIN = 5, CONTACT = 56;
// Wood area per crown, judged from the chase camera.
export const DENSITY = 1.3;

// Builds the bush pipeline and feeds it the plants around the camera.
export async function bushes(world: World, land: Habitat, samples: number): Promise<Layer> {
  const { camera } = world;
  const t0 = performance.now(), timing: Record<string, number> = {};
  let mark = t0;
  const lap = (name: string) => { const t = performance.now(); timing[name] = Math.round(t - mark); mark = t; };

  const baked = await prepared<ReturnType<typeof adoptBushes>>(world.signal, "bushes");
  const library = baked?.library ?? growBushes({ density: DENSITY }); lap("growth");
  const materials = baked?.materials ?? await bushMaterials(); lap("materials");
  const ctx: BushContext = { world, samples, land, library, materials, range: RANGE,
    shading: undefined as unknown as BushShading, grounding: undefined as unknown as BushGrounding };
  ctx.shading = bushShading(ctx); lap("shading");
  const grounding = ctx.grounding = bushGrounding(ctx);
  if (grounding.dress) library.plants = baked?.dressed ?? library.plants.map(p => grounding.dress!(p, library));
  lap("grounding");
  const renderers: BushRenderer[] = [await bushLod(ctx, baked?.lod)];
  if (grounding.layer) renderers.push(grounding.layer(ctx));
  lap("lod");

  const roots = rootOcclusion(world);
  // Cells are kept for the session (about 1 MB for the whole road), so
  // returning to a place never plants it again.
  const cache = new Map<number, Float32Array>();
  const prints = new WeakMap<Float32Array, ({ cells: number[]; strength: number } | null)[]>();
  const tint: RGB = [1, 1, 1];
  const keyOf = (i: number, j: number) => i * 65536 + j;
  function cell(i: number, j: number) {
    const key = keyOf(i, j);
    let c = cache.get(key);
    if (!c) {
      c = plantBushes(land, library, i, j);
      if (c.length) grounding.settle?.(c);
      if (ctx.shading.tint) for (let k = 0; k < c.length; k += INST) {
        tint[0] = c[k + I.r]; tint[1] = c[k + I.g]; tint[2] = c[k + I.b];
        ctx.shading.tint(c, k, library.plants[c[k + I.plant]], tint);
        c[k + I.r] = tint[0]; c[k + I.g] = tint[1]; c[k + I.b] = tint[2];
      }
      cache.set(key, c);
    }
    return c;
  }

  mark = performance.now();
  prepareBushes(land, library); lap("placement");
  if (grounding.ready) await grounding.ready;
  grounding.cells?.(cell);

  const set: BushSet = { cells: [], offsets: new Int32Array(4096), dist: new Float32Array(4096), count: 0,
    eye: new THREE.Vector3(), dir: new THREE.Vector3(), all: false, cut: false, margin: MARGIN };
  const grow = () => {
    const o = new Int32Array(set.offsets.length * 2), d = new Float32Array(o.length);
    o.set(set.offsets); d.set(set.dist); set.offsets = o; set.dist = d;
  };
  const lim = RANGE + MARGIN, span = Math.ceil(lim / BUSH_CELL);
  function gather() {
    const { x, z } = camera.position, ci = Math.floor(x / BUSH_CELL), cj = Math.floor(z / BUSH_CELL);
    let n = 0;
    for (let i = ci - span; i <= ci + span; i++) for (let j = cj - span; j <= cj + span; j++) {
      if (Math.hypot((i + .5) * BUSH_CELL - x, (j + .5) * BUSH_CELL - z) > lim + BUSH_CELL * .71 + 4) continue;
      const c = cell(i, j);
      for (let k = 0; k < c.length; k += INST) {
        const dx = c[k] - x, dz = c[k + 2] - z, d2 = dx * dx + dz * dz;
        if (d2 > lim * lim) continue;
        if (n === set.offsets.length) grow();
        set.cells[n] = c; set.offsets[n] = k; set.dist[n] = Math.sqrt(d2); n++;
      }
    }
    set.cells.length = n;
    set.count = n;
  }

  // Plant the ring just outside the range a little at a time, so a
  // rebuild rarely has to generate cells.
  let scan = 0, scanKey = NaN;
  function prefetch() {
    const { x, z } = camera.position, ci = Math.floor(x / BUSH_CELL), cj = Math.floor(z / BUSH_CELL);
    const R = span + 4, side = 2 * R + 1, total = side * side, key = keyOf(ci, cj);
    if (key !== scanKey) { scanKey = key; scan = 0; }
    if (scan >= total) return;
    const until = performance.now() + .4;
    while (scan < total) {
      const i = ci - R + scan % side, j = cj - R + Math.floor(scan / side);
      scan++;
      if (cache.has(keyOf(i, j))) continue;
      cell(i, j);
      if (performance.now() > until) return;
    }
  }

  const last = new THREE.Vector3(Infinity, 0, 0), dir = new THREE.Vector3();
  let stamped = -1;
  // Milliseconds spent in the latest update, for profiling.
  const cost = { gather: 0, rebuild: 0, total: 0 };
  (globalThis as { __bush?: unknown }).__bush = { ctx, set, timing, cache, cost, load: performance.now() - t0 };

  return {
    update(s, rear, cut) {
      const start = performance.now();
      cost.gather = cost.rebuild = 0;
      camera.getWorldDirection(dir);
      const flat = Math.hypot(dir.x, dir.z);
      dir.set(dir.x / (flat || 1), 0, dir.z / (flat || 1));
      const all = !!rear || world.wetness.value > 0 || flat < .5;
      const moved = Math.hypot(camera.position.x - last.x, camera.position.z - last.z);
      if (moved > STEP || all !== set.all || (!all && dir.dot(set.dir) < .96) || (cut && moved > .01)) {
        last.copy(camera.position);
        set.eye.copy(camera.position); set.dir.copy(dir); set.all = all; set.cut = !!cut || moved > 12;
        gather();
        const mid = performance.now();
        for (const r of renderers) r.rebuild(set);
        cost.gather = mid - start; cost.rebuild = performance.now() - mid;
      } else prefetch();
      for (const r of renderers) r.update?.(s, rear, cut);
      if (roots.texture.version !== stamped) {
        stamped = roots.texture.version;
        for (let i = 0; i < set.count; i++) {
          const c = set.cells[i], k = set.offsets[i];
          const d = Math.hypot(c[k] - camera.position.x, c[k + 2] - camera.position.z);
          if (d > CONTACT) continue;
          let list = prints.get(c);
          if (!list) prints.set(c, list = []);
          const n = k / INST;
          let b = list[n];
          if (b === undefined) {
            const bed = grounding.bed(c, k, library.plants[c[k + I.plant]]);
            b = list[n] = bed && bed.radius > 0
              ? { cells: roots.bed(c[k], c[k + 2], Math.min(2.6, bed.radius), c[k + I.gx], c[k + I.gz], c[k + I.seed]), strength: bed.strength }
              : null;
          }
          if (b) roots.lay(b.cells, Math.min(1, b.strength) * (1 - THREE.MathUtils.smoothstep(d, CONTACT - 16, CONTACT)));
        }
      }
      cost.total = performance.now() - start;
    },
    dispose() { for (const r of renderers) r.dispose?.(); },
  };
}
