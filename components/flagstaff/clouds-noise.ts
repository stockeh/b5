import * as THREE from "three";

// Tileable noise for the volumetric clouds, baked once on the GPU.

const common = /* glsl */ `
  varying vec2 st;
  uniform float layer;
  uvec3 pcg(uvec3 v) {
    v = v*1664525u + 1013904223u;
    v.x += v.y*v.z; v.y += v.z*v.x; v.z += v.x*v.y;
    v ^= v >> 16u;
    v.x += v.y*v.z; v.y += v.z*v.x; v.z += v.x*v.y;
    return v;
  }
  vec3 hash(vec3 c, vec3 period, float seed) {
    c = mod(c, period);
    return vec3(pcg(uvec3(c) + uvec3(uint(seed)*977u, 31u, 17u))) / 4294967295.;
  }
  // Inverted Worley: 1 at feature points.
  float worley(vec3 p, vec3 period, float seed) {
    p *= period;
    vec3 i = floor(p), f = p - i;
    float best = 4.;
    for (int z = -1; z <= 1; z++) for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
      vec3 o = vec3(x, y, z);
      vec3 d = o + hash(i + o, period, seed) - f;
      best = min(best, dot(d, d));
    }
    return 1. - clamp(sqrt(best), 0., 1.);
  }
  float perlin(vec3 p, vec3 period, float seed) {
    p *= period;
    vec3 i = floor(p), f = p - i;
    vec3 u = f*f*f*(f*(f*6. - 15.) + 10.);
    float v[8];
    for (int k = 0; k < 8; k++) {
      vec3 o = vec3(k & 1, (k >> 1) & 1, k >> 2);
      vec3 g = normalize(hash(i + o, period, seed)*2. - 1. + 1e-4);
      v[k] = dot(g, f - o);
    }
    return mix(mix(mix(v[0], v[1], u.x), mix(v[2], v[3], u.x), u.y),
               mix(mix(v[4], v[5], u.x), mix(v[6], v[7], u.x), u.y), u.z);
  }
  float perlinFbm(vec3 p, vec3 period, int octaves, float seed) {
    float s = 0., a = 1., n = 0.;
    for (int i = 0; i < octaves; i++) { s += a*perlin(p, period, seed + float(i)); n += a; a *= .5; period *= 2.; }
    return clamp(.5 + 1.25*s/n, 0., 1.);
  }
  float worleyFbm(vec3 p, float period, float seed) {
    return .625*worley(p, vec3(period), seed) + .25*worley(p, vec3(period*2.), seed + 1.) + .125*worley(p, vec3(period*4.), seed + 2.);
  }
  float remap(float v, float a, float b, float c, float d) { return c + (v - a)/(b - a)*(d - c); }
`;

// Shape volume. r: Perlin-Worley. g: billows. b: finer billows.
const shape = /* glsl */ `${common}
  void main() {
    vec3 p = vec3(st, layer);
    float n = perlinFbm(p, vec3(4.), 5, 1.);
    float w = worleyFbm(p, 4., 20.);
    float pw = mix(n, w*1.3 - .1, .6);
    float g = worleyFbm(p, 8., 40.);
    float b = worleyFbm(p, 16., 60.);
    gl_FragColor = clamp(vec4(remap(pw, .25, .85, 0., 1.), remap(g, .25, .85, 0., 1.), remap(b, .25, .85, 0., 1.), 1.), 0., 1.);
  }
`;

// Erosion volume. r: billowy Worley fbm. g: turbulent Perlin. b: fine cells.
const detail = /* glsl */ `${common}
  void main() {
    vec3 p = vec3(st, layer);
    float r = worleyFbm(p, 4., 100.);
    float g = perlinFbm(p, vec3(4.), 4, 120.);
    float b = worleyFbm(p, 8., 140.);
    gl_FragColor = clamp(vec4(remap(r, .25, .85, 0., 1.), g, remap(b, .25, .85, 0., 1.), 1.), 0., 1.);
  }
`;

// Weather map. r: cumulus cells. g: broad moisture. b: the cells
// blurred, which marks the updrafts broad enough to build. a: cirrus patches.
const weather = /* glsl */ `${common}
  float cellsAt(vec2 uv) {
    vec3 p = vec3(uv, .37);
    vec2 warp = vec2(perlinFbm(p, vec3(8.), 3, 200.), perlinFbm(p, vec3(8.), 3, 210.)) - .5;
    vec3 q = vec3(uv + .03*warp, .61);
    float big = worley(q, vec3(18.), 220.);
    float mid = worley(q, vec3(36.), 221.);
    float small = worley(q, vec3(72.), 222.);
    float n = perlinFbm(q, vec3(14.), 4, 230.);
    float cells = .62*big + .3*mid + .08*small;
    return clamp(remap(mix(n, cells*1.15, .6), .28, .78, 0., 1.), 0., 1.);
  }
  void main() {
    vec3 p = vec3(st, .37);
    float r = cellsAt(st);
    float b = .2*r;
    for (int i = 0; i < 8; i++) {
      float k = float(i)*.785398;
      b += .1*cellsAt(st + .009*vec2(cos(k), sin(k)));
    }
    float g = perlinFbm(p, vec3(4.), 4, 240.);
    float a = perlinFbm(vec3(st, .13), vec3(3.), 5, 260.);
    gl_FragColor = vec4(r, g, b, a);
  }
`;

// Cirrus. Ice crystals fall through wind shear and trail into fibres,
// so each texel integrates a source field along a curving flow.
// r: fibres. g: veil. b: fine fibres. a: tufts.
const cirrus = /* glsl */ `${common}
  vec2 flowAt(vec2 uv) {
    vec2 w = vec2(perlin(vec3(uv, .5), vec3(3.), 300.), perlin(vec3(uv, .5), vec3(3.), 310.));
    w += .5*vec2(perlin(vec3(uv, .9), vec3(7.), 311.), perlin(vec3(uv, .9), vec3(7.), 312.));
    return normalize(vec2(1., .0) + 2.4*w);
  }
  void main() {
    vec2 uv = st;
    float fib = 0., fine = 0., wsum = 0.;
    for (int i = 0; i < 20; i++) {
      float w = exp(-float(i)/10.);
      fib += w*(perlin(vec3(uv, .3), vec3(12.), 320.) + .6*perlin(vec3(uv, .3), vec3(24.), 321.) + .35*perlin(vec3(uv, .3), vec3(48.), 322.));
      fine += w*(perlin(vec3(uv, .7), vec3(96.), 330.) + .6*perlin(vec3(uv, .7), vec3(192.), 331.));
      wsum += w;
      uv += flowAt(uv)*.0035;
    }
    fib /= wsum; fine /= wsum;
    vec2 warp = vec2(perlinFbm(vec3(st, .5), vec3(4.), 3, 360.), perlinFbm(vec3(st, .5), vec3(4.), 3, 370.)) - .5;
    float veil = perlinFbm(vec3(st + .15*warp, .2), vec3(4., 5., 3.), 7, 350.);
    float tuft = perlinFbm(vec3(st + .1*warp, .8), vec3(12.), 5, 380.);
    gl_FragColor = clamp(vec4(.5 + fib*2.2, veil, .5 + fine*2.6, tuft), 0., 1.);
  }
`;

export const fullscreen = "varying vec2 st; void main(){ st = uv; gl_Position = vec4(position.xy, 0., 1.); }";

export function bakeCloudNoise(renderer: THREE.WebGLRenderer) {
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
  quad.frustumCulled = false;
  const camera = new THREE.Camera();
  const previous = renderer.getRenderTarget();
  const options = {
    depthBuffer: false, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter,
    wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping,
  };
  const targets: THREE.WebGLRenderTarget[] = [];
  function bake(fragmentShader: string, size: number, depth = 0) {
    const material = new THREE.ShaderMaterial({
      uniforms: { layer: { value: 0 } }, vertexShader: fullscreen, fragmentShader, depthTest: false, depthWrite: false,
    });
    quad.material = material;
    let target: THREE.WebGLRenderTarget;
    if (depth) {
      const volume = new THREE.WebGL3DRenderTarget(size, size, depth, options);
      target = volume;
      volume.texture.wrapR = THREE.RepeatWrapping;
      for (let z = 0; z < depth; z++) {
        material.uniforms.layer.value = (z + .5) / depth;
        target.texture.generateMipmaps = z === depth - 1;
        renderer.setRenderTarget(target, z);
        renderer.render(quad, camera);
      }
    } else {
      target = new THREE.WebGLRenderTarget(size, size, options);
      renderer.setRenderTarget(target);
      renderer.render(quad, camera);
    }
    material.dispose();
    targets.push(target);
    return target.texture;
  }
  const shapeMap = bake(shape, 128, 128), detailMap = bake(detail, 64, 64);
  const weatherMap = bake(weather, 512), cirrusMap = bake(cirrus, 1024);
  const result = {
    shape: shapeMap, detail: detailMap, weather: weatherMap, cirrus: cirrusMap,
    // A blurred copy of the weather map for lookups on the CPU.
    coarse(size: number) {
      const material = new THREE.ShaderMaterial({
        uniforms: { map: { value: weatherMap } }, vertexShader: fullscreen, depthTest: false, depthWrite: false,
        fragmentShader: `varying vec2 st; uniform sampler2D map; void main(){ gl_FragColor = textureLod(map, st, ${Math.log2(512 / size).toFixed(1)}); }`,
      });
      const target = new THREE.WebGLRenderTarget(size, size, { depthBuffer: false });
      const copy = new THREE.Mesh(quad.geometry, material);
      copy.frustumCulled = false;
      const before = renderer.getRenderTarget();
      renderer.setRenderTarget(target);
      renderer.render(copy, camera);
      const data = new Uint8Array(size * size * 4);
      renderer.readRenderTargetPixels(target, 0, 0, size, size, data);
      renderer.setRenderTarget(before);
      target.dispose(); material.dispose();
      return data;
    },
    dispose() { for (const t of targets) t.dispose(); },
  };
  renderer.setRenderTarget(previous);
  quad.geometry.dispose();
  return result;
}
