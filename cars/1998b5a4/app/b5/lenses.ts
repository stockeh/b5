// Same rounded intersections as scripts/b5/nose.py. The GLB conversion
// maps Blender Y to -Z, including the left/right offset in the source scan.
export const lensMask = `
  float lensU=.78*(y-.375)+.64*(x+2.117)+.016*sign(p.z);
  float lensLow=z-.572;
  float lensHigh=.698-.008*lensU-z;
  float lensIn=.93*(lensU+.006-.392*lensLow);
  float lensOut=.474-lensU;
  vec2 inTop=vec2(.022)-vec2(lensIn,lensHigh);
  vec2 outTop=vec2(.139)-vec2(lensOut,1.24*lensHigh);
  vec2 lampBase=vec2(.009)-vec2(min(lensIn,lensOut),lensLow);
  float lampSeal=min(.022-length(max(inTop,0.)),.139-length(max(outTop,0.)));
  lampSeal=min(lampSeal,.009-length(max(lampBase,0.)));
  lampSeal=min(lampSeal,min(-1.71-x,y-.29));
  float lens=smoothstep(-.0013,.0013,lampSeal);
  // The sealing strip fills the tapered gap above the painted bumper.
  float bumperJoin=.559+.009*smoothstep(.37,.65,y);
  float lampRubber=smoothstep(bumperJoin-.001,bumperJoin+.001,z)*
    (1.-smoothstep(.571,.573,z))*smoothstep(-.004,.001,lensU)*
    (1.-smoothstep(.463,.472,lensU))*step(x,-1.71)*step(.29,y);
  outgoingLight=mix(outgoingLight,vec3(.012,.014,.016)+.022*glint,lampRubber);
  float lampSplit=lensU-.312+.249*(.695-z);
  float corner=smoothstep(-.0018,.0018,lampSplit);
`;

// A curved, ribbed lens in front of two distinct silvered reflectors.
// Work in metres along the glass so the indicator stays legible in profile.
export const headlight = `
  float etched=lensU-.271*(z-.63);
    // The glass is fluted more finely in the dip beam than in the corner
    // indicator. Each set of ribs ends at a step in the mould.
    float pitch=etched*1090.+76.*min(etched,.18)+sin(etched*125.)*.24;
  float sharp=(1.-smoothstep(.0014,.0057,fwidth(etched)))*(1.-.43*inspection);
  if (lens>0.) {
    vec3 direction=normalize(carEye-p);
    float lateral=direction.z*sign(p.z);
    float fluting=sin(pitch)*sharp;
    float fresnel=pow(clamp(1.-abs(dot(direction,normalWorld)),0.,1.),3.);
    // The internal optics sit behind the face. The outermost glass only
    // wraps the blinker, leaving an unfluted smoked return at its end.
    float u=lensU-.017*(lateral+.39*direction.x)+.0017*fluting;
    float v=z-.014*direction.y;
    vec2 lowBeam=vec2(u-.226,v-.637);
    vec2 highBeam=vec2(u-.123,v-.631);
    float distanceToBowl=length(lowBeam*vec2(1.1,1.));
    float rim=.95*(1.-smoothstep(.0012,.0045,abs(distanceToBowl-.038)));
    float bowl=1.-smoothstep(.036,.043,distanceToBowl);
    float prism=sharp*pow(.5+.5*cos(pitch),6.);
    float ribbed=(1.-smoothstep(.407,.416,etched))*
      max(1.-smoothstep(.106,.129,etched),max(smoothstep(.235,.258,etched),1.-smoothstep(.591,.621,z)));
    float lowerBand=1.-smoothstep(.600,.611,z);
    float ribLight=mix(.25,.94,lowerBand+.45*(1.-lowerBand)*corner);
    float stripes=1.+(.22*fluting+.41*prism)*ribbed*ribLight;
    vec3 reflected=windows(p,reflect(-direction,normalize(normalWorld+vec3(0.,.016,fluting*.053*sign(p.z)))));
    float band=exp(-abs(z-.674+.025*etched)*488.);
    float edge=1.-smoothstep(.002,.009,lampSeal);
    float border=1.-smoothstep(.0015,.005,abs(lampSplit));
    float surround=1.-smoothstep(.001,.003,abs(lampSeal-.006));
    float amberSpot=length(highBeam);
    // Differentiate the bright high-beam facets from the dark glass barrel.
    float facet=abs(highBeam.y+.012+.28*highBeam.x);
    float sweep=pow(clamp(.5+.5*sin(315.*facet+highBeam.x*21.),0.,1.),7.);
    float sunlight=lensSun*day*(1.-max(inspection,overcast)*.94)*smoothstep(-.52,.03,lateral);
    float collector=exp(-dot(highBeam,highBeam)*440.);
    float filament=exp(-length(highBeam-vec2(.021,-.018))*95.);
    float glintPath=abs(lowBeam.y-.025*sin(lowBeam.x*48.+.4));
    float silver=.017+.153*l*l+.109*collector*sweep;
    silver=mix(silver,.045+.083*l+.13*smoothstep(-.015,.025,lowBeam.y),bowl);
    silver+=rim*(.096+.093*fluting+.18*max(0.,lowBeam.x*24.));
    silver+=sunlight*(.048+.168*collector+.19*rim);
    vec3 beam=vec3(1.035,1.,.876)*stripes*silver;
    float sparkle=fract(sin(dot(floor(vec2(etched,z)*824.),vec2(8.38,3.561)))*5536.);
    beam+=sunlight*(.008+.10*pow(sparkle,5.)*sharp)*vec3(1.,.983,.881);
    beam+=sunlight*vec3(1.,.921,.603)*smoothstep(.18,.75,lateral)*.064;
    beam*=1.-smoothstep(.572,.695,z)*.31;
    beam+=sunlight*vec3(1.,.94,.624)*2.7*filament;
    beam+=vec3(.34,.33,.24)*bowl*exp(-glintPath*184.);
    beam*=1.-.55*inspection*(1.-smoothstep(.598,.609,z));
    // A concave reflector returns the skylight above the cut-off and
    // the dark apron below it. The break travels with the sightline.
    float elevation=highBeam.y+.22*highBeam.x-.017*direction.y;
    float focus=smoothstep(-.004,.003,elevation);
    float arcs=abs(length(highBeam*vec2(.8,1.))-.047);
    beam*=.49+.51*focus;
    beam+=sunlight*collector*vec3(1.,.92,.72)*(.062+prism*.45);
    beam+=vec3(.61,.56,.49)*exp(-arcs*415.)*collector*(.31+.55*focus);
    beam+=vec3(.32,.33,.29)*sunlight*prism*ribbed*ribLight;
    beam+=vec3(.25,.235,.214)*exp(-abs(elevation+.024)*425.)*collector;
    beam+=vec3(1.,.94,.72)*sunlight*exp(-dot(highBeam-vec2(.03,-.011),highBeam-vec2(.03,-.011))*2050.);
    beam*=1.-.54*bowl*(1.-smoothstep(.012,.035,distanceToBowl));
    // Sun reflected through the textured glass spreads across the bowl,
    // brightest below the optical centre. Preserve the dark upper lip.
    vec2 flare=highBeam-vec2(.047,-.029);
    float scatter=sunlight*(.31+.55*smoothstep(.18,.73,lateral))*(1.-.6*smoothstep(.64,.693,z));
    beam+=vec3(1.,.972,.829)*scatter*(.22+.14*collector+.18*sharp*sparkle+
      1.74*exp(-dot(flare,flare)*1480.)+.4*exp(-abs(z-.604)*580.));
    beam+=vec3(.8,.9,1.)*runningLights*3.8*exp(-dot(lowBeam,lowBeam)*1830.);
    beam+=vec3(1.,.40,.066)*runningLights*1.8*exp(-amberSpot*105.);
    vec2 socket=vec2(u-.369,v-.632);
    float lensRadius=length(socket);
    float aperture=1.-smoothstep(.018,.026,lensRadius);
    float glimmer=pow(abs(cos(4.*atan(socket.y,socket.x))),8.);
    vec3 signal=vec3(.008,.011,.016)+vec3(.10,.108,.128)*l*l;
    signal+=aperture*(.022+.24*glimmer)*vec3(1.,.92,.82)*(.28+sunlight);
    signal+=smoothstep(.016,.025,lensRadius)*aperture*vec3(.12,.13,.14);
    signal+=sunlight*vec3(1.,.50,.16)*exp(-length(socket-vec2(.015,-.009))*112.)*1.58;
    signal+=vec3(1.,.965,.89)*exp(-lensRadius*122.)*(.092+sunlight*1.4);
    signal+=vec3(.27,.28,.29)*sunlight*sharp*pow(sparkle,8.)*aperture;
    float lip=exp(-abs(lensRadius-.029)*496.)*smoothstep(.0,.014,socket.x);
    signal+=lip*vec3(1.,.39,.06)*sunlight*(.28+1.22*sparkle);
    signal+=aperture*sunlight*glimmer*vec3(.84,.87,.92);
    float catchlight=exp(-length(socket-vec2(.001,.008))*195.);
    signal+=catchlight*vec3(1.28,1.27,1.26)*(.48+sunlight*3.);
    signal+=vec3(.17,.17,.18)*prism*sunlight*ribbed*ribLight;
    signal+=vec3(.32,.33,.29)*sunlight*smoothstep(.79,.95,lateral)*ribbed*stripes;
    signal*=stripes*mix(.52,1.,smoothstep(.002,.031,lampSeal));
    vec3 optics=mix(beam,signal,corner);
    optics*=1.-.91*max(border,edge);
    optics+=vec3(.078,.084,.092)*(surround+1.05*border);
    optics+=vec3(.093,.096,.101)*(1.-smoothstep(.0004,.0018,abs(lampSplit-.003)));
    optics+=vec3(.78,.8,.86)*exp(-abs(lampSplit-.005)*680.)*(sunlight+.18);
    optics+=reflected*(.061+.27*fresnel+.031*prism);
    optics+=vec3(.99,.987,.96)*band*(.02+.84*max(inspection,overcast)+.163*sunlight)*(1.-.77*corner);
    optics+=sunlight*(.135+.52*prism)*ribbed*exp(-abs(z-.595)*94.);
    optics*=1.-.58*dusk*corner;
    color=mix(color,optics,lens);
  }
`;

// The ruby cover wraps from the boot shut line onto the rear wing.
// At the bend, distance along X takes over from Z as the lens coordinate.
// The running and brake filaments share the six flutes below the clear strip.
export const rearLens = `
  float u=abs(pos.z);
  float stop=1.-smoothstep(.677,.682,pos.y);
  float sun=warm*smoothstep(.42,.965,dot(eye,normalize(vec3(3.6,1.1,5.3))));
  float returnEdge=smoothstep(.693,.709,u);
  float arc=u+.67*max(1.978-pos.x,0.);
  float row=(pos.y-.625)*122.;
  float cut=(arc-.62)*276.;
  // Average both pitches at distance, including the near-edge-on return.
  vec2 filterAmount=1.-smoothstep(vec2(.18),vec2(.56),fwidth(vec2(row,cut)));
  float flute=cos(6.283*row-.84*eye.y);
  float facet=cos(6.283*cut+eye.z*sign(pos.z)*1.9)*filterAmount.y;
  float crest=smoothstep(.47,.99,flute)*filterAmount.x;
  float ridge=.88*crest+.12*flute*filterAmount.x-.19*filterAmount.x;
  vec3 ruby=vec3(.115,.0004,.009)*(1.-.72*dusk);
  ruby.r+=.044*stop+.051*sun+.29*sun*stop;
  ruby*=1.+stop*(.49*ridge+.04*facet)+returnEdge*.08*facet;
  outgoingLight=ruby+sky*(.034+.093*edge)+.057*outgoingLight;
  outgoingLight+=streetLight*(vec3(.031,.003,.011)+sky*(.035+.29*edge));
  // The bright core moves behind the flutes with the sightline. The
  // seals and outboard return receive diffuse spill from the reflector.
  float inside=u-.49-.39*(pos.y-.62);
  float aperture=smoothstep(.002,.018,inside)*smoothstep(.62,.632,pos.y)
                 *(1.-smoothstep(.669,.681,pos.y));
  vec2 offset=vec2(arc-.647-.018*eye.z*sign(pos.z),pos.y-.652-.008*eye.y);
  vec2 bulb=offset*vec2(52.,149.);
  vec2 bowl=offset*vec2(9.,39.);
  float hot=exp(-dot(bulb,bulb));
  float fill=exp(-dot(bowl,bowl));
  float light=.11+.86*fill+hot*(1.67+crest*(3.9+2.1*facet));
  light*=stop*(.13+.87*aperture)*(1.+ridge+.035*facet)*(1.-.75*returnEdge);
  outgoingLight+=vec3(1.,.005+.022*hot,.001)*light*(.92*runningLights+2.85*brake);
  diffuseColor.a=.685+.175*edge+.12*brake*stop;
`;

// A row of silvered vertical prisms fills the clear reversing strip.
// The white bulb shows through near the middle, leaving the edges unlit.
export const reverseLens = `
  float lateral=abs(pos.z)+.11*(pos.y-.702);
  vec2 cell=vec2(lateral-.518,pos.y-.684)*vec2(67.,109.);
  vec2 fade=1.-smoothstep(vec2(.14),vec2(.55),fwidth(cell));
  vec2 glint=cos(6.283*cell+vec2(eye.z*sign(pos.z),eye.y)*1.8)*fade;
  float prism=1.+.5*glint.x+.16*glint.y;
  float border=min(.7-lateral,lateral-.512);
  float aperture=smoothstep(.0,.019,border)*(1.-smoothstep(.009,.021,abs(pos.y-.702)));
  vec2 bulb=vec2(lateral-.615,pos.y-.702)*vec2(28.,91.);
  float filament=exp(-dot(bulb,bulb));
  outgoingLight=outgoingLight*(.07+.31*prism)+vec3(.012,.011,.01);
  outgoingLight+=sky*.093*prism;
  outgoingLight+=reverse*vec3(1.,.87,.67)*(.16+prism*(1.04*aperture+5.3*filament));
`;

// On the rebuilt car the projector, high beam and turn reflector are meshes.
// Only the fluted glass, Fresnel reflection and diffusion live on the cover.
// Centre of the inner bulb cap after fitLamps, mirrored across the car.
export const parkingBulb = [-2.0735, .633, .463] as const;
const bulbCentre = `vec3(${parkingBulb.join(",")})`;

export function lampOptics(name: string) {
  switch (name) {
    case "A4 lamp barrel":
      return `
        // Put the filament on the inner cap itself so it stays centred
        // when the glass is viewed from the other side of the car.
        vec3 delta=vec3(pos.xy,abs(pos.z))-${bulbCentre};
        float r2=dot(delta,delta);
        outgoingLight+=runningLights*(vec3(1.,.59,.12)*8.3*exp(-r2*92400.)
                                    +vec3(1.,.30,.025)*1.3*exp(-r2*12800.));
      `;
    case "A4 bulb capsule":
      return `
        float flash=pow(max(0.,ray.y),8.);
        outgoingLight=.08*outgoingLight+sky*.08+day*vec3(1.,.92,.81)*flash;
      `;
    case "A4 projector glass":
      return `
        vec2 delta=vec2(abs(pos.z)-.571,pos.y-.637);
        float ring=length(delta)/.03;
        vec2 highlight=delta-vec2(-.009,.015)+eye.zy*vec2(.019*sign(pos.z),.022);
        float point=exp(-dot(highlight,highlight)*62000.);
        outgoingLight=vec3(.006,.012,.019)+(.047+.14*edge)*sky+.19*outgoingLight;
        outgoingLight+=.047*(1.-ring)*vec3(.43,.62,.81);
        outgoingLight+=vec3(.57,.64,.69)*point*day*(pos.z>0. ? .32 : .87);
        // The convex objective images the hot arc through its clear
        // centre. Off axis the arc moves, revealing the silvered throat.
        float arc=exp(-4.2*eye.z*eye.z-12.*eye.y*eye.y);
        vec2 focus=delta+.011*vec2(eye.z*sign(pos.z),eye.y);
        float field=exp(-dot(focus,focus)*2360.);
        float throat=exp(-abs(ring-.897)*33.);
        outgoingLight+=runningLights*vec3(1.,1.026,1.046)*smoothstep(.1,.52,-eye.x)
          *((.45+5.2*arc)*field*(1.+5.6*field)+(.076+.32*arc)*throat);
      `;
    case "A4 projector rim":
      return `
        float horizon=smoothstep(-.21,.32,ray.y);
        outgoingLight=.009+.39*outgoingLight+(.038+.27*horizon)*sky;
        outgoingLight+=vec3(.105,.117,.125)*horizon*day;
        float lip=length(vec2(abs(pos.z)-.571,pos.y-.637))-.030;
        outgoingLight+=runningLights*vec3(.72,.83,.96)*exp(-abs(lip)*370.);
        outgoingLight*=1.-.23*inspection;
      `;
    case "A4 beam facets":
      return `
        float bright=day*smoothstep(.19,.72,eye.z*sign(pos.z));
        float facet=smoothstep(-.04,.16,ray.y);
        float strip=exp(-abs(ray.y-.19)*21.);
        outgoingLight=.005+sky*(.017+.26*facet)+(.22+.25*bright)*outgoingLight;
        outgoingLight+=vec3(.95,.98,1.)*(.037*facet+.135*strip)*day;
        // The fluted reflector picks up a soft warm return around the cap.
        vec2 fil=vec2(abs(pos.z),pos.y)-${bulbCentre}.zy;
        float bounce=exp(-dot(fil,fil)*1720.);
        float caustic=exp(-abs(fil.y+.28*fil.x+.011*ray.y)*416.);
        outgoingLight+=runningLights*vec3(1.,.51,.14)*
          (.012+bounce*(.13+.75*strip+.52*caustic)+.11*caustic*(.2+facet));
      `;
    case "A4 signal cup":
      return `
        float side=smoothstep(.28,.67,eye.z*sign(pos.z));
        float cup=smoothstep(.64,.67,abs(pos.z));
        outgoingLight=outgoingLight*(.24+.45*side+.13*cup)+sky*(.08+.18*side+.19*cup);
        outgoingLight+=cup*day*vec3(.17,.154,.125)*smoothstep(-.18,.44,ray.y);
      `;
    case "B5 A4 lens":
    case "B5 A4 corner lens":
      return `
        float corner=${name === "B5 A4 corner lens" ? "1." : "0."};
        float y=abs(pos.z), z=pos.y;
        float lateral=eye.z*sign(pos.z);
        float sun=lensSun*day*(1.-inspection)*(1.-overcast)*smoothstep(.17,.65,lateral);
        float lower=1.-smoothstep(.594,.614,z);
        float slope=y-.127*(z-.692);
        float inner=1.-smoothstep(.47,.525,slope);
        float prisms=max(max(inner,lower),corner*(1.-smoothstep(.723,.755,slope)));
        float etched=.80*y+.60*(pos.x+2.1)-.37*(z-.63);
        float pitch=etched*1060.+min(etched,.41)*137.+.32*sin(etched*68.);
        float sharp=1.-smoothstep(.001,.0047,fwidth(etched));
        float prism=pow(.5+.5*sin(pitch),5.)*sharp*prisms;
        prism*=.27+.73*max(lower,max(.55*corner,sun));
        vec3 refl=windows(pos,normalize(ray+vec3(0.,.012,prism*.075*sign(pos.z))));
        float line=exp(-abs(z-.599)*490.);
        float inset=1.-smoothstep(.58,.598,z);
        float bench=exp(-abs(z-.662+.038*(slope-.4))*690.);
        float split=1.-smoothstep(.0015,.004,abs(slope-.645));
        float edgeLight=exp(-abs(slope-.648)*900.);
        vec2 beam=vec2(y-.527,z-.599);
        vec2 amber=vec2((y-.704)*1.5,z-.624);
        float bulb=exp(-dot(amber,amber)*1680.);
        vec3 flash=vec3(1.,.954,.78)*sun*(.31+5.46*exp(-dot(beam,beam)*1175.));
        float haze=inspection*.38+sun*.22;
        float scatter=prism*(.13+.87*pow(.5+.5*sin(pitch*.31+ray.y*28.),2.));
        vec3 white=vec3(.071,.084,.105)*(1.-.57*dusk)+flash*(.82+.97*scatter+.54*line);
        white+=inspection*vec3(.119,.116,.098)*(.39+smoothstep(.614,.662,z));
        vec3 smoked=vec3(.028,.03,.035)*(1.-.55*dusk)+vec3(1.,.61,.23)*bulb*sun*.19;
        smoked+=day*vec3(.027,.025,.024)*(.5+scatter+inspection);
        outgoingLight=mix(white,smoked,corner)+.06*outgoingLight;
        outgoingLight+=refl*(.076+.28*edge+.067*prism);
        outgoingLight+=vec3(.73,.78,.86)*scatter*(.045+.54*sun);
        outgoingLight+=vec3(.95,.94,.935)*inspection*bench*(2.85-1.8*corner);
        ${name === "B5 A4 lens" ? `
        // Project the cool low beam onto the swept cover.
        vec2 parallax=vec2(lateral,eye.y)/max(.45,-eye.x+.42*lateral+.33*eye.y);
        vec2 offset=vec2(y-.571,z-.637)-.028*parallax;
        float arc=exp(-4.2*lateral*lateral-12.*eye.y*eye.y);
        float spread=exp(-dot(offset,offset)*463.);
        // Light caught by small pits in the polycarbonate. Fade the
        // flecks below a pixel to keep moving distant lights stable.
        vec2 footprint=vec2(y*sign(pos.z),z)*523.;
        float seed=gritValue(floor(footprint));
        vec2 spot=fract(footprint)-.2-.6*fract(seed*vec2(87.,36.));
        float dust=smoothstep(.87,1.,seed)*exp(-dot(spot,spot)*35.)
                  *(1.-smoothstep(.22,.77,length(fwidth(footprint))));
        float hazeLight=(.37+1.95*arc)*spread*
          (.87+2.35*scatter+.26*line+1.35*dust);
        // Distance from the view ray through this fragment to the actual
        // filament. Only the scattered light belongs on the cover.
        vec3 pilot=cross(vec3(pos.xy,y)-${bulbCentre},vec3(eye.xy,lateral));
        float bulbLight=exp(-dot(pilot,pilot)*4980.);
        outgoingLight+=dust*(.022+.1*sun)+runningLights*(
            vec3(.97,1.,.975)*(.012+hazeLight)
           +vec3(1.,.309,.024)*bulbLight*(2.05+2.86*prism+2.4*dust));
        outgoingLight*=1.-.69*smoothstep(.678,.694,z);
        ` : ""}
        outgoingLight+=sun*bulb*corner*vec3(1.4,1.36,1.25)*(.03+.19*prism);
        outgoingLight=mix(outgoingLight,vec3(.012,.014,.020),inset*(.41+.21*corner));
        outgoingLight*=1.-.83*split;
        outgoingLight+=vec3(.73,.78,.83)*edgeLight*(.56+sun);
        diffuseColor.a=clamp(.31+.12*edge+.08*prism+.19*split+.49*inset+
          mix(.085+haze+.14*sun,.185+.11*sun,corner),.16,.91);
      `;
    default:
      return "";
  }
}
