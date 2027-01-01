import * as THREE from "three";

// Each texel is a displacement in the original car frame. Interpolate the
// eight corners explicitly so the normals can use the exact derivatives of
// the same surface, including across seams between different materials.
const vertex = /* glsl */`
  uniform highp sampler3D crushGrid;
  uniform mat4 crushFrame, crushInverse;
  uniform vec3 crushMin, crushMax;
  uniform bool crushPaint, crushLining;

  void deform(inout vec3 p, inout vec3 n, out float wear) {
    wear = 1.;
    if (crushMin.x > crushMax.x) return;
    vec3 at = (crushFrame * vec4(p, 1.)).xyz;
    if (any(lessThan(at, crushMin)) || any(greaterThan(at, crushMax))) return;
    vec3 size = vec3(textureSize(crushGrid, 0));
    vec3 cell = clamp(at * CRUSH_RESOLUTION + (size-1.) * vec3(.5,0.,.5), vec3(0.), size-1.001);
    ivec3 i = ivec3(cell);
    vec3 f = fract(cell);
    vec3 a = texelFetch(crushGrid, i, 0).xyz;
    vec3 b = texelFetch(crushGrid, i+ivec3(0,1,0), 0).xyz;
    vec3 c = texelFetch(crushGrid, i+ivec3(0,0,1), 0).xyz;
    vec3 d = texelFetch(crushGrid, i+ivec3(0,1,1), 0).xyz;
    vec3 u = texelFetch(crushGrid, i+ivec3(1,0,0), 0).xyz - a;
    vec3 v = texelFetch(crushGrid, i+ivec3(1,1,0), 0).xyz - b;
    vec3 w = texelFetch(crushGrid, i+ivec3(1,0,1), 0).xyz - c;
    vec3 t = texelFetch(crushGrid, i+ivec3(1,1,1), 0).xyz - d;
    a += f.x*u;
    b += f.x*v;
    c += f.x*w;
    d += f.x*t;
    vec3 lo = mix(a,b,f.y), hi = mix(c,d,f.y);
    vec3 move = mix(lo,hi,f.z);
    if (crushLining && abs(at.z) > .54 && abs(at.z+move.z) < abs(at.z)) move.z *= 1.14;
    p += mat3(crushInverse) * move;
    #ifndef CRUSH_DEPTH
      vec3 dx = CRUSH_RESOLUTION * mix(mix(u,v,f.y),mix(w,t,f.y),f.z);
      vec3 dy = CRUSH_RESOLUTION * mix(b-a,d-c,f.z);
      vec3 dz = CRUSH_RESOLUTION * (hi-lo);
      mat3 gradient = mat3(1.) + mat3(dx,dy,dz);
      if (abs(determinant(gradient)) > 1e-6)
        n = normalize(n * mat3(crushInverse) * inverse(gradient) * mat3(crushFrame));
      if (crushPaint) {
        float stress = max(max(-dx.x, -dz.z), max(.57 * abs(dx.y), .65 * abs(dz.x+dx.z)));
        wear = 1. - .55 * smoothstep(.53,1.12,stress);
      }
    #endif
  }
`;

export function crushShader(grid: THREE.Data3DTexture, bounds: THREE.Box3, resolution: number) {
  const shared = {
    crushGrid: { value: grid }, crushMin: { value: bounds.min }, crushMax: { value: bounds.max },
  };
  const restore: (() => void)[] = [];
  const depths = new Map<string, THREE.Material>();
  const standardDepth = new THREE.MeshDepthMaterial();
  function bind(mesh: THREE.Mesh, frame: THREE.Matrix4, paint: boolean, lining: boolean) {
    const original = mesh.material as THREE.Material;
    const shadow = mesh.customDepthMaterial;
    const local = {
      crushFrame: { value: frame }, crushInverse: { value: frame.clone().invert() },
      crushPaint: { value: paint }, crushLining: { value: lining },
    };

    // The same finish can be used on the rigid wheels or in a different
    // frame on the plate. Keep uniforms per panel but share compiled programs.
    function wrap(source: THREE.Material, depth: boolean) {
      const material = source.clone();
      const key = source.customProgramCacheKey();
      material.customProgramCacheKey = () => key + "/crush";
      material.onBeforeCompile = (shader, renderer) => {
        source.onBeforeCompile(shader, renderer);
        Object.assign(shader.uniforms, shared, local);
        const setup = `
          vec3 bent = position, tilted = normal;
          float wear;
          deform(bent, tilted, wear);
        `;
        shader.vertexShader = `#define CRUSH_RESOLUTION ${resolution}.0\n` +
          (depth ? "#define CRUSH_DEPTH\n" : "") + vertex +
          shader.vertexShader.replace("void main() {", "void main() {" + setup)
            .replace("#include <beginnormal_vertex>", "#include <beginnormal_vertex>\nobjectNormal = tilted;")
            .replace("#include <begin_vertex>", "#include <begin_vertex>\ntransformed = bent;")
            .replace("#include <color_vertex>", `
              #include <color_vertex>
              #if defined(USE_COLOR) || defined(USE_COLOR_ALPHA)
                vColor.rgb *= wear;
              #endif
            `)
            .replace(/(paintPosition|scanPoint|leatherPoint)\s*=\s*position;/g, "$1 = bent;");
      };
      return material;
    }

    const surface = mesh.material = wrap(original, false);
    if (mesh.castShadow) {
      // Most of the car shares a frame. Reuse its shadow uniforms rather
      // than switching depth materials for every strip of trim.
      const map = (original as THREE.MeshStandardMaterial).map;
      const key = [shadow?.id, map?.id, original.side, original.shadowSide, lining, ...frame.elements].join("/");
      let depth = depths.get(key);
      if (!depth) {
        depth = wrap(shadow ?? standardDepth, true);
        depths.set(key, depth);
      }
      mesh.customDepthMaterial = depth;
    }
    restore.push(() => {
      mesh.material = original;
      mesh.customDepthMaterial = shadow;
      surface.dispose();
    });
  }
  return {
    bind,
    dispose() {
      for (const release of restore) release();
      for (const depth of depths.values()) depth.dispose();
      standardDepth.dispose();
    },
  };
}
