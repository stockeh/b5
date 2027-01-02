// Renders before/after views of the surface module in headless Chrome.
//   node scripts/flagstaff/r5/surface-preview.mjs <outdir> [--size 640x400] [--only id,id] [--sets dir]
// CC0 Poly Haven scans are fetched once into build/r5s.
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { chromium } from "playwright-core";
import * as THREE from "three";
import { load, sharp as loadSharp } from "./surface-load.mjs";

const sharp = loadSharp();
const args = process.argv.slice(2);
const out = args[0] ?? "build/r5s/out";
const opt = (k, d) => { const i = args.indexOf(k); return i < 0 ? d : args[i + 1]; };
const [W, H] = opt("--size", "640x400").split("x").map(Number);
const only = opt("--only", "")?.split(",").filter(Boolean);
fs.mkdirSync(out, { recursive: true });
const cache = "build/r5s";
fs.mkdirSync(cache, { recursive: true });

// --sets <dir> reads <id>-{color,normal,arm}.webp with an index.json of
// { sets: [{ id, tileMetres, depthMetres, preset, rotation, meanAo }] }.
const dir = opt("--sets", "");
const index = dir ? Object.fromEntries(JSON.parse(fs.readFileSync(`${dir}/index.json`, "utf8")).sets.map(e => [e.id, e])) : {};
const sets = { rocky_gravel: 1.81, rock_face_03: 2.7, pine_bark: 2, forest_ground_04: 3.15 };
const pick = (id, fallback) => index[id] ? id : fallback;
const views = [
  { id: "scree", title: "Scree, relief and shadows only", plain: true, set: pick("scree", "rocky_gravel"), preset: "gravel", kind: "ground", eye: [0, .9, 0], aim: [0, 0, -1.8], sun: [-.9, .32, -.25] },
  { id: "gravel", title: "Gravel, relief and shadows only", plain: true, set: pick("gravel-crushed", "rocky_gravel"), preset: "gravel", kind: "ground", eye: [0, .7, 0], aim: [0, 0, -1.4], sun: [.9, .3, -.3] },
  { id: "tiling", title: "Forest floor from above, full effect", set: pick("forest-soil", "forest_ground_04"), preset: "soil", kind: "ground", eye: [0, 9, 0], aim: [0, 0, -11], sun: [.7, .6, .3] },
  { id: "rock", title: "Rock face, full effect", set: pick("rock-upper", "rock_face_03"), preset: "rock", kind: "wall", eye: [-1.6, 0, 1.5], aim: [.6, .1, 0], sun: [.85, .4, .32] },
  { id: "cliff", title: "Cliff, relief and shadows only", plain: true, set: pick("cliff-fractured", "rock_face_03"), preset: "rock", kind: "wall", eye: [-4, 0, 4.5], aim: [1.5, .3, 0], sun: [.85, .4, .32] },
  { id: "bark", title: "Pine trunk, relief and shadows only", plain: true, set: pick("bark-ponderosa", "pine_bark"), preset: "bark", kind: "trunk", eye: [0, 0, 1.4], aim: [0, .1, 0], sun: [-.85, .35, .4] },
  { id: "litter", title: "Forest litter, full effect", set: pick("forest-litter", "forest_ground_04"), preset: "soil", kind: "ground", eye: [0, .8, 0], aim: [0, 0, -1.5], sun: [.9, .3, -.3] },
  { id: "distance", title: "Scree toward the horizon, full effect", set: pick("scree", "rocky_gravel"), preset: "gravel", kind: "ground", eye: [0, 1.6, 0], aim: [0, 0, -7], sun: [-.6, .3, -.7] },
];
const chosen = only.length ? only.map(id => views.find(v => v.id === id)).filter(Boolean) : views;

async function fetchSet(id) {
  if (index[id]) {
    const e = index[id];
    return { tile: e.tileMetres, files: ["color", "normal", "arm"].map(m => `/s/${id}-${m}.webp`),
      opts: { preset: e.preset, depth: e.depthMetres, rotation: e.rotation, aoMean: e.meanAo } };
  }
  const file = n => `${cache}/${id}-${n}.jpg`;
  const want = [["Diffuse", "color"], ["nor_gl", "normal"], ["arm", "arm"], ["Displacement", "disp"]];
  if (want.some(([, n]) => !fs.existsSync(file(n)))) {
    const j = await (await fetch(`https://api.polyhaven.com/files/${id}`)).json();
    for (const [k, n] of want) fs.writeFileSync(file(n), Buffer.from(await (await fetch(j[k]["1k"].jpg.url)).arrayBuffer()));
  }
  const packed = `${cache}/${id}-packed.png`;
  if (!fs.existsSync(packed)) {
    const raw = f => sharp(f).resize(1024, 1024).toColourspace("srgb").removeAlpha().raw().toBuffer();
    const arm = await raw(file("arm")), disp = await raw(file("disp"));
    const hs = [];
    for (let i = 0; i < disp.length; i += 3 * 7) hs.push(disp[i]);
    hs.sort((a, b) => a - b);
    const lo = hs[Math.floor(hs.length * .01)], hi = hs[Math.floor(hs.length * .99)];
    // Stretch the 1st..99th percentile over 0.05..0.95.
    for (let i = 0; i < arm.length; i += 3) arm[i + 2] = Math.round(255 * Math.min(1, Math.max(0, .05 + .9 * (disp[i] - lo) / Math.max(1, hi - lo))));
    await sharp(arm, { raw: { width: 1024, height: 1024, channels: 3 } }).png().toFile(packed);
  }
  return { tile: sets[id], files: [`/t/${id}-color.jpg`, `/t/${id}-normal.jpg`, `/t/${id}-packed.png`], opts: {} };
}

const surface = await load();
const extra = JSON.parse(opt("--opts", "{}"));
const jobs = [];
for (const v of chosen) {
  const set = await fetchSet(v.set);
  for (const on of [false, true]) {
    const t = () => new THREE.Texture();
    const arm = t();
    const m = new THREE.MeshStandardMaterial({ map: t(), normalMap: t(), roughnessMap: arm, aoMap: arm });
    surface.surfaceMaterial(m, { preset: v.preset, tileMetres: set.tile, enabled: on, ...set.opts, ...extra });
    const shader = { uniforms: {}, vertexShader: THREE.ShaderLib.standard.vertexShader, fragmentShader: THREE.ShaderLib.standard.fragmentShader };
    m.onBeforeCompile(shader, null);
    // Relief-only views keep the original layout so both sides line up.
    const fragmentShader = v.plain ? shader.fragmentShader.replace(/r5Tiles\(vMapUv, r5dx, r5dy, [^)]*\)/, "r5Plain(vMapUv, r5dx, r5dy)") : shader.fragmentShader;
    jobs.push({ ...v, on, tile: set.tile, files: set.files, fragmentShader });
  }
}

const page = `<!doctype html><body style="margin:0"><script type="importmap">{"imports":{"three":"/three/build/three.module.js"}}</script>
<script type="module">
import * as THREE from "three";
const r = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
r.setSize(${W}, ${H}); r.toneMapping = THREE.ACESFilmicToneMapping; r.toneMappingExposure = 1.1;
document.body.appendChild(r.domElement);
window.errors = [];
r.debug.onShaderError = (gl, p, vs, fs) => window.errors.push(gl.getShaderInfoLog(fs) || gl.getProgramInfoLog(p));
const tex = {};
async function get(url, srgb) {
  if (tex[url]) return tex[url];
  const t = await new THREE.TextureLoader().loadAsync(url);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 8;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  return tex[url] = t;
}
window.shot = async j => {
  const [map, normalMap, arm] = await Promise.all(j.files.map((f, i) => get(f, i === 0)));
  const m = new THREE.MeshStandardMaterial({ map, normalMap, roughnessMap: arm, aoMap: arm });
  m.onBeforeCompile = s => { s.fragmentShader = j.fragmentShader; };
  m.customProgramCacheKey = () => j.fragmentShader;
  let g;
  const scale = (g, a, b) => { const uv = g.attributes.uv; for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * a + 3.3, uv.getY(i) * b + 1.7); return g; };
  if (j.kind === "ground") g = scale(new THREE.PlaneGeometry(200, 200).rotateX(-Math.PI / 2), 200 / j.tile, 200 / j.tile);
  if (j.kind === "wall") g = scale(new THREE.PlaneGeometry(60, 60), 60 / j.tile, 60 / j.tile);
  if (j.kind === "trunk") g = scale(new THREE.CylinderGeometry(.32, .32, 6, 64, 1, true), 1, 6 / j.tile);
  const scene = new THREE.Scene(); scene.background = new THREE.Color(.55, .65, .8);
  scene.add(new THREE.Mesh(g, m));
  const sun = new THREE.DirectionalLight(new THREE.Color(1, .93, .84), 3.2); sun.position.set(...j.sun); scene.add(sun);
  scene.add(new THREE.HemisphereLight(new THREE.Color(.75, .85, 1), new THREE.Color(.3, .26, .22), 1.3));
  const cam = new THREE.PerspectiveCamera(50, ${W / H}, .05, 300); cam.position.set(...j.eye); cam.lookAt(...j.aim);
  r.render(scene, cam);
  g.dispose(); m.dispose();
  return r.domElement.toDataURL("image/png");
};
window.ready = true;
</script>`;

const server = http.createServer((q, s) => {
  const u = decodeURIComponent(q.url);
  if (u === "/favicon.ico") { s.statusCode = 204; return s.end(); }
  if (u === "/") { s.setHeader("content-type", "text/html"); return s.end(page); }
  const file = u.startsWith("/three/") ? path.join("node_modules/three", u.slice(7)) : u.startsWith("/t/") ? path.join(cache, path.basename(u)) : u.startsWith("/s/") && dir ? path.join(dir, path.basename(u)) : null;
  if (!file || !fs.existsSync(file)) { s.statusCode = 404; return s.end(); }
  s.setHeader("content-type", file.endsWith(".js") ? "text/javascript" : { ".png": "image/png", ".webp": "image/webp" }[path.extname(file)] ?? "image/jpeg");
  s.end(fs.readFileSync(file));
}).listen(0);
const browser = await chromium.launch({ channel: "chrome", args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
try {
  const tab = await browser.newPage({ viewport: { width: W, height: H } });
  tab.on("pageerror", e => console.error(e));
  tab.on("console", m => { if (m.type() === "error") console.error(m.text().slice(0, 2000)); });
  await tab.goto(`http://localhost:${server.address().port}/`);
  await tab.waitForFunction("window.ready");
  const shots = [];
  for (const j of jobs) {
    const t0 = performance.now();
    const url = await tab.evaluate(j => window.shot(j), j);
    const errors = await tab.evaluate("window.errors");
    if (errors.length) throw new Error(errors.join("\n"));
    const buf = Buffer.from(url.split(",")[1], "base64");
    fs.writeFileSync(`${out}/${j.id}-${j.on ? "after" : "before"}.png`, buf);
    shots.push(buf);
    console.log(j.id, j.on ? "after" : "before", Math.round(performance.now() - t0), "ms");
  }
  const label = (text, x, y) => `<rect x="${x}" y="${y}" width="${text.length * 8.6 + 16}" height="24" fill="black" fill-opacity=".6"/><text x="${x + 8}" y="${y + 17}" font-family="DejaVu Sans, sans-serif" font-size="15" fill="white">${text}</text>`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${2 * W}" height="${chosen.length * H}">${chosen.map((v, i) => label(v.title + ": before", 0, i * H) + label("after", W, i * H)).join("")}</svg>`;
  await sharp({ create: { width: 2 * W, height: chosen.length * H, channels: 3, background: "#000" } })
    .composite([...shots.map((input, i) => ({ input, left: (i % 2) * W, top: (i >> 1) * H })), { input: Buffer.from(svg), left: 0, top: 0 }])
    .jpeg({ quality: 88 }).toFile(`${out}/compare.jpg`);
} finally { await browser.close(); server.close(); }
