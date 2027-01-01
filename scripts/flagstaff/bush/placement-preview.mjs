import { existsSync, readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import * as THREE from "three";
import { root, source } from "../test-source.mjs";

// Before/after sheets of shrub placement, drawn in software. Both sides
// use the same models, so only placement differs.
// node scripts/flagstaff/bush/placement-preview.mjs out.jpg 1600,3000 [view|map|both] [side]

const req = createRequire(import.meta.url);
let sharp;
try { sharp = req("sharp"); } catch {
  const dir = new URL("../../../node_modules/.pnpm/", import.meta.url).pathname;
  sharp = req(dir + readdirSync(dir).find(d => d.startsWith("sharp@")) + "/node_modules/sharp");
}
const [out = "placement.jpg", at = "1600", mode = "both", sideArg = "0"] = process.argv.slice(2);

globalThis.fetch = async path => new Response(readFileSync(new URL(String(path).replace(/^\//, ""), root)));
const { survey } = await source("survey");
const { habitat, plantBrush, RECORD, stature } = await source("undergrowth-habitat");
const { canopyShadow, canopyData, eachCrown } = await source("forest-shadows");
const { snowField } = await source("terrain-snow");
const { createCollisions } = await source("collisions");
const { INST, I, PART } = await source("bush/lead-types");
const { bushPlacer } = await source("bush/placement");
const lib = (await source("bush/growth")).growBushes();
const mats = existsSync(new URL("../../../components/flagstaff/bush/materials.ts", import.meta.url)) ? await (await source("bush/materials")).bushMaterials() : null;

const map = await survey(new AbortController().signal);
const world = { ...map, mobile: false, sunDirection: new THREE.Vector3(.8, .5, .5), collisions: createCollisions() };
const trees = [];
eachCrown(await canopyData(world), (x, z, h, w) => {
  trees.push([x, z, h, w]);
  if (h > 1.6) world.collisions.post(x, map.height(x, z) - .2, z, w * .035, h + .2, w * .5, "wood");
});
const field = await snowField(world);
const land = habitat(world, await canopyShadow(world), field.visual);
const placer = bushPlacer(land, lib);

const hex = h => [(h >> 16 & 255) / 255, (h >> 8 & 255) / 255, (h & 255) / 255];
// [wood, map key] per form.
const look = {
  mahogany: [0x6e5a4e, 0xc08040], plum: [0x5a4a46, 0x9040c0], willow: [0xa06a3a, 0x3080f0], dogwood: [0x8a2e2a, 0xe02040],
  chokecherry: [0x6a4a40, 0xe06030], skunkbush: [0x7a6450, 0xf0c020], smoothsumac: [0x80605a, 0xff8020], maple: [0x7a5a58, 0x40c0c0],
  aspen: [0xa8a898, 0xffffff], commonjuniper: [0x4f5a40, 0x208040], rockjuniper: [0x56665a, 0x60e080], currant: [0x80705e, 0xd0a0a0],
  ninebark: [0x8a5a3c, 0xa05020], cliffbush: [0x8a5440, 0xff60c0], rose: [0x7a3a34, 0xffa0d0], ceanothus: [0x8a8a80, 0x909090], yucca: [0x6f7a62, 0xc0ff40],
};
const slotForm = ["mahogany", "plum", "willow", "chokecherry", "skunkbush", "maple", "commonjuniper", "currant", "ceanothus", "yucca"];
const formOf = p => p.form ?? slotForm[p.species];
const palettes = new Map(lib.plants.map(p => {
  const [wood, key] = (look[formOf(p)] ?? [0x706050, 0x888888]).map(hex);
  const parts = mats ? (mats.partsFor?.(p) ?? mats.parts(p.species)) : null;
  const pal = Array.from({ length: 11 }, (_, k) => {
    if (parts?.[k]) return parts[k].albedo.map((v, c) => Math.min(1, ((v + parts[k].albedo2[c]) / 2) ** (1 / 2.2)));
    return k === PART.dead ? [.6, .58, .55] : k === PART.dryLeaf ? [.6, .42, .25] : k === PART.fruit ? [.5, .25, .18] : wood;
  });
  return [p, { pal, key }];
}));

function gather(cx, cz, R) {
  const before = [], after = [];
  for (let i = Math.floor((cx - R) / 16); i <= Math.floor((cx + R) / 16); i++) for (let j = Math.floor((cz - R) / 16); j <= Math.floor((cz + R) / 16); j++) {
    const c = placer.cell(i, j);
    for (let k = 0; k < c.length; k += INST) after.push({ x: c[k], y: c[k + 1], z: c[k + 2], p: lib.plants[c[k + 3]], yaw: c[k + I.yaw], sx: c[k + I.sx], sy: c[k + I.sy],
      lx: c[k + I.leanX], lz: c[k + I.leanZ], gx: c[k + I.gx], gz: c[k + I.gz], tint: [c[k + 11], c[k + 12], c[k + 13]], m: c[k + I.mirror] });
    const o = plantBrush(land, i, j);
    for (let k = 0; k < o.length; k += RECORD) {
      const f = o[k + 3], hsh = Math.abs(Math.sin(o[k] * 12.9898 + o[k + 2] * 78.233) * 43758.5453) % 1;
      const list = lib.bySpecies[f].filter(id => formOf(lib.plants[id]) === formOf(lib.plants[lib.bySpecies[f][0]]));
      const p = lib.plants[list[Math.floor(hsh * list.length)]], fit = stature[f] / lib.species[f].height;
      const l = o[k + 9] / [.092, .115, .09, .108, .092, .108][f];
      before.push({ x: o[k], y: o[k + 1] + o[k + 15] - Math.floor(o[k + 15] / 4) * 4, z: o[k + 2], p, yaw: hsh * 40, sx: o[k + 4] * fit, sy: o[k + 5] * fit,
        lx: 0, lz: 0, gx: o[k + 6], gz: o[k + 7], tint: [l, l, l], m: o[k + 14] });
    }
  }
  return { before, after };
}

const W = 800, H = 450, SS = 2;
const sun = new THREE.Vector3(.5, .6, .6).normalize();
function groundColour(x, y, z, road) {
  if (road && road.distance < 4.2) return [.36, .36, .37];
  if (road && road.distance < 5.2) return [.52, .47, .4];
  const n = .93 + .07 * Math.sin(x * 1.7 + Math.sin(z * 1.3) * 2) * Math.sin(z * 2.1 + x * .7);
  const t = Math.min(1, Math.max(0, (field.visual(x, y, z, road) - .36) / .26));
  return [.62 * n + (.93 - .62 * n) * t, .54 * n + (.95 - .54 * n) * t, .40 * n + (.98 - .40 * n) * t];
}

function view(list, eye, aim, nearby, station) {
  const w = W * SS, h = H * SS, img = new Float32Array(w * h * 3), zb = new Float32Array(w * h).fill(1e9);
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) { const o = (j * w + i) * 3, t = j / h; img[o] = .5 + .4 * t; img[o + 1] = .65 + .3 * t; img[o + 2] = .85 + .1 * t; }
  const cam = new THREE.PerspectiveCamera(55, W / H, .2, 2000);
  cam.position.copy(eye); cam.lookAt(aim); cam.updateMatrixWorld();
  const inv = cam.matrixWorldInverse.elements, F = h / 2 / Math.tan(27.5 * Math.PI / 180);
  const proj = (x, y, z, o) => {
    const vx = inv[0] * x + inv[4] * y + inv[8] * z + inv[12], vy = inv[1] * x + inv[5] * y + inv[9] * z + inv[13], vz = -(inv[2] * x + inv[6] * y + inv[10] * z + inv[14]);
    o[0] = w / 2 + vx / vz * F; o[1] = h / 2 - vy / vz * F; o[2] = vz; return o;
  };
  const fog = (c, d, l = 1) => { const f = Math.min(.6, Math.max(0, d) / 500); return [c[0] * l + (.75 - c[0] * l) * f, c[1] * l + (.8 - c[1] * l) * f, c[2] * l + (.88 - c[2] * l) * f]; };
  function tri(a, b, c, col) {
    if (a[2] < .3 || b[2] < .3 || c[2] < .3) return;
    const x0 = Math.max(0, Math.floor(Math.min(a[0], b[0], c[0]))), x1 = Math.min(w - 1, Math.ceil(Math.max(a[0], b[0], c[0])));
    const y0 = Math.max(0, Math.floor(Math.min(a[1], b[1], c[1]))), y1 = Math.min(h - 1, Math.ceil(Math.max(a[1], b[1], c[1])));
    const area = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    if (!area) return;
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const u = ((b[0] - x) * (c[1] - y) - (b[1] - y) * (c[0] - x)) / area, v = ((c[0] - x) * (a[1] - y) - (c[1] - y) * (a[0] - x)) / area, q = 1 - u - v;
      if (u < -.001 || v < -.001 || q < -.001) continue;
      const d = 1 / (u / a[2] + v / b[2] + q / c[2]), k = y * w + x;
      if (d < zb[k]) { zb[k] = d; img[k * 3] = col[0]; img[k * 3 + 1] = col[1]; img[k * 3 + 2] = col[2]; }
    }
  }
  const ring = (R, st, hole) => {
    const n = Math.ceil(2 * R / st), ox = Math.round(eye.x / st) * st - R, oz = Math.round(eye.z / st) * st - R, P = [], Y = [];
    for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) { const x = ox + i * st, z = oz + j * st, y = land.ground(x, z); Y.push(y); P.push(proj(x, y, z, [0, 0, 0])); }
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const x = ox + (i + .5) * st, z = oz + (j + .5) * st;
      if (Math.abs(x - eye.x) < hole && Math.abs(z - eye.z) < hole) continue;
      const k = j * (n + 1) + i, a = P[k], b = P[k + 1], c = P[k + n + 1], d = P[k + n + 2];
      if (a[2] < .3 && d[2] < .3) continue;
      const gx = (Y[k + 1] - Y[k]) / st, gz = (Y[k + n + 1] - Y[k]) / st;
      const l = .45 + .75 * Math.max(0, (-gx * sun.x + sun.y - gz * sun.z) / Math.hypot(gx, 1, gz));
      const col = fog(groundColour(x, Y[k], z, map.nearest(x, z)), a[2], l);
      tri(a, b, c, col); tri(b, d, c, col);
    }
  };
  ring(300, 6, 100); ring(110, 1, 0);
  for (let m = Math.max(0, station - 60); m < Math.min(map.length, station + 160); m += 2) {
    const a = map.sample(m), b = map.sample(m + 2), e = (p, o) => proj(p.x - p.dz * o, p.y + .12, p.z + p.dx * o, [0, 0, 0]);
    const A0 = e(a, -4.2), A1 = e(a, 4.2), B0 = e(b, -4.2), B1 = e(b, 4.2), col = fog([.36, .36, .37], A0[2]);
    tri(A0, A1, B0, col); tri(A1, B1, B0, col);
  }
  const A = [0, 0, 0], B = [0, 0, 0];
  function line(a, b, width, col, alpha = 1) {
    if (a[2] < .3 || b[2] < .3) return;
    const px = width * F / a[2], len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len > 600) return;
    const steps = Math.max(1, Math.ceil(len)), r = Math.min(20, Math.floor(px / 2)), al = Math.min(1, px) * alpha;
    for (let s = 0; s <= steps; s++) {
      const t = s / steps, x = Math.round(a[0] + (b[0] - a[0]) * t), y = Math.round(a[1] + (b[1] - a[1]) * t), d = a[2] + (b[2] - a[2]) * t;
      for (let v = -r; v <= r; v++) for (let u = -r; u <= r; u++) {
        const X = x + u, Y = y + v;
        if (X < 0 || Y < 0 || X >= w || Y >= h) continue;
        const k = Y * w + X;
        if (d > zb[k] + .05) continue;
        if (al > .8) zb[k] = d;
        img[k * 3] += (col[0] - img[k * 3]) * al; img[k * 3 + 1] += (col[1] - img[k * 3 + 1]) * al; img[k * 3 + 2] += (col[2] - img[k * 3 + 2]) * al;
      }
    }
  }
  const items = nearby.map(t => ({ d: Math.hypot(t[0] - eye.x, t[1] - eye.z), t }));
  for (const b of list) { const d = Math.hypot(b.x - eye.x, b.z - eye.z); if (d < 110) items.push({ d, b }); }
  items.sort((p, q) => q.d - p.d);
  for (const { d, t, b } of items) {
    if (t) {
      const [x, z, th, tw] = t, y = land.ground(x, z);
      proj(x, y, z, A); if (A[2] < 2 || A[0] < -200 || A[0] > w + 200) continue;
      line(A, proj(x, y + th * .5, z, B), tw * .05, fog([.3, .22, .17], d));
      for (let s = 0; s < 24; s++) {
        const f = s / 24, yy = y + th * (.4 + .6 * f), r = tw * .4 * (1 - f * .9) * (.7 + .3 * Math.sin(s * 2.4 + x));
        proj(x - inv[0] * r, yy, z - inv[8] * r, A); proj(x + inv[0] * r, yy, z + inv[8] * r, B);
        line(A, B, th * .035, fog([.24 + .08 * f, .32 + .08 * f, .22], d), .75);
      }
      continue;
    }
    proj(b.x, b.y, b.z, A); if (A[2] < 1 || A[0] < -300 || A[0] > w + 300) continue;
    const c = Math.cos(b.yaw), s = Math.sin(b.yaw), H0 = b.p.height;
    const put = (x, y, z, o) => {
      x *= b.m * b.sx; z *= b.sx; y *= b.sy;
      const wx = x * c + z * s, wz = -x * s + z * c, up = Math.max(0, y);
      return proj(b.x + wx + b.lx * up, b.y + y + (b.gx * wx + b.gz * wz) * (1 - .5 * Math.min(1, up / 2)), b.z + wz + b.lz * up, o);
    };
    const pal = palettes.get(b.p).pal.map(col => col.map((v, i) => v * b.tint[i]));
    const g = b.p.seg, skip = d > 50 ? 3 : d > 25 ? 2 : 1;
    for (let o = 0, n = 0; o < g.length; o += 16, n++) {
      const fine = g[o + 6] < .006;
      if (fine && n % skip) continue;
      line(put(g[o], g[o + 1], g[o + 2], A), put(g[o + 3], g[o + 4], g[o + 5], B), (g[o + 6] + g[o + 7]) * b.sx * 2.4 * (fine ? skip : 1),
        fog(pal[g[o + 8]] ?? pal[0], d, .65 + .6 * Math.min(1, g[o + 4] / H0)));
    }
    const cd = b.p.cards;
    for (let o = 0; o < cd.length; o += 16) {
      if (cd[o + 9] === PART.bud) continue;
      line(put(cd[o], cd[o + 1], cd[o + 2], A), put(cd[o] + cd[o + 3], cd[o + 1] + cd[o + 4], cd[o + 2] + cd[o + 5], B),
        Math.hypot(cd[o + 6], cd[o + 7], cd[o + 8]) * 1.5 * b.sx, fog(pal[cd[o + 9]] ?? pal[0], d, .7 + .6 * Math.min(1, cd[o + 1] / H0)), .7);
    }
  }
  const px = Buffer.alloc(W * H * 3);
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) for (let ch = 0; ch < 3; ch++) {
    let v = 0;
    for (let a = 0; a < SS; a++) for (let q = 0; q < SS; q++) v += img[((j * SS + a) * w + i * SS + q) * 3 + ch];
    px[(j * W + i) * 3 + ch] = Math.min(255, v / (SS * SS) * 255);
  }
  return px;
}

function plan(list, cx, cz, nearby) {
  const S = 5, px = new Float32Array(W * H * 3);
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    const x = cx + (i - W / 2) / S, z = cz + (j - H / 2) / S, y = map.height(x, z);
    const l = .75 + .5 * (-(map.height(x + 1, z) - y) * .6 + (map.height(x, z + 1) - y) * .5);
    const contour = Math.floor(y / 2) !== Math.floor(map.height(x + .3, z + .3) / 2) ? .85 : 1;
    const c = groundColour(x, y, z, map.nearest(x, z));
    for (let k = 0; k < 3; k++) px[(j * W + i) * 3 + k] = c[k] * l * contour;
  }
  const disc = (x, z, r, col, a) => {
    const X = (x - cx) * S + W / 2, Y = (z - cz) * S + H / 2, R = Math.max(1.5, r * S);
    for (let j = Math.max(0, Math.floor(Y - R)); j <= Math.min(H - 1, Y + R); j++) for (let i = Math.max(0, Math.floor(X - R)); i <= Math.min(W - 1, X + R); i++) {
      const d = Math.hypot(i - X, j - Y) / R;
      if (d > 1) continue;
      for (let k = 0; k < 3; k++) px[(j * W + i) * 3 + k] += (col[k] * (d > .8 ? .6 : 1) - px[(j * W + i) * 3 + k]) * a;
    }
  };
  for (const [x, z, , w] of nearby) disc(x, z, w / 2, [.1, .25, .12], .35);
  for (const b of [...list].sort((p, q) => p.p.height * p.sy - q.p.height * q.sy)) disc(b.x, b.z, b.p.radius * b.sx * .8, palettes.get(b.p).key, .85);
  return Buffer.from(px.map(v => Math.min(255, v * 255)));
}

const rows = [];
let svg = "";
const label = (text, x, y) => `<text x="${x}" y="${y}" font-family="sans-serif" font-size="17" fill="white" stroke="black" stroke-width="3" paint-order="stroke">${text}</text>`;
const row = (a, b, ta, tb) => { svg += label(ta, 10, rows.length * H + 24) + label(tb, W + 10, rows.length * H + 24); rows.push([a, b]); };
for (const s of at.split(",").map(Number)) {
  const p = map.sample(s), q = map.sample(s + 30), side = +sideArg;
  const cx = p.x + p.dx * 30, cz = p.z + p.dz * 30;
  const { before, after } = gather(cx, cz, 130);
  const nearby = trees.filter(t => Math.hypot(t[0] - cx, t[1] - cz) < 220);
  const count = l => l.filter(b => Math.abs(b.x - cx) < 80 && Math.abs(b.z - cz) < 45).length;
  if (mode !== "map") {
    const eye = new THREE.Vector3(p.x, p.y + 2.6, p.z);
    const aim = new THREE.Vector3(q.x - q.dz * side * 14, q.y + 1.5, q.z + q.dx * side * 14);
    if (side) aim.y = land.ground(aim.x, aim.z) + 1;
    row(view(before, eye, aim, nearby, s), view(after, eye, aim, nearby, s), `before ${s} m`, `after ${s} m`);
  }
  if (mode !== "view") row(plan(before, cx, cz, nearby), plan(after, cx, cz, nearby), `before ${s} m, plan 160 m wide (${count(before)})`, `after (${count(after)})`);
}
let total = rows.length * H;
if (mode !== "view") {
  Object.entries(look).forEach(([n, [, c]], i) => {
    const x = 10 + (i % 9) * 176, y = total + 8 + Math.floor(i / 9) * 24;
    svg += `<rect x="${x}" y="${y}" width="16" height="16" fill="#${c.toString(16).padStart(6, "0")}"/><text x="${x + 22}" y="${y + 13}" font-family="sans-serif" font-size="14" fill="white">${n}</text>`;
  });
  total += 58;
}
const layers = rows.flatMap((r, j) => r.map((input, i) => ({ input, raw: { width: W, height: H, channels: 3 }, left: i * W, top: j * H })));
layers.push({ input: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${W * 2}" height="${total}">${svg}</svg>`), left: 0, top: 0 });
await sharp({ create: { width: W * 2, height: total, channels: 3, background: "#222" } }).composite(layers).jpeg({ quality: 85 }).toFile(out);
console.log("wrote", out);
