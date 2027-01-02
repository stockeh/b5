// Runs the surface GLSL in headless Chrome on synthetic height fields:
// compile checks, parallax and shadow direction, seam continuity, finite
// output, and texture reads per pixel.
//   node scripts/flagstaff/r5/surface-gpu.mjs [--json out.json] [--arm file.webp --depth 0.02]
import assert from "node:assert/strict";
import fs from "node:fs";
import { chromium } from "playwright-core";
import { load, sharp } from "./surface-load.mjs";

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i < 0 ? d : args[i + 1]; };
const { surfaceGlsl } = await load();

// Count every texture read.
const counted = src => `float r5Taps = 0.;
vec4 cntGrad(sampler2D t, vec2 p, vec2 a, vec2 b) { r5Taps += 1.; return textureGrad(t, p, a, b); }
vec4 cntLod(sampler2D t, vec2 p, float l) { r5Taps += 1.; return textureLod(t, p, l); }
vec4 cntGrad(highp sampler2DArray t, vec3 p, vec2 a, vec2 b) { r5Taps += 1.; return textureGrad(t, p, a, b); }
vec4 cntLod(highp sampler2DArray t, vec3 p, float l) { r5Taps += 1.; return textureLod(t, p, l); }
` + src.replaceAll("textureGrad(", "cntGrad(").replaceAll("textureLod(", "cntLod(");

const variants = {
  desktop: counted(surfaceGlsl()),
  mobile: counted(surfaceGlsl({ mobile: true })),
  reference: counted(surfaceGlsl({ steps: 32, shadowSteps: 16 }).replace(/clamp\(px \* [^,]+,/, "clamp(32.,").replace(/min\(1\., [\d.]+ \/ max\(px/, "min(1., 48. / max(px")),
  flat: counted(surfaceGlsl({ steps: 0, shadowSteps: 0, arrays: false, height: "b" })),
  twice: counted(surfaceGlsl() + surfaceGlsl()),
};

let real = null;
if (opt("--arm")) real = (await sharp()(opt("--arm")).resize(512, 512).ensureAlpha().raw().toBuffer()).toString("base64");

const browser = await chromium.launch({ channel: "chrome", args: process.platform === "linux" ? ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] : ["--enable-gpu"] });
let result;
try {
  const page = await browser.newPage();
  result = await page.evaluate(({ variants, real, depth }) => {
    const N = 256, T = 512;
    const canvas = document.createElement("canvas"); canvas.width = canvas.height = N;
    const gl = canvas.getContext("webgl2");
    gl.getExtension("EXT_color_buffer_float");
    const target = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, target);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, N, N);
    const fb = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, target, 0);

    const params = kind => {
      gl.generateMipmap(kind);
      gl.texParameteri(kind, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(kind, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(kind, gl.TEXTURE_WRAP_S, gl.REPEAT); gl.texParameteri(kind, gl.TEXTURE_WRAP_T, gl.REPEAT);
    };
    const make = fn => {
      const d = new Uint8Array(T * T * 4);
      for (let y = 0; y < T; y++) for (let x = 0; x < T; x++) d.set(fn((x + .5) / T, (y + .5) / T).map(v => Math.round(255 * Math.min(1, Math.max(0, v)))), (y * T + x) * 4);
      return d;
    };
    const tex2 = d => { const t = gl.createTexture(); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, t); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, T, T, 0, gl.RGBA, gl.UNSIGNED_BYTE, d); params(gl.TEXTURE_2D); return t; };
    const TAU = Math.PI * 2;
    // One ridge across u at u = .5, and a field of bumps.
    const ridge = make((u) => { const h = Math.abs(u - .5) < .05 ? .9 : .2; return [h, .8, h, 1]; });
    const bumps = make((u, v) => {
      const h = .5 + .22 * Math.sin(TAU * 5 * u + Math.sin(TAU * 3 * v)) * Math.sin(TAU * 4 * v) + .12 * Math.sin(TAU * (13 * u + 7 * v)) + .08 * Math.sin(TAU * (2 * u - v));
      return [.6 + .4 * h, .8, h, 1];
    });
    const field = real ? Uint8Array.from(atob(real), c => c.charCodeAt(0)) : bumps;
    const tRidge = tex2(ridge), tField = tex2(field), tFlat = tex2(make(() => [.8, .8, .9, 1]));
    const arr = gl.createTexture(); gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D_ARRAY, arr);
    const both = new Uint8Array(T * T * 8); both.set(ridge); both.set(field, T * T * 4);
    gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, gl.RGBA8, T, T, 2, 0, gl.RGBA, gl.UNSIGNED_BYTE, both); params(gl.TEXTURE_2D_ARRAY);

    const compile = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; };
    const vs = compile(gl.VERTEX_SHADER, `#version 300 es
      out vec2 st; void main(){ vec2 p = vec2((gl_VertexID<<1)&2, gl_VertexID&2); st = p; gl_Position = vec4(p*2.-1.,0.,1.); }`);
    const run = (variant, body, { tex = tField, scale = 1, origin = [0, 0], view = [0, 0, 1], light = [0, 0, 1], d = .05, fade = 1, aniso = 1 } = {}) => {
      const key = variant + body;
      run.cache ??= {};
      let p = run.cache[key];
      if (!p) {
        p = run.cache[key] = gl.createProgram();
        gl.attachShader(p, vs);
        gl.attachShader(p, compile(gl.FRAGMENT_SHADER, `#version 300 es
precision highp float; precision highp int; precision highp sampler2DArray;
in vec2 st; out vec4 o;
uniform sampler2D tex; uniform highp sampler2DArray arr;
uniform float scale, d, fade, aniso; uniform vec2 origin; uniform vec3 V, L;
${variants[variant]}
void main(){
  vec2 uv = origin + st * scale;
  vec2 dx = vec2(scale / ${N}., 0.), dy = vec2(0., scale / ${N}. * aniso);
  ${body}
}`));
        gl.linkProgram(p);
        if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
      }
      gl.useProgram(p);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, tex);
      const U = n => gl.getUniformLocation(p, n);
      gl.uniform1i(U("tex"), 0); gl.uniform1i(U("arr"), 1);
      gl.uniform1f(U("scale"), scale); gl.uniform1f(U("d"), d); gl.uniform1f(U("fade"), fade); gl.uniform1f(U("aniso"), aniso);
      gl.uniform2f(U("origin"), ...origin);
      const nz = v => { const l = Math.hypot(...v) || 1; return v.map(x => x / l); };
      gl.uniform3f(U("V"), ...nz(view)); gl.uniform3f(U("L"), ...nz(light));
      gl.viewport(0, 0, N, N); gl.drawArrays(gl.TRIANGLES, 0, 3);
      const px = new Float32Array(N * N * 4); gl.readPixels(0, 0, N, N, gl.RGBA, gl.FLOAT, px);
      return px;
    };
    const mean = (px, c) => { let s = 0; for (let i = c; i < px.length; i += 4) s += px[i]; return s / (N * N); };
    const at = (px, u, c, row = 128) => px[(row * N + Math.floor(u * N)) * 4 + c];
    const out = {};

    const plain = `R5Surface s = r5Plain(uv, dx, dy); vec4 a = r5Trace(tex, s, V, d, fade); o = vec4(s.offset, s.height, r5Shadow(tex, s, L, d));`;
    // Raised flat field: the hit moves toward the eye by 0.4 * depth * x/z.
    let px = run("desktop", plain, { tex: tFlat, view: [1, 0, 1], d: .05 });
    out.offset = at(px, .5, 0); out.offsetExpected = .4 * .05;
    px = run("desktop", plain, { tex: tFlat, view: [1, 0, 1], d: .05, fade: 0 });
    out.offsetFaded = at(px, .5, 0);
    // Light from +u: shadow falls on the -u side of the ridge.
    px = run("desktop", plain, { tex: tRidge, view: [0, .3, 1], light: [1, 0, .35], d: .1 });
    out.shadowLee = at(px, .43, 3); out.shadowSun = at(px, .57, 3); out.shadowTop = at(px, .5, 3);

    const full = `R5Surface s = r5Tiles(uv, dx, dy, 1.); vec4 a = r5Trace(tex, s, V, d, fade);
      float t0 = r5Taps; vec4 c = r5Sample(tex, s); vec3 n = r5Normal(tex, s); float t1 = r5Taps;
      float sh = r5Shadow(tex, s, L, d); o = vec4(t0, (t1 - t0) * .5, r5Taps - t1, sh);`;
    out.taps = {};
    for (const v of ["desktop", "mobile"]) for (const [name, cfg] of Object.entries({
      near: { scale: .5, view: [0, -1, .8], light: [1, .2, .35], d: depth },
      grazing: { scale: 1, aniso: 4, view: [0, -1, .3], light: [1, .2, .35], d: depth },
      faded: { scale: 4, view: [0, -1, .5], light: [1, .2, .35], d: depth, fade: 0 },
      far: { scale: 40, view: [0, -1, .5], light: [1, .2, .35], d: depth, fade: 0 },
    })) {
      px = run(v, full, cfg);
      out.taps[`${v}-${name}`] = { trace: +mean(px, 0).toFixed(2), perMap: +mean(px, 1).toFixed(2), shadow: +mean(px, 2).toFixed(2), shadowMean: +mean(px, 3).toFixed(3) };
    }

    // Accuracy against 32 steps, in texels of a 1024 map.
    const off = `R5Surface s = r5Plain(uv, dx, dy); r5Trace(tex, s, V, d, fade); o = vec4(s.offset, s.height, r5Taps);`;
    const cfg = { scale: .25, view: [.3, -1, .5], d: depth };
    const A = run("desktop", off, cfg), B = run("reference", off, cfg);
    let err = 0, mag = 0; for (let i = 0; i < A.length; i += 4) { err += Math.hypot(A[i] - B[i], A[i + 1] - B[i + 1]); mag += Math.hypot(B[i], B[i + 1]); }
    out.traceError = { meanTexels: +(err / (N * N) * 1024).toFixed(3), meanOffsetTexels: +(mag / (N * N) * 1024).toFixed(2) };

    // Continuity: a very smooth field sampled densely must not jump at cell borders.
    const smooth = tex2(make((u, v) => { const h = .5 + .3 * Math.sin(TAU * u) * Math.cos(TAU * v); return [h, .5 + .3 * Math.sin(TAU * v), h, 1]; }));
    px = run("desktop", `R5Surface s = r5Tiles(uv, dx, dy, 1.); o = r5Trace(tex, s, V, d, 0.);`, { tex: smooth, scale: 1.5 });
    let jump = 0; for (let y = 0; y < N; y++) for (let x = 1; x < N; x++) for (let c = 0; c < 2; c++) jump = Math.max(jump, Math.abs(px[(y * N + x) * 4 + c] - px[(y * N + x - 1) * 4 + c]));
    out.seamJump = +jump.toFixed(3);

    // Arrays match 2D.
    const arrBody = `R5Surface s = r5Tiles(uv, dx, dy, 1.); vec4 a = r5Trace(arr, 1., s, V, d, fade); o = vec4(a.b, r5Sample(arr, 1., s).r, r5Normal(arr, 1., s).x, r5Shadow(arr, 1., s, L, d) + r5Mean(arr, 1.).r);`;
    const flatBody = arrBody.replaceAll("arr, 1.,", "tex,").replace("arr, 1.)", "tex)");
    const c2 = { scale: 1, view: [.3, -1, .6], light: [1, 0, .3], d: depth };
    const P = run("desktop", arrBody, c2), Q = run("twice", flatBody, c2);
    let diff = 0; for (let i = 0; i < P.length; i++) diff = Math.max(diff, Math.abs(P[i] - Q[i]));
    out.arrayDiff = diff;

    // Rotated normals: a constant +x normal in texture space, turned.
    const tilt = tex2(make(() => [.8, .5, 1, 1]));
    px = run("desktop", `R5Surface s = r5Tiles(uv, dx, dy, 1.); vec3 n = r5Normal(tex, s);
      o = vec4(s.blend > 0. ? 0. : length(normalize(r5Turn(n.xy, s.ta.zw)) - vec2(1., 0.)), 0., 0., 1.);`, { tex: tilt, scale: 3 });
    let worst = 0; for (let i = 0; i < px.length; i += 4) worst = Math.max(worst, px[i]);
    out.normalTurnError = worst;

    // Frames.
    px = run("desktop", `mat3 f = r5Frame(vec3(0.,0.,1.), vec3(.01,0.,0.), vec3(0.,.01,0.), vec2(0.,.1), vec2(-.1,0.));
      mat3 g = r5Frame(vec3(0.,0.,1.), vec3(0.), vec3(0.), vec2(0.), vec2(0.));
      mat3 m = r5Frame(vec3(0.,1.,0.), vec3(0.,0.,1e-4), vec3(1e-4,0.,0.), vec2(1e-5,0.), vec2(0.,1e-5));
      o = vec4(length(f[0]-vec3(0.,-1.,0.)) + length(f[1]-vec3(1.,0.,0.)), length(m[0]-vec3(0.,0.,1.)) + length(m[1]-vec3(1.,0.,0.)),
        length(g[0]) + length(g[1]), length(r5Ground(vec3(0.,0.,1.), vec3(0.,1.,0.)) - vec3(0.,1.,0.)));`);
    out.frames = Array.from(px.slice(0, 4));

    // Degenerate and extreme input stays finite.
    let bad = 0;
    const stress = `R5Surface s = r5Tiles(uv, dx, dy, 1.); vec4 a = r5Trace(tex, s, V, d, fade, .3);
      vec3 n = r5Normal(tex, s); float sh = r5Shadow(tex, s, L, d);
      o = vec4(a.b + s.offset.x + s.offset.y + s.height, n.x + n.y + n.z, sh + r5Fade(3., vec2(3.)), r5MicroShadow(a.r, 0., 1.) + r5MicroShadow(0., 0., 1., 0.) + r5HeightBlend(a.b, .2, st.x, 0.) + r5SunVisibility(sh, .5));`;
    for (const v of ["desktop", "mobile", "flat"]) for (const c of [
      { scale: 0 }, { scale: 1, view: [1, 0, 0], light: [1, 0, 0] }, { scale: 1, view: [0, 0, -1], light: [0, 0, -1] },
      { scale: 1, view: [0, 0, 0], light: [0, 0, 0], d: 0 }, { scale: 2, origin: [-9000, 12000], view: [1, 1, .05], light: [-1, 0, .05], d: 5 },
      { scale: 5000, view: [1, 0, .5], light: [1, 0, .5] }, { scale: 1e-4, view: [1, 0, .5], light: [1, 0, .5] }, { scale: 1, aniso: 0, view: [1, 0, .5], light: [1, 0, .5] },
    ]) { px = run(v, stress, c); for (const x of px) if (!Number.isFinite(x)) bad++; }
    out.nonFinite = bad;
    return out;
  }, { variants, real, depth: Number(opt("--depth", .03)) });
} finally { await browser.close(); }

console.log(JSON.stringify(result, null, 1));
if (opt("--json")) fs.writeFileSync(opt("--json"), JSON.stringify(result, null, 1));
assert.ok(Math.abs(result.offset - result.offsetExpected) < .002, "parallax offset");
assert.equal(result.offsetFaded, 0);
assert.ok(result.shadowLee < .5 && result.shadowSun > .95 && result.shadowTop > .95, "shadow side");
assert.ok(result.arrayDiff < .02, "array overloads");
assert.ok(result.normalTurnError < .01, "normal rotation");
assert.ok(result.frames[0] < 1e-3 && result.frames[1] < 1e-3 && Math.abs(result.frames[2] - 2) < 1e-3 && result.frames[3] < 1e-3, "frames");
assert.ok(result.seamJump < .3, "seams are continuous");
assert.ok(result.traceError.meanTexels < 1, "trace accuracy");
assert.equal(result.nonFinite, 0);
console.log("surface gpu ok");
