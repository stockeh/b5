#!/usr/bin/env node
// Interleaved before/after startup timing for the round 5 loader.
// Serves this checkout to an isolated page, so no dev server is needed.
//
//   node scripts/flagstaff/r5/loading-bench.mjs [--rounds 3] [--out file.json]
//     [--stub] [--mobile] [--query a=1] [--before r5=0] [--warm] [--mbps 50]
//     [--cpu 4] [--profile file.cpuprofile] [--only before|after] [--url http://127.0.0.1:3000/]
//
// --url times the real app from navigation to ready. Use a production build on the Mac.
//
// --stub skips GPU draws, mip generation and shader linking. Use it on
// machines without a GPU: the result then covers CPU work, transfer and decode.
// --warm reloads once in the same browser profile and reports the second load.
// --trace prefix writes <prefix>-before.json and <prefix>-after.json (Chrome trace format).
// --parity (with --stub) hashes every buffer, texture and shader sent to WebGL and compares both sides.
// --mbps throttles asset transfer through one shared link.
import { createServer } from "node:http";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { chromium } from "playwright-core";
import ts from "typescript";

const { values: o } = parseArgs({ options: {
  rounds: { type: "string", default: "3" }, out: { type: "string" }, stub: { type: "boolean" },
  mobile: { type: "boolean" }, query: { type: "string", default: "display=0" },
  before: { type: "string", default: "r5=0" }, after: { type: "string", default: "" },
  warm: { type: "boolean" }, mbps: { type: "string" }, cpu: { type: "string" },
  profile: { type: "string" }, only: { type: "string" }, latency: { type: "string", default: "0" },
  size: { type: "string" }, parity: { type: "boolean" }, trace: { type: "string" }, url: { type: "string" }, verbose: { type: "boolean" },
} });
const repo = process.cwd();
const [width, height] = (o.size || (o.mobile ? "402x874" : "1280x720")).split("x").map(Number);
const types = { ".webp": "image/webp", ".jpg": "image/jpeg", ".png": "image/png", ".json": "application/json",
  ".glb": "model/gltf-binary", ".js": "text/javascript", ".wasm": "application/wasm" };
const isFile = f => { try { return statSync(f).isFile(); } catch { return false; } };
const html = `<!doctype html><meta charset=utf-8><style>html,body{margin:0;overflow:hidden}#f,canvas{display:block;width:${width}px;height:${height}px}</style>
<script>window.process={env:{NODE_ENV:"production"}};</script>
<script type="importmap">{"imports":{"three":"/node_modules/three/build/three.module.js","three/addons/":"/node_modules/three/examples/jsm/","@/":"/"}}</script>
<div id=f><canvas></canvas></div>`;
const cache = new Map();
// Workers have no import map.
const absolute = out => out.replace(/(from\s*|import\s*\(?\s*)(["'])(three\/addons\/|three\/examples\/jsm\/|three|@\/)/g, (_, a, q, s) =>
      a + q + (s === "three" ? "/node_modules/three/build/three.module.js" : s === "@/" ? "/" : "/node_modules/three/examples/jsm/"));
function transpile(file) {
  if (!cache.has(file)) {
    cache.set(file, absolute(ts.transpileModule(readFileSync(file, "utf8"), { fileName: file, compilerOptions: {
      target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, isolatedModules: true } }).outputText));
  }
  return cache.get(file);
}

// One shared link: every open response takes turns in 16 KiB slices.
const rate = o.mbps ? Number(o.mbps) * 125 : 0; // bytes per ms
const latency = Number(o.latency);
const streams = [];
let pump = null, budget = 0, last = 0;
function tick() {
  const now = performance.now();
  budget = Math.min(budget + (now - last) * rate, rate * 50);
  last = now;
  while (streams.length && budget > 0) {
    const s = streams.shift();
    const n = Math.min(16384, s.body.length - s.at);
    s.rs.write(s.body.subarray(s.at, s.at + n));
    s.at += n; budget -= n;
    if (s.at >= s.body.length || s.rs.destroyed) s.rs.end(); else streams.push(s);
  }
  if (!streams.length) { clearInterval(pump); pump = null; }
}
const server = createServer((rq, rs) => {
  const name = decodeURIComponent(new URL(rq.url, "http://x").pathname).slice(1);
  const send = (body, type, code = 200) => { rs.writeHead(code, { "content-type": type, "cache-control": "no-store" }); rs.end(body); };
  if (!name) return send(html, "text/html");
  if (name === "favicon.ico") return send("", "text/plain", 204);
  const pub = path.join(repo, "public", name), file = path.join(repo, name);
  if (isFile(pub)) {
    const body = readFileSync(pub), type = types[path.extname(pub)] || "application/octet-stream";
    if (!rate) return send(body, type);
    setTimeout(() => {
      rs.writeHead(200, { "content-type": type, "content-length": body.length, "cache-control": "no-store" });
      streams.push({ rs, body, at: 0 });
      if (!pump) { last = performance.now(); budget = 0; pump = setInterval(tick, 4); }
    }, latency);
    return;
  }
  if (name.endsWith(".json") && isFile(file)) return send("export default " + readFileSync(file, "utf8"), "text/javascript");
  if (name.endsWith(".ts") && isFile(file)) return send(transpile(file), "text/javascript");
  if (name.includes("/examples/jsm/") && name.endsWith(".js") && isFile(file)) return send(absolute(readFileSync(file, "utf8")), "text/javascript");
  if (isFile(file)) return send(readFileSync(file), types[path.extname(file)] || "application/octet-stream");
  if (o.parity && name === "components/flagstaff/chase") return send(`export * from "./chase.ts";
import { chase as real } from "./chase.ts";
export function chase(world, ...rest) { window.__world = world; return real(world, ...rest); }`, "text/javascript");
  if (isFile(file + ".ts")) return send(transpile(file + ".ts"), "text/javascript");
  console.error("404", name);
  send("not found", "text/plain", 404);
});
await new Promise(r => server.listen(0, "127.0.0.1", r));
const origin = `http://127.0.0.1:${server.address().port}/`;

function stub() {
  const gl = WebGL2RenderingContext.prototype;
  for (const k of ["drawElements", "drawArrays", "drawElementsInstanced", "drawArraysInstanced", "drawRangeElements",
    "generateMipmap", "blitFramebuffer", "clear", "linkProgram", "compileShader", "finish", "useProgram"]) gl[k] = () => {};
  gl.getProgramParameter = (_, p) => p === 0x8B82 || p === 0x91B1 ? true : 0;
  gl.getShaderParameter = () => true;
  gl.getProgramInfoLog = gl.getShaderInfoLog = () => "";
  gl.getUniformLocation = () => null;
  gl.getAttribLocation = () => -1;
  gl.readPixels = (...a) => { const d = a.find(v => ArrayBuffer.isView(v)); if (d && d.length === 4) d.fill(255); };
  gl.getBufferSubData = (_, __, d) => { if (d.length === 4) d.fill(255); };
  const ext = gl.getExtension;
  // Report parallel compilation so the prewarm path runs.
  const parallel = "KHR_parallel_shader_compile";
  gl.getExtension = function (n) {
    if (n === parallel) return { COMPLETION_STATUS_KHR: 0x91B1 };
    return n === "EXT_texture_compression_bptc" ? null : ext.call(this, n);
  };
  const list = gl.getSupportedExtensions;
  gl.getSupportedExtensions = function () { return [...list.call(this).filter(n => n !== "EXT_texture_compression_bptc" && n !== parallel), parallel]; };
  const link = gl.linkProgram;
  gl.linkProgram = function (p) { window.__links = (window.__links || 0) + 1; return link.call(this, p); };
}

function fingerprint() {
  const gl = WebGL2RenderingContext.prototype, seen = window.__prints = new Map();
  let seed = 1;
  Math.random = () => (seed = Math.imul(seed, 1664525) + 1013904223 >>> 0) / 4294967296;
  const note = k => seen.set(k, (seen.get(k) || 0) + 1);
  const hash = v => {
    const b = new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
    let h = 0x811c9dc5;
    for (let i = 0; i < b.length; i++) h = Math.imul(h ^ b[i], 16777619);
    return b.length + ":" + (h >>> 0).toString(16);
  };
  for (const k of ["bufferData", "bufferSubData", "texImage2D", "texSubImage2D", "texImage3D", "texSubImage3D", "shaderSource"]) {
    const f = gl[k];
    gl[k] = function (...a) {
      for (const v of a) {
        if (ArrayBuffer.isView(v) && v.byteLength > 64) note(k.slice(0, 3) + " " + hash(v));
        else if (typeof v === "string") note("src " + hash(new TextEncoder().encode(v)));
      }
      return f.apply(this, a);
    };
  }
}

// Collects the loader's trace, or builds one from meter stages when the
// loader is off. Adds long tasks and the time spent waiting for repaints.
function collectTrace(events, t0, total) {
  const own = window.__r5trace;
  const out = own ? own.traceEvents : [{ name: "thread_name", cat: "__metadata", ph: "M", ts: 0, pid: 1, tid: 1, args: { name: "main thread" } }];
  // The loader's clock starts within a millisecond of its first stage.
  const first = events.find(e => e[0] === "step");
  const lead = first ? first[2] : 0, shift = t0 + lead;
  if (!own) {
    const open = new Set(); let name, start, parts;
    for (const [kind, id, t] of events) {
      if (kind === "step") { if (!open.size) { name = id; start = t; parts = []; } else if (open.size === 1 && name === "signs") name = "landscape"; open.add(id); }
      if (kind === "done" && open.delete(id)) { parts.push(id); if (!open.size) out.push({ name, cat: "stage", ph: "X", ts: (start - lead) * 1000, dur: (t - start) * 1000, pid: 1, tid: 1, ...(parts.length > 1 && { args: { parts } }) }); }
    }
  }
  out.push({ name: "thread_name", cat: "__metadata", ph: "M", ts: 0, pid: 1, tid: 4, args: { name: "long tasks" } });
  for (const [s, d] of window.__long) if (s + d > shift) out.push({ name: "task", cat: "task", ph: "X", ts: Math.round((s - shift) * 1000), dur: Math.round(d * 1000), pid: 1, tid: 4 });
  return { traceEvents: out, displayTimeUnit: "ms", metadata: { totalMs: total - lead } };
}

async function measureViewer(mobile) {
  const { createViewer } = await import("/components/flagstaff/viewer");
  const events = [], long = [];
  const t0 = performance.now();
  const mark = (kind, id) => events.push([kind, id, Math.round(performance.now() - t0)]);
  const spans = window.__long = [];
  const take = l => { for (const e of l) { long.push(e.duration); spans.push([e.startTime, e.duration]); } };
  const observer = new PerformanceObserver(l => take(l.getEntries()));
  observer.observe({ type: "longtask" });
  const viewer = await createViewer(document.querySelector("canvas"), new AbortController().signal, {
    mobile, bytes() {}, omit() {}, stop() {}, plan() {}, work() {}, finish() {},
    stage: id => mark("stage", id), step: id => mark("step", id), done: id => mark("done", id),
  }, { fov: 60, driverFov: 48, minutes: 1007 });
  const total = Math.round(performance.now() - t0);
  await new Promise(r => setTimeout(r, 50));
  take(observer.takeRecords());
  const trace = window.__collect ? window.__collect(events, t0, total) : null;
  const report = window.__r5loading ?? null, links = window.__links ?? null;
  let prints = null;
  if (window.__prints) {
    prints = [...window.__prints.keys()];
    const bush = window.__bush;
    if (bush) {
      const { extentOf } = await import("/components/flagstaff/bush/grounding-dress");
      const { ctx } = bush;
      for (const p of ctx.library.plants) {
        prints.push("plant " + JSON.stringify([extentOf(p), ctx.materials.partsFor(p), p.height, p.units]));
        for (const a of [p.seg, p.cards]) { let h = 0; const u = new Uint32Array(a.buffer, a.byteOffset, a.length); for (const w of u) h = Math.imul(h ^ w, 16777619); prints.push("seg " + h); }
      }
      for (const [k, c] of bush.cache) prints.push("cell " + k + " " + Array.from(c).join(","));
    }
    if (window.__world) {
      const { snowField } = await import("/components/flagstaff/terrain-snow");
      const { tiles } = await snowField(window.__world);
      for (const [k, t] of tiles) prints.push("snow " + k + " " + Array.from(t).join(","));
    }
  }
  viewer.dispose();
  return { total, prints, trace, events, longest: Math.round(Math.max(0, ...long)),
    blocked: Math.round(long.reduce((a, b) => a + b, 0)), report, links };
}

// Records the real app's meter calls.
function tapMeter() {
  const state = window.__tap = { events: [], long: [], total: 0 };
  const spans = window.__long = [];
  new PerformanceObserver(l => { for (const e of l.getEntries()) { state.long.push(e.duration); spans.push([e.startTime, e.duration]); } }).observe({ type: "longtask", buffered: true });
  Object.defineProperty(HTMLElement.prototype, "meter", { configurable: true,
    get() { return this.__meter; },
    set(m) {
      this.__meter = m;
      for (const kind of ["step", "done", "stage"]) {
        const f = m[kind];
        if (f) m[kind] = (id, ...rest) => { state.events.push([kind, id, Math.round(performance.now())]); return f.call(m, id, ...rest); };
      }
      const f = m.finish;
      if (f) m.finish = () => { state.total = Math.round(performance.now()); return f.call(m); };
    } });
}
async function measureApp() {
  while (!document.querySelector("main[data-ready=true]")) {
    const alert = document.querySelector("main [role=alert]");
    if (alert) throw new Error(alert.textContent);
    await new Promise(r => setTimeout(r, 20));
  }
  const { events, long } = window.__tap, total = window.__tap.total || Math.round(performance.now());
  const trace = window.__collect ? window.__collect(events, 0, total) : null;
  return { total, trace, events, longest: Math.round(Math.max(0, ...long)),
    blocked: Math.round(long.reduce((a, b) => a + b, 0)), report: window.__r5loading ?? null };
}

const args = o.stub ? ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] : ["--enable-gpu"];
const browser = await chromium.launch({ channel: "chrome", args });
async function run(query) {
  const context = await browser.newContext({ viewport: { width, height },
    ...(o.mobile ? { isMobile: true, hasTouch: true, deviceScaleFactor: 1 } : {}) });
  const page = await context.newPage();
  page.on("pageerror", e => console.error("pageerror", e.message));
  page.on("console", m => { if (o.verbose || (m.type() === "error" && !m.text().includes("404"))) console.error(m.type(), m.text().slice(0, 300)); });
  if (o.stub) await page.addInitScript(stub);
  if (o.parity) await page.addInitScript(fingerprint);
  if (o.trace) await page.addInitScript(`window.__collect = ${collectTrace};`);
  const cdp = await context.newCDPSession(page);
  if (o.cpu) await cdp.send("Emulation.setCPUThrottlingRate", { rate: Number(o.cpu) });
  const url = (o.url || origin) + "?" + [o.query, query, o.trace && "trace=1"].filter(Boolean).join("&");
  const measure = o.url ? measureApp : measureViewer;
  if (o.url) await page.addInitScript(tapMeter);
  try {
    if (o.warm) {
      await page.goto(url);
      await page.evaluate(measure, !!o.mobile);
      await page.waitForTimeout(3000);
    }
    await page.goto(url);
    if (!o.url) await page.evaluate(() => import("/components/flagstaff/viewer").then(() => 0));
    if (o.profile) { await cdp.send("Profiler.enable"); await cdp.send("Profiler.start"); }
    const result = await page.evaluate(measure, !!o.mobile);
    if (o.profile) writeFileSync(o.profile, JSON.stringify((await cdp.send("Profiler.stop")).profile));
    return result;
  } finally { await context.close(); }
}

function stages(events) {
  const open = {}, out = {};
  for (const [kind, id, t] of events) {
    if (kind === "step") open[id] ??= t;
    if (kind === "done" && id in open && !(id in out)) out[id] = [open[id], t];
  }
  return out;
}
const median = a => [...a].sort((x, y) => x - y)[(a.length - 1) >> 1];
const sides = ["before", "after"].filter(s => !o.only || o.only === s);
const runs = Object.fromEntries(sides.map(s => [s, []]));
try {
  for (let i = 0; i < Number(o.rounds); i++)
    for (const s of i % 2 ? [...sides].reverse() : sides) {
      const r = await run(o[s]);
      r.stages = stages(r.events);
      runs[s].push(r);
      console.log(s, r.total, "ms, longest task", r.longest, "blocked", r.blocked);
    }
} finally { await browser.close(); server.close(); server.closeAllConnections?.(); }

const summary = {};
for (const s of sides) {
  const list = runs[s], total = median(list.map(r => r.total));
  const typical = list.find(r => r.total === total);
  summary[s] = { totalMs: total, runsMs: list.map(r => r.total), longestTaskMs: median(list.map(r => r.longest)),
    blockedMs: median(list.map(r => r.blocked)), stages: typical.stages, report: typical.report, links: typical.links };
}
const ids = Object.keys(summary[sides[0]].stages);
console.log("stage".padEnd(12) + sides.map(s => s.padStart(10)).join(""));
for (const id of ids) console.log(id.padEnd(12) + sides.map(s =>
  String(median(runs[s].map(r => r.stages[id] ? r.stages[id][1] - r.stages[id][0] : 0))).padStart(10)).join(""));
console.log("total".padEnd(12) + sides.map(s => String(summary[s].totalMs).padStart(10)).join(""));
if (o.parity && runs.before && runs.after) {
  const a = new Set(runs.before[0].prints), b = new Set(runs.after[0].prints);
  const only = (x, y) => [...x].filter(k => !y.has(k));
  // Bush cells outside view are planted ahead on a time budget, so
  // compare only the cells both sides planted.
  const cell = k => k.startsWith("cell ") ? k.split(" ")[1] : null;
  const cells = s => new Set([...s].map(cell).filter(Boolean));
  const ca = cells(a), cb = cells(b), both = k => !cell(k) || (ca.has(cell(k)) && cb.has(cell(k)));
  const missing = only(a, b).filter(both), extra = only(b, a).filter(both);
  summary.parity = { compared: a.size, missing: missing.length, extra: extra.length };
  console.log("parity", summary.parity);
  for (const k of [...missing.slice(0, 15).map(k => "- " + k), ...extra.slice(0, 15).map(k => "+ " + k)]) console.log(k.slice(0, 160));
}
if (o.trace) for (const s of sides) writeFileSync(`${o.trace}-${s}.json`, JSON.stringify(runs[s].find(r => r.total === summary[s].totalMs).trace));
if (o.out) writeFileSync(o.out, JSON.stringify({ options: o, summary }, null, 1));
