#!/usr/bin/env node
// CPU and WebGL-call trace of Flagstaff Road while driving.
//
//   node scripts/flagstaff/r5/profile-trace.mjs --out build/profile [--query display=0]
//     [--views cliff-guardrail,cockpit] [--frames 240] [--startup] [--wet] [--no-heap]
//
// On Linux (no GPU) draw calls are counted but not rasterized, so times
// cover JavaScript and WebGL submission only. On macOS draws run normally.
// Writes <out>/trace.json and <out>/<view>.chrome.json (open in Perfetto).
import { mkdirSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { execFileSync } from "node:child_process";
import { serve, launch, open } from "./profile-harness.mjs";
import { fold, foldHeap, cpuProfile, heapProfile } from "./profile-cpu.mjs";

const VIEWS = [
  { id: "gregory-houses", m: 395, minutes: 600 },
  { id: "cliff-guardrail", m: 664, minutes: 780 },
  { id: "plains-overlook", m: 873, minutes: 1007 },
  { id: "pine-climb", m: 6274, minutes: 1007 },
  { id: "aspen-snow", m: 8180, minutes: 1007 },
  { id: "meadow-straight", m: 11268, minutes: 1007 },
  { id: "cockpit", m: 6274, minutes: 1007, camera: "driver" },
  { id: "night-headlights", m: 8280, minutes: 230, headlights: true },
  { id: "parked", m: 664, minutes: 780, parked: true },
];
const WET = { id: "wet-bend", m: 2499, minutes: 1007 };

const { values: o } = parseArgs({ options: {
  out: { type: "string", default: "build/profile" }, query: { type: "string", default: "display=0" },
  views: { type: "string" }, frames: { type: "string", default: "240" }, startup: { type: "boolean" },
  wet: { type: "boolean" }, "no-heap": { type: "boolean" }, size: { type: "string", default: "1600x900" },
  chrome: { type: "string", default: "cliff-guardrail" },
} });
const [width, height] = o.size.split("x").map(Number);
const frames = +o.frames;
mkdirSync(o.out, { recursive: true });
const skip = process.platform === "linux";
const views = o.views ? o.views.split(",").map((id) => VIEWS.find((v) => v.id === id)).filter(Boolean) : VIEWS;

// Runs in the page.
async function collect({ view, frames, keep }) {
  const P = window.__prof;
  if (!P.watching) { P.watchUploads(await import("/node_modules/three/build/three.module.js")); P.watching = true; }
  P.place(view); P.run(40);
  const clean = P.run(frames);
  P.place(view); P.run(40);
  const n = Math.max(30, Math.round(frames / 3));
  P.mode("detail"); P.trace = true; P.objects = true; P.reset();
  P.run(n);
  const per = (x, d = 2) => +(x / n).toFixed(d);
  const top = (m, k = 40) => Object.fromEntries(Object.entries(m).sort((a, b) => b[1] - a[1]).slice(0, k).map(([a, b]) => [a, per(b)]));
  const cats = (c) => Object.fromEntries(P.CATS.map((k, i) => [k, per(c[i])]).filter(([, v]) => v));
  const ops = Object.fromEntries(Object.entries(P.agg).map(([k, a]) => [k, { ms: per(a.ms, 4), self: per(a.self, 4), max: +a.max.toFixed(2), n: per(a.n), rt: a.rt, gl: cats(a.c) }]));
  const groups = {};
  for (const a of Object.values(P.objAgg)) {
    const g = (groups[a.pass + " | " + a.group] ||= { pass: a.pass, group: a.group, draws: 0, ms: 0, calls: 0, uniforms: 0, tris: 0, mats: new Set(), progs: new Set() });
    g.draws += a.n; g.ms += a.ms; g.calls += a.c.reduce((x, y) => x + y, 0); g.uniforms += a.c[1]; g.tris += a.tris;
    for (const m of a.mats) g.mats.add(m); for (const p of a.progs) g.progs.add(p);
  }
  const result = {
    frame: P.stats(clean),
    gl: cats(P.totals), glTotal: per(P.totals.reduce((x, y) => x + y, 0)),
    bytes: Object.fromEntries(Object.entries(P.bytes).map(([k, v]) => [k, Math.round(v / n)])),
    triangles: Math.round(P.tris / n),
    calls: top(P.perCall, 60), redundant: top(P.redundant), uniforms: top(P.uniformsByName), sameUniforms: top(P.sameUniforms, 15),
    uniformsByObject: top(P.uniformsByObject, 25), uploads: top(P.uploadBy, 25), uploadCalls: top(P.uploadN, 25),
    attrBytes: top(P.attrBy, 30), attrCalls: top(P.attrN, 30), rare: top(P.rare),
    ops,
    groups: Object.values(groups).map((g) => ({ pass: g.pass, group: g.group, draws: per(g.draws), ms: per(g.ms, 4), calls: per(g.calls), uniforms: per(g.uniforms),
      tris: Math.round(g.tris / n), materials: g.mats.size, programs: g.progs.size })).sort((a, b) => b.ms - a.ms),
    objects: Object.values(P.objAgg).sort((a, b) => b.n - a.n || b.ms - a.ms).slice(0, 80).map((a) => ({ pass: a.pass, label: a.label, draws: per(a.n), ms: per(a.ms, 4),
      calls: per(a.c.reduce((x, y) => x + y, 0)), uniforms: per(a.c[1]), tris: Math.round(a.tris / n), materials: a.mats.size, geometries: a.geos.size, programs: a.progs.size,
      transparent: a.transparent, instances: a.inst })),
  };
  P.mode("count"); P.reset(); P.log = true;
  P.run(keep ? 12 : 6);
  P.log = false; P.trace = false; P.objects = false; P.mode("off");
  const t0 = P.spans[0].t;
  result.timeline = {
    spans: P.spans.map((s) => ({ name: s.name, path: s.path, d: s.d, t: +(s.t - t0).toFixed(4), ms: +s.ms.toFixed(4), rt: s.rt, draws: s.c[0], calls: s.c.reduce((x, y) => x + y, 0) })),
    draws: P.draws.map((d) => ({ t: +(d.t - t0).toFixed(4), ms: +d.ms.toFixed(4), label: d.label, group: d.group, pass: d.pass, calls: d.calls })),
  };
  result.series = clean.map((x) => +x.toFixed(2));
  return result;
}

function chromeTrace(tl) {
  const ev = [{ ph: "M", name: "thread_name", pid: 1, tid: 1, args: { name: "Main thread" } }, { ph: "M", name: "thread_name", pid: 1, tid: 2, args: { name: "Draw submission" } }];
  for (const s of tl.spans) ev.push({ ph: "X", name: s.name, cat: "op", pid: 1, tid: 1, ts: s.t * 1000, dur: s.ms * 1000, args: { draws: s.draws, glCalls: s.calls, target: s.rt } });
  for (const d of tl.draws) ev.push({ ph: "X", name: d.label, cat: d.pass, pid: 1, tid: 2, ts: d.t * 1000, dur: d.ms * 1000, args: { pass: d.pass, glCalls: d.calls } });
  return JSON.stringify({ traceEvents: ev, displayTimeUnit: "ms" });
}

const browser = await launch();
const srv = await serve({ width, height });
let commit = null;
try { commit = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(); } catch { /* not a checkout */ }
const report = { base: commit, query: o.query, size: [width, height], cpu: cpus()[0]?.model, cores: cpus().length, platform: process.platform,
  mode: skip ? "CPU only: WebGL draws counted, rasterization skipped" : "CPU submission with live GPU", views: {} };

async function measure(S, view) {
  const keep = o.chrome.split(",").includes(view.id);
  const r = await S.page.evaluate(collect, { view, frames, keep });
  const drive = (n) => S.page.evaluate(([v, n]) => { window.__prof.place(v); window.__prof.run(20); }, [view, n]).then(() => n);
  await drive(0);
  const prof = await cpuProfile(S.cdp, () => S.page.evaluate((n) => { window.__prof.run(n); }, frames));
  r.cpu = fold(prof, { scale: 1 / frames });
  if (!o["no-heap"]) r.heap = foldHeap(await heapProfile(S.cdp, () => S.page.evaluate(() => { window.__prof.run(90); })), 1 / 90);
  if (keep) writeFileSync(path.join(o.out, view.id + ".chrome.json"), chromeTrace(r.timeline));
  report.views[view.id] = r;
  console.log(`${view.id.padEnd(18)} ${r.frame.mean.toFixed(2)} ms (p95 ${r.frame.p95})  ${r.gl.draw} draws  ${Math.round(r.glTotal)} GL calls  ${Math.round(r.bytes.buffer / 1024)}+${Math.round(r.bytes.texture / 1024)} KiB up  ${r.heap ? Math.round(r.heap.bytes / 1024) + " KiB alloc" : ""}`);
  writeFileSync(path.join(o.out, "trace.json"), JSON.stringify(report));
}

try {
  const S = await open(browser, srv, { query: o.query, width, height, skip,
    beforeBoot: o.startup ? async ({ cdp, page }) => {
      await page.evaluate(() => window.__prof.mode("count"));
      await cdp.send("Profiler.enable"); await cdp.send("Profiler.setSamplingInterval", { interval: 500 }); await cdp.send("Profiler.start");
    } : undefined });
  report.renderer = S.info.renderer; report.loadMs = S.info.loadMs; report.programs = S.info.programs;
  console.log(`${S.info.renderer} | load ${S.info.loadMs} ms | ${S.info.programs} programs`);
  if (o.startup) {
    const { profile } = await S.cdp.send("Profiler.stop");
    await S.cdp.send("Profiler.disable");
    const st = await S.page.evaluate(() => {
      const P = window.__prof; P.mode("off");
      const ev = {};
      for (const e of P.events) { const a = (ev[e.name] ||= { t: e.t - P.t0, ms: 0, sync: 0, n: 0 }); a.ms += e.ms; a.sync += e.sync; a.n++; }
      return { events: ev, steps: P.steps.map(([k, id, t]) => [k, id, Math.round(t - P.t0)]), plan: P.plan,
        gl: Object.fromEntries(P.CATS.map((k, i) => [k, P.totals[i]])), memory: { ...P.renderer.info.memory } };
    });
    st.cpu = fold(profile);
    report.startup = st;
    writeFileSync(path.join(o.out, "trace.json"), JSON.stringify(report));
  }
  // Warm the JIT on a stretch none of the views reuse first.
  if (views.length) await S.page.evaluate(() => { window.__prof.place({ m: 3000, minutes: 1007 }); window.__prof.run(200); });
  for (const v of views) await measure(S, v);
  report.errors = S.errors;
  await S.ctx.close();
  if (o.wet) {
    const W = await open(browser, srv, { query: o.query + "&wet=0.74&m=2499", width, height, skip });
    await W.page.evaluate(() => { window.__prof.place({ m: 2400, minutes: 1007 }); window.__prof.run(120); });
    await measure(W, WET);
    report.errors.push(...W.errors);
    await W.ctx.close();
  }
} finally {
  writeFileSync(path.join(o.out, "trace.json"), JSON.stringify(report));
  await browser.close(); srv.close();
}
