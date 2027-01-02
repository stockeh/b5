import * as THREE from "three";
import { DEFAULT_MINUTES, skyAt } from "../astronomy";
import { LITTER_URL, useBeds, useGrounding } from "../bush/grounding-terrain";
import { DENSITY } from "../bush/lead";
import { useBush } from "../bush/lead-switch";
import { landform } from "../landform-switch";
import { sceneURL, type AssetFetch, type SceneProgress } from "../loading";
import { roadGeometry } from "../road";
import { smooth } from "../smooth-switch";
import type { survey } from "../survey";
import { useShrubs, useUndergrowth } from "../undergrowth-switch";
import type { World } from "../world";
import { adoptBushes, type BushBake } from "./loading-bush";
import type { JobInput, JobOutput, Jobs, Land } from "./loading-jobs";
import { fuseGeometry } from "./loading-kernels";
import { poolSize, workerPool } from "./loading-pool";
import { closeSession, openSession, type EarlyRelief } from "./loading-ready";
import { shaderPrewarm } from "./loading-shaders";
import { rememberSimplification } from "./loading-simplify";
import { streamRequests } from "./loading-stream";
import { clock, NET, startupTrace, WAIT, WORKER } from "./loading-trace";
import { r5 } from "./optimize-switch";

// Round 5 loader. Runs the pure CPU bakes of startup in workers, in the
// order the viewer needs them, and remembers costly results between visits.
// Desktop only: phones keep their own startup and recovery path.

type Survey = Awaited<ReturnType<typeof survey>>;
interface Report { workers: number; jobs: Record<string, { start: number; end: number; ms: number; ok: boolean; waited: number }>; cache?: unknown; shaders?: unknown }

const treesPath = "/flagstaff/forest/trees.bin";

// Same sun the viewer builds before any layer runs.
function initialSun(query: URLSearchParams) {
  const param = (name: string, fallback: number, min: number, max: number) => {
    const n = Number(query.get(name) ?? fallback);
    return Number.isFinite(n) ? THREE.MathUtils.clamp(n, min, max) : fallback;
  };
  if (query.has("azimuth") || query.has("altitude"))
    return new THREE.Vector3().setFromSphericalCoords(1,
      THREE.MathUtils.degToRad(90 - param("altitude", 14, 1, 89)), THREE.MathUtils.degToRad(180 - param("azimuth", 100, 0, 360)));
  return skyAt(DEFAULT_MINUTES).sun.clone();
}

const spawn = () => new Worker(new URL("./loading-worker.ts", import.meta.url), { type: "module", name: "r5?" + location.search });

export function startLoading(signal: AbortSignal, request: AssetFetch, mobile: boolean, progress?: SceneProgress) {
  if (!r5.loading || mobile || !progress || typeof Worker === "undefined") return undefined;
  const query = new URLSearchParams(location.search);
  const t0 = performance.now(), now = () => Math.round(performance.now() - t0);
  const size = Math.min(8, Math.max(1, Math.floor(Number(query.get("workers"))) || poolSize()));
  const trace = query.get("trace") === "1" ? startupTrace() : undefined;
  if (trace) (globalThis as { __r5trace?: unknown }).__r5trace = { traceEvents: trace.events, displayTimeUnit: "ms" };
  const timed = <T>(cat: string, name: string, run: () => T) => trace ? trace.time(cat, name, run) : run();
  const pool = workerPool(spawn, size, signal, undefined, undefined, trace && {
    now: clock, boot: (id, start, end) => trace.span(WORKER + id, "boot", "boot", start, end) });
  const unfuse = query.get("kernels") === "0" ? () => {} : fuseGeometry();
  signal.addEventListener("abort", unfuse, { once: true });
  const report: Report = { workers: size, jobs: {} };
  (globalThis as { __r5loading?: Report }).__r5loading = report;
  const caching = query.get("cache") !== "0";
  let open = true;
  const memo = caching ? rememberSimplification(() => open && !signal.aborted).catch(() => undefined) : Promise.resolve(undefined);
  signal.addEventListener("abort", () => void memo.then(m => m?.restore()), { once: true });

  const pending = new Map<string, Promise<unknown>>();
  const ready = new Map<string, unknown>();
  const done = new Set<string>(), ended = new Map<string, number>();
  const abandon = new Map<string, () => void>();
  // Independent work the viewer would do later, used to fill idle waits.
  const spare: (() => void)[] = [];
  let shaders: ReturnType<typeof shaderPrewarm> | undefined;

  async function run<K extends keyof Jobs>(kind: K, input: JobInput<K> | object | null, priority: number, name: string = kind, land?: Land) {
    const entry = report.jobs[name] = { start: now(), end: 0, ms: 0, ok: false, waited: 0 };
    const queued = clock();
    const result = await pool.run<JobOutput<K>>(kind, input, { priority, name, lane: land && "land", shared: land });
    if (trace && result) {
      ended.set(name, result.start + result.ms);
      const tid = WORKER + result.worker;
      trace.span(tid, "job", name, result.start, result.start + result.ms,
        { queuedMs: Math.round(result.sent - queued), handoffMs: Math.round(clock() - result.start - result.ms) });
      for (const s of result.spans ?? []) trace.span(tid, "step", s.name, s.start, s.end);
    }
    Object.assign(entry, { end: now(), ms: Math.round(result?.ms ?? 0), ok: !!result });
    return result?.value ?? null;
  }
  function offer<T>(name: string, task: Promise<T | null>) {
    const settled = task.catch(() => null).then(value => { done.add(name); if (value) ready.set(name, value); return value; });
    pending.set(name, settled);
  }

  // Keep the bytes the workers need from the viewer's own downloads.
  const kept = new Map<string, Promise<ArrayBuffer>>();
  const wanted = /\/(route\.json|forest\/trees\.bin)$/;
  const variant = [...query].filter(([, v]) => v === "0").map(([k]) => k).sort().join(",");
  const stream = streamRequests(async (url, options) => {
    const from = clock();
    const response = await request(url, options);
    trace?.span(NET, "fetch", url, from, clock());
    if (wanted.test(url) && response.ok) {
      const bytes = response.clone().arrayBuffer();
      bytes.catch(() => {});
      kept.set(url, bytes);
    }
    return response;
  }, signal, useBeds ? [LITTER_URL] : [], variant, caching,
    // Production builds version every shipped file.
    url => sceneURL(treesPath) === treesPath || sceneURL(url) !== url);
  stream.prefetch(treesPath);

  async function wait(name: string, task: Promise<unknown>) {
    const from = now(), began = clock();
    release();
    await null;
    abandon.get(name)?.();
    // Nothing has started it, so baking here is no slower.
    if (!pool.withdraw(name)) pool.hurry(name);
    if (name === "forms" || name === "bushes") while (spare.length && !done.has(name) && !signal.aborted) {
      await new Promise(resolve => setTimeout(resolve, 0));
      if (!done.has(name) && !signal.aborted) timed("fill", "road geometry", () => spare.shift()?.());
    }
    const value = await task;
    // Time after the job ended is the page being busy elsewhere.
    const until = Math.min(clock(), ended.get(name) ?? Infinity);
    if (trace && until - began > 1) trace.span(WAIT, "wait", "wait " + name, began, until);
    if (report.jobs[name]) report.jobs[name].waited = now() - from;
    return value;
  }
  openSession(signal, {
    take<T>(name: string) {
      const task = pending.get(name);
      if (!task) return undefined;
      pending.delete(name);
      return wait(name, task).then(value => { ready.delete(name); return value as T | null; });
    },
    settle(name: string) {
      const task = pending.get(name);
      return task && wait(name, task).then(() => {});
    },
    peek<T>(name: string) {
      const value = ready.get(name) as T | undefined;
      ready.delete(name); pending.delete(name);
      return value;
    },
  });
  pool.warm();

  // The bush chain is the longest job, so it starts before any download.
  if (useBush) {
    const dress = useGrounding;
    let chain: Promise<BushBake | null>;
    if (size >= 4) {
      const parts = Promise.all([run("grow", DENSITY, 2), run("pixels", undefined, 2)]).then(([library, pixels]) => {
        if (!abandon.delete("bushes")) return null;
        return library && pixels ? run("bushes", { library, pixels, dress }, 2) : null;
      });
      // Asked for before the final bake began: build on the page instead.
      chain = Promise.race([parts, new Promise<null>(resolve => abandon.set("bushes", () => {
        abandon.delete("bushes"); pool.withdraw("grow"); pool.withdraw("pixels"); resolve(null);
      }))]);
    } else chain = run("bushChain", { density: DENSITY, dress }, 2, "bushes");
    offer("bushes", chain.then(bake => bake && timed("adopt", "adopt bushes", () => adoptBushes(bake))));
  }
  // Shorter jobs wait until the terrain bakes, needed first, are queued.
  let release = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  if (useUndergrowth && (useBush || !useShrubs)) offer("forms", gate.then(() => run("forms", 512, 3)));

  return {
    request: stream.request,
    progress: trace ? trace.meter(progress) : progress,
    // Call with the viewer's pending survey and basin downloads.
    land(data: Promise<Survey>, basin: Promise<{ exposure: Uint8Array }>) {
      const sun = initialSun(query);
      data.then(() => { if (!signal.aborted) stream.ahead(); }, () => {});
      const land = Promise.all([data, stream.settled(treesPath)]).then(async ([survey]) => {
        const [route, crowns] = await Promise.all([kept.get("/flagstaff/route.json"), kept.get(treesPath)]);
        if (!route || !crowns) throw new Error("No survey bytes");
        const input: Land = { points: JSON.parse(new TextDecoder().decode(route)), grids: survey.grids, trees: crowns,
          sun: [sun.x, sun.y, sun.z], mobile };
        return { input, survey };
      });
      const canopy = land.then(({ input }) => run("canopy", null, 0, "canopy", input));
      const relief = Promise.all([land, basin]).then(async ([{ input, survey: { grids } }, { exposure }]) => {
        const bytes = await run("relief", { exposure: exposure.slice() }, 1, "relief", input);
        return bytes && { bytes, exposure, grids: [grids[0], grids.find(g => g.step === 8)!, grids.find(g => g.step === 1 && g.z > 4800)!] };
      });
      offer<EarlyRelief>("relief", relief);
      Promise.all([land, basin]).then(() => release(), () => release());
      offer("canopy", canopy);
      if (smooth && landform) offer("snow", Promise.all([land, basin]).then(([{ input }]) => run("snow", null, 4, "snow", input)));
    },
    // Call once the world and its frame exist.
    attach(world: World, frame: { prepare(signal: AbortSignal): Promise<unknown> }) {
      // Guard against a sun that differs from the one baked.
      if (!world.sunDirection.equals(initialSun(query))) for (const name of ["canopy", "relief"]) { pending.delete(name); ready.delete(name); }
      stream.building();
      spare.push(() => roadGeometry(world));
      if (query.get("prewarm") !== "0") {
        shaders = shaderPrewarm(world, s => frame.prepare(s), signal);
        report.shaders = shaders.stats;
        timed("shaders", "prewarm passes", () => shaders!.passes());
      }
    },
    // Call after sunlight has wrapped the scene, before the car is assembled.
    prewarm(car: THREE.Object3D) { timed("shaders", "prewarm scenery", () => shaders?.scenery(car.parent ?? car)); },
    finish() {
      open = false;
      unfuse();
      trace?.mark("ready");
      closeSession(signal);
      spare.length = 0; pending.clear(); ready.clear(); kept.clear();
      stream.finish();
      pool.close();
      void memo.then(m => {
        if (!m) return;
        report.cache = m.stats;
        m.restore();
        setTimeout(() => void m.save().catch(() => {}), 1000);
      });
    },
  };
}
