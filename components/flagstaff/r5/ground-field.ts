// Seeded fields shared by the CPU placement and the terrain shader, so
// standing cover and the ground painted under it agree.

export function g5Hash(i: number, j: number, salt = 0) {
  let h = (Math.imul(i, 0x27d4eb2d) ^ Math.imul(j, 0x165667b1) ^ Math.imul(salt, 0x9e3779b1)) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}

export function g5Random(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const at = (i: number, j: number, s: number) => (g5Hash(i, j, s) & 0xffff) / 65535;

export function g5Noise(x: number, z: number, salt: number) {
  const i = Math.floor(x), j = Math.floor(z);
  let u = x - i, v = z - j;
  u = u * u * (3 - 2 * u); v = v * v * (3 - 2 * v);
  const a = at(i, j, salt), b = at(i + 1, j, salt), c = at(i, j + 1, salt), d = at(i + 1, j + 1, salt);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

// Drifts of cover, 0..1 around .5. Matches g5Drift below.
export function g5Drift(x: number, z: number) {
  const u = .8 * x - .6 * z, v = .6 * x + .8 * z;
  return .5 * g5Noise(u / 21, v / 21, 1) + .32 * g5Noise(x / 6.5, z / 6.5, 2) + .18 * g5Noise(u / 2.3, v / 2.3, 3);
}
// Warm or cool stands. Matches g5Warm below.
export const g5Warm = (x: number, z: number) => .5 * g5Noise(x / 27, z / 27, 4) + .5 * g5Noise(x / 7, z / 7, 5);
// Lighter and darker stands a few metres across. Matches g5Tone below.
export const g5Tone = (x: number, z: number) => .6 * g5Noise(x / 4.3, z / 4.3, 6) + .4 * g5Noise(x / 13, z / 13, 7);

// Stony ground, 0..1, where loose stones collect.
export const g5Stony = (x: number, z: number) => {
  const t = Math.min(1, Math.max(0, (.65 * g5Noise(x / 15, z / 15, 81) + .35 * g5Noise(x / 4.5, z / 4.5, 83) - .45) / .25));
  return t * t * (3 - 2 * t);
};

// Hillside-scale regions, tens to hundreds of metres across, 0..1 around .5. High values
// are drier and more open. Matches g9Region below.
export function g9Region(x: number, z: number) {
  const u = .6 * x + .8 * z, v = -.8 * x + .6 * z;
  return .22 * g5Noise(u / 230, v / 230, 91) + .3 * g5Noise(x / 70, z / 70, 92) + .28 * g5Noise(u / 28, v / 28, 93) + .2 * g5Noise(x / 13, z / 13, 96);
}
// Belts of warmer or greyer ground at the same scale. Matches g9Belt.
export const g9Belt = (x: number, z: number) => .45 * g5Noise(x / 120, z / 120, 94) + .55 * g5Noise(z / 36, x / 36, 95);

// Dryness of a site, -1 (moist hollow) to 1 (exposed, sunny rib).
// `sun` is insolation about 0, `rib` convexity about 0, `steep` 0..1.
export const g9Dry = (region: number, sun: number, rib: number, steep: number) =>
  Math.min(1, Math.max(-1, 5.2 * (region - .5) + .35 * sun + .6 * rib + .3 * (steep - .3)));

// Tint shared by the ground and the grass standing on it.
// Mostly value, with a light hue shift and restrained highs, so the
// pattern keeps the palette of the ground under it.
export const G9_MOIST = [.68, .69, .7] as const, G9_DRY = [1.17, 1.16, 1.14] as const;
export const G9_GREY = [.97, 1., 1.05] as const, G9_WARM = [1.04, .995, .94] as const;
export function g9Tint(dry: number, belt: number, out: number[] = [1, 1, 1]) {
  const w = smooth(belt, .36, .64) * 2 - 1;
  for (let i = 0; i < 3; i++) {
    const a = dry < 0 ? 1 + (G9_MOIST[i] - 1) * -dry : 1 + (G9_DRY[i] - 1) * dry;
    const b = w < 0 ? 1 + (G9_GREY[i] - 1) * -w : 1 + (G9_WARM[i] - 1) * w;
    out[i] = a * b;
  }
  return out;
}

// Stands of one species: bleached, golden, copper, weathered grey, olive.
export const STANDS = [[1.16, 1.18, 1.24], [1.14, 1.02, .8], [1.14, .86, .7], [.84, .84, .88], [.9, .98, .82]] as const;
export function g5Stand(x: number, z: number, jitter: number, meadow: number) {
  const k = Math.min(.999, Math.max(0, (g5Warm(x, z) - .5) * 2.6 + .5 + (jitter - .5) * .55));
  const order = meadow > .5 ? [3, 0, 1, 0, 4] : [3, 4, 0, 1, 2];
  return STANDS[order[Math.floor(k * 5)]];
}

export const smooth = (x: number, a: number, b: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

// Linear albedo of dormant grass on the lower banks and on the high meadow.
export const STRAW_BANK = [.2, .142, .082] as const;
export const STRAW_MEADOW = [.215, .165, .108] as const;
const v3 = (c: readonly number[]) => `vec3(${c.map(v => v.toFixed(3)).join(",")})`;

export const g5FieldGlsl = /* glsl */ `
const vec3 G5_BANK = ${v3(STRAW_BANK)};
const vec3 G5_MEADOW = ${v3(STRAW_MEADOW)};
float g5At(ivec2 c, uint s) {
  uint h = (uint(c.x) * 0x27d4eb2du) ^ (uint(c.y) * 0x165667b1u) ^ (s * 0x9e3779b1u);
  h = (h ^ (h >> 15u)) * 0x85ebca6bu;
  h = (h ^ (h >> 13u)) * 0xc2b2ae35u;
  h ^= h >> 16u;
  return float(h & 0xffffu) / 65535.;
}
float g5Noise(vec2 p, uint s) {
  vec2 f = floor(p), t = p - f;
  ivec2 c = ivec2(f);
  t = t * t * (3. - 2. * t);
  return mix(mix(g5At(c, s), g5At(c + ivec2(1, 0), s), t.x), mix(g5At(c + ivec2(0, 1), s), g5At(c + ivec2(1, 1), s), t.x), t.y);
}
float g5Drift(vec2 p) {
  vec2 q = vec2(.8 * p.x - .6 * p.y, .6 * p.x + .8 * p.y);
  return .5 * g5Noise(q / 21., 1u) + .32 * g5Noise(p / 6.5, 2u) + .18 * g5Noise(q / 2.3, 3u);
}
float g5Warm(vec2 p) { return .5 * g5Noise(p / 27., 4u) + .5 * g5Noise(p / 7., 5u); }
float g5Tone(vec2 p) { return .6 * g5Noise(p / 4.3, 6u) + .4 * g5Noise(p / 13., 7u); }
float g5Stony(vec2 p) { return smoothstep(.45, .7, .65 * g5Noise(p / 15., 81u) + .35 * g5Noise(p / 4.5, 83u)); }
float g9Region(vec2 p) {
  vec2 q = vec2(.6 * p.x + .8 * p.y, -.8 * p.x + .6 * p.y);
  return .22 * g5Noise(q / 230., 91u) + .3 * g5Noise(p / 70., 92u) + .28 * g5Noise(q / 28., 93u) + .2 * g5Noise(p / 13., 96u);
}
float g9Belt(vec2 p) { return .45 * g5Noise(p / 120., 94u) + .55 * g5Noise(p.yx / 36., 95u); }
float g9Dry(float region, float sun, float rib, float steep) {
  return clamp(5.2 * (region - .5) + .35 * sun + .6 * rib + .3 * (steep - .3), -1., 1.);
}
vec3 g9Tint(float dry, float belt) {
  float w = smoothstep(.36, .64, belt) * 2. - 1.;
  vec3 a = mix(vec3(1.), dry < 0. ? ${v3(G9_MOIST)} : ${v3(G9_DRY)}, abs(dry));
  vec3 b = mix(vec3(1.), w < 0. ? ${v3(G9_GREY)} : ${v3(G9_WARM)}, abs(w));
  return a * b;
}
// Hue shift shared by standing grass and its mat.
vec3 g5Hue(float w) { return mix(vec3(.93, 1., 1.12), vec3(1.1, .97, .82), smoothstep(.3, .7, w)); }
`;
