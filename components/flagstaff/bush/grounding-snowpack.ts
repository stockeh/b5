import * as THREE from "three";
import { landform } from "../landform-switch";
import { snowField } from "../terrain-snow";
import type { World } from "../world";
import { smooth } from "./grounding-species";

// The site snow in an instance saturates just past the melt line, while
// the terrain shader scatters that line with a broad drift field. This
// evaluates the same field once on the GPU along the whole route (its
// hash is too sensitive to rounding to repeat on the CPU) and predicts
// how much snow the terrain really draws under each bush.

const TILE = 64, N = 32, HALF = 64;

// Mirrors cliffHash/field in terrain-material.ts and driftField in landform-gfx.ts.
const glsl = /* glsl */ `
float cliffHash(vec2 v) {
  vec3 p = fract(v.xyx * vec3(.1031,.1030,.0973));
  p += dot(p, p.yxz + 33.33);
  return fract((p.x + p.y) * p.z);
}
float field(vec2 p) {
  vec2 a = floor(p), f = fract(p);
  vec2 t = f*f*(3. - 2.*f);
  vec2 left = vec2(cliffHash(a),cliffHash(a+vec2(0,1)));
  vec2 right = vec2(cliffHash(a+vec2(1,0)),cliffHash(a+1.));
  vec2 row = mix(left,right,t.x);
  return mix(row.x,row.y,t.y);
}
float driftField(vec2 p) {
  const mat2 turn = mat2(.8,.6,-.6,.8);
  vec2 a = turn*p*vec2(.055,.085);
  float n = .58*field(a);
  a = turn*a*2.3+7.1;
  n += .29*field(a);
  a = turn*a*2.7+3.3;
  return n + .13*field(a);
}`;

export type DrawnSnow = (x: number, y: number, z: number, shade: number) => number | undefined;

// Snow cover the terrain draws for a retention value and drift offset.
export function coverFrom(retention: number, drift: number, y: number, shade: number, slope = 0) {
  const upland = smooth(y, 1960, 2040);
  const rock = 1 - smooth(1 / Math.hypot(1, slope), .59, .88);
  const amp = 1.35 - .65 * smooth(retention, .4, .7);
  const scatter = retention > .12 ? upland * (amp * drift + .05 * (1 - smooth(retention, .3, .55))) : 0;
  const r = retention + scatter - .48 * rock - (.09 - .06 * upland) * shade;
  const w = .2 - .12 * upland;
  return smooth(r, .49 - w, .49 + w);
}

export async function surveySnow(world: World): Promise<DrawnSnow | null> {
  const renderer = world.renderer;
  if (!landform || !(renderer as { isWebGLRenderer?: boolean } | undefined)?.isWebGLRenderer) return null;
  const model = await snowField(world).catch(() => null);
  if (!model) return null;

  const index = new Map<number, number>(), tiles: number[] = [];
  for (let s = 0; s <= world.length; s += 16) {
    const p = world.sample(s);
    if (p.y < 1900) continue;
    for (let i = Math.floor((p.x - HALF) / TILE); i <= Math.floor((p.x + HALF) / TILE); i++)
      for (let j = Math.floor((p.z - HALF) / TILE); j <= Math.floor((p.z + HALF) / TILE); j++) {
        const k = i * 65536 + j;
        if (!index.has(k)) { index.set(k, tiles.length / 2); tiles.push(i * TILE, j * TILE); }
      }
  }
  const count = tiles.length / 2;
  if (!count) return null;
  const cols = Math.ceil(Math.sqrt(count)), rows = Math.ceil(count / cols);
  const origins = new Float32Array(cols * rows * 4);
  for (let t = 0; t < count; t++) { origins[t * 4] = tiles[t * 2]; origins[t * 4 + 1] = tiles[t * 2 + 1]; }
  const table = new THREE.DataTexture(origins, cols, rows, THREE.RGBAFormat, THREE.FloatType);
  table.needsUpdate = true;
  const W = cols * N, H = rows * N;
  const target = new THREE.WebGLRenderTarget(W, H, { depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
  const material = new THREE.ShaderMaterial({
    uniforms: { origins: { value: table } }, depthTest: false, depthWrite: false,
    vertexShader: "void main(){ gl_Position = vec4(position.xy, 0., 1.); }",
    fragmentShader: `uniform highp sampler2D origins;${glsl}
      void main(){
        ivec2 c = ivec2(gl_FragCoord.xy);
        vec2 o = texelFetch(origins, c / ${N}, 0).xy;
        float d = driftField(o + (vec2(c % ${N}) + .5) * ${(TILE / N).toFixed(1)});
        gl_FragColor = vec4(d, 0., 0., 1.);
      }`,
  });
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  quad.frustumCulled = false;
  const scene = new THREE.Scene(); scene.add(quad);
  const px = new Uint8Array(W * H * 4);
  const prev = renderer.getRenderTarget();
  renderer.setRenderTarget(target); renderer.render(scene, new THREE.Camera());
  renderer.readRenderTargetPixels(target, 0, 0, W, H, px);
  renderer.setRenderTarget(prev);
  target.dispose(); table.dispose(); material.dispose(); quad.geometry.dispose();

  const drift = new Uint8Array(count * N * N);
  for (let t = 0; t < count; t++) for (let j = 0; j < N; j++) for (let i = 0; i < N; i++)
    drift[(t * N + j) * N + i] = px[((Math.floor(t / cols) * N + j) * W + (t % cols) * N + i) * 4];

  const at = (x: number, z: number) => {
    const i = Math.floor(x / TILE), j = Math.floor(z / TILE), t = index.get(i * 65536 + j);
    if (t === undefined) return NaN;
    const u = Math.min(N - 1, Math.floor((x - i * TILE) / TILE * N)), v = Math.min(N - 1, Math.floor((z - j * TILE) / TILE * N));
    return drift[(t * N + v) * N + u] / 255 - .5;
  };
  return (x, y, z, shade) => {
    if (y < 1960) return undefined;
    const d = at(x, z);
    if (d !== d) return undefined;
    const retention = model.visual(x, y, z, world.nearest(x, z));
    const slope = Math.hypot(world.height(x + 1, z) - world.height(x - 1, z), world.height(x, z + 1) - world.height(x, z - 1)) / 2;
    let sum = coverFrom(retention, d, y, shade, slope) * 2, w = 2;
    for (let k = 0; k < 4; k++) {
      const e = at(x + (k === 0 ? 2 : k === 1 ? -2 : 0), z + (k === 2 ? 2 : k === 3 ? -2 : 0));
      if (e === e) { sum += coverFrom(retention, e, y, shade, slope); w++; }
    }
    return sum / w;
  };
}
