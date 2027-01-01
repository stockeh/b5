// Software preview of the shrub materials.
//   node scripts/flagstaff/bush/materials-preview.mjs <outdir> [--before <module.ts>]
// Writes sheet.jpg (bark on stems and lit sprites) and, when growth is
// present, plants.jpg and close.jpg. With --before, each image shows
// that module on the left.
import fs from "node:fs";
import { load, sharp } from "./materials-load.mjs";

const args = process.argv.slice(2), out = args[0] ?? "build/bush";
const opt = k => { const i = args.indexOf(k); return i < 0 ? null : args[i + 1]; };
fs.mkdirSync(out, { recursive: true });
const { bushMaterials } = await load("materials");
const after = await bushMaterials();
const before = opt("--before") ? await (await import(opt("--before"))).bushMaterials() : null;
const only = opt("--only");

const LIN = Float32Array.from({ length: 256 }, (_, i) => { const c = i / 255; return c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4; });
const enc = v => { v = Math.max(0, v); v = v / (1 + v * .35) * 1.2; v = Math.min(1, v); return 255 * (v <= .0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - .055); };
const norm = v => { const l = Math.hypot(...v) || 1; return v.map(x => x / l); };
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

class Img {
  constructor(w, h, bg = [.32, .36, .42]) { this.w = w; this.h = h; this.c = new Float32Array(w * h * 3); this.z = new Float32Array(w * h).fill(-1e9);
    for (let i = 0; i < w * h; i++) { const g = typeof bg === "function" ? bg(i % w / w, ((i / w) | 0) / h) : bg; this.c.set(g, i * 3); } }
  put(i, c, a = 1) { for (let k = 0; k < 3; k++) this.c[i * 3 + k] += (c[k] - this.c[i * 3 + k]) * a; }
  bytes(ss = 1) {
    const W = this.w / ss, H = this.h / ss, b = Buffer.alloc(W * H * 3);
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) for (let k = 0; k < 3; k++) {
      let s = 0; for (let y = 0; y < ss; y++) for (let x = 0; x < ss; x++) s += this.c[((j * ss + y) * this.w + i * ss + x) * 3 + k];
      b[(j * W + i) * 3 + k] = enc(s / (ss * ss));
    }
    return { b, W, H };
  }
}

const SUN = norm([-.6, .55, .58]), SUNC = [3.0, 2.8, 2.5], SKY = [.75, .85, 1.05], GND = [.3, .25, .2];
function shade(alb, n, rough, trans, spec, ao, vis = 1, sun = SUN) {
  const nl = dot(n, sun), d = Math.max(0, (nl + .1) / 1.1) * vis;
  const H = norm([sun[0], sun[1], sun[2] + 1]), a2 = Math.max(.02, rough ** 4), nh = Math.max(0, dot(n, H));
  const D = a2 / (Math.PI * (nh * nh * (a2 - 1) + 1) ** 2), sp = Math.min(4, D * .08 * spec * .25 / Math.max(.2, n[2] * .5 + .5)) * Math.max(0, nl) * vis * ao;
  const up = n[1] * .5 + .5, o = [0, 0, 0];
  const back = trans * Math.max(0, .3 - nl) * vis;
  for (let k = 0; k < 3; k++) o[k] = alb[k] / Math.PI * (SUNC[k] * (d + back) + (GND[k] + (SKY[k] - GND[k]) * up) * 1.6 * ao * (.55 + .45 * vis)) + SUNC[k] * sp;
  return o;
}

function sample(p, u, v, wrap, o, srgb) {
  const w = p.width, h = p.height; let x = u * w - .5, y = v * h - .5;
  const xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi;
  const cx = i => wrap ? ((i % w) + w) % w : Math.max(0, Math.min(w - 1, i)), cy = j => wrap ? ((j % h) + h) % h : Math.max(0, Math.min(h - 1, j));
  const a = (cy(yi) * w + cx(xi)) * 4, b = (cy(yi) * w + cx(xi + 1)) * 4, c = (cy(yi + 1) * w + cx(xi)) * 4, d = (cy(yi + 1) * w + cx(xi + 1)) * 4;
  for (let k = 0; k < 4; k++) {
    const f = q => srgb && k < 3 ? LIN[p.data[q + k]] : p.data[q + k] / 255;
    o[k] = (f(a) * (1 - fx) + f(b) * fx) * (1 - fy) + (f(c) * (1 - fx) + f(d) * fx) * fy;
  }
  return o;
}
const partsOf = (m, p) => m.partsFor?.(p) ?? m.parts(p.species);
const layerOf = (m, p, k) => m.barkLayerFor?.(p, k) ?? m.barkLayer(p.species, k);
const gainOf = (pm, hue, tone = 1) => [0, 1, 2].map(k => (pm.albedo[k] + (pm.albedo2[k] - pm.albedo[k]) * hue) / Math.max(1e-3, (pm.texelMean ?? pm.albedo)[k]) * tone);
const A = [0, 0, 0, 0], N = [0, 0, 0, 0];

function stem(img, m, plant, part, x0, y0, w, h, radius, hue) {
  const pm = partsOf(m, plant)[part], L = layerOf(m, plant, part), g = gainOf(pm, hue);
  const reps = Math.max(1, Math.round(2 * Math.PI * radius / (pm.tile || .2))), tileV = 2 * Math.PI * radius / reps;
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const s = (i + .5) / w * 2 - 1, th = Math.asin(s), u = th / (2 * Math.PI) * reps + .3, v = (h - j) / w * 2 * radius / tileV;
    sample(m.bark.albedo[L], u, v, true, A, true); sample(m.bark.normal[L], u, v, true, N, false);
    const tx = N[0] * 2 - 1, ty = N[1] * 2 - 1, tz = Math.sqrt(Math.max(0, 1 - tx * tx - ty * ty)), cz = Math.cos(th);
    const n = norm([cz * tx + s * tz, ty, -s * tx + cz * tz]);
    img.put((y0 + j) * img.w + x0 + i, shade([A[0] * g[0], A[1] * g[1], A[2] * g[2]], n, N[2], 0, pm.specular, N[3]));
  }
}
function sprite(img, m, pm, idx, x0, y0, bw, bh, hue = .5) {
  const r = pm.sprites[idx % pm.sprites.length]; if (!r) return;
  const asp = pm.aspect ?? (r[2] * m.sprites.albedo.width) / (r[3] * m.sprites.albedo.height) * (m.barkMeans ? 1 : bw / bh);
  let h = bh, w = h * asp; if (w > bw) { w = bw; h = w / asp; }
  const g = gainOf(pm, hue), ox = x0 + (bw - w) / 2, oy = y0 + (bh - h) / 2;
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const u = r[0] + r[2] * (i + .5) / w, v = r[1] + r[3] * (1 - (j + .5) / h);
    sample(m.sprites.albedo, u, v, false, A, true); if (A[3] < .01) continue;
    sample(m.sprites.normal, u, v, false, N, false);
    const tx = N[0] * 2 - 1, ty = N[1] * 2 - 1;
    img.put(((oy + j) | 0) * img.w + ((ox + i) | 0), shade([A[0] * g[0], A[1] * g[1], A[2] * g[2]], norm([tx, ty, Math.sqrt(Math.max(.05, 1 - tx * tx - ty * ty))]), N[2], N[3], pm.specular, 1), A[3]);
  }
}

const FORMS = [["mahogany", 0], ["plum", 1], ["willow", 2], ["dogwood", 2], ["chokecherry", 3], ["skunkbush", 4], ["smoothsumac", 4], ["maple", 5], ["aspen", 5],
  ["commonjuniper", 6], ["rockjuniper", 6], ["currant", 7], ["ninebark", 7], ["cliffbush", 7], ["rose", 7], ["ceanothus", 8], ["yucca", 9]];

function barkSheet(m) {
  const cw = 56, img = new Img(FORMS.length * cw, 420, [.2, .2, .2]);
  FORMS.forEach(([form, species], i) => {
    const p = { form, species };
    stem(img, m, p, 0, i * cw + 6, 8, 44, 220, .02, .25);
    stem(img, m, p, 1, i * cw + 10, 240, 16, 170, .004, .9);
    stem(img, m, p, 2, i * cw + 32, 240, 16, 170, .005, .8);
  });
  return img;
}
const picks = [["commonjuniper", 6, 4, 0], ["commonjuniper", 6, 4, 2], ["rockjuniper", 6, 4, 0], ["rockjuniper", 6, 4, 1], ["yucca", 9, 4, 1], ["yucca", 9, 3, 0], ["smoothsumac", 4, 8, 0], ["mahogany", 0, 7, 0],
  ["mahogany", 0, 3, 0], ["mahogany", 0, 3, 1], ["currant", 7, 3, 0], ["cliffbush", 7, 3, 1], ["maple", 5, 3, 0], ["skunkbush", 4, 3, 0], ["willow", 2, 6, 0], ["willow", 2, 6, 1],
  ["ninebark", 7, 8, 0], ["maple", 5, 8, 0], ["yucca", 9, 8, 0], ["rose", 7, 8, 0], ["skunkbush", 4, 8, 0], ["rockjuniper", 6, 8, 0], ["chokecherry", 3, 8, 0], ["maple", 5, 5, 0],
  ["chokecherry", 3, 10, 0], ["currant", 7, 10, 0], ["commonjuniper", 6, 10, 0], ["commonjuniper", 6, 9, 0]];
function spriteSheet(m) {
  const img = new Img(960, 560, [.16, .17, .18]);
  picks.forEach(([form, species, part, v], i) => {
    const pm = partsOf(m, { form, species })[part];
    if (i < 8) sprite(img, m, pm, v, i * 120 + 4, 6, 112, 190);
    else if (i < 24) sprite(img, m, pm, v, ((i - 8) % 8) * 120 + 14, 204 + Math.floor((i - 8) / 8) * 104, 92, i >= 19 && i < 24 ? 70 : 96);
    else sprite(img, m, pm, v, (i - 24) * 240 + 40, 414, 160, 140);
  });
  return img;
}

// Orthographic render of one plant, back to front.
function plant(img, m, p, box, view) {
  const [bx, by, bw, bh] = box, parts = partsOf(m, p);
  const k = view?.k ?? Math.min(bw / (2.1 * p.radius), bh / (p.height * 1.08));
  const cx = view?.x ?? 0, cy = view?.y ?? p.height * .5, yaw = view?.yaw ?? .6, cs = Math.cos(yaw), sn = Math.sin(yaw);
  const P = (x, y, z) => [bx + bw / 2 + (x * cs - z * sn - cx) * k, by + bh / 2 - (y - cy) * k, x * sn + z * cs];
  const R = (x, y, z) => [x * cs - z * sn, y, x * sn + z * cs];
  // Coarse occupancy for self-shadowing.
  const G = 24, ext = p.radius * 1.1 + .05, top = p.height * 1.1 + .05, grid = new Float32Array(G * G * G), cell = (2 * ext / G) ** 2 * (top / G);
  const gi = (x, y, z) => { const a = ((x + ext) / (2 * ext) * G) | 0, b = (y / top * G) | 0, c = ((z + ext) / (2 * ext) * G) | 0; return a < 0 || b < 0 || c < 0 || a >= G || b >= G || c >= G ? -1 : a + G * (b + G * c); };
  const s = p.seg, c = p.cards, items = [];
  for (let o = 0; o < s.length; o += 16) {
    const l = Math.hypot(s[o + 3] - s[o], s[o + 4] - s[o + 1], s[o + 5] - s[o + 2]), q = gi(s[o], s[o + 1], s[o + 2]);
    if (q >= 0) grid[q] += l * (s[o + 6] + s[o + 7]) / cell;
    const a = P(s[o], s[o + 1], s[o + 2]), b = P(s[o + 3], s[o + 4], s[o + 5]); items.push({ z: (a[2] + b[2]) / 2, o, a, b, l });
  }
  for (let o = 0; o < c.length; o += 16) {
    const l = Math.hypot(c[o + 3], c[o + 4], c[o + 5]), w = Math.hypot(c[o + 6], c[o + 7], c[o + 8]), pm = parts[c[o + 9]];
    const mx = c[o] + c[o + 3] / 2, my = c[o + 1] + c[o + 4] / 2, mz = c[o + 2] + c[o + 5] / 2, q = gi(mx, my, mz);
    if (q >= 0) grid[q] += l * w * 2 * (pm.coverage?.[0] ?? .5) * .6 / cell;
    const a = P(c[o], c[o + 1], c[o + 2]); items.push({ z: P(mx, my, mz)[2], o, a, card: true });
  }
  const sunW = [SUN[0] * cs + SUN[2] * sn, SUN[1], -SUN[0] * sn + SUN[2] * cs], st = ext * 2 / G;
  const visAt = (x, y, z) => { let d = 0; for (let t = 1; t < G; t++) { const q = gi(x + sunW[0] * st * t, y + sunW[1] * st * t, z + sunW[2] * st * t); if (q < 0) break; d += grid[q] * st; } return .2 + .8 * Math.exp(-d); };
  items.sort((a, b) => a.z - b.z);
  const clip = (i, j) => i >= bx && j >= by && i < bx + bw && j < by + bh;
  for (const it of items) {
    const o = it.o;
    if (!it.card) {
      const part = s[o + 8], pm = parts[part], g = gainOf(pm, s[o + 10], s[o + 9]), L = layerOf(m, p, Math.min(part, 2));
      const [x0, y0] = it.a, [x1, y1] = it.b, r0 = s[o + 6] * k, r1 = s[o + 7] * k, rm = Math.max(r0, r1, .7) + 1;
      const i0 = Math.max(bx, Math.floor(Math.min(x0, x1) - rm)), i1 = Math.min(bx + bw - 1, Math.ceil(Math.max(x0, x1) + rm));
      const j0 = Math.max(by, Math.floor(Math.min(y0, y1) - rm)), j1 = Math.min(by + bh - 1, Math.ceil(Math.max(y0, y1) + rm));
      if (i0 > i1 || j0 > j1) continue;
      const vis = visAt(s[o], s[o + 1], s[o + 2]), ex = x1 - x0, ey = y1 - y0, l2 = ex * ex + ey * ey || 1e-6, l = Math.sqrt(l2);
      const T = R(s[o + 3] - s[o], s[o + 4] - s[o + 1], s[o + 5] - s[o + 2]).map(v => v / (it.l || 1));
      const px = -ey / l, py = ex / l, flat = [pm.albedo[0] + (pm.albedo2[0] - pm.albedo[0]) * s[o + 10], pm.albedo[1] + (pm.albedo2[1] - pm.albedo[1]) * s[o + 10], pm.albedo[2] + (pm.albedo2[2] - pm.albedo[2]) * s[o + 10]].map(v => v * s[o + 9]);
      const reps = Math.max(1, Math.round(2 * Math.PI * s[o + 6] / (pm.tile || .2))), tv = 2 * Math.PI * Math.max(s[o + 6], .002) / reps, v0 = (s[o] * 3.1 + s[o + 1] + s[o + 2] * 1.7);
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        const qx = i + .5 - x0, qy = j + .5 - y0, t = Math.max(0, Math.min(1, (qx * ex + qy * ey) / l2));
        const dx = qx - ex * t, dy = qy - ey * t, d = Math.hypot(dx, dy), r = r0 + (r1 - r0) * t, rr = Math.max(r, .7);
        let a = Math.min(1, rr + .5 - d); if (a <= 0) continue; if (r < .7) a *= r / .7;
        const sd = Math.max(-.98, Math.min(.98, (dx * px + dy * py) / rr)), cz = Math.sqrt(1 - sd * sd);
        let n = norm([px * sd + T[0] * 0, -py * sd, cz]), alb = flat, rough = pm.roughness, ao = 1;
        if (r > 2.5) {
          const u = Math.asin(sd) / 6.2832 * reps + s[o + 14], v = (v0 + t * it.l) / tv;
          sample(m.bark.albedo[L], u, v, true, A, true); sample(m.bark.normal[L], u, v, true, N, false);
          alb = [A[0] * g[0], A[1] * g[1], A[2] * g[2]]; rough = N[2]; ao = N[3];
          const tx = N[0] * 2 - 1, ty = N[1] * 2 - 1, tz = Math.sqrt(Math.max(.05, 1 - tx * tx - ty * ty));
          const B = [px * cz, -py * cz, -sd];
          n = norm([0, 1, 2].map(q => B[q] * tx + T[q] * ty + n[q] * tz));
        }
        img.put(j * img.w + i, shade(alb, n, rough, pm.transmission, pm.specular, ao, vis), a);
      }
    } else {
      const pm = parts[c[o + 9]]; if (!pm.sprites.length) continue;
      const r = pm.sprites[Math.min(pm.sprites.length - 1, Math.floor(c[o + 10] * pm.sprites.length))], g = gainOf(pm, c[o + 12], c[o + 11]);
      const ax = R(c[o + 3], c[o + 4], c[o + 5]), sx = R(c[o + 6], c[o + 7], c[o + 8]);
      const Ax = ax[0] * k, Ay = -ax[1] * k; let Sx = sx[0] * k, Sy = -sx[1] * k;
      let det = Sx * Ay - Sy * Ax; const [x0, y0] = it.a;
      const minS = Math.hypot(...sx) * k;
      if (Math.abs(det) < 1e-3 || minS < .3) continue;
      const xs = [x0 - Sx, x0 + Sx, x0 + Ax - Sx, x0 + Ax + Sx], ys = [y0 - Sy, y0 + Sy, y0 + Ay - Sy, y0 + Ay + Sy];
      const i0 = Math.max(bx, Math.floor(Math.min(...xs))), i1 = Math.min(bx + bw - 1, Math.ceil(Math.max(...xs)));
      const j0 = Math.max(by, Math.floor(Math.min(...ys))), j1 = Math.min(by + bh - 1, Math.ceil(Math.max(...ys)));
      if (i0 > i1 || j0 > j1) continue;
      const T = norm(ax), B = norm(sx); let Nn = norm(cross(B, T)); if (Nn[2] < 0) Nn = Nn.map(v => -v);
      const vis = visAt(c[o] + c[o + 3] / 2, c[o + 1] + c[o + 4] / 2, c[o + 2] + c[o + 5] / 2);
      const taps = Math.hypot(Ax, Ay) < r[3] * m.sprites.albedo.height * .5 ? 2 : 1;
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        let acc = 0, cr = 0, cg = 0, cb = 0, lu = 0, lv = 0;
        for (let q = 0; q < taps * taps; q++) {
          const qx = i + (taps > 1 ? .25 + .5 * (q & 1) : .5) - x0, qy = j + (taps > 1 ? .25 + .5 * (q >> 1) : .5) - y0;
          const u = (qx * Ay - qy * Ax) / det, v = (Sx * qy - Sy * qx) / det;
          if (u < -1 || u > 1 || v < 0 || v > 1) continue;
          const tu = r[0] + r[2] * (u * .5 + .5), tv = r[1] + r[3] * v;
          sample(m.sprites.albedo, tu, tv, false, A, true);
          if (A[3] <= 0) continue;
          acc += A[3]; cr += A[0] * A[3]; cg += A[1] * A[3]; cb += A[2] * A[3]; lu = tu; lv = tv;
        }
        if (acc <= .01 || !clip(i, j)) continue;
        sample(m.sprites.normal, lu, lv, false, N, false);
        const tx = N[0] * 2 - 1, ty = N[1] * 2 - 1, tz = Math.sqrt(Math.max(.05, 1 - tx * tx - ty * ty));
        const n = norm([0, 1, 2].map(q => B[q] * tx + T[q] * ty + Nn[q] * tz));
        img.put(j * img.w + i, shade([cr / acc * g[0], cg / acc * g[1], cb / acc * g[2]], n, N[2], N[3], pm.specular, 1, vis), acc / (taps * taps));
      }
    }
  }
}

const backdrop = (x, y) => y < .62 ? [.42 + .2 * y, .52 + .15 * y, .68 + .05 * y] : [.2, .16, .11].map(v => v * (1.1 - (y - .62)));
async function save(name, make, ss = 1, stack = false) {
  if (only && !only.split(",").includes(name)) return;
  const imgs = (before ? [make(before), make(after)] : [make(after)]).map(i => i.bytes(ss));
  const { W, H } = imgs[0], gap = imgs.length > 1 ? 8 : 0;
  const TW = stack ? W : W * imgs.length + gap, TH = stack ? H * imgs.length + gap : H;
  await sharp()({ create: { width: TW, height: TH, channels: 3, background: "#111" } })
    .composite(imgs.map((im, i) => ({ input: im.b, raw: { width: W, height: H, channels: 3 }, left: stack ? 0 : i * (W + gap), top: stack ? i * (H + gap) : 0 })))
    .jpeg({ quality: 88 }).toFile(`${out}/${name}.jpg`);
  console.log("wrote", `${out}/${name}.jpg`);
}

await save("bark", barkSheet);
await save("sprites", spriteSheet);
let lib = null;
if (!only || /plants|close|wood/.test(only)) try { lib = (await load("growth")).growBushes(); } catch (e) { console.log("no growth:", e.message); }
if (lib) {
  const pick = (f, i = 0) => { const l = lib.plants.filter(p => (p.form ?? FORMS.find(q => q[1] === p.species)[0]) === f); return l[Math.min(i, l.length - 1)] ?? lib.plants[0]; };
  const grid = (list, cols, cw, ch, view) => m => {
    const ss = 2, img = new Img(cols * cw * ss, Math.ceil(list.length / cols) * ch * ss, backdrop);
    list.forEach((f, i) => {
      const p = pick(...[].concat(f)), bx = (i % cols) * cw * ss, by = Math.floor(i / cols) * ch * ss;
      for (let j = 0; j < ch * ss; j++) { const g = backdrop(0, j / (ch * ss)); for (let x = 0; x < cw * ss; x++) img.c.set(g, ((by + j) * img.w + bx + x) * 3); }
      plant(img, m, p, [bx + 2, by + 2, cw * ss - 4, ch * ss - 4], view?.(p, cw * ss, ch * ss));
    });
    return img;
  };
  await save("plants", grid(["mahogany", "chokecherry", "willow", "dogwood", "commonjuniper", "rockjuniper", "yucca", "smoothsumac"], 4, 240, 260), 2);
  await save("close", grid(["commonjuniper", "rockjuniper", "willow", "currant", "rose", "ninebark"], 3, 320, 300, (p, w) => {
    // Centre on a card of interest.
    const want = { willow: 6, currant: 3, rose: 8, ninebark: 8 }[p.form] ?? 4; let best = null;
    for (let o = 0; o < p.cards.length; o += 16) if (p.cards[o + 9] === want) { const c = p.cards, z = c[o] * Math.sin(.6) + c[o + 2] * Math.cos(.6); if (!best || z > best[2]) best = [c[o] * Math.cos(.6) - c[o + 2] * Math.sin(.6), c[o + 1], z]; }
    const span = want === 4 ? .4 : .12; best ??= [0, p.height * .6];
    return { k: w / span, x: want === 4 ? best[0] * .7 : best[0], y: want === 4 ? Math.min(best[1], p.height * .75) : best[1] };
  }), 2);
  await save("wood", grid(["chokecherry", "plum", "mahogany", "cliffbush"], 4, 240, 360, (p, w) => ({ k: w / .25, x: 0, y: .2 })), 2);
}
