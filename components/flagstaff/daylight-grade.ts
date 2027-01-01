// Camera response fitted alongside the light balance. Per-channel ACES
// bleaches bright blue sky and golden light. Blending toward the same
// curve applied to luminance keeps their hue, and a soft gamut squeeze
// brings out-of-range colour back without clipping a channel.
// x: hue retention, y: saturation, z: contrast, w: low-sun share.
export const gradeInput = "uniform vec4 grade;";

export const daylightGrade = /* glsl */ `
  vec3 expose(vec3 col) {
    float y = max(dot(col, vec3(.2126, .7152, .0722)), 1e-5);
    return col * pow(y / .12, grade.z - 1.);
  }
  vec3 respond(vec3 scene, vec3 mapped) {
    const vec3 w = vec3(.2126, .7152, .0722);
    #ifdef TONE_MAPPING
      vec3 c = scene * toneMappingExposure;
    #else
      vec3 c = scene;
    #endif
    float y = max(dot(c, w), 1e-6);
    float v = y / .6;
    float t = clamp((v * (v + .0245786) - .000090537) / (v * (.983729 * v + .432951) + .238081), 0., 1.);
    vec3 held = c * (t / y);
    float peak = max(held.r, max(held.g, held.b));
    if (peak > 1.) held = t + (held - t) * ((1. - t) / max(peak - t, 1e-5));
    vec3 o = mix(mapped, clamp(held, 0., 1.), grade.x);
    float l = dot(o, w);
    vec3 d = (o - l) * grade.y;
    // Limit added saturation to what the gamut can hold.
    vec3 room = mix(vec3(l), vec3(1. - l), step(0., d)) / max(abs(d), vec3(1e-5));
    return l + d * min(1., min(room.r, min(room.g, room.b)));
  }
`;

// Response for the spectral atmosphere. The curve acts on a blend of
// luminance and the brightest channel, so a saturated sunset keeps its
// hue through the shoulder and only the sun's core burns to white.
export const atmosphereGrade = /* glsl */ `
  vec3 expose(vec3 col) {
    float y = max(dot(col, vec3(.2126, .7152, .0722)), 1e-5);
    return col * pow(y / .12, grade.z - 1.);
  }
  vec3 respond(vec3 scene, vec3 mapped) {
    const vec3 w = vec3(.2126, .7152, .0722);
    #ifdef TONE_MAPPING
      vec3 c = scene * toneMappingExposure;
    #else
      vec3 c = scene;
    #endif
    float y = max(dot(c, w), 1e-6);
    float n = mix(y, max(c.r, max(c.g, c.b)), .5);
    float v = n / .6;
    float t = clamp((v * (v + .0245786) - .000090537) / (v * (.983729 * v + .432951) + .238081), 0., 1.);
    vec3 held = c * (t / n);
    float peak = max(held.r, max(held.g, held.b));
    if (peak > 1.) held /= peak;
    held = mix(held, vec3(t), clamp((n - 1.5) / 10., 0., 1.));
    vec3 o = mix(mapped, held, grade.x);
    float l = dot(o, w);
    vec3 d = (o - l) * grade.y;
    vec3 room = mix(vec3(l), vec3(1. - l), step(0., d)) / max(abs(d), vec3(1e-5));
    return l + d * min(1., min(room.r, min(room.g, room.b)));
  }
`;
