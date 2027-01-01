// The shoulder, turnouts and adjacent terrain all project the blended
// gravel scan at 3 metres per tile. Keep it continuous across mesh joins.
export const gravelShader = /* glsl */ `
vec2 gravelJitter(vec2 cell) {
  vec3 h = fract(cell.xyx * vec3(.1031,.1030,.0973));
  h += dot(h, h.yzx + 33.33);
  return fract((h.xx + h.yz) * h.zy) - .5;
}

// A smooth, random displacement over a coarser grid breaks up the pale
// stripes in the scan without a second layer of colour, height and normal
// reads. Its Jacobian also transforms mip footprints and the parallax ray.
vec3 gravelPatch(vec2 uv, out mat2 frame) {
  const float frequency = .68, amplitude = .56;
  vec2 cell = floor(uv * frequency), t = fract(uv * frequency);
  vec2 a = gravelJitter(cell), b = gravelJitter(cell+vec2(1.,0.));
  vec2 c = gravelJitter(cell+vec2(0.,1.)), d = gravelJitter(cell+1.);
  vec2 f = t*t*(3.-2.*t);
  vec2 slope = (6.*frequency*amplitude) * t * (1.-t);
  vec2 du = mix(b-a,d-c,f.y), dv = mix(c-a,d-b,f.x);
  frame = mat2(1.) + mat2(du*slope.x,dv*slope.y);
  vec2 jitter = mix(a,b,f.x) + dv*f.y;
  return vec3(uv + amplitude*jitter, dot(jitter,vec2(.27,-.19)));
}

// Warm, iron-rich sediment gathers between cooler exposed chips. Both
// meshes have the same colour scan, so use its yellow cast to locate the
// fines. The jitter field varies their concentration in metre-wide patches.
vec3 gravelSurface(vec3 gravel, float deposit, float z) {
  float fines = smoothstep(.012,.081,gravel.g - gravel.b - .21*deposit);
  float stone = smoothstep(.105,.248,gravel.g + .13*deposit);
  vec3 tint = mix(vec3(.73,.86,.85),vec3(.69,.655,.55),fines);
  vec3 surface = gravel * (tint + .77*deposit) * (.75 + .40*stone);

  // The road and terrain use different snow fields. Between them, both
  // surfaces retain broken crust on deposits along the crest. The opening
  // around Bison Drive warms sooner. Use world metres on both meshes.
  if (z > 3350. && z < 5200.) {
    float crest = smoothstep(3350.,3530.,z) * (1.-smoothstep(5050.,5200.,z));
    float bison = smoothstep(3980.,4080.,z) * (1.-smoothstep(4140.,4250.,z));
    float crust = smoothstep(-.048,.092,deposit + .52*(gravel.g-.17));
    vec3 frost = vec3(.4,.41,.43) * (.76 + 1.29*gravel.g);
    surface = mix(surface,frost,crust*crest*(1.-.76*bison));
  }
  return surface;
}
`;
