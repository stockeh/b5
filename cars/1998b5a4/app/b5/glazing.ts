// The B-pillar slopes rearward from the beltline on both sides.
const pillarX = `.207+.175*(p.y-.90)`;

// The meshes model each pane as one sheet. Account for both interfaces
// here, including the longer path inside tinted glass at oblique angles.
// The resulting ray leaves parallel to the incoming ray.
export const paneOptics = `
  vec2 paneOptics(float incidence, vec3 panes, float band) {
    float cosine=clamp(abs(incidence),0.,1.);
    float fresnel=.04+.96*pow(1.-cosine,5.);
    float path=inversesqrt(1.-(1.-cosine*cosine)/(1.5*1.5));
    // The side windows and rear glass share the middle transmission value.
    float tint=dot(panes,vec3(.75,.22,.38))*(1.-.55*band);
    float through=pow(tint,path);
    float transmitted=(1.-fresnel)*(1.-fresnel)*through;
    return vec2(transmitted, fresnel*(1.+through*transmitted));
  }
  // Dusk has a cool ambient sky and a warm source on the passenger side.
  vec3 duskReflection(vec3 ray) {
    float lastLight=smoothstep(.925,.999,dot(ray,normalize(vec3(.16,.93,.33))));
    float horizon=smoothstep(.45,.85,ray.z);
    vec3 sky=mix(vec3(.045,.079,.132),vec3(.113,.274,.550),horizon);
    return mix(sky,vec3(.271,.225,.148),lastLight)*smoothstep(-.07,.31,ray.y);
  }
`;

// In the fitted mesh, model +Z points towards the driver's side. The optical
// centreline is 10 mm away from the wheel datum, as in greenhouse.py.
export const glazingFinish = `
  vec3 p = scanPoint;
  float x = p.x, z = p.y, lateral = p.z + .010;
  float r = abs(lateral);
  float roof = step(1.305,z) * step(r,.415) * step(-.17,x) * step(x,.35);
  float windshield = step(x,-.25) * step(r,.691-.408*(z-.90));
  float rear = step(.94,x) * step(r,.597-.321*(z-.961));
  float side = 1.-roof-windshield-rear;

  // Evaluate the optical curvature of the fitted sections. The normals vary
  // across a single pane even when the underlying scan has a very long edge.
  vec3 gn = vec3(.070*(x-.122)+.080*max(x-.84,0.),
                 .442+.482*(z-.90),sign(lateral));
  float fore = clamp(x+1.10,0.,.85);
  vec3 windNormal = vec3(-.522+.086*fore-.15*r*r,1.,
                        lateral*(.496-.33*fore+.73*r*r));
  vec3 backNormal = vec3(.355+.18*(x-1.07)+.07*r*r,1.,
                        lateral*(.316+.20*(x-1.07)+.64*r*r));
  gn = mix(gn,windNormal,windshield);
  gn = mix(gn,backNormal,rear);
  gn = mix(gn,vec3(.128*(x-.35),1.,lateral*(.16+.57*r*r)),roof);
  gn = normalize(gn);

  vec3 eye = normalize(carEye-p);
  float grazing = clamp(1.-abs(dot(gn,eye)),0.,1.);
  float band = smoothstep(-.108,-.040,x+.345-.285*r*r)*windshield;
  vec2 optics = paneOptics(dot(gn,eye),vec3(windshield,side+rear,roof),band);
  vec3 gr = reflect(-eye,gn);
  vec3 environment = vec3(0.);
  #if defined( USE_ENVMAP ) && defined( ENVMAP_TYPE_PMREM )
    environment = textureLod(envMap,envMapRotation*mat3(bodyFrame)*gr,
                             roughnessToMip(.048+.027*side)).rgb;
  #endif
  // Soften the hottest fluorescent tubes, retaining their colour and
  // position. Reflections darken at dusk with the rest of the showroom.
  float reflectionStrength = .85;
  vec3 radiance = reflectionStrength * environment / (1.+.24*environment);
  radiance *= mix(vec3(.72,.84,1.),vec3(1.,.885,.715),warm);
  radiance *= 1.-(.39-.33*windshield)*dusk-.28*warm;
  float sky = smoothstep(-.26,.95,gr.y);
  vec3 tint = vec3(.001,.005,.013) + sky*vec3(.002,.012,.030);
  tint *= 1.-.68*dusk-.55*warm;
  tint += sky*vec3(.003,.015,.014)*windshield;
  tint += (.3+.7*sky)*vec3(.003,.009,.021)*rear;
  tint += dusk*windshield*duskReflection(gr);
  tint *= 1.-.80*roof;
  vec3 pane = tint + optics.y * radiance * (.89+.40*windshield+.33*rear+.16*roof);
  pane += (1.-warm-dusk)*radiance*(.017*side+.009*rear+.021*windshield);
  pane+=overcast*side*(1.-smoothstep(.49,.79,grazing))*(vec3(.062,.076,.094)+radiance*.21);
  pane*=mix(vec3(1.),vec3(.71,.82,1.12),rear*(1.-warm-dusk));
  pane *= mix(vec3(1.),vec3(.77,.89,.76),rear);
  pane += vec3(.003,.010,.009)*windshield*sky*(1.-dusk)*(1.-warm);
  pane += side*(1.-warm)*(1.-dusk)*vec3(.001,.009,.023)*(.22+.78*grazing);
  pane+=facade(p,gr)*(.073+.17*grazing);
  // The gradient across the top edge follows the same arc as the seal.
  pane = mix(pane,pane*vec3(.32,.72,.73)+vec3(.0,.022,.024),band*.82);
  // Rear heating filaments are sub-pixel at normal showroom distances.
  float wire = (x-1.04+.09*r*r)*23.;
  float footprint = max(.0001,fwidth(wire));
  float line = 1.-smoothstep(.006,.006+footprint,abs(fract(wire)-.5));
  float heater = rear * line * (.010/max(.010,footprint)) *
                 (1.-smoothstep(.28,.62,footprint));
  pane += heater * vec3(.032,.016,.007);
  if (vented>.5 && x<${pillarX} && side>.5) discard;
  diffuseColor.a = 1.-optics.x*(1.-.98*roof);
  outgoingLight = pane;
`;

// The rubber is a separate, watertight cut between paint and glass. Shade
// its narrow rolled edge in metres, with antialiasing at normal distances.
export const sealFinish = `
  vec3 p = scanPoint;
  float x = p.x, z = p.y, r = abs(p.z+.010);
  float post = x-(${pillarX});
  float divider = x-1.045+.44*(z-.916);
  float belt = .896+.031*x-.009*x*x;
  // Four local fits of greenhouse.window_fields' upper rail. Each follows
  // the cubic scan stations to within 0.4 mm over the visible side glass.
  float t, rail;
  if(x<-.30) {
    t=x+.575;
    rail=1.062543+t*(.642814+t*(-.124499+t*(.004938-1.438883*t)));
  } else if(x<.20) {
    t=x+.05;
    rail=1.298043+t*(.107557+t*(-.588195+t*(1.933712+t*(1.137043-13.803849*t))));
  } else if(x<.88) {
    t=x-.54;
    rail=1.302374+t*(-.067030+t*(-.146378+t*(-.074063+t*(-.484067-1.136682*t))));
  } else {
    t=x-1.105;
    rail=1.113456+t*(-.823216+t*(-.762589+t*(1.470811+t*(.900987-4.033972*t))));
  }
  float bars = min(min(abs(post)-.04,abs(divider)-.015),x+.652-.61*(z-.88));
  float distanceToPane = max(-bars,max(belt+.010-z,z+.017-rail));
  float lateral = 1.;
  if (z>1.305 && r<.415 && x>-.17 && x<.35) {
    lateral=0.;
    distanceToPane=max(abs(x-.089)-.225,r-.406);
  } else if(x<-.25 && r<.691-.408*(z-.90)) {
    lateral=0.;
    distanceToPane=.014+max(r-.691+.408*(z-.90),
                      max(x+.345-.285*r*r,-x-1.093+.43*r*r));
  } else if(x>.94 && r<.597-.321*(z-.961)) {
    lateral=0.;
    distanceToPane=.014+max(r-.597+.321*(z-.961),
                      max(1.056-.383*r*r-x,x-1.779+.523*r*r));
  }
  float pix = clamp(fwidth(distanceToPane),.0002,.025);
  float bead = (1.-smoothstep(.0004,.0019+pix,abs(distanceToPane-.0037)))
              *min(1.,.0023/pix);
  float groove = 1.-smoothstep(.005,.008+pix,distanceToPane);
  float postGap = lateral * (1.-smoothstep(.0005,.0018+pix,abs(post)));
  float light = 1.-.65*dusk-.26*warm;
  vec3 rubber = min(outgoingLight*.36,vec3(.028)) + vec3(.007,.008,.011)*light;
  rubber *= (1.-.43*groove)*(1.-.78*postGap);
  rubber += vec3(.035,.042,.054)*bead*light;
  outgoingLight = rubber;
`;
