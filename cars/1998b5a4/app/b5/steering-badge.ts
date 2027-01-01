// Millimetres on the lower spoke's die-cast insert. The GLB already
// models the chrome bezel, both bars and the channels between them.
export const steeringBadge = `
  // The recessed enamel pocket flares slightly towards the top.
  vec2 p = grip.xy;
  p.x -= 5.45 + .026*p.y;
  vec2 aa = max(.55*fwidth(p),vec2(.015));
  vec2 border = vec2(5.25+.017*p.y,6.62)-abs(p-vec2(0.,6.82));
  vec2 fill = smoothstep(-aa,aa,border);

  // Undo the slant of the plaque so the four silver rings stay round.
  // Measure each ring independently so all three intersections survive.
  float y = p.y-10.52;
  vec4 x = p.x+.291*y-vec4(-3.66,-1.22,1.22,3.66);
  vec4 d = abs(sqrt(x*x+y*y)-1.52);
  vec2 pair = min(d.xy,d.zw);
  float width = max(aa.x,aa.y);
  float rings = (1.-smoothstep(.18-width,.18+width,min(pair.x,pair.y)))
              * (1.-smoothstep(.25,1.25,width));
  float enamel = fill.x*fill.y*(1.-rings);

  // The polished faces catch the environment. Light falls away inside
  // the two slots and along the return where the bezel meets the hide.
  float gap = min(abs(p.x-6.22),abs(p.x-11.38));
  float shade = 1.-(1.-smoothstep(.12,.76,gap))*smoothstep(-.76,.08,min(p.y,13.87-p.y));
  float bezel = min(min(p.x+5.6,15.96-p.x),min(p.y,13.87-p.y));
  shade *= .32+.68*smoothstep(-1.,-.21,bezel);
  diffuseColor.rgb *= mix(vec3(3.15,3.05,2.80)*(.08+.92*shade)*(.9+.019*p.y),
                          vec3(3.62,.098,.021),enamel);
  metalnessFactor = mix(.83,.04,enamel);
  roughnessFactor = mix(.21,.27,enamel);
  // The ring print is flush with the enamel under a clear top coat.
  height = -.000018*fill.x*fill.y;
`;
