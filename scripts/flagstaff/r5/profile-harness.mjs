// Serves this checkout to an isolated Chromium page and loads the viewer
// with the instrumentation in profile-page.js. No dev server is needed.
import { createServer } from "node:http";
import { existsSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const req = createRequire(path.join(process.cwd(), "package.json"));
const { chromium } = req("playwright-core");
const ts = req("typescript");

const types = { ".webp": "image/webp", ".jpg": "image/jpeg", ".png": "image/png", ".json": "application/json",
  ".glb": "model/gltf-binary", ".js": "text/javascript", ".mjs": "text/javascript", ".wasm": "application/wasm" };
const isFile = (f) => { try { return statSync(f).isFile(); } catch { return false; } };
const absolute = (out) => out.replace(/(from\s*|import\s*\(?\s*)(["'])(three\/addons\/|three\/examples\/jsm\/|three|@\/)/g, (_, a, q, s) =>
  a + q + (s === "three" ? "/node_modules/three/build/three.module.js" : s === "@/" ? "/" : "/node_modules/three/examples/jsm/"));

// Wrap one call expression `fn(...)` found after `anchor`.
function wrapCall(src, anchor, fn, wrapper) {
  const at = src.indexOf(anchor);
  if (at < 0) { console.warn("profile: hook not found:", anchor); return src; }
  const start = src.indexOf(fn + "(", at);
  let i = start + fn.length, depth = 0;
  for (; i < src.length; i++) {
    if (src[i] === "(") depth++;
    else if (src[i] === ")" && --depth === 0) break;
  }
  return src.slice(0, start) + wrapper(src.slice(start, i + 1)) + src.slice(i + 1);
}
const op = (name) => (call) => `__prof.op(${JSON.stringify(name)}, () => ${call})`;
const boot = (name) => (call) => `__prof.boot(${JSON.stringify(name)}, () => ${call})`;
function insertAfter(src, anchor, code) {
  if (!src.includes(anchor)) { console.warn("profile: hook not found:", anchor); return src; }
  return src.replace(anchor, anchor + "\n" + code);
}

const hooks = {
  "components/flagstaff/viewer.ts"(s) {
    s = insertAfter(s, "const renderer = new THREE.WebGLRenderer({ canvas, context: gl, ...attributes });", "__prof.attach(renderer);");
    s = insertAfter(s, "const layers: Layer[] = [];", "__prof.layers = layers; __prof.scene = scene;");
    const layerNames = { lighting: "lighting", terrain: "terrain", forest: "forest", outcrops: "rocks", signs: "signs", rails: "rails",
      houses: "houses", boulder: "boulder", verge: "verge", road: "road", prepareSunlight: "sunlight" };
    for (const [a, f] of [["survey(signal", "survey"], ["loadCarModel(signal", "loadCarModel"], ["readBoulder(signal", "readBoulder"],
      ["film(world", "film"], ["mountCar(world", "mountCar"], ["rearView(model", "rearView"], ["lighting(world", "lighting"],
      ["terrain(world", "terrain"], ["forest(world", "forest"], ["outcrops(world", "outcrops"], ["signs(world", "signs"],
      ["rails(world", "rails"], ["houses(world", "houses"], ["boulder(world", "boulder"], ["verge(world", "verge"],
      ["road(world", "road"], ["session(world", "session"], ["spray(world", "spray"], ["prepareSunlight(world", "prepareSunlight"],
      ["foliageShadows(scene", "foliageShadows"], ["car.assemble()", "car.assemble"], ["car.detail()", "car.detail"],
      ["surveySnow(world", "surveySnow"], ["frame.prime(true)", "frame.prime"], ["frame.prepare(", "frame.prepare"],
      ["warmDrive({", "warmDrive"], ["packer.compress(", "packer.compress"], ["renderer.initTexture(texture)", "renderer.initTexture"],
      ["driveAudio(world", "driveAudio"], ["roadPreview(world", "roadPreview"]])
      s = wrapCall(s, a, f, layerNames[f] ? (call) => `__prof.layer(${JSON.stringify(layerNames[f])}, () => ${call})` : boot(f));
    s = insertAfter(s, "const view = chase(world, drive.contact, car.model);",
      `__prof.world = world; __prof.car = car.model; __prof.carApi = car; __prof.film = frame; __prof.sun = sun; __prof.mirror = mirror;
       if (mirror) __prof.wrap(mirror, "render", "mirrors");`);
    for (const [a, f, n] of [["skyAt(minutes)", "skyAt", "sky position"], ["frame.updateShadows()", "frame.updateShadows", "ridge shadows"],
      ["car.update(state", "car.update", "car update"], ["view.update(state", "view.update", "camera"],
      ["car.updateVisibility()", "car.updateVisibility", "car visibility"], ["particles.update(state", "particles.update", "spray"],
      ["roadway.mark(state", "roadway.mark", "tire marks"], ["updateShadowMap(mode", "updateShadowMap", "shadow reuse check"],
      ["audio.frame(state", "audio.frame", "audio"], ["frame.render(state", "frame.render", "film render"],
      ["car.bake(cut)", "car.bake", "car panorama"], ["roadway.reflect()", "roadway.reflect", "road reflection"],
      ["position(mode, settings", "position", "update"]])
      s = wrapCall(s, a, f, op(n));
    s = s.replace("const rear = mirror?.aim(camera, seated);", `const rear = __prof.op("mirror aim", () => mirror?.aim(camera, seated));`);
    return s;
  },
  "components/flagstaff/lighting.ts"(s) {
    s = wrapCall(s, "mist.update();", "mist.update", op("mist"));
    s = wrapCall(s, "bindScene();\n      if (!chase", "bindScene", op("bind scene"));
    s = wrapCall(s, "blur.update(state", "blur.update", op("motion blur"));
    s = s.replace("mips?.render(target.width, target.height);", `__prof.op("mips", () => mips?.render(target.width, target.height));`);
    s = s.replace("occlusion?.render();\n      scattering", `__prof.op("ambient occlusion", () => occlusion?.render());\n      scattering`);
    s = s.replace("scattering?.render(target.width, target.height);", `__prof.op("airlight", () => scattering?.render(target.width, target.height));`);
    return s;
  },
  "components/flagstaff/car.ts"(s) {
    s = wrapCall(s, "instruments(state, readings);", "instruments", op("instruments"));
    s = wrapCall(s, "panorama.update(state", "panorama.update", op("panorama update"));
    s = wrapCall(s, "rig.update(state, ground, world", "rig.update", op("rig"));
    s = wrapCall(s, "lights.update(headlights", "lights.update", op("headlamps"));
    s = wrapCall(s, "batch(model, body);", "batch", boot("car batch"));
    s = wrapCall(s, "rig.prepare();\n      if", "rig.prepare", boot("car rig.prepare"));
    s = wrapCall(s, "carLod(model", "carLod", boot("carLod"));
    s = wrapCall(s, "carMerge(model", "carMerge", boot("carMerge"));
    s = wrapCall(s, "rearOcclusion(model, world", "rearOcclusion", boot("rearOcclusion"));
    s = wrapCall(s, "carBody(model)", "carBody", boot("carBody"));
    s = s.replace("lod?.update(damaged, probe.uniforms.drivingSeat.value);", `__prof.op("car lod", () => lod?.update(damaged, probe.uniforms.drivingSeat.value));`);
    s = s.replace("merged?.update(!damaged, probe.uniforms.drivingSeat.value);", `__prof.op("car merge", () => merged?.update(!damaged, probe.uniforms.drivingSeat.value));`);
    return s;
  },
};

export async function serve({ repo = process.cwd(), width = 1600, height = 900, instrument = true, extraHooks = {} } = {}) {
  const html = `<!doctype html><meta charset=utf-8><style>html,body{margin:0;overflow:hidden;background:#000}#f,canvas{display:block;width:${width}px;height:${height}px}</style>
<script>window.process={env:{NODE_ENV:"production"}};</script>
<script type="importmap">{"imports":{"three":"/node_modules/three/build/three.module.js","three/addons/":"/node_modules/three/examples/jsm/","three/examples/jsm/":"/node_modules/three/examples/jsm/","@/":"/"}}</script>
<div id=f><canvas></canvas></div>`;
  const cache = new Map();
  const transpile = (file, name) => {
    const stamp = statSync(file).mtimeMs;
    const hit = cache.get(file);
    if (hit && hit.stamp === stamp) return hit.out;
    let src = readFileSync(file, "utf8");
    src = src.replace(/(import\s+[\w*{}\s,]+\s+from\s+["'][^"']+\.json["'])\s+(?:with|assert)\s*\{[^}]*\}/g, "$1");
    if (instrument && hooks[name]) src = hooks[name](src);
    if (extraHooks[name]) src = extraHooks[name](src);
    const out = absolute(ts.transpileModule(src, { fileName: file, compilerOptions: {
      target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX, isolatedModules: true } }).outputText);
    cache.set(file, { stamp, out });
    return out;
  };
  const server = createServer((rq, rs) => {
    try {
      const name = decodeURIComponent(new URL(rq.url, "http://x").pathname).slice(1);
      const send = (body, type, code = 200) => { rs.writeHead(code, { "content-type": type, "cache-control": "no-store", "cross-origin-opener-policy": "same-origin", "cross-origin-embedder-policy": "require-corp" }); rs.end(body); };
      if (!name) return send(html, "text/html");
      if (name === "favicon.ico") return send("", "text/plain", 204);
      const file = path.join(repo, name), pub = path.join(repo, "public", name);
      if (!file.startsWith(repo + path.sep)) return send("", "text/plain", 403);
      if (isFile(pub)) return send(readFileSync(pub), types[path.extname(pub)] || "application/octet-stream");
      if (name.endsWith(".json") && isFile(file)) return send("export default " + readFileSync(file, "utf8"), "text/javascript");
      if (name.includes("/examples/jsm/") && name.endsWith(".js") && isFile(file)) return send(absolute(readFileSync(file, "utf8")), "text/javascript");
      if (name.endsWith(".ts") && isFile(file)) return send(transpile(file, name), "text/javascript");
      if (isFile(file)) return send(readFileSync(file), types[path.extname(file)] || "application/octet-stream");
      for (const ext of [".ts", ".tsx", "/index.ts"]) if (isFile(file + ext)) return send(transpile(file + ext, name + ext), "text/javascript");
      console.error("404 /" + name);
      send("not found", "text/plain", 404);
    } catch (e) { console.error(e); rs.writeHead(500); rs.end(String(e)); }
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { server, origin: `http://127.0.0.1:${server.address().port}/`, close() { server.close(); server.closeAllConnections?.(); } };
}

export async function launch({ software = process.platform === "linux", mesa = false } = {}) {
  const args = ["--mute-audio", "--ignore-gpu-blocklist", "--enable-precise-memory-info", "--disable-background-timer-throttling",
    "--disable-renderer-backgrounding", "--disable-frame-rate-limit", "--disable-gpu-vsync", "--js-flags=--expose-gc", "--enable-gpu"];
  if (mesa) args.push("--use-gl=angle", "--use-angle=gl");
  else if (software) args.push("--use-angle=vulkan", "--enable-features=Vulkan");
  const exe = process.env.CHROME_PATH || ["/usr/local/bin/google-chrome", "/usr/bin/google-chrome"].find(existsSync);
  return chromium.launch({ ...(exe ? { executablePath: exe } : { channel: "chrome" }), headless: true, args });
}

export async function open(browser, srv, { query = "display=0", width = 1600, height = 900, skip = process.platform === "linux",
  minutes = 1007, mobile = false, beforeBoot, meter = true, noBptc = skip } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, ...(mobile ? { isMobile: true, hasTouch: true } : {}) });
  const page = await ctx.newPage();
  page.setDefaultTimeout(0);
  const errors = [];
  page.on("pageerror", (e) => { errors.push(e.message); console.error("pageerror:", e.message); });
  page.on("console", (m) => {
    if (m.type() === "error" && !/AudioContext|autoplay/i.test(m.text())) { errors.push(m.text().slice(0, 1500)); console.error("console:", m.text().slice(0, 1500)); }
    else if (m.type() === "warning" && !/GPU stall|AudioContext|WebGL|GL Driver|X4122/.test(m.text())) console.warn("warning:", m.text().slice(0, 400));
    else if (m.text().startsWith("[p]")) console.log(m.text());
  });
  await page.addInitScript(`window.__profileConfig=${JSON.stringify({ skip, noBptc })};\n` + readFileSync(path.join(here, "profile-page.js"), "utf8"));
  const cdp = await ctx.newCDPSession(page);
  await page.goto(srv.origin + "?" + query);
  if (beforeBoot) await beforeBoot({ page, cdp });
  const info = await page.evaluate(async ({ minutes, mobile, meter }) => {
    const { createViewer } = await import("/components/flagstaff/viewer");
    const P = window.__prof;
    const t0 = performance.now();
    const steps = [];
    const progress = meter ? { mobile, bytes() {}, omit() {}, stop() {}, plan(t) { P.plan = t; }, work() {}, finish() {},
      stage: (id) => steps.push(["stage", id, performance.now()]), step: (id) => steps.push(["step", id, performance.now()]),
      done: (id) => steps.push(["done", id, performance.now()]) } : undefined;
    const viewer = await createViewer(document.querySelector("canvas"), new AbortController().signal, progress, { fov: 60, driverFov: 48, minutes });
    const t1 = performance.now();
    P.setup(viewer);
    P.steps = steps; P.t0 = t0; P.t1 = t1;
    const gl = P.renderer.getContext();
    const ext = gl.getExtension("WEBGL_debug_renderer_info");
    return { loadMs: Math.round(t1 - t0), renderer: ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : "", programs: P.renderer.info.programs.length,
      size: [viewer.canvas.width, viewer.canvas.height] };
  }, { minutes, mobile, meter });
  return { ctx, page, cdp, info, errors };
}
