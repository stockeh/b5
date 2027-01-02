import type * as THREE from "three";
import type { World } from "../world";
import { BUSH_CELL, I, INST, type BushContext } from "./lead-types";
import { extentOf } from "./grounding-dress";
import { clamp01, footingOf, hash2, rng, smooth } from "./grounding-species";

// Lets the roadside grass respond to the bushes standing in it. Grass
// thins under dense crowns, and taller tufts that grazing and wind
// spared grow through and around open ones. The tufts join the existing
// grass batches, so they cost no draw call.

// Only kinds without green spring shoots.
export type TuftKind = "upright" | "bent";
interface Cover { position: THREE.Vector3; scale: THREE.Vector3; tint: THREE.Color; type: string }
export type MakeTuft<T> = (kind: TuftKind, x: number, y: number, z: number, angle: number, align: number,
  sx: number, sy: number, sz: number, r: number, g: number, b: number) => T;

type Cells = (i: number, j: number) => Float32Array | undefined;
interface Registry { ctx: BushContext; cells: Map<number, Float32Array>; source?: Cells }
const registries = new WeakMap<World, Registry>();
const keyOf = (i: number, j: number) => i * 65536 + j;

export function registerGrass(ctx: BushContext) {
  const reg: Registry = { ctx, cells: new Map() };
  registries.set(ctx.world, reg);
  return {
    see(c: Float32Array) {
      if (c.length < INST) return;
      const key = keyOf(Math.floor(c[0] / BUSH_CELL), Math.floor(c[2] / BUSH_CELL));
      if (reg.cells.get(key) === c) return;
      if (reg.cells.size > 600) reg.cells.clear();
      reg.cells.set(key, c);
    },
    use(source: Cells) { reg.source = source; },
    dispose() { registries.delete(ctx.world); },
  };
}

const grassy = new Set(["upright", "bent", "tussock", "stubble", "flattened", "rosette", "pasture"]);

// Adjust the cover of one square tile [x0, x0+size) × [z0, z0+size).
export function grassAroundBushes<T extends Cover>(world: World, list: T[], x0: number, z0: number, size: number, make: MakeTuft<T>): T[] {
  const reg = registries.get(world);
  if (!reg) return list;
  const { library, land } = reg.ctx;
  const pad = 3, near: { c: Float32Array; k: number }[] = [];
  for (let i = Math.floor((x0 - pad) / BUSH_CELL); i <= Math.floor((x0 + size + pad) / BUSH_CELL); i++)
    for (let j = Math.floor((z0 - pad) / BUSH_CELL); j <= Math.floor((z0 + size + pad) / BUSH_CELL); j++) {
      const c = reg.source ? reg.source(i, j) : reg.cells.get(keyOf(i, j));
      if (!c) continue;
      for (let k = 0; k < c.length; k += INST) {
        const x = c[k], z = c[k + 2];
        if (x > x0 - pad && x < x0 + size + pad && z > z0 - pad && z < z0 + size + pad) near.push({ c, k });
      }
    }
  if (!near.length) return list;

  const out: T[] = [];
  for (const s of list) {
    if (grassy.has(s.type)) {
      let press = 0;
      for (const { c, k } of near) {
        const p = library.plants[c[k + I.plant]], F = footingOf(p);
        const R = Math.max(.3, extentOf(p).r * c[k + I.sx]);
        const d = Math.hypot(s.position.x - c[k], s.position.z - c[k + 2]) / R;
        if (d < 1) press = Math.max(press, F.clear * (.5 + .6 * (p.vigor ?? .6)) * (1 - smooth(d, .3, 1)));
      }
      if (press > 0) {
        const roll = hash2(s.position.x, s.position.z, 5) / 4294967296;
        if (roll < press * .9) continue;
        s.scale.y *= 1 - .5 * press;
        s.tint.multiplyScalar(1 - .25 * press);
      }
    }
    out.push(s);
  }

  for (const { c, k } of near) {
    const x = c[k], z = c[k + 2];
    if (x < x0 || x >= x0 + size || z < z0 || z >= z0 + size) continue;
    const p = library.plants[c[k + I.plant]], F = footingOf(p);
    const site = land.sample(x, z);
    if (!site || site.distance > 24) continue;
    const { grass, wet, shade, slope } = site;
    const snow = clamp01(c[k + I.snow]);
    const r = rng(hash2(x, z, 913));
    const crown = Math.min(2.2, Math.max(.3, extentOf(p).r * c[k + I.sx])), collar = Math.max(.1, p.collar * c[k + I.sx]);
    const fertile = (.35 + .9 * grass) * (1 - .6 * shade) * (1 - smooth(slope, .7, 1.2));
    const count = Math.round((2 + 5 * F.grass) * fertile * (.6 + .8 * r()) * Math.min(1.4, .6 + crown * .5) * (1 - .8 * snow));
    // Tufts gather on one or two sides.
    const side = r() * 6.283, arc = 1.5 + 3.5 * r();
    for (let t = 0; t < count; t++) {
      const a = side + (r() - .5) * arc;
      const inner = 1 - F.clear;
      const d = collar * (.4 + .6 * r()) * inner + crown * (.25 + .75 * (1 - inner) * .6 + .55 * r());
      const tx = x + Math.cos(a) * d, tz = z + Math.sin(a) * d;
      const road = world.nearest(tx, tz);
      if (road && road.distance < 5.2) continue;
      const ty = land.ground(tx, tz, road);
      const roll = r();
      const kind: TuftKind = roll < .6 ? "bent" : "upright";
      const sz = .7 + .5 * r(), tall = sz * (.75 + .5 * r()) * (1 - .35 * snow) * (.85 + .3 * wet);
      const l = (.75 + .3 * r()) * (1 - .2 * shade) * (d < crown * .6 ? .85 : 1);
      const warm = r();
      out.push(make(kind, tx, ty, tz, r() * 6.283, .3, sz * (.9 + .4 * r()), tall, sz * (.9 + .4 * r()),
        l * (1.12 + .1 * warm), l * (.9 + .08 * r()), l * (.85 + .25 * (1 - warm) + .2 * snow)));
    }
  }
  return out;
}

// Crowns near a square tile as [x, z, radius, clearing, ...], for the
// round 5 ground cover.
export function bushCrowns(world: World, x0: number, z0: number, size: number) {
  const out: number[] = [], reg = registries.get(world);
  if (!reg) return out;
  const pad = 3;
  for (let i = Math.floor((x0 - pad) / BUSH_CELL); i <= Math.floor((x0 + size + pad) / BUSH_CELL); i++)
    for (let j = Math.floor((z0 - pad) / BUSH_CELL); j <= Math.floor((z0 + size + pad) / BUSH_CELL); j++) {
      const c = reg.source ? reg.source(i, j) : reg.cells.get(keyOf(i, j));
      if (!c) continue;
      for (let k = 0; k < c.length; k += INST) {
        const x = c[k], z = c[k + 2];
        if (x < x0 - pad || x >= x0 + size + pad || z < z0 - pad || z >= z0 + size + pad) continue;
        const p = reg.ctx.library.plants[c[k + I.plant]];
        out.push(x, z, Math.min(3, Math.max(.3, extentOf(p).r * c[k + I.sx])), footingOf(p).clear);
      }
    }
  return out;
}
