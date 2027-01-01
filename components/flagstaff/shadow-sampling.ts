import * as THREE from "three";
import { abortable } from "./loading";

// Some WebGL implementations silently return zero even for a comparison
// against a freshly cleared depth buffer. Check the exact sampler used by
// the game, once before scene compilation. Never read back a driving frame.
export async function shadowSampling(renderer: THREE.WebGLRenderer, signal: AbortSignal) {
  const depth = new THREE.DepthTexture(2, 2, THREE.UnsignedIntType);
  depth.compareFunction = THREE.LessEqualCompare;
  depth.magFilter = depth.minFilter = THREE.LinearFilter;
  const source = new THREE.WebGLRenderTarget(2, 2, { depthTexture: depth });
  const pixel = new THREE.WebGLRenderTarget(1, 1, { depthBuffer: false });
  const rgba = new Uint8Array(4);
  const plane = new THREE.PlaneGeometry(2, 2);
  const check = new THREE.ShaderMaterial({
    uniforms: { mapDepth: { value: depth } },
    vertexShader: "void main(){ gl_Position = vec4(position.xy,0.,1.); }",
    fragmentShader: `
      uniform highp sampler2DShadow mapDepth;
      void main(){
        float visible = textureLod(mapDepth, vec3(.5), 0.);
        gl_FragColor = vec4(visible,0.,0.,1.);
      }`,
  });
  const scene = new THREE.Scene().add(new THREE.Mesh(plane, check));
  const camera = new THREE.Camera();
  try {
    // Link the probe alongside network transfer. The first synchronous
    // shader lookup on a cold WebKit process can take over a second.
    const previous = renderer.getRenderTarget();
    let compiled: Promise<unknown>;
    try {
      renderer.setRenderTarget(pixel);
      compiled = renderer.compileAsync(scene, camera);
    } finally {
      renderer.setRenderTarget(previous);
    }
    await abortable(compiled, signal);
    signal.throwIfAborted();

    // Restore the framebuffer before yielding to texture uploads.
    const current = renderer.getRenderTarget();
    let reading: Promise<unknown>;
    try {
      renderer.setRenderTarget(source);
      renderer.clear();
      renderer.setRenderTarget(pixel);
      renderer.render(scene, camera);
      reading = renderer.readRenderTargetPixelsAsync(pixel, 0, 0, 1, 1, rgba);
    } finally {
      renderer.setRenderTarget(current);
    }
    try {
      await abortable(reading, signal);
    } catch {
      signal.throwIfAborted();
      // Preserve the hardware test if the pack-buffer fence fails.
      renderer.readRenderTargetPixels(pixel, 0, 0, 1, 1, rgba);
    }
    return rgba[0] > 250 ? THREE.PCFShadowMap : THREE.BasicShadowMap;
  } finally {
    plane.dispose();
    check.dispose();
    source.dispose();
    pixel.dispose();
  }
}
