#!/usr/bin/env node
// Draws the frame trace written by optimize-trace.mjs.
//   node scripts/flagstaff/r5/optimize-chart.mjs before.json out.jpg [after.json]
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const sharp = createRequire(import.meta.resolve("next"))("sharp");
const [file, out, afterFile] = process.argv.slice(2);
const A = JSON.parse(readFileSync(file, "utf8"));
const B = afterFile ? JSON.parse(readFileSync(afterFile, "utf8")) : null;

const W = 1800, M = 40;
const C = { bg: "#12151a", panel: "#1a1e25", grid: "#2c323c", text: "#e6e9ee", dim: "#98a1ae", faint: "#6b7480" };
const palette = ["#4e9bd6", "#e0913a", "#6bb56b", "#d65f5f", "#a583d6", "#d9c04a", "#4fbfb0", "#d67fb0", "#8fa35a", "#c47a55", "#7f93c9", "#b0b0b0"];
const fixed = {
  "Main scene": "#3f7fbf", "Shadow maps": "#7d6bb0", "Grade + composite": "#d98a3d", "Supersample resolve": "#c9a24a",
  "Ambient occlusion": "#4fae9f", "AO filter": "#3c8a80", "Airlight march": "#7fb7e0", "Airlight filter": "#5f93b8", "Airlight table": "#a9cde6",
  "Glare downsample": "#d6c25a", "Glare downsample mipmaps": "#a8973f", "Terrain cache bake": "#a8734f", "Texture copies": "#8a6048",
  "Car panorama": "#c76a8f", "Car panorama mipmaps": "#9a5470", "Cloud bake": "#9aa7b5", "Mirror": "#6fae6f",
  Terrain: "#b5844f", Road: "#8d99a8", Rocks: "#c96f5a", Car: "#e0567a", "Near trees": "#4fa35d", "Distant trees": "#86c08a",
  "Grass + ground cover": "#b9c24f", Bushes: "#6f9e3f", Sky: "#7cc4ec", Rails: "#d9a441", Signs: "#a98bd9", Houses: "#c58fb0",
  "Distant town": "#6d7fb8", Gravel: "#a89a86",
  verge: "#9fb04a", rocks: "#c96f5a", terrain: "#b5844f", forest: "#4fa35d", sky: "#7cc4ec", "car panorama + reflection": "#c76a8f",
  "scene matrices": "#6d7fb8", "frame.render": "#2f4f73", "viewer.draw": "#262c36",
};
const colors = new Map(Object.entries(fixed));
const col = n => { if (!colors.has(n)) colors.set(n, palette[colors.size % palette.length]); return colors.get(n); };
const esc = s => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const f2 = v => v == null ? "–" : v.toFixed(2);
const f1 = v => v == null ? "–" : v.toFixed(1);
const kfmt = v => v >= 1e6 ? (v / 1e6).toFixed(2) + "M" : v >= 1e4 ? Math.round(v / 1e3) + "k" : v >= 1e3 ? (v / 1e3).toFixed(1) + "k" : String(Math.round(v));

let svg = [];
const images = [];
const rect = (x, y, w, h, fill, extra = "") => svg.push(`<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${Math.max(0, w).toFixed(1)}" height="${h}" fill="${fill}" ${extra}/>`);
const text = (x, y, s, { size = 15, fill = C.text, anchor = "start", weight = 400 } = {}) =>
  svg.push(`<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" font-size="${size}" fill="${fill}" text-anchor="${anchor}" font-weight="${weight}">${esc(s)}</text>`);
const fit = (s, w, size) => { const n = Math.floor(w / (size * .56)); return n >= s.length ? s : n > 4 ? s.slice(0, n - 1) + "…" : ""; };
const block = (x, y, w, h, name, label = name) => {
  rect(x, y, Math.max(w - 1, .8), h, col(name), 'rx="2"');
  const l = fit(label, w - 8, 13);
  if (l) text(x + 5, y + h / 2 + 4.5, l, { size: 13, fill: "#0d1014", weight: 600 });
};

let y = 56;
const gpuName = (A.renderer.match(/Renderer: ([^,]+)/) || [, A.renderer])[1];
text(M, y, B ? "Flagstaff Road: frame trace before and after" : "Flagstaff Road: GPU and CPU frame trace", { size: 32, weight: 700 });
y += 30;
text(M, y, `${gpuName} · ${A.resolution.join("×")} · ${A.supersample}× supersampling · driving at 50 km/h · GPU cost per pass measured by replaying it in a live frame`, { size: 17, fill: C.dim });
y += 30;

const ids = Object.keys(A.views).filter(id => A.views[id].passes);
const span = Math.ceil(Math.max(...ids.flatMap(id => [A, B].filter(Boolean).map(r => r.views[id] ? Math.max(r.views[id].gpuSumMs, r.views[id].cpuMs, r.views[id].frameMs) : 0))));

// ---- overview ----
function overview() {
  const x0 = M + (B ? 310 : 250), w = W - x0 - M - 330, k = w / span;
  rect(M - 16, y - 10, W - 2 * M + 32, 70 + ids.length * (B ? 92 : 64), C.panel, 'rx="8"');
  text(M, y + 16, "Average cost per frame", { size: 20, weight: 600 });
  y += 36;
  const top = y;
  for (let t = 0; t <= span; t += span > 14 ? 2 : 1) { rect(x0 + t * k, top, 1, ids.length * (B ? 92 : 64), C.grid); text(x0 + t * k, top + ids.length * (B ? 92 : 64) + 16, t + " ms", { size: 12, fill: C.faint, anchor: "middle" }); }
  for (const id of ids) {
    const v = A.views[id];
    text(M, y + 26, v.title, { size: 17, weight: 600 });
    text(M, y + 46, `${Math.round(v.totals.draws)} draws · ${kfmt(v.totals.tris)} tris`, { size: 14, fill: C.dim });
    for (const [r, tag] of B ? [[A, "before"], [B, "after"]] : [[A, ""]]) {
      const q = r.views[id]; if (!q) continue;
      let x = x0;
      if (tag) text(x0 - 8, y + 22, tag, { size: 13, fill: C.dim, anchor: "end" });
      for (const p of q.passes) {
        if (!p.gpuMs) continue;
        if (p.name === "Main scene") {
          const sum = q.scene.reduce((a, g) => a + (g.gpuMs || 0), 0) || 1;
          for (const g of q.scene) { if (!g.gpuMs) continue; const d = g.gpuMs / sum * p.gpuMs * k; block(x, y + 6, d, 24, g.name); x += d; }
        } else { block(x, y + 6, p.gpuMs * k, 24, p.name); x += p.gpuMs * k; }
      }
      rect(x0, y + 33, q.cpuMs * k, 7, "#8a93a0", 'rx="2"');
      rect(x0 + q.frameMs * k - 1, y + 2, 2.5, 42, "#ffffff");
      text(W - M - 310, y + 22, `${f1(q.frameMs)} ms frame`, { size: 16, weight: 600 });
      text(W - M - 310, y + 40, `GPU passes ${f1(q.gpuSumMs)} · CPU ${f1(q.cpuMs)} ms`, { size: 14, fill: C.dim });
      y += B ? 46 : 64;
    }
  }
  y += 24;
}
overview();
text(M, y + 22, "Coloured bar: GPU passes, with the main scene split by object group. Grey bar: CPU time. White tick: measured frame time.", { size: 14, fill: C.dim });
y += 50;

function timeline(v, x0, w) {
  // Pick a representative frame: the one closest to the median GPU cost.
  const cost = f => f.gpu.reduce((a, g) => a + g[2], 0);
  const sorted = [...v.frames].sort((a, b) => cost(a) - cost(b));
  const f = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * .6))];
  const cpuEnd = Math.max(...f.cpu.map(e => e[1] + e[2]));
  const end = Math.max(cpuEnd, cost(f));
  const k = w / end;
  for (let t = 0; t <= end; t += end > 12 ? 2 : 1) { rect(x0 + t * k, y, 1, 196, C.grid); text(x0 + t * k, y + 212, t + " ms", { size: 12, fill: C.faint, anchor: "middle" }); }
  text(x0 - 12, y + 18, "CPU", { size: 15, weight: 600, anchor: "end" });
  text(x0 - 12, y + 36, f1(cpuEnd) + " ms", { size: 13, fill: C.dim, anchor: "end" });
  for (const [n, t, d, depth] of f.cpu) {
    const row = depth >= 10 ? 3 : Math.min(depth, 2);
    const yy = y + row * 26;
    if (depth === 0) { rect(x0 + t * k, yy, Math.max(d * k - 1, .8), 24, "#343b47", 'rx="2"'); const l = fit(n, d * k - 8, 13); if (l) text(x0 + t * k + 5, yy + 16, l, { size: 13 }); }
    else if (n === "frame.render") { rect(x0 + t * k, yy, d * k, 24, col(n), 'rx="2"'); text(x0 + t * k + 5, yy + 16, "render submission", { size: 13 }); }
    else block(x0 + t * k, yy, d * k, 24, n);
  }
  const gy = y + 118;
  text(x0 - 12, gy + 18, "GPU", { size: 15, weight: 600, anchor: "end" });
  text(x0 - 12, gy + 36, f1(cost(f)) + " ms", { size: 13, fill: C.dim, anchor: "end" });
  for (const [n, t, d, parts] of f.gpu) {
    block(x0 + t * k, gy, d * k, 34, n, `${n} ${f2(d)}`);
    for (const [g, gt, gd] of parts) block(x0 + gt * k, gy + 36, gd * k, 34, g, `${g} ${f2(gd)}`);
  }
  y += 228;
}

function table(x, top, w, title, head, rows, max) {
  text(x, top, title, { size: 17, weight: 600 });
  const cols = head.map((h, i) => x + w - (head.length - 1 - i) * 62);
  head.forEach((h, i) => text(cols[i], top + 24, h, { size: 12, fill: C.faint, anchor: "end" }));
  const barX = x + 215, barW = cols[0] - 60 - barX;
  rows.forEach((r, i) => {
    const yy = top + 46 + i * 22;
    rect(x, yy - 11, 10, 12, col(r.name), 'rx="2"');
    text(x + 16, yy, fit(r.name, 200, 14) || r.name.slice(0, 20), { size: 14 });
    rect(barX, yy - 10, Math.max(1, r.v / max * barW), 11, col(r.name), 'rx="2"');
    r.cells.forEach((c, j) => text(cols[j], yy, c, { size: 14, anchor: "end", fill: j ? C.dim : C.text }));
  });
  return top + 46 + rows.length * 22;
}

for (const id of ids) {
  const v = (B?.views[id]) || A.views[id], src = B?.views[id] ? afterFile : file, lab = B?.views[id] ? B.label : A.label;
  const start = y;
  const mark = svg.length;
  y += 34;
  text(M, y, v.title + (B ? " (after)" : ""), { size: 22, weight: 700 });
  const t = v.totals;
  text(W - M, y, `${Math.round(t.draws)} draws · ${Math.round(t.programs || 0)} program switches · ${kfmt(t.uniforms || 0)} uniform calls · ${Math.round(t.bufUploads || 0)} buffer uploads (${kfmt((t.bufBytes || 0) / 1024)} KB) · ${kfmt((t.texBytes || 0) / 1024)} KB texture uploads`, { size: 14, fill: C.dim, anchor: "end" });
  y += 20;
  const thumb = path.join(path.dirname(src), `${lab}-${id}.jpg`);
  if (existsSync(thumb)) images.push({ input: await sharp(thumb).resize(352, 198).toBuffer(), left: M, top: Math.round(y) });
  timeline(v, M + 352 + 80, W - 2 * M - 432 - 10);

  // Frame strip.
  const n = v.timeline.length, sw = W - 2 * M - 80, hi = Math.max(...v.timeline.map(f => Math.max(f.gpu, f.cpu)), 1);
  text(M, y + 16, `${n} frames`, { size: 13, fill: C.dim }); text(M, y + 36, "GPU / CPU", { size: 12, fill: C.faint });
  v.timeline.forEach((f, i) => {
    const bw = sw / n, x = M + 80 + i * bw;
    rect(x, y + 44 - f.gpu / hi * 44, bw * .55, f.gpu / hi * 44, fixed["Main scene"]);
    rect(x + bw * .55, y + 44 - f.cpu / hi * 44, bw * .35, f.cpu / hi * 44, "#8a93a0");
  });
  y += 80;

  const cw = (W - 2 * M - 60) / 3;
  const passes = [...v.passes].sort((a, b) => (b.gpuMs || 0) - (a.gpuMs || 0));
  const groups = v.scene.filter(g => g.perFrame.draws).slice(0, 13);
  const phases = v.phases.filter(p => !["viewer.draw", "frame.render"].includes(p.name) && p.cpuMs >= .01).slice(0, 8);
  const submit = v.passes.filter(p => p.cpuMs > .05).sort((a, b) => b.cpuMs - a.cpuMs).slice(0, 4);
  const e1 = table(M, y, cw, "GPU passes", ["GPU ms", "CPU ms", "/frame"], passes.map(p => ({ name: p.name, v: p.gpuMs || 0, cells: [f2(p.gpuMs), f2(p.cpuMs), p.callsPerFrame >= 1 ? f1(p.callsPerFrame) : f2(p.callsPerFrame)] })), Math.max(...passes.map(p => p.gpuMs || 0), .01));
  const e2 = table(M + cw + 30, y, cw, "Main scene by group", ["GPU ms", "draws", "tris"], groups.map(g => ({ name: g.name, v: g.gpuMs || 0, cells: [f2(g.gpuMs), Math.round(g.perFrame.draws), kfmt(g.perFrame.tris || 0)] })), Math.max(...groups.map(g => g.gpuMs || 0), .01));
  const cpuRows = [...submit.map(p => ({ name: p.name, v: p.cpuMs, cells: [f2(p.cpuMs), Math.round(p.perFrame.draws || 0)] })), ...phases.map(p => ({ name: p.name, v: p.cpuMs, cells: [f2(p.cpuMs), ""] }))].sort((a, b) => b.v - a.v);
  let e3 = table(M + 2 * (cw + 30), y, cw, "CPU work", ["ms", "draws"], cpuRows, Math.max(...cpuRows.map(r => r.v), .01));
  const pr = v.probes;
  if (pr.sceneQuarterResMs != null) { text(M + 2 * (cw + 30), e3 + 6, `Scene at 1/16 of the pixels: ${f2(pr.sceneQuarterResMs)} of ${f2(pr.sceneFullMs)} ms`, { size: 14, fill: C.dim }); e3 += 24; }
  const up = v.uploads.slice(0, 3).map(u => `${u.name.replace(/ via .*/, "")} ${Math.round(u.kbPerFrame)} KB`).join(", ");
  if (up) { text(M + 2 * (cw + 30), e3 + 6, fit("Uploads: " + up, cw, 13), { size: 13, fill: C.dim }); e3 += 22; }
  y = Math.max(e1, e2, e3) + 10;
  svg.splice(mark, 0, `<rect x="${M - 16}" y="${start}" width="${W - 2 * M + 32}" height="${y - start}" fill="${C.panel}" rx="8"/>`);
  y += 24;
}

if (A.startup && !B) {
  const s = A.startup, cats = Object.entries(s.categories).sort((a, b) => b[1].ms - a[1].ms);
  const start = y, mark = svg.length;
  y += 34;
  text(M, y, `Startup: main-thread time inside WebGL calls (${(s.loadMs / 1000).toFixed(1)} s to first frame)`, { size: 22, weight: 700 });
  y += 20;
  const x0 = M + 250, w = W - 2 * M - 250 - 330, k = w / s.loadMs;
  cats.forEach(([n, c]) => {
    text(M, y + 16, n, { size: 15 });
    rect(x0, y + 2, w, 20, "#222731");
    for (const [slot, v] of Object.entries(s.slots50ms || {})) if (v[n] > .05) rect(x0 + slot * 50 * k, y + 2, Math.max(50 * k, 1.5), 20, col(n), `opacity="${Math.min(1, .25 + v[n] / 25).toFixed(2)}"`);
    text(W - M - 310, y + 17, `${Math.round(c.ms)} ms · ${kfmt(c.n)} calls${c.bytes ? " · " + Math.round(c.bytes / 1048576) + " MB" : ""}`, { size: 14, fill: C.dim });
    y += 26;
  });
  for (let t = 0; t <= s.loadMs; t += 1000) text(x0 + t * k, y + 14, t / 1000 + " s", { size: 12, fill: C.faint, anchor: "middle" });
  y += 34;
  svg.splice(mark, 0, `<rect x="${M - 16}" y="${start}" width="${W - 2 * M + 32}" height="${y - start}" fill="${C.panel}" rx="8"/>`);
  y += 24;
}
text(M, y + 8, "GPU lanes are laid out back to back from measured pass costs; the hardware overlaps them. Group widths average each group's cost alone and the saving when it is left out, scaled to the pass.", { size: 13, fill: C.faint });
y += 30;

const doc = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${Math.ceil(y)}" font-family="Helvetica Neue, Helvetica, Arial, sans-serif"><rect width="100%" height="100%" fill="${C.bg}"/>${svg.join("")}</svg>`;
await sharp(Buffer.from(doc)).composite(images).jpeg({ quality: 88 }).toFile(out);
console.log(out);
