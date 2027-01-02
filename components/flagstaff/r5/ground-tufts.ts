import type * as THREE from "three";
import type { Habitat } from "../undergrowth-habitat";
import { g5Hash, g5Noise, g5Random, g5Stand, g5Tone, smooth } from "./ground-field";
import { landformOf } from "./ground-macro";
import { cleared, swardDensity, swardLush, type Clearings } from "./ground-sward";

// Near-field blade tufts added to the verge's own batches, so denser and
// more varied cover costs no extra draw call or program. They follow the
// same drifts as the sward cards and hand over to them early.

export type Tuft = "upright" | "bent" | "tussock" | "stubble" | "flattened" | "pasture";
export interface VergeSample { type: string; position: THREE.Vector3; scale: THREE.Vector3; tint: THREE.Color; reach?: number }
export type MakeTuft<T> = (kind: Tuft, x: number, y: number, z: number, angle: number, align: number,
  sx: number, sy: number, sz: number, r: number, g: number, b: number, reach: number) => T;

const grassy = new Set<string>(["upright", "bent", "tussock", "stubble", "flattened", "pasture"]);
const REACH: Record<string, number> = { upright: 36, bent: 36, tussock: 36, stubble: 29.5, flattened: 27, pasture: 17 };

export function tuftKind(meadow: number, wet: number, lush: number, kind: number, pick: number): Tuft {
  if (meadow > .5) {
    if (pick < .25) return "flattened";
    if (pick < .4) return "stubble";
    if (pick < .8 - .15 * lush) return "pasture";
    return kind < .6 ? "bent" : kind < .85 ? "tussock" : "upright";
  }
  if (pick < .18 + .25 * (1 - lush)) return pick < .12 ? "flattened" : "stubble";
  const k = kind + (wet - .5) * .4;
  return k < .35 ? "tussock" : k < .62 ? "bent" : "upright";
}

export function enrichTufts<T extends VergeSample>(land: Habitat, list: T[], x0: number, z0: number, size: number, make: MakeTuft<T>, clearings?: Clearings): T[] {
  const road = land.world.nearest(x0 + size / 2, z0 + size / 2);
  const bare = road && road.distance + size * .71 > 5 ? clearings?.(x0, z0, size) ?? [] : [];
  const out: T[] = [];
  const hill = landformOf(land.world);
  for (const s of list) {
    // The debris layer replaces the older sticks beyond the shoulder.
    if (clearings && s.type === "branch" && (land.world.nearest(s.position.x, s.position.z)?.distance ?? 0) > 5.5) continue;
    if (grassy.has(s.type)) {
      const { dry, tint } = hill(s.position.x, s.position.z);
      const lush = swardLush(s.position.x, s.position.z, dry);
      const roll = (g5Hash(Math.round(s.position.x * 20), Math.round(s.position.z * 20), 41) & 0xffff) / 65535;
      // Open gaps between drifts.
      const tone = smooth(g5Tone(s.position.x, s.position.z), .3, .7);
      if (roll > (s.type === "pasture" ? .7 : .6) + 1.2 * lush) continue;
      if (bare.length && cleared(bare, s.position.x, s.position.z, roll)) continue;
      const grow = .85 + .4 * lush + .25 * (tone - .5);
      s.scale.y *= grow; s.scale.x *= .9 + .25 * lush; s.scale.z *= .9 + .25 * lush;
      const [hr, hg, hb] = g5Stand(s.position.x, s.position.z, (roll * 7.7) % 1, s.position.z > 6200 ? 1 : 0);
      const l = .88 + .3 * tone;
      s.tint.r *= hr * l * (.2 + .8 * tint[0]); s.tint.g *= hg * l * (.2 + .8 * tint[1]); s.tint.b *= hb * l * (.2 + .8 * tint[2]);
      // The cards take over a little sooner.
      s.reach = (s.reach ?? REACH[s.type] * (1 + .25 * roll)) * .88;
    }
    out.push(s);
  }
  if (!road || road.distance > 24) return out;
  const r = g5Random(g5Hash(Math.round(x0), Math.round(z0), 53));
  // A few clusters of very different size per tile.
  const clusters = 3 + Math.floor(r() * 7);
  for (let c = 0; c < clusters; c++) {
    const cx = x0 + r() * size, cz = z0 + r() * size;
    const roll = r(), kindRoll = r(), tone = r(), spread = .25 + 1.1 * r() ** 1.6, brood = 3 + Math.floor(r() ** 1.5 * 16), vigour = .7 + .8 * r() ** 1.5;
    const t = land.sample(cx, cz);
    if (!t || t.distance > 22 || t.snow > .08) continue;
    const { dry, tint } = hill(cx, cz);
    const lush = swardLush(cx, cz, dry);
    const dens = swardDensity(t, lush) * (1 - .25 * dry) * (1 - smooth(t.distance, 14, 22));
    if (roll > dens * 1.3) continue;
    const { y, gx, gz, meadow, wet, shade, snow } = t;
    const kind = .6 * g5Noise(cx / 11, cz / 11, 21) + .4 * kindRoll;
    const st = g5Stand(cx, cz, tone, meadow);
    const pr = st[0] * (.2 + .8 * tint[0]), pg = st[1] * (.2 + .8 * tint[1]), pb = st[2] * (.2 + .8 * tint[2]);
    const bright = (.85 + .3 * smooth(g5Tone(cx, cz), .3, .7)) * (.88 + .24 * r());
    const heading = r() * 6.283, lead = r();
    const n = Math.round(brood * (.6 + .8 * dens));
    for (let k = 0; k < n; k++) {
      const ox = (r() + r() + r() - 1.5) * 1.5 * spread, oz = (r() + r() + r() - 1.5) * 1.5 * spread;
      const a = r(), b = r(), d = r(), e = r();
      const x = cx + ox, z = cz + oz;
      let ty = y + gx * ox + gz * oz, dist = t.distance;
      if (dist < 9) {
        const at = land.world.nearest(x, z);
        if (!at || at.distance < 4.9 + .6 * a) continue;
        dist = at.distance; ty = land.ground(x, z, at);
      }
      if (bare.length && cleared(bare, x, z, b)) continue;
      if (!land.clearOf(x, z, t, .5, false)) continue;
      const type = tuftKind(meadow, wet, lush, kind + (b - .5) * .2, e < .65 ? (lead + .2 * a) % 1 : a);
      const core = 1 - .5 * Math.min(1, Math.hypot(ox, oz) / (1.8 * spread));
      const low = type === "flattened" || type === "pasture" || type === "stubble";
      const sz = (.55 + .8 * d * d + .2) * vigour * core * (1 - .3 * snow) * (.65 + .35 * smooth(dist, 5, 7)) * (type === "tussock" ? .8 : 1);
      const tall = sz * (.7 + .6 * e) * (.8 + .4 * wet) * (1 - (low ? .1 : .5) * meadow);
      const l = (.8 + .36 * b) * bright * (1 - .25 * shade) * (.85 + .15 * core);
      const frost = meadow * (low ? 1 : .85);
      out.push(make(type, x, ty, z, type === "flattened" || type === "pasture" ? heading + (e - .5) : e * 6.283, low ? 1 : .25 + .3 * a,
        sz * (.85 + .5 * a), tall, sz * (.85 + .5 * b),
        l * pr * (1 + .2 * frost), l * pg * (1 + .45 * frost), l * pb * (1 + .7 * frost), 14 + 8 * d));
    }
  }
  return out;
}
