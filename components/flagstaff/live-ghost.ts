import { ghostCar, reach, type Drive, type GhostChoice, type GhostLevel, type Pose } from "./ghost";
import { unpackSurvey } from "./height-codec";
import type { World } from "./world";

// The trained driving policy, its environment and the C physics, compiled
// to WebAssembly by rl/live/build.py. One control step is 50 ms. Like the
// recorded ghost, this car is only drawn and never meets the player's car.

export const liveURL = "/flagstaff/ghosts/live.bin";
// An earlier checkpoint of the same run. It reuses the simulation and course.
export const liveEasyURL = "/flagstaff/ghosts/live-easy.bin";
export const outcomes = ["running", "finished", "timeout", "crash", "offroad", "wrong_way", "stall", "invalid"];
// Order of live_state() in rl/live/live.c.
const fields = ["t", "x", "y", "z", "yaw", "pitch", "roll", "speed", "gear", "rpm", "s", "keys",
  "outcome", "episodeReturn", "score", "seg0", "seg1", "dt",
  "hits", "resets", "lastFail", "hitSide"] as const; // The last four exist only in race bundles.
const at = Object.fromEntries(fields.map((f, i) => [f, i])) as Record<typeof fields[number], number>;

type LiveExports = {
  memory: WebAssembly.Memory;
  _initialize?: () => void;
  live_alloc(size: number): number;
  live_free(ptr: number): void;
  live_key(): number;
  live_set(value: number): number;
  live_init(course: number, courseSize: number, model: number, modelSize: number, hidden: number, layers: number): number;
  live_reset(seed: number, s: number): void;
  live_infer(): void;
  live_advance(): number;
  live_step(): number;
  live_bench_physics(ticks: number): number;
  live_state(): number;
  live_observation(): number;
  live_mask(): number;
  live_action(): number;
  live_logits(): number;
  live_obs_size(): number;
  live_logits_size(): number;
};

// `seeds` lists drives from the start that are known to finish.
type Header = { hidden: number; layers: number; env: Record<string, number>; sizes: [number, number, number]; seeds?: number[]; level?: GhostLevel };
type Shared = { wasm: Uint8Array; course: Uint8Array };

// Unpacks a bundle and builds the course and network.
export async function liveSim(response: Response, signal?: AbortSignal, shared?: Shared) {
  const bytes = new Uint8Array(await new Response(await unpackSurvey(response, signal)).arrayBuffer());
  const text = new TextDecoder();
  if (text.decode(bytes.subarray(0, 8)) !== "FSLIVE01") throw new Error("Unsupported live ghost bundle");
  let offset = 12 + new DataView(bytes.buffer, bytes.byteOffset).getUint32(8, true);
  const header = JSON.parse(text.decode(bytes.subarray(12, offset))) as Header;
  const [own, model, ground] = header.sizes.map(n => bytes.subarray(offset, offset += n));
  if (offset !== bytes.length) throw new Error("Truncated live ghost bundle");
  const wasm = shared?.wasm ?? own, course = shared?.course ?? ground;

  const { instance } = await WebAssembly.instantiate(wasm as Uint8Array<ArrayBuffer>, {});
  signal?.throwIfAborted();
  const c = instance.exports as unknown as LiveExports;
  c._initialize?.();
  const heap = () => new Uint8Array(c.memory.buffer);
  for (const [key, value] of Object.entries(header.env)) {
    heap().set(new TextEncoder().encode(key + "\0"), c.live_key());
    if (!c.live_set(value)) throw new Error(`Unknown live ghost setting ${key}`);
  }
  const copy = (part: Uint8Array) => {
    const ptr = c.live_alloc(part.length);
    heap().set(part, ptr);
    return ptr;
  };
  const coursePtr = copy(course), modelPtr = copy(model);
  const failed = c.live_init(coursePtr, course.length, modelPtr, model.length, header.hidden, header.layers);
  c.live_free(coursePtr);
  c.live_free(modelPtr);
  if (failed) throw new Error(failed === 1 ? "Live ghost checkpoint has the wrong shape" : "Live ghost course is invalid");

  // Nothing allocates after live_init, so these views stay valid.
  const buffer = c.memory.buffer;
  const state = new Float64Array(buffer, c.live_state(), "race_tick" in c ? fields.length : fields.length - 4);
  const logits = c.live_logits_size();
  return {
    header,
    shared: { wasm, course } as Shared,
    exports: c,
    state,
    observation: new Float32Array(buffer, c.live_observation(), c.live_obs_size()),
    logits: new Float32Array(buffer, c.live_logits(), logits),
    action: new Float32Array(buffer, c.live_action(), 4),
    mask: new Uint8Array(buffer, c.live_mask(), logits - 1),
    get: (field: typeof fields[number]) => state[at[field]],
    get outcome() { return outcomes[state[at.outcome]]; },
    get running() { return state[at.outcome] === 0; },
    pose: (): Pose => ({ t: state[at.t], x: state[at.x], y: state[at.y], z: state[at.z],
      yaw: state[at.yaw], pitch: state[at.pitch], roll: state[at.roll] }),
    // A negative station starts at the beginning of the segment.
    reset: (seed: number, s = -1) => c.live_reset(seed >>> 0, s),
    step: () => c.live_step() === 0,
  };
}

export type LiveSim = Awaited<ReturnType<typeof liveSim>>;

export function liveGhost(world: Pick<World, "scene" | "renderer">, drive: Drive & { station?: number },
  hard: LiveSim, seed?: number, easy?: LiveSim) {
  const poses: Pose[] = [];
  const rivals: Partial<Record<GhostLevel, LiveSim>> = easy ? { easy, hard } : { hard };
  const levels = Object.keys(rivals) as GhostLevel[];
  let level = levels[0], sim = rivals[level]!;
  const runs = { easy: 0, hard: 0 };
  sim.reset(0);
  const seg0 = sim.get("seg0"), seg1 = sim.get("seg1");
  const restart = () => {
    const s = drive.station ?? seg0;
    // Join beside a player placed mid-course, as the recorded ghost does.
    const join = s > seg0 + reach && s < seg1 - 50;
    const known = join ? undefined : sim.header.seeds;
    const next = seed !== undefined ? seed + runs[level]
      : known?.length ? known[Math.floor(Math.random() * known.length)] : Math.floor(Math.random() * 2 ** 31);
    runs[level]++;
    sim.reset(next, join ? s : -1);
    poses.length = 0;
    poses.push(sim.pose());
  };
  restart();
  const car = ghostCar(world, drive, poses, {
    restart,
    extend(t) {
      while (sim.running && sim.get("t") < t) {
        sim.step();
        poses.push(sim.pose());
      }
      return poses[poses.length - 1].t;
    },
  });
  const { dataset } = world.renderer.domElement;
  return {
    levels,
    get sim() { return sim; },
    get time() { return car.time; },
    position: car.mesh.position, // Updated by show().
    show(visible: boolean, mounted = false, choice?: GhostChoice) {
      const on = visible && choice !== "off";
      if (choice && choice !== "off" && choice !== level && rivals[choice]) {
        level = choice;
        sim = rivals[choice]!;
        car.race(poses);
      }
      car.show(on, mounted);
      if (on) dataset.ghostOutcome = sim.outcome;
      else delete dataset.ghostOutcome;
    },
  };
}

// Downloads and prepares the driver, then returns a function that mounts it.
// `&seed=N` fixes the action sampling.
export async function fetchLive(query: URLSearchParams, signal?: AbortSignal) {
  const get = async (url: string) => {
    const response = await fetch(url, { signal });
    if (!response.ok) throw new Error(`${response.status} ${url}`);
    return response;
  };
  const pending = get(liveEasyURL);
  pending.catch(() => {});
  const sim = await liveSim(await get(liveURL), signal);
  const easy = await pending.then(response => liveSim(response, signal, sim.shared)).catch(error => {
    signal?.throwIfAborted();
    console.warn("Easy live ghost unavailable", error);
    return undefined;
  });
  const seed = query.has("seed") ? Number(query.get("seed")) >>> 0 : undefined;
  return (world: World, drive: Drive & { station?: number }) => liveGhost(world, drive, sim, seed, easy);
}
