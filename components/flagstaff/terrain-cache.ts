import * as THREE from "three";
import type { World } from "./world";
import { distantRidges } from "./ridge-light";
import { distantGrass } from "./distant-grass";
import { fillLitter, litterLayers } from "./bush/grounding-terrain";
import { fillGround, groundLayers } from "./r5/ground-scans";
import { shareAtlas } from "./r5/handoff";

// Runtime virtual texture for the blended ground material. The near-field
// shading (about fifteen reads and a dozen noise lookups per pixel) is
// evaluated once per world texel into a toroidal clipmap around the car.
// Pixels whose footprint is close to a cached texel read two layers
// instead. Close, steep and zoomed-in ground keeps the direct path.

type Uniforms = Record<string, THREE.IUniform>;
export interface CacheRing { mesh: THREE.Mesh; reach: number }
// A lighter shader for the direct path, with its bake and live hooks.
export interface CacheDirect { shade: string; bake: string; live: (shade: string) => string }

const SIZE = 1536;
const LEVELS = 5;
const TEXEL = 1 / 64;
const ROOT_LEVELS = 3; // levels that keep the ground under snow for live root clearing
const SNAP = 64;
const TILE = 512;
const MARGIN = SNAP + 16;
const f = (x: number) => (Number.isInteger(x) ? x.toFixed(1) : x.toFixed(7));

function swap(src: string, from: string | RegExp, to: string) {
  const out = src.replace(from, () => to);
  if (out === src) throw new Error("Terrain cache anchor missing: " + from);
  return out;
}

const basis = /* glsl */ `
// Tangent frame of the geometric normal, so detail on steep banks survives.
void cacheBasis(vec3 n, out vec3 t, out vec3 b) {
  t = normalize(vec3(n.y + .05, -n.x, 0.));
  b = cross(t, n);
  t = cross(n, b);
}
const float cacheTilt = 1.6;
`;

export function terrainCache(world: World, anchor: THREE.Vector3, uniforms: Uniforms, functions: string, shade: string, direct?: CacheDirect) {
  try { return build(world, anchor, uniforms, functions, shade, direct); }
  catch (error) { console.warn(error); return null; }
}

function build(world: World, anchor: THREE.Vector3, uniforms: Uniforms, functions: string, shade: string, direct?: CacheDirect) {
  const renderer = world.renderer;
  const start = shade.indexOf("if (farBlend < 1.) {");
  const end = shade.indexOf(distantGrass);
  if (start < 0 || end < 0) throw new Error("Terrain cache anchors missing");
  const head = shade.slice(0, start), near = shade.slice(start, end), tail = shade.slice(end);
  const reach0 = (SIZE / 2 - MARGIN) * TEXEL;
  const last = LEVELS - 1;

  // ---------- bake ----------
  let bakeHead = swap(head, "float viewDistance = length(vViewPosition);", "float viewDistance = bakeRange.x;");
  bakeHead = swap(bakeHead, distantRidges, "float overlook = 0.; vec3 ridgeSunlight = vec3(0.);");
  bakeHead = swap(bakeHead, "float pixelWidth = abs(dFdy(vViewPosition.y/vViewPosition.z)*vViewPosition.z);", "float pixelWidth = bakeRange.y;");
  bakeHead = swap(bakeHead, "if (farBlend > 0. && viewDistance < winterRange) {", "farBlend = 0.;\n  if (false) {");
  // The live pass applies the distance tint itself.
  bakeHead = swap(bakeHead, "float soilTint = smoothstep(8.,85.,viewDistance);", "float soilTint = 1.;");
  let bakeNear = swap(near, "vec3 ray = surfaceRay(vTerrain,slope);", "vec3 ray = vec3(0.);");
  bakeNear = swap(bakeNear, "float normalWeight = 1.-smoothstep(.056,normalFootprint,pixelWidth);", "float normalWeight = 1.;");
  bakeNear = swap(bakeNear, "if (all(lessThan(abs(rootUV-.5),vec2(.5)))) roots = textureLod(nearOcclusion,rootUV,0.).r;", "");
  bakeNear = swap(bakeNear, "float snowRoughness = .87;", "float snowRoughness = .87;\n    vec3 underSnow = terrainColor;");
  const stop = bakeNear.indexOf("ambient = mix(mix(ambient*surfaceAO");
  if (stop < 0) throw new Error("Terrain cache anchor missing: ambient");
  bakeNear = bakeNear.slice(0, stop) + `
    vec3 ct, cb; cacheBasis(normalize(vSlope), ct, cb);
    vec3 cd = detail + broadRelief*(1.-verge)*(1.-footpath);
    float ao = mix(surfaceAO, .93/max(ambient,.5), verge);
    float turf = (1.-snow)*(1.-bedrock)*(1.-verge)*(1.-footpath)*(1.-duff)*(1.-.8*rubble);
    outColor = vec4(sqrt(clamp(terrainColor,0.,1.)), clamp(ao,0.,1.));
    outData = vec4(clamp(vec2(dot(cd,ct),dot(cd,cb))/cacheTilt*.5+.5,0.,1.), roughnessNear, turf);
    outUnder = vec4(sqrt(clamp(underSnow,0.,1.)), snowMargin > .5 ? clamp((melt-.49)/.8+.25,0.,1.) : 0.);
    ${direct?.bake ?? ""}
  }`;
  const bakeRange = { value: new THREE.Vector2() };
  const bakeRect = { value: new THREE.Vector4() };
  const bakeMaterial = new THREE.ShaderMaterial({
    name: "Terrain cache bake",
    glslVersion: THREE.GLSL3,
    uniforms: { ...uniforms, bakeRange, bakeRect },
    depthTest: false, depthWrite: false, side: THREE.DoubleSide, blending: THREE.NoBlending,
    vertexShader: `
      in vec3 surface; out vec3 vTerrain, vClimate, vSlope; out vec4 vReceiverPlane;
      uniform vec4 bakeRect;
      void main(){ vTerrain=position; vClimate=surface; vSlope=normal; vReceiverPlane=vec4(0.);
        gl_Position=vec4((position.xz-bakeRect.xy)/bakeRect.zw*2.-1.,0.,1.); }`,
    fragmentShader: `
      precision highp sampler2DArray;
      uniform vec2 bakeRange;
      layout(location=0) out vec4 outColor; layout(location=1) out vec4 outData; layout(location=2) out vec4 outUnder;
      vec3 vViewPosition;
      #define texture2D texture
      ${functions.replaceAll("varying ", "in ")}
      ${basis}
      void main(){ vViewPosition=vec3(0.,0.,bakeRange.x); vec4 diffuseColor=vec4(1.);
      ${bakeHead}${bakeNear} }`,
  });
  shareAtlas(world, bakeMaterial);

  // ---------- live ----------
  const liveFns = functions.replace(/screeColor,\s*/, "") + /* glsl */ `
uniform highp sampler2DArray groundCache;
uniform vec3 cacheCenter;
uniform float cacheScale;
${basis}
vec4 screeTap(vec2 uv, vec2 dx, vec2 dy) {
  vec3 c = textureGrad(terrainScans, vec3(uv,4.), dx, dy).rgb;
  return vec4(mix(c/12.92, pow((c+.055)/1.055, vec3(2.4)), step(.04045,c)), 1.);
}
void cacheTap(vec2 p, float level, out vec4 c, out vec4 d) {
  vec2 uv = p * (${f(1 / (SIZE * TEXEL))} * exp2(-level));
  c = textureLod(groundCache, vec3(uv, level*2.), 0.);
  d = textureLod(groundCache, vec3(uv, level*2.+1.), 0.);
}
`;
  if (liveFns.includes("screeColor")) throw new Error("Terrain cache anchor missing: screeColor");
  const gate = 1.9; // cached texels per pixel before falling back
  const live = /* glsl */ `
  float cacheUse = 0.;
  vec3 cacheColor = vec3(0.), cacheDetail = vec3(0.);
  float cacheAO = 1., cacheRough = .95, cacheTurf = 1.;
  if (farBlend < 1. && cacheCenter.z > 0.) {
    vec2 cp = vTerrain.xz;
    vec2 off = abs(cp - cacheCenter.xy);
    float r = max(max(off.x, off.y), 1e-3);
    float lodAt = log2(r/${f(reach0)}) + 1.;
    // Texel size on the surface against the pixel footprint. Zoomed
    // views, supersampling and steep banks stay on the direct path longer.
    float have = ${f(TEXEL)} * exp2(max(lodAt - .5, 0.));
    float stretch = 1./max(groundUp, .3);
    float ratio = have*mix(1.,stretch,0.6)/max(pixelWidth*cacheScale,1e-5);
    cacheUse = (1.-smoothstep(${f(gate)}, ${f(gate * 1.35)}, ratio))
             * (1.-smoothstep(${f(last + .85)}, ${f(last + 1)}, lodAt));
    if (cacheUse > 0.) {
      float lx = length(groundDx), ly = length(groundDy);
      float major = max(lx,ly), minor = min(lx,ly);
      float foot = max(minor, major*.25)*0.8;
      float lod = clamp(max(lodAt, log2(max(foot,1e-5)/${f(TEXEL)})), 0., ${f(last)});
      float l0 = floor(lod), fr = smoothstep(.7, 1., lod-l0);
      vec4 c, d;
      vec2 axis = lx > ly ? groundDx : groundDy;
      float spread = major/(${f(TEXEL)}*exp2(l0));
      if (spread > 1.6) {
        vec4 c2, d2; vec2 o = axis*min(.25, .6/spread*1.5);
        cacheTap(cp-o, l0, c, d); cacheTap(cp+o, l0, c2, d2);
        c = .5*(c+c2); d = .5*(d+d2);
      } else cacheTap(cp, l0, c, d);
      if (fr > 0. && l0 < ${f(last)}) { vec4 c2,d2; cacheTap(cp, l0+1., c2, d2); c=mix(c,c2,fr); d=mix(d,d2,fr); }
      vec3 ct, cb; cacheBasis(normalize(vSlope), ct, cb);
      vec2 dd = (d.xy*2.-1.)*cacheTilt;
      cacheColor = c.rgb*c.rgb; cacheAO = c.a; cacheRough = d.z; cacheTurf = d.w;
      float open = smoothstep(.012, .16, dot(photo, vec3(.28,.6,.12)));
      float tint = .63 + .46*open;
      float undo = mix(1., tint, soilTint)/tint;
      vec2 rootUV = (cp-nearBounds.xy) / nearBounds.zw;
      float roots = 0.;
      if (all(lessThan(abs(rootUV-.5),vec2(.5)))) roots = textureLod(nearOcclusion,rootUV,0.).r;
      float bare = 1.-smoothstep(.3,.5,cacheColor.b);
      cacheColor *= mix(1., undo, bare);
      if (roots > .01) {
        cacheColor *= mix(vec3(1.),vec3(.82,.58,.46),smoothstep(.05,.54,shade+roots*.85)*(1.-smoothstep(.05,.54,shade))*bare);
        if (l0 < ${f(ROOT_LEVELS)}) {
          vec4 u = textureLod(groundCache, vec3(cp*(${f(1 / (SIZE * TEXEL))}*exp2(-l0)), ${f(LEVELS * 2)}+l0), 0.);
          if (u.a > .2) {
            float m = (u.a-.25)*.8;
            float was = smoothstep(-.05,.05,m), now = smoothstep(-.05,.05,m-.42*roots);
            float cleared = clamp((was-now)/max(was,.01),0.,1.);
            cacheColor = mix(cacheColor, u.rgb*u.rgb*undo*mix(vec3(1.),vec3(.82,.58,.46),smoothstep(.05,.54,shade+roots*.85)), cleared);
          }
        }
        cacheColor *= 1.-.68*roots;
        cacheTurf *= 1.-smoothstep(.05,.54,shade+roots*.85)*(1.-smoothstep(.05,.54,shade));
      }
      float nw = 1.-smoothstep(.056,normalFootprint,pixelWidth);
      cacheDetail = (ct*dd.x + cb*dd.y)*mix(.45,1.,nw);
    }
  }
`;
  let liveNear = (direct ? direct.shade.slice(direct.shade.indexOf("if (farBlend < 1.) {"), direct.shade.indexOf(distantGrass)) : near).replaceAll("textureGrad(screeColor,", "screeTap(");
  if (liveNear.includes("screeColor")) throw new Error("Terrain cache: unhandled scree read");
  liveNear = swap(liveNear, "if (farBlend < 1.) {", "if (farBlend < 1. && cacheUse < 1.) {");
  liveNear = swap(liveNear, "ambient = mix(mix(ambient*surfaceAO, .93, verge), ambient, farBlend);",
    `float liveAO = mix(surfaceAO, .93/max(ambient,1e-3), verge);
    liveAO = mix(liveAO, cacheAO, cacheUse);
    roughnessNear = mix(roughnessNear, cacheRough, cacheUse);
    terrainColor = mix(terrainColor, cacheColor, cacheUse);
    ambient = mix(ambient*liveAO, ambient, farBlend);`);
  liveNear = swap(liveNear, "detail = (detail*normalWeight + broadRelief*(1.-verge)*(1.-footpath))*(1. - farBlend);",
    "detail = mix(detail*normalWeight + broadRelief*(1.-verge)*(1.-footpath), cacheDetail, cacheUse)*(1. - farBlend);");
  liveNear = swap(liveNear, "grassCover = mix(turf,grassCover,farBlend);", "grassCover = mix(mix(turf,cacheTurf,cacheUse),grassCover,farBlend);");
  const only = /* glsl */ `
  if (farBlend < 1. && cacheUse >= 1.) {
    ambient = mix(ambient*cacheAO, ambient, farBlend);
    groundRoughness = mix(cacheRough, groundRoughness, farBlend);
    diffuseColor.rgb = mix(cacheColor, hills, farBlend);
    detail = cacheDetail*(1.-farBlend);
    grassCover = mix(cacheTurf, grassCover, farBlend);
  }
`;

  // ---------- storage ----------
  const scratch = new THREE.WebGLRenderTarget(TILE, TILE, {
    count: 3, depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, generateMipmaps: false,
  });
  const store = new THREE.DataArrayTexture(null, SIZE, SIZE, LEVELS * 2 + ROOT_LEVELS);
  store.source.dataReady = false;
  store.wrapS = store.wrapT = THREE.RepeatWrapping;
  store.magFilter = store.minFilter = THREE.LinearFilter;
  store.generateMipmaps = false;
  store.needsUpdate = true;
  renderer.initTexture(store);
  const bakeScene = new THREE.Scene();
  const bakeCamera = new THREE.Camera();
  const scans = foldGravel(world, uniforms.screeColor.value as THREE.Texture, bakeCamera);
  // The road is built after the terrain and reads only the first layers,
  // so it can share the extended array and the original can go.
  bakeMaterial.uniforms.terrainScans = { value: scans };
  world.terrainScans.dispose();
  world.terrainScans = scans;

  let rings: (CacheRing & { bake: THREE.Mesh })[] = [];
  const levels = Array.from({ length: LEVELS }, (_, i) => ({ texel: TEXEL * 2 ** i, x: NaN, z: NaN }));
  const center = new THREE.Vector3();
  const scale = { value: 1 }, buffer = new THREE.Vector2();
  const region = new THREE.Box2(), dest = new THREE.Vector3();
  let wet = world.wetness.value, rolled = false;
  const bakedAt = new THREE.Vector3(NaN, 0, NaN);
  const wrap = (v: number) => ((v % SIZE) + SIZE) % SIZE;

  function tile(i: number, x0: number, z0: number, w: number, h: number) {
    const t = levels[i].texel;
    const ax = x0 * t, az = z0 * t, bx = ax + w * t, bz = az + h * t;
    bakeRect.value.set(ax, az, w * t, h * t);
    const far = Math.max(Math.abs(ax - anchor.x), Math.abs(bx - anchor.x), Math.abs(az - anchor.z), Math.abs(bz - anchor.z));
    const nx = Math.max(ax - anchor.x, anchor.x - bx, 0), nz = Math.max(az - anchor.z, anchor.z - bz, 0);
    const close = Math.max(nx, nz);
    let covered = false;
    for (const ring of rings) {
      ring.bake.visible = !covered && close < ring.reach + 2;
      if (far < ring.reach - 2) covered = true;
    }
    scratch.viewport.set(0, 0, w, h);
    renderer.setRenderTarget(scratch);
    renderer.render(bakeScene, bakeCamera);
    for (let oz = 0; oz < h;) {
      const dz = wrap(z0 + oz), ch = Math.min(h - oz, SIZE - dz);
      for (let ox = 0; ox < w;) {
        const dx = wrap(x0 + ox), cw = Math.min(w - ox, SIZE - dx);
        region.min.set(ox, oz); region.max.set(ox + cw, oz + ch);
        renderer.copyTextureToTexture(scratch.textures[0], store, region, dest.set(dx, dz, i * 2));
        renderer.copyTextureToTexture(scratch.textures[1], store, region, dest.set(dx, dz, i * 2 + 1));
        if (i < ROOT_LEVELS) renderer.copyTextureToTexture(scratch.textures[2], store, region, dest.set(dx, dz, LEVELS * 2 + i));
        ox += cw;
      }
      oz += ch;
    }
  }
  function bake(i: number, x0: number, z0: number, w: number, h: number) {
    if (w <= 0 || h <= 0) return;
    const t = levels[i].texel;
    bakeRange.value.set(Math.max(14, reach0 * 2 ** i * .75), t);
    for (let z = 0; z < h; z += TILE) for (let x = 0; x < w; x += TILE)
      tile(i, x0 + x, z0 + z, Math.min(TILE, w - x), Math.min(TILE, h - z));
  }

  function update(seek?: boolean) {
    if (!rings.length) return;
    // Judge the gate in output pixels, so supersampling keeps the same
    // cached area as a plain render.
    scale.value = THREE.MathUtils.clamp(renderer.getDrawingBufferSize(buffer).y / Math.max(1, renderer.domElement.height), 1, 1.5);
    // A seek after travelling rebakes everything, so a given place
    // always looks the same however the car arrived there.
    const moved = anchor.x !== bakedAt.x || anchor.z !== bakedAt.z;
    const reset = wet !== world.wetness.value || (!!seek && (rolled || moved));
    if (reset) { rolled = false; bakedAt.copy(anchor); }
    wet = world.wetness.value;
    let began = false;
    const prev = renderer.getRenderTarget(), auto = renderer.autoClear;
    for (let i = 0; i < LEVELS; i++) {
      const L = levels[i];
      const x = Math.floor(anchor.x / L.texel / SNAP) * SNAP - SIZE / 2;
      const z = Math.floor(anchor.z / L.texel / SNAP) * SNAP - SIZE / 2;
      const dx = x - L.x, dz = z - L.z;
      if (!reset && dx === 0 && dz === 0) continue;
      if (!began) { renderer.autoClear = false; began = true; }
      if (reset || !(Math.abs(dx) < SIZE / 2 && Math.abs(dz) < SIZE / 2)) bake(i, x, z, SIZE, SIZE);
      else {
        rolled = true;
        if (dx > 0) bake(i, L.x + SIZE, z, dx, SIZE); else if (dx < 0) bake(i, x, z, -dx, SIZE);
        const a = Math.max(x, L.x), b = Math.min(x, L.x) + SIZE;
        if (dz > 0) bake(i, a, L.z + SIZE, b - a, dz); else if (dz < 0) bake(i, a, z, b - a, -dz);
      }
      L.x = x; L.z = z;
    }
    if (began) { renderer.autoClear = auto; renderer.setRenderTarget(prev); }
    center.set((levels[0].x + SIZE / 2) * TEXEL, (levels[0].z + SIZE / 2) * TEXEL, 1);
  }

  return {
    functions: liveFns, shade: direct ? direct.live(head + live + liveNear + only + tail) : head + live + liveNear + only + tail,
    uniforms: { groundCache: { value: store }, cacheCenter: { value: center }, cacheScale: scale, terrainScans: { value: scans } } as Uniforms,
    update,
    attach(list: CacheRing[]) {
      rings = list.map((ring, i) => {
        const m = new THREE.Mesh(ring.mesh.geometry, bakeMaterial);
        m.frustumCulled = false; m.renderOrder = list.length - i; m.matrixAutoUpdate = false;
        bakeScene.add(m);
        return { ...ring, bake: m };
      });
    },
    dispose() { store.dispose(); scratch.dispose(); bakeMaterial.dispose(); scans.dispose(); },
  };
}

// Move the gravel scan into a fifth layer of the scan array. That frees
// the one sampler the cache needs inside WebGL 2's sixteen.
function foldGravel(world: World, gravel: THREE.Texture, camera: THREE.Camera) {
  const { renderer, terrainScans: src } = world;
  const n = src.image.width;
  const scans = new THREE.DataArrayTexture(null, n, n, 5 + litterLayers(world) + groundLayers(world));
  scans.source.dataReady = false;
  scans.wrapS = scans.wrapT = THREE.RepeatWrapping;
  scans.magFilter = THREE.LinearFilter; scans.minFilter = THREE.LinearMipmapLinearFilter;
  scans.generateMipmaps = true; scans.anisotropy = src.anisotropy; scans.needsUpdate = true;
  renderer.initTexture(scans);
  scans.mipmapsAutoUpdate = false;
  renderer.copyTextureToTexture(src, scans, new THREE.Box3(new THREE.Vector3(), new THREE.Vector3(n, n, 4)), new THREE.Vector3());
  const target = new THREE.WebGLRenderTarget(n, n, { depthBuffer: false });
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
    uniforms: { t: { value: gravel } }, depthTest: false, depthWrite: false,
    vertexShader: "varying vec2 v; void main(){ v=uv; gl_Position=vec4(position.xy,0.,1.); }",
    fragmentShader: "uniform sampler2D t; varying vec2 v; void main(){ vec3 c=textureLod(t,v,0.).rgb; gl_FragColor=vec4(mix(c*12.92,1.055*pow(c,vec3(1./2.4))-.055,step(.0031308,c)),1.); }",
  }));
  quad.frustumCulled = false;
  const prev = renderer.getRenderTarget();
  renderer.setRenderTarget(target); renderer.render(quad, camera); renderer.setRenderTarget(prev);
  scans.mipmapsAutoUpdate = true;
  renderer.copyTextureToTexture(target.texture, scans, new THREE.Box2(new THREE.Vector2(), new THREE.Vector2(n, n)), new THREE.Vector3(0, 0, 4));
  target.dispose(); quad.geometry.dispose(); quad.material.dispose();
  fillGround(world, scans);
  fillLitter(world, scans);
  return scans;
}
