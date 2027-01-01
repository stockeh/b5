// Distant Lush Grass. Keep one field of tussocks across the transition
// from the scanned ground to winter cover and then to aerial imagery.
export const distantGrass = /* glsl */ `
  float meadow = smoothstep(5510.,6870.,vTerrain.z);
  float bankGrass = foothills*(1.-smoothstep(240.,590.,vTerrain.x));
  // Use the aerial survey to locate grassland between stands of pine.
  float clearing = smoothstep(.026,.119,dot(photo,vec3(.28,.6,.12)));
  float stand = grassCover*max(meadow,bankGrass)*clearing*smoothstep(5.,8.,vClimate.z)
              * smoothstep(.73,.93,slope.y)*(1.-shade)*(1.-ledge)*(1.-formation)
              * smoothstep(12.,48.,viewDistance)*(1.-smoothstep(1050.,2250.,viewDistance));
  if (stand > 0.) {
    // Wind lays the straw in loose swaths. Break up their orientation
    // across each hollow, keeping the smaller sheaves on the same roots.
    const mat2 wind = mat2(.8,.6,-.6,.8);
    vec2 site = wind*vTerrain.xz;
    vec2 along, across;
    vec2 bend = vec2(field(site*.013,along),field(site*.021+.4,across))-.5;
    // Carry the bend into the filter footprint. A compressed swath
    // needs a coarser mip even on the same terrain triangle.
    mat2 warp = mat2(.013*along,.021*across);
    vec2 dx = wind*groundDx, dy = wind*groundDy;
    vec2 bx = dx*warp, by = dy*warp;
    const vec2 broadScale = vec2(1./221.,1./143.);
    const vec2 spread = vec2(23.,16.);
    vec2 swath = (site+spread*bend)*broadScale;
    vec2 stems = textureGrad(earthArm,swath,(dx+spread*bx)*broadScale,
                             (dy+spread*by)*broadScale).rb-vec2(.8,.5);
    float straw = clamp(3.1*stems.x+2.35*stems.y+.27*bend.y,-.65,.58);
    // The withered grass luminance and the sod normals share one texel.
    // Gradients measured on the ground filter both at shallow angles.
    const vec2 tuftScale = vec2(1./68.,1./45.);
    vec2 clumps = (site+16.*bend.yx)*tuftScale;
    vec2 tx = (dx+16.*bx.yx)*tuftScale, ty = (dy+16.*by.yx)*tuftScale;
    vec3 mat = textureGrad(terrainScans,vec3(clumps,0.),tx,ty).rga;
    vec2 tuft = textureGrad(earthArm,clumps,tx,ty).rb-vec2(.8,.5);
    float crown = clamp(5.8*(mat.z-.555)+1.9*tuft.x+2.8*tuft.y,-.75,.69);
    float tips = smoothstep(-.45,.55,straw+crown);
    vec3 tint = mix(vec3(.8,.73,.6),vec3(1.07,1.08,1.02),tips);
    // Standing grass hides the flattened hay under it. At valley scale
    // preserve the colour and shadows from the original photograph.
    vec3 hay = mix(vec3(.196,.135,.073),vec3(.215,.164,.102),meadow);
    float fill = (.66+.17*tips)*(1.-smoothstep(92.,365.,viewDistance));
    vec3 fieldColor = mix(diffuseColor.rgb,hay*(1.-.37*wetness),fill);
    fieldColor *= tint*(1.+.37*straw+.57*crown);
    diffuseColor.rgb = mix(diffuseColor.rgb,fieldColor,stand);
    vec2 lean = (mat.xy*2.-1.)*wind;
    vec3 grassNormal = vec3(lean.x,0.,lean.y);
    detail = mix(detail,.76*(grassNormal-slope*dot(slope,grassNormal)),stand);
  }
`;
