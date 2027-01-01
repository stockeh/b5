// Declarations available to both fracture modules in the damaged-pane
// fragment shader. The runtime supplies glassEnv().

export const glassCommon = /* glsl */ `
#define GLASS_MAX_STRIKES 4
#define GLASS_WINDSHIELD 0
#define GLASS_REAR 1
#define GLASS_FRONT_DOOR 2
#define GLASS_REAR_DOOR 3
#define GLASS_QUARTER 4
#define GLASS_FLEX 0
#define GLASS_OBJECT 1
#define GLASS_OCCUPANT 2

uniform highp sampler2D glassEdgeMap;
uniform vec4 glassPanes[32];    // per pane: size.xy, kind, side | atlas rect | axisX.xyz, damage | axisY.xyz, count
uniform vec4 glassParams[8];
uniform vec4 glassStrikes[96];  // per strike: x, y, severity, cause | seed, age, dir.xy | push, speed, 0, 0

struct GlassStrike {
  vec2 at;        // pane metres
  float severity; // 0..1
  int cause;      // GLASS_FLEX, GLASS_OBJECT, GLASS_OCCUPANT
  float seed;     // 0..1
  float age;      // seconds since the strike, >= 0
  vec2 dir;       // unit direction of the load in pane space
  float push;     // +1 into the cabin, -1 outward
  float speed;    // m/s
};

struct GlassIn {
  int pane;       // 0..7
  int kind;       // GLASS_WINDSHIELD ...
  float side;     // +1 left, -1 right, 0 screens
  vec2 p;         // pane metres
  vec2 size;      // pane width and height in metres
  float edge;     // metres to the pane edge
  float px;       // metres per pixel, >= 1e-5
  vec3 pos;       // car-space position (bent)
  vec3 rest;      // car-space position (undeformed)
  vec3 n;         // outward car-space normal
  vec3 eye;       // unit car-space direction toward the camera
  vec3 eyeLocal;  // the same in pane space: x, y, outward
  vec3 sunLocal;  // direction toward the sun in pane space
  vec3 beam;      // sun irradiance reaching the car (0 at night or in shade)
  vec3 fill;      // sky irradiance
  float inside;   // 1 when viewing the cabin side of the pane
  float damage;   // 0..1
  int count;      // number of strikes, 1..4
  vec4 params;    // PaneState.params
  vec3 base;      // premultiplied radiance of the intact pane
  float alpha;    // opacity of the intact pane
};

struct GlassOut {
  vec3 color;     // premultiplied radiance added over the background
  float alpha;    // 0..1, fraction of the background blocked
};

GlassOut glassIntact(GlassIn g) { return GlassOut(g.base, g.alpha); }

GlassStrike glassStrike(GlassIn g, int i) {
  int k = (g.pane * GLASS_MAX_STRIKES + clamp(i, 0, GLASS_MAX_STRIKES - 1)) * 3;
  vec4 a = glassStrikes[k], b = glassStrikes[k + 1], c = glassStrikes[k + 2];
  return GlassStrike(a.xy, a.z, int(a.w + .5), b.x, b.y, b.zw, c.x, c.y);
}

// Metres to the edge anywhere on the pane, 0 outside.
float glassEdge(GlassIn g, vec2 p) {
  vec4 r = glassPanes[g.pane * 4 + 1];
  vec2 uv = clamp(p / g.size, 0., 1.);
  return textureLod(glassEdgeMap, r.xy + uv * r.zw, 0.).r * .5;
}

vec3 glassToCar(GlassIn g, vec3 v) {
  vec3 x = glassPanes[g.pane * 4 + 2].xyz, y = glassPanes[g.pane * 4 + 3].xyz;
  return x * v.x + y * v.y + g.n * v.z;
}

vec3 glassSafe(vec3 v, vec3 fallback) {
  float l = dot(v, v);
  return l > 1e-10 ? v * inversesqrt(l) : fallback;
}

// Coverage of a line of half-width w at distance d, filtered over px.
float glassLine(float d, float w, float px) {
  float f = max(w, .5 * px);
  return (1. - smoothstep(f - .5 * px, f + .5 * px, abs(d))) * min(1., w / f);
}

uint glassHashU(uint x) {
  x ^= x >> 16; x *= 0x7feb352dU; x ^= x >> 15; x *= 0x846ca68bU; x ^= x >> 16;
  return x;
}
float glassHash(vec2 c) {
  ivec2 i = ivec2(floor(c)) + 32768;
  return float(glassHashU(uint(i.x) * 0x9e3779b9U ^ glassHashU(uint(i.y))) >> 8) / 16777216.;
}
vec2 glassHash2(vec2 c) { return vec2(glassHash(c), glassHash(c + vec2(1013., 7919.))); }
float glassNoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3. - 2. * f);
  return mix(mix(glassHash(i), glassHash(i + vec2(1, 0)), f.x),
             mix(glassHash(i + vec2(0, 1)), glassHash(i + vec2(1, 1)), f.x), f.y);
}
`;

// vec3 glassEnv(GlassIn g, vec3 dir, float rough): radiance arriving from
// car-space direction `dir`, rough 0..1.
export const glassEnvSource = /* glsl */ `
#ifdef CAR_ENV
vec3 glassEnv(GlassIn g, vec3 dir, float rough) {
  vec3 d = mat3(bodyFrame) * glassSafe(dir, vec3(0, 1, 0));
  return panoFetch(d, clamp(rough, 0., 1.) * 6.);
}
#else
vec3 glassEnv(GlassIn g, vec3 dir, float rough) {
  vec3 d = mat3(bodyFrame) * glassSafe(dir, vec3(0, 1, 0));
  #if defined( USE_ENVMAP ) && defined( ENVMAP_TYPE_PMREM )
    return textureLod(envMap, envMapRotation * d, roughnessToMip(clamp(rough, .06, 1.))).rgb;
  #else
    return g.fill * .3183 * mix(.3, 1., smoothstep(-.2, .3, d.y));
  #endif
}
#endif
`;
