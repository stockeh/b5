import { PART, type BushPlant, type V3 } from "./lead-types";
import { rng } from "./growth-sim";
import type { Traits } from "./growth-types";

// Yucca glauca: one to four rosettes of stiff, narrow blades in a spiral,
// a skirt of dead blades below, and on some an old dry flower stalk.

export function growYucca(seed: number, t: Partial<Traits>): Omit<BushPlant, "species" | "variant"> {
  const r = rng(seed), age = t.age ?? .5, vigor = t.vigour ?? .6;
  const seg: number[] = [], cards: number[] = [], roots: V3[] = [];
  let height = 0, radius = 0, collar = .08;
  const heads = vigor > .9 ? 3 : 1;
  const a0 = r() * 6.283;
  const card = (p: V3, ax: V3, w: number, part: number, unit: number, along: number, us: number, hue: number) => {
    const l = Math.hypot(ax[0], ax[2]) || 1;
    // Blade faces outward and up.
    const sx = -ax[2] / l, sz = ax[0] / l, tw = (r() - .5) * .5;
    cards.push(p[0], p[1], p[2], ax[0], ax[1], ax[2], sx * w, tw * w, sz * w, part, r(), .85 + .3 * r(), hue, unit, along, us);
    height = Math.max(height, p[1] + ax[1]); radius = Math.max(radius, Math.hypot(p[0] + ax[0], p[2] + ax[2]));
  };
  const stick = (a: V3, b: V3, r0: number, r1: number, part: number, unit: number, order: number, along: number, us: number) => {
    seg.push(a[0], a[1], a[2], b[0], b[1], b[2], r0, r1, part, .9 + .2 * r(), .5, unit, order, along, us, 0);
    height = Math.max(height, b[1]); radius = Math.max(radius, Math.hypot(b[0], b[2]));
  };
  for (let h = 0; h < heads; h++) {
    const us = r(), size = (.55 + .5 * Math.min(1, age * 1.6)) * (h ? .6 + .3 * r() : 1) * (.9 + .2 * r());
    const ha = a0 + h * 2.4, hd = h ? .22 + .15 * r() : 0, cx = Math.cos(ha) * hd, cz = Math.sin(ha) * hd;
    const tx = Math.cos(ha) * (h ? .35 : .08), tz = Math.sin(ha) * (h ? .35 : .08);
    collar = Math.max(collar, hd + .08);
    roots.push([cx, 0, cz]);
    // The crown sits at ground level under its skirt of blades.
    const top = .035 * size;
    stick([cx, -.12, cz], [cx, .005, cz], .03 * size, .025 * size, PART.bark, h, 0, 0, us);
    const dead = heads > 1 ? 14 : Math.round(12 + 22 * age);
    // Up to 120 blades stay real geometry at mid range in the renderer.
    const n = heads > 1 ? 70 : Math.min(116 - dead, Math.round(80 + 30 * vigor));
    for (let i = 0; i < n; i++) {
      const f = i / n; // 0 innermost .. 1 outermost
      const a = i * 2.39996 + r() * .2, e = 1.45 - 1.15 * Math.pow(f, .8) + (r() - .5) * .2;
      const L = (.42 + .22 * r()) * size * (.75 + .3 * Math.sin(Math.PI * Math.min(1, f + .2)));
      let dx = Math.cos(a) * Math.cos(e) + tx, dy = Math.sin(e), dz = Math.sin(a) * Math.cos(e) + tz;
      const l = Math.hypot(dx, dy, dz); dx /= l; dy /= l; dz /= l;
      const b = .03 * size * (.4 + f);
      card([cx + Math.cos(a) * b, top - f * .03, cz + Math.sin(a) * b], [dx * L, dy * L, dz * L], .013 + .005 * r(), PART.leaf, h, .3 + .5 * f, us, Math.min(1, f * .7 + r() * .3));
    }
        for (let i = 0; i < dead; i++) {
      const a = r() * 6.283, e = -.12 + .4 * r() * r(), L = (.3 + .2 * r()) * size;
      const y = .02 + .05 * r();
      card([cx + Math.cos(a) * .03, y, cz + Math.sin(a) * .03], [Math.cos(a) * Math.cos(e) * L, Math.max(.005 - y, Math.sin(e) * L), Math.sin(a) * Math.cos(e) * L], .012, PART.dryLeaf, h, .2, us, r());
    }
    if (age > .4 && h === 0 && (age > .8 || vigor > .9)) {
      const H = (.8 + .4 * r()) * (age > .8 && r() < .5 ? .7 : 1), lx = (r() - .5) * .25, lz = (r() - .5) * .25;
      let p: V3 = [cx, top, cz];
      const m = 5, bare = H * .55;
      for (let i = 1; i <= m; i++) {
        const f = i / m * .55, q: V3 = [cx + lx * f * f * H, top + bare * i / m, cz + lz * f * f * H];
        stick(p, q, .011 * (1 - .5 * (f - .11)), .011 * (1 - .5 * f), PART.dead, h, 1, f, us);
        p = q;
      }
      // The pod-bearing raceme is one sprite, crossed for volume.
      const R = H * .45, ax: V3 = [lx * .5 * H, R, lz * .5 * H], a = r() * 3.14;
      for (let k = 0; k < 2; k++) {
        const w = R * .21, c = Math.cos(a + k * 1.5708) * w, s = Math.sin(a + k * 1.5708) * w;
        cards.push(p[0], p[1], p[2], ax[0], ax[1], ax[2], c, 0, s, PART.fruit, .5, 1, .5, h, .9, us);
      }
      height = Math.max(height, p[1] + R);
    }
  }
  return { seg: Float32Array.from(seg), cards: Float32Array.from(cards), units: heads, height, radius, collar, roots, age, vigor };
}
