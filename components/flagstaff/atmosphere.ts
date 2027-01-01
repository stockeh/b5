import * as THREE from "three";
import { roadSnow } from "./ground";
import type { World } from "./world";
import { fittedDaylight, revisedLighting, spectralAtmosphere } from "./lighting-switch";
import { gradeInput } from "./daylight-grade";
import { skyLookup } from "./sky-model";
import { aerial } from "./aerial";

// A 4 KiB patch around the eye. Keep the cells fixed in world space so
// the layer hugs the road grade even on switchbacks and during a pan.
export function snowMist({ camera, nearest }: World) {
  const size = 32, cell = 4, span = size * cell;
  const data = new Uint8Array(size * size * 4);
  const cells = new Uint32Array(data.buffer);
  const texture = new THREE.DataTexture(data, size, size);
  texture.magFilter = texture.minFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  const area = new THREE.Vector3(Infinity, Infinity, 0);
  return {
    uniforms: { snowField: { value: texture }, snowArea: { value: area } },
    update() {
      // Leave at least 56 m on each side of the eye for a 48 m march.
      const x = Math.round(camera.position.x / 16) * 16 - span / 2;
      const z = Math.round(camera.position.z / 16) * 16 - span / 2;
      if (area.x === x && area.y === z) return;
      // A normal crossing exposes just four rows or columns. Move retained
      // world samples in place, reading the leading rows before overwriting
      // them when backing up. Large seeks have no overlap.
      const dx = (x - area.x) / cell, dz = (z - area.y) / cell;
      const left = Math.max(0, -dx), right = Math.min(size, size - dx);
      area.set(x, z, 0);
      for (let row = 0; row < size; ++row) {
        const j = dz < 0 ? size - 1 - row : row;
        const reuse = j + dz >= 0 && j + dz < size && left < right;
        if (reuse) {
          const from = (j + dz) * size + left + dx;
          cells.copyWithin(j * size + left, from, from + right - left);
        }
        for (let i = 0; i < size; ++i) {
          const k = (j * size + i) * 4;
          if (reuse && i >= left && i < right) {
            if (data[k + 2]) area.z = 1 / span;
            continue;
          }
          cells[j * size + i] = 0;
          const road = nearest(x + (i + .5) * cell, z + (j + .5) * cell);
          if (!road) continue;
          const { s, distance, y } = road;
          const height = Math.round((y - 1500) * 32);
          data[k] = height >> 8;
          data[k + 1] = height & 255;
          // Blend snow in the lanes with the drifts at both shoulders.
          const cover = .3 * (roadSnow(s, -1.61) + roadSnow(s, 1.61)) + .4 * roadSnow(s, 3.84);
          data[k + 2] = Math.round(255 * cover * (1 - THREE.MathUtils.smoothstep(distance, 3, 14)));
          if (data[k + 2]) area.z = 1 / span;
        }
      }
      if (area.z) texture.needsUpdate = true;
    },
    dispose: () => texture.dispose(),
  };
}

// Trace parallel sunlight rays across the entire 8 m DEM in one sweep.
// Each ray retains the elevation of the tallest obstruction projected onto
// its current cell. Use integer ray indices to avoid blurring steep ridges
// by resampling the previous row at every step.
export function ridgeShadows({ grids, sunDirection, mobile }: World) {
  const { data, width, height, x, z, step, offset, scale } = grids.find((g) => g.step === 8)!;
  const bytes = new Uint8Array(width * height * 2);
  const heights = new Float32Array(3 * Math.max(width, height));
  const sun = sunDirection.clone();
  const threshold = 3e-6; // squared chord for ~0.1° of motion
  let nextRow = 0;
  function sweep(budget = Infinity) {
    const alongX = Math.abs(sun.x) >= Math.abs(sun.z);
    const major = alongX ? sun.x : sun.z;
    const minor = alongX ? sun.z : sun.x;
    const rows = alongX ? width : height;
    const columns = alongX ? height : width;
    const drop = (step * sun.y) / (Math.abs(major) * scale);
    if (nextRow === 0) heights.fill(0);
    const end = Math.min(rows, nextRow + budget);
    for (let j = nextRow; j < end; j++) {
      const row = major > 0 ? rows - j - 1 : j;
      const start = rows + Math.round((j * minor) / Math.abs(major));
      for (let i = 0; i < columns; i++) {
        const k = alongX ? i * width + row : row * width + i;
        const projected = Math.max(0, heights[start + i] - drop);
        heights[start + i] = Math.max(data[k], projected);
        // Store the incoming height, excluding the cell being shaded.
        bytes[2 * k] = projected >> 8;
        bytes[2 * k + 1] = projected & 255;
      }
    }
    nextRow = end === rows ? 0 : end;
  }
  sweep();
  const texture = new THREE.DataTexture(bytes, width, height, THREE.RGFormat);
  texture.magFilter = texture.minFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  const uniforms = {
    occluders: { value: texture },
    ridgeArea: {
      value: new THREE.Vector4(x - step * 0.5, z - step * 0.5, step * width, step * height),
    },
    ridgeDecode: { value: new THREE.Vector3(scale * 256 * 255, scale * 255, offset) },
  };
  return {
    uniforms,
    update() {
      // Freeze one direction for the entire sweep. During normal playback
      // do a strip per frame, keeping the previous complete map
      // on the GPU until the last strip. A time change can skip ahead.
      const movement = sun.distanceToSquared(sunDirection);
      if (movement > threshold) {
        sun.copy(sunDirection);
        nextRow = 0;
      } else if (!nextRow) return;
      sweep(movement < 4 * threshold ? (mobile ? 96 : 160) : Infinity);
      if (!nextRow) texture.needsUpdate = true;
    },
    dispose: () => texture.dispose(),
  };
}

// Both the environment and aerial extinction converge on the same sky colour.
export const horizon = spectralAtmosphere ? /* glsl */ `
  uniform vec3 sun;
  uniform float daylight, skyLight, sunLight;
${skyLookup}  vec3 horizonLight(vec3 ray) {
    // The table carries twilight down into the night background.
    vec3 col = atmoFetch(vec3(ray.x, .02, ray.z)).rgb * skyGain.x;
    // In twilight the air in front of terrain lies in the Earth's shadow.
    vec4 low = atmoLowAir(ray);
    col = mix(col, low.rgb * skyGain.x, low.a * .8);
    return col;
  }
` : /* glsl */ `
  uniform vec3 sun;
  uniform float daylight, skyLight, sunLight;
${revisedLighting ? skyLookup : ""}  vec3 horizonLight(vec3 ray) {
    float east = pow(max(0., dot(normalize(ray.xz),normalize(sun.xz))), 3.);
    vec3 dawn = mix(vec3(.73,.59,.45),vec3(1.81,.78,.34),east);
    vec3 clear = mix(vec3(.62,.91,1.38),vec3(1.43,.93,.58),east);
    vec3 twilight = mix(vec3(.075,.12,.22), vec3(1.,.29,.09),east);
    vec3 air = mix(twilight,mix(dawn,clear,daylight),smoothstep(-.06,.10,sun.y));
${revisedLighting ? "    float physical = physicalSky();\n    if (physical > 0.) air = mix(air, clearSky(vec3(ray.x, .02, ray.z)), physical);\n" : ""}    return mix(vec3(.009,.017,.038),air,skyLight);
  }
`;

// A kilometre of relief on the far eastern plains only spans a few
// pixels. Retain the crest in each of three distance bands as the mesh
// fades into haze. Sample bearings clockwise from north at the lower bends.
export function plainsProfile(world: World) {
  const width = 1024;
  const data = new Uint8Array(4 * width);
  for (let i = 0; i < width; ++i) {
    const a = (i + .5) * Math.PI / width;
    const x = Math.sin(a), z = -Math.cos(a);
    for (let band = 0; band < 3; ++band) {
      let highest = 1400;
      for (let j = 0; j < 20; ++j) {
        const distance = 10000 + band * 2000 + j * 100;
        const y = world.height(x * distance, 2000 + z * distance);
        highest = Math.max(highest, y - distance * distance / 12742000);
      }
      data[4*i + band] = Math.min(255, Math.round((highest - 1400) * .5));
    }
    data[4*i + 3] = 255;
  }
  const map = new THREE.DataTexture(data, width, 1);
  map.minFilter = map.magFilter = THREE.LinearFilter;
  map.needsUpdate = true;
  return map;
}

const skylineSource = horizon + /* glsl */ `
  uniform sampler2D plains;
  vec3 skylineLight(vec3 ray, vec3 eye) {
    vec3 col = horizonLight(ray);
    if (ray.x < .12 || eye.z >= 4900. || ray.y > .21) return col;
    float east = smoothstep(.12,.56,ray.x)*(1.-smoothstep(3050.,4900.,eye.z));
    // Broad glow over the illuminated streets, strongest toward downtown.
    float glow = max(0.,dot(ray.xz,vec2(.88,-.475)));
    col += vec3(.034,.015,.005)*east*(1.-skyLight)*glow*glow
         * exp(-abs(ray.y+.012)*17.)*(1.-smoothstep(.1,.21,ray.y));
    if (ray.y < .034) {
      vec2 delta = eye.xz-vec2(0.,2000.);
      vec2 bearing = ray.xz + delta/13000.;
      float u = atan(bearing.x,-bearing.y)/3.14159265;
      vec3 heights = texture2D(plains,vec2(u,.5)).rgb*510.+1400.;
      vec3 ranges = vec3(11000.,13000.,15000.) - dot(delta,ray.xz);
      vec3 slope = (heights-eye.y)/ranges;
      vec3 land = smoothstep(vec3(-.0015),vec3(.0015),slope-ray.y);
      col *= 1.-east*dot(land,vec3(.14,.097,.078))*vec3(1.1,.96,.78);
    }
    return col;
  }
`;

// The spectral dome keeps its own gradient down to the horizon and takes
// only the far plains and their city glow from the skyline.
export const skyline = !spectralAtmosphere ? skylineSource : skylineSource
  .replace("vec3 skylineLight(vec3 ray, vec3 eye) {\n    vec3 col = horizonLight(ray);", "vec3 skylineOver(vec3 col, vec3 ray, vec3 eye) {")
  // City glow shows only once twilight is dim enough.
  .replace("east*(1.-skyLight)*glow", "east*(1.-smoothstep(-.2,-.1,sun.y))*glow")
  .replace("col *= 1.-east*dot(land,vec3(.14,.097,.078))*vec3(1.1,.96,.78);",
    "col *= 1.-east*dot(land,vec3(.14,.097,.078))*vec3(1.1,.96,.78)*(1.-skyGain.z);\n      atmoCover = east*max(land.x, max(land.y, land.z));")
  .replace("uniform sampler2D plains;", "uniform sampler2D plains;\n  float atmoCover = 0.;")
  + /* glsl */ `
  vec3 skylineLight(vec3 ray, vec3 eye) { return skylineOver(horizonLight(ray), ray, eye); }
  vec3 domeLight(vec3 ray, vec3 eye) {
    vec3 col = clearSky(ray);
    atmoCover = 0.;
    float band = exp(-mix(12., 60., skyGain.z) * max(0., ray.y));
    if (band > .002) col = mix(col, horizonLight(ray), band * (1. - skyGain.z));
    return skylineOver(col, ray, eye);
  }
`;

export function atmosphere(mobile: boolean, rawDepth = false) {
  const source = legacyAtmosphere(mobile, rawDepth);
  if (!revisedLighting) return source;
  const haze = aerial(mobile);
  // The earlier haze pass reads the dome as its source. Feed it the
  // radiance of the low air instead. A replacement pass is left alone.
  const fed = spectralAtmosphere && haze.includes("vec3 dome = clearSky(") ? haze
    .replace("vec3 dome = clearSky(", "vec3 dome = atmoHaze(")
    .replace("float physical = physicalSky();", "float physical = physicalSky();\n      vec2 airNow = atmoAir();")
    // Where terrain dissolves into the dome, meet the dome itself.
    // Nearer air keeps little of the horizon's colour.
    .replace("scatter = mix(scatter, sky, .23 + .77 * distant);",
      "float held = mix(.23, .23 * (1. - airNow.y) * (1. - .8 * airNow.x), atmoGlow.w);\n      if (distant > 0. && atmoGlow.w > 0.) sky = mix(sky, clearSky(ray), distant * atmoGlow.w * (1. - airNow.x * (1. - smoothstep(-.04, 0., ray.y))));\n      scatter = mix(scatter, sky, held + (1. - held) * distant);")
    // Clear mountain air: less of the extra low-sun depth and veiling.
    .replace("depth *= 1. + .6 * grade.w;", "depth *= (1. + .6 * grade.w) * (1. - .6 * airNow.y);")
    .replace("* visibility * sunLight * (1. - distant);", "* visibility * sunLight * (1. - distant) * (1. - .8 * airNow.y);")
    : haze;
  return (fittedDaylight ? gradeInput + "\n" : "") + source.slice(0, source.indexOf("vec3 air(")) + fed;
}

function legacyAtmosphere(mobile: boolean, rawDepth: boolean) {
  return /* glsl */ `
    ${skyline}
    uniform highp ${rawDepth ? "sampler2D" : "sampler2DShadow"} lightDepth;
    uniform mat4 shadowProject;
    uniform mat4 driveToWorld;
    uniform sampler2D occluders;
    uniform vec4 ridgeArea;
    uniform vec3 ridgeDecode;
    uniform sampler2D snowField;
    uniform vec3 snowArea;
    float groundMist(vec3 eye, vec3 ray, float range) {
      if (snowArea.z == 0.) return 0.;
      float mist = 0.;
      const int count = ${mobile ? 3 : 5};
      for (int i=0; i<count; ++i) {
        vec3 p = eye + ray * (range*(float(i)+.5)/float(count));
        vec3 field = textureLod(snowField,(p.xz-snowArea.xy)*snowArea.z,0.).rgb;
        float h = p.y - (1500. + dot(field.rg,vec2(256.,1.))*(255./32.));
        mist += field.b*(1.-smoothstep(.12,2.3,abs(h-.16)));
      }
      return mist*range*(.0021/float(count));
    }
    float mountainLight(vec3 point){
      vec2 uv = (point.xz - ridgeArea.xy) / ridgeArea.zw;
      float obstruction = dot(ridgeDecode, vec3(textureLod(occluders,uv,0.).rg,1.));
      vec2 edge = min(uv,1.-uv);
      return 1.-smoothstep(0.,.06,min(edge.x,edge.y))*smoothstep(1.,8.,obstruction-point.y);
    }
    // Integrate single scattering along the portion of the camera ray in
    // the high-resolution shadow volume. Branches and rail gaps occlude it.
    float shaftVisibility(vec3 eye, vec3 ray, float range, float jitter) {
      // In deep ridge shade the direct contribution is exactly zero.
      // Avoid a whole sequence of depth comparisons for those pixels.
      float mountain = mountainLight(eye + ray*range*.5);
      if (mountain == 0.) return 0.;
      vec3 p = (shadowProject*vec4(eye,1.)).xyz;
      vec3 stepLight = mat3(shadowProject)*ray*range;
      float visibility = 0.;
      // An 88 m ray gets twelve tests. Even at half that spacing the
      // short, weakly scattering rays over the bonnet only need three.
      // Keep all twelve when facing the sun, where shaft contrast peaks.
      ${mobile ? "const int count = 3;" : `
      int count = range >= 30. || dot(ray,sun) > .86 ? 12 : (range >= 11. ? 6 : 3);
      `}
      for(int i=0;i<count;i++) {
        float t = (float(i)+jitter)/float(count);
        vec3 proj = p + stepLight*t;
        vec3 edge = min(proj, 1.-proj);
        vec3 inner = smoothstep(vec3(.008,.008,.005),vec3(.20,.18,.092),edge);
        float lit = ${rawDepth ? "step(proj.z, textureLod(lightDepth,proj.xy,0.).r)" : "textureLod(lightDepth,proj,0.)"};
        visibility += mix(.6,lit,inner.x*inner.y*inner.z);
      }
      return visibility * mountain / float(count);
    }
    vec3 air(vec3 col, vec3 pos, float jitter, float glazing){
      float dist = length(pos);
      vec3 ray = mat3(driveToWorld)*normalize(pos);
      vec3 eye = driveToWorld[3].xyz;
      vec3 sky = skylineLight(ray,eye);
      // Scale density down above the cold pool on the plains.
      float height = eye.y + .5 * ray.y * dist;
      float density = exp(-.00086 * clamp(height-1740.,-450.,1300.));
      // A little extra suspended moisture below the ridges. Let its
      // contribution build gradually and saturate across the valley.
      float moisture = min(dist,1200.) * smoothstep(8.,170.,dist) * .00008;
      // The broad, dry eastern basin stays legible through several
      // layers of foothills. Converge on the sky before the survey ends.
      float basin = smoothstep(.04,.62,ray.x)*(1.-smoothstep(3050.,4900.,eye.z))
                   * (1.-smoothstep(.01,.12,ray.y));
      float extinction = (dist * mix(.000208,.000132,basin) + moisture) * density;
      extinction += groundMist(eye,ray,min(dist,48.));
      vec3 beta = vec3(.88,1.02,1.28);
      if (sunLight > 0.) {
        float inSun = mountainLight(eye+ray*dist);
        col *= mix(vec3(1.),vec3(.81,.88,.97),(1.-inSun)*sunLight);
      }
      vec3 transmission = exp(-beta * extinction);
      float distant = smoothstep(mix(2500.,5900.,basin),11500.,dist);
      transmission *= 1.-distant;
      vec3 scatter = mix(mix(vec3(.004,.009,.021),vec3(.28,.37,.52),skyLight),sky,.23+.77*distant);
      // The surface and sky have already passed through the glass. Only
      // the light scattered into this ray still needs the pane's tint.
      col = mix(scatter*glazing,col,transmission);
      // Keep aerial haze and low mist at night without marching the
      // sun's shadow volume when there are no shafts to scatter.
      if (sunLight == 0. || distant == 1. || glazing == 0.) return col;
      float range = min(88.,dist);
      // Very short paths contribute little except when looking into the sun.
      ${mobile ? `if (range < 9. && dot(ray,sun) < .8) return col;` : ""}
      float visibility = shaftVisibility(eye,ray,range,jitter);
      float forward = max(0.,dot(ray,sun));
      float g = .76;
      float phase = (1.-g*g)/pow(1.+g*g-2.*g*forward,1.5);
      float strength = range * density * (.000082 + .000057*daylight) * glazing;
      return col + vec3(1.,.68,.39) * strength * (.42+phase*.81) * visibility * sunLight * (1.-distant);
    }
  `;
}
