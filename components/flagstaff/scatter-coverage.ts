import type * as THREE from "three";

// Fade a small mesh without lifting its foot, shrinking its silhouette or
// changing the size of its texture. Keep the dither attached to the object,
// including in the shadow pass, so the pattern follows a moving camera.
export function scatterCoverage(
  material: THREE.Material, samples: number, coverage: string, declarations = "",
) {
  const key = material.customProgramCacheKey();
  material.customProgramCacheKey = () => `${key}/scatter/${samples}/${coverage}/${declarations}`;
  material.alphaToCoverage = samples > 1;
  material.onBeforeCompile = shader => {
    const varyings = "varying float vScatterCover; varying vec3 vGrain;\n";
    shader.vertexShader = varyings + declarations + "\n" + shader.vertexShader.replace("#include <begin_vertex>", `
      #include <begin_vertex>
      vScatterCover = ${coverage};
      // Work in metres relative to the instance to retain sub-centimetre
      // detail even kilometres from the origin. Offset repeated shapes.
      vGrain = mat3(instanceMatrix) * position + fract(instanceMatrix[3].xyz);
    `);
    shader.fragmentShader = varyings + shader.fragmentShader.replace("#include <clipping_planes_fragment>", `
      #include <clipping_planes_fragment>
      if (vScatterCover < 1.) {
        // Stochastic rounding smooths the few available coverage steps.
        // The single-sample and depth passes use the same mask as a cutout.
        vec3 cell = floor(vGrain * 128.);
        float mask = fract(52.9829189 * fract(dot(cell, vec3(.06711056,.00583715,.09171))));
        const float levels = ${Math.max(1, samples)}.;
        float count = floor(levels * vScatterCover + mask);
        if (count == 0.) discard;
        diffuseColor.a *= count / levels;
      }
    `);
  };
}
