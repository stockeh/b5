// Aerial perspective for the final pass. In daylight, extinction combines
// Rayleigh scattering by air with a greyer aerosol layer that pools in the
// valleys, and in-scattered light takes its colour and direction from the
// same sky table as the dome. Low sun and night keep the tuned response.
import { fittedDaylight } from "./lighting-switch";

export function aerial(mobile: boolean) {
  return /* glsl */ `
    vec3 air(vec3 col, vec3 pos, float jitter, float glazing) {
      float dist = length(pos);
      vec3 ray = mat3(driveToWorld) * normalize(pos);
      vec3 eye = driveToWorld[3].xyz;
      vec3 sky = skylineLight(ray, eye);
      float physical = physicalSky();
      float height = eye.y + .5 * ray.y * dist;
      float density = exp(-.00086 * clamp(height - 1740., -450., 1300.));
      float near = smoothstep(8., 170., dist);
      float basin = smoothstep(.04, .62, ray.x) * (1. - smoothstep(3050., 4900., eye.z))
                   * (1. - smoothstep(.01, .12, ray.y));
      float mist = groundMist(eye, ray, min(dist, 48.));
      float tuned = (dist * mix(.000208, .000132, basin) + min(dist, 1200.) * near * .00008) * density;
      vec3 depth = vec3(.88, 1.02, 1.28) * tuned;
      float inSun = 1.;
      if (sunLight > 0.) {
        inSun = mountainLight(eye + ray * dist);
        col *= mix(vec3(1.), vec3(.81, .88, .97), (1. - inSun) * sunLight);
      }
      float distant = smoothstep(mix(2500., 5900., basin), 11500., dist);
      vec3 scatter = mix(vec3(.004, .009, .021), vec3(.28, .37, .52), skyLight);
      float mu = dot(ray, sun);
      if (physical > 0.) {
        // Mean density of an exponential layer between the two end points.
        const float scale = 1. / 1150.;
        float h0 = clamp(eye.y - 1740., -450., 1300.);
        float h1 = clamp(h0 + ray.y * dist, -450., 1600.);
        float d0 = exp(-scale * h0), d1 = exp(-scale * h1);
        float dh = (h1 - h0) * scale;
        float layer = abs(dh) > .01 ? (d0 - d1) / dh : d0;
        // Per-metre coefficients. Air thins slowly with height, aerosol fast.
        vec3 molecular = vec3(.55, 1., 2.1) * (.000052 * dist * exp(-max(h0, 0.) / 8000.));
        float aerosol = (dist * mix(.000105, .000062, basin) + min(dist, 1200.) * near * .00005) * layer;
        depth = mix(depth, molecular + vec3(.92, 1., 1.1) * aerosol, physical);
        // Light scattered over a few kilometres is bluer and dimmer than
        // the saturated horizon, and follows the sun around the compass.
        vec3 dome = clearSky(normalize(vec3(ray.x, .10 + .5 * max(ray.y, 0.), ray.z)));
        float lit = inSun;
        if (dist > 150.) lit = .5 * (inSun + mountainLight(eye + ray * dist * .5 + vec3(0., 20., 0.)));
        const float g = .6;
        float mie = (1. - g * g) / pow(1. + g * g - 2. * g * mu, 1.5);
        vec3 scattered = dome * vec3(.92, .92, .96) * mix(.65, 1., lit);
        scattered += dome * (.05 * min(mie, 8.)) * lit;
${fittedDaylight ? "        // Near sunrise most of the air over the valley is in shade.\n        scattered *= mix(1., mix(.7, .9, lit), grade.w);\n        depth *= 1. + .6 * grade.w;" : ""}
        scatter = mix(scatter, scattered, physical);
      }
      vec3 transmission = exp(-(depth + mist * vec3(.88, 1.02, 1.28))) * (1. - distant);
      scatter = mix(scatter, sky, .23 + .77 * distant);
      // The surface and sky have already passed through the glass. Only
      // the light scattered into this ray still needs the pane's tint.
      col = mix(scatter * glazing, col, transmission);
      if (sunLight == 0. || distant == 1. || glazing == 0.) return col;
      float range = min(88., dist);
      ${mobile ? "if (range < 9. && mu < .8) return col;" : ""}
      float visibility = shaftVisibility(eye, ray, range, jitter);
      float forward = max(0., mu);
      const float k = .76;
      float phase = (1. - k * k) / pow(1. + k * k - 2. * k * forward, 1.5);
      float strength = range * density * (.000082 + .000057 * daylight) * glazing;
      vec3 beam = mix(vec3(1., .68, .39), vec3(1., .80, .60), ${fittedDaylight ? "physical * (1. - grade.w)" : "physical"});
      return col + beam * strength * (.42 + phase * .81) * visibility * sunLight * (1. - distant);
    }
  `;
}
