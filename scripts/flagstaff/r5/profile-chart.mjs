#!/usr/bin/env node
// Renders profile-trace.mjs output as a readable image.
//   node scripts/flagstaff/r5/profile-chart.mjs build/profile/trace.json out.jpg [--view cliff-guardrail] [--gpu gpu.json]
//   node scripts/flagstaff/r5/profile-chart.mjs before.json out.jpg --after after.json
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { launch } from "./profile-harness.mjs";

const { values: o, positionals: [input, output] } = parseArgs({ allowPositionals: true, options: {
  view: { type: "string", default: "cliff-guardrail" }, after: { type: "string" }, gpu: { type: "string" }, title: { type: "string" }, ab: { type: "string" } } });
const before = JSON.parse(readFileSync(input, "utf8"));
const after = o.after ? JSON.parse(readFileSync(o.after, "utf8")) : null;
// --gpu takes optimize-trace.mjs output or { title, note, rows: [[name, ms]] }.
let gpu = o.gpu ? JSON.parse(readFileSync(o.gpu, "utf8")) : null;
if (gpu?.views) {
  const vs = Object.values(gpu.views), sum = {};
  for (const v of vs) {
    for (const g of v.scene || []) sum["Scene: " + g.name] = (sum["Scene: " + g.name] || 0) + g.gpuMs / vs.length;
    for (const p of v.passes || []) if (p.name !== "Main scene") sum[p.name] = (sum[p.name] || 0) + p.gpuMs / vs.length;
  }
  const mean = (k) => (vs.reduce((a, v) => a + v[k], 0) / vs.length).toFixed(1);
  gpu = { title: "GPU time on the Mac", note: `mean of ${vs.length} views; frame ${mean("frameMs")} ms, CPU ${mean("cpuMs")} ms`, rows: Object.entries(sum).sort((a, b) => b[1] - a[1]) };
}

const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]);
const f2 = (x) => x.toFixed(2), f1 = (x) => x.toFixed(1), int = (x) => Math.round(x).toLocaleString("en-US");
const kib = (b) => b >= 1048576 ? (b / 1048576).toFixed(2) + " MiB" : Math.round(b / 1024) + " KiB";

// Operation buckets, in frame order.
const BUCKETS = [
  ["Physics, car, camera", "#8b95a5"], ["Sky and lighting", "#e0b341"], ["Terrain", "#b07a4a"], ["Forest", "#3f9a5c"],
  ["Rocks + contact shadows", "#e0604f"], ["Verge and bushes", "#9ccc4a"], ["Other layers", "#6f8f8a"], ["Car reflections", "#c77ddb"],
  ["Mirrors / road reflection", "#5bc0d8"], ["Scene matrices", "#7d8fd6"], ["Culling + buffer uploads", "#4f7fe0"],
  ["Shadow map", "#6b5bd2"], ["Draw submission", "#3d9df0"], ["Post-processing", "#e58fb0"],
];
const color = Object.fromEntries(BUCKETS);
function bucketOf(path) {
  const p = path.replace(/^frame\/?/, "");
  if (p.includes("shadow map")) return "Shadow map";
  if (p.includes("updateMatrixWorld")) return "Scene matrices";
  if (p.startsWith("film render")) {
    if (p.includes("main scene")) return "Draw submission";
    return "Post-processing";
  }
  if (p.includes("car panorama") || p.includes("car bake")) return "Car reflections";
  if (p.includes("mirrors") || p.includes("road reflection")) return "Mirrors / road reflection";
  if (p.includes("layer lighting")) return "Sky and lighting";
  if (p.includes("layer terrain")) return "Terrain";
  if (p.includes("layer forest")) return "Forest";
  if (p.includes("layer rocks")) return "Rocks + contact shadows";
  if (p.includes("layer verge")) return "Verge and bushes";
  if (p.includes("layer ")) return "Other layers";
  return "Physics, car, camera";
}
const cpuFind = (v, re) => v.cpu.total.filter(([k]) => re.test(k)).reduce((a, [, b]) => Math.max(a, b), 0);
// Self time per bucket, rescaled to the uninstrumented mean.
function buckets(v) {
  const out = Object.fromEntries(BUCKETS.map(([k]) => [k, 0]));
  for (const [k, a] of Object.entries(v.ops)) out[bucketOf(k)] += a.self;
  const k = v.frame.mean / v.ops.frame.ms;
  for (const b in out) out[b] *= k;
  const cull = Math.min(out["Draw submission"], cpuFind(v, /^three:projectObject$/));
  out["Culling + buffer uploads"] += cull; out["Draw submission"] -= cull;
  return out;
}
const moving = (r) => Object.entries(r.views).filter(([k]) => k !== "parked");
const avg = (r, f) => { const vs = moving(r); return vs.reduce((a, [, v]) => a + f(v), 0) / vs.length; };

const GROUP = { car: "#e58fb0", forest: "#3f9a5c", terrain: "#b07a4a", road: "#9aa3b0", verge: "#9ccc4a", rocks: "#e0604f", rails: "#e0b341",
  signs: "#f0d58a", houses: "#c77ddb", boulder: "#5bc0d8", lighting: "#f5f0c0", scene: "#7d8fd6", sunlight: "#fff" };
const pretty = (n) => n.replace(/^layer /, "").replace(/^render /, "").replace("car bake + reflect", "reflections").replace("car-panorama.bake", "panorama")
  .replace("terrain-cache.tile", "terrain cache").replace("clouds-volume.draw", "clouds").replace("car/rear-view", "mirror").replace("updateMatrixWorld", "matrices")
  .replace("film render", "render").replace("ambient-occlusion.render", "AO").replace("airlight.draw", "airlight").replace("finite-guard.render", "mips");

function timeline(v, W, { count = 1, scale } = {}) {
  const frames = v.timeline.spans.filter((s) => s.d === 0);
  const sorted = [...frames].sort((a, b) => a.ms - b.ms);
  let i0 = frames.indexOf(sorted[sorted.length >> 1]);
  i0 = Math.max(0, Math.min(i0, frames.length - count));
  const sel = frames.slice(i0, i0 + count);
  const t0 = sel[0].t, t1 = sel.at(-1).t + sel.at(-1).ms, span = scale || t1 - t0;
  const X = (t) => ((t - t0) / span) * W;
  const rowH = 30;
  const spans = v.timeline.spans.filter((s) => s.t >= t0 && s.t < t1 && s.d > 0);
  const depth = Math.max(...spans.map((s) => s.d));
  let h = `<div class="tl" style="width:${W}px;height:${depth * rowH + 70}px">`;
  for (const s of spans) {
    const w = (s.ms / span) * W;
    if (w < 0.6) continue;
    const c = s.d === 1 ? (s.name === "update" ? "#3a4250" : s.name === "film render" ? "#2f4a6b" : color[bucketOf(s.path)]) : color[bucketOf(s.path)];
    const label = w > 120 ? `${pretty(s.name)} ${f2(s.ms)} ms` : w > 46 ? pretty(s.name) : "";
    h += `<div class="sp" style="left:${X(s.t)}px;top:${(s.d - 1) * rowH}px;width:${Math.max(1, w - 1)}px;background:${c};color:${s.d === 1 && w > 100 ? "#fff" : "#0b0e13"}">${esc(label)}</div>`;
  }
  const y = depth * rowH + 6;
  for (const d of v.timeline.draws) {
    if (d.t < t0 || d.t > t1) continue;
    h += `<div class="dr" style="left:${X(d.t)}px;top:${y}px;width:${Math.max(1.2, (d.ms / span) * W - 0.5)}px;height:${Math.min(36, 8 + d.calls * 0.7)}px;background:${GROUP[d.group] || "#888"}"></div>`;
  }
  h += `<div class="ax" style="top:${y + 40}px;width:${W}px">`;
  const step = span > 30 ? 5 : span > 12 ? 2 : 1;
  for (let t = 0; t <= span; t += step) h += `<span style="left:${(t / span) * W}px">${t} ms</span>`;
  return h + "</div></div>";
}

// Collapse profiler plumbing and recursion for the flame graph.
const order = (n) => /lighting:render|viewer:draw/.test(n.file + ":" + n.name) ? 1 : 0;
function clean(n) {
  const kids = [];
  const add = (k) => {
    const c = clean(k);
    const junk = !k.file && /^(evaluate|\(anon\)|renderer\.|obj\.<computed>|scene\.updateMatrixWorld|P\.)/.test(k.name) || (k.name === "(anon)" && /^(viewer|lighting|car)$/.test(k.file) && k.self < 0.02);
    if (junk || (k.name === n.name && k.file === n.file)) { for (const g of c.kids) merge(g); n = { ...n, self: n.self + c.self }; }
    else merge(c);
  };
  const merge = (c) => {
    const e = kids.find((x) => x.name === c.name && x.file === c.file);
    if (e) { e.ms += c.ms; e.self += c.self; e.kids = clean({ ...e, kids: [...e.kids, ...c.kids] }).kids; } else kids.push(c);
  };
  for (const k of n.kids) add(k);
  return { ...n, kids: kids.sort((a, b) => order(a) - order(b) || b.ms - a.ms) };
}
function flameColor(n) {
  const f = n.file || "", s = f + ":" + n.name;
  if (/ShadowMap|onBeforeShadow/.test(s)) return color["Shadow map"];
  if (/updateMatrixWorld|multiplyMatrices/.test(s)) return color["Scene matrices"];
  if (/projectObject|updateBuffer|intersects/.test(s)) return color["Culling + buffer uploads"];
  if (f.startsWith("three")) return color["Draw submission"];
  if (!f) return /garbage/.test(s) ? "#d0d0d0" : "#a9c7e8";
  if (/profile-shadows/.test(f)) return color["Shadow map"];
  if (/profile-mirrors/.test(f)) return color["Mirrors / road reflection"];
  if (/rocks|forest-shadows|shadow-grid|profile-stamps/.test(f)) return color["Rocks + contact shadows"];
  if (/verge|undergrowth|bush/.test(f)) return color["Verge and bushes"];
  if (/terrain|survey|landform|profile-indices/.test(f)) return color["Terrain"];
  if (/forest|trees|canopy/.test(f)) return color["Forest"];
  if (/car-panorama|car-probe/.test(f)) return color["Car reflections"];
  if (/rear-view|reflection|render-budget/.test(f)) return color["Mirrors / road reflection"];
  if (/sky|atmo|clouds|daylight|night|stars/.test(f) || /lighting:update/.test(s)) return color["Sky and lighting"];
  if (/airlight|occlusion|finite|motion/.test(f)) return color["Post-processing"];
  if (/lighting/.test(f)) return "#5b8fc9";
  return "#8b95a5";
}
function flame(v, W, maxDepth = 13) {
  let root = clean(v.cpu.tree);
  const find = (n, name) => n.name === name ? n : n.kids.map((k) => find(k, name)).find(Boolean);
  root = find(root, "draw") || root;
  const rowH = 24;
  let h = "";
  const walk = (n, x, d) => {
    const w = (n.ms / root.ms) * W;
    if (w < 1.5 || d >= maxDepth) return;
    const nm = (n.file && n.file !== "three" && !/viewer/.test(n.file) ? n.file.replace(/^(bush|r5)\//, "") + "." : "") + n.name.replace("WebGLRenderer.", "");
    const label = w > 150 ? `${nm} ${f2(n.ms)}` : w > 50 ? nm : "";
    h += `<div class="fl" style="left:${x}px;top:${d * rowH}px;width:${Math.max(1, w - 1)}px;background:${flameColor(n)}">${esc(label)}</div>`;
    let cx = x;
    for (const k of n.kids) { walk(k, cx, d + 1); cx += (k.ms / root.ms) * W; }
  };
  walk(root, 0, 0);
  return `<div class="tl" style="width:${W}px;height:${maxDepth * rowH}px">${h}</div>`;
}

const legend = (items) => `<div class="lg">${items.map(([k, c]) => `<span><i style="background:${c}"></i>${esc(k)}</span>`).join("")}</div>`;
function stack(b, max, W) {
  const tot = Object.values(b).reduce((a, c) => a + c, 0);
  return `<div class="bar" style="width:${W}px">${BUCKETS.map(([k, c]) => b[k] > 0.005 ? `<div style="width:${(b[k] / max) * W}px;background:${c}">${(b[k] / max) * W > 44 ? f1(b[k]) : ""}</div>` : "").join("")}<b>${f1(tot)} ms</b></div>`;
}
const card = (n, l, sub = "") => `<div class="card"><div class="n">${n}</div><div class="l">${l}</div>${sub ? `<div class="s">${sub}</div>` : ""}</div>`;
const table = (head, rows) => `<table><tr>${head.map((h, i) => `<th class="${i ? "r" : ""}">${h}</th>`).join("")}</tr>${rows.map((r) => `<tr>${r.map((c, i) => `<td class="${i ? "r" : ""}">${c}</td>`).join("")}</tr>`).join("")}</table>`;
const hbars = (rows, W, c = "#3d9df0", fmt = f2) => {
  const max = Math.max(...rows.map((r) => r[1]));
  return `<div class="hb">${rows.map(([k, v, cc]) => `<div class="hr"><span class="k">${esc(k)}</span><span class="t" style="width:${W}px"><i style="width:${(v / max) * W}px;background:${cc || c}"></i></span><span class="v">${fmt(v)}</span></div>`).join("")}</div>`;
};
const CATS = { draw: "Draw calls", uniform: "Uniform uploads", program: "Program switches", texture: "Texture binds", vao: "Vertex array binds",
  buffer: "Buffer binds", upload: "Buffer/texture uploads", target: "Render target / viewport", state: "Render state", query: "Queries", create: "Create/delete", other: "Other" };

const css = `*{box-sizing:border-box}body{margin:0;background:#11151c;color:#dfe5ee;font:17px/1.35 "DejaVu Sans","Liberation Sans",Arial,sans-serif;width:1800px;padding:36px 44px}
h1{font-size:36px;margin:0 0 6px;color:#fff}h2{font-size:23px;margin:30px 0 10px;color:#fff}h2 small{font-size:16px;color:#8f9bab;font-weight:400;margin-left:10px}
.sub{color:#9aa6b6;font-size:17px}.cards{display:flex;gap:14px;margin:22px 0 6px}.card{flex:1;background:#1b212b;border-radius:10px;padding:14px 18px}
.n{font-size:28px;font-weight:700;color:#fff;white-space:nowrap}.n em{font-style:normal;color:#6fd08c}.l{color:#aab5c4;font-size:16px}.s{color:#7f8b9b;font-size:14px;margin-top:2px}
.tl{position:relative}.sp,.fl{position:absolute;overflow:hidden;white-space:nowrap;text-overflow:clip;border-radius:3px;padding:0 5px;color:#0b0e13;font-weight:600}
.sp{height:28px;line-height:28px;font-size:14px}.fl{height:22px;line-height:22px;font-size:13px;font-weight:500}
.dr{position:absolute}.ax{position:absolute;border-top:1px solid #3a4350;height:22px}.ax span{position:absolute;top:3px;font-size:13px;color:#8f9bab;white-space:nowrap}
.lg{display:flex;flex-wrap:wrap;gap:6px 18px;font-size:15px;color:#b9c3d0;margin:8px 0}.lg i{display:inline-block;width:13px;height:13px;border-radius:3px;margin-right:6px;vertical-align:-1px}
.row{display:flex;align-items:center;height:32px}.row .k{width:190px;font-size:16px;color:#c5ceda}.row .m{margin-left:90px;color:#9aa6b6;font-size:15px;white-space:nowrap}
.bar{display:flex;height:24px;position:relative}.bar div{height:24px;line-height:24px;font-size:13px;color:#0b0e13;text-align:center;overflow:hidden;font-weight:600;border-right:1px solid #11151c}
.bar b{padding-left:10px;line-height:24px;white-space:nowrap;font-size:15px;flex:none}.bar div{flex:none}
.cols{display:flex;gap:44px}.cols>div{flex:1;min-width:0}
table{border-collapse:collapse;width:100%;font-size:15.5px}th{color:#8f9bab;font-weight:500;text-align:left;padding:4px 8px;border-bottom:1px solid #333c49}td{padding:4px 8px;border-bottom:1px solid #222a35;white-space:nowrap}.r{text-align:right;font-variant-numeric:tabular-nums}
.hb .hr{display:flex;align-items:center;height:25px;font-size:15px}.hb .k{width:290px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;color:#c5ceda}.hb .t{display:block;height:15px}.hb .t i{display:block;height:15px;border-radius:2px}.hb .v{margin-left:10px;white-space:nowrap;font-variant-numeric:tabular-nums}
.g{color:#6fd08c}.bad{color:#f08070}.note{color:#8f9bab;font-size:15px;margin-top:24px}.tag{width:70px;color:#8f9bab;font-size:14px}`;

const W = 1712;
function overview(r) {
  const v = r.views[o.view] || Object.values(r.views)[0];
  const max = Math.max(...Object.values(r.views).map((x) => x.frame.mean));
  let h = `<h1>${esc(o.title || "Flagstaff Road: where a frame's CPU time goes")}</h1>
  <div class="sub">Driving at 14 m/s, 60 fps steps, ${r.size.join("×")}. ${esc(r.mode)}. ${esc(r.cpu || "")}. Averages cover ${moving(r).length} moving views.</div>
  <div class="cards">${card(f1(avg(r, (x) => x.frame.mean)) + " ms", "CPU per frame", "worst view " + f1(Math.max(...moving(r).map(([, x]) => x.frame.mean))) + " ms")}
  ${card(int(avg(r, (x) => x.gl.draw)), "draw calls per frame")}${card(int(avg(r, (x) => x.glTotal)), "WebGL calls per frame", f1(avg(r, (x) => x.glTotal / x.gl.draw)) + " per draw")}
  ${card(kib(avg(r, (x) => x.bytes.buffer + x.bytes.texture)), "uploaded per frame", kib(avg(r, (x) => x.bytes.buffer)) + " buffers, " + kib(avg(r, (x) => x.bytes.texture)) + " textures")}
  ${v.heap ? card(kib(avg(r, (x) => x.heap.bytes)), "JS allocated per frame") : ""}</div>`;
  h += `<h2>One frame, operation by operation<small>${esc(o.view)}, a typical frame. Lower lane: each draw, height = WebGL calls it issued</small></h2>${timeline(v, W)}
  ${legend(Object.entries(GROUP).filter(([k]) => !["scene", "sunlight", "lighting"].includes(k)))}`;
  h += `<h2>CPU flame graph<small>${esc(o.view)}, sampled over ${v.series.length} frames, ms per frame</small></h2>${flame(v, W)}`;
  h += `<h2>CPU cost by view</h2>${legend(BUCKETS)}`;
  for (const [k, x] of Object.entries(r.views)) h += `<div class="row"><span class="k">${esc(k)}</span>${stack(buckets(x), max, 1000)}<span class="m">${int(x.gl.draw)} draws · ${int(x.glTotal)} GL calls · ${kib(x.bytes.buffer + x.bytes.texture)} up · p95 ${f1(x.frame.p95)} ms</span></div>`;

  // Aggregate over views.
  const agg = (pick) => { const m = {}; for (const [, x] of moving(r)) for (const [k, val] of pick(x)) m[k] = (m[k] || 0) + val / moving(r).length; return Object.entries(m).sort((a, b) => b[1] - a[1]); };
  const hot = agg((x) => x.cpu.lines.map(([k, ms]) => [k.replace(/:(\d+)$/, (_, l) => l === "0" ? "" : ":" + l), ms])).filter(([k]) => !/computed|renderer\.|evaluate/.test(k)).slice(0, 16);
  const grp = {};
  for (const [, x] of moving(r)) for (const g of x.groups) {
    const key = g.group === "scene" ? "offscreen passes" : g.group;
    const a = (grp[key] ||= { d: 0, s: 0, c: 0, u: 0, ms: 0, p: 0 });
    const n = moving(r).length;
    if (g.pass === "shadow") a.s += g.draws / n; else a.d += g.draws / n;
    a.c += g.calls / n; a.u += g.uniforms / n; a.ms += g.ms / n; if (g.pass === "main scene") a.p = Math.max(a.p, g.programs);
  }
  h += `<div class="cols"><div><h2>Hottest functions<small>self ms per frame</small></h2>${hbars(hot.map(([k, ms]) => { const [file, name] = k.includes(":") ? k.split(":") : ["", k]; return [k, ms, flameColor({ file, name })]; }), 380, 0, (x) => f2(x) + " ms")}</div>
  <div><h2>Draw submission by layer<small>mean per frame</small></h2>${table(["Layer", "Draws", "Shadow draws", "GL calls", "Uniforms", "Programs", "ms"],
    Object.entries(grp).sort((a, b) => b[1].ms - a[1].ms).map(([k, a]) => [`<span style="color:${GROUP[k] || "#aab"}">■</span> ${k}`, int(a.d), int(a.s), int(a.c), int(a.u), a.p || "–", f2(a.ms)]))}</div></div>`;
  const passes = {};
  for (const [k, a] of Object.entries(v.ops)) {
    const nm = k.split("/").at(-1);
    if (!nm.startsWith("render ") && nm !== "shadow map") continue;
    const p = (passes[nm] ||= { n: 0, d: 0, c: 0, ms: 0, rt: a.rt || "depth" });
    const sh = v.ops[k + "/shadow map"];
    p.n += a.n; p.d += (a.gl.draw || 0) - (sh?.gl.draw || 0); p.ms += a.ms - (sh?.ms || 0);
    p.c += Object.values(a.gl).reduce((x, y) => x + y, 0) - (sh ? Object.values(sh.gl).reduce((x, y) => x + y, 0) : 0);
  }
  const ups = agg((x) => [...Object.entries(x.attrBytes).map(([k, b]) => [k.replace("terrain:Flagstaff terrain · ", "terrain "), b]),
    ...Object.entries(x.uploads).filter(([k]) => k.startsWith("tex")).map(([k, b]) => [/road:|terrain:/.test(k) ? "contact shadow map (texture)" : k.replace(/^tex\w+ /, "texture "), b])]).slice(0, 9);
  h += `<div class="cols"><div><h2>WebGL calls per frame</h2>${hbars(agg((x) => Object.entries(x.gl)).filter(([, c]) => c >= 1).map(([k, c]) => [CATS[k], c]), 380, "#3d9df0", int)}
  <h2>Largest uploads per frame</h2>${hbars(ups, 380, "#e0b341", kib)}</div>
  <div><h2>Render passes<small>${esc(o.view)}</small></h2>${table(["Pass", "Target", "Per frame", "Draws", "GL calls"], Object.entries(passes).sort((a, b) => b[1].c - a[1].c).map(([k, p]) => [esc(pretty(k)), p.rt, f1(p.n), f1(p.d), int(p.c)]))}
  ${v.heap ? `<h2>Allocations per frame</h2>${hbars(agg((x) => x.heap.files.map(([k, b]) => [k === "lighting" ? "three.js submission" : k, b])).filter(([k]) => k !== "?").slice(0, 7), 380, "#c77ddb", kib)}` : ""}</div></div>`;
  if (gpu?.rows?.length) h += `<h2>${esc(gpu.title || "GPU time")}<small>${esc(gpu.note || "")}</small></h2>${hbars(gpu.rows.slice(0, 16), 900, "#e58fb0", (x) => f2(x) + " ms")}`;
  if (r.startup) {
    const st = {}; for (const [k, id, t] of r.startup.steps) { if (k === "step") (st[id] ||= { t }); else if (k === "done" && st[id]) st[id].e = t; }
    const rows = Object.entries(st).filter(([, s]) => s.e).map(([k, s]) => [k, s.t, s.e - s.t]);
    const tot = r.loadMs, lane = {};
    let g = "";
    const lanes = [];
    for (const [k, t, ms] of rows) { let l = lanes.findIndex((e) => e <= t + 5); if (l < 0) l = lanes.length; lanes[l] = t + ms; lane[k] = l;
      const w = (ms / tot) * W; g += `<div class="sp" style="left:${(t / tot) * W}px;top:${l * 30}px;width:${Math.max(2, w - 1)}px;background:hsl(${(t / tot) * 260},55%,62%)">${w > 110 ? `${k} ${f1(ms / 1000)} s` : w > 40 ? k : ""}</div>`; }
    h += `<h2>Startup on the main thread<small>${f1(tot / 1000)} s on this machine, before the loading workstream's workers</small></h2><div class="tl" style="height:${lanes.length * 30}px">${g}</div>`;
    const picks = r.startup.cpu.total.filter(([k]) => /:(bushes|projectCanopy|assemble|surveySnow|settle|road|carLod|reliefMap|bakeForms|prime|bakeCanopy|warmDrive|canopyPine|getProgram|signs|outcrops|surveyForest|lighting|rails|breakaway|crumple|glassRuntime|carMerge|batch)$/.test(k));
    h += `<div style="height:14px"></div>` + hbars(picks.slice(0, 14).map(([k, ms]) => { const [file, name] = k.split(":"); return [k, ms, flameColor({ file, name })]; }), 900, 0, (x) => int(x) + " ms");
  }
  return h + `<div class="note">Base ${esc((r.base || "").slice(0, 7))}. Times are from a cloud CPU and run higher than on the M3 Max; shares and call counts carry over.</div>`;
}

const ab = o.ab ? JSON.parse(readFileSync(o.ab, "utf8")) : null;
function compare(a, b) {
  const ids = Object.keys(a.views).filter((k) => b.views[k]);
  const sub = (r) => ({ ...r, views: Object.fromEntries(ids.map((k) => [k, r.views[k]])) });
  const A = sub(a), B = sub(b);
  const delta = (x, y) => { const d = (100 * (y - x)) / x; return `<span class="${d <= 0.5 ? "g" : "bad"}">${d > 0 ? "+" : "−"}${Math.abs(d).toFixed(0)}%</span>`; };
  const c = (l, f, fmt) => { const x = avg(A, f), y = avg(B, f); return card(`${fmt(x)} → <em>${fmt(y)}</em>`, l, delta(x, y)); };
  let h = `<h1>${esc(o.title || "Flagstaff Road: CPU cost before and after fusion")}</h1>
  <div class="sub">Same drives, ${a.size.join("×")}. ${esc(a.mode)}. Averages cover ${moving(A).length} moving views, measured in two separate runs.${ab ? ` Interleaved over ${Object.keys(ab.views).length} views: <b>${f2(ab.mean.beforeMs)} → ${f2(ab.mean.afterMs)} ms (${delta(1, ab.mean.ratio)})</b>.` : ""}</div>
  <div class="cards">${c("CPU ms per frame", (x) => x.frame.mean, f1)}${c("p95 ms", (x) => x.frame.p95, f1)}${c("Draw calls", (x) => x.gl.draw, int)}${c("WebGL calls", (x) => x.glTotal, int)}${c("Triangles (k)", (x) => x.triangles / 1000, int)}</div>
  <div class="cards">${c("Program switches", (x) => x.gl.program, int)}${c("Uniform uploads", (x) => x.gl.uniform, int)}${c("Uploaded per frame", (x) => x.bytes.buffer + x.bytes.texture, kib)}${Object.values(A.views)[0].heap && Object.values(B.views)[0].heap ? c("JS allocated per frame", (x) => x.heap.bytes, kib) : ""}</div>`;
  const va = A.views[o.view] || A.views[ids[0]], vb = B.views[o.view] || B.views[ids[0]];
  const med = (v) => { const f = v.timeline.spans.filter((s) => s.d === 0).map((s) => s.ms).sort((x, y) => x - y); return f[f.length >> 1]; };
  const scale = Math.max(med(va), med(vb));
  h += `<h2>Before: one frame<small>${esc(o.view)}, instrumented, same time scale in both</small></h2>${timeline(va, W, { scale })}<h2>After: one frame<small>single frames vary; see the averages below</small></h2>${timeline(vb, W, { scale })}`;
  const max = Math.max(...ids.flatMap((k) => [A.views[k].frame.mean, B.views[k].frame.mean]));
  h += `<h2>CPU cost by view</h2>${legend(BUCKETS)}`;
  for (const k of ids) {
    const x = A.views[k], y = B.views[k];
    h += `<div class="row" style="margin-top:8px"><span class="k">${esc(k)}</span><span class="tag">before</span>${stack(buckets(x), max, 1000)}<span class="m">${int(x.gl.draw)} draws · ${int(x.glTotal)} GL · ${int(x.triangles / 1000)}k tris</span></div>
    <div class="row"><span class="k">${delta(x.frame.mean, y.frame.mean)}</span><span class="tag">after</span>${stack(buckets(y), max, 1000)}<span class="m">${int(y.gl.draw)} draws · ${int(y.glTotal)} GL · ${int(y.triangles / 1000)}k tris</span></div>`;
  }
  const ba = BUCKETS.map(([k]) => [k, avg(A, (x) => buckets(x)[k]), avg(B, (x) => buckets(x)[k])]).filter((r) => r[1] > 0.02 || r[2] > 0.02);
  h += `<div class="cols"><div><h2>By operation<small>mean ms per frame</small></h2>${table(["Operation", "Before", "After", "Change"], ba.map(([k, x, y]) => [`<span style="color:${color[k]}">■</span> ${k}`, f2(x), f2(y), (y - x > 0 ? "+" : "−") + f2(Math.abs(y - x))]))}</div>
  <div><h2>WebGL calls per frame</h2>${table(["Kind", "Before", "After", "Change"], Object.keys(CATS).map((k) => [CATS[k], avg(A, (x) => x.gl[k] || 0), avg(B, (x) => x.gl[k] || 0)]).filter((r) => r[1] >= 1).map(([k, x, y]) => [k, int(x), int(y), delta(x, y)]))}</div></div>`;
  h += `<h2>Flame graph after</h2>${flame(vb, W, 11)}`;
  if (gpu?.rows?.length) h += `<h2>${esc(gpu.title || "GPU time")}<small>${esc(gpu.note || "")}</small></h2>${hbars(gpu.rows.slice(0, 16), 900, "#e58fb0", (x) => f2(x) + " ms")}`;
  return h + `<div class="note">Base ${esc((a.base || "").slice(0, 7))}. Before is ?profile=0. Times are from a cloud CPU and run higher than on the M3 Max.</div>`;
}

const browser = await launch({ software: false });
const page = await browser.newPage({ viewport: { width: 1800, height: 1000 } });
await page.setContent(`<!doctype html><meta charset=utf-8><style>${css}</style><body>${after ? compare(before, after) : overview(before)}</body>`);
await page.screenshot({ path: output, fullPage: true, type: output.endsWith(".png") ? "png" : "jpeg", ...(output.endsWith(".png") ? {} : { quality: 90 }) });
await browser.close();
console.log(output);
