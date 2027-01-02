#!/usr/bin/env node
// Draws a before/after startup timeline from loading-bench output.
//   node scripts/flagstaff/r5/loading-chart.mjs bench.json out.jpg ["subtitle"] [warm.json] [trace-after.json]
import { readFileSync } from "node:fs";
import { chromium } from "playwright-core";

const [file, out, subtitle = "", warmFile, traceFile] = process.argv.slice(2);
const { summary } = JSON.parse(readFileSync(file, "utf8"));
const warm = warmFile && JSON.parse(readFileSync(warmFile, "utf8")).summary.after;

const groups = [
  ["Page, download, decode", "#6b7a8f", ["decode", "materials"]],
  ["Landscape", "#4f8a5b", ["car", "forest", "terrain", "rocks", "signs", "sky", "rails", "town"]],
  ["Roadside plants", "#c08a2e", ["verge"]],
  ["Road", "#7a6aa8", ["road", "shadows"]],
  ["Car preparation", "#b5544a", ["batch", "lod"]],
  ["Shaders, snow, warmup", "#3f86a8", ["shaders", "snow", "bake", "ground", "stand", "upload", "mirrors", "warm"]],
];
// Consecutive phases: each ends where the next begins.
function phases(run) {
  const starts = groups.map(([, , ids]) => Math.min(...ids.filter(id => run.stages[id]).map(id => run.stages[id][0])));
  starts[0] = 0;
  return groups.map(([name, color], i) => ({ name, color, from: starts[i], to: starts[i + 1] ?? run.totalMs }));
}
const rows = [["Before", summary.before], ["After", summary.after], ...(warm ? [["Repeat visit", warm]] : [])];
const max = Math.max(...rows.map(r => r[1].totalMs));
const step = max > 20000 ? 5000 : max > 8000 ? 2000 : 1000;
const top = Math.ceil(max / step) * step;
const W = 1100, X = 190, px = t => X + t / top * W;
const sec = t => (t / 1000).toFixed(1) + " s";
let y = 130, svg = "";
const ticks = [];
for (let t = 0; t <= top; t += step) ticks.push(t);
const names = { bushes: "Bushes", grow: "Bush growth", pixels: "Bush materials", canopy: "Canopy shadow", relief: "Terrain relief", forms: "Grass atlas", snow: "Snowpack" };
let body = "";
for (const [label, run] of rows) {
  body += `<text x="${X - 16}" y="${y + 24}" text-anchor="end" class="l">${label}</text>`;
  body += `<text x="${X - 16}" y="${y + 46}" text-anchor="end" class="s">${sec(run.totalMs)}</text>`;
  for (const p of phases(run)) {
    const w = px(p.to) - px(p.from);
    body += `<rect x="${px(p.from)}" y="${y}" width="${Math.max(0, w - 2)}" height="56" rx="4" fill="${p.color}"/>`;
    if (w > 52) body += `<text x="${px(p.from) + w / 2}" y="${y + 34}" text-anchor="middle" class="v">${((p.to - p.from) / 1000).toFixed(1)}</text>`;
  }
  y += 70;
  let jobs = Object.entries(run.report?.jobs ?? {}).filter(([, j]) => j.ok && j.ms > 0);
  // A trace gives exact worker times; the report only knows arrival times.
  if (traceFile) jobs = JSON.parse(readFileSync(traceFile, "utf8")).traceEvents.filter(e => e.cat === "job")
    .map(e => [e.name, { end: (e.ts + e.dur) / 1000, ms: e.dur / 1000 }]);
  if (jobs.length && run === summary.after) {
    const offset = run.stages.decode?.[0] ?? 0;
    body += `<text x="${X - 16}" y="${y + 16}" text-anchor="end" class="m">In workers</text>`;
    for (const [id, j] of jobs.sort((a, b) => (a[1].end - a[1].ms) - (b[1].end - b[1].ms))) {
      const from = offset + j.end - j.ms, to = offset + j.end;
      body += `<rect x="${px(from)}" y="${y + 2}" width="${px(to) - px(from)}" height="18" rx="3" fill="#2f3b4a"/>`;
      body += `<text x="${px(to) + 8}" y="${y + 16}" class="m">${names[id] ?? id}</text>`;
      y += 24;
    }
    y += 8;
  }
  y += 22;
}
for (const t of ticks) svg += `<line x1="${px(t)}" x2="${px(t)}" y1="118" y2="${y - 14}" stroke="#e3e6ea"/><text x="${px(t)}" y="${y + 8}" text-anchor="middle" class="m">${t / 1000} s</text>`;
let lx = 60;
for (const [name, color] of groups) {
  svg += `<rect x="${lx}" y="${y + 36}" width="18" height="18" rx="3" fill="${color}"/><text x="${lx + 26}" y="${y + 51}" class="m">${name}</text>`;
  lx += 60 + name.length * 9.2;
}
const gain = Math.round(100 * (1 - summary.after.totalMs / summary.before.totalMs));
const H = y + 90;
const html = `<body style="margin:0"><svg xmlns="http://www.w3.org/2000/svg" width="1360" height="${H}" font-family="DejaVu Sans, Helvetica, Arial, sans-serif">
<style>.t{font-size:30px;font-weight:700;fill:#1c2430}.l{font-size:19px;font-weight:700;fill:#1c2430}.s{font-size:18px;fill:#4a5563}.m{font-size:15px;fill:#4a5563}.v{font-size:16px;font-weight:700;fill:#fff}</style>
<rect width="1360" height="${H}" fill="#fff"/>
<text x="60" y="62" class="t">Startup ${sec(summary.before.totalMs)} → ${sec(summary.after.totalMs)} (${gain}% less)</text>
<text x="60" y="94" class="s">${subtitle}</text>${svg}${body}</svg></body>`;
const browser = await chromium.launch({ channel: "chrome" });
const page = await browser.newPage({ viewport: { width: 1360, height: H } });
await page.setContent(html);
await page.screenshot({ path: out, type: "jpeg", quality: 90 });
await browser.close();
