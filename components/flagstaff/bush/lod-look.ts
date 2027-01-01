import { PART, PART_COUNT } from "./lead-types";
import type { BushMaterials, BushPlant, PartMaterial, Pixels } from "./lead-types";

// Resolves the material tables into what every level of detail shares.
// Texels hold absolute colour and are scaled by colour / texelMean.
// Bakes store the resulting mean, so all tiers agree in colour.

export const toLinear = Float32Array.from({ length: 256 }, (_, i) => {
  const v = i / 255;
  return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4;
});

// How much of a surface counts as foliage, per PART.
export const LEAFY = [0, 0, 0, 1, 1, .5, .8, .6, .3, 0, 0];

export interface Sprite {
  rect: [number, number, number, number];
  mean: [number, number, number]; // mean linear colour of covered texels
  fill: number;                   // mean coverage
  rough: number; trans: number;   // mean of the sprite's own channels
  // Low resolution copy for baking: linear rgb / mean, coverage.
  n: number; small: Float32Array;
}

export interface Bark { mean: [number, number, number]; rough: number; ao: number }

export interface PlantLook {
  parts: PartMaterial[];
  sprites: number[][]; // per part, indices into Look.sprites
  bark: number[];      // per part, bark layer or -1
}

export interface Look {
  sprites: Sprite[];
  bark: Bark[];
  of(plant: BushPlant): PlantLook;
}

const fallback: PartMaterial = { albedo: [.13, .1, .08], albedo2: [.13, .1, .08], roughness: .8, transmission: 0, specular: .5, tile: 0, sprites: [] };

function readSprite(rect: Sprite["rect"], albedo: Pixels, normal: Pixels): Sprite {
  const [u0, v0, du, dv] = rect;
  const W = albedo.width, H = albedo.height;
  const x0 = Math.floor(u0 * W), y0 = Math.floor(v0 * H);
  const w = Math.max(1, Math.round(du * W)), h = Math.max(1, Math.round(dv * H));
  const step = Math.max(1, Math.floor(Math.max(w, h) / 96));
  let r = 0, g = 0, b = 0, a = 0, ro = 0, tr = 0, n = 0;
  const kx = normal.width / W, ky = normal.height / H;
  for (let j = 0; j < h; j += step) for (let i = 0; i < w; i += step) {
    const x = Math.min(W - 1, x0 + i), y = Math.min(H - 1, y0 + j), k = 4 * (y * W + x);
    const c = albedo.data[k + 3] / 255; n++;
    if (c <= 0) continue;
    a += c; r += c * toLinear[albedo.data[k]]; g += c * toLinear[albedo.data[k + 1]]; b += c * toLinear[albedo.data[k + 2]];
    const q = 4 * (Math.min(normal.height - 1, Math.floor(y * ky)) * normal.width + Math.min(normal.width - 1, Math.floor(x * kx)));
    ro += c * normal.data[q + 2] / 255; tr += c * normal.data[q + 3] / 255;
  }
  const inv = 1 / Math.max(a, 1e-6);
  const mean: Sprite["mean"] = [Math.max(.002, r * inv), Math.max(.002, g * inv), Math.max(.002, b * inv)];
  const gain = mean.map(v => 1 / v);
  const N = 24, small = new Float32Array(N * N * 4), sub = Math.max(1, Math.min(4, Math.floor(w / N)));
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    let R = 0, G = 0, B = 0, A = 0;
    for (let sj = 0; sj < sub; sj++) for (let si = 0; si < sub; si++) {
      const x = Math.min(W - 1, x0 + Math.floor((i + (si + .5) / sub) / N * w));
      const y = Math.min(H - 1, y0 + Math.floor((j + (sj + .5) / sub) / N * h));
      const k = 4 * (y * W + x), c = albedo.data[k + 3] / 255;
      A += c; R += c * toLinear[albedo.data[k]]; G += c * toLinear[albedo.data[k + 1]]; B += c * toLinear[albedo.data[k + 2]];
    }
    const o = 4 * (j * N + i);
    if (A > 0) { small[o] = Math.min(3, R / A * gain[0]); small[o + 1] = Math.min(3, G / A * gain[1]); small[o + 2] = Math.min(3, B / A * gain[2]); }
    else small[o] = small[o + 1] = small[o + 2] = 1;
    small[o + 3] = A / (sub * sub);
  }
  return { rect, mean, fill: a / Math.max(1, n), rough: a ? ro * inv : .8, trans: a ? tr * inv : 0, n: N, small };
}

function readBark(albedo: Pixels, normal: Pixels | undefined): Bark {
  const sum = [0, 0, 0]; let ro = 0, ao = 0, n = 0;
  const len = albedo.width * albedo.height, step = Math.max(1, Math.floor(len / 4096));
  for (let i = 0; i < len; i += step) {
    for (let c = 0; c < 3; c++) sum[c] += toLinear[albedo.data[4 * i + c]];
    if (normal && normal.data.length >= 4 * len) { ro += normal.data[4 * i + 2] / 255; ao += normal.data[4 * i + 3] / 255; }
    else { ro += .8; ao += 1; }
    n++;
  }
  return { mean: sum.map(v => Math.max(.002, v / n)) as Bark["mean"], rough: ro / n, ao: Math.max(.2, ao / n) };
}

export function readLook(m: BushMaterials): Look {
  const sprites: Sprite[] = [], seen = new Map<string, number>();
  const bark = (m.bark?.albedo ?? []).map((a, i) => readBark(a, m.bark.normal?.[i]));
  const cache = new Map<string, PlantLook>();
  const spriteId = (rect: Sprite["rect"]) => {
    const key = rect.join();
    let id = seen.get(key);
    if (id === undefined) { id = sprites.length; seen.set(key, id); sprites.push(readSprite(rect, m.sprites.albedo, m.sprites.normal)); }
    return id;
  };
  return {
    sprites, bark,
    of(plant) {
      const list = m.partsFor?.(plant) ?? m.parts(plant.species) ?? [];
      const parts = Array.from({ length: PART_COUNT }, (_, p) => list[p] ?? list[0] ?? fallback);
      const layers = parts.map((pm, p) => {
        if (!bark.length || !(pm.tile > 0)) return -1;
        const l = m.barkLayerFor?.(plant, p) ?? m.barkLayer(plant.species, p);
        return l >= 0 && l < bark.length ? l : -1;
      });
      const key = JSON.stringify([parts, layers]);
      let hit = cache.get(key);
      if (!hit) cache.set(key, hit = { parts, sprites: parts.map(pm => (pm.sprites ?? []).map(spriteId)), bark: layers });
      return hit;
    },
  };
}

export function pickSprite(look: PlantLook, part: number, variant: number) {
  const list = look.sprites[part];
  if (!list || !list.length) return -1;
  return list[Math.max(0, Math.min(list.length - 1, Math.floor(variant * list.length)))];
}

// Scale from a texture's texels to this part at the given hue.
export function texelGain(pm: PartMaterial, hue: number, tone: number, out: number[]) {
  colourOf(pm, hue, tone, out);
  const ref = pm.texelMean ?? pm.albedo;
  for (let c = 0; c < 3; c++) out[c] /= Math.max(.002, ref[c]);
  return out;
}

export function colourOf(pm: PartMaterial, hue: number, tone: number, out: number[] | Float32Array, o = 0) {
  const h = hue < 0 ? 0 : hue > 1 ? 1 : hue, t = tone > 0 ? tone : 1;
  for (let c = 0; c < 3; c++) out[o + c] = (pm.albedo[c] + (pm.albedo2[c] - pm.albedo[c]) * h) * t;
}

// Snow laid on a variant cannot be switched off per site once baked.
export const baked = (part: number) => part !== PART.snow;
