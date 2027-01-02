// Share of each task's usual cost left on the main thread once the
// background bakes run.
const share: Record<string, number> = { forest: .6, signs: .5, verge: .55, snow: .1, shaders: .7, terrain: 1.5 };

export function reweigh<T extends [string, number, string, string]>(tasks: T[]): T[] {
  return tasks.map(([id, cost, title, note]) => [id, Math.max(10, Math.round(cost * (share[id] ?? 1))), title, note] as T);
}
