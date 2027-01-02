import type { World } from "../world";
import { r5Active } from "./optimize-switch";
import { loadR5Set, type R5Set } from "./optimize-textures";

export type Edit = [string, string];

export function sceneryActive(world: World) {
  return r5Active("scenery", world);
}

// A missing scan costs the refinement, never the scene.
export function scenerySet(world: World, id: string, anisotropy = 4): Promise<R5Set | null> {
  if (!sceneryActive(world)) return Promise.resolve(null);
  return loadR5Set(world, "assets/" + id, { anisotropy }).catch(error => {
    if (!world.signal?.aborted) console.warn(error);
    return null;
  });
}

export function edit(source: string, edits: Edit[]) {
  for (const [from, to] of edits) {
    if (!source.includes(from)) throw new Error("Scenery shader anchor missing: " + from);
    source = source.replace(from, () => to);
  }
  return source;
}

// Replaces everything from `from` up to, excluding, `to`.
export function splice(source: string, from: string, to: string, body: string) {
  const a = source.indexOf(from), b = a < 0 ? -1 : source.indexOf(to, a);
  if (b < 0) throw new Error("Scenery shader anchor missing: " + from);
  return source.slice(0, a) + body + source.slice(b);
}

export const glf = (v: number) => v.toFixed(4);
