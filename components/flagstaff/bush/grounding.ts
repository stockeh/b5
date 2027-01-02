import { rootOcclusion } from "../forest-shadows";
import { dressPlant, extentOf } from "./grounding-dress";
import { registerGrass } from "./grounding-grass";
import { BED_REACH, BedCache, overlaps, stampBed, type BedMap } from "./grounding-map";
import { foliageLuminance, groundGlslFor, noiseTexture, seatGlsl } from "./grounding-shader";
import { surveySnow, type DrawnSnow } from "./grounding-snowpack";
import { BED_FAR, footingOf } from "./grounding-species";
import { litterReady, useGrounding } from "./grounding-terrain";
import { fadeTerrainBeds } from "../r5/popping";
import { BUSH_CELL, I, INST, type BushContext, type BushGrounding, type BushPlant, type BushRenderer, type BushSet } from "./lead-types";

// Ties bushes to the ground: flared and buried stems, basal debris,
// litter beds and thawed patches in the terrain shader, snow on
// branches, and grass that responds to the crowns.

// Beds show out to BED_FAR (faded in grounding-beds.ts) and are laid a
// little before that.
const AHEAD = BED_FAR + 14;

type Hooked = { bedMap?: BedMap | null };

export function bushGrounding(ctx: BushContext): BushGrounding {
  const fallback = (c: Float32Array, k: number, p: BushPlant) => {
    const sx = c[k + I.sx];
    return { radius: Math.min(2.6, p.collar * .6 * sx + .75 * (.6 + .5 * sx) + .15 * c[k + I.snow]), strength: .6 + .4 * footingOf(p).contact };
  };
  if (!useGrounding) return {
    key: "off", uniforms: {}, vertexPars: seatGlsl,
    pars: "void bushGround(inout BushSurface s, vec3 p) { s.coverage *= smoothstep(-.08, -.02, s.height); }",
    bed: fallback,
  };

  const { world } = ctx;
  const roots = rootOcclusion(world);
  const map = (roots as Hooked).bedMap ?? null;
  if (map) fadeTerrainBeds(world, BED_FAR);
  const noise = noiseTexture(), leaf = foliageLuminance(ctx.library, ctx.materials);
  const grass = registerGrass(ctx);

  let ready = false, drawn: DrawnSnow | null = null;
  const loaded = Promise.all([
    litterReady(world).then(ok => { ready = ok; }),
    surveySnow(world).catch(e => { console.warn(e); return null; }).then(d => { drawn = d; }),
  ]);

  let source: ((i: number, j: number) => Float32Array | undefined) | undefined;

  function layer(c: BushContext): BushRenderer {
    const { camera } = world, plants = c.library.plants;
    const cache = map ? new BedCache(1024) : null;
    const words = map ? new Uint32Array(map.data.buffer, map.data.byteOffset, map.size * map.size) : null;
    let set: BushSet | null = null, stamped = -1, late = false, dirty = false;
    // Cells waiting to be laid, nearest last, and progress in the current one.
    const queue: Float32Array[] = [];
    let job: Float32Array | null = null, at = 0;

    const bounds = (cell: Float32Array) => {
      const step = map!.step, pad = Math.ceil(BED_REACH * step) + 1;
      let i0 = Infinity, j0 = Infinity, i1 = -Infinity, j1 = -Infinity;
      for (let k = 0; k < cell.length; k += INST) {
        const i = Math.floor(cell[k] * step), j = Math.floor(cell[k + 2] * step);
        if (i < i0) i0 = i; if (i > i1) i1 = i; if (j < j0) j0 = j; if (j > j1) j1 = j;
      }
      return [i0 - pad, j0 - pad, i1 + pad, j1 + pad];
    };
    // Lay up to `budget` more plants of the current job.
    const work = (budget: number) => {
      while (job && budget-- > 0) {
        if (at >= job.length) { job = null; break; }
        cache!.lay(stampBed(map!.step, job, at, plants[job[at + I.plant]]));
        at += INST;
        // Queued cells lie beyond the fade, so they can wait for the
        // next reset of the map.
        if (budget === Infinity) dirty = true;
      }
    };
    const start = (cell: Float32Array) => { if (!cache!.has(cell) && cache!.claim(cell, bounds(cell))) { job = cell; at = 0; } };
    function gather(x: number, z: number) {
      work(Infinity);
      queue.length = 0;
      const step = map!.step, wiped = cache!.follow(Math.round(x * step), Math.round(z * step));
      // Restore the edges of kept beds that reached into wiped cells.
      if (wiped.length) for (const cell of cache!.touching(wiped)) for (let k = 0; k < cell.length; k += INST) {
        const i = cell[k] * step, j = cell[k + 2] * step, L = BED_REACH * step + 1;
        if (wiped.some(q => overlaps(q, [i - L, j - L, i + L, j + L]))) cache!.lay(stampBed(step, cell, k, plants[cell[k + I.plant]]), wiped);
      }
      const found: [number, Float32Array][] = [];
      const offer = (cell: Float32Array | undefined) => {
        if (!cell || cell.length < INST || cache!.has(cell)) return;
        const d = Math.max(0, Math.hypot(cell[0] - x, cell[2] - z) - BUSH_CELL);
        if (d < AHEAD) found.push([d, cell]);
      };
      if (source) {
        const n = Math.ceil(AHEAD / BUSH_CELL) + 1, ci = Math.floor(x / BUSH_CELL), cj = Math.floor(z / BUSH_CELL);
        for (let i = ci - n; i <= ci + n; i++) for (let j = cj - n; j <= cj + n; j++)
          if (Math.hypot((i + .5) * BUSH_CELL - x, (j + .5) * BUSH_CELL - z) - BUSH_CELL < AHEAD) offer(source(i, j));
      } else if (set) {
        let seen: Float32Array | null = null;
        for (let i = 0; i < set.count; i++) if (set.cells[i] !== seen) offer(seen = set.cells[i]);
      }
      found.sort((p, q) => p[0] - q[0]);
      // Anything that could already show is laid now; the rest waits.
      for (const [d, cell] of found) if (d < BED_FAR) { start(cell); work(Infinity); } else queue.unshift(cell);
    }
    // Warm the stamping code while loading.
    if (cache && plants.length) {
      const probe = new Float32Array(INST); probe[I.sx] = probe[I.sy] = probe[I.mirror] = 1;
      const scratch = new BedCache(64);
      for (const p of plants) extentOf(p);
      for (let n = 0; n < 150; n++) { probe[0] = n * .37; scratch.lay(stampBed(map!.step, probe, 0, plants[n % plants.length])); }
    }

    return {
      rebuild(s) {
        set = s;
        if (!source) {
          let seen: Float32Array | null = null;
          for (let i = 0; i < s.count; i++) if (s.cells[i] !== seen) { seen = s.cells[i]; if (s.dist[i] < 80) grass.see(seen); }
        }
        if (cache) gather(camera.position.x, camera.position.z);
      },
      update(_s, rear) {
        if (!set || !cache || !words) return;
        if (!job && queue.length) start(queue.pop()!);
        if (job) work(4);
        if (!ready) { late = true; return; }
        // The litter arrived, or beds were added, after the last reset.
        if ((late || dirty) && roots.texture.version === stamped) roots.texture.needsUpdate = true;
        late = false;
        if (roots.texture.version === stamped) return;
        stamped = roots.texture.version; dirty = false;
        const step = map!.step, e = camera.matrixWorld.elements;
        // Camera looks down -z. Skip what lies well behind it.
        const fl = Math.hypot(e[8], e[10]), cull = !rear && world.wetness?.value === 0 && fl > .7;
        cache.copyTo(words, map!.size, Math.round(roots.bounds.x * step), Math.round(roots.bounds.y * step),
          Math.ceil((BED_FAR + 1) * step), cull ? -e[8] / fl : 0, cull ? -e[10] / fl : 0, cull ? 12 * step : map!.size);
      },
      dispose() { noise.dispose(); grass.dispose(); },
    };
  }

  return {
    key: "grounding6/" + leaf.toFixed(4),
    uniforms: { bgNoise: { value: noise }, bgSnow: { value: 1 } },
    dress: plant => dressPlant(plant, ctx.materials),
    vertexPars: seatGlsl,
    pars: groundGlslFor(leaf),
    bed: (c, k, p) => map ? null : fallback(c, k, p),
    layer,
    cells(src) { source = src; grass.use(src); },
    ready: loaded,
    // Replace I.snow with the cover the terrain actually draws.
    settle(cell) {
      if (!drawn) return;
      for (let k = 0; k < cell.length; k += INST) {
        const v = drawn(cell[k], cell[k + 1], cell[k + 2], cell[k + I.shade]);
        if (v !== undefined) cell[k + I.snow] = v;
      }
    },
  };
}
