import * as THREE from "three";
import { coachwork, windowsB5 } from "./coachwork";
import { isEnamel } from "./pearl";
import { tailLamp } from "./tail-lamps";

type Env = { uniforms: Record<string, THREE.IUniform>; fragment: string };
type Treatment = { surface?: string; light?: string; effect?: string };

const carPoint = "(carEye-vViewPosition*mat3(carView))";
const wheelPoint = "((-vViewPosition-modelViewMatrix[3].xyz)*mat3(modelViewMatrix))";

// Casablanca white pearl: a warm ground coat under a mica midcoat. The
// midcoat throws a soft lobe back toward the light and turns cooler and
// slightly darker as the panel rolls away from the eye.
const pearlSurface = /* glsl */ `
  float pixel=length(fwidth(paintPosition));
  float flop=1.-clamp(abs(dot(normal,normalize(vViewPosition))),0.,1.);
  diffuseColor.rgb*=mix(vec3(1.02,1.,.965),vec3(.86,.92,1.04),smoothstep(.25,.95,flop));
  if(pixel<.0014) {
    vec3 cell=floor(paintPosition*1620.);
    vec3 seed=fract(cell*vec3(.1731,.1939,.1173));
    seed+=dot(seed,seed.yzx+27.17);
    float dust=fract((seed.x+seed.y)*seed.z);
    float resolved=1.-smoothstep(.00026,.0014,pixel);
    roughnessFactor+=.1*(dust-.5)*resolved;
    diffuseColor.rgb*=1.+.1*(dust-.5)*resolved;
    normal=normalize(normal+mat3(carView)*(fract(seed*7.31)-.5)*(.025*resolved));
  }
`;

const coatSurface = /* glsl */ `
  #ifdef USE_CLEARCOAT
    vec3 p=paintPosition;
    vec2 uv=vec2(p.x+.581*p.y,p.z-.84*p.y);
    vec2 q=vec2(p.z+.84*p.x,p.y-.71*p.x);
    if(pixel<.006) {
      vec3 peel=vec3(surfaceVariation(uv*260.),surfaceVariation(q*290.),surfaceVariation(q*210.+uv*120.))-.5;
      clearcoatNormal=normalize(clearcoatNormal+mat3(carView)*(peel*.008*(1.-smoothstep(.0015,.006,pixel))));
    }
    float roadFilm=0.;
    #ifdef ROAD_PROBE
      if(p.y<.6) {
        float bloom=surfaceVariation(q*9.+uv*1.3)*.65+surfaceVariation(uv*vec2(41.,13.))*.35;
        roadFilm=(1.-smoothstep(.26,.6,p.y))*(.35+.65*bloom);
        diffuseColor.rgb=mix(diffuseColor.rgb,vec3(.42,.36,.29),.08*roadFilm);
        roughnessFactor+=.12*roadFilm;
      }
    #endif
  #endif
`;

const coatSetup = /* glsl */ `
  #ifdef USE_CLEARCOAT
    // A slightly stronger coat keeps the horizon legible on white paint.
    material.clearcoatF0=vec3(.07);
    material.clearcoatRoughness=min(1.,material.clearcoatRoughness+.22*roadFilm);
  #endif
`;

const coatLight = /* glsl */ `
  #include <lights_fragment_maps>
  {
    vec3 panel=normal*mat3(viewMatrix);
    float height=smoothstep(.18,.7,paintPosition.y);
    irradiance*=skyVisibility(panel)*mix(.62,1.,height);
    irradiance*=mix(vec3(1.),mix(vec3(.74,.82,.96),vec3(1.,1.02,1.05),smoothstep(0.,.4,panel.y)),skyLight);
    #if defined(USE_CLEARCOAT) && defined(USE_ENVMAP)
      vec3 ray=reflect(-geometryViewDir,geometryClearcoatNormal)*mat3(carView);
            clearcoatRadiance=carEnv(paintPosition,ray,max(.06,material.clearcoatRoughness));
      vec3 wide=normalize(mix(reflect(-geometryViewDir,geometryNormal),geometryNormal,.2))*mat3(carView);
      radiance=carEnv(paintPosition,wide,.45);
      #ifdef ROAD_PROBE
        // Keep the pearl neutral against warm ground return.
        radiance=mix(radiance,vec3(dot(radiance,vec3(.2126,.7152,.0722))),.6);
        clearcoatRadiance=mix(clearcoatRadiance,vec3(dot(clearcoatRadiance,vec3(.2126,.7152,.0722))),.35*(1.-smoothstep(-.2,.1,ray.y)));
      #endif
      #ifdef USE_COLOR_ALPHA
        float access=mix(.3,1.,vColor.r);
        clearcoatRadiance*=access;
        radiance*=access;
      #endif
    #endif
  }
`;

// Neutral float glass. The faint green of the iron content shows only
// along the longer path at grazing angles.
const paneBody = /* glsl */ `
    float graze=1.-clamp(abs(dot(n,eye)),0.,1.);
    vec3 pane=vec3(.0026,.0030,.0030);
    #ifdef ROAD_PROBE
      pane*=.15+skyLight*skyVisibility(n);
      // Glass receives no shadow map; use the sun reaching the car.
      vec3 glint=reflectedLight.directSpecular*carSun.x;
      glint=glint/(1.+glint*.08);
      // A trace of road dust scatters sunlight in the outer surface.
      float dust=max(0.,dot(n,carBeamDir))*carSun.x;
      pane+=carBeam*vec3(.0016,.0015,.0013)*dust*(.5+graze);
    #endif
    vec3 tint=mix(vec3(1.),vec3(.90,.97,.95),graze);
    pane+=(sky*tint*optics.y*1.15+glint)/diffuseColor.a;
    outgoingLight=pane*mix(vec3(1.),vec3(.62,.84,.80),band);
`;

// Round 2 drops the boosts that pushed paint and glass toward silver.
// The clearcoat returns to its physical reflectance, the pearl keeps more
// of its warm diffuse body, and the glass reflects a little less.
function swap(source: string, ...pairs: [string, string][]) {
  return pairs.reduce((code, [from, to]) => code.replace(from, to), source);
}
const calmPearl = swap(pearlSurface,
  ["vec3(1.02,1.,.965),vec3(.86,.92,1.04)", "vec3(1.02,1.,.96),vec3(.95,.96,.99)"]);
const calmSetup = swap(coatSetup,
  ["// A slightly stronger coat keeps the horizon legible on white paint.\n", ""],
  ["material.clearcoatF0=vec3(.07);", "material.clearcoatF0=vec3(.04);\n    material.clearcoatF90=.8;"]);
const calmLight = swap(coatLight,
  ["mix(vec3(.74,.82,.96),vec3(1.,1.02,1.05)", "mix(vec3(.86,.88,.94),vec3(1.04,1.02,1.)"],
  ["max(.06,material.clearcoatRoughness)", "max(.1,material.clearcoatRoughness)"],
  ["radiance=carEnv(paintPosition,wide,.45);", "radiance=.8*carEnv(paintPosition,wide,.5);"]);
const calmPane = swap(paneBody,
  ["glint=glint/(1.+glint*.08);", "glint=glint/(1.+glint*.25);"],
  ["pane+=(sky*tint*optics.y*1.15+glint)/diffuseColor.a;",
    "vec3 mirror=carEnv(pos,ray,.08);\n    pane+=(mirror*tint*optics.y*.8+glint)/diffuseColor.a;"]);

function glazing(body = paneBody) {
  const start = windowsB5.indexOf("#else"), end = windowsB5.indexOf("#endif\n  // The ceramic");
  return windowsB5.slice(0, start) + "#else" + body + "  " + windowsB5.slice(end);
}

const solarGlass = /* glsl */ `
  if (gl_FrontFacing) {
    ${coachwork}
    float f=.05+.95*pow(1.-clamp(dot(n,eye),0.,1.),5.);
    diffuseColor.a=.93+.07*f;
    outgoingLight=vec3(.004,.0045,.005)*(1.-.8*dusk)+sky*f*1.2;
  } else outgoingLight = vec3(.004, .006, .008) * (1. - .8 * dusk);
`;

const fritGlass = coachwork + /* glsl */ `
  float f=.04+.96*pow(1.-clamp(abs(dot(n,eye)),0.,1.),5.);
  outgoingLight=vec3(.004,.0045,.005)*(1.-.7*dusk)+sky*f;
  float lamp=smoothstep(1.607,1.64,pos.x)*(1.-smoothstep(.06,.066,abs(pos.z)));
  outgoingLight+=brake*lamp*smoothstep(1.,1.006,pos.y)*vec3(1.76,.011,.002);
`;

// Used rubber sits near 4% reflectance. The tread carries road dust and
// the sidewall keeps a satin sheen.
function rubber(): Treatment {
  return {
    surface: /* glsl */ `
      vec3 tire=${wheelPoint};
      float radius=length(tire.xy);
      float width=abs(tire.z);
      float exposed=smoothstep(.224,.252,radius);
      float tread=1.-smoothstep(.077,.104,width);
      vec2 uv=tire.xy+tire.z*vec2(.73,-.51);
      float footprint=length(fwidth(uv));
      float dust=(surfaceVariation(uv*38.)-.5)*(1.-smoothstep(.01,.03,footprint));
      float fine=(surfaceVariation(uv*170.)-.5)*(1.-smoothstep(.003,.009,footprint));
      float grain=(gritValue(floor(uv*1280.))-.5)*(1.-smoothstep(.0005,.002,footprint));
      float baked=diffuseColor.r/max(diffuse.r,.001);
      vec3 wall=vec3(.028,.028,.029);
      vec3 crown=vec3(.052,.049,.045);
      vec3 albedo=mix(wall,crown,tread)*mix(.6,1.15,baked)*(1.+.25*dust+.18*fine+.3*grain);
      diffuseColor.rgb=mix(diffuseColor.rgb,albedo,exposed);
      roughnessFactor=mix(roughnessFactor,mix(.62,.88,tread)+.1*dust,exposed);
            #ifdef ROAD_PROBE
        float soak=carGround.w*exposed;
        diffuseColor.rgb*=1.-.35*soak;
        roughnessFactor=mix(roughnessFactor,.32,soak*.8);
      #endif
    `,
    light: /* glsl */ `
      vec3 at=${carPoint};
      vec3 tire=${wheelPoint};
      // The arch and the chassis screen the upper and inner rubber.
      float arch=smoothstep(.30,.62,at.y);
      float inboard=smoothstep(.03,.11,-tire.z);
      float open=(1.-.55*arch)*(1.-.7*inboard);
      irradiance*=open;
      radiance*=open;
    `,
    effect: /* glsl */ `
      vec3 tire=${wheelPoint};
      float radius=length(tire.xy);
      float width=abs(tire.z);
      float gap=min(abs(width-.02),abs(width-.056));
      float pixel=max(.0001,fwidth(width));
      float groove=(1.-smoothstep(.001,.0035+.5*pixel,gap))*min(1.,.003/pixel);
      float phase=atan(tire.y,tire.x)*(68./6.2831853)+sign(tire.z)*.22;
      float cut=abs(fract(phase+width*(14.+width*61.))-.5);
      float pitch=max(.001,length(fwidth(tire.xy))/.029);
      float rib=smoothstep(.023,.027,width)*(1.-smoothstep(.047,.055,width));
      float sipe=rib*(1.-smoothstep(.018,.048+pitch*.5,cut))*(1.-smoothstep(.08,.33,pitch));
      vec3 at=${carPoint};
      float contact=mix(.25,1.,smoothstep(-.005,.07,at.y));
      outgoingLight*=mix(1.,(1.-.4*groove)*(1.-.4*sipe)*contact,smoothstep(.224,.252,radius));
    `,
  };
}

// Weathered polypropylene trim. The earlier finish crushed every
// highlight; keep a soft, broad response to sun and sky.
function trim(legacy: string): Treatment {
  const tail = legacy.slice(legacy.indexOf("// Dirt accumulates"));
  return {
    surface: /* glsl */ `
      diffuseColor.rgb*=7.;
      roughnessFactor=.56;
      metalnessFactor=0.;
    `,
    light: /* glsl */ `
      vec3 at=${carPoint};
      vec3 n=normal*mat3(carView);
      float open=mix(.45,1.,smoothstep(-.9,.4,n.y))*mix(.6,1.,smoothstep(.12,.4,at.y));
      irradiance*=open;
      radiance=carEnv(at,reflect(-geometryViewDir,geometryNormal)*mat3(carView),.5)*open;
    `,
    effect: /* glsl */ `
      vec3 trimPoint=${carPoint};
      float glare=dot(outgoingLight,vec3(.2126,.7152,.0722));
      outgoingLight/=1.+2.2*glare;
      ${tail}`,
  };
}

function metal(name: string, legacy: string): Treatment {
  const wheel = /Avus|Rim barrel|Diamond turned|Centre cap|alloy/.test(name);
  const chrome = name === "Chrome" || name === "Chrome.001";
  let effect = `vec3 pos=${carPoint};\nvec3 ray=reflect(-normalize(vViewPosition),normal)*mat3(carView);\n`;
  if (wheel) effect += `
    float depth=smoothstep(.70,.86,abs(pos.z));
    outgoingLight*=mix(.35,1.,depth)*(1.-.3*smoothstep(.38,.56,pos.y));`;
  if (chrome) effect += `
    float bezel=(1.-smoothstep(-2.055,-1.975,pos.x))*(1.-smoothstep(.373,.391,abs(pos.z)));
    outgoingLight*=1.25*(1.-bezel*.35*(1.-smoothstep(-.4,.2,ray.y)));
    outgoingLight*=mix(.7,1.,smoothstep(-.6,.1,ray.y));`;
  if (name === "Chrome.002") effect += legacy.slice(legacy.indexOf("if (pos.x < -2.26"));
  return {
    surface: wheel ? `
      // A light film of brake dust dulls the inner barrel.
      float film=1.-smoothstep(.74,.85,abs(${carPoint}.z));
      roughnessFactor+=.15*film;
      diffuseColor.rgb*=mix(vec3(1.),vec3(.8,.72,.64),film);` : "",
    light: `
      vec3 at=${carPoint};
      vec3 r=normalize(mix(reflect(-geometryViewDir,geometryNormal),geometryNormal,pow(material.roughness,4.)))*mat3(carView);
      radiance=carEnv(at,r,material.roughness);
      ${wheel ? "radiance=1.3*mix(radiance,vec3(dot(radiance,vec3(.2126,.7152,.0722))),.6);" : ""}
      #ifdef ROAD_PROBE
        irradiance*=skyVisibility(normal*mat3(viewMatrix));
      #endif`,
    effect,
  };
}

const grilleSurround = coachwork + `
  float bezel=(1.-step(-2.10,pos.x))*(1.-step(.36,abs(pos.z)));
  float brow=smoothstep(.665,.70,pos.y);
  outgoingLight*=mix(1.,(.25+.75*smoothstep(-.1,.35,ray.y))*(1.-.5*brow),bezel);`;

export function realism(probe?: Env) {
  const env = probe?.fragment.includes("CAR_ENV") ? probe : undefined;
  if (!env) return undefined;
  const calm = env.fragment.includes("CAR_FINISH");
  const surfaces = new Map<string, string>(), lights = new Map<string, string>();

  function treat(material: THREE.MeshStandardMaterial, legacy: string): Treatment | undefined {
    const name = material.name;
    if (calm) {
      const lamp = tailLamp(name, legacy);
      if (lamp) return lamp;
    }
    if (name === "B5 window") {
      material.roughness = .05;
      material.metalness = 0;
      return { effect: glazing(calm ? calmPane : paneBody) };
    }
    if (name === "A4 solar glass") return { effect: calm ? swap(solarGlass, ["sky*f*1.2", "sky*f*.8"]) : solarGlass };
    if (name === "B5 black_glass") return { effect: calm ? swap(fritGlass, ["+sky*f;", "+sky*f*.85;"]) : fritGlass };
    if (name === "Tire sidewalls" || name === "Tire tread") return rubber();
    if (/^(Scan returns|Rocker rubber|A4 lower door rubber|Sill stone guard)$/.test(name)) return trim(legacy);
    if (name === "B5 chrome") return { ...metal(name, legacy), effect: grilleSurround };
    if (/Rim barrel|Avus|Centre cap|Diamond turned|Chrome|alloy|stainless/.test(name) && !/steering/.test(name)) {
      if (/alloy/.test(name)) { material.metalness = .85; material.roughness = .24; }
      return metal(name, legacy);
    }
    if (name === "B5 metal" || name === "Rolled exhaust steel" || name === "Polished lock bezel")
      return { light: metal(name, "").light };
    return undefined;
  }

  return {
    env,
    key: "/car-env",
    mica: calm ? calmPearl : pearlSurface,
    lacquer: coatSurface,
    finish(material: THREE.MeshStandardMaterial, legacy: string) {
      if (isEnamel(material.name) && material instanceof THREE.MeshPhysicalMaterial) {
        if (calm) {
          material.color.setRGB(.81, .775, .69);
          material.metalness = .1;
          material.roughness = .4;
          material.clearcoatRoughness = .07;
        } else {
          material.color.setRGB(.70, .68, .625);
          material.metalness = .22;
          material.roughness = .38;
          material.clearcoatRoughness = .05;
        }
        return legacy;
      }
      const t = treat(material, legacy);
      if (!t) return legacy;
      const effect = t.effect ?? legacy;
      if (t.surface) surfaces.set(effect, t.surface);
      if (t.light) lights.set(effect, t.light);
      return effect;
    },
    compile(shader: THREE.WebGLProgramParametersWithUniforms, material: THREE.Material, effects: string[], shared: boolean) {
      Object.assign(shader.uniforms, env.uniforms);
      let source = shader.fragmentShader;
      if (isEnamel(material.name) && material instanceof THREE.MeshPhysicalMaterial) {
        source = source
          .replace("#include <lights_physical_fragment>", "#include <lights_physical_fragment>\n" + (calm ? calmSetup : coatSetup))
          .replace("#include <lights_fragment_maps>", calm ? calmLight : coatLight);
      }
      const gather = (table: Map<string, string>) => effects.map((code, i) => {
        const body = table.get(code);
        return !body ? "" : shared ? `if (finishId == ${i}) {\n${body}\n}` : `{\n${body}\n}`;
      }).join("\n");
      const surface = gather(surfaces), light = gather(lights);
      if (surface.trim()) source = source.replace("#include <lights_physical_fragment>",
        surface + "\n#include <lights_physical_fragment>");
      if (light.trim()) source = source.replace("#include <lights_fragment_maps>",
        "#include <lights_fragment_maps>\n#if defined( USE_ENVMAP ) && defined( RE_IndirectSpecular )\n" + light + "\n#endif\n");
      shader.fragmentShader = source;
    },
  };
}
