#!/usr/bin/env node
// Per-pass GPU and CPU frame trace of the Flagstaff viewer.
// Serves this checkout to an isolated page; no dev server is needed.
//
//   node scripts/flagstaff/r5/optimize-trace.mjs --out DIR [--query ssaa=1.5]
//     [--views cliff,forest,meadow,cockpit] [--size 1600x900] [--frames 90]
//     [--rounds 4] [--startup] [--label before] [--only-frame] [--quick]
//     [--clock]
//
// --clock runs the game clock at its usual 2x rate. Cloud bakes then come
// in bursts, so their rate is counted over 600 frames.
//
// Writes DIR/<label>.json (summary), DIR/<label>-<view>.trace.json
// (Chrome trace events for Perfetto or chrome://tracing) and a thumbnail.
//
// GPU cost per pass is the marginal wall time of replaying that pass
// several extra times inside a live frame. Apple GPUs overlap passes, so
// timer queries around single passes overstate them; those are kept as
// queryMs for reference. Repeated full-screen draws into one target are
// dropped by the driver unless something reads each result, so every
// replay of a post pass is followed by a one-pixel read of its output,
// whose own cost is subtracted.
//
// Scene groups are replayed alone (aloneMs) and, for the larger ones,
// left out (savedMs). gpuMs is the mean of the two, scaled so the groups
// add up to the pass.
import { createServer } from "node:http";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { chromium } from "playwright-core";
import ts from "typescript";

const { values: o } = parseArgs({ options: {
  out: { type: "string", default: "build/flagstaff/trace" }, label: { type: "string", default: "before" },
  query: { type: "string", default: "ssaa=1.5" }, views: { type: "string", default: "cliff,forest,meadow,cockpit" },
  size: { type: "string", default: "1600x900" }, frames: { type: "string", default: "90" },
  rounds: { type: "string", default: "4" }, startup: { type: "boolean" }, "only-frame": { type: "boolean" }, quick: { type: "boolean" }, clock: { type: "boolean" },
  repo: { type: "string" },
} });
const repo = path.resolve(o.repo || process.cwd());
const [width, height] = o.size.split("x").map(Number);
const VIEWS = {
  cliff: { title: "Cliff cut, midday", m: 640, minutes: 780, camera: "chase" },
  forest: { title: "Pine forest, afternoon", m: 6260, minutes: 1007, camera: "chase" },
  meadow: { title: "Open meadow, afternoon", m: 11250, minutes: 1007, camera: "chase" },
  cockpit: { title: "Cockpit with mirrors", m: 6260, minutes: 1007, camera: "driver" },
  snow: { title: "Aspens and snow", m: 8160, minutes: 1007, camera: "chase" },
  night: { title: "Night, headlamps", m: 6260, minutes: 1260, camera: "chase", headlights: true },
};
const ids = o.views.split(",").filter(Boolean);
for (const id of ids) if (!VIEWS[id]) throw new Error("Unknown view " + id);

// ---------- server ----------
const types = { ".webp": "image/webp", ".jpg": "image/jpeg", ".png": "image/png", ".json": "application/json",
  ".glb": "model/gltf-binary", ".js": "text/javascript", ".mjs": "text/javascript", ".wasm": "application/wasm", ".mp3": "audio/mpeg" };
const isFile = f => { try { return statSync(f).isFile(); } catch { return false; } };
const html = `<!doctype html><meta charset=utf-8><style>html,body{margin:0;overflow:hidden;background:#000}#f,canvas{display:block;width:${width}px;height:${height}px}</style>
<script>window.process={env:{NODE_ENV:"production"}};</script><div id=f><canvas></canvas></div>`;
const absolute = out => out.replace(/(from\s*|import\s*\(?\s*)(["'])(three\/addons\/|three\/examples\/jsm\/|three|@\/)/g, (_, a, q, s) =>
  a + q + (s === "three" ? "/node_modules/three/build/three.module.js" : s === "@/" ? "/" : "/node_modules/three/examples/jsm/"));
function swap(src, a, b) { if (!src.includes(a)) throw new Error("trace anchor missing: " + a); return src.replace(a, () => b); }
function hookViewer(src) {
  src = swap(src, "for (const layer of layers) layer.update?.(station, rear, dt === 0);",
    "for (const layer of layers) { if ((window as any).__trace) (window as any).__trace.layer(layer, () => layer.update?.(station, rear, dt === 0)); else layer.update?.(station, rear, dt === 0); }");
  src = swap(src, "const lead = layers.length;", `const lead = layers.length;
    const __names = new Map<any, string>();`);
  src = swap(src, "layers.unshift(await prepareSunlight(", `["sky", "terrain", "forest", "rocks", "signs", "rails", "houses", "town", "verge", "road", "car panorama + reflection"]
      .forEach((n, i) => __names.set(layers[lead + i], n));
    layers.unshift(await prepareSunlight(`);
  src = swap(src, "foliageShadows(scene);", '__names.set(layers[0], "sunlight"); foliageShadows(scene);');
  src = swap(src, "return { canvas, drive, audio,", `(window as any).__view = { world, car, frame, sun, view, audio, particles, roadway, names: __names };
    return { canvas, drive, audio,`);
  return src;
}
const cache = new Map();
function transpile(file) {
  if (!cache.has(file)) {
    let src = readFileSync(file, "utf8").replace(/(import\s+[\w*{}\s,]+\s+from\s+["'][^"']+\.json["'])\s+(?:with|assert)\s*\{[^}]*\}/g, "$1");
    if (file.endsWith("components/flagstaff/viewer.ts")) src = hookViewer(src);
    cache.set(file, absolute(ts.transpileModule(src, { fileName: file, compilerOptions: {
      target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, isolatedModules: true } }).outputText));
  }
  return cache.get(file);
}
const server = createServer((rq, rs) => {
  try {
    const name = decodeURIComponent(new URL(rq.url, "http://x").pathname).slice(1);
    const send = (body, type, code = 200) => {
      rs.writeHead(code, { "content-type": type, "cache-control": "no-store",
        "cross-origin-opener-policy": "same-origin", "cross-origin-embedder-policy": "require-corp" });
      rs.end(body);
    };
    const js = b => send(b, "text/javascript");
    if (!name) return send(html, "text/html");
    if (name === "favicon.ico") return send("", "text/plain", 204);
    const file = path.join(repo, name), pub = path.join(repo, "public", name);
    if (!file.startsWith(repo + path.sep)) return send("", "text/plain", 403);
    if (isFile(pub)) return send(readFileSync(pub), types[path.extname(pub)] || "application/octet-stream");
    if (name.endsWith(".json") && isFile(file)) return js("export default " + readFileSync(file, "utf8"));
    if (name.endsWith("three.core.js")) return js(swap(readFileSync(file, "utf8"), "\tadd( object ) {",
      "\tadd( object ) {\n\t\tif (object && !object.__src && globalThis.__origin) object.__src = globalThis.__origin();"));
    if (name.endsWith("three.module.js")) {
      let t = readFileSync(file, "utf8");
      t = swap(t, "this.render = function ( scene, camera ) {", "this.render = function ( scene, camera ) { const h = globalThis.__inner; if (h) return h(this, __render, scene, camera); return __render.call(this, scene, camera); };\nfunction __render( scene, camera ) {");
      t = swap(t, "renderScene( currentRenderList, scene, camera );\n", "renderScene( currentRenderList, scene, camera );\nif (globalThis.__after) globalThis.__after(currentRenderList, (l) => renderScene(l, scene, camera), scene, camera, _currentRenderTarget);\n");
      t = swap(t, "textures.updateRenderTargetMipmap( _currentRenderTarget );", "if (!globalThis.__mip || !globalThis.__mip(() => textures.updateRenderTargetMipmap( _currentRenderTarget ), _currentRenderTarget)) textures.updateRenderTargetMipmap( _currentRenderTarget );");
      t = t.replaceAll("const geometry = objects.update( object );", "if (globalThis.__obj) globalThis.__obj(object); const geometry = objects.update( object ); if (globalThis.__obj) globalThis.__obj(null);");
      return js(t);
    }
    if (name.includes("/examples/jsm/") && isFile(file)) return js(absolute(readFileSync(file, "utf8")));
    if (name.endsWith(".ts") && isFile(file)) return js(transpile(file));
    if (isFile(file)) return send(readFileSync(file), types[path.extname(file)] || "application/octet-stream");
    if (isFile(file + ".ts")) return js(transpile(file + ".ts"));
    send("not found", "text/plain", 404);
  } catch (e) { console.error(e); rs.writeHead(500); rs.end(String(e)); }
});

// ---------- in page: WebGL counters ----------
function instrument({ startup }) {
  let seed = 0x2f6e2b1;
  Math.random = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  Error.stackTraceLimit = 30;
  const origin = () => {
    const st = new Error().stack;
    let m = null;
    for (const x of st.matchAll(/\/components\/flagstaff\/([\w/-]+?)(?:\.ts)?:\d+/g)) { m ||= x; if (!/^(display-filter|render-budget|r5\/optimize-frame)$/.test(x[1])) { m = x; break; } }
    if (m) return m[1];
    return /\/cars\//.test(st) ? "car-model" : "?";
  };
  window.__origin = origin;
  const P = WebGL2RenderingContext.prototype;
  const zero = () => ({ draws: 0, empty: 0, tris: 0, programs: 0, uniforms: 0, textures: 0, vaos: 0, targets: 0,
    bufUploads: 0, bufBytes: 0, texUploads: 0, texBytes: 0, uploadMs: 0, copies: 0, copyTexels: 0, mips: 0, clears: 0, blits: 0 });
  const G = window.__gl = { zero, c: zero(), on: false, boot: startup ? { cats: {}, events: [], t0: performance.now() } : null };

  const bootCats = {
    "shader compile/link": ["compileShader", "linkProgram", "shaderSource"],
    "shader wait/reflect": ["getProgramParameter", "getShaderParameter", "getProgramInfoLog", "getShaderInfoLog", "getActiveUniform", "getUniformLocation", "getActiveAttrib", "getAttribLocation"],
    "texture upload": ["texImage2D", "texSubImage2D", "texImage3D", "texSubImage3D", "compressedTexImage2D", "compressedTexSubImage2D", "compressedTexImage3D", "compressedTexSubImage3D"],
    "texture alloc": ["texStorage2D", "texStorage3D", "renderbufferStorage", "renderbufferStorageMultisample", "createTexture"],
    "mip generation": ["generateMipmap"],
    "buffer upload": ["bufferData", "bufferSubData", "createBuffer"],
    "readback/sync": ["readPixels", "getBufferSubData", "finish", "clientWaitSync", "getParameter", "checkFramebufferStatus"],
    "copies/blits": ["copyTexSubImage2D", "copyTexSubImage3D", "blitFramebuffer", "copyTexImage2D"],
    "draws": ["drawElements", "drawArrays", "drawElementsInstanced", "drawArraysInstanced", "drawRangeElements", "clear"],
  };
  const bytesOf = (k, a) => {
    if (k === "bufferData") return typeof a[1] === "number" ? a[1] : a[4] ? a[4] * a[1].BYTES_PER_ELEMENT : a[1]?.byteLength || 0;
    if (k === "bufferSubData") return (a[4] || a[2].length - (a[3] || 0)) * (a[2].BYTES_PER_ELEMENT || 1);
    if (k.startsWith("compressed")) { const d = a.find(x => ArrayBuffer.isView(x)); return d ? d.byteLength : 0; }
    const three = k.endsWith("3D"), sub = k.includes("Sub");
    let w, h, d = 1, fmt, ty;
    if (three) { [w, h, d] = sub ? [a[5], a[6], a[7]] : [a[3], a[4], a[5]]; [fmt, ty] = sub ? [a[8], a[9]] : [a[7], a[8]]; }
    else if (sub) { if (a.length >= 9) [w, h, fmt, ty] = [a[4], a[5], a[6], a[7]]; else { const s = a[6]; w = s.width; h = s.height; [fmt, ty] = [a[4], a[5]]; } }
    else if (a.length >= 9) [w, h, fmt, ty] = [a[3], a[4], a[6], a[7]];
    else { const s = a[5]; w = s?.width; h = s?.height; [fmt, ty] = [a[3], a[4]]; }
    const ch = fmt === 0x1903 || fmt === 0x8d94 || fmt === 0x1909 || fmt === 0x1906 ? 1 : fmt === 0x8227 || fmt === 0x8228 ? 2 : fmt === 0x1907 ? 3 : 4;
    const b = ty === 0x1406 || ty === 0x1405 ? 4 : ty === 0x140b || ty === 0x1403 ? 2 : 1;
    return (w || 0) * (h || 0) * d * ch * b;
  };
  const wrap = (k, f) => { const orig = P[k]; if (orig) P[k] = function (...a) { return f(orig, this, a); }; };
  if (startup) {
    const B = G.boot;
    for (const [cat, keys] of Object.entries(bootCats)) for (const k of keys) {
      const orig = P[k]; if (!orig) continue;
      P[k] = function (...a) {
        if (!G.boot) return orig.apply(this, a);
        const t = performance.now();
        const r = orig.apply(this, a);
        const dt = performance.now() - t;
        const c = B.cats[cat] ||= { ms: 0, n: 0, bytes: 0, calls: {}, by: {} };
        c.ms += dt; c.n++;
        const e = c.calls[k] ||= { ms: 0, n: 0, bytes: 0 };
        e.ms += dt; e.n++;
        let bytes = 0;
        if (cat.endsWith("upload")) { bytes = bytesOf(k, a); c.bytes += bytes; e.bytes += bytes; }
        if (cat !== "draws" && cat !== "buffer upload" || dt > .5 || bytes > 2e5 || (cat === "buffer upload" && c.n % 16 === 0)) {
          const w = cat === "buffer upload" && !(dt > .5 || bytes > 2e5) ? 16 : 1;
          const src = origin(); const s = c.by[src] ||= { ms: 0, n: 0, bytes: 0 };
          s.ms += dt * w; s.n += w; s.bytes += bytes * w;
        }
        if (dt > 1) B.events.push({ cat, k, t: t - B.t0, dt, src: origin() });
        const slot = Math.floor((t - B.t0) / 50); (B.slots ||= {})[slot] ||= {}; B.slots[slot][cat] = (B.slots[slot][cat] || 0) + dt;
        return r;
      };
    }
  }
  const count = (k, f) => wrap(k, (orig, self, a) => { if (G.on) f(G.c, a); return orig.apply(self, a); });
  const timed = (k, f) => wrap(k, (orig, self, a) => {
    if (!G.on) return orig.apply(self, a);
    const n = f(G.c, a); const t = performance.now(); const r = orig.apply(self, a); const dt = performance.now() - t;
    G.c.uploadMs += dt; G.onUpload?.(k, n, dt, a); return r;
  });
  const draw = (c, n) => { if (n > 0) { c.draws++; c.tris += n / 3; } else c.empty++; };
  count("drawElements", (c, a) => draw(c, a[1])); count("drawArrays", (c, a) => draw(c, a[2]));
  count("drawElementsInstanced", (c, a) => draw(c, a[1] * a[4])); count("drawArraysInstanced", (c, a) => draw(c, a[2] * a[3]));
  count("useProgram", c => c.programs++); count("bindTexture", c => c.textures++); count("bindVertexArray", c => c.vaos++);
  count("bindFramebuffer", c => c.targets++); count("generateMipmap", c => c.mips++); count("clear", c => c.clears++);
  count("blitFramebuffer", (c, a) => { c.blits++; if (a[8] === 0x4000 && G.onCopy) G.onCopy(Math.abs(a[2] - a[0]) * Math.abs(a[3] - a[1])); });
  count("copyTexSubImage3D", (c, a) => { c.copies++; c.copyTexels += a[7] * a[8]; });
  count("copyTexSubImage2D", (c, a) => { c.copies++; c.copyTexels += a[6] * a[7]; });
  for (const k of Object.getOwnPropertyNames(P)) if (k.startsWith("uniform")) count(k, c => c.uniforms++);
  for (const k of ["bufferSubData", "bufferData"]) timed(k, (c, a) => { const n = bytesOf(k, a); c.bufUploads++; c.bufBytes += n; return n; });
  for (const k of ["texSubImage2D", "texImage2D", "texSubImage3D", "texImage3D"]) timed(k, (c, a) => { const n = bytesOf(k, a); c.texUploads++; c.texBytes += n; return n; });
}

// ---------- in page: boot ----------
async function boot({ minutes }) {
  const load = p => import("/components/flagstaff/" + p);
  const { createViewer } = await load("viewer");
  const { chassis } = await load("dynamics");
  const stages = {}, t0 = performance.now();
  if (window.__gl.boot) window.__gl.boot.t0 = t0;
  const meter = { mobile: false, bytes() {}, omit() {}, stop() {}, plan() {}, work() {}, finish() {}, stage() {},
    step(id) { (stages[id] ||= {}).start = performance.now() - t0; }, done(id) { (stages[id] ||= {}).end = performance.now() - t0; } };
  const viewer = await createViewer(document.querySelector("canvas"), new AbortController().signal, meter, { fov: 60, driverFov: 48, minutes });
  const loadMs = performance.now() - t0;
  window.__gl.booted = window.__gl.boot; window.__gl.boot = null;
  window.__origin = null;
  const V = window.__view; V.viewer = viewer; V.wheelbase = chassis.wheelbase;
  const gl = V.world.renderer.getContext(), ext = gl.getExtension("WEBGL_debug_renderer_info");
  return { loadMs, stages, renderer: ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
    supersample: viewer.canvas.dataset.supersample || "1", isolated: crossOriginIsolated, programs: V.world.renderer.info.programs.length };
}

// ---------- in page: one view ----------
async function trace({ view, frames, rounds, onlyFrame, removal, running }) {
  const V = window.__view, G = window.__gl, { viewer, world, car, frame } = V;
  const { renderer, scene, camera } = world;
  const gl = renderer.getContext(), ext = gl.getExtension("EXT_disjoint_timer_query_webgl2");
  const now = () => performance.now();
  const px = new Uint8Array(4);
  const sync = () => { const prev = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING); gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); gl.bindFramebuffer(gl.READ_FRAMEBUFFER, prev); };
  // Reading the canvas does not wait for offscreen work on ANGLE/Metal,
  // so a replay is fenced by reading back the target it wrote.
  const fpx = new Float32Array(4);
  let fenceTarget = null;
  const T = await import("/node_modules/three/build/three.module.js");
  const probeRT = new T.WebGLRenderTarget(1, 1, { depthBuffer: false });
  const probeMat = new T.ShaderMaterial({ uniforms: { a: { value: null }, l: { value: 0 } }, depthTest: false, depthWrite: false,
    vertexShader: "void main(){ gl_Position = vec4(position.xy,0.,1.); }",
    fragmentShader: "uniform highp sampler2DArray a; uniform float l; void main(){ gl_FragColor = texture(a, vec3(.5,.5,l)); }" });
  const probe = new T.Mesh(new T.PlaneGeometry(2, 2), probeMat); probe.frustumCulled = false;
  const readMat = new T.ShaderMaterial({ uniforms: { a: { value: null } }, depthTest: false, depthWrite: false,
    vertexShader: "void main(){ gl_Position = vec4(position.xy,0.,1.); }",
    fragmentShader: "uniform highp sampler2D a; void main(){ gl_FragColor = textureLod(a, vec2(.5,.3), 0.); }" });
  const reader = new T.Mesh(probe.geometry, readMat); reader.frustumCulled = false;
  let standIn = null;
  let inner = null, probeOn = false;
  let inside = null;
  const fence = () => {
    if (inside) {
      const pr = renderer.properties.get(inside), ms = pr.__webglMultisampledFramebuffer;
      if (ms) {
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, ms); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, pr.__webglFramebuffer);
        gl.blitFramebuffer(0, 0, 1, 1, 0, 0, 1, 1, gl.COLOR_BUFFER_BIT, gl.NEAREST);
      }
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, pr.__webglFramebuffer);
      const fl = inside.texture.type === 1016 || inside.texture.type === 1015;
      gl.readPixels(0, 0, 1, 1, gl.RGBA, fl ? gl.FLOAT : gl.UNSIGNED_BYTE, fl ? fpx : px);
      gl.bindFramebuffer(gl.FRAMEBUFFER, ms || pr.__webglFramebuffer);
      return;
    }
    if (probeOn) {
      const prev = renderer.getRenderTarget(), auto = renderer.autoClear;
      renderer.setRenderTarget(probeRT); inner.call(renderer, probeOn === true ? probe : reader, camera); renderer.autoClear = auto;
      renderer.readRenderTargetPixels(probeRT, 0, 0, 1, 1, px); renderer.setRenderTarget(prev); return;
    }
    const t = fenceTarget, props = t && renderer.properties.get(t);
    const fb = props?.__webglFramebuffer;
    if (!fb || Array.isArray(fb)) return sync();
    const prev = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, fb);
    const fl = t.texture.type === 1016 || t.texture.type === 1015;
    gl.readPixels(0, 0, 1, 1, gl.RGBA, fl ? gl.FLOAT : gl.UNSIGNED_BYTE, fl ? fpx : px);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, prev);
  };
  const med = a => { const s = a.filter(x => x != null && isFinite(x)).sort((x, y) => x - y); return s.length ? s[s.length >> 1] : null; };
  const r3 = x => x == null ? null : Math.round(x * 1000) / 1000;

  // ---- driving ----
  const settings = { fov: 60, driverFov: 48, minutes: view.minutes, headlights: !!view.headlights };
  const step = 1 / 60, speed = 14, spin = [0, 0, 0, 0];
  let s = view.m;
  const move = () => {
    const a = world.sample(s - 4), b = world.sample(s + 4);
    const bend = (a.dx * b.dz - a.dz * b.dx) / 8, scale = 1 - 1.61 * bend;
    viewer.drive.place(s, speed);
    const st = viewer.drive.state;
    st.yawRate = speed * bend / scale;
    st.wheels.forEach((w, i) => { w.spin = spin[i] += step * w.omega; if (i < 2) w.steer = Math.atan(V.wheelbase * bend / scale); });
    s += speed * step / scale;
  };
  const draw = dt => viewer.draw("play", settings, dt, 0, 0, view.camera);
  const advance = () => { if (running) settings.minutes += 2 * step / 60; };
  const tick = () => { move(); advance(); draw(step); };
  const restart = (warm = 20) => { s = view.m - speed * step * warm; settings.minutes = view.minutes; spin.fill(0); world.windTime.value = 10; move(); draw(0); for (let i = 0; i < warm; i++) tick(); sync(); };

  // ---- throughput ----
  restart();
  const throughput = [], cpuOnly = [], batch = running ? 120 : 40;
  for (let r = 0; r < 3; r++) {
    restart(10);
    const t = now(); let cpu = 0;
    for (let i = 0; i < batch; i++) { const c = now(); tick(); cpu += now() - c; }
    sync(); throughput.push((now() - t) / batch); cpuOnly.push(cpu / batch);
  }
  // Paced: each frame waits for the GPU, so CPU time excludes queue back-pressure.
  const paced = [], latency = [];
  restart(10);
  for (let i = 0; i < 40; i++) { const t = now(); tick(); const c = now(); sync(); paced.push(c - t); latency.push(now() - t); }
  const result = { ...view, frameMs: r3(med(throughput)), frameMsBest: r3(Math.min(...throughput)), cpuMs: r3(med(paced)), cpuMsQueued: r3(med(cpuOnly)), latencyMs: r3(med(latency)) };
  if (onlyFrame) return result;
  restart(10);
  result.thumb = viewer.canvas.toDataURL("image/jpeg", .8).split(",")[1];

  // ---- naming ----
  const names = new Map();
  const passName = (root, cam) => {
    const t = renderer.getRenderTarget();
    const key = root.uuid + (root === scene ? cam.uuid : "") + (t ? t.width : "c");
    if (names.has(key)) return names.get(key);
    let n;
    const obj = root.isMesh ? root : root.children[0], m = obj?.material, f = m?.fragmentShader || "";
    const tn = t?.texture.name || "";
    if (root === scene) n = cam === camera ? "Main scene" : /Wet/.test(tn) ? "Wet reflection" : "Mirror";
    else if (tn) n = tn;
    else if (t?.__pass || root.__pass) n = t?.__pass || root.__pass;
    else if (t?.width === 64 && t.height === 4) n = "Airlight table";
    else if (/shapeMap/.test(f)) n = "Cloud bake";
    else if (/handoff/.test(obj?.__src || "")) n = "Far tree shadows";
    else if (/Terrain cache/.test(m?.name || "")) n = "Terrain cache bake";
    else if (/hdrPeak/.test(f) && t && !/colorBuffer/.test(f)) n = "Glare downsample";
    else if (/fastAcos/.test(f)) n = "Ambient occlusion";
    else if (/tolerance/.test(f) && t?.texture.format === 1030) n = "AO filter";
    else if (/colorBuffer/.test(f)) n = "Grade + composite";
    else if (/uniform sampler2D graded/.test(f)) n = "Supersample resolve";
    else if (t?.width === 64 && t.height === 4) n = "Airlight table";
    else if (/airMedium/.test(f)) n = "Airlight march";
    else if (/airGlow/.test(f)) n = "Airlight filter";
    else n = `${m?.name || root.__src || obj?.__src || "pass"} ${t ? t.width + "x" + t.height : "canvas"}`;
    names.set(key, n);
    return n;
  };
  const describe = t => {
    if (!t) return `${viewer.canvas.width}x${viewer.canvas.height} canvas`;
    const fmt = { 1023: "RGBA", 1030: "RG", 1028: "R", 1022: "RGB" }[t.texture.format] || t.texture.format;
    const ty = { 1016: "16F", 1015: "32F", 1009: "8" }[t.texture.type] || "";
    const area = t.scissorTest ? ` (scissor ${t.scissor.z}x${t.scissor.w})` : t.viewport.z !== t.width || t.viewport.w !== t.height ? ` (view ${t.viewport.z}x${t.viewport.w})` : "";
    return `${t.width}x${t.height} ${fmt}${ty}${t.textures.length > 1 ? "x" + t.textures.length : ""}${t.samples ? " " + t.samples + "xMSAA" : ""}${area}`;
  };
  const groups = new Map();
  const groupOf = o => {
    let g = groups.get(o);
    if (g) return g;
    let src = "?";
    for (let p = o; p && p !== scene; p = p.parent) { if (p === car.model) { src = "car"; break; } if (p.__src && p.__src !== "?") src = p.__src; }
    const a = o.geometry?.attributes || {};
    if (src === "car") g = "Car";
    else if (a.treeModel) g = a.treeModel.getX(0) === 2 ? "Distant trees" : "Near trees";
    else if (/^(r5\/profile-)?terrain/.test(src)) g = "Terrain";
    else if (/rocks/.test(src)) g = "Rocks";
    else if (/road-gravel/.test(o.__src || "") || /aggregate/.test(o.name)) g = "Gravel";
    else if (/^(r5\/profile-)?(road|pavement)/.test(src) && !/roadside/.test(src)) g = "Road";
    else if (/bush/.test(src) || /bush/.test(o.__src || "")) g = "Bushes";
    else if (/verge|undergrowth|ground/.test(src)) g = "Grass + ground cover";
    else if (/lighting|stars|clouds/.test(src)) g = "Sky";
    else if (/boulder/.test(src)) g = "Distant town";
    else if (/rails/.test(src)) g = "Rails";
    else if (/houses/.test(src)) g = "Houses";
    else if (/signs|trailheads/.test(src)) g = "Signs";
    else g = src;
    groups.set(o, g);
    return g;
  };

  // ---- recording ----
  const d0 = renderer.renderBufferDirect, sh0 = renderer.shadowMap.render, cp0 = renderer.copyTextureToTexture;
  let mode = null, events = [], stack = [], cur = null, curObj = null, filter = null, inShadow = false, queries = [];
  const uploads = {};
  const open = (name, lane, extra) => { const e = { name, lane, t: now(), depth: stack.length, c: G.zero(), ...extra }; events.push(e); stack.push(e); return e; };
  const close = e => { e.dt = now() - e.t; stack.pop(); };
  const beginQ = e => { if (!ext) return; e.q = gl.createQuery(); gl.beginQuery(ext.TIME_ELAPSED_EXT, e.q); queries.push(e); };
  const endQ = e => { if (e.q) gl.endQuery(ext.TIME_ELAPSED_EXT); };
  const enter = (name, extra) => { const prev = { cur, c: G.c }; if (cur?.q && !cur.split && mode === "query") { endQ(cur); cur.split = true; } cur = open(name, "gpu", extra); G.c = cur.c; if (mode === "query") beginQ(cur); return prev; };
  const leave = prev => { if (mode === "query" && !cur.split) endQ(cur); close(cur); cur = prev.cur; G.c = prev.c; };

  const wrapped = [];
  const wrapM = (obj, k, name) => {
    if (!obj || typeof obj[k] !== "function") return;
    const f = obj[k]; wrapped.push(() => { obj[k] = f; });
    obj[k] = function (...a) { if (!window.__trace) return f.apply(this, a); const e = open(name, "cpu"); try { return f.apply(this, a); } finally { close(e); } };
  };
  wrapM(frame, "updateShadows", "ridge shadows"); wrapM(car, "update", "car update"); wrapM(car, "updateVisibility", "car visibility");
  wrapM(V.view, "update", "camera"); wrapM(V.particles, "update", "particles"); wrapM(V.roadway, "mark", "tyre marks");
  wrapM(V.audio, "frame", "audio"); wrapM(frame, "render", "frame.render");
  wrapM(scene, "updateMatrixWorld", "scene matrices");
  const tracer = { layer(l, f) { if (!l.update) return; const e = open(V.names.get(l) || "layer", "cpu"); f(); close(e); } };

  let plan = null; // replay plan for the current frame
  const samples = {};
  const sample = (k, v) => (samples[k] ||= []).push(v);
  // Marginal cost of fn: difference between n and 2n runs cancels the sync.
  const replay = (key, fn, n, scale = 1) => {
    const run = k => { fence(); const t = now(); for (let i = 0; i < k; i++) fn(); const c = now(); fence(); return [now() - t, c - t]; };
    run(1);
    const [a, ca] = run(n), [b, cb] = run(3 * n);
    sample(key, { wall: (b - a) / (2 * n) / scale, cpu: (cb - ca) / (2 * n) });
    return (b - a) / (2 * n);
  };
  const reps = {};
  const repsFor = (key, fn) => {
    if (reps[key]) return reps[key];
    fn(); fence(); const t = now(); for (let i = 0; i < 3; i++) fn(); fence();
    const one = Math.max((now() - t) / 3, .02);
    return reps[key] = Math.max(2, Math.min(30, Math.round(8 / one)));
  };
  // Cost of a full-screen pass whose output must be read each time.
  const consumed = (key, fn, t, scale = 1) => {
    const prev = renderer.getRenderTarget();
    readMat.uniforms.a.value = t.texture;
    const read = () => { renderer.setRenderTarget(probeRT); inner.call(renderer, reader, camera); renderer.setRenderTarget(t); };
    const both = () => { fn(); read(); };
    probeOn = "2d";
    renderer.setRenderTarget(t);
    const n = repsFor(key, both);
    const run = (f, k) => { fence(); const a = now(); for (let i = 0; i < k; i++) f(); const c = now(); fence(); return [now() - a, c - a]; };
    run(both, 2);
    const k = Math.max(n, 12) * 2;
    const [a, ca] = run(read, k), [b, cb] = run(both, k), [b2, cb2] = run(both, k), [a2, ca2] = run(read, k);
    sample(key, { wall: (b + b2 - a - a2) / (2 * k) / scale, cpu: (cb + cb2 - ca - ca2) / (2 * k) });
    probeOn = false;
    renderer.setRenderTarget(prev);
  };
  const areaOf = (name, t) => name === "Terrain cache bake" ? t.viewport.z * t.viewport.w / 1e5 : 1;
  const seen = new Set();
  const want = key => { if (mode !== "replay" || seen.has(key) || (plan && !plan(key))) return false; seen.add(key); return true; };

  window.__inner = (self, f, root, cam) => {
    inner = f;
    if (!mode) return f.call(self, root, cam);
    const name = passName(root, cam), t = renderer.getRenderTarget();
    if (mode === "replay") {
      f.call(self, root, cam);
      if (want(name)) {
        fenceTarget = t;
        const again = () => f.call(self, root, cam);
        if (root !== scene) {
          // The canvas cannot be read by a later draw, so stand in for it.
          if (!t && !standIn) { standIn = new T.WebGLRenderTarget(viewer.canvas.width, viewer.canvas.height, { depthBuffer: false }); renderer.initRenderTarget(standIn); renderer.setRenderTarget(null); }
          if (name === "Cloud bake" && t?.scissorTest) {
            // Slices differ in cost, so sweep the whole dome.
            const keep = t.scissor.y, rows = t.scissor.w, count = Math.round(t.height / rows); let i = 0;
            consumed(name, () => { t.scissor.y = ((i++ * 7) % count) * rows; renderer.setRenderTarget(t); again(); }, t);
            t.scissor.y = keep; renderer.setRenderTarget(t);
          } else consumed(name, again, t || standIn, areaOf(name, t));
          if (t?.texture.generateMipmaps && lastMip?.t === t) consumed(name + " mipmaps", lastMip.f, t);
          fenceTarget = null;
          return;
        }
        const n = repsFor(name, again);
        replay(name, again, n);
        if (name === "Main scene" && t) {
          // Fill rate probe: same draws into a sixteenth of the pixels.
          const vp = t.viewport.clone(); t.viewport.set(0, 0, Math.round(vp.z / 4), Math.round(vp.w / 4)); renderer.setRenderTarget(t);
          replay("Main scene/quarter", again, Math.max(n, 4));
          t.viewport.copy(vp); renderer.setRenderTarget(t);
          grouping = true; again(); grouping = false;
        }
        fenceTarget = null;
      }
      return;
    }
    const prev = enter(name, { target: describe(t), scale: areaOf(name, t) });
    try { f.call(self, root, cam); } finally { leave(prev); }
  };
  renderer.shadowMap.render = function (lights, sc, cam) {
    const live = this.enabled && (this.autoUpdate || this.needsUpdate) && lights.length;
    if (!mode || !live) return sh0.call(this, lights, sc, cam);
    inShadow = true;
    try {
      if (mode === "replay") {
        sh0.call(this, lights, sc, cam);
        if (want("Shadow maps")) {
          fenceTarget = lights.find(l => l.shadow.map && (l.shadow.autoUpdate || l.shadow.needsUpdate))?.shadow.map || lights[0].shadow.map;
          const again = () => { this.needsUpdate = true; sh0.call(this, lights, sc, cam); };
          const n = repsFor("Shadow maps", again);
          replay("Shadow maps", again, n);
          filter = () => false; replay("Shadow maps/empty", again, Math.max(n, 8)); filter = null;
          for (const g of shadowList) { filter = x => x === g; replay("shadow/" + g, again, Math.min(Math.max(n, 6), 12)); filter = null; }
          again();
          fenceTarget = null;
        }
        return;
      }
      const map = (lights.find(l => l.shadow.map && (l.shadow.autoUpdate || l.shadow.needsUpdate)) || lights[0]).shadow.map;
      const prev = enter("Shadow maps", { target: map ? `${map.width}x${map.height} depth` : "", host: cur?.name });
      sh0.call(this, lights, sc, cam);
      leave(prev);
    } finally { inShadow = false; }
  };
  let lastMip = null;
  const sub = (suffix, applies) => (f, t) => {
    if (!mode || !applies(t)) return false;
    if (mode === "replay") { f(); if (suffix === " mipmaps") lastMip = { f, t }; return true; }
    const prev = enter(cur.name + suffix, { target: describe(t), host: cur.name });
    f(); leave(prev); return true;
  };
  window.__mip = sub(" mipmaps", t => t.texture.generateMipmaps);

  window.__obj = o => { G.owner = o && mode === "record" ? groupOf(o) + (inShadow ? " (shadow)" : "") : null; };
  let groupList = [], shadowList = [], grouping = false;
  // Replay subsets of the render list inside the pass, so the cost of
  // walking the scene graph does not hide the GPU time of small groups.
  window.__after = (list, draw, root, cam, t) => {
    if (!grouping || root !== scene || cam !== camera || !t) return;
    grouping = false; inside = t;
    const pick = keep => ({ opaque: list.opaque.filter(i => keep(groupOf(i.object))), transmissive: list.transmissive.filter(i => keep(groupOf(i.object))), transparent: list.transparent.filter(i => keep(groupOf(i.object))) });
    const run = l => () => { renderer.clear(true, true, false); draw(l); };
    const all = run(list);
    const n = repsFor("list", all);
    replay("list", all, n);
    replay("Main scene/empty", run(pick(() => false)), 12);
    const here = new Set([...list.opaque, ...list.transmissive, ...list.transparent].map(i => groupOf(i.object)));
    for (const g of groupList) if (here.has(g)) {
      const one = run(pick(x => x === g));
      const alone = replay("group/" + g, one, Math.min(repsFor("group/" + g, one), 16));
      if (!removal && alone > .6) {
        const k = Math.max(n, 5), rest = run(pick(x => x !== g));
        const time = f => { fence(); const a = now(); for (let i = 0; i < k; i++) f(); fence(); return (now() - a) / k; };
        for (let j = 0; j < 2; j++) {
          const a = time(all), b = time(rest), b2 = time(rest), a2 = time(all);
          sample("saved/" + g, { wall: (a + a2 - b - b2) / 2, cpu: 0 });
        }
      }
    }
    hits.removal = (hits.removal || 0) + 1;
    all(); inside = null;
  };
  const scratch = G.zero();
  renderer.renderBufferDirect = function (c, sc, g, m, o, gr) {
    if (!mode) return d0.call(this, c, sc, g, m, o, gr);
    if (filter) { if (!filter(groupOf(o, m))) return; return d0.call(this, c, sc, g, m, o, gr); }
    if (mode !== "record" || !cur) return d0.call(this, c, sc, g, m, o, gr);
    curObj = o;
    if (cur.name !== "Main scene" && cur.name !== "Shadow maps") { d0.call(this, c, sc, g, m, o, gr); curObj = null; return; }
    const k = groupOf(o, m), outer = G.c;
    const e = (cur.groups ||= {})[k] ||= { dt: 0, c: G.zero(), calls: 0 };
    G.c = scratch; const t = now();
    d0.call(this, c, sc, g, m, o, gr);
    const dt = now() - t; G.c = outer;
    e.dt += dt; e.calls++;
    for (const q in scratch) if (scratch[q]) { e.c[q] += scratch[q]; outer[q] += scratch[q]; scratch[q] = 0; }
    (cur.order ||= []).push([k, t, dt]);
    curObj = null;
  };
  renderer.copyTextureToTexture = function (...a) {
    if (mode === "replay") {
      cp0.apply(this, a);
      const box = a[2], area = box ? (box.max.x - box.min.x) * (box.max.y - box.min.y) : 0;
      if (area > 0 && a[1].isDataArrayTexture && inner && want("copy")) {
        // Fence copies on a draw that reads their destination.
        probeMat.uniforms.a.value = a[1]; probeMat.uniforms.l.value = a[3]?.z || 0; probeOn = true;
        const v = replay("copy", () => cp0.apply(this, a), 20); sample("copyRate", { wall: v / area, cpu: 0 });
        probeOn = false;
      }
      return;
    }
    if (!mode) return cp0.apply(this, a);
    const prev = enter("Texture copies", { target: "copy" });
    cp0.apply(this, a);
    const box = a[2]; if (box) cur.texels = (box.max.x - box.min.x) * (box.max.y - box.min.y);
    leave(prev);
  };
  G.onUpload = (k, n, dt, a) => {
    const host = stack.filter(e => e.lane === "cpu").at(-1)?.name || "";
    const who = k.startsWith("tex") ? `texture ${a.length >= 9 ? a[4] + "x" + a[5] : "image"}${curObj ? " via " + groupOf(curObj) : ""}` : curObj ? groupOf(curObj) + (cur?.name === "Shadow maps" ? " (shadow)" : "") : G.owner || host || "other";
    const u = uploads[who] ||= { n: 0, bytes: 0, ms: 0, kind: k.startsWith("tex") ? "texture" : "buffer" };
    u.n++; u.bytes += n; u.ms += dt;
  };

  // ---- record frames ----
  const recorded = [];
  restart(10);
  mode = "record"; G.on = true; window.__trace = tracer;
  for (let i = 0; i < frames; i++) {
    events = []; stack = []; G.c = G.zero();
    const t0 = now();
    const e = open("physics (place)", "cpu"); move(); advance(); close(e);
    const d = open("viewer.draw", "cpu"); draw(step); close(d);
    const t1 = now(); sync(); const t2 = now();
    recorded.push({ t0, cpu: t1 - t0, wait: t2 - t1, events, other: G.c });
  }
  window.__trace = null; G.on = false; G.onUpload = null;

  // ---- timer queries ----
  mode = null; restart(5); mode = "query";
  const qsamples = {};
  for (let i = 0; i < 20; i++) {
    events = []; queries = []; tick(); sync();
    for (let k = 0; k < 50 && queries.some(e => !gl.getQueryParameter(e.q, gl.QUERY_RESULT_AVAILABLE)); k++) await new Promise(r => setTimeout(r, 4));
    for (const e of queries) { if (!e.split && gl.getQueryParameter(e.q, gl.QUERY_RESULT_AVAILABLE)) (qsamples[e.name] ||= []).push(gl.getQueryParameter(e.q, gl.QUERY_RESULT) / 1e6); gl.deleteQuery(e.q); }
  }
  mode = null;

  // ---- aggregate ----
  const passes = {}, phases = {}, grp = { "Main scene": {}, "Shadow maps": {} };
  recorded.forEach(fr => {
    const here = new Set();
    for (const e of fr.events) {
      if (e.lane === "cpu") { const p = phases[e.name] ||= { ms: 0, max: 0, depth: e.depth }; p.ms += e.dt; p.max = Math.max(p.max, e.dt); continue; }
      const p = passes[e.name] ||= { name: e.name, target: e.target, order: Object.keys(passes).length, calls: 0, frames: 0, cpu: 0, texels: 0, scale: 0, c: G.zero() };
      p.scale += e.scale || 1;
      p.calls++; p.cpu += e.dt; p.texels += e.texels || 0;
      if (!here.has(e.name)) { here.add(e.name); p.frames++; }
      for (const k in e.c) p.c[k] += e.c[k];
      for (const [k, g] of Object.entries(e.groups || {})) {
        const a = grp[e.name][k] ||= { name: k, cpu: 0, calls: 0, c: G.zero() };
        a.cpu += g.dt; a.calls += g.calls; for (const q in g.c) a.c[q] += g.c[q];
      }
    }
  });
  // Children time is inside parents; make passes exclusive.
  for (const fr of recorded) fr.events.forEach(e => {
    if (e.lane === "gpu" && e.host) { const h = passes[e.host]; if (h) h.cpu -= e.dt; }
  });
  groupList = Object.values(grp["Main scene"]).filter(g => g.c.draws).map(g => g.name);
  shadowList = Object.values(grp["Shadow maps"]).filter(g => g.c.draws).map(g => g.name);

  // ---- cadence of the cloud bake ----
  let cadence = null;
  if (running) {
    const inner0 = window.__inner; let n = 0, cloud = null;
    window.__inner = (self, f, root, cam) => { inner = f; if (passName(root, cam) === "Cloud bake") { n++; cloud = describe(renderer.getRenderTarget()); } return f.call(self, root, cam); };
    restart(0); n = 0;
    for (let i = 0; i < 600; i++) { tick(); if (i % 30 === 29) sync(); }
    window.__inner = inner0;
    if (n) {
      cadence = n / 600;
      passes["Cloud bake"] ||= { name: "Cloud bake", target: cloud, order: Object.keys(passes).length, calls: 0, frames: 0, cpu: 0, texels: 0, scale: 0, c: G.zero() };
    }
  }

  // ---- replay ----
  restart(10);
  const hits = {};
  for (let r = 0; r < rounds; r++) {
    for (let i = 0; i < 6; i++) tick();
    // Start a bake so that one is in flight to replay.
    if (cadence) { settings.minutes += r % 2 ? -.5 : .5; tick(); }
    mode = "replay";
    for (let i = 0; i < (cadence ? 96 : 24); i++) {
      seen.clear();
      plan = k => (hits[k] || 0) <= r;
      tick();
      for (const k of seen) hits[k] = (hits[k] || 0) + 1;
      if (Object.keys(passes).every(k => k === "Texture copies" || / mipmaps$/.test(k) || (hits[k] || 0) > r)) break;
    }
    mode = null;
    await new Promise(r => setTimeout(r, 0));
  }
  window.__inner = window.__after = window.__mip = window.__obj = null;
  probeRT.dispose(); probeMat.dispose(); readMat.dispose(); standIn?.dispose(); probe.geometry.dispose();
  renderer.renderBufferDirect = d0; renderer.shadowMap.render = sh0; renderer.copyTextureToTexture = cp0;
  wrapped.forEach(f => f());

  const W = k => samples[k] ? Math.max(0, med(samples[k].map(x => x.wall))) : null;
  const C = k => samples[k] ? Math.max(0, med(samples[k].map(x => x.cpu))) : null;
  const per = c => Object.fromEntries(Object.entries(c).filter(([, v]) => v).map(([k, v]) => [k, Math.round(v / frames * 100) / 100]));
  const rate = samples.copyRate ? med(samples.copyRate.map(x => x.wall)) : 0;
  result.passes = Object.values(passes).map(p => {
    let each = p.name === "Texture copies" ? rate * p.texels / p.calls : W(p.name) == null ? null : W(p.name) * (p.calls ? p.scale / p.calls : 1);
    if (each != null && W(p.name + " mipmaps") != null) each = Math.max(0, each - W(p.name + " mipmaps"));
    const paced = cadence && p.name === "Cloud bake";
    const calls = paced ? cadence : p.calls / frames;
    return { name: p.name, target: p.target, callsPerFrame: r3(calls), frameShare: r3(paced ? cadence : p.frames / frames),
      cpuMs: r3(p.cpu / frames), gpuMs: each == null ? null : r3(each * calls), gpuMsPerCall: r3(each),
      replayCpuMs: r3(C(p.name)), queryMs: r3(med(qsamples[p.name] || [])), perFrame: per(p.c) };
  });
  const breakdown = (host, pre) => {
    const empty = W(host + "/empty") || 0, share = host === "Shadow maps" ? (passes[host]?.calls || 0) / frames : 1;
    return Object.values(grp[host]).map(g => ({ name: g.name, cpuMs: r3(g.cpu / frames), calls: r3(g.calls / frames),
      gpuMs: W(pre + g.name) == null ? null : r3(Math.max(0, W(pre + g.name) - empty) * share),
      savedMs: host === "Main scene" && samples["saved/" + g.name] ? r3(med(samples["saved/" + g.name].map(x => x.wall))) : undefined,
      perFrame: per(g.c) })).sort((a, b) => (b.gpuMs || 0) - (a.gpuMs || 0));
  };
  result.scene = breakdown("Main scene", "group/");
  {
    const kept = g => Math.min(g.gpuMs, Math.max(0, g.savedMs));
    const big = result.scene.filter(g => g.savedMs != null && g.gpuMs);
    const ratio = big.length ? big.reduce((a, g) => a + kept(g), 0) / big.reduce((a, g) => a + g.gpuMs, 0) : 1;
    const mix = g => g.gpuMs == null ? 0 : .5 * (g.gpuMs + (g.savedMs == null ? g.gpuMs * ratio : kept(g)));
    const sum = result.scene.reduce((a, g) => a + mix(g), 0) || 1, full = W("Main scene") || sum;
    for (const g of result.scene) { const v = mix(g); g.aloneMs = g.gpuMs; if (g.gpuMs != null) g.gpuMs = r3(v / sum * full); }
    result.scene.sort((a, b) => (b.gpuMs || 0) - (a.gpuMs || 0));
  }
  result.shadows = breakdown("Shadow maps", "shadow/");
  result.probes = { sceneListMs: r3(W("list")), sceneEmptyMs: r3(W("Main scene/empty")), sceneQuarterResMs: r3(W("Main scene/quarter")), sceneFullMs: r3(W("Main scene")), shadowEmptyMs: r3(W("Shadow maps/empty")) };
  result.phases = Object.entries(phases).map(([name, p]) => ({ name, depth: p.depth, cpuMs: r3(p.ms / frames), maxMs: r3(p.max) })).sort((a, b) => b.cpuMs - a.cpuMs);
  result.uploads = Object.entries(uploads).map(([name, u]) => ({ name, kind: u.kind, perFrame: r3(u.n / frames), kbPerFrame: r3(u.bytes / frames / 1024), msPerFrame: r3(u.ms / frames) })).sort((a, b) => b.kbPerFrame - a.kbPerFrame);
  const costOf = e => {
    if (e.name === "Texture copies") return rate * (e.texels || 0);
    const w = W(e.name); if (w == null) return null;
    return Math.max(0, w * (e.scale || 1) - (W(e.name + " mipmaps") || 0));
  };
  result.gpuSumMs = r3(result.passes.reduce((a, p) => a + (p.gpuMs || 0), 0));
  result.totals = per(Object.values(passes).reduce((a, p) => { for (const k in p.c) a[k] += p.c[k]; return a; }, G.zero()));
  result.timeline = recorded.map(f => ({ cpu: r3(f.cpu), wait: r3(f.wait), gpu: r3(f.events.reduce((a, e) => a + (e.lane === "gpu" ? costOf(e) || 0 : 0), 0)) }));

  // ---- trace events ----
  const ev = [{ ph: "M", name: "process_name", pid: 1, args: { name: "CPU (main thread)" } }, { ph: "M", name: "process_name", pid: 2, args: { name: "GPU (estimated from replay)" } }];
  const us = x => Math.round(x * 1000);
  let clock = 0;
  result.frames = [];
  recorded.slice(0, 30).forEach((f, i) => {
    const base = clock;
    ev.push({ ph: "X", pid: 1, tid: 1, name: "frame " + i, ts: us(base), dur: us(f.cpu) });
    const keep = { cpu: [], gpu: [] };
    let g = base;
    for (const e of f.events) {
      const t = e.t - f.t0;
      if (e.lane === "cpu") { ev.push({ ph: "X", pid: 1, tid: 1, name: e.name, ts: us(base + t), dur: us(e.dt) }); keep.cpu.push([e.name, r3(t), r3(e.dt), e.depth]); continue; }
      ev.push({ ph: "X", pid: 1, tid: 1, name: "submit " + e.name, ts: us(base + t), dur: us(e.dt), args: { draws: e.c.draws, tris: Math.round(e.c.tris), target: e.target } });
      keep.cpu.push([e.name, r3(t), r3(e.dt), e.depth + 10]);
      for (const [k, gt, gd] of e.order || []) ev.push({ ph: "X", pid: 1, tid: 2, name: k, ts: us(base + gt - f.t0), dur: us(gd) });
      const cost = costOf(e);
      if (cost == null) continue;
      // Shadows run before the scene that hosts them.
      const item = { name: e.name, cost, host: e.host, e };
      (keep.q ||= []).push(item);
    }
    const q = keep.q || [];
    for (let j = 0; j < q.length; j++) if (q[j].name === "Shadow maps" && j && q[j - 1].name === q[j].host) [q[j - 1], q[j]] = [q[j], q[j - 1]];
    for (const it of q) {
      ev.push({ ph: "X", pid: 2, tid: 1, name: it.name, ts: us(g), dur: us(it.cost), args: { target: it.e.target, draws: it.e.c.draws } });
      const parts = it.name === "Main scene" ? result.scene : it.name === "Shadow maps" ? result.shadows : null;
      const row = [it.name, r3(g - base), r3(it.cost), []];
      if (parts) {
        const sum = parts.reduce((a, p) => a + (p.gpuMs || 0), 0) || 1; let x = g;
        for (const p of parts) { if (!p.gpuMs) continue; const d = p.gpuMs / sum * it.cost; ev.push({ ph: "X", pid: 2, tid: 1, name: p.name, ts: us(x), dur: us(d), args: { draws: p.perFrame.draws } }); row[3].push([p.name, r3(x - base), r3(d)]); x += d; }
      }
      keep.gpu.push(row); g += it.cost;
    }
    delete keep.q;
    if (i < 8) result.frames.push(keep);
    clock = Math.max(base + f.cpu + f.wait, g) + .5;
  });
  result.traceEvents = ev;
  return result;
}

// ---------- main ----------
mkdirSync(o.out, { recursive: true });
await new Promise(r => server.listen(0, "127.0.0.1", r));
const browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--mute-audio", "--enable-gpu", "--ignore-gpu-blocklist",
  "--disable-background-timer-throttling", "--disable-renderer-backgrounding", "--disable-frame-rate-limit", "--disable-gpu-vsync"] });
const report = { label: o.label, query: o.query, clock: !!o.clock, resolution: [width, height], capturedAt: new Date().toISOString(), views: {} };
try {
  const page = await browser.newPage({ viewport: { width, height } });
  page.setDefaultTimeout(0);
  page.on("pageerror", e => console.error("pageerror:", e.message));
  page.on("console", m => { if (m.type() === "error" || (m.type() === "warning" && !/GPU stall|AudioContext|GL Driver/.test(m.text()))) console.error(m.type() + ":", m.text().slice(0, 800)); });
  await page.addInitScript(instrument, { startup: !!o.startup });
  const first = VIEWS[ids[0] || "cliff"];
  await page.goto(`http://127.0.0.1:${server.address().port}/?${o.query}&m=${first.m}`);
  const info = await page.evaluate(boot, { minutes: first.minutes });
  Object.assign(report, { renderer: info.renderer, supersample: info.supersample, loadMs: Math.round(info.loadMs), programs: info.programs });
  console.log(info.renderer, "| ssaa", info.supersample, "| load", report.loadMs, "ms | isolated", info.isolated);
  if (o.startup) {
    const b = await page.evaluate(() => window.__gl.booted);
    const round = x => JSON.parse(JSON.stringify(x, (k, v) => typeof v === "number" ? Math.round(v * 10) / 10 : v));
    report.startup = round({ loadMs: info.loadMs, stages: info.stages, categories: b.cats, slots50ms: b.slots, slowCalls: b.events });
    for (const [k, c] of Object.entries(b.cats).sort((x, y) => y[1].ms - x[1].ms)) {
      console.log(`  ${k.padEnd(20)} ${c.ms.toFixed(0).padStart(6)} ms ${String(c.n).padStart(7)} calls ${(c.bytes / 1048576).toFixed(1)} MB`);
      console.log("     " + Object.entries(c.by).sort((x, y) => y[1].ms - x[1].ms).slice(0, 8).map(([n, v]) => `${n} ${v.ms.toFixed(0)}ms/${v.n}/${(v.bytes / 1048576).toFixed(1)}MB`).join(", "));
    }
  }
  for (const id of ids) {
    const r = await page.evaluate(trace, { view: VIEWS[id], frames: +o.frames, rounds: +o.rounds, onlyFrame: !!o["only-frame"], removal: !!o.quick, running: !!o.clock });
    if (r.thumb) { writeFileSync(`${o.out}/${o.label}-${id}.jpg`, Buffer.from(r.thumb, "base64")); delete r.thumb; }
    if (r.traceEvents) { writeFileSync(`${o.out}/${o.label}-${id}.trace.json`, JSON.stringify({ traceEvents: r.traceEvents, displayTimeUnit: "ms" })); delete r.traceEvents; }
    report.views[id] = r;
    console.log(`\n${id}: frame ${r.frameMs} ms (best ${r.frameMsBest}), cpu ${r.cpuMs} (queued ${r.cpuMsQueued}), latency ${r.latencyMs}, gpu sum ${r.gpuSumMs ?? "-"}`);
    if (r.passes) {
      console.log(" ", JSON.stringify(r.totals), JSON.stringify(r.probes));
      for (const p of r.passes) console.log(`  ${p.name.padEnd(28)} gpu ${String(p.gpuMs ?? "-").padStart(6)} cpu ${String(p.cpuMs).padStart(6)} rcpu ${String(p.replayCpuMs ?? "-").padStart(6)} q ${String(p.queryMs ?? "-").padStart(6)} x${p.callsPerFrame} draws ${p.perFrame.draws || 0} ${p.target}`);
      for (const [n, l] of [["scene", r.scene], ["shadow", r.shadows]]) for (const g of l)
        console.log(`    ${n} ${g.name.padEnd(22)} gpu ${String(g.gpuMs).padStart(6)}${g.aloneMs != null ? " alone " + g.aloneMs : ""}${g.savedMs != null ? " saved " + g.savedMs : ""} cpu ${String(g.cpuMs).padStart(6)} draws ${g.perFrame.draws || 0}/${g.calls} tris ${Math.round((g.perFrame.tris || 0) / 1000)}k prog ${g.perFrame.programs || 0} uni ${Math.round(g.perFrame.uniforms || 0)}`);
      console.log("  cpu:", r.phases.map(p => `${p.name} ${p.cpuMs}`).join(", "));
      console.log("  uploads:", r.uploads.slice(0, 12).map(u => `${u.name} ${u.perFrame}x ${u.kbPerFrame}KB ${u.msPerFrame}ms`).join(", "));
    }
    writeFileSync(`${o.out}/${o.label}.json`, JSON.stringify(report));
  }
  writeFileSync(`${o.out}/${o.label}.json`, JSON.stringify(report));
} finally { await browser.close(); server.close(); server.closeAllConnections(); }
