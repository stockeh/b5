import { headlight, lensMask } from "./lenses";
// Use the original atlas for the optical inserts and signal lamps.
// The surrounding paint is a two-layer physically lit material.
export const refinish = `
  vec3 p=scanPoint;
  float x=p.x, y=abs(p.z), z=p.y, day=1.-warm-dusk;
  vec3 tex=sqrt(max(scannedColor,vec3(0.)));
  float l=dot(tex,vec3(.33,.48,.19));
  vec3 ray=(vec4(reflect(-normalize(vViewPosition),normal),0.)*carView).xyz;
  vec3 glint=windows(p,ray);
  ${lensMask}
  float indicator=1.-smoothstep(.014,.016,length(vec2((x+.989)*1.04,(z-.65)*.9)));
  // Match the inset lens boundary and keep the scan's red fringe off the quarter.
  vec2 lensCorner=max(vec2(1.950-x,abs(z-.716)-.047),vec2(0.));
  float light=(1.-smoothstep(.053,.055,length(lensCorner)))*
              smoothstep(.499,.502,y-.257*(z-.585));
  float front=1.-smoothstep(-1.71,-1.64,x);
  float back=smoothstep(1.57,1.755,x);

  float lower=1.-smoothstep(.252,.267,z);
  lower=mix(lower,1.-smoothstep(.25,.253,z),front);
  float lipY=y-.16*(z-.325);
  float sides=min(.656-lipY,abs(y-.36+.05*(z-.348))-.010);
  float radius=mix(.006,.051,smoothstep(.55,.59,y));
  float gap=radius-length(max(vec2(0.),vec2(radius)-vec2(z-.276,sides)));
  gap=min(gap,.007-length(max(vec2(0.),vec2(.007)-vec2(.372-z,sides))));
  float inlet=smoothstep(-.0011,.0011,gap)*front;
  vec3 color=outgoingLight;
  vec3 normalWorld = (vec4(normal,0.)*carView).xyz;
  // The sill is close to the floor. The fenders catch more skylight than the
  // bottom of the doors, which look down toward the dark contact shadow.
  float flange = abs(normalWorld.z);
  float floorBounce=smoothstep(-.67,.13,ray.y);
  color*=mix(.62,1.,smoothstep(.13,.72,z))*(1.-.12*flange*(1.-floorBounce));
  // Keep the horizon in the lacquer distinct from the diffuse paint.
  float grazing=pow(1.-abs(dot(normal,normalize(vViewPosition))),3.);
  color+=glint*(.028+.205*grazing)*day*smoothstep(.29,.74,z);
  color+=facade(p,ray)*(.11+.56*grazing);
  float coolEdge=smoothstep(.44,.87,z)*flange;
  color*=mix(vec3(1.),vec3(.80,.898,1.066),day*coolEdge);
  color*=1.-day*(.11-.13*overcast)*flange;
  color*=mix(vec3(1.),vec3(1.14,1.036,.86),day*(1.-smoothstep(-1.86,-.35,x))*(1.-overcast));
  // Low-angle reflection across the flank and rear bumper.
  float returnEdge = smoothstep(.20,.42,z)*(1.-smoothstep(.41,.57,z));
  color+=day*returnEdge*glint*.046;
  float rocker=step(-1.,x)*step(x,.91)*(1.-smoothstep(.298,.301,z+.003*x));
  color=mix(color,vec3(.007,.008,.009)+min(color,vec3(.65))*.034,max(rocker,lower*max(front,back)));
  float bevel=front*(1.-smoothstep(.001,.005,abs(gap+.0025)));
  color*=1.+bevel*.39*clamp((.322-z)*26.,-1.,1.);
  vec3 duct=vec3(.0024,.0027,.0034)+min(scannedColor,vec3(.25))*.018;
  // The lower return can retain reversed micropolygons. Bound the diffuse
  // bounce on the painted rim before shading the black recess separately.
  float rimBounce=front*smoothstep(.56,.62,y)*(1.-smoothstep(.69,.75,y))*
    smoothstep(.253,.268,z)*(1.-smoothstep(.303,.327,z));
  color=mix(color,max(color,vec3(.98,.86,.68)*(.117+.16*day)),rimBounce);
  color=mix(color,duct,inlet);
  color=mix(color,vec3(.004,.005,.006)+.027*glint,indicator);
  // Continue the shadowed grille cavity across the hood return where
  // the backing ends just before the chrome surround.
  float grilleHeight=z-.646;
  float grilleHalf=.33+.222*grilleHeight-abs(p.z+.011);
  grilleHalf-=.029*smoothstep(-.023,.045,grilleHeight);
  vec2 grilleLip=vec2(grilleHalf,.064-abs(grilleHeight));
  float grilleGap=.024-length(max(vec2(0.),vec2(.024)-grilleLip));
  float throat=step(x,-2.084)*smoothstep(-.002,.0005,grilleGap);
  color=mix(color,vec3(.003,.0033,.0042),throat);
  ${headlight}

  vec3 tail=vec3(.098,.0016,.009);
  // Three separate chambers sit inside a single clear outer cover. Read the
  // scan for reflector variation only, suppressing its baked specular blobs.
  float ribFilter=1.-smoothstep(.001,.0031,fwidth(z));
  float crossFilter=1.-smoothstep(.001,.0031,fwidth(y-.55*x));
  if(light>0.) {
    float corner=y+.17*(z-.68)-.709-.008*smoothstep(.72,.817,z);
    float sideCell=smoothstep(-.002,.002,corner);
    float stop=1.-smoothstep(.676,.682,z);
    float upper=smoothstep(.765,.779,z);
    float joint=1.-smoothstep(.0008,.0038,abs(z-.770));
    float divider=1.-smoothstep(.0007,.0027,abs(corner));
    float chrome=clamp((tex.r-tex.g)*1.8,0.,1.);
    float fin=ribFilter*cos((z-.615)*706.);
    float facet=crossFilter*cos(1275.*(y-.55*x)+sin(1100.*z));
    float chamber=.71+.035*upper+.23*stop+.30*chrome;
    float parallax=y+.012*ray.z*sign(p.z);
    float filament=exp(-pow(abs(parallax-.669)*39.,2.));
    chamber+=filament*(.25+.26*upper+.44*stop);
    // A small incandescent bulb sits in the stepped reflector of the upper bay.
    vec2 bowl=vec2(parallax-.668,z-.789+.004*ray.y);
    float bulb=length(bowl*vec2(59.,93.));
    float hotRim=(1.-smoothstep(.07,.36,abs(bulb-.85))) * smoothstep(-.002,.005,bowl.y);
    float shelf=(1.-smoothstep(.0006,.0022,abs(z-.774)))*upper;
    chamber+=hotRim*.95+.52*shelf+.44*exp(-4.*bulb*bulb);
    chamber+=(.093+.11*stop)*fin+.028*facet;
    float reflector=1.13+.17*chrome+.089*facet+.50*stop+.043*fin;
    tail*=mix(chamber,reflector,sideCell);
    tail*=1.-.69*max(divider*(1.-stop),joint*(1.-sideCell));
    tail+=vec3(.033,.014,.021)*upper*(1.-sideCell)*(1.+.52*ray.y);
    tail+=vec3(.065,.019,.013)*hotRim*day;
    float lensSeat=min(.816-z,min(z-.616,y-.5-.257*(z-.585)));
    tail*=.51+.49*smoothstep(.0004,.006,lensSeat);
    tail.r+=.054*filament*(.48+stop+.25*upper)*(1.+fin)*day;
    // Backscatter from the stepped inner reflector and the wraparound
    // retroreflector, most apparent when the sun is behind the camera.
    float retro=smoothstep(.5,.97,dot(normalize(carEye-p),normalize(vec3(3.6,1.16,5.3))));
    float cellReturn=sideCell*(.24+.76*stop);
    tail+=brake*stop*vec3(1.4,.013,.003)*(.68+.38*filament+.07*fin);
    tail.r+=.071*cellReturn*(1.+.22*facet);
    tail.r+=(.52*warm*(.11+retro)+.65*runningLights)*stop*(1.-.41*sideCell)*(.81+.19*fin);
    tail.r+=warm*(.28*cellReturn+.014+.12*filament)*retro;
    vec2 socket=vec2(parallax-.66,z-.75);
    float flash=exp(-dot(socket,socket)*6800.);
    tail+=vec3(.63,.02,.013)*flash*(.36+warm*.62)*(1.+.56*fin);
    tail+=vec3(.08,.04,.04)*exp(-abs(z-.762)*960.)*(1.-sideCell);
    float border=smoothstep(.046,.055,length(lensCorner));
    tail*=1.-.55*border;
    tail+=vec3(.015,.005,.009)*smoothstep(.70,.81,z);
    // The optical ridges lie behind the lens. Keep its clear reflection unbroken.
    tail+=glint*(.065+.06*grazing)+.023*facade(p,ray);
  }
  color=mix(color,tail,light);
  float recess=abs(y+.009*(.678-z));
  float inside=(1.-smoothstep(.285,.316,recess))*smoothstep(.597,.622,z)*(1.-smoothstep(.758,.789,z))*step(2.053,x);
  color*=1.-inside*(.16+.34*smoothstep(.702,.763,z)+.15*smoothstep(.245,.282,recess));
  // Reflections in the vertical return stay inside the plate recess.
  float plateEdge=inside*smoothstep(.28,.297,recess);
  color=mix(color,min(color,vec3(.59,.57,.54)),plateEdge*.92);
  outgoingLight=color;
`;
