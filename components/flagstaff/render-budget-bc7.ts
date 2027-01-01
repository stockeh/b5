import * as THREE from "three";

// Block-compress opaque colour scans on the GPU as they load. The files
// stay WebP and JPEG, so downloads do not grow, while each map takes a
// quarter of the video memory. GPUs without BC7 keep the usual upload.

const vertex = `#version 300 es
void main() { gl_Position = vec4(vec2((gl_VertexID << 1) & 2, gl_VertexID & 2) * 2. - 1., 0., 1.); }`;

// BC7 mode 6: one pair of 7-bit endpoints with a shared low bit each and
// sixteen 4-bit weights. Every mip level is packed into one atlas.
const fragment = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
uniform sampler2D source;
uniform int levels;
uniform ivec4 layoutOf[16]; // x, y, blocks across, blocks down
layout(location = 0) out uvec4 block;

const float weights[16] = float[16](0., 4., 9., 13., 17., 21., 26., 30., 34., 38., 43., 47., 51., 55., 60., 64.);

vec3 encode(vec3 c) {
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

// The large opaque colour maps. Each encode waits on the GPU, which the
// 1K maps do not repay. Alpha-packed and linear data maps stay exact.
const candidates = /^(near|west|regional|(asphalt|ground|rock)-color)$/;

export function blockCompressor(renderer: THREE.WebGLRenderer) {
  if (!renderer.extensions.has("EXT_texture_compression_bptc")) return undefined;
  const gl = renderer.getContext() as WebGL2RenderingContext;
  let program: WebGLProgram | null = null, vao: WebGLVertexArrayObject | null = null;
  let framebuffer: WebGLFramebuffer | null = null, atlas: WebGLTexture | null = null;
  let atlasW = 0, atlasH = 0, failed = false;
  let layoutAt: WebGLUniformLocation | null = null, levelsAt: WebGLUniformLocation | null = null;

  function setup() {
    program = gl.createProgram()!;
    for (const [type, code] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, code);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
      gl.deleteShader(shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) ?? "BC7 encoder");
    layoutAt = gl.getUniformLocation(program, "layoutOf");
    levelsAt = gl.getUniformLocation(program, "levels");
    vao = gl.createVertexArray();
    framebuffer = gl.createFramebuffer();
    atlas = gl.createTexture();
  }

  function encode(image: ImageBitmap) {
    const { width, height } = image;
    if (!program) setup();
    const levels = Math.floor(Math.log2(Math.max(width, height))) + 1;
    const chain = Array.from({ length: levels }, (_, l) => {
      const w = Math.max(1, width >> l), h = Math.max(1, height >> l);
      return { w, h, bw: Math.ceil(w / 4), bh: Math.ceil(h / 4), x: 0, y: 0 };
    });
    // Level 0 on top; the rest side by side in a strip below it.
    let x = 0, strip = 0;
    for (const m of chain.slice(1)) { m.x = x; m.y = chain[0].bh; x += m.bw; strip = Math.max(strip, m.bh); }
    const W = Math.max(chain[0].bw, x), H = chain[0].bh + strip;
    const layout = new Int32Array(64);
    chain.forEach((m, l) => layout.set([m.x, m.y, m.bw, m.bh], 4 * l));

    const source = gl.createTexture();
    const packed = new Uint32Array(W * H * 4);
    try {
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, source);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.texStorage2D(gl.TEXTURE_2D, levels, gl.SRGB8_ALPHA8, width, height);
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
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error("BC7 target");
      gl.useProgram(program);
      gl.uniform1i(levelsAt, levels);
      gl.uniform4iv(layoutAt, layout);
      gl.bindVertexArray(vao);
      gl.viewport(0, 0, W, H);
      gl.disable(gl.SCISSOR_TEST); gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND); gl.disable(gl.CULL_FACE);
      gl.colorMask(true, true, true, true);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.readPixels(0, 0, W, H, gl.RGBA_INTEGER, gl.UNSIGNED_INT, packed);
    } finally {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.bindVertexArray(null);
      gl.deleteTexture(source);
      renderer.resetState();
    }
    if ((packed[0] & 0x7f) !== 0x40) throw new Error("BC7 readback");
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
    // Returns the compressed replacement, already uploaded, or the input.
    compress(file: string, texture: THREE.Texture): THREE.Texture {
      const image = texture.image as ImageBitmap;
      if (failed || !candidates.test(file) || typeof ImageBitmap === "undefined" || !(image instanceof ImageBitmap) ||
          texture.colorSpace !== THREE.SRGBColorSpace || image.width % 4 || image.height % 4 ||
          Math.max(image.width, image.height) > 4096 || Math.min(image.width, image.height) < 2048) return texture;
      try {
        const mipmaps = encode(image);
        const out = new THREE.CompressedTexture(mipmaps as unknown as ImageData[], image.width, image.height,
          THREE.RGBA_BPTC_Format, THREE.UnsignedByteType);
        out.colorSpace = texture.colorSpace;
        out.wrapS = texture.wrapS; out.wrapT = texture.wrapT;
        out.minFilter = THREE.LinearMipmapLinearFilter; out.magFilter = THREE.LinearFilter;
        out.anisotropy = texture.anisotropy;
        out.needsUpdate = true;
        renderer.initTexture(out);
        // The GPU holds the only copy needed from here on.
        for (const m of mipmaps) m.data = new Uint8Array(0);
        out.source.dataReady = false;
        image.close();
        return out;
      } catch (error) {
        failed = true;
        console.warn("Texture compression disabled:", error);
        return texture;
      }
    },
    dispose() {
      if (program) gl.deleteProgram(program);
      if (vao) gl.deleteVertexArray(vao);
      if (framebuffer) gl.deleteFramebuffer(framebuffer);
      if (atlas) gl.deleteTexture(atlas);
      program = vao = framebuffer = atlas = null;
      atlasW = atlasH = 0;
    },
  };
}
