import * as THREE from "three";

// Some WebGL implementations silently return zero even for a comparison
// against a freshly cleared depth buffer. Check the exact sampler used by
// the game, once before scene compilation. Never read back a driving frame.
export function shadowSampling(renderer: THREE.WebGLRenderer) {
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
  const previous = renderer.getRenderTarget();
  try {
    renderer.setRenderTarget(source);
    renderer.clear();
    renderer.setRenderTarget(pixel);
    renderer.render(new THREE.Mesh(plane, check), new THREE.Camera());
    renderer.readRenderTargetPixels(pixel, 0, 0, 1, 1, rgba);
    return rgba[0] > 250 ? THREE.PCFShadowMap : THREE.BasicShadowMap;
  } finally {
    renderer.setRenderTarget(previous);
    plane.dispose();
    check.dispose();
    source.dispose();
    pixel.dispose();
  }
}
