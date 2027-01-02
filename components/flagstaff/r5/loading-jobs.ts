import * as THREE from "three";
import { projectCanopy } from "../forest-shadows";
import { surveySnow } from "../smooth-snow";
import { alignment, heightField } from "../survey";
import { reliefMap } from "../terrain-relief";
import { snowField } from "../terrain-snow";
import { bakeForms } from "../undergrowth-forms";
import type { Grid, World } from "../world";
import { bakeBushes, bakePixels, growLibrary } from "./loading-bush";

export interface Land {
  points: Parameters<typeof alignment>[0];
  grids: Grid[];
  trees: ArrayBuffer;
  sun: [number, number, number];
  mobile: boolean;
}

function landWorld({ points, grids, trees, sun, mobile }: Land): World {
  return {
    ...alignment(points), ...heightField(grids), mobile,
    sunDirection: new THREE.Vector3(...sun),
    request: async (url: string) => url.endsWith("forest/trees.bin") ? new Response(trees.slice(0)) : new Response(null, { status: 404 }),
  } as unknown as World;
}

type Job<I, O> = (input: I) => O | Promise<O>;
const job = <I, O>(run: Job<I, O>) => run;

export const jobs = {
  canopy: job((land: Land) => projectCanopy(landWorld(land), new DataView(land.trees)).image.data as Uint8Array),
  relief: job(({ land, exposure }: { land: Land; exposure: Uint8Array }) => {
    const world = landWorld(land), g = world.grids;
    return reliefMap(g[0], g.find(grid => grid.step === 8)!, g.find(grid => grid.step === 1 && grid.z > 4800)!, world, exposure)
      .texture.image.data as Uint8Array;
  }),
  snow: job(async (land: Land) => {
    const world = landWorld(land);
    await surveySnow(world, async () => {});
    return (await snowField(world)).tiles;
  }),
  forms: job((cell: number) => bakeForms(cell)),
  grow: job((density: number) => growLibrary(density)),
  pixels: job(() => bakePixels()),
  bushes: job(({ library, pixels, dress }: { library: ReturnType<typeof growLibrary>; pixels: ReturnType<typeof bakePixels>; dress: boolean }) =>
    bakeBushes(library, pixels, dress)),
  // The whole chain on one worker, without the round trip.
  bushChain: job(({ density, dress }: { density: number; dress: boolean }) => bakeBushes(growLibrary(density), bakePixels(), dress)),
};

export type Jobs = typeof jobs;

// Terrain jobs read the survey the worker already holds.
export function withLand(kind: string, input: unknown, land: unknown) {
  if (kind === "canopy" || kind === "snow") return land;
  if (kind === "relief") return { ...(input as object), land };
  return input;
}
export type JobInput<K extends keyof Jobs> = Parameters<Jobs[K]>[0];
export type JobOutput<K extends keyof Jobs> = Awaited<ReturnType<Jobs[K]>>;

// Every ArrayBuffer reachable from a plain result, for zero-copy transfer.
export function buffersOf(value: unknown, out = new Set<ArrayBuffer>(), seen = new Set<object>()): Set<ArrayBuffer> {
  if (!value || typeof value !== "object" || seen.has(value)) return out;
  seen.add(value);
  if (ArrayBuffer.isView(value)) { if (value.buffer instanceof ArrayBuffer) out.add(value.buffer); }
  else if (value instanceof ArrayBuffer) out.add(value);
  else if (value instanceof Map) for (const v of value.values()) buffersOf(v, out, seen);
  else if (Array.isArray(value)) for (const v of value) buffersOf(v, out, seen);
  else for (const v of Object.values(value)) buffersOf(v, out, seen);
  return out;
}
