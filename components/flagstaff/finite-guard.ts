import * as THREE from "three";

// One NaN or infinite pixel in the HDR frame spreads through every mip
// level built from it, and the glare pass then shows it as a hard-edged
// pale square. Drivers differ in whether overflow saturates and in what
// min() and isnan() return for NaN, so bad values are found from their
// exponent bits and kept out of the mip chain and the final pass.

export const finiteGuard = /* glsl */ `
  // Largest magnitude of the channels, as bits. NaN and Inf sort above
  // every finite value.
  uint hdrPeak(vec3 c) {
    uvec3 b = floatBitsToUint(c) & uvec3(0x7fffffffu);
    return max(b.r, max(b.g, b.b));
  }
  bool hdrBad(vec3 c) { return hdrPeak(c) >= 0x7f800000u; }
  bool hdrBad4(vec4 c) {
    uvec4 b = floatBitsToUint(c) & uvec4(0x7fffffffu);
    return max(max(b.r, b.g), max(b.b, b.a)) >= 0x7f800000u;
  }
  // Zero the bits themselves, so no float arithmetic sees a bad value.
  vec3 hdrClean(vec3 c) {
    uint keep = hdrBad(c) ? 0u : 0xffffffffu;
    return uintBitsToFloat(floatBitsToUint(c) & uvec3(keep));
  }
`;

// Reads the guarded chain at the level the frame's own chain would use.
export const guardedMips = /* glsl */ `
  uniform sampler2D guardedMips;
  vec3 guardedMip(vec2 p, float level) {
    vec3 c = textureLod(guardedMips, p, max(level - 1., 0.)).rgb;
    if (level < 1.) c = mix(hdrClean(textureLod(colorBuffer, p, 0.).rgb), c, level);
    return c;
  }
`;

// A bad pixel borrows the mean of its sound neighbours.
export const guardedPixel = /* glsl */ `
  vec4 guardedPixel(vec2 p) {
    vec4 c = textureLod(colorBuffer, p, 0.);
    if (!hdrBad4(c)) return c;
    ivec2 size = textureSize(colorBuffer, 0) - 1, at = ivec2(p * vec2(size + 1));
    vec4 sum = vec4(0.);
    float n = 0.;
    for (int i = 0; i < 8; i++) {
      int r = i < 4 ? 1 : 3;
      ivec2 o = ivec2(i % 4 == 0 ? r : i % 4 == 1 ? -r : 0, i % 4 == 2 ? r : i % 4 == 3 ? -r : 0);
      vec4 s = texelFetch(colorBuffer, clamp(at + o, ivec2(0), size), 0);
      if (!hdrBad4(s)) { sum += s; n += 1.; }
    }
    return n > 0. ? sum / n : vec4(0., 0., 0., 1.);
  }
`;

// Build the frame's mip chain from sound pixels only. It starts one
// level down, where each bilinear tap averages a 2x2 block.
export function finiteMips(renderer: THREE.WebGLRenderer, source: THREE.Texture) {
  const target = new THREE.WebGLRenderTarget(1, 1, {
    type: THREE.HalfFloatType, depthBuffer: false, generateMipmaps: true,
    minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter,
  });
  const material = new THREE.ShaderMaterial({
    uniforms: { source: { value: source } }, depthTest: false, depthWrite: false, toneMapped: false,
    vertexShader: "varying vec2 st; void main(){ st = uv; gl_Position = vec4(position.xy, 0., 1.); }",
    fragmentShader: /* glsl */ `
      varying vec2 st;
      uniform highp sampler2D source;
      ${finiteGuard}
      void main() {
        vec3 c = textureLod(source, st, 0.).rgb;
        // Hold finite values inside half-float range. Light below zero
        // is an artefact too.
        gl_FragColor = vec4(clamp(hdrClean(c), 0., 60000.), 1.);
      }`,
  });
  const geometry = new THREE.PlaneGeometry(2, 2);
  const quad = new THREE.Mesh(geometry, material);
  quad.frustumCulled = false;
  const scene = new THREE.Scene().add(quad), lens = new THREE.Camera();
  return {
    uniforms: { guardedMips: { value: target.texture } },
    prepare: () => renderer.compileAsync(scene, lens),
    render(width: number, height: number) {
      target.setSize(Math.max(1, width >> 1), Math.max(1, height >> 1));
      renderer.setRenderTarget(target);
      renderer.render(scene, lens);
    },
    dispose() {
      target.dispose();
      material.dispose();
      geometry.dispose();
    },
  };
}
