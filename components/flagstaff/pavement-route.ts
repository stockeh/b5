import * as THREE from "three";
import { canopyData, eachCrown, winterStand } from "./forest-shadows";
import { roadBank } from "./road-bank";
import type { World } from "./world";

// Everything about the pavement that varies along the route but is
// constant across a lane is integrated once on the CPU and baked into
// compact vertex attributes of the road ribbons. The shader spends
// neither a sampler nor noise on it.

const { smoothstep, clamp, lerp } = THREE.MathUtils;
const count = 3072;

function hash(n: number) {
  n = Math.imul(n ^ (n >>> 15), 0x2c1b3c6d);
  n = Math.imul(n ^ (n >>> 12), 0x297a2d39);
  return ((n ^ (n >>> 15)) >>> 0) / 4294967296;
}

// Smooth value noise in [-1, 1].
function wander(s: number, period: number, seed: number) {
  const x = s / period, i = Math.floor(x), t = x - i;
  const u = t * t * t * (t * (t * 6 - 15) + 10);
  return lerp(hash(i * 31 + seed * 7919), hash((i + 1) * 31 + seed * 7919), u) * 2 - 1;
}

// Catmull-Rom spline through [station, value] knots.
function spline(knots: [number, number][]) {
  return (s: number) => {
    let i = 0;
    while (i < knots.length - 2 && s > knots[i + 1][0]) i++;
    const [s1, p1] = knots[i], [s2, p2] = knots[i + 1];
    const [s0, p0] = knots[Math.max(0, i - 1)], [s3, p3] = knots[Math.min(knots.length - 1, i + 2)];
    const h = s2 - s1, t = clamp((s - s1) / h, 0, 1);
    const m1 = (p2 - p0) / (s2 - s0) * h, m2 = (p3 - p1) / (s3 - s1) * h;
    const t2 = t * t, t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * p1 + (t3 - 2 * t2 + t) * m1 + (3 * t2 - 2 * t3) * p2 + (t3 - t2) * m2;
  };
}

// Albedo gain and warmth fitted against the reference drive. The lower
// canyon is lighter and warmer; the upper forest and pasture are neutral.
const gain = spline([[0, 1.5], [750, 1.62], [1600, 1.3], [2100, 1.3], [3200, 1.15], [5000, 1.12],
  [7000, 1.2], [8050, 1.4], [9000, 1.22], [10500, 1.12], [11300, 1.08], [12300, 1.1]]);
const warmth = spline([[0, .8], [750, 1], [1600, .6], [2300, .6], [3200, .3], [5500, .22],
  [7000, .08], [9000, .05], [11000, .1], [12300, .12]]);
// Lane snow seen in the drive: white tracks at 12:00, streaks at 12:52,
// a nearly bare meadow at 13:37, filled lanes at 15:02.
const observed = spline([[6600, .35], [6800, .6], [7130, .6], [7400, .52], [7580, .5], [7780, .15],
  [7980, .25], [8075, .36], [8140, .8], [8230, .85], [8350, .52], [8500, .5], [8700, .68],
  [8900, .78], [9060, .95], [9200, .7], [9330, .5], [9500, .1]]);

function blur(v: Float32Array, radius: number) {
  const out = new Float32Array(v.length);
  for (let i = 0; i < v.length; i++) {
    let sum = 0, w = 0;
    for (let k = -radius; k <= radius; k++) {
      const g = radius + 1 - Math.abs(k);
      sum += g * v[clamp(i + k, 0, v.length - 1)];
      w += g;
    }
    out[i] = sum / w;
  }
  return out;
}

function build(world: World) {
  const spacing = world.length / (count - 1);
  const at = (i: number) => i * spacing;
  const stations = Array.from({ length: count }, (_, i) => ({ ...world.sample(at(i)) }));
  const field = () => new Float32Array(count);
  let curve = field(), grade = field();
  for (let i = 0; i < count; i++) {
    const a = stations[Math.max(0, i - 2)], b = stations[Math.min(count - 1, i + 2)], h = stations[i];
    // Positive curvature turns right.
    curve[i] = ((b.dx - a.dx) * -h.dz + (b.dz - a.dz) * h.dx) / (4 * spacing);
    grade[i] = h.grade;
  }
  curve = blur(curve, 3);
  grade = blur(grade, 3);

  // Shade cast on each lane by terrain to the south during the day.
  const shade = [field(), field()], banked = [field(), field()];
  for (let i = 0; i < count; i++) {
    const s = at(i), h = stations[i];
    if (s < 6600 || s > 9500) continue;
    for (let k = 0; k < 2; k++) {
      const side = k ? 1 : -1;
      const x = h.x - h.dz * 1.6 * side, z = h.z + h.dx * 1.6 * side;
      let horizon = 0;
      for (const r of [8, 16, 30, 50]) horizon = Math.max(horizon, (world.height(x + .3 * r, z + r) - h.y) / r);
      shade[k][i] = smoothstep(horizon, .15, .6);
      banked[k][i] = world.height(h.x - h.dz * 9 * side, h.z + h.dx * 9 * side) - h.y;
    }
  }

  const wear = new Float32Array(count * 4), tone = new Float32Array(count * 4), flow = new Float32Array(count * 4);
  const put = (to: Float32Array, i: number, a: number, b: number, c: number, d: number) => to.set([a, b, c, d], 4 * i);
  const wet = world.wetness.value > 0;
  let ribbons: THREE.BufferGeometry[] = [];

  const byte = (v: number) => Math.round(clamp(v, 0, 1) * 255);
  const read = (from: Float32Array, s: number, c: number) => {
    const x = clamp(s / spacing, 0, count - 1), i = Math.min(count - 2, Math.floor(x));
    return lerp(from[4 * i + c], from[4 * i + 4 + c], x - i);
  };
  // Four normalized bytes per vertex and attribute.
  function bake(geometry: THREE.BufferGeometry, name: string, encode: (s: number) => number[]) {
    const uv = geometry.getAttribute("uv");
    let attribute = geometry.getAttribute(name) as THREE.BufferAttribute | undefined;
    if (!attribute) {
      attribute = new THREE.BufferAttribute(new Uint8Array(uv.count * 4), 4, true);
      geometry.setAttribute(name, attribute);
    }
    const out = attribute.array as Uint8Array;
    let last = NaN, row: number[] = [];
    for (let v = 0; v < uv.count; v++) {
      const s = uv.getY(v);
      if (s !== last) { last = s; row = encode(s).map(byte); }
      out.set(row, 4 * v);
    }
    attribute.needsUpdate = true;
  }
  const snowy = (g: THREE.BufferGeometry) => {
    const uv = g.getAttribute("uv");
    return uv.getY(uv.count - 1) > 6600 && uv.getY(0) < 9500;
  };
  const snow = (s: number) => [read(flow, s, 0), read(flow, s, 1)];
  function bakeSnow() {
    for (const g of ribbons) {
      if (!snowy(g)) continue;
      if (wet) bake(g, "routeSnow", s => [...snow(s), 0, 0]);
      else bake(g, "routeTone", s => [read(tone, s, 0) - .9, read(tone, s, 1), ...snow(s)]);
    }
  }

  function fill() {
    const shaded = shade.map(v => blur(v, 2));
    for (let i = 0; i < count; i++) {
      const s = at(i), k = curve[i], g = grade[i];
      const bend = Math.tanh(k / .03), tight = Math.abs(bend);
      // Drivers cut toward the apex. On the inside lane the edge line
      // limits the cut; on the outside lane they drift over the crown.
      const shift = [0, 1].map(lane => {
        const side = lane ? 1 : -1;
        const inside = bend * side > 0;
        const cut = side * bend * (inside ? .16 : .34);
        return cut + .13 * wander(s, 70, 11 + lane) + .06 * wander(s, 23, 21 + lane);
      });
      // Lateral scatter grows in bends and on fast descents.
      const spread = .2 + .11 * tight + .05 * smoothstep(-g, .03, .1) + .04 * wander(s, 90, 31);
      // Braking and cornering load the surface. Look ahead for braking.
      const ahead = Math.abs(Math.tanh(curve[Math.min(count - 1, i + 6)] / .03));
      const load = clamp(.35 + .45 * Math.max(tight, ahead) + 2.5 * Math.abs(g) + .15 * wander(s, 120, 41), 0, 1);
      put(wear, i, shift[0], shift[1], spread, load);

      // Paving contracts cover a few hundred metres each.
      const lot = s / 420 + .4 * wander(s, 900, 51);
      const lotTone = lerp(hash(Math.floor(lot) + 977), hash(Math.floor(lot) + 978), smoothstep(lot % 1, .93, 1)) - .5;
      const level = gain(s) * (1 + .14 * lotTone + .06 * wander(s, 130, 61));
      const warm = clamp(warmth(s) + .12 * wander(s, 300, 71), 0, 1);
      put(tone, i, level, warm, 0, 0);

      // Water lingers in sags, on flat grades and on the low side.
      const sag = clamp((grade[Math.min(count - 1, i + 4)] - grade[Math.max(0, i - 4)]) * 12, -1, 1);
      const hold = clamp(.7 - 4 * Math.abs(g) + .3 * sag + .2 * wander(s, 40, 101), 0, 1);
      const bank = clamp(roadBank(world, s) / .06, -1, 1);

      let left = 0, right = 0;
      if (s > 6600 && s < 9500) {
        const base = clamp(observed(s), 0, 1);
        const grove = smoothstep(s, 8080, 8150) * (1 - smoothstep(s, 8260, 8450));
        const snow = [0, 1].map(lane => {
          const side = lane ? 1 : -1;
          const shelter = shaded[lane][i];
          const wall = smoothstep(banked[lane][i], 0, 4);
          const patch = .12 * wander(s, 34, 111 + lane) + .08 * wander(s, 11, 121 + lane);
          const kept = base * (.85 + .4 * shelter + .12 * wall) + patch * (.4 + base)
            + grove * (side > 0 ? .12 : -.2);
          // Tyres still lose grip here (ground.ts), so keep some in view.
          return clamp(Math.max(kept, .75 * base), 0, 1);
        });
        [left, right] = snow;
      }
      put(flow, i, left, right, hold, bank);
    }
  }
  fill();

  // Crowns south of the road keep snow on it. The inventory arrives
  // after the road is built; the snow is rebaked once it does.
  const cells = new Map<number, number[]>();
  const key = (x: number, z: number) => Math.floor(x / 32) * 4096 + Math.floor(z / 32);
  for (let i = 0; i < count; i++) {
    if (at(i) < 6600 || at(i) > 9500) continue;
    const c = key(stations[i].x, stations[i].z);
    const list = cells.get(c);
    if (list) list.push(i); else cells.set(c, [i]);
  }
  canopyData(world).then(trees => {
    const cover = [field(), field()];
    eachCrown(trees, (x, z, h, w) => {
      const cx = Math.floor(x / 32), cz = Math.floor(z / 32);
      for (let a = -1; a <= 1; a++) for (let b = -2; b <= 1; b++) {
        const list = cells.get((cx + a) * 4096 + cz + b);
        if (!list) continue;
        for (const i of list) {
          const p = stations[i];
          // Midday March sun stands about 45 degrees up in the south.
          const north = z - p.z;
          if (north < -6 || north > h * 1.4) continue;
          const reach = Math.max(0, north);
          const { pale } = winterStand(x, z, h, w, at(i));
          for (let lane = 0; lane < 2; lane++) {
            const side = lane ? 1 : -1;
            const lx = p.x - p.dz * 1.8 * side - (x - .25 * reach);
            const lz = p.z + p.dx * 1.8 * side - z;
            const r = .5 * w + 2;
            if (Math.abs(lx) > r || -lz < -r || -lz > h * 1.3) continue;
            const fall = 1 - (lx / r) ** 2;
            cover[lane][i] += (pale ? .12 : .3) * fall;
          }
        }
      }
    });
    for (let lane = 0; lane < 2; lane++)
      for (let i = 0; i < count; i++) shade[lane][i] = 1 - (1 - shade[lane][i]) * Math.exp(-cover[lane][i]);
    fill();
    bakeSnow();
  }).catch(() => {});

  return {
    attach(list: THREE.BufferGeometry[]) {
      ribbons = list;
      for (const g of list) {
        bake(g, "routeWear", s => [.5 + read(wear, s, 0), .5 + read(wear, s, 1), read(wear, s, 2) * 2, read(wear, s, 3)]);
        bake(g, "routeTone", s => [read(tone, s, 0) - .9, read(tone, s, 1),
          ...(wet ? [read(flow, s, 2), .5 + .5 * read(flow, s, 3)] : snow(s))]);
        if (wet && snowy(g)) bake(g, "routeSnow", s => [...snow(s), 0, 0]);
      }
    },
  };
}

const cache = new WeakMap<World, ReturnType<typeof build>>();
// Side roads carry no attributes and read zeros, which select defaults.
export function bakeRoute(world: World, ribbons: THREE.BufferGeometry[]) {
  let route = cache.get(world);
  if (!route) cache.set(world, route = build(world));
  route.attach(ribbons);
}

export const routeVertex = /* glsl */ `
attribute vec4 routeWear, routeTone;
varying vec4 vRouteWear;  // left and right lane shift (outward), scatter, load
varying vec4 vRouteTone;  // albedo gain, warmth, then snow or drainage
#ifdef ROUTE_WET
attribute vec4 routeSnow;
varying vec2 vRouteSnow;
#endif
`;

export const routeFetch = /* glsl */ `
  vRouteWear = routeWear.z > 0. ? vec4(routeWear.xy - .5, routeWear.z * .5, routeWear.w) : vec4(0., 0., .22, .4);
  vRouteTone = routeWear.z > 0. ? vec4(routeTone.x + .9, routeTone.yzw) : vec4(1.12, .3, 0., 0.);
  #ifdef ROUTE_WET
    vRouteTone.zw = routeWear.z > 0. ? vec2(routeTone.z, routeTone.w * 2. - 1.) : vec2(.4, 0.);
    vRouteSnow = routeSnow.xy;
  #endif
`;

export const routeCommon = /* glsl */ `
varying vec4 vRouteWear;
varying vec4 vRouteTone;
#ifdef ROUTE_WET
varying vec2 vRouteSnow;
#define routeSnowCover vRouteSnow
#define routeDrain vRouteTone.zw
#else
#define routeSnowCover vRouteTone.zw
#endif
`;
