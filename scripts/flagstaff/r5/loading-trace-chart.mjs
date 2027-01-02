#!/usr/bin/env node
// Draws startup traces from `loading-bench.mjs --trace`.
//   node scripts/flagstaff/r5/loading-trace-chart.mjs out.jpg after.json [before.json] ["subtitle"]
import { readFileSync } from "node:fs";
import { chromium } from "playwright-core";

const [out, afterFile, beforeFile, subtitle = ""] = process.argv.slice(2);
const load = f => JSON.parse(readFileSync(f, "utf8"));
const after = load(afterFile), before = beforeFile && beforeFile !== "-" ? load(beforeFile) : null;
const spans = (t, f) => t.traceEvents.filter(e => e.ph === "X" && f(e)).map(e => ({ ...e, a: e.ts / 1000, b: (e.ts + e.dur) / 1000 })).sort((x, y) => x.a - y.a);

const colors = { decode: "#6b7a8f", materials: "#6b7a8f", car: "#b5544a", landscape: "#4f8a5b", rails: "#4f8a5b", town: "#4f8a5b",
  verge: "#c08a2e", road: "#7a6aa8", shadows: "#7a6aa8", batch: "#b5544a", lod: "#b5544a" };
const jobColors = { bushes: "#c08a2e", grow: "#c08a2e", pixels: "#c08a2e", forms: "#d4a94f", canopy: "#4f8a5b", relief: "#3f8a86", snow: "#5b8fc4" };
const stepColors = { grow: "#a8741f", materials: "#c99536", dress: "#8c6a3a", impostors: "#d9a441" };
const labels = { decode: "Download + decode", landscape: "Landscape", verge: "Roadside plants", road: "Road", batch: "Car batch", lod: "Car LOD",
  shaders: "Shaders + snow", snow: "Snow", stand: "Scenery", warm: "Warmup", upload: "Upload", car: "Car", materials: "Materials", rails: "Rails",
  bushes: "Bushes", canopy: "Canopy shadow", relief: "Terrain relief", forms: "Grass atlas", boot: "start", grow: "Grow", dress: "", impostors: "Impostors", pixels: "Bush materials" };
const short = { "Shaders + snow": "Shaders", "Canopy shadow": "Canopy", "Terrain relief": "Relief", "Grass atlas": "Grass", "Snowpack": "Snow", "Download + decode": "Decode", "Roadside plants": "Plants", "Car batch": "Batch", "Car LOD": "LOD", "Bush growth": "Grow", "Bush materials": "Materials" };
const jobLabel = n => n === "snow" ? "Snowpack" : n === "grow" ? "Bush growth" : labels[n] ?? n;

const max = Math.max(after.metadata.totalMs, before?.metadata.totalMs ?? 0);
const step = max > 20000 ? 5000 : max > 9000 ? 2000 : 1000, top = Math.ceil(max / step) * step;
const W = 1500, X = 210, PW = 1240, px = t => X + Math.max(0, t) / top * PW;
let y = 120, body = "";
const esc = s => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;");
function bar(s, h, color, text, yy = y, cls = "v") {
  const w = Math.max(1, px(s.b) - px(s.a));
  body += `<rect x="${px(s.a).toFixed(1)}" y="${yy}" width="${Math.max(1, w - 1).toFixed(1)}" height="${h}" rx="2" fill="${color}"/>`;
  if (text && w <= text.length * 7.6 + 8) text = short[text] ?? text;
  if (text && w > text.length * 7.6 + 8) body += `<text x="${(px(s.a) + w / 2).toFixed(1)}" y="${yy + h / 2 + 5}" text-anchor="middle" class="${cls}">${esc(text)}</text>`;
}
const row = (name, h) => {
  body += `<rect x="${X}" y="${y}" width="${PW}" height="${h}" fill="#f4f6f8"/><text x="${X - 12}" y="${y + h / 2 + 5}" text-anchor="end" class="m">${name}</text>`;
};
function main(t) {
  row("Main thread", 40);
  for (const s of spans(t, e => e.cat === "stage")) bar(s, 40, colors[s.name] ?? "#3f86a8", labels[s.name] ?? s.name);
  y += 44;
  row("Busy (long tasks)", 14);
  for (const s of spans(t, e => e.cat === "task")) bar(s, 14, "#39424e");
  y += 18;
}
const head = (text, t) => { body += `<text x="40" y="${y + 18}" class="l">${text}  <tspan class="s">${(t.metadata.totalMs / 1000).toFixed(1)} s</tspan></text>`; y += 32; };
const gridTop = y + 28;
if (before) { head("Before", before); main(before); y += 22; }
head(before ? "After" : "Startup", after);
main(after);
const waits = spans(after, e => e.cat === "wait");
if (waits.length) {
  row("Awaiting workers", 22);
  for (const s of waits) bar(s, 22, "#e0a3a0", s.name.replace("wait ", ""), y, "d");
  y += 26;
}
const net = spans(after, e => e.cat === "fetch");
if (net.length) {
  // Concurrent downloads over time.
  const bins = 200, size = top / bins, count = new Array(bins).fill(0);
  for (const s of net) for (let i = Math.max(0, Math.floor(s.a / size)); i < Math.min(bins, Math.ceil(s.b / size)); i++) count[i]++;
  const peak = Math.max(...count);
  row("Open downloads", 26);
  count.forEach((c, i) => { if (c) { const h = 26 * c / peak; bar({ a: i * size, b: (i + 1) * size + size * .2 }, h, "#8d99a8", "", y + 26 - h); } });
  y += 30;
}
y += 10;
for (const tid of [...new Set(spans(after, e => e.tid >= 10).map(e => e.tid))].sort((a, b) => a - b)) {
  const inner = spans(after, e => e.tid === tid && e.cat === "step");
  const jobs = spans(after, e => e.tid === tid && e.cat !== "step");
  const nested = inner.filter(s => jobs.some(j => j.cat === "job" && inner.filter(o => o.a >= j.a && o.b <= j.b + 1).length > 1 && s.a >= j.a && s.b <= j.b + 1));
  row("Worker " + (tid - 9), nested.length ? 52 : 32);
  for (const s of jobs) bar(s, 32, s.cat === "boot" ? "#c5cbd3" : jobColors[s.name] ?? "#555", jobLabel(s.name), y, s.cat === "boot" ? "d" : "v");
  for (const s of nested) bar(s, 18, stepColors[s.name] ?? "#999", labels[s.name] ?? s.name, y + 34, "w");
  y += (nested.length ? 52 : 32) + 6;
}
let grid = "";
for (let t = 0; t <= top; t += step) grid += `<line x1="${px(t)}" x2="${px(t)}" y1="${gridTop}" y2="${y}" stroke="#000" stroke-opacity=".08"/><text x="${px(t)}" y="${y + 20}" text-anchor="middle" class="m">${t / 1000} s</text>`;
const legend = [["Download, decode", "#6b7a8f"], ["Landscape", "#4f8a5b"], ["Roadside plants", "#c08a2e"], ["Road", "#7a6aa8"], ["Car", "#b5544a"], ["Shaders and warmup", "#3f86a8"]];
let lx = X;
for (const [n, c] of legend) { body += `<rect x="${lx}" y="${y + 42}" width="16" height="16" rx="2" fill="${c}"/><text x="${lx + 23}" y="${y + 55}" class="m">${n}</text>`; lx += 55 + n.length * 8.6; }
const H = y + 85;
const html = `<body style="margin:0"><svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" font-family="DejaVu Sans, Helvetica, Arial, sans-serif">
<style>.t{font-size:28px;font-weight:700;fill:#1c2430}.l{font-size:19px;font-weight:700;fill:#1c2430}.s{font-size:17px;font-weight:400;fill:#4a5563}.m{font-size:14px;fill:#4a5563}
.v{font-size:13px;font-weight:700;fill:#fff}.w{font-size:12px;font-weight:700;fill:#fff}.d{font-size:12px;fill:#2a323d}</style>
<rect width="${W}" height="${H}" fill="#fff"/><text x="40" y="56" class="t">Startup trace: main thread and workers</text><text x="40" y="88" class="s">${esc(subtitle)}</text>${body}${grid}</svg></body>`;
const browser = await chromium.launch({ channel: "chrome" });
const page = await browser.newPage({ viewport: { width: W, height: H } });
await page.setContent(html);
await page.screenshot({ path: out, type: "jpeg", quality: 90 });
await browser.close();
