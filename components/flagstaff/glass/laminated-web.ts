// Fracture patterns for laminated windscreen glass: two 2.1 mm annealed
// plies on a 0.76 mm PVB interlayer. Patterns are grown once at load and
// kept as compact tables that the shader evaluates exactly, so every
// crack stays sharp at any distance. Each crack carries the severity at
// which it opens, and a growing strike extends the same paths.

export const SPOKES = 64;
export const BANDS = 14;
export const ROWS = BANDS + 2;
export const R0 = .012;       // inner edge of the first band, metres
export const GROWTH = 1.27;   // ratio between successive bands
export const REACH = .8;

export function rng(seed: number) {
  let s = Math.imul(seed + 1, 2654435761) >>> 0 || 1;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const TAU = Math.PI * 2;
const clamp = (v: number, a = 0, b = 1) => v < a ? a : v > b ? b : v;
export const bandEdge = (k: number) => R0 * Math.pow(GROWTH, k);

// Severity at which a radial crack has run out to r. Mirrors lamBorn().
export function born(onset: number, r: number) {
  if (onset < 0) {
    const quick = .03 + .12 * (-onset - 1);
    return r < quick ? .08 * r / quick : .08 + Math.pow((r - quick) / REACH, .7);
  }
  return onset + .9 * Math.pow(r / REACH, .75) * (1 - .6 * onset);
}

// Angular position of spoke i in slot units. Mirrors lamSpoke().
export function spokeAt(i: number, j0: number, seed: number, r: number) {
  const q = Math.sqrt(Math.max(r, 0));
  const f1 = 8 + (seed % 8), f2 = 21 + (seed % 5) * 4;
  return i + .5 + j0 + .14 * Math.sin(q * f1 + seed * .37) + .05 * Math.sin(q * f2 + seed * .91);
}

export interface WebSpec {
  seed: number;
  web: number;      // outer radius of concentric cracking, metres
  inner: number;    // first band carrying chords
  density: number;  // share of the finest spokes present
  delay: number;    // severity before the web develops
  star: number;     // legs that open at once as an impact star
  keep: number;     // persistence of chords toward the rim of the web
  runners: number;  // share of primary spokes that run far
}

// Rows per web, RGBA float, SPOKES wide.
//  0: spoke offset, arrest radius, onset (negative: star leg), seed
//  1: x = spokes alive at a radius chosen by column, y = chord fill of band `column`
//  2+: chord radius at u = slot + .5 and slot + 1.5, birth, fragment ids in + 4096 * out
export function growWeb(spec: WebSpec, out: Float32Array, base: number) {
  const R = rng(spec.seed), N = SPOKES;
  const j0 = new Float32Array(N), end = new Float32Array(N), onset = new Float32Array(N), seed = new Float32Array(N);
  const ph1 = R() * TAU, ph2 = R() * TAU;
  const lobe = (i: number) => { const a = i / N * TAU; return 1 + .2 * Math.cos(a - ph1) + .12 * Math.cos(2 * a - ph2); };
  const late = (b: number) => spec.delay + (1 - spec.delay) * b;
  const put = (x: number, y: number, a: number, b: number, c: number, d: number) => {
    const o = ((base + y) * N + x) * 4;
    out[o] = a; out[o + 1] = b; out[o + 2] = c; out[o + 3] = d;
  };

  // Every eighth spoke is primary, every fourth secondary and so on, so
  // the survivors stay spread around the circle as shorter ones arrest.
  const shift = Math.floor(R() * 8);
  const levels: number[] = Array.from({ length: N }, (_, i) => { const m = (i + shift) % N; return m % 8 === 0 ? 3 : m % 4 === 0 ? 2 : m % 2 === 0 ? 1 : 0; });
  // Trade ranks between neighbours so survivors are not evenly combed.
  for (let i = 0; i < N; i++) if (R() < .45) { const j = (i + 1 + Math.floor(R() * 2)) % N; [levels[i], levels[j]] = [levels[j], levels[i]]; }
  const level = (i: number) => levels[i];
  const legs = new Set<number>();
  for (let k = 0; k < spec.star; k++) {
    let i = Math.floor((k + .1 + .8 * R()) * N / spec.star) % N;
    if (k % 3 === 0) while (level(i) < 2) i = (i + 1) % N;
    legs.add(i);
  }
  for (let i = 0; i < N; i++) {
    const l = level(i), w = spec.web;
    j0[i] = (R() - .5) * .46;
    seed[i] = Math.floor(R() * 256);
    let e: number, b: number;
    if (l === 3) { e = R() < spec.runners ? w * 1.6 + (REACH - w * 1.6) * R() ** 1.5 : w * (1.15 + .6 * R()); b = R() * .06; }
    else if (l === 2) { e = R() < spec.runners * .35 ? w * (1.5 + 1.2 * R()) : w * (.9 + .6 * R()); b = .03 + R() * .12; }
    else if (l === 1) { e = w * (.55 + .75 * R()); b = .04 + R() * .16; }
    else { e = R() < spec.density ? w * (.2 + .6 * R() * R()) : 0; b = .06 + R() * .22; }
    end[i] = Math.min(REACH, e * lobe(i));
    onset[i] = late(b);
    if (legs.has(i)) { onset[i] = -1 - R(); if (l < 2) end[i] = .05 + .2 * R() * R(); }
  }
  for (let i = 0; i < N; i++) put(i, 0, j0[i], end[i], onset[i], seed[i]);

  const frag = new Int32Array(N), fill = new Float32Array(BANDS);
  const fresh = () => 1 + Math.floor(R() * 4095);
  // Before the first chord every sector is its own sliver.
  for (let i = 0; i < N; i++) frag[i] = fresh();
  const rA = new Float32Array(N), rB = new Float32Array(N), birth = new Float32Array(N);
  for (let k = 0; k < BANDS; k++) {
    const lo = bandEdge(k), hi = bandEdge(k + 1), mid = Math.sqrt(lo * hi);
    const first = bandEdge(spec.inner);
    const t = clamp(Math.log(mid / first) / Math.log(spec.web / first), 0, 1.2);
    rA.fill(mid); rB.fill(mid); birth.fill(9);
    const outer = Int32Array.from(frag);
    const live: number[] = [];
    for (let i = 0; i < N; i++) if (end[i] > hi) live.push(i);
    if (k >= spec.inner && mid < spec.web * 1.2 && live.length >= 3) {
      const ringPhase = R() * N;
      const ringBirth = late(.02 + .45 * Math.pow(t, 1.4) + .08 * R());
      const keep = 1.2 - (1.4 - spec.keep) * t * t * t;
      const gain = k > spec.inner + 3 && R() < .2 ? .5 : 1;
      let walk = R();
      const at = (f: number) => lo * Math.pow(GROWTH, .15 + .75 * clamp(f));
      for (let m = 0; m < live.length; m++) {
        const a = live[m], b = live[(m + 1) % live.length];
        const span = (b - a + N) % N || N, c = a + span / 2;
        const presence = keep * gain * (1 + (lobe(c) - 1) * 1.5 * t) + .25 * t * Math.cos((c - ringPhase) / N * TAU);
        walk = R() < .4 ? R() : clamp(walk + (.5 - walk) * .15 + (R() - .5) * .5);
        const fa = walk, fb = clamp(walk + (R() - .5) * (.25 + .12 * span + .5 * t));
        walk = fb;
        if (span > 20 || R() > presence) continue;
        const ra = at(fa), rb = at(fb);
        const bb = Math.max(ringBirth + (R() - .5) * .12, born(onset[a], ra), born(onset[b], rb));
        if (bb > .97) continue;
        const ua = spokeAt(a, j0[a], seed[a], ra), ub = spokeAt(a + span, j0[b], seed[b], rb);
        const sweep = (ub - ua) / N * TAU, sag = Math.min((.7 + .4 * R()) * .5 * sweep * sweep, .5);
        const radius = (u: number) => {
          // Parabolic sag approximates a straight chord and extrapolates safely.
          const s = (u - ua) / (ub - ua), lin = ra + (rb - ra) * s;
          return lin * (1 - sag * Math.max(s * (1 - s), -.1));
        };
        const id = fresh();
        for (let s = 0; s < span; s++) {
          const i = (a + s) % N;
          rA[i] = radius(a + s + .5); rB[i] = radius(a + s + 1.5); birth[i] = bb; outer[i] = id;
        }
        fill[k] += span / N;
      }
    }
    for (let i = 0; i < N; i++) put(i, k + 2, rA[i], rB[i], birth[i], frag[i] + 4096 * outer[i]);
    frag.set(outer);
  }
  for (let i = 0; i < N; i++) {
    const r = R0 * Math.pow(REACH / R0, i / (N - 1));
    let n = 0;
    for (let k = 0; k < N; k++) if (end[k] > r) n++;
    put(i, 1, n, i < BANDS ? fill[i] : 0, 0, 0);
  }
}


// Radius beyond which no crack of a web has opened at severity `sev`.
export function webReach(table: Float32Array, base: number, sev: number) {
  let far = 0;
  for (let i = 0; i < SPOKES; i++) {
    const o = (base * SPOKES + i) * 4, end = table[o + 1], onset = table[o + 2];
    let r: number;
    if (onset < 0) {
      const quick = .03 + .12 * (-onset - 1);
      r = sev < .08 ? quick * sev / .08 : quick + REACH * Math.pow((sev - .08), 1 / .7);
    } else r = sev <= onset ? 0 : REACH * Math.pow((sev - onset) / (.9 * (1 - .6 * onset)), 1 / .75);
    far = Math.max(far, Math.min(end, r));
  }
  return far;
}
