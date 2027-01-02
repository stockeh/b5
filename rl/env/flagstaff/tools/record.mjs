// Record reference traces from the TypeScript physics for tools/validate.c.
// node rl/env/flagstaff/tools/record.mjs [out.bin]
import { writeFileSync } from "node:fs";
import { loadWorld, source } from "./world.mjs";

const out = process.argv[2] ?? new URL("traces.bin", import.meta.url);
const { world } = await loadWorld();
const { session } = await source("session");
const { stepSeconds } = await source("game");
const { start, end } = await source("course");

const { powertrain: { ratios } } = await source("powertrain");
const W = 1, S = 2, A = 4, D = 8, HB = 16, DOWN = 32, UP = 64;
const SUB = 12; // 20 Hz
const drive = session(world);
drive.setManual(true);

let seed = 12345;
const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const heading = (s) => { const p = world.sample(s); return Math.atan2(p.dx, -p.dz); };

// Simple keyboard driver that follows the right lane. It tracks the rack
// with the same ramp as dynamics.ts. `over` may override pedals and shifts.
const cl = (x, a, b) => Math.max(a, Math.min(b, x));
function driver(cap = 30, over = null) {
  let rack = 0, cool = 0;
  const ramp = (r, inp, v) => {
    const q = cl((v - 7) / 6, 0, 1), bl = q * q * (3 - 2 * q), dt = stepSeconds;
    for (let j = 0; j < SUB; j++) {
      const un = !inp || inp * r < 0, d = Math.abs(r);
      const slow = un ? Math.min(3, 2 + 2 * d) : Math.min(2.15, 1 + 2.8 * d);
      const road = un ? (inp ? 7 : 5) : 2.25 + 0.55 * cl((21 - v) / 7, 0, 1);
      const rate = slow + (road - slow) * bl;
      r += cl(inp - r, -dt * rate, dt * rate);
    }
    return r;
  };
  return (i) => {
    const c = drive.state, v = Math.hypot(c.vx, c.vz), s = drive.station;
    const L = 5 + 0.45 * v, p = world.sample(s + L);
    const tx = p.x - p.dz * 1.61 - c.x, tz = p.z + p.dx * 1.61 - c.z;
    const alpha = wrap(Math.atan2(tx, -tz) - c.yaw);
    const lock = 0.035 + 0.515 / (1 + (v / 11) ** 1.7);
    const want = cl(Math.atan((2 * 2.607 * Math.sin(alpha)) / L) / lock, -1, 1);
    let inp = 0, err = 1e9, next = rack;
    for (const o of [0, -1, 1]) {
      const r = ramp(rack, o, v);
      if (Math.abs(r - want) < err) { err = Math.abs(r - want); inp = o; next = r; }
    }
    rack = next;
    let k = inp > 0 ? D : inp < 0 ? A : 0;
    let lim = cap;
    for (let d = 0; d < 160; d += 8) {
      const kap = Math.abs(wrap(heading(s + d + 8) - heading(s + d))) / 8 + 1e-4;
      lim = Math.min(lim, Math.sqrt(4.5 / kap + 2 * 3.5 * Math.max(0, d - 8)));
    }
    if (v < lim) k |= W; else if (v > lim + 1.5) k |= S;
    const road = (g) => (v / 0.315) * (30 / Math.PI) * (37 / 9) * ratios[g - 1];
    if (cool > 0) cool--;
    else if (road(c.gear) > 6200 && c.gear < 6) { k |= UP; cool = 12; }
    else if (c.gear > 1 && road(c.gear - 1) < 4500) { k |= DOWN; cool = 12; }
    if (over) { const o = over(i); if (o !== null) k = (k & (A | D)) | o; }
    return k;
  };
}
// Scripted: list of [seconds, keys]
const script = (steps, rest = 0) => (i) => {
  let t = i / 20;
  for (const [d, k] of steps) { if (t < d - 1e-9) return k; t -= d; }
  return rest;
};
const guided = (steps, rest = 0) => driver(30, script(steps, rest));

// Find the straightest stretch for long acceleration runs.
let straight = 0, best = 1e9;
for (let s = 200; s < 11000; s += 20) {
  let m = 0;
  for (let d = 0; d < 300; d += 25) m = Math.max(m, Math.abs(wrap(heading(s + d) - heading(s))));
  if (m < best) { best = m; straight = s; }
}
console.log("straightest", straight, best);

const cases = [];
const add = (name, s, v, sec, fn, wet = 0) => cases.push({ name, s, v, n: Math.round(sec * 20), fn, wet });
// The first 11% of the course gets the densest coverage.
const early = start + 0.11 * (end - start);
add("first_11pct", start, 0, 85, driver(30));
for (let s = 250; s < early; s += 200) add(`early_${s}`, s, 8, 10, driver(28));
for (const [s, k] of [[300, D], [500, A], [800, D], [1000, A], [1200, D], [1350, A]])
  add(`early_off_${s}`, s, 14, 4, script([[0.6, W | k]], W));
add("early_handbrk", 400, 14, 3, script([[0.2, A], [0.4, HB | A], [0.4, D | W], [2, S]]));
add("early_brake", 600, 22, 4, guided([[0.3, 0], [3.5, S]]));
for (const s of [900, 2100, 2600, 3500, 4600, 5600, 7000, 8200, 8900, 10200, 11200])
  add(`drive_${s}`, s, 8, 15, driver(28));
add("long_drive", 3800, 10, 30, driver(25));
add("high_gears", straight, 35, 8, driver(70));
add("sixth_gear", straight, 60, 4, driver(80));
add("wet", 4600, 10, 10, driver(22), 0.8);
add("gravel_end", 11850, 10, 10, driver(15));
add("limiter", straight, 0, 7, guided([[4.5, W], [0.05, W | UP]], W));
add("brake_abs", straight, 30, 6, guided([[0.5, 0], [4.5, S]]));
add("overrev", straight, 30, 4, guided([[0.05, DOWN], [0.5, 0], [0.05, DOWN], [0.5, 0], [0.05, DOWN], [0.5, 0], [0.05, DOWN]]));
add("refused", straight, 10, 2, guided([[0.05, DOWN], [0.2, 0], [0.05, DOWN], [0.2, 0], [0.05, DOWN]]));
add("reverse", straight, 0, 7, script([[0.05, DOWN], [2, W], [2.5, S], [0.05, UP], [1.5, W], [1, S]]));
add("coast_slope", 3000, 0, 6, script([[0.05, S], [6, 0]]));
add("handbrake", straight, 16, 3, script([[0.2, D], [0.4, HB | D], [0.4, A | W], [2, S]]));
add("slalom", straight, 15, 5, (i) => (i % 2 ? W : 0) | [D, 0, A, A, 0, D][Math.floor(i / 3) % 6]);
add("rail_scrape", start + 0.045 * (end - start), 0, 5, script([[1.4, W], [2, W | D], [1.6, W]]));
add("rail_crash", start + 0.1658 * (end - start), 0, 5, script([[1.6, W], [3.4, W | A]]));
add("offroad", start + 0.1676 * (end - start), 0, 5, script([[5, W]]));
add("offroad2", start + 0.045 * (end - start), 12, 5, script([[0.8, W | A], [4.2, 0]]));
add("crash_fast", 650, 25, 3, script([[0.2, W], [2.8, W | D]]));
add("crash_rock", 2530, 15, 3, script([[3, W | D]]));
add("random", 6000, 15, 8, (() => { let k = 0; return (i) => (i % 6 ? k & 31 : (k = Math.floor(rnd() * 128))); })());

const data = [];
for (const c of cases) {
  world.wetness.value = c.wet;
  drive.place(c.s, c.v);
  const name = Buffer.alloc(16); name.write(c.name);
  data.push(...new Float64Array(name.buffer.slice(name.byteOffset, name.byteOffset + 16)));
  data.push(c.s, c.v, c.wet, c.n);
  let maxHit = 0, crashed = 0;
  const resolve = world.collisions.resolve;
  let hit = 0;
  world.collisions.resolve = (b) => { const h = resolve(b); hit = Math.max(hit, h); return h; };
  for (let i = 0; i < c.n; i++) {
    const k = c.fn(i);
    const dir = (k & UP ? 1 : 0) - (k & DOWN ? 1 : 0);
    if (dir) drive.shift(dir);
    const ctl = { throttle: k & W ? 1 : 0, brake: k & S ? 1 : 0, steer: (k & D ? 1 : 0) - (k & A ? 1 : 0), handbrake: !!(k & HB) };
    hit = 0;
    for (let j = 0; j < SUB; j++) { drive.advance(ctl, stepSeconds, "realism"); if (drive.canReset) crashed = 1; }
    maxHit = Math.max(maxHit, hit);
    const b = drive.state;
    data.push(k, b.x, b.y, b.z, b.yaw, Math.hypot(b.vx, b.vz), b.rpm, b.gear, drive.station, hit, crashed);
  }
  world.collisions.resolve = resolve;
  console.log(c.name.padEnd(12), `ds=${(drive.station - c.s).toFixed(0)} v=${Math.hypot(drive.state.vx, drive.state.vz).toFixed(1)} g=${drive.state.gear} hit=${maxHit.toFixed(1)} crashed=${crashed} dmg=${(drive.state.damage?.wheels ?? []).map((x) => x.toFixed(2))}`);
}
world.wetness.value = 0;

// Ground probes.
const probes = [];
for (let i = 0; i < 10000; i++) {
  const s = i < 5000 ? rnd() * (early + 200) : i < 8000 ? rnd() * world.length : i < 9000 ? 11880 + rnd() * 200 : 6600 + rnd() * 2900;
  const d = (rnd() * 2 - 1) * (i % 3 ? 5 : 24), p = world.sample(s);
  const x = p.x - p.dz * d, z = p.z + p.dx * d, g = drive.contact(x, z), r = world.nearest(x, z);
  probes.push(x, z, g.height, g.slopeX, g.slopeZ, g.snow, g.gravel, g.onRoad ? 1 : 0,
    ["asphalt", "gravel", "snow", "dirt"].indexOf(g.surface), r ? r.s : -1, r ? r.lateral : 0);
}
writeFileSync(out, Buffer.from(Float64Array.from([cases.length, probes.length / 11, ...data, ...probes]).buffer));
