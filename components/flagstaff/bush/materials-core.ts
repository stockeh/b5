// Shared tools for the generated shrub materials: seeded noise,
// tileable fields and colour encoding.

export type Rand = () => number;
export type C3 = [number, number, number];

export function rng(seed: number): Rand {
  let a = (seed * 2654435761) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const sat = (x: number) => x < 0 ? 0 : x > 1 ? 1 : x;
export const mix = (a: number, b: number, t: number) => a + (b - a) * t;
export const smooth = (a: number, b: number, x: number) => { const t = sat((x - a) / (b - a)); return t * t * (3 - 2 * t); };
export const mix3 = (a: C3, b: C3, t: number): C3 => [mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)];
export const scale3 = (a: C3, k: number): C3 => [a[0] * k, a[1] * k, a[2] * k];
export const luma = (r: number, g: number, b: number) => .2126 * r + .7152 * g + .0722 * b;

const SRGB = new Uint8Array(4097);
for (let i = 0; i <= 4096; i++) {
  const c = i / 4096;
  SRGB[i] = Math.round(255 * (c <= .0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - .055));
}
export const toSrgb = (c: number) => SRGB[c <= 0 ? 0 : c >= 1 ? 4096 : (c * 4096 + .5) | 0];
export const toByte = (c: number) => c <= 0 ? 0 : c >= 1 ? 255 : (c * 255 + .5) | 0;
export const toLinear = (b: number) => { const c = b / 255; return c <= .04045 ? c / 12.92 : Math.pow((c + .055) / 1.055, 2.4); };

// Periodic gradient noise over an n x n field. `fx` and `fy` are whole
// numbers of cells across the tile, so the result wraps both ways.
export function noise(n: number, fx: number, fy: number, r: Rand, out: Float32Array = new Float32Array(n * n), amp = 1) {
  const gx = new Float32Array(fx * fy), gy = new Float32Array(fx * fy);
  for (let i = 0; i < fx * fy; i++) { const a = r() * 6.2831853; gx[i] = Math.cos(a) * amp * 1.6; gy[i] = Math.sin(a) * amp * 1.6; }
  const ci = new Int32Array(n), cj = new Int32Array(n), tx = new Float32Array(n), wx = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = (i + .5) / n * fx, c = Math.floor(x), t = x - c;
    ci[i] = c; cj[i] = (c + 1) % fx; tx[i] = t; wx[i] = t * t * t * (t * (t * 6 - 15) + 10);
  }
  for (let j = 0; j < n; j++) {
    const y = (j + .5) / n * fy, c = Math.floor(y), t = y - c, w = t * t * t * (t * (t * 6 - 15) + 10);
    const r0 = c * fx, r1 = ((c + 1) % fy) * fx, o = j * n;
    for (let i = 0; i < n; i++) {
      const a = r0 + ci[i], b = r0 + cj[i], d = r1 + ci[i], e = r1 + cj[i], u = tx[i];
      const p = gx[a] * u + gy[a] * t, q = gx[b] * (u - 1) + gy[b] * t;
      const s = gx[d] * u + gy[d] * (t - 1), v = gx[e] * (u - 1) + gy[e] * (t - 1);
      const lo = p + (q - p) * wx[i], hi = s + (v - s) * wx[i];
      out[o + i] += lo + (hi - lo) * w;
    }
  }
  return out;
}

// Low octaves are evaluated on a coarser grid and upsampled.
export function fbm(n: number, fx: number, fy: number, octaves: number, r: Rand, gain = .5) {
  const out = new Float32Array(n * n);
  let amp = 1;
  const list: number[][] = [];
  for (let o = 0; o < octaves && fx <= n / 2 && fy <= n / 2; o++, fx *= 2, fy *= 2, amp *= gain) list.push([fx, fy, amp]);
  let done = 0;
  for (let g = 32; g < n; g *= 4) {
    let low: Float32Array | null = null;
    while (done < list.length && Math.max(list[done][0], list[done][1]) * 4 <= g) {
      low ??= new Float32Array(g * g); noise(g, list[done][0], list[done][1], r, low, list[done][2]); done++;
    }
    if (!low) continue;
    const k = n / g, m = g - 1;
    for (let j = 0; j < n; j++) {
      const y = (j + .5) / k - .5, yi = Math.floor(y), v = y - yi, r0 = (yi & m) * g, r1 = ((yi + 1) & m) * g;
      for (let i = 0; i < n; i++) {
        const x = (i + .5) / k - .5, xi = Math.floor(x), u = x - xi, a = xi & m, b = (xi + 1) & m;
        const p = low[r0 + a] + (low[r0 + b] - low[r0 + a]) * u, q = low[r1 + a] + (low[r1 + b] - low[r1 + a]) * u;
        out[j * n + i] += p + (q - p) * v;
      }
    }
  }
  for (; done < list.length; done++) noise(n, list[done][0], list[done][1], r, out, list[done][2]);
  return out;
}

// Wrapped bilinear lookup.
export function at(f: Float32Array, n: number, x: number, y: number) {
  const m = n - 1, xi = Math.floor(x), yi = Math.floor(y), u = x - xi, v = y - yi;
  const i0 = xi & m, i1 = (xi + 1) & m, j0 = (yi & m) * n, j1 = ((yi + 1) & m) * n;
  const a = f[j0 + i0] + (f[j0 + i1] - f[j0 + i0]) * u, b = f[j1 + i0] + (f[j1 + i1] - f[j1 + i0]) * u;
  return a + (b - a) * v;
}

export function blur(f: Float32Array, w: number, rad: number, wrap = true, h = w) {
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h), k = 1 / (2 * rad + 1);
  const ix = new Int32Array(w + 2 * rad + 2), iy = new Int32Array(h + 2 * rad + 2);
  const c = (i: number, n: number) => wrap ? ((i % n) + n) % n : i < 0 ? 0 : i >= n ? n - 1 : i;
  for (let i = 0; i < ix.length; i++) ix[i] = c(i - rad, w);
  for (let j = 0; j < iy.length; j++) iy[j] = c(j - rad, h) * w;
  for (let j = 0; j < h; j++) {
    const o = j * w; let s = 0;
    for (let i = 0; i <= 2 * rad; i++) s += f[o + ix[i]];
    for (let i = 0; i < w; i++) { tmp[o + i] = s * k; s += f[o + ix[i + 2 * rad + 1]] - f[o + ix[i]]; }
  }
  const acc = new Float32Array(w);
  for (let j = 0; j <= 2 * rad; j++) for (let i = 0; i < w; i++) acc[i] += tmp[iy[j] + i];
  for (let j = 0; j < h; j++) {
    const a = iy[j + 2 * rad + 1], b = iy[j], o = j * w;
    for (let i = 0; i < w; i++) { out[o + i] = acc[i] * k; acc[i] += tmp[a + i] - tmp[b + i]; }
  }
  return out;
}

// A shared bank of tileable noise. Layers read it at their own offsets,
// which keeps generation cheap without visible repeats.
const bank = new Map<string, Float32Array>();
export function field(n: number, fx: number, fy: number, octaves: number, r: Rand, gain = .5, variant = 0) {
  const f = shared(n, fx, fy, octaves, gain, variant);
  const ox = Math.floor(r() * n), oy = Math.floor(r() * n), out = new Float32Array(n * n), m = n - 1;
  for (let j = 0; j < n; j++) {
    const src = ((j + oy) & m) * n, o = j * n;
    out.set(f.subarray(src + ox, src + n), o);
    out.set(f.subarray(src, src + ox), o + n - ox);
  }
  return out;
}
export function shared(n: number, fx: number, fy: number, octaves: number, gain = .5, variant = 0) {
  const key = `${n}/${fx}/${fy}/${octaves}/${gain}/${variant}`;
  let f = bank.get(key);
  if (!f) { f = fbm(n, fx, fy, octaves, rng(fx * 7919 + fy * 104729 + octaves * 31 + variant * 977 + n), gain); bank.set(key, f); }
  return f;
}
export const clearFields = () => bank.clear();
