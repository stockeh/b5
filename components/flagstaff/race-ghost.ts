import type { VehicleState } from "./game";
import { ghostCar, reach, type GhostChoice, type GhostLevel, type Pose, type RaceDrive } from "./ghost";
import { liveSim, outcomes, type LiveSim } from "./live-ghost";
import type { World } from "./world";

// A racing rival built by rl/live/build.py. It steps with the player's
// physics at 240 Hz, sees the player's car, and shares the training
// collision response with it. After a crash or stall it rejoins the road.
// An easy rival eases off the start line (race_set_slow_start in rl/live/race.h).

export const raceURL = "/flagstaff/ghosts/race.bin";

type RaceExports = {
  race_other(): number; // x, y, z, vx, vz, yaw, yawRate
  race_set_present(on: number): void;
  race_set_recover(on: number): void;
  race_set_slow_start?(on: number): void; // Missing from older bundles.
  race_tick(): number; // Negative without contact, else the impact in m/s.
};

export function raceSim(sim: LiveSim) {
  const c = sim.exports as unknown as RaceExports;
  if (!c.race_tick) throw new Error("This bundle holds no racing driver");
  const other = new Float64Array(sim.exports.memory.buffer, c.race_other(), 7);
  const feed = (b: VehicleState) => {
    other[0] = b.x; other[1] = b.y; other[2] = b.z;
    other[3] = b.vx; other[4] = b.vz; other[5] = b.yaw; other[6] = b.yawRate;
  };
  return {
    sim,
    exports: c,
    reset(seed: number, s: number, body?: VehicleState) {
      if (body) feed(body);
      c.race_set_present(body ? 1 : 0);
      sim.reset(seed, s);
    },
    tick(body: VehicleState) {
      feed(body);
      const impact = c.race_tick();
      if (impact >= 0) {
        body.x = other[0]; body.z = other[2];
        body.vx = other[3]; body.vz = other[4]; body.yawRate = other[6];
      }
      return impact;
    },
  };
}

const axes = ["x", "y", "z", "yaw", "pitch", "roll"] as const;

export function raceGhost(world: Pick<World, "scene" | "renderer" | "collisions">, drive: RaceDrive,
  sim: LiveSim, seed?: number) {
  const race = raceSim(sim);
  race.exports.race_set_slow_start?.(sim.header.level === "hard" ? 0 : 1);
  race.reset(0, -1, drive.state);
  const seg0 = sim.get("seg0"), seg1 = sim.get("seg1");
  const before = sim.pose(), now = sim.pose();
  const { state } = sim;
  let runs = 0, enabled = true, resets = 0;

  const capture = (out: Pose) => {
    out.t = state[0];
    for (let i = 0; i < 6; i++) out[axes[i]] = state[i + 1];
  };
  const restart = () => {
    const s = drive.station;
    const join = s > seg0 + reach && s < seg1 - 50;
    race.reset(seed === undefined ? Math.floor(Math.random() * 2 ** 31) : seed + runs, join ? s : -1, drive.state);
    runs++;
    resets = 0;
    capture(before);
    capture(now);
  };
  restart();

  drive.setRival(body => {
    if (!enabled || !sim.running) return;
    Object.assign(before, now);
    const impact = race.tick(body);
    capture(now);
    if (impact > 0) world.collisions.bump(impact, sim.get("hitSide"));
    if (sim.get("resets") !== resets) {
      resets = sim.get("resets");
      Object.assign(before, now);
    }
  });

  const car = ghostCar(world, drive, [sim.pose()], {
    restart,
    extend: t => sim.running ? t : now.t,
    pose(out) {
      const k = sim.running ? drive.blend : 1;
      for (const a of axes) out[a] = before[a] + (now[a] - before[a]) * k;
      out.t = now.t;
    },
  });
  const { dataset } = world.renderer.domElement;
  return {
    levels: [sim.header.level ?? "easy"] as GhostLevel[],
    sim,
    get time() { return car.time; },
    position: car.mesh.position, // Updated by show().
    show(visible: boolean, mounted = false, choice?: GhostChoice) {
      if (choice) {
        const on = choice !== "off";
        if (on && !enabled) car.race([]);
        enabled = on;
      }
      const shown = visible && enabled;
      car.show(shown, mounted);
      if (shown) {
        dataset.ghostOutcome = sim.outcome;
        dataset.ghostHits = String(sim.get("hits"));
        dataset.ghostResets = String(resets);
        if (resets) dataset.ghostLastFail = outcomes[sim.get("lastFail")];
        else delete dataset.ghostLastFail;
      } else {
        delete dataset.ghostOutcome;
        delete dataset.ghostHits;
        delete dataset.ghostResets;
        delete dataset.ghostLastFail;
      }
    },
  };
}

// Downloads and prepares the rival, then returns a function that mounts it.
export async function fetchRace(query: URLSearchParams, signal?: AbortSignal) {
  const response = await fetch(raceURL, { signal });
  if (!response.ok) throw new Error(`${response.status} ${raceURL}`);
  const sim = await liveSim(response, signal);
  const seed = query.has("seed") ? Number(query.get("seed")) >>> 0 : undefined;
  return (world: World, drive: RaceDrive) => raceGhost(world, drive, sim, seed);
}
