import * as THREE from "three";
import type { DisplayState } from "./display-quality";

// Final pass for standard-density displays. The graded frame is redirected
// into an offscreen buffer at scene resolution, then integrated over each
// canvas pixel. Without spare samples a light contrast-gated tent filter
// softens the hardest steps.
export function displayFilter(renderer: THREE.WebGLRenderer, state: DisplayState) {
  const frame = new THREE.WebGLRenderTarget(1, 1, {
    depthBuffer: false, colorSpace: THREE.SRGBColorSpace,
    minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
  });
  // Three tone maps and sRGB encodes only for the canvas or an XR target.
  // Flagging this buffer keeps one grading program for both paths, so
  // moving between displays compiles nothing.
  (frame as THREE.WebGLRenderTarget & { isXRRenderTarget: boolean }).isXRRenderTarget = true;
  const uniforms = {
    graded: { value: frame.texture },
    source: { value: new THREE.Vector2(1, 1) },
    spread: { value: 0 },
    smoothing: { value: 0 },
  };
  const material = new THREE.ShaderMaterial({
    uniforms, depthTest: false, depthWrite: false, toneMapped: false,
    vertexShader: `
      varying vec2 st;
      void main(){ st = uv; gl_Position = vec4(position.xy,0.,1.); }`,
    fragmentShader: /* glsl */ `
      varying vec2 st;
      uniform sampler2D graded;
      uniform vec2 source;
      uniform float spread;
      uniform float smoothing;
      vec3 tap(vec2 p){ return textureLod(graded,p,0.).rgb; }
      float luma(vec3 c){ return dot(c,vec3(.299,.587,.114)); }
      // Four bilinear taps. At half a texel this is an exact 3x3 tent.
      vec3 quad(vec2 o){
        return .25*(tap(st+o)+tap(st-o)+tap(st+vec2(o.x,-o.y))+tap(st+vec2(-o.x,o.y)));
      }
      void main(){
        vec2 px = 1./source;
        vec3 c;
        if (spread > 0.) c = quad(px*spread);
        else {
          c = tap(st);
          vec4 q = vec4(luma(tap(st+vec2(0.,px.y))),luma(tap(st-vec2(0.,px.y))),
                        luma(tap(st+vec2(px.x,0.))),luma(tap(st-vec2(px.x,0.))));
          float m = luma(c);
          float range = max(m,max(max(q.x,q.y),max(q.z,q.w)))-min(m,min(min(q.x,q.y),min(q.z,q.w)));
          float edge = smoothstep(.04,.12,range);
          if (edge > 0.) c = mix(c,quad(.5*px),smoothing*edge);
        }
        gl_FragColor = vec4(c,1.);
      }`,
  });
  const plane = new THREE.PlaneGeometry(2, 2);
  const quad = new THREE.Mesh(plane, material);
  quad.frustumCulled = false;
  const screen = new THREE.Camera();
  const draw = renderer.render;

  function fit() {
    const { profile, width, height } = state;
    if (!profile.resolve) {
      if (frame.width > 1) frame.setSize(1, 1);
      return;
    }
    frame.setSize(width, height);
    uniforms.source.value.set(width, height);
    // Each tap sits a quarter of a canvas pixel off centre. Modest
    // factors take a tighter footprint to keep fine texture crisp.
    const reach = .2 + .05 * THREE.MathUtils.clamp((profile.supersample - 4 / 3) * 6, 0, 1);
    uniforms.spread.value = profile.supersample > 1 ? reach * profile.supersample : 0;
    uniforms.smoothing.value = profile.smoothing;
  }

  // The grading pass is the only draw aimed at the canvas.
  const present: typeof draw = (scene, camera) => {
    if (!state.profile.resolve || !state.width || renderer.getRenderTarget() !== null) {
      draw.call(renderer, scene, camera);
      return;
    }
    try {
      renderer.setRenderTarget(frame);
      draw.call(renderer, scene, camera);
    } finally {
      renderer.setRenderTarget(null);
    }
    draw.call(renderer, quad, screen);
  };
  renderer.render = present;

  return {
    fit,
    async prepare() {
      if (state.profile.resolve) renderer.initRenderTarget(frame);
      await renderer.compileAsync(quad, screen);
    },
    dispose() {
      if (renderer.render === present) renderer.render = draw;
      frame.dispose();
      plane.dispose();
      material.dispose();
    },
  };
}
