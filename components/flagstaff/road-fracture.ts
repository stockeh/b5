// Analytic fracture and wear fields for the pavement, in road metres
// (x across, y along). Every feature stays inside its own cell, so one
// cell lookup per family is enough and no extra sampler is needed.
export const fractureShader = /* glsl */ `
uint roadBits(vec2 cell) {
  uvec2 q = uvec2(ivec2(cell) + 65536);
  uint n = (q.x * 1597334673u) ^ (q.y * 3812015801u);
  n = (n ^ (n >> 16)) * 2246822519u;
  n = (n ^ (n >> 13)) * 3266489917u;
  return n ^ (n >> 16);
}
float roadRand(vec2 cell) { return float(roadBits(cell) >> 8) / 16777216.; }
vec4 roadRand4(vec2 cell) {
  uint a = roadBits(cell);
  uint b = (a ^ (a >> 15)) * 2654435769u;
  b ^= b >> 15;
  return vec4(uvec4(a & 65535u, a >> 16, b & 65535u, b >> 16)) / 65535.;
}

// Piecewise-linear wander in [-.5,.5] and its slope. Straight runs
// between kinks read as fracture, where smooth noise reads as contour.
vec2 kink(float t, float seed) {
  float i = floor(t), f = t - i;
  float a = roadRand(vec2(i, seed)), b = roadRand(vec2(i + 1., seed));
  return vec2(mix(a, b, f) - .5, b - a);
}

// Width of the pixel footprint across a line with unit normal n.
float across(vec2 n, vec2 ux, vec2 uy) {
  return max(.0025, abs(dot(n, ux)) + abs(dot(n, uy)));
}

// Smoothed wander in [-.5,.5] and its slope.
vec2 wander(float t, float seed) {
  float i = floor(t), f = t - i;
  float a = roadRand(vec2(i, seed)), b = roadRand(vec2(i + 1., seed));
  return vec2(mix(a, b, f*f*(3.-2.*f)) - .5, (b - a) * 6. * f * (1.-f));
}

// A fracture path along t, in metres: a broad drift with shorter
// angular breaks. Returns offset (within +-.22) and slope.
vec2 fracturePath(float t, float seed, float fine) {
  vec2 a = wander(t * .55, seed);
  vec2 b = kink(t * 2.1, seed + 17.);
  vec2 path = vec2(a.x * .34 + b.x * .07, a.y * .187 + b.y * .147);
  if (fine > 0.) {
    vec2 c = kink(t * 8.3, seed + 29.);
    path += vec2(c.x * .024, c.y * .2) * fine;
  }
  return path;
}

// Distance to the nearest border of a jittered cell pattern, its
// outward normal and a random value shared by both sides of the border.
vec2 cellPoint(vec2 cell) {
  uint a = roadBits(cell);
  return .2 + .6 * vec2(float(a & 65535u), float(a >> 16)) / 65535.;
}
vec4 fractureCells(vec2 p, float seed) {
  vec2 cell = floor(p), f = p - cell;
  // With jitter held inside the middle of each cell, the nearest
  // site lies in the 2x2 block on this side of the cell centre.
  vec2 q = step(.5, f) - 1.;
  vec2 near = vec2(0.), c0 = vec2(0.);
  float m = 9.;
  for (int j = 0; j <= 1; j++) for (int i = 0; i <= 1; i++) {
    vec2 o = q + vec2(i, j);
    vec2 r = o + cellPoint(cell + o + seed) - f;
    float d2 = dot(r, r);
    if (d2 < m) { m = d2; near = r; c0 = o; }
  }
  vec2 nearCell = cell + c0;
  vec3 best = vec3(9., 1., 0.);
  vec2 other = nearCell;
  for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
    if (i == 0 && j == 0) continue;
    vec2 o = c0 + vec2(i, j);
    vec2 r = o + cellPoint(cell + o + seed) - f;
    vec2 e = normalize(r - near);
    float dist = dot(.5 * (r + near), e);
    if (dist < best.x) { best = vec3(dist, e); other = cell + o; }
  }
  return vec4(best, roadRand(nearCell + other + abs(other - nearCell) * 37. + seed));
}
`;
