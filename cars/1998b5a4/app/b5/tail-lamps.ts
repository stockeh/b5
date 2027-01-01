import { coachwork } from "./coachwork";

// Round 2 tail lamps. The earlier red cover held one fixed colour in sun
// and shade, let the grey housing show through untinted, and broke its
// reflections into facets on the coarse mesh. The reversing strip showed a
// dim, blocky texture under a milky cover. Here both follow the light and
// shadows that reach the lamp and use the layout seen on the A4.

// A smooth curve fitted to the lamp replaces the coarse mesh normals.
// `u` runs outboard from the boot shut line.
const lampCurve = (p: string) => /* glsl */ `
  float u=abs(${p}.z);
  float flank=sign(${p}.z);
  float wrap=max(1.978-${p}.x,0.);
  float turn=clamp(.3+2.9*(u-.52)+7.*wrap+.6*(${p}.y-.7),.25,1.5);
  vec3 face=normalize(vec3(cos(turn),.2+1.2*(${p}.y-.7),sin(turn)*flank));
`;

// Gather incident light, shadows included, on a white diffuse surface.
const gather = /* glsl */ `
  vec3 at=carEye-vViewPosition*mat3(carView);
  ${lampCurve("at")}
  diffuseColor.rgb=vec3(1.);
  metalnessFactor=0.;
  roughnessFactor=.6;
  normal=normalize(mat3(carView)*normalize(face+vec3(0.,.25,0.)));
`;
const screen = /* glsl */ `
  irradiance*=skyVisibility(normal*mat3(viewMatrix));
`;

const lampFrame = coachwork + lampCurve("pos") + /* glsl */ `
  float across=eye.z*flank;
  float arc=u+.67*wrap;
  vec3 bounce=reflect(-eye,face);
  float graze=1.-clamp(dot(eye,face),0.,1.);
  vec3 luma=vec3(.2126,.7152,.0722);
  float ambient=dot(reflectedLight.indirectDiffuse,luma);
  float sunlit=dot(reflectedLight.directDiffuse,luma);
  float exposed=clamp(sunlit/max(.02,.25*dot(carBeam,luma)*.3183),0.,1.);
`;

const coverGloss = /* glsl */ `
  float fresnel=.045+.6*pow(graze,5.);
  vec3 gloss=carEnv(pos,bounce,.1+.2*smoothstep(.0,.04,wrap))*fresnel*1.2;
`;

const redCover = lampFrame + coverGloss + /* glsl */ `
  float stop=1.-smoothstep(.677,.682,pos.y);
  float returnEdge=smoothstep(.693,.709,u);
  float row=(pos.y-.625)*122.;
  float cut=(arc-.62)*276.;
  vec2 filterAmount=1.-smoothstep(vec2(.18),vec2(.56),fwidth(vec2(row,cut)));
  float flute=cos(6.283*row-.84*eye.y);
  float facet=cos(6.283*cut+across*1.9)*filterAmount.y;
  float crest=smoothstep(.47,.99,flute)*filterAmount.x;
  float ridge=.88*crest+.12*flute*filterAmount.x-.19*filterAmount.x;

  float px=max(.0006,fwidth(pos.y));
  float inner=1.-smoothstep(.695-px,.698+px,u);
  float seam=min(abs(pos.y-.774),min(abs(pos.y-.724),abs(pos.y-.682)));
  float divider=max((1.-smoothstep(.001,.003+px,seam))*inner,1.-smoothstep(.001,.003+px,abs(u-.697)));
  divider*=min(1.,.005/px+.3);

  // Three chambers behind the lens. Each bowl returns a soft pool of light
  // that slides against the sightline.
  float mid=pos.y>.774 ? .8 : pos.y>.70 ? .749 : .652;
  float tall=pos.y>.70 ? 42. : 36.;
  vec2 cell=vec2(u-.615+.02*across,pos.y-mid+.008*eye.y);
  vec2 bowl=cell*vec2(12.,tall);
  float focus=exp(-dot(bowl,bowl));
  vec2 core=cell*vec2(30.,tall*3.4);
  float spark=exp(-dot(core,core));
  float shelf=1.-smoothstep(-.022,.022,cell.y);
  float ribs=mix(.1,.3,stop)*flute*filterAmount.x;
  float chambers=(.42+.22*shelf+.8*focus)*(1.+ribs)*(1.+.3*stop);

  // The outboard return carries a field of reflex prisms above a smooth band.
  vec2 grid=vec2(arc,pos.y)*190.;
  float fine=1.-smoothstep(.2,.6,max(fwidth(grid.x),fwidth(grid.y)));
  grid.x+=.5*mod(floor(grid.y),2.);
  float prism=((1.-smoothstep(.1,.5,length(fract(grid)-.5)))-.3)*fine;
  float field=smoothstep(.688,.698,pos.y);
  vec2 low=vec2(arc-.75,pos.y-.655)*vec2(14.,30.);
  float outer=mix(1.+.6*exp(-dot(low,low)),.85+.6*prism,field);

  float shape=mix(outer,chambers,inner)*(1.-.55*divider);
  float gathered=(ambient*.33+sunlit*.22)*shape+(ambient*.2+sunlit*.7)*spark*inner;
  gathered/=1.+1.6*gathered;
  // A trace of the old body colour keeps the lens legible after dark.
  gathered+=(.012+.012*skyLight)*(.5+.5*shape);
  vec3 ruby=gathered*vec3(1.,.02,.05);

  vec3 halfway=eye+carBeamDir; halfway*=inversesqrt(max(dot(halfway,halfway),1e-6));
  vec3 glint=carBeam*pow(max(dot(face,halfway),0.),5000.)*exposed*.4;
  glint=glint/(1.+glint);
  outgoingLight=ruby*(1.-fresnel)+gloss+glint;

  float inside=u-.49-.39*(pos.y-.62);
  float aperture=smoothstep(.002,.018,inside)*smoothstep(.62,.632,pos.y)
                 *(1.-smoothstep(.669,.681,pos.y));
  vec2 offset=vec2(arc-.647-.018*across,pos.y-.652-.008*eye.y);
  vec2 bulb=offset*vec2(52.,149.);
  vec2 spread=offset*vec2(9.,39.);
  float hot=exp(-dot(bulb,bulb));
  float fill=exp(-dot(spread,spread));
  float light=.11+.86*fill+hot*(1.67+crest*(3.9+2.1*facet));
  light*=stop*(.13+.87*aperture)*(1.+ridge+.035*facet)*(1.-.75*returnEdge);
  // The cover is opaque now; keep the glow as strong as it was.
  float emitted=.685+.175*edge+.12*brake*stop;
  outgoingLight+=vec3(1.,.005+.022*hot,.001)*light*(.92*runningLights+2.85*brake)*emitted;
  diffuseColor.a=1.;
`;

// Vertical flutes over a silvered trough, crossed by fine horizontal lines.
const reverseTrough = lampFrame + /* glsl */ `
  float lateral=u+.11*(pos.y-.702);
  float h=clamp((pos.y-.684)/.038,0.,1.);
  float pitch=(lateral-.515)*70.;
  float sharp=1.-smoothstep(.16,.55,fwidth(pitch));
  float phase=fract(pitch);
  float flute=sin(6.283*phase);
  float seed=gritValue(vec2(floor(pitch),3.));
  float gap=(1.-smoothstep(.0,.18,min(phase,1.-phase)))*sharp;
  float lines=h*6.;
  float line=cos(6.283*lines)*(1.-smoothstep(.2,.6,fwidth(lines)));
  float border=min(.698-lateral,lateral-.514);
  float wall=smoothstep(.0,.01,border)*smoothstep(.0,.14,h)*(1.-smoothstep(.88,1.,h));
  vec2 pool=vec2(lateral-.612+.03*across,pos.y-.703)*vec2(13.,60.);
  float focus=exp(-dot(pool,pool));

  // Each flute spreads the scene sideways. The lower half of the trough
  // looks up at the sky and the upper half down at the road.
  float bend=(.5-h)*.9+.12*line;
  float swing=(flute*.4+(seed-.5)*.4)*sharp;
  vec3 spread=normalize(vec3(bounce.x,bounce.y*.5+bend,bounce.z+flank*swing));
  float mirror=dot(carEnv(pos,spread,mix(.35,.15,sharp)),luma);
  // Narrow highlights ride on the crest of each flute.
  float d=(phase-.5-.25*sin(across*4.+seed*6.283+h*2.))*6.;
  float sheen=exp(-12.*(h-.68+.3*eye.y)*(h-.68+.3*eye.y));
  float glint=exp(-d*d)*sharp*(.4+.8*seed)*(.55+.45*line)*(.45+sheen);
  float ribs=mix(1.,.8+.22*flute+.2*(seed-.5),sharp)*(1.-.3*gap)*(1.+.1*line)*(.85+.3*sheen);
  float trough=mix(.55,1.,wall)*(.8+.45*focus);
  float silver=(ambient*.36+sunlit*.13+mirror*.35)*ribs
              +(ambient*.45+sunlit*.7+mirror*.5)*(glint+.08*(1.-sharp))*(.4+focus);
  silver*=trough;
  silver/=1.+.7*silver;
  outgoingLight=silver*mix(vec3(1.,.85,.84),vec3(1.,.99,.97),wall);

  float aperture=smoothstep(.0,.019,border)*(1.-smoothstep(.009,.021,abs(pos.y-.702)));
  vec2 core=vec2(lateral-.615,pos.y-.702)*vec2(28.,91.);
  float filament=exp(-dot(core,core));
  float prism=1.+.5*flute*sharp+.16*line;
  outgoingLight+=reverse*vec3(1.,.87,.67)*(.16+prism*(1.04*aperture+5.3*filament));
`;

function clearCover(legacy: string) {
  return legacy + `{
  ${lampFrame}
  if(pos.x>1.8) {
${coverGloss}
    float alpha=max(.06,fresnel);
    outgoingLight=gloss/alpha;
    diffuseColor.a=alpha;
  }
}`;
}

type Lamp = { surface?: string; light?: string; effect: string };

export function tailLamp(name: string, legacy: string): Lamp | undefined {
  switch (name) {
    case "B5 detail_glass_red":
      return { surface: gather, light: screen, effect: redCover };
    case "B5 detail_glass_clear":
      return { effect: clearCover(legacy) };
    case "B5 reverse_light_lod0":
      return { surface: gather, light: screen, effect: reverseTrough };
    case "B5 textured_reflector":
      // Only slivers of the housing peek past the covers. Tint them red.
      return { effect: `{${legacy}}
        if((carEye-vViewPosition*mat3(carView)).x>1.)
          outgoingLight=vec3(.6,.012,.03)*dot(outgoingLight,vec3(.2126,.7152,.0722));` };
  }
  return undefined;
}
