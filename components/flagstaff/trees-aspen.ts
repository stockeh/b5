import * as THREE from "three";
import { Surface, seeded } from "./forest-model";

// A dormant quaking aspen grown from its branching rules. Stand-grown
// stems shed their lower limbs, leaving dark scars on the clear bole.
// The live crown is narrow: ascending limbs leave the stem at 30-50
// degrees, fork into alternate shoots and end in fine, forked twigs.

const { Vector3, MathUtils: { clamp, smoothstep } } = THREE;
const tau = 2 * Math.PI;
const polar = (a: number, r: number, y: number) => new Vector3(r * Math.cos(a), y, r * Math.sin(a));
const heading = (a: number, e: number) => polar(a, Math.cos(e), Math.sin(e));

export function grownAspen(variant: number, distant = false, mobile = false) {
  const stem = new Surface();
  const rand = seeded(197 * variant + 7349);
  const lean = polar(tau * rand(), .37 + rand() * .65, 0);
  const trunk = (t: number) => new Vector3(.088 * Math.sin(t * 11), 12 * t, .109 * Math.sin(t * 16)).addScaledVector(lean, t);
  const sections = distant || mobile ? 13 : 22;
  const steps = [-.067, 0, .025, ...Array.from({ length: sections - 1 }, (_, i) => (i + 2) / sections)];
  stem.limb(steps.map(trunk), steps.map(t => .108 * (1 - t ** 2) + .014 + .051 * Math.exp(-Math.max(0, t) * 68)),
    distant ? 6 : mobile ? 8 : 10, 1, true);

  const r = seeded(5150 + 977 * variant);
  const base = variant ? .40 : .34;

  // Scars and short stubs of shed limbs on the clear bole.
  if (!distant) for (let i = 0; i < (mobile ? 4 : 8); i++) {
    const t = .12 + (base - .1) * (i + r()) / (mobile ? 4 : 8), a = r() * tau, p = trunk(t);
    const stub = i % 3 === 0;
    stem.limb([p, p.clone().add(polar(a, stub ? .3 + .3 * r() : .15, stub ? .12 : .03))],
      [stub ? .03 : .045, stub ? .008 : .012], mobile ? 3 : 5, stub ? .3 : .08);
  }

  // Grow a shoot that bends upward toward the light.
  const grow = (from: THREE.Vector3, a: number, e: number, length: number, n: number, lift: number, g: () => number) => {
    const pts = [from.clone()];
    for (let i = 0; i < n; i++) {
      e = clamp(e + lift / n + (g() - .5) * .22, -.2, 1.45);
      a += (g() - .5) * .4;
      pts.push(pts[i].clone().addScaledVector(heading(a, e), length / n));
    }
    return pts;
  };
  const along = (pts: THREE.Vector3[], t: number) => {
    const f = clamp(t, 0, 1) * (pts.length - 1), i = Math.min(pts.length - 2, Math.floor(f));
    return { p: pts[i].clone().lerp(pts[i + 1], f - i), d: pts[i + 1].clone().sub(pts[i]).normalize() };
  };

  const limbs = 24;
  for (let i = 0; i < limbs; i++) {
    // Each limb has its own stream, so every tier grows the same skeleton.
    const g = seeded(811 + 131 * i + 7919 * variant);
    const t = base + (.97 - base) * (i + g()) / limbs;
    const f = (t - base) / (1 - base);
    const a = i * 2.4 + g() * 1.1;
    const env = Math.pow(Math.sin(Math.min(1, .25 + f * .8) * Math.PI), .8);
    const length = Math.min((1 - t) * 12 + .2, (.7 + 2.5 * env) * (.7 + .55 * g()));
    const e = .45 + .45 * f + (g() - .5) * .4;
    const from = trunk(t);
    const limb = grow(from, a, e, length, 4, .45, g);
    const thick = (.013 + .0075 * length) * (.85 + .3 * g());
    const frost = smoothstep(t, .35, .91);
    const tint = .42 + .32 * frost;
    if (distant) stem.twig([limb[0], limb[2], limb[4]], [1.25 * thick, .8 * thick, .3 * thick], tint);
    else if (mobile) stem.twig(limb, limb.map((_, k) => thick * (1.2 - .24 * k)), tint);
    else {
      stem.limb(limb, limb.map((_, k) => thick * (1.05 - .23 * k)), 4, tint);
      if (t < .7) stem.limb([from, from.clone().lerp(limb[1], .16 / (length / 4)).add(polar(a, .04, 0))], [thick * 1.9, .012], 5, .08);
    }

    // Alternate side shoots along the outer two thirds.
    const shoots = Math.round(1.3 + length * .8);
    for (let k = 0; k < shoots; k++) {
      const u = .3 + .62 * (k + g() * .6) / shoots;
      const { p, d } = along(limb, u);
      const side = k % 2 ? 1 : -1;
      const sa = Math.atan2(d.z, d.x) + side * (.5 + .7 * g());
      const se = Math.asin(clamp(d.y, -1, 1)) * .7 + (g() - .4) * .4;
      const sl = (.35 + .55 * length * (1.05 - u)) * (.7 + .5 * g());
      const shoot = grow(p, sa, se, sl, 2, .5, g);
      const rad = clamp(thick * (1 - .8 * u) * .75, .006, .013);
      const dark = .16 + .3 * frost + .1 * g();
      const twigs = Math.round(1 + sl * 1.1);
      const seeds = Array.from({ length: twigs }, () => [g(), g(), g(), g()]);
      if (distant) {
        if (k === shoots - 2) stem.twig([shoot[0], shoot[2]], [rad * 1.6, .006], dark + .15);
        continue;
      }
      stem.twig(shoot, [rad, rad * .65, .003], dark);
      seeds.forEach(([q0, q1, q2, q3], j) => {
        if (mobile && j % 2) return;
        const at = along(shoot, .35 + .65 * (j + q0 * .5) / twigs);
        const ta = Math.atan2(at.d.z, at.d.x) + (j % 2 ? 1 : -1) * (.35 + .6 * q1);
        const te = Math.asin(clamp(at.d.y, -1, 1)) + (q2 - .35) * .6;
        const tl = (.18 + .32 * q3) * (.7 + .4 * sl);
        const mid = at.p.clone().addScaledVector(heading(ta, te), tl * .55);
        const end = mid.clone().addScaledVector(heading(ta + (q0 - .5) * .8, te + .35), tl * .5);
        if (mobile || j % 4) stem.twig([at.p, end], [.0052, .0018], dark * 1.1);
        else stem.twig([at.p, mid, end], [.0052, .0036, .0016], dark * (1 + .25 * q2));
      });
    }
    if (!distant) {
      // Terminal fork.
      const end = limb[4], d = along(limb, 1).d, ta = Math.atan2(d.z, d.x);
      for (const s of [-1, 1]) {
        const tip = grow(end, ta + s * .5, Math.asin(d.y) - .1, .35 + .3 * g(), 2, .4, g);
        if (mobile) stem.twig([tip[0], tip[2]], [.008, .0025], .2 + .3 * frost);
        else stem.twig(tip, [.0065, .004, .0018], .2 + .3 * frost);
      }
    }
  }
  return stem.geometry();
}
