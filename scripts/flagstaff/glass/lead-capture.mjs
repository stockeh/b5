// Capture damaged glass without the Next server.
//   node scripts/flagstaff/glass/lead-capture.mjs shots.json outDir [--size 1280x720] [--road] [--only a,b] [--sides before,after] [--query k=v]
// A shot: { id, scenario, kmh, t, eye:[x,y,z], aim:[x,y,z], fov, view?, m?, minutes?, hits? }
// eye and aim are in car space (-X forward, +Y up, +Z left). t is seconds after impact.
// `hits` replaces the scenario with explicit [{ side, x, z, depth, width }].
import { createServer } from "node:http";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const args = process.argv.slice(2);
const flag = (n, d) => { const i = args.indexOf("--" + n); return i < 0 ? d : args[i + 1]; };
const opts = { software: args.includes("--software") };
const [shotsFile, outDir] = args;
const [width, height] = flag("size", "1280x720").split("x").map(Number);
const only = flag("only", ""), sides = flag("sides", "before,after").split(","), road = args.includes("--road");
const req = createRequire(path.join(repoRoot, "package.json"));
const { chromium } = req("playwright-core");
const ts = req("typescript");
const shots = JSON.parse(readFileSync(shotsFile, "utf8")).filter(s => !only || only.split(",").includes(s.id));
// ---------- static server ----------
const types = { ".webp": "image/webp", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".json": "application/json",
  ".glb": "model/gltf-binary", ".js": "text/javascript", ".mjs": "text/javascript", ".wasm": "application/wasm", ".svg": "image/svg+xml",
  ".mp3": "audio/mpeg", ".ogg": "audio/ogg", ".wav": "audio/wav", ".m4a": "audio/mp4", ".ktx2": "image/ktx2" };
const isFile = (f) => { try { return statSync(f).isFile(); } catch { return false; } };
const html = `<!doctype html><meta charset=utf-8><style>html,body{margin:0;overflow:hidden;background:#000}#f,canvas{display:block;width:${width}px;height:${height}px}</style>
<script>window.process={env:{NODE_ENV:"production"}};</script>
<script type="importmap">{"imports":{"three":"/node_modules/three/build/three.module.js","three/addons/":"/node_modules/three/examples/jsm/","three/examples/jsm/":"/node_modules/three/examples/jsm/","@/":"/"}}</script>
<div id=f><canvas></canvas></div>`;
const hook = `export * from "./chase.__src";
import { chase as __chase } from "./chase.__src";
export function chase(world, ground, model) {
  const view = __chase(world, ground, model);
  const update = view.update.bind(view);
  const hook = (window.__hook = { world, ground, model, pose: null });
  return { ...view, update(...a) {
    const r = update(...a);
    if (hook.pose) { hook.pose(world.camera); return false; }
    return r;
  } };
}`;
const cache = new Map();
function transpile(file) {
  if (!cache.has(file)) {
    let src = readFileSync(file, "utf8");
    src = src.replace(/(import\s+[\w*{}\s,]+\s+from\s+["'][^"']+\.json["'])\s+(?:with|assert)\s*\{[^}]*\}/g, "$1");
    cache.set(file, ts.transpileModule(src, { fileName: file, compilerOptions: {
      target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX, isolatedModules: true } }).outputText);
  }
  return cache.get(file);
}
async function serve(repo) {
const served = new Map();
const server = createServer((rq, rs) => {
  try {
    const name = decodeURIComponent(new URL(rq.url, "http://x").pathname).slice(1);
    if (rq.method === "POST") { const ch = []; rq.on("data", c => ch.push(c)); rq.on("end", () => { const f = path.join(outDir, name.slice(5)); mkdirSync(path.dirname(f), { recursive: true }); writeFileSync(f, Buffer.concat(ch)); rs.end("ok"); }); return; }
    const send = (body, type, code = 200) => { rs.writeHead(code, { "content-type": type, "cache-control": "no-store" }); rs.end(body); };
    const js = (b) => send(b, "text/javascript");
    if (!name) return send(html, "text/html");
    if (name === "favicon.ico") return send("", "text/plain", 204);
    const file = path.join(repo, name);
    if (!file.startsWith(repo + path.sep)) return send("", "text/plain", 403);
    const pub = path.join(repo, "public", name);
    if (isFile(pub)) {
      const body = readFileSync(pub);
      served.set("/" + name, body.length);
      return send(body, types[path.extname(pub)] || "application/octet-stream");
    }
    if (name === "components/flagstaff/chase") return js(hook);
    if (name === "components/flagstaff/chase.__src") return js(transpile(path.join(repo, "components/flagstaff/chase.ts")));
    if (name.endsWith(".json") && isFile(file)) return js("export default " + readFileSync(file, "utf8"));
    if (/\.(glsl|vert|frag|wgsl)$/.test(name) && isFile(file)) return js("export default " + JSON.stringify(readFileSync(file, "utf8")));
    if (name.endsWith(".css") && isFile(file)) return js("export default {}");
    if (isFile(file)) return send(readFileSync(file), types[path.extname(file)] || "application/octet-stream");
    for (const ext of [".ts", ".tsx", "/index.ts"]) if (isFile(file + ext)) return js(transpile(file + ext));
    console.error("404 /" + name);
    send("not found", "text/plain", 404);
  } catch (e) { console.error(e); rs.writeHead(500); rs.end(String(e)); }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
return { server, served, origin: `http://127.0.0.1:${server.address().port}/` };
}

// ---------- browser ----------
async function launch() {
  const common = ["--mute-audio", "--ignore-gpu-blocklist", "--enable-precise-memory-info", "--disable-background-timer-throttling", "--disable-renderer-backgrounding", "--disable-frame-rate-limit", "--disable-gpu-vsync"];
  const soft = ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"];
  const hard = ["--enable-gpu", ...(process.platform === "linux" ? ["--use-angle=vulkan", "--enable-features=Vulkan"] : [])];
  const candidates = [];
  const exe = opts.chrome || process.env.CHROME_PATH;
  if (exe) candidates.push({ executablePath: exe });
  else {
    candidates.push({ channel: "chrome" }, {});
    const roots = [process.env.PLAYWRIGHT_BROWSERS_PATH, path.join(homedir(), ".cache/ms-playwright"), path.join(homedir(), "Library/Caches/ms-playwright"), "/ms-playwright"].filter(Boolean);
    for (const r of roots) if (existsSync(r)) for (const d of readdirSync(r).sort().reverse()) {
      if (!d.startsWith("chrom")) continue;
      for (const sub of ["chrome-linux/chrome", "chrome-linux64/chrome", "chrome-linux/headless_shell", "chrome-headless-shell-linux64/chrome-headless-shell", "chrome-mac/Chromium.app/Contents/MacOS/Chromium"])
        if (existsSync(path.join(r, d, sub))) candidates.push({ executablePath: path.join(r, d, sub) });
    }
    for (const b of ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/local/bin/chrome"]) if (existsSync(b)) candidates.push({ executablePath: b });
  }
  const modes = opts.software ? [soft] : [hard, soft];
  let last;
  for (const mode of modes) for (const c of candidates) {
    let b;
    try {
      b = await chromium.launch({ ...c, headless: true, args: [...common, ...mode] });
      const p = await b.newPage();
      const ok = await p.evaluate(() => !!document.createElement("canvas").getContext("webgl2"));
      await p.close();
      if (ok) return b;
      await b.close();
    } catch (e) { last = e; await b?.close().catch(() => {}); }
  }
  throw new Error("No usable Chromium. Try `npx playwright-core install chromium` or --chrome PATH.\n" + last);
}


function instrument() {
  let seed = 0x2f6e2b1;
  Math.random = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const gl = WebGL2RenderingContext.prototype;
  const g = window.__gl = { shaders: 0, buffers: 0, textures: 0 };
  for (const [m, k] of [["compileShader", "shaders"], ["createBuffer", "buffers"], ["createTexture", "textures"]]) {
    const o = gl[m]; gl[m] = function (...a) { g[k]++; return o.apply(this, a); };
  }
}

async function boot({ road, width, height, minutes }) {
  const load = p => import("/components/flagstaff/" + p);
  const THREE = await import("three");
  const { crashTest } = await load("crash-test");
  const { advanceCrush } = await load("damage");
  const canvas = document.querySelector("canvas");
  let renderer, scene, camera, model, draw, carState, step;

  function custom(hits) {
    const d = { clock: 0, revision: 0, wheels: [0, 0, 0, 0], hits: [] };
    for (const h of hits) {
      const end = h.side === "front" || h.side === "rear", sg = h.side === "front" || h.side === "right" ? 1 : -1;
      d.hits.push({ side: h.side, x: h.x ?? (end ? -2.24 * sg : 0), y: .43, z: h.z ?? (end ? 0 : -.86 * sg),
        nx: end ? sg : 0, nz: end ? 0 : sg, width: h.width ?? 1.2, speed: h.speed ?? 16, energy: 1e5,
        depth: 0, start: 0, target: h.depth, duration: .08, time: h.time ?? 0, vx: 0, vy: 0, vz: 0 });
    }
    return d;
  }
  const still = { x: 0, z: 0, yaw: 0 };

  if (road) {
    const { createViewer } = await load("viewer");
    const viewer = await createViewer(canvas, new AbortController().signal, undefined, { fov: 60, driverFov: 48, minutes });
    const hook = window.__hook;
    ({ model } = hook); renderer = hook.world.renderer; scene = hook.world.scene; camera = hook.world.camera;
    let shot, settings;
    draw = dt => viewer.draw("play", settings, dt, 0, 0, shot.view || "chase");
    step = {
      start(s) {
        shot = s; settings = { fov: 60, driverFov: s.fov || 48, minutes: s.minutes || minutes, headlights: !!s.headlights };
        viewer.drive.place(s.m || 600);
        carState = viewer.drive.state;
        carState.damage = undefined;
        hook.world.windTime.value = 10;
        let hits = s.hits;
        let src;
        if (!hits) { const t = crashTest(s.scenario, s.kmh || 64); t.advance(3); src = t.state.damage.hits; }
        const d = custom(hits || []);
        if (src) d.hits = src.map(h => ({ ...h, depth: 0, start: 0, time: h.time - src[0].time, vx: 0, vy: 0, vz: 0, sled: undefined }));
        return d;
      },
      tick(d, dt) { if (!carState.damage) carState.damage = d; advanceCrush(d, dt, 1500, still); },
      pose(s) {
        hook.pose = s.view ? null : c => {
          if (c.view?.enabled) c.clearViewOffset();
          model.updateWorldMatrix(true, false);
          c.position.fromArray(s.eye).applyMatrix4(model.matrixWorld);
          c.up.set(0, 1, 0); c.lookAt(new THREE.Vector3().fromArray(s.aim).applyMatrix4(model.matrixWorld));
          c.fov = s.fov || 40; c.near = .05; c.updateProjectionMatrix(); c.updateMatrixWorld();
        };
      },
    };
  } else {
    const { crashCar } = await load("car");
    const { lighting } = await import("/cars/1998b5a4/app/b5/reflections");
    renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
    renderer.setSize(width, height, false);
    renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = .88;
    renderer.shadowMap.enabled = true;
    scene = new THREE.Scene();
    scene.environment = lighting(renderer).texture;
    scene.background = new THREE.Color(0x242831);
    const key = new THREE.DirectionalLight(0xfff9f2, 1.15);
    key.castShadow = true; key.shadow.mapSize.setScalar(2048);
    Object.assign(key.shadow.camera, { left: -8, right: 8, top: 8, bottom: -8, near: .2, far: 24 });
    key.shadow.normalBias = .012;
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(240, 240), new THREE.MeshStandardMaterial({ color: 0x6d737c, roughness: .93, envMapIntensity: .16 }));
    floor.rotation.x = -Math.PI / 2; floor.receiveShadow = true;
    scene.add(floor, key, key.target);
    camera = new THREE.PerspectiveCamera(40, width / height, .035, 80);
    const car = await crashCar(scene, new AbortController().signal);
    model = scene.children.find(o => o.isGroup).children[0];
    let test;
    draw = () => { car.update(test.state, test.ground, test.collisions); renderer.render(scene, camera); };
    step = {
      start(s) {
        test = crashTest(s.scenario || "front", s.kmh || 64);
        carState = test.state;
        if (s.hits) { const d = custom(s.hits); carState.vx = carState.vz = 0; return d; }
        while (!carState.damage?.hits.length && test.elapsed < 5) { test.advance(1 / 240); car.update(carState, test.ground, test.collisions); }
        return null;
      },
      tick(d, dt) {
        if (d) { carState.damage = d; advanceCrush(d, dt, 1500, still); car.update(carState, test.ground, test.collisions); return; }
        for (let i = 0; i < Math.round(dt * 120); i++) { test.advance(1 / 120); car.update(carState, test.ground, test.collisions); }
      },
      pose(s) {
        car.update(carState, test.ground, test.collisions);
        model.updateWorldMatrix(true, false);
        key.target.position.set(carState.x, 0, carState.z); key.position.set(carState.x - 4, 10, carState.z - 3);
        camera.position.fromArray(s.eye).applyMatrix4(model.matrixWorld);
        camera.lookAt(new THREE.Vector3().fromArray(s.aim).applyMatrix4(model.matrixWorld));
        camera.fov = s.fov || 40; camera.updateProjectionMatrix();
      },
    };
    step.start({ scenario: "front" });
    await renderer.compileAsync(scene, camera);
    const hidden = [];
    scene.traverse(o => { if (!o.visible) { hidden.push(o); o.visible = true; } o.frustumCulled = false; });
    renderer.render(scene, camera);
    for (const o of hidden) o.visible = false;
  }
  const gl = renderer.getContext(), px = new Uint8Array(4);
  const sync = () => { const p = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING); gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); gl.bindFramebuffer(gl.READ_FRAMEBUFFER, p); };
  const save = async name => {
    const blob = await new Promise(r => canvas.toBlob(r, "image/jpeg", .93));
    await fetch("/save/" + name, { method: "POST", body: blob });
  };
  window.shoot = async (s, side) => {
    const d = step.start(s);
    step.pose(s);
    if (road) { draw(0); draw(0); for (let i = 0; i < 8; i++) draw(1 / 60); }
    const t = s.t ?? 2.5, n = Math.max(1, Math.round(t * 60));
    for (let i = 0; i < n; i++) {
      step.tick(d, 1 / 60);
      if (road && (i < 12 || i > n - 12)) draw(1 / 60);
    }
    if (!road) step.pose(s);
    draw(1 / 60);
    await save(`${s.id}-${side}.jpg`);
  };
  // Per-frame cost around an impact, each frame drained to the GPU.
  window.time = async s => {
    const d = step.start(s);
    step.pose(s);
    for (let i = 0; i < 20; i++) { draw(1 / 60); sync(); }
    const run = n => { const out = []; for (let i = 0; i < n; i++) { const t0 = performance.now(); if (run.live) step.tick(d, 1 / 60); draw(1 / 60); const t1 = performance.now(); sync(); out.push([t1 - t0, performance.now() - t0]); } return out; };
    const idle = run(40);
    const before = { ...window.__gl };
    run.live = true;
    const hit = run(s.frames || 90);
    const made = Object.fromEntries(Object.keys(before).map(k => [k, window.__gl[k] - before[k]]));
    return { idle, hit, made };
  };
  window.ctx = { renderer, scene, camera, model, THREE, draw: dt => draw(dt), sync, step, get state() { return carState; } };
}

const browser = await launch();
const srv = await serve(repoRoot);
const results = {};
try {
  for (const side of sides) {
    const phone = args.includes("--mobile");
    const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, ...(phone ? { isMobile: true, hasTouch: true } : {}) });
    const page = await ctx.newPage(); page.setDefaultTimeout(0);
    page.on("pageerror", e => console.error("pageerror", e.message));
    page.on("console", m => { if (m.type() === "error" || m.text().startsWith("GLASS")) console.log(m.text().slice(0, 3000)); });
    await page.addInitScript(instrument);
    const q = new URLSearchParams(flag("query", ""));
    if (side === "before") q.set("glass", "0");
    if (road) q.set("m", String(shots[0].m || 600));
    await page.goto(srv.origin + "?" + q);
    await page.evaluate(boot, { road, width, height, minutes: shots[0].minutes || 840 });
    const extra = flag("eval", "");
    for (const s of shots) {
      if (extra) (results[s.id] ??= {})[side] = await page.evaluate(`(${readFileSync(extra, "utf8")})(${JSON.stringify(s)})`);
      else if (args.includes("--time")) (results[s.id] ??= {})[side] = await page.evaluate(s => window.time(s), s);
      else await page.evaluate(([s, side]) => window.shoot(s, side), [s, side]);
    }
    await ctx.close();
  }
  if (Object.keys(results).length) { mkdirSync(outDir, { recursive: true }); writeFileSync(path.join(outDir, "results.json"), JSON.stringify(results)); }
} finally { await browser.close(); srv.server.close(); }
process.exit(0);
