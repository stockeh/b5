import * as THREE from "three";
import { CanopyVolume } from "./forest-canopy";
import { Surface, seeded } from "./forest-model";
import { tuftColumns, tuftExtent, tuftRows } from "./trees-tufts";

// A ponderosa pine grown from its branching rules. The trunk puts out
// one whorl of limbs a year. Each limb grows in annual increments that
// sag under their own weight and turn back up toward the light, and
// each node may fork into side shoots. Needles persist for only a few
// years, so foliage sits in tufts near the shoot tips and the inner
// crown of an older tree is open wood.

const { Vector3, MathUtils: { clamp, lerp, smoothstep } } = THREE;
const tau = 2 * Math.PI;
const up = new Vector3(0, 1, 0);
const polar = (a: number, r: number, y: number) => new Vector3(r * Math.cos(a), y, r * Math.sin(a));

type Wood = { points: THREE.Vector3[]; radii: number[]; sides: number; tint: number; cast: boolean; fine: boolean };
type Tuft = { centre: THREE.Vector3; axis: THREE.Vector3; half: number; width: number; tile: number;
  flip: number; value: number; hue: number; keep: boolean; cast: boolean; far: number; rank: number; wood?: number[]; bend?: THREE.Vector3; owner?: Tuft };
type Crown = { trunk: Wood[]; wood: Wood[]; tufts: Tuft[]; volume: CanopyVolume };

// Per form: live crown base, roundness of the top (0 conical, 1 flat),
// limb droop, density and limb length.
const habits = [
  { base: .14, round: .55, droop: .10, dense: 1.05, reach: 1.0 },
  { base: .42, round: .85, droop: .16, dense: .95, reach: 1.05 },
  { base: .22, round: .15, droop: .02, dense: 1.1, reach: .95 },
  { base: .19, round: .6, droop: .18, dense: 1.0, reach: 1.0 },
  { base: .32, round: .7, droop: .08, dense: .95, reach: 1.0 },
  { base: .37, round: .2, droop: .04, dense: 1.0, reach: 1.0 },
  { base: .19, round: .65, droop: .12, dense: 1.0, reach: 1.0 },
  { base: .39, round: .9, droop: .2, dense: .9, reach: 1.05 },
  { base: .24, round: .25, droop: .03, dense: 1.05, reach: .95 },
];

const tuning = { budget: 950, size: .86, keep: .55 };

function skeleton(variant: number, mobile: boolean): Crown {
  const habit = habits[variant];
  // Same trunk line, girth and second leader as the earlier forms, so
  // hand-placed landmark trees keep their lean.
  const rand = seeded(4839 + 241 * variant);
  const lean = polar(rand() * tau, .18 + 1.16 * rand(), 0);
  const form = seeded(1098 + variant * 1663);
  const bend = polar(form() * tau, .09 + form() * .31, 0);
  const pitch = form() * 2.22;
  const leader = (t: number) => new Vector3(.085 * Math.sin(9 * t), 12 * t, .093 * Math.sin(11 * t))
    .addScaledVector(lean, t * t).addScaledVector(bend, t * Math.sin(pitch + 8 * t));
  const girth = .161 + .094 * rand();
  rand();
  const wind = tau * rand();
  const second = [0, 3, 4, 6, 8].includes(variant);
  const split = .38 + form() * .29;
  const splitAxis = polar(wind, 1.13 + form() * .89, 0);
  const sideLeader = (t: number) => leader(t).addScaledVector(splitAxis, Math.sin((t - split) / (1 - split) * 1.52));

  const trunk: Wood[] = [], wood: Wood[] = [], tufts: Tuft[] = [];
  const sections = mobile ? 12 : 16;
  const path = [-.072, 0, .021, ...Array.from({ length: sections }, (_, i) => (i + 1) / sections)];
  trunk.push({ points: path.map(leader), sides: mobile ? 8 : 11, tint: .98, cast: true, fine: false,
    radii: path.map(t => girth * (.05 + Math.pow(1 - t, .8) + .41 * Math.exp(-Math.max(t, 0) * 68))) });
  const roots = seeded(37119 + variant * 913);
  for (let i = 0; i < 6; i++) {
    const angle = i * 2.4 + roots() * .56;
    const shoulder = polar(angle, girth * 1.30, .038);
    const tip = polar(angle + .23, .39 + .22 * roots(), -.51);
    wood.push({ points: [leader(.028 + roots() * .044), shoulder, tip], radii: [girth * .46, girth * .62, .031],
      sides: 4, tint: 1.09, cast: false, fine: false });
  }
  if (second) {
    const us = Array.from({ length: 8 }, (_, i) => i / 7);
    wood.push({ points: us.map(u => sideLeader(split + u * (.918 - split))), radii: us.map(u => girth * (.45 - .4 * u)),
      sides: 5, tint: .92, cast: true, fine: false });
  }

  const r = seeded(90211 + 7717 * variant);
  const jitter = (s: number) => (r() - .5) * 2 * s;

  let limbTone = 1;
  function tuft(tip: THREE.Vector3, dir: THREE.Vector3, size: number, vigour: number, rank = 1) {
    // Vigorous shoots carry fuller clusters.
    const pick = r();
    const tile = vigour > .75 ? 2 + Math.floor(pick * 6) : vigour > .45 ? 1 + Math.floor(pick * 5) : Math.floor(pick * 4);
    const half = .5 * size;
    const axis = dir.clone().normalize();
    if (tip.y > 11.6 && axis.y > .3 && Math.hypot(axis.x, axis.z) > .1) { axis.y = .3; axis.normalize(); }
    tufts.push({ centre: tip.clone().addScaledVector(axis, half * .7), axis, half, width: half,
      tile, flip: r() < .5 ? -1 : 1, value: limbTone * (.9 + .2 * r()), hue: r() - .5, keep: true, cast: false, far: 1, rank });
  }

  // Grow one shoot as a chain of increments.
  function shoot(base: THREE.Vector3, heading: number, elevation: number, length: number, steps: number,
                 sag: number, lift: number, wander: number) {
    const pts = [base.clone()];
    let a = heading, e = elevation;
    const step = length / steps;
    for (let i = 0; i < steps; i++) {
      const t = i / steps;
      e += (lift * t * 1.6 - sag * (1 - t)) / steps * 2 + jitter(.09);
      e = clamp(e, -.9, 1.35);
      a += jitter(wander);
      pts.push(pts[i].clone().add(polar(a, Math.cos(e) * step, Math.sin(e) * step)));
    }
    return pts;
  }
  const along = (pts: THREE.Vector3[], t: number) => {
    const f = clamp(t, 0, 1) * (pts.length - 1), i = Math.min(pts.length - 2, Math.floor(f));
    return { p: pts[i].clone().lerp(pts[i + 1], f - i), d: pts[i + 1].clone().sub(pts[i]).normalize() };
  };

  const size = .62 * tuning.size;
  const spacing = lerp(.5, .68, habit.round);
  let y = 1.0;
  const gapSide = r() * tau;
  while (y < 11.75) {
    const t = y / 12;
    const f = (t - habit.base) / (1 - habit.base);
    const season = .7 + .55 * r();
    const count = f < 0 ? 1 + Math.floor(r() * 2) : 2 + Math.floor(r() * 3);
    const turn = r() * tau;
    for (let k = 0; k < count; k++) {
      const a = turn + tau * (k + jitter(.3)) / count;
      const lee = Math.cos(a - wind);
      const level = t + jitter(.012);
      const forked = second && level > split + .04 && level < .9 && lee > .2;
      const base = forked ? sideLeader(level) : leader(level);
      if (f < 0 || r() < .04 + .08 * habit.round) {
        // Dead stubs and the odd longer snag below the live crown.
        if (f < 0 && r() < .7) continue;
        const len = .15 + (f < 0 ? 1.1 : .8) * r() ** 2.5;
        if (f >= 0 && (f > .5 || len < .4)) continue;
        const pts = shoot(base, a, jitter(.3) - .1, len, 2, .3, .2, .3);
        const rad = .012 + .022 * len;
        wood.push({ points: pts, radii: [rad * 1.3, rad * .7, rad * .25], sides: 3, tint: 1.0, cast: false, fine: len < .5 });
        continue;
      }
      // Crown envelope: conical when young, ovoid to flat-topped with age.
      const cone = Math.pow(1 - f, .5);
      const ovoid = Math.pow(Math.max(0, 1 - Math.pow(f, 2.6)), .55) * (.82 + .18 * Math.sin(Math.min(1, f * 2.2) * 1.57));
      const env = lerp(cone, ovoid, habit.round);
      const gap = .9 + (.1 + .15 * habit.round) * Math.cos(a - gapSide + f * 7) + .12 * lee;
      const limit = 2.5 + 1.2 * smoothstep(level, .22, .5);
      const length = Math.min(limit, (.45 + 3.25 * env * habit.reach) * season * gap * (.65 + .6 * r()) * (forked ? .75 : 1));
      // Young limbs leave the stem 40-50 degrees off vertical. Older
      // ones settle toward horizontal or below.
      const age = 1 - f;
      const elevation = lerp(.75, .05, Math.pow(age, .8)) + jitter(.25);
      const steps = length > 1.6 ? 5 : 3;
      const pts = shoot(base, a, elevation, length, steps, (.15 + 1.6 * habit.droop) * age * 1.2, .5 + .8 * r(), .18);
      // Hold the upper limbs inside the surveyed height.
      const rise = Math.max(...pts.map(p => p.y)) - base.y, room = Math.max(.1, 11.9 - base.y);
      if (rise > room) for (const p of pts) p.y = base.y + (p.y - base.y) * room / rise;
      const rad = .010 + .015 * length * (.7 + .6 * age);
      wood.push({ points: pts, radii: pts.map((_, i) => rad * (i ? 1 - .82 * i / steps : 1.2)),
        sides: !mobile && rad > .042 ? 4 : 3, tint: .8, cast: level < .45 && rad > (mobile ? .05 : .04), fine: false });

      const vigour = clamp(.95 - .45 * age + jitter(.25), 0, 1);
      const end = along(pts, 1);
      const s = size * (.8 + .4 * r());
      // Each limb's foliage shares one exposure and vigour, so tufts
      // read as masses on that limb.
      limbTone = .85 + .3 * r();
      const lush = .75 + .45 * r();
      tuft(end.p, end.d.clone().add(polar(0, 0, .35)), s * 1.15, vigour + .2, 0);
      // Needles persist several years behind the tip on vigorous limbs.
      const persist = clamp(lerp(.78, .56, habit.round * (.4 + .6 * age)) * lush, .3, .85);
      for (let d = .3; d < Math.min(length * .6, .3 + persist); d += .28 + .1 * r()) {
        const back = along(pts, 1 - d / length);
        tuft(back.p, back.d.clone().add(polar(r() * tau, .6, .5 + .3 * r())), s * .95, vigour, d < .5 ? .3 : 1);
      }
      // Lateral shoots at annual nodes, mostly in the outer crown.
      const nodes = Math.max(0, Math.round(length / .28 * habit.dense * lush));
      for (let n = 0; n < nodes; n++) {
        const u = 1 - persist * (n + .6 + jitter(.3)) / nodes;
        if (u < .2) break;
        const { p, d } = along(pts, u);
        const heading = Math.atan2(d.z, d.x);
        const pair = r() < .45 * lush ? 2 : 1;
        for (let q = 0; q < pair; q++) {
          const side = (n + q) % 2 ? 1 : -1;
          const reach = Math.min((.25 + .85 * (1 - u) + .2 * r()) * Math.min(1.2, .5 + length * .3), Math.max(.2, 12.1 - p.y));
          const lat = shoot(p, heading + side * (.55 + .6 * r()), Math.asin(clamp(d.y, -1, 1)) * .6 + jitter(.2),
            reach, 2, .1, .5 + .4 * r(), .1);
          const tip = along(lat, 1);
          const v = clamp(vigour + jitter(.3) - .1, 0, 1);
          tuft(tip.p, tip.d.clone().add(polar(r() * tau, .3, .1 + .45 * r())), s * (.75 + .45 * r()), v, .4);
          const owner = tufts[tufts.length - 1];
          for (let w = .62; w > .25 && reach * w > .18; w -= .3) {
            const mid = along(lat, w);
            tuft(mid.p, mid.d.clone().add(polar(heading + jitter(1.8), .9, .2 + .5 * r())), s * (.7 + .3 * r()), v - .1, 1.1);
          }
          // A bent, tapered strip carries the side shoot into its tuft.
          tufts.push({ centre: lat[0], bend: lat[1], axis: lat[2], owner,
            half: 0, width: .005 + .006 * reach, tile: -1, flip: 1, value: 1, hue: 0,
            keep: false, cast: false, far: 0, rank: 9, wood: [1, .65, .3] });
        }
      }
    }
    y += spacing * (.75 + .5 * r()) * (1 - .25 * t);
  }
  // Leader and its last whorls.
  limbTone = 1;
  tuft(leader(.975), up, size, .9);
  for (let i = 0; i < 5; i++) {
    const b = leader(.93 + .01 * i);
    tuft(b.add(polar(i * 2.4, .12, 0)), polar(i * 2.4 + pitch, .8, 1), size * .9, .7);
  }
  if (second) for (let i = 0; i < 9; i++) {
    const at = .78 + .13 * r();
    const b = sideLeader(at), a = i * 2.4;
    const pts = shoot(b, a, .5, .3 + .7 * r() * (1 - (at - .78) * 4), 2, .1, .8, .2);
    wood.push({ points: pts, radii: [.025, .016, .006], sides: 3, tint: .86, cast: false, fine: false });
    tuft(pts[2], along(pts, 1).d, size, .8);
    tuft(pts[1], along(pts, .5).d.add(polar(a, .3, .6)), size * .9, .6);
  }

  // Hold every form to one budget. Surplus clusters are folded into
  // their neighbours by enlarging the survivors (stochastic pruning).
  const foliage = tufts.filter(c => !c.wood);
  const budget = Math.round(tuning.budget * (mobile ? .6 : 1) * (.8 + .2 * (1 - habit.base) / .8));
  const order = seeded(77 + variant);
  // Terminal tufts outlive the fillers behind them, so every limb
  // keeps its outline at a distance.
  const keyed = foliage.map(c => ({ c, k: c.rank + .9 * order() }));
  keyed.sort((p, q) => p.k - q.k);
  const total = foliage.length;
  const kept = Math.min(total, budget);
  const grow = mobile ? Math.pow(total / kept / 1.5, .4) * 1.05 : Math.pow(total / kept, .4);
  const volume = new CanopyVolume();
  const out: Tuft[] = [];
  const keepShare = mobile ? .6 : tuning.keep;
  const survivors = Math.round(kept * keepShare);
  keyed.slice(0, kept).forEach(({ c }, i) => {
    c.half *= grow; c.width *= grow;
    c.keep = i < survivors;
    if (c.keep && c.tile < 2) c.tile += 2;
    // Overlap means area need not be fully restored.
    c.far = c.keep ? Math.pow(1 / keepShare, .38) : 0;
    c.cast = c.keep && i % 5 < 2;
    volume.add(c.centre.clone().addScaledVector(c.axis, -c.half), c.centre.clone().addScaledVector(c.axis, c.half),
      4 * c.half * c.width * 1.4);
    out.push(c);
  });
  volume.bake();
  const alive = new Set(out);
  const twigs = mobile ? [] : tufts.filter(c => c.wood && alive.has(c.owner!));
  return { trunk, wood, tufts: out.concat(twigs), volume };
}

const crowns = new Map<number, Crown>();

function foliageGeometry(crown: Crown, detail: boolean) {
  const position: number[] = [], normal: number[] = [], color: number[] = [], uv: number[] = [];
  const axis: number[] = [], card: number[] = [], index: number[] = [];
  const open = new Vector3(), n = new Vector3(), o = new Vector3();
  // Casters first, then other survivors, then near-only detail.
  const list = crown.tufts.filter(c => detail || c.keep)
    .sort((a, b) => (+b.cast - +a.cast) || (+b.keep - +a.keep));
  let shadow = 0, reach = 0;
  for (const c of list) {
    if (c.wood) {
      // Short shoots are hidden by their tufts and need one segment.
      const long = c.centre.distanceToSquared(c.axis) > .36;
      const pts = long ? [c.centre, c.bend!, c.axis] : [c.centre, c.axis], first = position.length / 3;
      const v = clamp((crown.volume.sample(c.bend!.x, c.bend!.y, c.bend!.z, open) - .22) / .56, 0, 1);
      pts.forEach((q, i) => {
        o.subVectors(pts[Math.min(pts.length - 1, i + 1)], pts[Math.max(0, i - 1)]).multiplyScalar(.5);
        for (const sx of [-1, 1]) {
          position.push(q.x, q.y, q.z);
          normal.push(0, 1, 0);
          axis.push(o.x, o.y, o.z);
          uv.push(sx, i / (pts.length - 1));
          color.push(.9, .9, .9, v * .8);
          card.push(sx * c.wood![i === pts.length - 1 ? 2 : i], 0, c.width, -1);
        }
        const k = first + 2 * i;
        if (i) index.push(k - 2, k - 1, k, k, k - 1, k + 1);
      });
      continue;
    }
    const p = c.centre;
    const v = clamp((crown.volume.sample(p.x, p.y, p.z, open) - .22) / .56, 0, 1);
    o.set(p.x, .8, p.z).normalize();
    const lean = Math.min(1, open.length() * 2.2);
    open.y *= .55;
    n.copy(o).multiplyScalar(.6).addScaledVector(c.axis, .35);
    if (open.lengthSq() > 1e-6) n.addScaledVector(open.normalize(), 1.1 * lean);
    n.y += .4;
    n.normalize();
    const first = position.length / 3;
    const col = c.tile % tuftColumns, row = Math.floor(c.tile / tuftColumns);
    const val = c.value * (.74 + .52 * v);
    const [l0, r0, l1, r1, ey] = tuftExtent[c.tile];
    for (const [sx, sy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
      position.push(p.x, p.y, p.z);
      normal.push(n.x, n.y, n.z);
      axis.push(c.axis.x * c.half, c.axis.y * c.half, c.axis.z * c.half);
      const right = sx * c.flip > 0, x = sy > 0 ? (right ? r1 : l1) : (right ? r0 : l0);
      const u = .5 + x, w = sy > 0 ? ey : 0;
      uv.push((col + .004 + .992 * u) / tuftColumns, (row + .004 + .992 * w) / tuftRows);
      card.push(2 * x * c.flip, sy > 0 ? 2 * ey - 1 : -1, c.width, c.far);
      color.push(val * (.86 + .28 * v + .12 * c.hue), val * (.95 + .12 * v), val * (1.04 - .14 * v - .15 * c.hue), v);
    }
    index.push(first, first + 1, first + 2, first + 2, first + 1, first + 3);
    if (c.cast) shadow += 6;
    reach = Math.max(reach, c.half * Math.max(1, c.far) * 1.2);
  }
  const g = new THREE.BufferGeometry();
  const Packed = "Float16Array" in globalThis ? THREE.Float16BufferAttribute : THREE.Float32BufferAttribute;
  g.setAttribute("position", new THREE.Float32BufferAttribute(position, 3));
  g.setAttribute("normal", new Packed(normal, 3));
  g.setAttribute("color", new Packed(color, 4));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute("branchOffset", new THREE.Float32BufferAttribute(axis, 3));
  g.setAttribute("tuftCard", new Packed(card, 4));
  g.setIndex(index);
  g.userData.shadowCount = shadow;
  // How far a card extends past its stored centre.
  g.userData.reach = reach;
  return g;
}

export function grownPine(variant: number, detail: boolean, mobile = false) {
  const key = 2 * variant + (mobile ? 1 : 0);
  let crown = crowns.get(key);
  if (!crown) crowns.set(key, crown = skeleton(variant, mobile));
  const bark = new Surface(undefined, crown.volume);
  bark.mobile = mobile;
  bark.taper = mobile && !detail;
  for (const w of crown.trunk) bark.limb(w.points, w.radii, w.sides, w.tint, true);
  for (const w of crown.wood) {
    if (w.fine && (!detail || mobile)) continue;
    bark.unshadowed = !w.cast;
    bark.taper = (mobile && !detail) || w.fine;
    let { points, radii } = w;
    // Distant limbs keep every other joint.
    if (!detail && !w.cast && points.length > 3) {
      const last = points.length - 1;
      const pick = [0, Math.round(last / 2), last];
      points = pick.map(i => w.points[i]);
      radii = pick.map(i => w.radii[i]);
    }
    bark.limb(points, radii, detail || w.cast ? w.sides : 3, w.tint);
  }
  // The middle tier is built last, so release the skeleton after it.
  if (!detail) crowns.delete(key);
  return { bark: bark.geometry(), sprays: foliageGeometry(crown, detail) };
}

// Only part of the surviving clusters cast, so each caster grows.
export const tuftShadowGrowth = (mobile: boolean) => mobile ? 1.5 : 1.6;
