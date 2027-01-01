import { lampOptics, parkingBulb, rearLens, reverseLens } from "./lenses";

// Photometric adjustments for the attached B5 shell. Coordinates are in
// metres. Keep the painted bumper, light stacks and glazing independent.
export const coachwork = `
  vec3 pos=carEye-(vec4(vViewPosition,0.)*carView).xyz;
  vec3 n=(vec4(normal,0.)*carView).xyz;
  vec3 eye=normalize(carEye-pos);
  vec3 ray=reflect(-eye,n);
  float day=1.-warm-dusk;
  float edge=pow(max(0.,1.-abs(dot(eye,n))),3.);
  vec3 sky=windows(pos,ray);
`;
export const paintFinish = `
  vec3 pos=paintPosition;
  outgoingLight*=mix(.065,1.,smoothstep(.155,.225,pos.y));
  // The return of the Euro pressing cuts off illumination from above.
  float opening=smoothstep(2.041,2.072,pos.x)*(1.-smoothstep(.286,.311,abs(pos.z)));
  float hood=smoothstep(.744,.781,pos.y)*(1.-smoothstep(.783,.79,pos.y));
  outgoingLight*=1.-opening*hood*.74;
`;
// The 2 mm reveal follows the cover joint at 277 mm. The lower edge
// slopes upward toward the nose, independently of this horizontal seam.
export const intake = `
  float edgeHeight=pos.x<0. ? .279 : .252;
  float edgeWidth=max(.001,.5*fwidth(pos.y));
  outgoingLight=mix(vec3(.009)+outgoingLight*.034,outgoingLight,smoothstep(edgeHeight-edgeWidth,edgeHeight+edgeWidth,pos.y));
  // Diffuse spill from the lower flutes onto the upturned bumper lip.
  // The amber parking bulb sits inboard of the white projector.
  if (runningLights > 0. && pos.x < -1.95 && pos.y > .475) {
    float ledge=smoothstep(.475,.567,pos.y)*max(0.,(normal*mat3(carView)).y);
    vec2 offset=(abs(pos.z)-vec2(.571,${parkingBulb[2]}))*vec2(12.,18.);
    vec2 spill=exp(-offset*offset)*ledge*runningLights;
    outgoingLight+=vec3(.059,.065,.072)*spill.x+vec3(.028,.014,.004)*spill.y;
  }
`;
export const windowsB5 =
  coachwork +
  `
  // The front doors and rear quarterlights overlap the screens in X.
  // Classify the whole curved pane by its lateral normal instead.
  float side=step(.65,abs(n.z));
  float front=(1.-side)*step(pos.x,0.);
  float rear=1.-side-front;
  // The blue-green sun strip fades down from the curved ceramic edge.
  float belowHeader=1.272-.074*pos.z*pos.z-pos.y;
  float band=front*(1.-smoothstep(.008,.058,belowHeader));
  vec2 optics=paneOptics(dot(n,eye),vec3(front,side+rear,0.),band);
  diffuseColor.a=1.-optics.x;
  #ifdef FLIP_SIDED
    // The far pane faces the dim cabin, not a second view of the sky.
    outgoingLight=vec3(.002,.004,.006)*(1.-.65*dusk);
    #ifdef ROAD_PROBE
      if (drivingSeat && front>.5 && skyLight>0.) {
        // Intersect the reflected sightline with the dash crown in car
        // space. The instrument hood and defroster follow the moulding
        // measured in dash_fit.py, blurred by the laminated windscreen.
        vec2 dash=pos.xz+ray.xz*((pos.y-.91)/max(-ray.y,.1));
        float vinyl=(1.-smoothstep(-.733,-.615,dash.x))*(1.-smoothstep(.57,.68,abs(dash.y)));
        vec2 hood=(dash-vec2(-.692,.352))*vec2(6.5,4.9);
        float brow=1.-smoothstep(.67,1.12,dot(hood,hood));
        float slot=abs(dash.x+.964+.35*dash.y*dash.y);
        float vent=(1.-smoothstep(.015,.031,slot))*(1.-smoothstep(.145,.21,abs(dash.y)));
        float light=skyLight*(1.-.72*carShade.y)*(.83+1.8*lensSun);
        vec3 reflection=vec3(.019,.029,.043)*vinyl*(1.-.54*brow-.8*vent);
        outgoingLight+=reflection*(light*optics.y/diffuseColor.a);
      }
    #endif
  #else
    // A small, broad lobe collects light around bright reflections without
    // blurring the silhouette of the cabin or the landscape behind it.
    #ifdef ENVMAP_TYPE_PMREM
      vec3 scatter=textureLod(envMap,envMapRotation*mat3(bodyFrame)*ray,roughnessToMip(.35)).rgb;
      sky=mix(sky,scatter/(1.+.077*scatter),.13);
    #endif
    vec3 pane=vec3(.001,.004,.009)+vec3(.002,.009,.021)*smoothstep(-.26,.91,ray.y);
    pane+=rear*vec3(.002,.006,.012);
    #ifdef ROAD_PROBE
      // Neutral smoke on the sides and rear, beneath the sky reflection.
      pane*=mix(vec3(1.,.78,.52),vec3(1.),front);
    #endif
    pane*=1.-.49*warm-.6*dusk;
    sky*=mix(vec3(.77,.89,1.),vec3(1.,.84,.67),warm)*(1.-.56*dusk);
    sky+=facade(pos,ray)*mix(.38,1.8,front);
    sky+=side*overcast*(vec3(.62,.76,.91)+.86*sky);
    sky+=side*streetLight*(vec3(.14,.25,.36)+.51*sky);
    sky*=1.-rearSun*(.52+.26*side);
    sky*=1.-.34*rear*streetLight;
    vec3 glint=reflectedLight.directSpecular*.13;
    // Alpha blending attenuates this layer. Keep reflected light
    // independent of the fraction of light transmitted to the viewer.
    pane+=(sky*optics.y+glint/(1.+glint*1.4))/diffuseColor.a;
    pane+=dusk*front*duskReflection(ray);
    pane+=front*vec3(.001,.009,.011);
    outgoingLight=pane*mix(vec3(1.),vec3(.29,.84,.72),band);
  #endif
  // The ceramic print fades out in staggered rows along the curved lower
  // edge of the windscreen. Blend to area coverage below pixel resolution.
  float corner=max(0.,abs(pos.z)-.51);
  float sill=pos.x+1.0146-.29*pos.z*pos.z-.77*corner*corner;
  vec2 cells=vec2(pos.z,1.15*sill)/.00235;
  float footprint=max(fwidth(cells.x),fwidth(cells.y));
  if (front>.5 && sill<.015) {
    float radius=.53*(1.-smoothstep(.0,6.,cells.y));
    cells.x+=.5*mod(floor(cells.y),2.);
    float d=length(fract(cells)-.5);
    float aa=max(.001,.45*footprint);
    float dots=1.-smoothstep(radius-aa,radius+aa,d);
    float ink=mix(dots,3.14159*radius*radius,smoothstep(.32,.9,footprint));
    ink*=1.-smoothstep(.010,.013,sill);
    float alpha=mix(diffuseColor.a,1.,ink);
    outgoingLight=mix(outgoingLight,vec3(.002,.003,.004)*(1.-.7*dusk),ink/alpha);
    diffuseColor.a=alpha;
  }
`;
export function optics(name: string) {
  switch (name) {
    case "Door panel reveal":
    case "A4 bumper gasket":
    case "A4 front joint liner":
      // These thin inserts stand in for the gap between the panels.
      // Only scattered light reaches the bottom of the joint.
      return "outgoingLight=.76*reflectedLight.indirectDiffuse+.14*reflectedLight.directDiffuse;";
    case "A4 solar glass":
      // Keep the dark reflective exterior. From below, transmit the sky
      // through the tint without reflecting a second sky into the cabin.
      return `
        if (gl_FrontFacing) diffuseColor.a = .94;
        else outgoingLight = vec3(.004, .009, .014) * (1. - .8 * dusk);
      `;
    case "A4 blade graphite":
      // The blade above shadows the shelf. Only the rounded leading edge
      // catches the light, with a narrow sky reflection on its upper roll.
      return coachwork + `
        float lip=smoothstep(.62,.88,-n.x);
        float roll=smoothstep(-.18,.28,n.y);
        outgoingLight*=.19+lip*(.21+.36*roll);
        outgoingLight+=lip*(.009+.017*roll+.057*roll*sky)*(1.-.87*dusk);
      `;
    case "B5 A4 grille":
      return "outgoingLight*=.095;";
    case "B5 chrome":
      // The surround reflects the dark intake on its underside and the
      // open sky along the sill. The side trim shares this material.
      return coachwork + `
        if (pos.x < -2.10 && abs(pos.z) < .36) {
          float openSky=smoothstep(-.04,.32,ray.y);
          float brow=smoothstep(.665,.70,pos.y);
          outgoingLight*=(.095+.88*openSky)*(1.-.58*brow);
          outgoingLight+=sky*.21*openSky*(1.-brow);
        }
      `;
    case "A4 intake well":
      return "outgoingLight*=.14;";
    case "Lower slat":
    case "Intake return":
    case "Air dam graphite":
      return "outgoingLight*=.36;";
    case "Rolled exhaust steel":
      // Satin steel reflects a narrow strip of sky between the lip of
      // the apron and the rolled mouth. Let the curved normals pick it up.
      return coachwork + `
        float openSky=smoothstep(-.24,.56,ray.y);
        outgoingLight=outgoingLight*(.41+.28*openSky)+(.018+.11*openSky)*sky;
      `;
    case "Heat darkened exhaust":
      return "outgoingLight*=.43;";
    case "Tailpipe soot":
      return "outgoingLight*=.17;";
    case "A4 projector glass":
    case "A4 lamp barrel":
    case "A4 bulb capsule":
    case "A4 projector rim":
    case "A4 beam facets":
    case "A4 signal cup":
    case "B5 A4 lens":
    case "B5 A4 corner lens":
      return coachwork + lampOptics(name);
    case "B5 detail_glass_red":
      return coachwork + rearLens;
    case "B5 tail_light_lod0":
      return coachwork + `
        float center=(1.-smoothstep(.13,.16,abs(pos.z)))*smoothstep(.92,.96,pos.y);
        outgoingLight+=brake*center*vec3(3.8,.017,.003);
      `;
    case "B5 black_glass":
      return (
        coachwork +
        `
        vec3 band=vec3(.004,.009,.016)+sky*vec3(.028,.035,.045)*(1.-.59*dusk);
        outgoingLight=band+edge*.064*sky;
        // The ceramic strip overlaps the 130 mm high-mounted stop lens.
        float lamp=smoothstep(1.607,1.64,pos.x)*(1.-smoothstep(.06,.066,abs(pos.z)));
        outgoingLight+=brake*lamp*smoothstep(1.,1.006,pos.y)*vec3(1.76,.011,.002);
      `
      );
    case "B5 reverse_light_lod0":
      return coachwork + reverseLens;
    case "B5 detail_glass_clear":
      return `
        // Keep the transparent reversing cover clear over the silvered
        // prisms. The translucent S4 headlamp shares this material.
        float x=carEye.x-(vec4(vViewPosition,0.)*carView).x;
        if(x>1.8) outgoingLight-=.68*(reflectedLight.directDiffuse+reflectedLight.indirectDiffuse);
      `;
    case "B5 undercarriage":
      return "outgoingLight*=.14;";
    case "B5 window":
      return windowsB5;
    case "B5 defrost_lines":
      return coachwork + `
        // Integrate each heated wire across the pixel footprint to avoid
        // flicker as the chase camera moves over a crest.
        float wire=(pos.x-1.04+.09*pos.z*pos.z)*23.;
        float filterWidth=max(.001,fwidth(wire));
        float heat=1.-smoothstep(.008,.008+filterWidth,abs(fract(wire)-.5));
        diffuseColor.a=heat*min(1.,.014/filterWidth)*(1.-smoothstep(.3,.65,filterWidth));
      `;
    case "B5 textured_reflector":
      return (
        coachwork +
        `
       outgoingLight+=sky*.11;
       if(pos.x<0.)outgoingLight+=vec3(.118,.107,.088)*day;
    `
      );
    default:
      return "";
  }
}
