// Export the Flagstaff course for fs_physics: node rl/env/flagstaff/tools/export.mjs [out.bin]
// The main road mesh is rebuilt by the loader from the route and crossfall;
// only the values that depend on side roads are stored per vertex.
import { readFileSync, writeFileSync } from "node:fs";
import { loadWorld, root, source, THREE } from "./world.mjs";

const out = process.argv[2] ?? new URL("../course.bin", import.meta.url);
const { world, obstacles } = await loadWorld();
const { roadGeometry } = await source("road");
const { roadBank } = await source("road-bank");
const { opening } = await source("road-junctions");
const { smoothstep } = THREE.MathUtils;
const points = JSON.parse(readFileSync(new URL("flagstaff/route.json", root)));

const chunks = [];
function put(arr) {
  const b = Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength);
  chunks.push(b);
  if (b.length % 8) chunks.push(Buffer.alloc(8 - (b.length % 8)));
}
const f64 = (a) => put(Float64Array.from(a));
const f32 = (a) => put(Float32Array.from(a));
const i32 = (a) => put(Int32Array.from(a));

// Crossfall profile. Mirrors road-bank.ts, which keeps its table private.
const last = Math.ceil(world.length);
const slope = new Float32Array(last + 1), bank = new Float32Array(last + 2);
for (let i = 0; i <= last; i++) {
  const { x, z, dx, dz } = world.sample(i);
  const right = world.height(x - 2 * dz, z + 2 * dx), left = world.height(x + 2 * dz, z - 2 * dx);
  slope[i] = Math.max(-0.085, Math.min(0.085, (right - left) / 4));
}
for (let i = 0; i <= last; i++) {
  let sum = 0;
  for (let j = -4; j <= 4; j++) sum += slope[Math.max(0, Math.min(last, i + j))] * (5 - Math.abs(j));
  bank[i] = sum / 25;
}
bank[last + 1] = bank[last];
for (let i = 0; i < last; i++) if (bank[i] !== roadBank(world, i)) throw new Error("road-bank.ts changed");

const { grid, span, offsets, ribbons, junctions } = roadGeometry(world);
const { rows, stride } = grid;
const trailhead = world.nearest(-3852, 7300)?.s ?? Infinity;
const spurIdx = [], spurVal = [], uvIdx = [], uvVal = [];
ribbons.forEach((g, r) => {
  const pos = g.attributes.position.array, uv = g.attributes.uv.array;
  const start = span * r, end = span * (r + 1);
  for (let i = 0; i < rows + (r === ribbons.length - 1 ? 1 : 0); i++) {
    const s = start + ((end - start) * i) / rows;
    const turnout = smoothstep(s, trailhead - 17, trailhead - 12) * (1 - smoothstep(s, trailhead + 13, trailhead + 18));
    for (let j = 0; j < stride; j++) {
      const d = offsets[j], v = i * stride + j, id = (r * rows + i) * stride + j;
      const spur = Math.abs(d) < 2.6 || turnout > 0 ? 0 : opening(pos[3 * v], pos[3 * v + 2]);
      if (spur) { spurIdx.push(id); spurVal.push(spur); }
      if (turnout) { uvIdx.push(id); uvVal.push(uv[2 * v]); }
    }
  }
});

// Corridor mask on an 8 m grid.
const mask = new Set();
const key = (i, j) => i * 100000 + j;
function mark(x, z, r) {
  for (let i = Math.floor((x - r) / 8); i <= Math.floor((x + r) / 8); i++)
    for (let j = Math.floor((z - r) / 8); j <= Math.floor((z + r) / 8); j++) mask.add(key(i, j));
}
for (let s = 0; s <= world.length; s += 4) { const p = world.sample(s); mark(p.x, p.z, 40); }
const inside = (x, z) => mask.has(key(Math.floor(x / 8), Math.floor(z / 8)));

const T = 16;
const grids = [];
for (const g of world.grids) {
  if (g.step > 8) continue;
  const tw = Math.ceil(g.width / T), th = Math.ceil(g.height / T);
  const index = new Int32Array(tw * th).fill(-1);
  const tiles = [];
  for (let tj = 0; tj < th; tj++) for (let ti = 0; ti < tw; ti++) {
    let keep = false;
    const x0 = g.x + ti * T * g.step, z0 = g.z + tj * T * g.step, w = T * g.step;
    const n = Math.max(2, Math.ceil(w / 8));
    for (let a = 0; a <= n && !keep; a++) for (let b = 0; b <= n && !keep; b++)
      keep = inside(x0 + (w * a) / n, z0 + (w * b) / n);
    if (!keep) continue;
    index[tj * tw + ti] = tiles.length;
    const t = new Uint16Array(T * T);
    for (let b = 0; b < T; b++) {
      let prev = 0;
      for (let a = 0; a < T; a++) {
        const v = g.data[Math.min(g.height - 1, tj * T + b) * g.width + Math.min(g.width - 1, ti * T + a)];
        t[b * T + a] = (v - prev) & 0xffff; // row delta for better compression
        prev = v;
      }
    }
    tiles.push(t);
  }
  if (tiles.length) grids.push({ g, tw, th, index, tiles });
}

const jt = [...junctions.tiles.values()];
const jmeta = [], jk = [], jv = [];
for (const t of jt) {
  const { position, uv, finish } = t.geometry.attributes;
  jmeta.push(t.x0, t.z0, t.n, jk.length, position.count);
  t.indices.forEach((v, k) => {
    if (v < 0) return;
    jk.push(k);
    jv.push(position.getY(v), uv.getX(v), uv.getY(v), finish.getX(v));
  });
}

const kept = obstacles.filter(([x, , z, dx, , dz]) => {
  const n = Math.ceil(Math.hypot(dx, dz) / 4) + 1;
  for (let i = 0; i <= n; i++) if (inside(x + (dx * i) / n, z + (dz * i) / n)) return true;
  return false;
});

chunks.push(Buffer.from("FSCRS001"));
const head = [points.length, bank.length, ribbons.length, rows, spurIdx.length, uvIdx.length,
  grids.length, jt.length, jk.length, kept.length, T, 0, 0, 0, 0, 0];
i32(head);
f64([world.length, span, trailhead, 0, 0, 0, 0, 0]);
f64(points.flatMap((p) => [p[0], p[1], p[2]]));
put(bank);
i32(spurIdx); f64(spurVal);
i32(uvIdx); f32(uvVal);
for (const { g, tw, th, index, tiles } of grids) {
  f64([g.x, g.z, g.step, g.scale, g.offset]);
  i32([g.width, g.height, tw, th, tiles.length, 0]);
  put(index);
  const all = new Uint16Array(tiles.length * T * T);
  tiles.forEach((t, i) => all.set(t, i * T * T));
  put(all);
}
i32(jmeta); i32(jk); f32(jv);
f64(kept.flat());
const buf = Buffer.concat(chunks);
writeFileSync(out, buf);
console.log(`wrote ${buf.length} bytes: ${points.length} stations, ${spurIdx.length} spur verts, ` +
  `${grids.map((g) => g.tiles.length).join("+")} DEM tiles, ${jt.length} junction tiles, ${kept.length}/${obstacles.length} obstacles`);
