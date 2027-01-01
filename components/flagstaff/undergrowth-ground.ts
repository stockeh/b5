// Ground under grown shrubs, read from the second channel of the contact
// map (see `bed` in forest-shadows.ts). Runs once after the near ground
// is shaded, so the direct and cached terrain paths agree.
export const shrubBeds = /* glsl */ `
  vec2 bedUV = (vTerrain.xz-nearBounds.xy) / nearBounds.zw;
  if (all(lessThan(abs(bedUV-.5),vec2(.5)))) {
    float bed = textureLod(nearOcclusion,bedUV,0.).g * smoothstep(4.5,5.3,vClimate.z);
    if (bed > .004) {
      const float bedStep = .375;
      vec2 o = vec2(bedStep/nearBounds.z,0.);
      vec2 rise = vec2(textureLod(nearOcclusion,bedUV+o,0.).g-textureLod(nearOcclusion,bedUV-o,0.).g,
                       textureLod(nearOcclusion,bedUV+o.yx,0.).g-textureLod(nearOcclusion,bedUV-o.yx,0.).g) / (2.*bedStep);
      // Break the dome up with the ground's own grain.
      vec2 grain = textureGrad(earthArm,vTerrain.xz*.61,groundDx*.61,groundDy*.61).rb-vec2(.8,.5);
      float lumps = clamp(2.2*grain.y+1.6*grain.x,-.5,.5);
      float white = smoothstep(.28,.5,diffuseColor.b);
      float loose = smoothstep(.55,.8,groundUp);
      // Snow caught between the stems piles into a low mound. Soil
      // gathers far less.
      vec3 mound = vec3(-rise.x,0.,-rise.y) * mix(.08,.5,white) * loose;
      mound -= slope*dot(mound,slope);
      detail += mound;
      // Stems hide the sky close to the collar. Some of the shade also
      // reaches direct light, which keeps it legible in low sun.
      float core = bed*bed*(1.6-.6*bed);
      float held = clamp(mix(bed, core, .35+.3*white) + .7*lumps*bed*(1.-bed), 0., 1.);
      vec3 soil = mix(vec3(1.),vec3(.86,.74,.64),bed*(1.-white));
      vec3 cool = mix(vec3(1.),vec3(.86,.91,1.),held*white);
      diffuseColor.rgb *= soil*cool;
      ambient *= 1. - mix(.58,.55,white)*held;
      // A fixed share of skylight from one quarter models the mound
      // even where the sun does not reach it.
      float form = dot(mound.xz, vec2(.6,.8)) - .35*dot(mound.xz,mound.xz);
      ambient *= 1. + clamp(.6*form,-.22,.16)*white;
      sunlight *= 1. - mix(.5,.38,white)*held;
    }
  }
`;
