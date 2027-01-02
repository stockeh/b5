// Compare the WebAssembly bundle with native inference and time both.
//   node rl/live/parity.mjs CKPT [--bundle=FILE] [--seed=N] [--runs=N]
// Run rl/live/build.py first. The native side uses the full course.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { source } from "../../scripts/flagstaff/test-source.mjs";

const { values, positionals } = parseArgs({ allowPositionals: true, options: {
  bundle: { type: "string", default: fileURLToPath(new URL("../../public/flagstaff/ghosts/live.bin", import.meta.url)) },
  seed: { type: "string", default: "7" }, runs: { type: "string", default: "20" },
} });
if (!positionals[0]) throw new Error("usage: node rl/live/parity.mjs CKPT [--bundle=FILE] [--seed=N] [--runs=N]");
const path = p => fileURLToPath(new URL(p, import.meta.url));
const { liveSim } = await source("live-ghost");

const bundle = readFileSync(values.bundle);
let t0 = performance.now();
const sim = await liveSim(new Response(bundle));
const load = performance.now() - t0;
const c = sim.exports, seed = Number(values.seed);
const { hidden, layers, env } = sim.header;

const native = path("../build/parity"), record = path("../build/parity.bin");
execFileSync(process.env.CC ?? "cc", ["-O2", "-o", native, path("parity.c"), "-lm"], { stdio: "inherit" });
const course = path("../env/flagstaff/course.bin");
sim.reset(seed);
console.log(execFileSync(native, ["--compare", course, path("../build/live-course.bin"), String(sim.get("seg1"))],
  { encoding: "utf8" }).trim());
const nObs = sim.observation.length, nLogits = sim.logits.length, nAct = sim.action.length;
const floats = nObs + nLogits + nAct, size = 4 * floats + 16 + 96;
function runNative(...extra) {
  const result = JSON.parse(execFileSync(native, [course, positionals[0], hidden, layers, seed, record,
    ...Object.entries(env).map(([k, v]) => `${k}=${v}`), ...extra].map(String), { encoding: "utf8" }));
  const raw = readFileSync(record), buf = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length);
  const rows = Array.from({ length: buf.byteLength / size }, (_, i) => {
    const f = new Float32Array(buf, i * size + 96, floats);
    return { obs: f.subarray(0, nObs), logits: f.subarray(nObs, nObs + nLogits), act: f.subarray(nObs + nLogits),
      mask: new Uint8Array(buf, i * size + 96 + 4 * floats, nLogits - 1), after: new Float64Array(buf, i * size, 12) };
  });
  return { result, rows };
}
const { result: ref, rows } = runNative();
const steps = rows.length;
const gap = (a, b) => a.reduce((m, v, i) => Math.max(m, Math.abs(v - b[i])), 0);
const same = (a, b) => a.every((v, i) => v === b[i]);
const dist = r => Math.hypot(sim.get("x") - r.after[1], sim.get("z") - r.after[3]);

// Network alone: native observations in, recurrent state carried along.
sim.reset(seed);
let logitGap = 0, actionMiss = 0;
for (const r of rows) {
  sim.observation.set(r.obs);
  sim.mask.set(r.mask);
  c.live_infer();
  logitGap = Math.max(logitGap, gap(sim.logits, r.logits));
  actionMiss += !same(sim.action, r.act);
}
console.log(`network, native inputs: max logit diff ${logitGap.toExponential(2)}, ${actionMiss}/${steps} actions differ`);

// Environment alone: native actions in. Fixed key sequences drift apart
// whenever libm differs in the last bit, so compare short windows.
function replay(list, from = -1) {
  sim.reset(seed, from);
  const out = { obs: 0, pos: 0, masks: 0 };
  for (const r of list) {
    out.obs = Math.max(out.obs, gap(sim.observation, r.obs));
    out.masks += !same(sim.mask, r.mask);
    sim.action.set(r.act);
    c.live_advance();
    out.pos = Math.max(out.pos, dist(r));
  }
  return out;
}
const show = o => `max obs diff ${o.obs.toExponential(2)}, max position diff ${o.pos.toExponential(2)} m, ${o.masks} masks differ`;
sim.reset(seed);
const seg0 = sim.get("seg0"), seg1 = sim.get("seg1");
const worst = { obs: 0, pos: 0, masks: 0 };
let windows = 0;
for (let s = seg0 + 1; s < seg1 - 20; s += 150, windows++) {
  const o = replay(runNative(`from=${s}`, "steps=60").rows, s);
  worst.obs = Math.max(worst.obs, o.obs); worst.pos = Math.max(worst.pos, o.pos); worst.masks += o.masks;
}
console.log(`environment, native actions, ${windows} windows of 3 s: ${show(worst)}`);
console.log(`environment, native actions, first 10 s: ${show(replay(rows.slice(0, 200)))}`);

// Closed loop, timing each half.
sim.reset(seed);
let infer = 0, advance = 0, physics = 0, ticks = 0, n = 0, split = Infinity;
while (sim.running) {
  const a = performance.now();
  c.live_infer();
  const b = performance.now();
  if (split === Infinity && rows[n] && !same(sim.action, rows[n].act)) split = n * sim.get("dt");
  c.live_advance();
  const d = performance.now();
  infer += b - a; advance += d - b;
  if (++n % 20 === 0) {
    const e = performance.now();
    c.live_bench_physics(240);
    physics += performance.now() - e;
    ticks += 240;
  }
}
console.log(`closed loop: native ${ref.outcome} ${ref.time_s} s, wasm ${sim.outcome} ${sim.get("t").toFixed(2)} s, ` +
  (split === Infinity ? "identical actions" : `first different action at ${split.toFixed(2)} s`));

// Cost per rendered frame at 60 Hz, as liveGhost drives it.
sim.reset(seed);
const frames = [];
for (let t = 1 / 60; sim.running; t += 1 / 60) {
  const a = performance.now();
  while (sim.running && sim.get("t") < t) { sim.step(); sim.pose(); }
  frames.push(performance.now() - a);
}
frames.sort((a, b) => a - b);
const mean = frames.reduce((a, b) => a + b, 0) / frames.length;
const f = (v, d = 4) => v.toFixed(d);
console.log(`ms per inference: wasm ${f(infer / n)}, native ${f(ref.infer_ms)}`);
console.log(`ms per physics tick (1/240 s): wasm ${f(physics / ticks, 5)}, native ${f(ref.physics_ms, 5)}`);
console.log(`ms per env step (12 ticks + observation): wasm ${f(advance / n)}, native ${f(ref.step_ms)}`);
console.log(`ms per 60 Hz frame: mean ${f(mean)}, p99 ${f(frames[Math.floor(.99 * frames.length)])}, max ${f(frames.at(-1))}`);
console.log(`bundle ${bundle.length} bytes (${sim.header.sizes.join(" + ")} unpacked), load ${load.toFixed(0)} ms, ` +
  `wasm memory ${(c.memory.buffer.byteLength / 2 ** 20).toFixed(1)} MiB`);

const times = [], fails = [];
for (let i = 0; i < Number(values.runs); i++) {
  sim.reset(1000 + i);
  while (sim.step());
  if (sim.outcome === "finished") times.push(sim.get("t"));
  else fails.push(`${1000 + i}:${sim.outcome}@${sim.get("s").toFixed(0)}`);
}
times.sort((a, b) => a - b);
if (Number(values.runs)) console.log(`${times.length}/${values.runs} finished, median ${times[times.length >> 1]?.toFixed(2)} s, ` +
  `range ${times[0]?.toFixed(2)}-${times.at(-1)?.toFixed(2)} s ${fails.join(" ")}`);
if (logitGap > 1e-3 || worst.pos > .02 || worst.masks) process.exit(1);
