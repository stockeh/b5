import * as THREE from "three";

// The door pulls and bumper covers use the same untextured finish.
export function isEnamel(name: string) {
  return name === "B5 body" || name === "A4 bumper" || name === "Door pull pearl";
}

// Warm white ground coat, satin mica midcoat and a much sharper clear
// finish. Use the same optics for the shell, handles, mirror caps and trim.
export function pearl(material: THREE.MeshPhysicalMaterial) {
  material.color.setRGB(0.815, 0.776, 0.682);
  material.metalness = 0.104;
  material.roughness = 0.336;
  material.clearcoat = 1;
  material.clearcoatRoughness = 0.078;
  material.ior = 1.51;
}

// Flake positions are fixed to the metal in object space. Integrate them
// into the broad pearlescent lobe when individual grains become subpixel.
export const mica = `
  float pixel=length(fwidth(paintPosition));
  float flop=1.-clamp(abs(dot(normal,normalize(vViewPosition))),0.,1.);
  diffuseColor.rgb*=mix(vec3(1.01,1.,.97),vec3(.917,.997,1.144),flop*flop);
  if(pixel<.0014) {
    vec3 micaCell=floor(paintPosition*1620.);
    vec3 seed=fract(micaCell*vec3(.1731,.1939,.1173));
    seed+=dot(seed,seed.yzx+27.17);
    float dust=fract((seed.x+seed.y)*seed.z);
    float resolved=1.-smoothstep(.00026,.0014,pixel);
    float grain=(dust-.5)*resolved;
    roughnessFactor+=.105*grain;
    diffuseColor.rgb*=1.+.12*grain;
    normal=normalize(normal+mat3(carView)*(fract(seed)-.5)*(.023*resolved));
  }
`;

// Independent top coat. The fine orange peel only distorts specular
// reflections while the flake normal belongs to the ground coat.
export const lacquer = `
  #ifdef USE_CLEARCOAT
    vec3 p=paintPosition;
    vec2 uv=vec2(p.x+.581*p.y,p.z-.84*p.y);
    vec2 q=vec2(p.z+.84*p.x,p.y-.71*p.x);
    // Average the 2–3 mm peel before it can shimmer in the chase view.
    if(pixel<.0034) {
      vec3 peel=vec3(surfaceVariation(uv*345.),surfaceVariation(q*395.),surfaceVariation(q*260.+uv*151.))-.5;
      float intensity=1.-smoothstep(.0009,.0034,pixel);
      clearcoatNormal=normalize(clearcoatNormal+mat3(carView)*(peel*.011*intensity));
    }
    float bloom=surfaceVariation(q*11.63+uv*1.15);
    roughnessFactor+=.011*(bloom-.5);
    if(p.y<.62) {
      float roadFilm=(1.-smoothstep(.245,.62,p.y))*(.33+.52*bloom+.15*surfaceVariation(uv*vec2(63.,7.)));
      roughnessFactor+=.047*roadFilm;
      diffuseColor.rgb*=1.-.062*roadFilm;
    }
  #endif
`;

// Restrict the cool skylight correction to the ambient term. The fender
// shoulder sees the dome while its vertical return faces the shaded road.
// Direct light and the local ground bounce keep their own colours.
export const roadPaint = `
  #include <lights_fragment_maps>
  vec3 panel = normal * mat3(viewMatrix);
  float height = smoothstep(.20,.62,paintPosition.y);
  irradiance *= skyVisibility(panel) * mix(.53,1.,height);
  float dome = smoothstep(0.,.36,panel.y);
  vec3 fill = mix(vec3(.65,.735,.88),vec3(1.,1.03,1.08),dome);
  irradiance *= mix(vec3(1.),fill,skyLight);
  #ifdef USE_CLEARCOAT
    // Give Three the reflected skyline before Fresnel weighting. The
    // rougher mica lobe uses the filtered environment and diffuse sky.
    vec3 ray = reflect(-geometryViewDir,geometryClearcoatNormal) * mat3(carView);
    clearcoatRadiance = windows(paintPosition,ray);
    float upper = smoothstep(-.21,.49,ray.y);
    vec3 broad = irradiance * RECIPROCAL_PI * mix(.23,2.,upper);
    radiance = mix(radiance,broad,.65);
    #ifdef USE_COLOR_ALPHA
      // The neutral contact bake records the lever shadow inside each
      // finger bowl. Some reflected light still reaches the recess.
      float access = mix(.30,1.,vColor.r);
      clearcoatRadiance *= access;
      radiance *= access;
    #endif
  #endif
`;
