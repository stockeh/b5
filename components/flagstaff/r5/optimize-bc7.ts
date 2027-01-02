import * as THREE from "three";

// Block-compresses round 5 PBR maps on the GPU to a quarter of the
// memory of RGBA8. Colour uses BC7 mode 6. Packed data maps also try
// mode 5, which gives one channel its own endpoints. Normals use BC5 and
// keep only X and Y. Readback is asynchronous, so several maps encode
// without stalling the page.

const vertex = `#version 300 es
void main() { gl_Position = vec4(vec2((gl_VertexID << 1) & 2, gl_VertexID & 2) * 2. - 1., 0., 1.); }`;

const fragment = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
uniform sampler2D source;
uniform int levels;
uniform ivec4 layoutOf[16]; // x, y, blocks across, blocks down
layout(location = 0) out uvec4 block;

const float weights[16] = float[16](0., 4., 9., 13., 17., 21., 26., 30., 34., 38., 43., 47., 51., 55., 60., 64.);

uniform bool srgb;
uniform bool split;
vec3 encode(vec3 c) {
  if (!srgb) return c * 255.;
  return mix(c * 12.92, 1.055 * pow(c, vec3(1. / 2.4)) - .055, step(.0031308, c)) * 255.;
}

uvec4 bits;
void put(int at, uint v) {
  int w = at >> 5, s = at & 31;
  bits[w] |= v << uint(s);
  if (s > 0 && w < 3) bits[w + 1] |= v >> uint(32 - s);
}

// Nearest endpoint for a given low bit.
vec3 quantize(vec3 e, float p) { return clamp(floor((e - p) * .5 + .5), 0., 127.) * 2. + p; }

vec3 fit(vec3 e, out float p) {
  vec3 a = quantize(e, 0.), b = quantize(e, 1.);
  vec3 da = a - e, db = b - e;
  // Alpha shares the low bit. Prefer 1, which keeps it at exactly 255.
  p = dot(da, da) + 1. < dot(db, db) ? 0. : 1.;
  return p > .5 ? b : a;
}

// Mode 5 gives one channel its own endpoints, which suits packed data
// whose channels vary independently.
const float w2[4] = float[4](0., 21., 43., 64.);
vec3 q7(vec3 e) { return clamp(floor(e * .5), 0., 127.); }
vec3 x7(vec3 q) { return q * 2. + floor(q / 64.); }

float mode5(vec3 c[16], int rot, out uvec4 outBits) {
  vec3 v[16]; float a[16];
  vec3 lo = vec3(255.), hi = vec3(0.); float alo = 255., ahi = 0.;
  for (int i = 0; i < 16; i++) {
    vec3 t = c[i]; float h = t[rot]; t[rot] = 255.;
    v[i] = t; a[i] = h; lo = min(lo, t); hi = max(hi, t); alo = min(alo, h); ahi = max(ahi, h);
  }
  // Orient the second free axis by its covariance with the first.
  int i0 = rot == 0 ? 1 : 0, i1 = rot == 2 ? 1 : 2;
  vec3 mid = (lo + hi) * .5; float cov = 0.;
  for (int i = 0; i < 16; i++) cov += (v[i][i0] - mid[i0]) * (v[i][i1] - mid[i1]);
  vec3 e0 = lo, e1 = hi;
  if (cov < 0.) { e0[i1] = hi[i1]; e1[i1] = lo[i1]; }
  vec3 q0 = q7(e0), q1 = q7(e1), p0 = x7(q0), p1 = x7(q1), span = p1 - p0;
  float k = 1. / max(dot(span, span), 1e-6), ka = 1. / max(ahi - alo, 1e-6);
  uint ci = 0u, ai = 0u; float err = 0.;
  int c0 = int(clamp(floor(dot(v[0] - p0, span) * k * 3. + .5), 0., 3.));
  int a0 = int(clamp(floor((a[0] - alo) * ka * 3. + .5), 0., 3.));
  bool cf = c0 > 1, af = a0 > 1;
  for (int i = 0; i < 16; i++) {
    int j = int(clamp(floor(dot(v[i] - p0, span) * k * 3. + .5), 0., 3.));
    int m = int(clamp(floor((a[i] - alo) * ka * 3. + .5), 0., 3.));
    vec3 d = mix(p0, p1, w2[j] / 64.) - v[i]; d[rot] = 0.;
    float e = mix(alo, ahi, w2[m] / 64.) - a[i];
    err += dot(d, d) + e * e;
    ci |= uint(cf ? 3 - j : j) << uint(2 * i);
    ai |= uint(af ? 3 - m : m) << uint(2 * i);
  }
  if (cf) { vec3 t = q0; q0 = q1; q1 = t; }
  if (af) { float t = alo; alo = ahi; ahi = t; }
  bits = uvec4(0x20u, 0u, 0u, 0u);
  put(6, uint(rot + 1));
  uvec3 A = uvec3(q0), B = uvec3(q1);
  put(8, A.r); put(15, B.r); put(22, A.g); put(29, B.g); put(36, A.b); put(43, B.b);
  put(50, uint(alo)); put(58, uint(ahi));
  ci >>= 1u; ai >>= 1u;
  put(66, ci & 0xffffu); put(82, ci >> 16u);
  put(97, ai & 0xffffu); put(113, ai >> 16u);
  outBits = bits;
  return err;
}

uniform bool rg;
// One BC4 channel: two endpoints and sixteen 3-bit indices.
uvec2 bc4(float v[16]) {
  float lo = 255., hi = 0.;
  for (int i = 0; i < 16; i++) { lo = min(lo, v[i]); hi = max(hi, v[i]); }
  lo = floor(lo + .5); hi = floor(hi + .5);
  for (int pass = 0; pass < 2; pass++) {
    float k = 7. / max(hi - lo, 1e-6), aa = 0., ab = 0., bb = 0., ax = 0., bx = 0.;
    for (int i = 0; i < 16; i++) {
      float b = clamp(floor((v[i] - lo) * k + .5), 0., 7.) / 7., a = 1. - b;
      aa += a * a; ab += a * b; bb += b * b; ax += a * v[i]; bx += b * v[i];
    }
    float det = aa * bb - ab * ab;
    if (det < 1e-3) break;
    lo = clamp(floor((bb * ax - ab * bx) / det + .5), 0., 255.);
    hi = clamp(floor((aa * bx - ab * ax) / det + .5), 0., 255.);
  }
  if (hi <= lo) return uvec2(uint(hi) | (uint(hi) << 8u), 0u);
  float k = 7. / (hi - lo);
  uvec2 o = uvec2(uint(hi) | (uint(lo) << 8u), 0u);
  for (int i = 0; i < 16; i++) {
    int j = int(clamp(floor((hi - v[i]) * k + .5), 0., 7.));
    uint c = uint(j == 0 ? 0 : j == 7 ? 1 : j + 1);
    int at = 16 + 3 * i;
    if (at < 32) { o.x |= c << uint(at); if (at > 29) o.y |= c >> uint(32 - at); }
    else o.y |= c << uint(at - 32);
  }
  return o;
}

void main() {
  ivec2 at = ivec2(gl_FragCoord.xy);
  int level = -1;
  for (int l = 0; l < levels; l++) {
    ivec2 o = at - layoutOf[l].xy;
    if (all(greaterThanEqual(o, ivec2(0))) && all(lessThan(o, layoutOf[l].zw))) { level = l; at = o; break; }
  }
  if (level < 0) { block = uvec4(0u); return; }
  ivec2 top = textureSize(source, level) - 1;
  vec3 c[16];
  vec3 mean = vec3(0.);
  for (int i = 0; i < 16; i++) {
    c[i] = encode(texelFetch(source, min(at * 4 + ivec2(i & 3, i >> 2), top), level).rgb);
    mean += c[i];
  }
  mean /= 16.;
  if (rg) {
    float r[16], g[16];
    for (int i = 0; i < 16; i++) { r[i] = c[i].r; g[i] = c[i].g; }
    block = uvec4(bc4(r), bc4(g));
    return;
  }

  // Principal axis by power iteration on the covariance.
  vec3 d = vec3(0.), o = vec3(0.);
  for (int i = 0; i < 16; i++) { vec3 v = c[i] - mean; d += v * v; o += v.xxy * v.yzz; }
  mat3 cov = mat3(d.x, o.x, o.y, o.x, d.y, o.z, o.y, o.z, d.z);
  vec3 axis = d.x >= d.y && d.x >= d.z ? cov[0] : d.y >= d.z ? cov[1] : cov[2];
  for (int i = 0; i < 6; i++) { float n = dot(axis, axis); axis = n > 1e-8 ? cov * (axis * inversesqrt(n)) : vec3(0.); }
  float n = length(axis);
  axis = n > 1e-4 ? axis / n : vec3(.57735);
  float lo = 1e9, hi = -1e9;
  for (int i = 0; i < 16; i++) { float t = dot(c[i] - mean, axis); lo = min(lo, t); hi = max(hi, t); }
  vec3 e0 = mean + axis * lo, e1 = mean + axis * hi;

  float p0, p1;
  vec3 q0 = fit(e0, p0), q1 = fit(e1, p1);
  int index[16];
  for (int pass = 0; pass < 3; pass++) {
    vec3 span = q1 - q0;
    float k = 1. / max(dot(span, span), 1e-6);
    float aa = 0., ab = 0., bb = 0.;
    vec3 ax = vec3(0.), bx = vec3(0.);
    for (int i = 0; i < 16; i++) {
      int j = int(clamp(floor(dot(c[i] - q0, span) * k * 15. + .5), 0., 15.));
      index[i] = j;
      float b = weights[j] / 64., a = 1. - b;
      aa += a * a; ab += a * b; bb += b * b; ax += a * c[i]; bx += b * c[i];
    }
    if (pass == 2) break;
    // Least-squares refit of both endpoints.
    float det = aa * bb - ab * ab;
    if (det < 1e-3) break;
    e0 = clamp((bb * ax - ab * bx) / det, 0., 255.);
    e1 = clamp((aa * bx - ab * ax) / det, 0., 255.);
    q0 = fit(e0, p0); q1 = fit(e1, p1);
  }
  if (split) {
    float best = 0.;
    for (int i = 0; i < 16; i++) { vec3 d = mix(q0, q1, weights[index[i]] / 64.) - c[i]; best += dot(d, d); }
    uvec4 pick = uvec4(0u); bool other = false;
    for (int r = 0; r < 3; r++) { uvec4 b; float e = mode5(c, r, b); if (e < best) { best = e; pick = b; other = true; } }
    if (other) { block = pick; return; }
  }
  // The first weight stores three bits, so it must be below eight.
  bool flip = index[0] > 7;
  if (flip) { vec3 t = q0; q0 = q1; q1 = t; float s = p0; p0 = p1; p1 = s; }

  bits = uvec4(0x40u, 0u, 0u, 0u);
  uvec3 a = uvec3(q0) >> 1u, b = uvec3(q1) >> 1u;
  put(7, a.r); put(14, b.r); put(21, a.g); put(28, b.g); put(35, a.b); put(42, b.b);
  put(49, 127u); put(56, 127u); put(63, uint(p0)); put(64, uint(p1));
  uint mask = flip ? 15u : 0u;
  put(65, uint(index[0]) ^ mask);
  for (int i = 1; i < 16; i++) put(64 + 4 * i, uint(index[i]) ^ mask);
  block = bits;
}`;

export type R5Kind = "color" | "normal" | "arm";
export interface R5Level { data: Uint8Array; width: number; height: number }

export function r5Encoder(renderer: THREE.WebGLRenderer) {
  if (!renderer.extensions.has("EXT_texture_compression_bptc") || !renderer.extensions.has("EXT_texture_compression_rgtc")) return undefined;
  const gl = renderer.getContext() as WebGL2RenderingContext;
  const program = gl.createProgram()!;
  for (const [type, code] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, code);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  const vao = gl.createVertexArray(), framebuffer = gl.createFramebuffer(), atlas = gl.createTexture();
  let atlasW = 0, atlasH = 0, ready = false;

  async function encode(image: ImageBitmap, kind: R5Kind): Promise<R5Level[]> {
    const { width, height } = image;
    if (!ready) {
      const linked = gl.getProgramParameter(program, gl.LINK_STATUS);
      const log = (gl.getAttachedShaders(program) ?? []).map(shader => {
        const text = linked ? "" : gl.getShaderInfoLog(shader);
        gl.deleteShader(shader);
        return text;
      }).join("");
      if (!linked) throw new Error(log || gl.getProgramInfoLog(program) || "Block encoder");
      ready = true;
    }
    const levels = Math.floor(Math.log2(Math.max(width, height))) + 1;
    const chain = Array.from({ length: levels }, (_, l) => {
      const w = Math.max(1, width >> l), h = Math.max(1, height >> l);
      return { w, h, bw: Math.ceil(w / 4), bh: Math.ceil(h / 4), x: 0, y: 0 };
    });
    let x = 0, strip = 0;
    for (const m of chain.slice(1)) { m.x = x; m.y = chain[0].bh; x += m.bw; strip = Math.max(strip, m.bh); }
    const W = Math.max(chain[0].bw, x), H = chain[0].bh + strip;
    const layout = new Int32Array(64);
    chain.forEach((m, l) => layout.set([m.x, m.y, m.bw, m.bh], 4 * l));
    const packed = new Uint32Array(W * H * 4);
    const source = gl.createTexture(), buffer = gl.createBuffer();
    let fence: WebGLSync | null = null;
    try {
      try {
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, source);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
        gl.texStorage2D(gl.TEXTURE_2D, levels, kind === "color" ? gl.SRGB8_ALPHA8 : gl.RGBA8, width, height);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, image);
        gl.generateMipmap(gl.TEXTURE_2D);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST_MIPMAP_NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, atlas);
        if (W > atlasW || H > atlasH) {
          atlasW = Math.max(W, atlasW); atlasH = Math.max(H, atlasH);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32UI, atlasW, atlasH, 0, gl.RGBA_INTEGER, gl.UNSIGNED_INT, null);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        }
        gl.bindTexture(gl.TEXTURE_2D, null);
        gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, atlas, 0);
        if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error("Block encoder target");
        gl.useProgram(program);
        gl.uniform1i(gl.getUniformLocation(program, "levels"), levels);
        gl.uniform4iv(gl.getUniformLocation(program, "layoutOf"), layout);
        gl.uniform1i(gl.getUniformLocation(program, "srgb"), kind === "color" ? 1 : 0);
        gl.uniform1i(gl.getUniformLocation(program, "split"), kind === "arm" ? 1 : 0);
        gl.uniform1i(gl.getUniformLocation(program, "rg"), kind === "normal" ? 1 : 0);
        gl.bindVertexArray(vao);
        gl.viewport(0, 0, W, H);
        gl.disable(gl.SCISSOR_TEST); gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND); gl.disable(gl.CULL_FACE);
        gl.colorMask(true, true, true, true);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buffer);
        gl.bufferData(gl.PIXEL_PACK_BUFFER, packed.byteLength, gl.STREAM_READ);
        gl.readPixels(0, 0, W, H, gl.RGBA_INTEGER, gl.UNSIGNED_INT, 0);
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
        fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
        gl.flush();
      } finally {
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.bindVertexArray(null);
        gl.deleteTexture(source);
        renderer.resetState();
      }
      while (fence && gl.getSyncParameter(fence, gl.SYNC_STATUS) !== gl.SIGNALED) {
        if (gl.isContextLost()) throw new Error("Context lost");
        await new Promise(resolve => setTimeout(resolve, 2));
      }
      if (gl.isContextLost()) throw new Error("Context lost");
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buffer);
      gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, packed);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    } finally {
      if (fence) gl.deleteSync(fence);
      gl.deleteBuffer(buffer);
    }
    const mode = packed[0] & 0x7f;
    if (kind !== "normal" && mode !== 0x40 && (mode & 0x3f) !== 0x20) throw new Error("Block encoder readback");
    return chain.map(m => {
      const data = new Uint32Array(m.bw * m.bh * 4);
      for (let r = 0; r < m.bh; r++) {
        const from = ((m.y + r) * W + m.x) * 4;
        data.set(packed.subarray(from, from + m.bw * 4), r * m.bw * 4);
      }
      return { data: new Uint8Array(data.buffer), width: m.w, height: m.h };
    });
  }

  return {
    encode,
    dispose() {
      for (const shader of gl.getAttachedShaders(program) ?? []) gl.deleteShader(shader);
      gl.deleteProgram(program);
      gl.deleteVertexArray(vao);
      gl.deleteFramebuffer(framebuffer);
      gl.deleteTexture(atlas);
    },
  };
}

// Joins equally sized chains into one texture array.
function stackLevels(chains: R5Level[][]): R5Level[] {
  return chains[0].map(({ width, height, data }, l) => {
    const all = new Uint8Array(data.length * chains.length);
    chains.forEach((chain, i) => all.set(chain[l].data, i * data.length));
    return { data: all, width, height };
  });
}

export function compressedTexture(chains: R5Level[][], array: boolean, kind: R5Kind = "color"): THREE.CompressedTexture {
  const format = kind === "normal" ? THREE.RED_GREEN_RGTC2_Format : THREE.RGBA_BPTC_Format;
  const { width, height } = chains[0][0];
  const levels = (array ? stackLevels(chains) : chains[0]) as unknown as ImageData[];
  return array
    ? new THREE.CompressedArrayTexture(levels, width, height, chains.length, format, THREE.UnsignedByteType)
    : new THREE.CompressedTexture(levels, width, height, format, THREE.UnsignedByteType);
}
