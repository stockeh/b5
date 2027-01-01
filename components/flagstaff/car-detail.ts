import * as THREE from "three";
import type { World } from "./world";

// A chase car can be only 130 pixels across at the lowest phone scale.
// Rasterize it once, at higher density, then put its coverage and depth
// back into the ordinary scene before drawing spray and other transparencies.
export function carDetail({ scene, renderer, camera }: World, model: THREE.Group, hdr: boolean) {
  const tile = new THREE.WebGLRenderTarget(1, 1, {
    type: hdr ? THREE.HalfFloatType : THREE.UnsignedByteType,
    depthTexture: new THREE.DepthTexture(1, 1, THREE.UnsignedIntType),
  });
  const lens = new THREE.PerspectiveCamera();
  lens.layers.set(1);
  const clip = new THREE.Matrix4();
  const corner = new THREE.Vector3();
  const rect = new THREE.Vector4();
  const surface = new THREE.ShaderMaterial({
    uniforms: {
      rect: { value: rect },
      glass: { value: 1 },
      columns: { value: 2 },
      slant: { value: 0 },
      pixels: { value: new THREE.Vector2() },
      paint: { value: tile.texture },
      depth: { value: tile.depthTexture },
    },
    // The car uses inverse alpha. A clear sample transmits the background,
    // a solid panel transmits nothing and glass transmits the remaining light.
    transparent: true,
    blending: THREE.CustomBlending,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.SrcAlphaFactor,
    blendSrcAlpha: THREE.ZeroFactor,
    blendDstAlpha: THREE.SrcAlphaFactor,
    vertexShader: `
      uniform vec4 rect;
      uniform vec2 pixels;
      void main() {
        gl_Position = vec4(2.*(rect.xy+uv*rect.zw)/pixels-1.,0.,1.);
      }`,
    fragmentShader: `
      uniform vec4 rect;
      uniform float glass;
      uniform float columns;
      uniform float slant;
      uniform sampler2D paint;
      uniform highp sampler2D depth;
      void main() {
        // A single bilinear fetch averages the two or four samples. Keep
        // the closest covered depth for occlusion, contact shading and blur.
        vec2 tap = (gl_FragCoord.xy-rect.xy)*vec2(columns,2.);
        tap.x += slant * (tap.y * .5 - .5);
        vec4 c = textureLod(paint,tap/vec2(textureSize(paint,0)),0.);
        if (c.a >= 1.) discard;
        ivec2 p = ivec2(tap);
        float z = min(texelFetch(depth,p,0).r,texelFetch(depth,p-ivec2(0,1),0).r);
        if (columns > 1.) {
          z = min(z,min(texelFetch(depth,p-ivec2(1,0),0).r,texelFetch(depth,p-1,0).r));
        }
        // Where the view passes through two panes, neither writes depth.
        // Test that glass at the cabin, not at the far clip plane.
        gl_FragDepth = z == 1. ? glass : z;
        gl_FragColor = c;
      }`,
  });
  const patch = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), surface);
  patch.frustumCulled = false;
  patch.renderOrder = -10000;
  patch.visible = false;
  const parts: THREE.Mesh[] = [];
  const panes = new Set<THREE.Material>();

  model.traverse(part => {
    if (!(part instanceof THREE.Mesh)) return;
    parts.push(part);
    if (part.material.transparent && part.material.blending === THREE.CustomBlending) panes.add(part.material);
  });
  // Both cameras see the same lights. The single shadow update must
  // also see both layers, even when the car camera draws first.
  scene.traverse(light => {
    if (!(light instanceof THREE.Light)) return;
    light.layers.enable(1);
    if (light instanceof THREE.DirectionalLight || light instanceof THREE.SpotLight)
      light.shadow.camera.layers.enable(1);
  });
  scene.add(patch);

  function crop(width: number, height: number) {
    // Project the car's local envelope, including mirrors, suspension
    // travel and front steering. Keep the grid locked to whole scene pixels.
    model.updateWorldMatrix(true, false);
    clip.multiplyMatrices(camera.matrixWorldInverse, model.matrixWorld)
      .premultiply(camera.projectionMatrix);
    surface.uniforms.glass.value = .5 + .5 * clip.elements[14] / clip.elements[15];
    let l = width, r = 0, b = height, t = 0;
    for (let i = 0; i < 8; ++i) {
      corner.set(i & 1 ? 2.45 : -2.45, i & 2 ? 1.56 : -.18, i & 4 ? 1.1 : -1.1);
      corner.applyMatrix4(clip);
      if (corner.z >= 1 || corner.z <= -1) return false;
      const x = (corner.x + 1) * width * .5;
      const y = (corner.y + 1) * height * .5;
      l = Math.min(l, x);
      r = Math.max(r, x);
      b = Math.min(b, y);
      t = Math.max(t, y);
    }
    l = Math.max(0, Math.floor(l) - 2);
    b = Math.max(0, Math.floor(b) - 2);
    const w = Math.min(width, Math.ceil(r) + 2) - l;
    const h = Math.min(height, Math.ceil(t) + 2) - b;
    if (w <= 0 || h <= 0 || w > tile.width || h * 2 > tile.height) return false;

    // Spend four samples on a small phone buffer. At higher resolution
    // stagger two samples diagonally at (.75,.25) and (.25,.75). Shearing
    // the projection by one column per scene row places both taps in the
    // same texture column. The half-pixel shift keeps their centre fixed.
    // A broad side view may only fit the vertical pair without the shear.
    const columns = Math.min(width, height) <= 580 && w * 2 <= tile.width ? 2 : 1;
    const slant = columns === 1 && w + h <= tile.width ? 1 : 0;
    const span = w + slant * h;
    surface.uniforms.columns.value = columns;
    surface.uniforms.slant.value = slant;
    rect.set(l, b, w, h);
    tile.viewport.set(0, 0, span * columns, h * 2);
    lens.position.copy(camera.position);
    lens.quaternion.copy(camera.quaternion);
    lens.projectionMatrix.set(
      width / span, slant * height / span, 0, (width - 2 * l - span + slant * (height - 2 * b - 1)) / span,
      0, height / h, 0, (height - 2 * b - h) / h,
      0, 0, 1, 0,
      0, 0, 0, 1,
    ).multiply(camera.projectionMatrix);
    lens.projectionMatrixInverse.copy(lens.projectionMatrix).invert();
    return true;
  }
  return {
    patch,
    resize(width: number, height: number) {
      // Bound RGBA16F + D24 storage at 6.75 MiB even on tablets.
      // Only resize with the scene, never as the camera moves.
      const side = Math.min(768, Math.ceil(Math.min(width, height) * 1.11));
      if (tile.width !== side) {
        tile.setSize(side, side);
        // Populate the framebuffer during scene preparation so the first
        // driving frame doesn't pay for allocation and depth attachment.
        renderer.initRenderTarget(tile);
      }
      surface.uniforms.pixels.value.set(width, height);
    },
    draw(target: THREE.WebGLRenderTarget) {
      if (!crop(target.width, target.height)) return false;
      const update = scene.matrixWorldAutoUpdate;
      try {
        for (const part of parts) part.layers.set(1);
        for (const pane of panes) pane.blendDstAlpha = THREE.OneMinusSrcAlphaFactor;
        renderer.setRenderTarget(tile);
        renderer.render(scene, lens);
        scene.matrixWorldAutoUpdate = false;
        patch.visible = true;
        renderer.setRenderTarget(target);
        renderer.render(scene, camera);
        return true;
      } finally {
        scene.matrixWorldAutoUpdate = update;
        patch.visible = false;
        for (const part of parts) part.layers.set(0);
        for (const pane of panes) pane.blendDstAlpha = THREE.ZeroFactor;
      }
    },
    dispose() {
      patch.removeFromParent();
      patch.geometry.dispose();
      surface.dispose();
      tile.dispose();
    },
  };
}
