// Centres of the visible A4 hubs in metres. The S4 physics track is a
// little wider. Project shadows and rotational blur from the mesh itself.
export const hubLayout = { front: 1.35, rear: 1.26, leftFront: .737, leftRear: .731 };

// Ground materials only. Work in the moving B5 frame (-X forward, +Z left).
// R is direct visibility, G is sky visibility, B blends the near PCF filter.
export const contactLight = /* glsl */ `
  uniform vec4 wheelPose[4]; // centre xyz, steering angle
  uniform float loadedRadius;
  vec3 groundLight = vec3(1.,1.,0.);

  // Cosine-weighted visibility of a strip parallel to the ground. Combine
  // two axes to approximate the solid angle of a finite rectangular blocker.
  float stripCover(float x, float halfSpan, float height) {
    vec2 edge = vec2(halfSpan) + vec2(x,-x);
    return .5*dot(edge, inversesqrt(edge*edge + height*height));
  }

  // The rendered shell is made of open panels. Stop rays that slip
  // through a seam and cross the solid floor or engine bay. The detailed
  // shadow map still supplies the actual silhouette beyond this inner box.
  float chassisRay(vec3 p, vec3 ray, float pixel) {
    vec3 halfSize = vec3(1.86,.235,.745);
    p.y -= .46;
    vec3 inv = mix(vec3(-1.),vec3(1.),step(vec3(0.),ray))/max(abs(ray),vec3(.00001));
    vec3 mid = -p*inv;
    vec3 extent = abs(inv)*halfSize;
    vec3 a = mid-extent, b = mid+extent;
    float enter = max(0.,max(a.x,max(a.y,a.z)));
    float leave = min(b.x,min(b.y,b.z));
    float blur = pixel+.00465*enter;
    return smoothstep(-blur,blur,enter-leave);
  }

  // Orthographic silhouette of the A4 tread. The tyre is a cylinder with
  // a 38 mm shoulder radius, so its projection is a swept ellipse with
  // a circular bevel. Both the tread and the sidewall cast into the gap.
  float treadRay(vec3 p, vec3 ray, float pixel) {
    float along = -dot(p,ray);
    if (along < -.34 || along > 3. || dot(p,p)-along*along > .14) return 1.;
    float span = length(ray.xy);
    vec2 axis = span > .00001 ? ray.xy/span : vec2(1.,0.);
    vec2 uv = abs(vec2(dot(p.xy,vec2(-axis.y,axis.x)),
                       p.z*span-ray.z*dot(p.xy,axis)));
    uv.y = max(0.,uv.y-.072*span);
    vec2 radii = (loadedRadius+.004-.038)*vec2(1.,max(.0001,abs(ray.z)));
    vec2 r2 = radii*radii;
    // Closest point of the ellipse. Start at the lower bound for the
    // Lagrange multiplier and refine only across the rounded shoulder.
    vec2 scaled = uv*radii;
    vec2 lower = scaled-r2;
    float k = max(0.,max(lower.x,lower.y));
    for (int j=0;j<3;j++) {
      vec2 inv = 1./(r2+k);
      vec2 v = scaled*inv;
      float len = length(v);
      k += max(0.,len-1.)*len/max(.00001,dot(v*v,inv));
    }
    float gap = length(uv*k/(r2+k))-.038;
    // Allow for tread channels and the asphalt relief within one sample.
    // Further away the angular radius of the sun broadens the penumbra.
    float blur = pixel+.004+.00465*max(0.,along);
    return mix(smoothstep(-blur,blur,gap),1.,smoothstep(2.,3.,along));
  }

  // Project the tread and the visible sidewall onto the sky hemisphere.
  // The sidewall still blocks grazing skylight outside the contact patch.
  float wheelCover(vec3 p, float pixel) {
    float d2 = dot(p,p);
    if (d2 > 1.21) return 0.;
    float height = max(-p.y,.0);
    float r = max(length(p.xy),loadedRadius+.004+.35*pixel);
    float z = abs(p.z);
    float gap = r-loadedRadius;
    // A cosine-weighted strip across the visible arc of the tread.
    float tread = loadedRadius*height/(r*r)*stripCover(z,.096,1.25*gap);
    // Projected solid angle of a circular disc, seen from beside the
    // wheel. Inset the rim to follow the curvature of the sidewall.
    float offset = max(0.,z-.096);
    float radius2 = loadedRadius*loadedRadius;
    float a = r*r+offset*offset+radius2;
    float side = .5*height*offset/(r*r)*(a*inversesqrt(a*a-4.*radius2*r*r)-1.);
    return min(.99,tread+side)*(1.-smoothstep(.52,1.21,d2));
  }

  vec3 groundVisibility(vec3 point, vec3 sun, float pixel) {
    vec3 q = (point-lampFrame[3].xyz)*mat3(lampFrame);
    if (abs(q.x)>4.6 || abs(q.z)>4. || q.y < -1.5 || q.y > .35) return vec3(1.,1.,0.);
    vec3 ray = sun*mat3(lampFrame);
    // The rocker panels sit lower than the front and rear overhangs.
    // The gap grows over a crest or when the suspension unloads.
    float h = max(.035,.168-q.y);
    float pan = stripCover(q.z,.785,h)*stripCover(q.x,1.56,h);
    float shell = stripCover(q.z,.77,h+.17)*stripCover(q.x,2.13,h+.17);
    float cover = max(pan,shell);
    float sky = 1.-.89*cover;
    float direct = chassisRay(q,ray,pixel);
    for (int i=0;i<4;i++) {
      vec4 wheel = wheelPose[i];
      vec3 p = q-wheel.xyz;
      float s = sin(wheel.w), c = cos(wheel.w);
      mat2 local = mat2(c,-s,s,c);
      p.xz = local*p.xz;
      vec3 light = ray;
      light.xz = local*light.xz;
      if (direct > 0.) direct = min(direct,treadRay(p,light,pixel));

      sky *= 1.-wheelCover(p,pixel);
    }
    float edge = 1.-smoothstep(2.65,3.95,max(abs(q.z)+.8,abs(q.x)));
    edge *= 1.-smoothstep(.65,1.5,-q.y);
    return vec3(mix(1.,direct,edge), mix(1.,sky,edge),edge);
  }
`;
