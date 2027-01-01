// Contact sheets of grown shrubs, drawn by a small software rasteriser.
// node scripts/flagstaff/bush/growth-preview.mjs <compare|forms|library|detail|sprays|species|variants|close> out.jpg [species...]
import { createRequire } from "node:module";
import { readdirSync } from "node:fs";
import { source } from "../test-source.mjs";

const G = await source("bush/growth");
const { O, ORGAN, ORGAN_STRIDE } = await source("bush/growth-types");
const names = Object.keys(ORGAN);

function loadSharp() {
  const req = createRequire(import.meta.url);
  try { return req("sharp"); } catch {
    const dir = new URL("../../../node_modules/.pnpm/", import.meta.url).pathname;
    return req(dir + readdirSync(dir).find(d => d.startsWith("sharp@")) + "/node_modules/sharp");
  }
}

const SS = 2;
class Canvas {
  constructor(w, h) {
    this.w = w * SS; this.h = h * SS; this.c = new Float32Array(this.w * this.h * 3); this.z = new Float32Array(this.w * this.h).fill(-1e9);
  }
  sky(x0, y0, w, h, horizon) {
    for (let j = 0; j < h * SS; j++) for (let i = 0; i < w * SS; i++) {
      const o = ((y0 * SS + j) * this.w + x0 * SS + i) * 3, t = j / (h * SS);
      const c = t < horizon ? [.42 + .3 * t, .55 + .22 * t, .75 + .1 * t] : [.30, .25, .17].map(v => v * (1.1 - .5 * (t - horizon)));
      this.c[o] = c[0]; this.c[o + 1] = c[1]; this.c[o + 2] = c[2];
    }
  }
}

const L = (() => { const v = [-.5, .7, .5], l = Math.hypot(...v); return v.map(a => a / l); })();

function line(cv, clip, a, b, r0, r1, col, amb, flat) {
  const [cx0, cy0, cx1, cy1] = clip;
  const ex = b[0] - a[0], ey = b[1] - a[1], l2 = ex * ex + ey * ey || 1e-6, len = Math.sqrt(l2);
  const rm = Math.max(r0, r1, .5) + 1;
  const i0 = Math.max(cx0, Math.floor(Math.min(a[0], b[0]) - rm)), i1 = Math.min(cx1 - 1, Math.ceil(Math.max(a[0], b[0]) + rm));
  const j0 = Math.max(cy0, Math.floor(Math.min(a[1], b[1]) - rm)), j1 = Math.min(cy1 - 1, Math.ceil(Math.max(a[1], b[1]) + rm));
  const nx = -ey / len, ny = ex / len, facing = (b[2] - a[2]);
  for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
    const qx = i + .5 - a[0], qy = j + .5 - a[1];
    let t = (qx * ex + qy * ey) / l2; t = t < 0 ? 0 : t > 1 ? 1 : t;
    const ox = qx - ex * t, oy = qy - ey * t, d = Math.hypot(ox, oy);
    let rad = r0 + (r1 - r0) * t;
    if (flat) rad *= Math.sin(Math.PI * (.08 + .84 * t)) * 1.1;
    const rr = Math.max(rad, .55);
    if (d > rr) continue;
    const k = j * cv.w + i, z = a[2] + facing * t;
    if (z < cv.z[k]) continue;
    // Sub-pixel twigs cover only part of the sample.
    const cov = rad < .55 ? rad / .55 : 1;
    if (cov === 1) cv.z[k] = z;
    const s = Math.max(-1, Math.min(1, (ox * nx + oy * ny) / rr)), f = Math.sqrt(1 - s * s);
    const nd = flat ? .6 : Math.max(0, nx * s * L[0] - ny * s * L[1] + f * L[2]);
    const sun = 2.6 * nd * amb, sky = (.55 + .5 * amb) * (.8 + .3 * f);
    const c = cv.c, o = 3 * k;
    c[o] += (col[0] * (sun * 1.05 + sky * .8) - c[o]) * cov; c[o + 1] += (col[1] * (sun + sky * .9) - c[o + 1]) * cov; c[o + 2] += (col[2] * (sun * .92 + sky * 1.1) - c[o + 2]) * cov;
  }
}

function view(cv, box, extent, yaw = .5, zoom = 1, focus = null) {
  const [x, y, w, h] = box, k = Math.min(w, h) * SS * .86 / extent * zoom;
  const cx = (x + w / 2) * SS, cy = (y + h * .9) * SS, c = Math.cos(yaw), s = Math.sin(yaw), pitch = .12;
  cv.sky(x, y, w, h, focus ? 2 : .8);
  const f = focus ?? [0, 0, 0];
  const oy = focus ? (y + h / 2) * SS : cy;
  return { k, clip: [x * SS, y * SS, (x + w) * SS, (y + h) * SS], p: (X, Y, Z) => {
    X -= f[0]; Y -= f[1]; Z -= f[2];
    const u = X * c - Z * s, d = X * s + Z * c;
    return [cx + u * k, oy - (Y - d * pitch) * k, d + Y * pitch];
  } };
}

function drawPlant(cv, v, pl) {
  const col = pl.species.colors;
  for (const b of pl.branches) {
    const tone = .85 + .3 * b.seed;
    for (let i = 1; i < b.count; i++) {
      const yv = b.youth[i];
      const c = [0, 1, 2].map(q => { const live = col.bark[q] + (col.twig[q] - col.bark[q]) * yv; return (live + (col.dead[q] - live) * b.dead) * tone; });
      line(cv, v.clip, v.p(b.pos[3 * i - 3], b.pos[3 * i - 2], b.pos[3 * i - 1]), v.p(b.pos[3 * i], b.pos[3 * i + 1], b.pos[3 * i + 2]), b.radius[i - 1] * v.k, b.radius[i] * v.k, c, .25 + .75 * b.light[i]);
    }
  }
  const g = pl.organs;
  for (let o = 0; o < g.length; o += ORGAN_STRIDE) {
    const kind = g[o + O.kind], base = col.organ[names[kind]] ?? [.2, .15, .1], sd = g[o + O.seed];
    let c = base.map(q => q * (.7 + .6 * sd));
    if (kind === ORGAN.frond) c = sd < .5 ? [.16 * (.7 + sd), .05, .04] : [.07, .09, .04];
    const len = g[o + O.length], w = g[o + O.width] / 2;
    const at = t => [g[o] + g[o + 3] * len * t, g[o + 1] + g[o + 4] * len * t, g[o + 2] + g[o + 5] * len * t];
    const amb = .3 + .7 * g[o + O.light];
    if (kind === ORGAN.spray || kind === ORGAN.frond) {
      const d = [g[o + 3], g[o + 4], g[o + 5]], n = [g[o + 6], g[o + 7], g[o + 8]];
      const s = [d[1] * n[2] - d[2] * n[1], d[2] * n[0] - d[0] * n[2], d[0] * n[1] - d[1] * n[0]];
      const m = kind === ORGAN.frond ? 3 : 6;
      for (let q = 0; q < m; q++) for (const sg of [-1, 1]) {
        const t = q / m, p = at(t), ww = w * (1 - t * .6) * (kind === ORGAN.frond ? 1.3 : 1);
        const e = [0, 1, 2].map(i => p[i] + s[i] * sg * ww + d[i] * ww * .9 + n[i] * ww * .3 * Math.sin(q * 7 + sd * 50 + sg));
        line(cv, v.clip, v.p(...p), v.p(...e), w * (kind === ORGAN.frond ? .45 : .22) * v.k, w * .15 * v.k, c, amb, true);
      }
      line(cv, v.clip, v.p(...at(0)), v.p(...at(1)), w * .2 * v.k, w * .1 * v.k, c, amb, true);
      continue;
    }
    const flat = kind === ORGAN.leaf || kind === ORGAN.dryLeaf;
    if (kind === ORGAN.fruitCone) { line(cv, v.clip, v.p(...at(0)), v.p(...at(1)), w * v.k, w * .2 * v.k, c, amb); continue; }
    line(cv, v.clip, v.p(...at(0)), v.p(...at(1)), w * (kind === ORGAN.dryLeaf ? .6 : 1) * v.k, w * (kind === ORGAN.dryLeaf ? .6 : .8) * v.k, c, amb, flat);
  }
}

const legacyTint = [[.135, .094, .072], [.132, .112, .097], [.148, .094, .066], [.132, .106, .091], [.135, .094, .075], [.138, .107, .090]];
function drawLegacy(cv, v, pl) {
  const s = pl.seg;
  drawWood(s, 13, v, o => {
    const hue = s[o + 9], leaf = s[o + 10], t = legacyTint[pl.species];
    const c = leaf > .75 ? [.15, .1, .06] : leaf > .2 ? [.24, .22, .2] : [t[0] * (.97 + .13 * hue), t[1] * (1.02 - .08 * hue), t[2] * (1.07 - .23 * hue)].map(q => q * s[o + 8]);
    const amb = .45 + .55 * Math.min(1, Math.hypot(s[o + 3], s[o + 5]) / pl.radius * .7 + s[o + 4] / pl.height * .5);
    line(cv, v.clip, v.p(s[o], s[o + 1], s[o + 2]), v.p(s[o + 3], s[o + 4], s[o + 5]), s[o + 6] * v.k, s[o + 7] * v.k, c, amb);
  });
}

async function save(cv, file, labels) {
  const w = cv.w / SS, h = cv.h / SS, out = Buffer.alloc(w * h * 3);
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) for (let c = 0; c < 3; c++) {
    let a = 0; for (let y = 0; y < SS; y++) for (let x = 0; x < SS; x++) a += cv.c[((j * SS + y) * cv.w + i * SS + x) * 3 + c];
    a /= SS * SS; out[(j * w + i) * 3 + c] = 255 * Math.pow(Math.min(1, a / (1 + a * .25)), 1 / 2.2);
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">${labels.map(([x, y, t]) => `<text x="${x + 8}" y="${y + 20}" font-family="DejaVu Sans, sans-serif" font-size="15" fill="#111">${t}</text>`).join("")}</svg>`;
  await loadSharp()(out, { raw: { width: w, height: h, channels: 3 } }).composite([{ input: Buffer.from(svg) }]).jpeg({ quality: 88 }).toFile(file);
  console.log(file);
}

const ext = pl => Math.max(pl.height, pl.radius * 1.8);
const [mode = "species", file = "growth.jpg", ...ids] = process.argv.slice(2);
const labels = [];
function sheet(n, cols, size, draw) {
  const cv = new Canvas(cols * size, Math.ceil(n / cols) * size);
  for (let i = 0; i < n; i++) { const x = (i % cols) * size, y = Math.floor(i / cols) * size; labels.push([x, y, draw(cv, [x, y, size, size], i)]); }
  return cv;
}
const alias = { smoothsumac: "sumac", commonjuniper: "juniper", cliffbush: "waxflower" };
const partName = { 3: ["dryLeaf"], 4: ["spray", "leaf", "frond"], 5: ["bud"], 6: ["catkin"], 7: ["plume"], 8: ["berry", "fruitCone", "seedhead", "gall"] };
const yuccaCol = { bark: [.1, .08, .06], twig: [.1, .08, .06], dead: [.2, .16, .11], organ: { leaf: [.13, .17, .1], dryLeaf: [.3, .26, .18], berry: [.2, .15, .1] } };
// Use the real wood colours when the materials module is present.
let mats = null;
try { mats = await (await source("bush/materials")).bushMaterials(); } catch { /* optional */ }
// Opaque wood first, so blended sub-pixel twigs are not overwritten.
function drawWood(s, stride, v, one) {
  for (let pass = 0; pass < 2; pass++) for (let o = 0; o < s.length; o += stride)
    if ((Math.max(s[o + 6], s[o + 7]) * v.k < .55) === (pass === 1)) one(o);
}
function drawBush(cv, v, p) {
  const col = p.form === "yucca" ? yuccaCol : G.growthSpecies.find(s => s.id === (alias[p.form] ?? p.form)).colors;
  const s = p.seg, green = p.species === 6, parts = mats && (mats.partsFor?.(p) ?? mats.parts(p.species));
  const amb = (x, y, z) => { const o = Math.min(1, Math.hypot(x, z) / p.radius * .6 + y / p.height * .6); return green ? .25 + .75 * o : .55 + .45 * o; };
  drawWood(s, 16, v, o => {
    const part = s[o + 8], h = s[o + 10], m = parts?.[part];
    const c = (m ? [0, 1, 2].map(q => m.albedo[q] + (m.albedo2[q] - m.albedo[q]) * h) : part === 2 ? col.dead : [0, 1, 2].map(q => col.bark[q] + (col.twig[q] - col.bark[q]) * h)).map(q => q * s[o + 9]);
    line(cv, v.clip, v.p(s[o], s[o + 1], s[o + 2]), v.p(s[o + 3], s[o + 4], s[o + 5]), s[o + 6] * v.k, s[o + 7] * v.k, c, amb(s[o + 3], s[o + 4], s[o + 5]));
  });
  const g = p.cards;
  for (let o = 0; o < g.length; o += 16) {
    const part = g[o + 9], base = (green && part === 3 && col.organ.drySpray) || partName[part].map(n => col.organ[n]).find(Boolean) || [.15, .1, .07];
    let c = base.map(q => q * g[o + 11]);
    if (green && part <= 4) { const b = Math.max(0, g[o + 12] - .6); c = [c[0] * (1 + b * 1.5), c[1], c[2] * (1 - b * .5)]; }
    const at = (t, w = 0) => [0, 1, 2].map(i => g[o + i] + g[o + 3 + i] * t + g[o + 6 + i] * w);
    const w = Math.hypot(g[o + 6], g[o + 7], g[o + 8]), a = amb(g[o], g[o + 1], g[o + 2]);
    if (green && part <= 4) {
      for (let q = 0; q < 6; q++) for (const sg of [-1, 1]) {
        const t = q / 6, e = at(t + .3, sg * (1 - t * .6)); e[1] += w * .3 * Math.sin(q * 5 + o + sg);
        line(cv, v.clip, v.p(...at(t)), v.p(...e), w * .2 * v.k, w * .1 * v.k, c, a, true);
      }
      line(cv, v.clip, v.p(...at(0)), v.p(...at(1)), w * .2 * v.k, w * .1 * v.k, c, a, true);
    } else if (p.form === "yucca" && part !== 8) line(cv, v.clip, v.p(...at(0)), v.p(...at(1)), w * .55 * v.k, .1, c, .5 + .5 * g[o + 14]);
    else if (p.form === "yucca") for (let q = 0; q < 6; q++) line(cv, v.clip, v.p(...at(.1 + q * .13)), v.p(...at(.22 + q * .13, q & 1 ? .6 : -.6)), w * .3 * v.k, w * .3 * v.k, c, a, true);
    else if (p.form === "smoothsumac") line(cv, v.clip, v.p(...at(0)), v.p(...at(1)), w * v.k, w * .25 * v.k, c, a);
    else { const s = part === 8 || part === 7 ? .55 : .8; line(cv, v.clip, v.p(...at(0)), v.p(...at(1)), w * s * v.k, w * s * .8 * v.k, c, a, true); }
  }
}
const yawOf = p => p.facing ? -Math.atan2(p.facing[1], p.facing[0]) : .5;

let cv;
if (mode === "compare") {
  const { growPlants } = await source("undergrowth-growth");
  const { plants, first } = growPlants();
  const lib = G.growBushes();
  const pick = (ids.length ? ids : ["0:0", "1:0", "2:0", "3:0", "4:0", "5:0"]).map(q => q.split(":").map(Number));
  cv = sheet(pick.length * 2, Math.min(4, pick.length * 2), 480, (cv, box, i) => {
    const [s, k = 0] = pick[i >> 1], old = plants[first[s]], pl = lib.plants[lib.bySpecies[s][k]];
    const e = Math.max(ext(old), ext(pl));
    if (i & 1) { drawBush(cv, view(cv, box, e, yawOf(pl)), pl); return `after: ${pl.form} (${pl.archetype})`; }
    drawLegacy(cv, view(cv, box, e), old); return "before";
  });
} else if (mode === "library" || mode === "forms" || mode === "detail") {
  const lib = G.growBushes();
  let list = lib.plants.filter(p => !ids.length || ids.includes(p.form) || ids.includes(String(p.species)));
  if (mode !== "library") list = list.filter((p, i) => list.findIndex(q => q.form === p.form) === i);
  const big = list.length <= 8;
  if (mode === "detail") cv = sheet(list.length, Math.min(3, list.length), 640, (cv, box, i) => {
    const p = list[i]; drawBush(cv, view(cv, box, ext(p), yawOf(p), 2.4, [0, p.height * .6, 0]), p); return p.form;
  }); else
  cv = sheet(list.length, big ? Math.min(4, list.length) : 6, big ? 500 : 340, (cv, box, i) => {
    const p = list[i];
    drawBush(cv, view(cv, box, ext(p), yawOf(p)), p);
    return `${p.form} ${p.archetype} ${p.height.toFixed(1)}m`;
  });
} else if (mode === "sprays") {
  const lib = G.growBushes({ variants: 2 });
  const list = (ids.length ? ids : ["mahogany", "chokecherry", "maple", "plum", "willow", "skunkbush"]).map(f => lib.modules.filter(m => m.form === f)[4]);
  cv = sheet(list.length, Math.min(3, list.length), 480, (cv, box, i) => {
    const m = list[i], e = m.length * 1.15;
    drawBush(cv, view(cv, box, e, .5, 1, [0, m.length * .5, 0]), { ...m, height: m.length, radius: m.radius, cards: m.cards });
    return `${m.form} spray ${(m.length * 100).toFixed(0)} cm, ${m.seg.length / 16} segments`;
  });
} else if (mode === "variants") {
  const list = ids.length ? ids : ["mahogany", "skunkbush"];
  const sets = list.map(id => G.variantSet(id, 8).map(o => G.growShrub(o)));
  cv = sheet(list.length * 8, 8, 300, (cv, box, i) => {
    const set = sets[i >> 3], pl = set[i & 7];
    drawPlant(cv, view(cv, box, Math.max(...set.map(ext))), pl);
    return `${pl.species.id} ${G.archetypes[i & 7].name}`;
  });
} else if (mode === "close") {
  const list = ids.length ? ids : ["oak", "mahogany"];
  cv = sheet(list.length, Math.min(3, list.length), 700, (cv, box, i) => {
    const pl = G.growShrub(G.variantSet(list[i], 3)[i % 3 === 2 ? 2 : 0]);
    drawPlant(cv, view(cv, box, ext(pl), .5, 2.2, [pl.radius * .2, pl.height * .62, 0]), pl);
    return pl.species.name;
  });
} else {
  const list = ids.length ? ids : G.growthSpecies.map(s => s.id);
  cv = sheet(list.length, Math.min(6, list.length), list.length > 8 ? 340 : 520, (cv, box, i) => {
    const t0 = performance.now(), pl = G.growShrub(G.variantSet(list[i], 1)[0]);
    console.log(list[i], `${(performance.now() - t0).toFixed(0)}ms h=${pl.height.toFixed(2)} r=${pl.radius.toFixed(2)} br=${pl.branches.length} seg=${pl.segments} org=${pl.organCount} rmax=${Math.max(...pl.roots.map(r => r.radius)).toFixed(4)}`);
    drawPlant(cv, view(cv, box, ext(pl)), pl);
    return `${pl.species.name} ${pl.height.toFixed(1)}m`;
  });
}
await save(cv, file, labels);
