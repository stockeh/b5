// Shrub lighting shared by every representation, from resolved stems
// to statistical aggregates.
//
// Resolved surfaces get a wrapped diffuse lobe and a GGX highlight. As
// `aggregate` rises the response moves to the closed-form average of
// what one pixel holds: a Lambertian cylinder about the twig axis, or a
// cloud of randomly turned flakes for foliage. The averages are fitted
// to the resolved lobe and ignore the supplied normal, so a sub-pixel
// ribbon, a cluster card and an impostor come out equally bright.
//
// Blended twigs overdraw heavily, so the model runs per vertex. With
// `bushVertex` supplied by the composer, colour variation is folded into
// the light and a pixel only scales its albedo. Without it the vertex
// stage evaluates wood and foliage separately and the pixel mixes the
// two. The resolved sun lobe is evaluated once in `bushPrepare`.

const shared = /* glsl */ `
#ifdef BUSH_VERTEX_SURFACE
// vBushLight: GGX strength, GGX width, lamp gain, diffuse wrap
varying vec4 vBshSun;  // sun response rgb, resolved gain
varying vec4 vBshSky;  // sky response rgb, transmission
#else
// vBushLight: colour variation rgb, ground bounce
varying vec4 vBshSun;  // wood, foliage, transmission, sun gain
varying vec4 vBshSky;  // wood, foliage, ground share, lamp gain
#endif
`;

export const shadingVertex = shared + /* glsl */ `
// (sin a + (pi - a) cos a) / pi for cos a = c: the lit share of a
// Lambertian cylinder or sphere seen at that phase.
float bshPhase(float c) { return max(.3163 + c * (.5 + .1761 * c), 0.); }
float bshHash(vec3 p) { p = fract(p * .1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
float bshNoise(vec3 p) {
  vec3 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
  return mix(mix(mix(bshHash(i), bshHash(i + vec3(1, 0, 0)), f.x), mix(bshHash(i + vec3(0, 1, 0)), bshHash(i + vec3(1, 1, 0)), f.x), f.y),
             mix(mix(bshHash(i + vec3(0, 0, 1)), bshHash(i + vec3(1, 0, 1)), f.x), mix(bshHash(i + vec3(0, 1, 1)), bshHash(i + vec3(1, 1, 1)), f.x), f.y), f.z);
}

vec4 bushVertexLight(vec3 worldPos, vec3 worldNormal, vec4 t, vec3 L) {
  vec3 V = normalize(cameraPosition - worldPos);
  float vl = dot(V, L), back = saturate(-vl), lobe = back * back; lobe *= lobe;

  // Bare crowns leak light around their stems; evergreen masses close.
  float open = smoothstep(.2, 1., saturate(t.w + dot(t.xyz, L)));
  float gW = .12 + .88 * open, gL = .08 + 1. * open * (.5 + .5 * open);
  float cloud = .667 * bshPhase(vl);
  // The crown as a whole turns toward the light. Foliage sprays lean
  // outward, so their average keeps more of that turn.
  vec3 lean = t.xyz + vec3(0., .25, 0.);
  float turn = saturate(dot(lean * inversesqrt(max(dot(lean, lean), 1e-6)), L) * .7 + .5);
  float crown = .8 + .3 * turn, crownL = .55 + .7 * turn;
  float fill = (1. - open) * (.35 + .65 * t.w);
  // Fine hairs and rough rims scatter a little light around twigs.
  float rimW = .16 * back * back * gW;
  float through = .24 + .45 * back;
  float trans = (1.2 * through + 4. * lobe * (.4 + .6 * through)) * (.3 + .9 * open);
  float sky = saturate(t.w + .6 * t.y + .1 * length(t.xz));
  float sW = .18 + .58 * smoothstep(.25, 1., sky), sL = .12 + .84 * smoothstep(.3, 1., sky);
  float below = .5 * (.6 + .4 * saturate(t.w - .55 * t.y));

  // Headlamps sit near the eye, so most of what they light faces it.
  float lamp = .45 + .6 * saturate(t.w + .7 * dot(t.xyz, V));

  // Stretched upright, so neighbouring stems differ along their length.
  vec3 p = mod(worldPos, 512.);
  float n = bshNoise(p * vec3(3.4, 1.1, 3.4)) - .5;
  vec3 q = sin(p * vec3(5.1, 1.3, 4.7) + p.zxy * vec3(2.7, .8, 2.3));
  float h = .07 * (q.x * q.y + q.z * .6);

  #ifdef BUSH_VERTEX_SURFACE
    BushVertex b = bushVertex;
    vec3 T = b.tangent * inversesqrt(max(dot(b.tangent, b.tangent), 1e-6));
    float tl = dot(T, L), tv = dot(T, V);
    float ll = max(1. - tl * tl, 1e-4), k = sqrt(ll * max(1. - tv * tv, 1e-4));
    // Twigs in a spray fan out around its axis.
    float wood = mix(1.07 * cloud, .777 * k * bshPhase(clamp((vl - tl * tv) / k, -1., 1.)) + .127 * cloud + .016 * ll, .7);
    float leaf = b.leaf, agg = b.aggregate, gain = mix(gW, gL, leaf), res = 1. - agg;
    below *= 1. - .3 * saturate(b.height * .28 - .14);
    // Resolved surfaces take their share of the ground by facing.
    float facing = mix(1. - worldNormal.y, 1., agg);
    vec3 ground = mix(vec3(.17, .13, .09), vec3(.372, .396, .432), b.snow)
                * (below * facing * saturate(L.y) * mix(.9, .2 + .25 * open, leaf));
    float gloss = b.specular + .2 * bushWet;
    float sheen = agg * gloss * (2.6 - 2. * b.roughness + .5 * bushWet) * gain * (.03 + .08 * lobe * (1. - leaf));
    float body = agg * mix(wood * crown, (.8 * cloud + .1) * crownL, leaf) * gain + mix(.07, .12, leaf) * fill + rimW * (1. - leaf) + sheen;

    // Foliage shares one sky term on every tier.
    float o = mix(.18 + .58 * smoothstep(.25, 1., mix(sky, saturate(t.w + .8 * dot(t.xyz, worldNormal)), .5 * res)), sL, leaf);
    o *= (.8 + .2 * saturate(b.height * 2.5)) * (1. - .3 * b.shade);
    // Snow returns more sky than the bare earth the environment
    // assumes. Part of the sky fill's blue cast is taken out so that
    // brown bark stays brown.
    vec3 amb = o * (1. + (b.snow * below * facing * (1. - .5 * leaf)) * vec3(.26, .29, .34)) * mix(vec3(1.14, 1., .84), vec3(1.06, 1., .92), leaf);

    vec3 r = fract(b.seed * vec3(13.17, 71.31, 37.73) + vec3(.13, .57, .31));
    float ex = saturate((sky - .4) * 1.8) * (1. - .7 * b.shade);
    h += .05 * (r.y - .5);
    // Weather lifts exposed wood a little; sheltered wood stays darker
    // and richer.
    float w = (1. - leaf) * (.6 + .4 * r.z);
    vec3 vary = (1. + .5 * n) * (.91 + .18 * r.x) * (1. + w * (ex * .12 - .1)) * vec3(1. + h, 1., 1. - 1.2 * h);
    // Exposed evergreen tips bronze in winter, in patches and more on
    // some plants than others. Kept mild because every evergreen shares
    // it; the per-form share lives in the tint.
    float bronze = leaf * ex * (.4 + .6 * r.z) * saturate(.7 + 2. * n) * step(b.transmission, .35);
    vary *= 1. + vec3(.16, -.02, -.06) * bronze;
    vary *= 1. - bushWet * (.15 + .25 * saturate(b.roughness * 1.4 - .4));
    // Folded into the light, so ease it where snow may lie on the plant.
    vary = mix(vary, vec3(1.), b.snow * (.3 + .3 * leaf));
    float val = dot(vary, vec3(.3, .59, .11)) * RECIPROCAL_PI;
    vary *= RECIPROCAL_PI;

    // Light through a resolved leaf, from the side turned away.
    float thru = trans * (.4 + .35 * agg) + res * 1.2 * saturate(.3 - .7 * dot(worldNormal, L)) * (.3 + .9 * open);
    vBshSun = vec4((ground + body) * vary, res * gain * val);
    vBshSky = vec4((amb + .3 * o * b.transmission) * vary, thru * val);
    // GGX width and strength. A foliage card stands for many needles,
    // so its highlight stays broad.
    float al = max(b.roughness - .3 * bushWet * (1. - .6 * leaf), .3); al *= al;
    float a2 = al * al;
    return vec4(a2 * .0063 / (al + .1) * gloss * (1. - .7 * leaf) * 3.14159, a2, lamp, .05 + .2 * leaf);
  #else
    float tl = L.y, tv = V.y;
    float ll = max(1. - tl * tl, 1e-4), k = sqrt(ll * max(1. - tv * tv, 1e-4));
    float wood = mix(1.07 * cloud, .777 * k * bshPhase(clamp((vl - tl * tv) / k, -1., 1.)) + .127 * cloud + .016 * ll, .5);
    float ex = saturate((sky - .4) * 1.8);
    vBshSun = vec4(vec3(wood * crown * gW + .07 * fill + rimW, (.8 * cloud + .09) * crownL * gL + .12 * fill, trans * 1.1) * RECIPROCAL_PI, gW);
    vBshSky = vec4(sW * RECIPROCAL_PI, sL * RECIPROCAL_PI, below, lamp);
    return vec4((.95 + .5 * n + .06 * (ex - .5)) * (1. - .3 * bushWet) * vec3(1. + h, 1., 1. - 1.2 * h), below * saturate(L.y) * RECIPROCAL_PI);
  #endif
}
`;

export const shadingFragment = shared + /* glsl */ `
vec3 bshSun, bshAmb, bshDiff;

void bushPrepare(inout BushSurface s) {
  vec3 a = s.albedo;
  // A little extra chroma offsets the grey of thin, blended twigs.
  // Foliage keeps the colour it was given; materials rely on that.
  a = max(mix(a, vec3(dot(a, vec3(.3, .59, .11))), -.2 * (1. - s.leaf)), 0.);
  // Leaves filter the light they pass, which deepens their hue.
  vec3 tr = a * (.4 + 4. * min(a, vec3(.2))) * s.transmission;
  float spec = 0.;
  #ifdef BUSH_VERTEX_SURFACE
    float sun = 0.;
    // Multisampled slivers can extrapolate these outside their range.
    vec4 bSun = clamp(vBshSun, 0., 4.), bSky = clamp(vBshSky, 0., 4.);
    vec4 bLight = clamp(vBushLight, vec4(0., .008, 0., .05), vec4(1., 1., 2., .25));
    float res = bSun.w;
    if (res > .003) {
      vec3 N = s.normal, L = mat3(viewMatrix) * bushSunDir;
      float nl = dot(N, L), wrap = bLight.w;
      vec3 H = L + normalize(cameraPosition - vBushWorld);
      float nh = saturate(dot(N, H)) * inversesqrt(max(dot(H, H), 1e-4));
      float dd = nh * nh * (bLight.y - 1.) + 1.;
      res *= s.ao;
      spec = min(bLight.x / (dd * dd), 6.) * saturate(nl * 3.) * res;
      sun = saturate((nl + wrap) / (1. + wrap)) * res;
    }
    bshSun = (a * (bSun.rgb + sun) + tr * bSky.w + spec) * (.7 + .3 * s.ao);
    bshAmb = a * bSky.rgb * (.6 + .4 * s.ao);
    if (s.aggregate > .9 && s.aggregate < .97 && s.snow >= .1) {
      // Snow on a baked mat faces the sky, as it does up close. No
      // foliage is this bright, so brightness gives its share.
      float lie = saturate((a.b - .12) / .6);
      if (lie > 0.) {
        vec3 tw = s.transfer.xyz * mat3(viewMatrix);
        float open = smoothstep(.2, 1., saturate(s.transfer.w + dot(tw, bushSunDir)));
        float lit = (.2 + .8 * open) * (.12 + .6 * saturate(bushSunDir.y + .1)) * RECIPROCAL_PI;
        float sky = (.35 + .35 * saturate(s.transfer.w + tw.y)) * RECIPROCAL_PI;
        bshSun = mix(bshSun, a * max(vec3(lit), bSun.rgb), lie);
        bshAmb = mix(bshAmb, a * max(vec3(sky) * (1. - .3 * s.shade), bSky.rgb), lie);
      }
    }
    bshDiff = a * (bLight.z * RECIPROCAL_PI);
  #else
    float leaf = s.leaf, agg = s.aggregate;
    a *= vBushLight.rgb * (.91 + .18 * fract(s.seed * 13.17));
    float sun = agg * mix(vBshSun.x, vBshSun.y, leaf);
    if (agg < .98) {
      vec3 N = s.normal, L = mat3(viewMatrix) * bushSunDir;
      float nl = dot(N, L), wrap = .05 + .2 * leaf;
      vec3 H = L + normalize(cameraPosition - vBushWorld);
      float nh = saturate(dot(N, H)) * inversesqrt(max(dot(H, H), 1e-4));
      float al = max(s.roughness - .3 * bushWet * (1. - .6 * leaf), .3); al *= al;
      float a2 = al * al, dd = nh * nh * (a2 - 1.) + 1.;
      // Only the wood gain is carried; approximate foliage's curve.
      float res = (1. - agg) * mix(vBshSun.w, vBshSun.w * vBshSun.w * 1.1, leaf) * s.ao * RECIPROCAL_PI;
      sun += (1. - agg) * leaf * .02;
      spec = (min(a2 * .02 * (s.specular + .2 * bushWet) / (dd * dd * (al + .1)), 6.) * saturate(nl * 3.) * (1. - .7 * leaf) * res);
      sun += saturate((nl + wrap) / (1. + wrap)) * res;
    }
    vec3 ground = mix(vec3(.17, .13, .09), vec3(.372, .396, .432), s.snow) * (vBushLight.a * (.9 - .6 * leaf));
    bshSun = (a * (ground + sun) + tr * (vBshSun.z * (.8 + .05 * agg)) + spec) * (.7 + .3 * s.ao);
    float o = mix(vBshSky.x, vBshSky.y, leaf) * (.6 + .4 * s.ao) * (.8 + .2 * saturate(s.height * 2.5)) * (1. - .3 * s.shade);
    bshAmb = a * (o * (1. + s.snow * vBshSky.z * (.3 - .15 * leaf) + .3 * s.transmission)) * mix(vec3(1.14, 1., .84), vec3(1.06, 1., .92), leaf);
    bshDiff = a * (vBshSky.w * RECIPROCAL_PI);
  #endif
}

vec3 bushDirect(vec3 L, vec3 V, vec3 color, bool sun) {
  if (sun) return color * bshSun;
  return color * bshDiff * max(.2 + .45 * dot(L, V), 0.);
}

vec3 bushAmbient(vec3 E, vec3 V) { return E * bshAmb; }
`;
