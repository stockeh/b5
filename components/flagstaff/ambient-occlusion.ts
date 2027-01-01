import * as THREE from "three";

// Ground-truth style ambient occlusion (Jimenez et al. 2016) at half
// resolution. Each texel integrates the visible arc between the two
// horizons of a slice through the depth buffer. A 4×4 interleaved
// rotation is resolved by a depth-aware filter and upsampled in the
// final pass, so the result needs no history.

const range = 60;

const common = /* glsl */ `
  uniform highp sampler2D depthBuffer;
  uniform mat4 invProj;
  vec3 eyeAt(vec2 p, float depth) {
    float w = 1. / (invProj[2].w * (2. * depth - 1.) + invProj[3].w);
    vec2 ndc = p * 2. - 1.;
    return vec3((ndc * vec2(invProj[0][0], invProj[1][1]) + invProj[3].xy) * w, -w);
  }
  vec3 eyeAt(vec2 p) { return eyeAt(p, textureLod(depthBuffer, p, 0.).x); }
`;

export function ambientOcclusion(renderer: THREE.WebGLRenderer, camera: THREE.PerspectiveCamera, depth: THREE.DepthTexture) {
  const make = () => new THREE.WebGLRenderTarget(1, 1, {
    type: THREE.HalfFloatType, format: THREE.RGFormat, depthBuffer: false,
    minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter,
  });
  const target = make(), filtered = make();
  // xy: drawing buffer size. z: device pixels per CSS pixel, so that
  // pixel-sized offsets cover the same angle at any display density.
  const full = new THREE.Vector3(1, 1, 1);
  const material = new THREE.ShaderMaterial({
    depthTest: false, depthWrite: false, toneMapped: false,
    uniforms: {
      depthBuffer: { value: depth },
      invProj: { value: camera.projectionMatrixInverse },
      full: { value: full },
    },
    vertexShader: "void main(){ gl_Position = vec4(position.xy, 0., 1.); }",
    fragmentShader: /* glsl */ `
      ${common}
      uniform vec3 full;
      float fastAcos(float x) {
        float a = abs(x);
        float r = (-.156583 * a + 1.570796) * sqrt(1. - a);
        return x >= 0. ? r : 3.141593 - r;
      }
      void main() {
        vec2 cell = floor(gl_FragCoord.xy);
        vec2 px = 1. / full.xy;
        vec2 uv = (min(cell * 2., full.xy - 1.) + .5) * px;
        vec3 pos = eyeAt(uv);
        float d = -pos.z;
        if (d > ${range}.) { gl_FragColor = vec4(1., d, 0., 1.); return; }
        // Reconstruct the normal from the flatter neighbour on each axis.
        vec2 reach = px * floor(full.z + .5);
        vec3 l = eyeAt(uv - vec2(reach.x, 0.)), r = eyeAt(uv + vec2(reach.x, 0.));
        vec3 b = eyeAt(uv - vec2(0., reach.y)), t = eyeAt(uv + vec2(0., reach.y));
        vec3 dx = abs(l.z - pos.z) < abs(r.z - pos.z) ? pos - l : r - pos;
        vec3 dy = abs(b.z - pos.z) < abs(t.z - pos.z) ? pos - b : t - pos;
        vec3 n = normalize(cross(dx, dy));
        vec3 v = normalize(-pos);
        ivec2 q = ivec2(mod(cell, 4.));
        int index = ((q.x ^ q.y) & 1) * 8 + (q.y & 1) * 4 + (((q.x ^ q.y) >> 1) & 1) * 2 + ((q.y >> 1) & 1);
        float spin = (float(index) + .5) / 16.;
        float jitter = fract(float((q.x * 5 + q.y * 3) & 15) / 16. + .37);
        float radius = 1.6 + .025 * d;
        float pixels = min(radius * .5 * full.y / (d * invProj[1][1]), full.y * .09);
        float falloff = 1. / radius;
        float visible = 0.;
        const int slices = 2, steps = 4;
        for (int s = 0; s < slices; s++) {
          float angle = (float(s) + spin) * (3.14159265 / float(slices));
          vec2 dir = vec2(cos(angle), sin(angle));
          vec3 axisDir = vec3(dir, 0.);
          vec3 ortho = axisDir - dot(axisDir, v) * v;
          vec3 axis = normalize(cross(ortho, v));
          vec3 projected = n - axis * dot(n, axis);
          float len = max(length(projected), 1e-4);
          float cosN = clamp(dot(projected, v) / len, 0., 1.);
          float gamma = sign(dot(ortho, projected)) * fastAcos(cosN);
          vec2 horizon = vec2(cos(gamma + 1.5707963), cos(gamma - 1.5707963));
          vec2 lowest = horizon;
          for (int i = 0; i < steps; i++) {
            float f = (float(i) + jitter) / float(steps);
            vec2 offset = dir * (2. * full.z + f * f * pixels) * px;
            vec3 h0 = eyeAt(uv + offset) - pos;
            vec3 h1 = eyeAt(uv - offset) - pos;
            float l0 = length(h0), l1 = length(h1);
            // Treat depth along the view as thicker so thin branches and
            // stems in front of a surface occlude it less.
            vec2 w = clamp(1.6 - 1.6 * vec2(length(h0 * vec3(1., 1., 1.6)), length(h1 * vec3(1., 1., 1.6))) * falloff, 0., 1.);
            vec2 c = vec2(dot(h0, v) / max(l0, 1e-4), dot(h1, v) / max(l1, 1e-4));
            c = mix(lowest, c, w);
            horizon = mix(max(horizon, c), c, .06);
          }
          float h1a = gamma + max(-fastAcos(clamp(horizon.y, -1., 1.)) - gamma, -1.5707963);
          float h2a = gamma + min(fastAcos(clamp(horizon.x, -1., 1.)) - gamma, 1.5707963);
          float sg = sin(gamma);
          float arc = (cosN + 2. * h1a * sg - cos(2. * h1a - gamma)) + (cosN + 2. * h2a * sg - cos(2. * h2a - gamma));
          visible += len * arc * .25;
        }
        // Forgive the small self-occlusion of faceted ground at grazing angles.
        visible = clamp(visible / float(slices) * 1.05, 0., 1.);
        gl_FragColor = vec4(visible, d, 0., 1.);
      }`,
  });
  // Average one full period of the rotation tile on the same surface.
  const blur = new THREE.ShaderMaterial({
    depthTest: false, depthWrite: false, toneMapped: false,
    uniforms: { source: { value: target.texture } },
    vertexShader: "void main(){ gl_Position = vec4(position.xy, 0., 1.); }",
    fragmentShader: /* glsl */ `
      uniform highp sampler2D source;
      void main() {
        ivec2 c = ivec2(gl_FragCoord.xy), size = textureSize(source, 0) - 1;
        float d = texelFetch(source, c, 0).g;
        if (d > ${range}.) { gl_FragColor = vec4(1., d, 0., 1.); return; }
        float tolerance = 1. / (.07 * d + .08), sum = 0., total = 0.;
        for (int y = -2; y < 2; y++) for (int x = -2; x < 2; x++) {
          vec2 s = texelFetch(source, clamp(c + ivec2(x, y), ivec2(0), size), 0).rg;
          float w = max(0., 1. - abs(s.y - d) * tolerance);
          sum += s.x * w;
          total += w;
        }
        gl_FragColor = vec4(sum / total, d, 0., 1.);
      }`,
  });
  const geometry = new THREE.PlaneGeometry(2, 2);
  const stage = (m: THREE.Material) => {
    const quad = new THREE.Mesh(geometry, m);
    quad.frustumCulled = false;
    return new THREE.Scene().add(quad);
  };
  const scene = stage(material), filter = stage(blur);
  return {
    uniforms: { occlusionMap: { value: filtered.texture } },
    resize(width: number, height: number) {
      const css = renderer.domElement.clientHeight;
      full.set(width, height, css > 0 ? THREE.MathUtils.clamp(height / css, 1, 3) : 1);
      target.setSize(Math.ceil(width / 2), Math.ceil(height / 2));
      filtered.setSize(target.width, target.height);
    },
    prepare: () => Promise.all([renderer.compileAsync(scene, camera), renderer.compileAsync(filter, camera)]),
    render() {
      renderer.setRenderTarget(target);
      renderer.render(scene, camera);
      renderer.setRenderTarget(filtered);
      renderer.render(filter, camera);
    },
    dispose() {
      target.dispose();
      filtered.dispose();
      material.dispose();
      blur.dispose();
      geometry.dispose();
    },
  };
}

export const occlusionResolve = /* glsl */ `
  uniform highp sampler2D occlusionMap;
  // Depth-aware bilinear upsample of the filtered half-resolution map.
  float resolveOcclusion(float d) {
    if (d > ${range}.) return 1.;
    ivec2 size = textureSize(occlusionMap, 0) - 1;
    ivec2 base = ivec2(gl_FragCoord.xy) / 2;
    vec2 f = vec2(ivec2(gl_FragCoord.xy) & 1) * .5;
    float sum = 0., total = 0., nearest = 1., gap = 1e9;
    float tolerance = 1. / (.05 * d + .06);
    for (int i = 0; i < 4; i++) {
      ivec2 o = ivec2(i & 1, i >> 1);
      vec2 s = texelFetch(occlusionMap, min(base + o, size), 0).rg;
      vec2 k = mix(1. - f, f, vec2(o));
      float off = abs(s.y - d) * tolerance;
      float w = (k.x * k.y + .02) * max(0., 1. - off);
      sum += s.x * w;
      total += w;
      if (off < gap) { gap = off; nearest = s.x; }
    }
    // On thin silhouettes no neighbour may match. Ease toward the closest
    // one so edges don't pick up a bright, unoccluded fringe.
    float ao = mix(mix(nearest, 1., .5), sum / max(total, 1e-4), smoothstep(0., .1, total));
    return mix(ao, 1., smoothstep(${range * .45}., ${range}., d));
  }
  // Occlusion belongs to the ambient share of the pixel. Bright, sunlit
  // surfaces keep most of their light; interreflection fills the rest.
  vec3 applyOcclusion(vec3 col, float ao, float weight) {
    float y = dot(col, vec3(.2126, .7152, .0722));
    float ambient = mix(1., .45, smoothstep(.15, .7, y) * sunLight);
    ao *= .4 + .6 * ao;
    float v = mix(1., ao, weight * ambient);
    // Multi-bounce fit, tinted by the surface's own hue.
    vec3 albedo = clamp(col / max(max(col.r, max(col.g, col.b)), 1e-4) * .35, 0., 1.);
    vec3 a = 2.0404 * albedo - .3324, b = -4.7951 * albedo + .6417, c = 2.7552 * albedo + .6903;
    return col * max(vec3(v), ((v * a + b) * v + c) * v);
  }
`;
