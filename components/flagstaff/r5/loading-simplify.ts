import { MeshoptSimplifier } from "three/addons/libs/meshopt_simplifier.module.js";
import { REVISION } from "three";
import { digest, keep, recall } from "./loading-cache";

// Remembers mesh simplification across visits. Entries are keyed by the
// exact inputs, so a changed model or setting simply misses.

type Result = [Uint32Array, number];
type Stored = [string, Uint16Array | Uint32Array, number][];
const KEY = "simplify", BUILD = "1/" + REVISION, LIMIT = 24 << 20;

let installed = false;

export async function rememberSimplification(live: () => boolean = () => true) {
  const stored = await recall<Stored>(KEY, BUILD);
  await MeshoptSimplifier.ready;
  const stats = { hits: 0, misses: 0, bytes: 0 };
  if (!MeshoptSimplifier.supported || installed || !live()) return { stats, restore() {}, save: async () => {} };
  installed = true;
  const known = new Map<string, Result>();
  for (const [key, index, error] of stored ?? []) known.set(key, [new Uint32Array(index), error]);
  const used = new Map<string, Result>();
  const { simplify, simplifyWithAttributes } = MeshoptSimplifier;

  function memo(key: string, input: Uint32Array, run: () => Result): Result {
    if (!(input instanceof Uint32Array)) return run();
    const hit = known.get(key);
    if (hit) { stats.hits++; used.set(key, hit); return [hit[0].slice(), hit[1]]; }
    stats.misses++;
    const result = run();
    used.set(key, [result[0].slice(), result[1]]);
    return result;
  }
  const one: typeof simplify = (index, points, stride, count, error, flags) => memo(
    digest().text("s" + flags).numbers([stride, count, error]).view(index).view(points).end(), index,
    () => simplify(index, points, stride, count, error, flags));
  const two: typeof simplifyWithAttributes = (index, points, stride, attrs, width, weights, lock, count, error, flags) => memo(
    digest().text("a" + flags).numbers([stride, width, count, error, ...weights]).view(index).view(points).view(attrs).view(lock).end(), index,
    () => simplifyWithAttributes(index, points, stride, attrs, width, weights, lock, count, error, flags));
  MeshoptSimplifier.simplify = one;
  MeshoptSimplifier.simplifyWithAttributes = two;

  let on = true;
  const restore = () => {
    if (!on) return;
    on = installed = false;
    if (MeshoptSimplifier.simplify === one) MeshoptSimplifier.simplify = simplify;
    if (MeshoptSimplifier.simplifyWithAttributes === two) MeshoptSimplifier.simplifyWithAttributes = simplifyWithAttributes;
  };
  return {
    stats, restore,
    async save() {
      restore();
      if (!stats.misses) return;
      const out: Stored = [];
      // This visit's entries first, then older ones while they fit.
      for (const [key, [index, error]] of [...used, ...[...known].filter(([k]) => !used.has(k))]) {
        let top = 0;
        for (let i = 0; i < index.length; i++) if (index[i] > top) top = index[i];
        const packed = top < 65536 ? new Uint16Array(index) : index;
        if (stats.bytes + packed.byteLength > LIMIT) break;
        stats.bytes += packed.byteLength;
        out.push([key, packed, error]);
      }
      await keep(KEY, BUILD, out);
    },
  };
}
