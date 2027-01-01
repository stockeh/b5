import type * as THREE from "three";

export const castingNoise = `
  float gritValue(vec2 p) {
    vec3 q = fract(p.xyx * vec3(.1031, .1030, .0973));
    q += dot(q, q.yzx + 33.33);
    return fract((q.x + q.y) * q.z);
  }
  float surfaceVariation(vec2 p) {
    vec2 cell = floor(p), t = fract(p);
    t = t*t*(3.-2.*t);
    return mix(
      mix(gritValue(cell), gritValue(cell+vec2(1.,0.)), t.x),
      mix(gritValue(cell+vec2(0.,1.)), gritValue(cell+vec2(1.)), t.x),
      t.y);
  }
`;

// The rolling parts are rigid, in metres about the hub. Remove the
// translation in view space to keep millimetre detail on long drives.
// This also keeps the pad sweep concentric through steer and suspension travel.
const wheelPoint = "((-vViewPosition-modelViewMatrix[3].xyz)*mat3(modelViewMatrix))";

// The turntable has a dark floor and a ring light. Keep its soft fill
// separate from the outdoor exposure and moving shadows.
const studioRubber = `
  float grazing=1.-abs(dot(normal,normalize(vViewPosition)));
  float light=1.-.94*dusk;
  float contact=smoothstep(.008,.085,carEye.y-(vViewPosition*mat3(carView)).y);
  vec3 rubber=outgoingLight-.2*reflectedLight.directSpecular;
  rubber+=light*contact*(vec3(.008,.0077,.0074)*(.79+1.15*tread)
                         +.019*grazing*grazing+.022*relief*max(0.,top));
`;

const roadRubber = `
  // Modulate the actual diffuse bounce so the dust and raised lettering
  // fall into shadow at the contact patch and inside the wheel arch.
  vec3 rubber=outgoingLight-.45*reflectedLight.directSpecular;
  rubber+=reflectedLight.indirectDiffuse*(.45+.95*tread+.6*relief*max(0.,top));
  // Each hub has local +Z pointing out. The inner shoulder faces the
  // chassis, which blocks most of the sky in the environment map.
  float inboard=smoothstep(.044,.108,-tire.z);
  rubber-=.78*inboard*reflectedLight.indirectSpecular;
`;

export const tireFinish = (showroom: boolean) => `
  vec3 tire=${wheelPoint};
  float radius=length(tire.xy);
  float width=abs(tire.z);
  float tread=1.-smoothstep(.077,.104,width);
  // The four moulded channels already have sloped walls and a recessed
  // floor. Only add cavity shading inside them. Fade as the floor narrows
  // to one pixel instead of widening the dark line across the tread.
  float gap=min(abs(width-.02),abs(width-.056));
  float pixel=max(.0001,fwidth(width));
  float groove=(1.-smoothstep(.001,.0035+.5*pixel,gap))*min(1.,.003/pixel);
  // Stagger the small cuts across the outer ribs. The grooves and
  // shoulder notches themselves are geometry on both wheel sizes.
  float phase=atan(tire.y,tire.x)*(68./6.2831853)+sign(tire.z)*.22;
  float cut=abs(fract(phase+width*(14.+width*61.))-.5);
  float pitch=max(.001,length(fwidth(tire.xy))/.029);
  float rib=smoothstep(.023,.027,width)*(1.-smoothstep(.047,.055,width));
  float sipe=rib*(1.-smoothstep(.018,.048+pitch*.5,cut))*(1.-smoothstep(.08,.33,pitch));

  // A scrubbed, dusty crown meets smoother rubber at the shoulder.
  vec2 uv=tire.xy+tire.z*vec2(.73,-.51);
  float footprint=length(fwidth(uv));
  float dust=(surfaceVariation(uv*156.)-.5)*(1.-smoothstep(.003,.009,footprint));
  float grain=(gritValue(floor(uv*1280.))-.5)*(1.-smoothstep(.0005,.002,footprint));
  float wear=1.+(.10+.11*tread)*dust+.24*grain;
  // Keep the moulded ribs and lettering legible by catching light
  // on their upper edges. Suspension boots share this material.
  float exposed=smoothstep(.224,.252,radius);
  vec3 n=normal*mat3(modelViewMatrix);
  float relief=smoothstep(.105,.11,width)*smoothstep(.17,.55,length(n.xy));
  float top=(normal*mat3(carView)).y;
  ${showroom ? studioRubber : roadRubber}
  rubber*=wear*(1.-.31*groove)*(1.-.36*sipe);
  outgoingLight=mix(outgoingLight,rubber,exposed);
`;

const machined = `
  vec2 p = ${wheelPoint}.xy;
  float r = length(p);
  float footprint = max(length(fwidth(p)), .000001);
  float wear = surfaceVariation(41.*p) * .65 + surfaceVariation(109.*p) * .35;
  float fine = (surfaceVariation(870.*p)-.5) * (1.-smoothstep(.0005,.0025,footprint));
`;

const sweep = `
  // Microscopic score lines fade to the average finish at grazing angles.
  float grooves = (surfaceVariation(vec2(r*2240.,3.))-.5)
                 *(1.-smoothstep(.0002,.00091,fwidth(r)));
  float bands = (surfaceVariation(vec2(r*407.,1.))-.5)
               *(1.-smoothstep(.001,.004,fwidth(r)));
  float x = carEye.x - (vViewPosition*mat3(carView)).x;
  float edge = smoothstep(x<0. ? .137 : .117, x<0. ? .143 : .123, r)
             + 1.-smoothstep(.081,.086,r);
  float oxide = smoothstep(.37,.88,wear)*edge;
  diffuseColor.rgb *= mix(vec3(1.), vec3(.59,.37,.23), oxide);
  diffuseColor.rgb *= .96+.31*grooves+.17*bands+.08*fine+.08*(wear-.5);
  roughnessFactor = clamp(.385+.12*bands+.12*grooves+.065*fine+.16*oxide,.27,.68);
`;

const iron = `
  float oxidation = smoothstep(.13,.88,wear+.31*fine);
  diffuseColor.rgb *= mix(vec3(.63,.46,.36), vec3(1.11,1.04,.97), oxidation);
  roughnessFactor = clamp(roughnessFactor + .19*(1.-oxidation)+.17*fine,.31,.86);
`;

const cast = `
  diffuseColor.rgb *= .75+.41*wear+.24*fine;
  roughnessFactor = clamp(roughnessFactor+.19*fine+.14*(wear-.5),.3,.83);
`;

export function machinedFinish(material: THREE.MeshStandardMaterial) {
  const rotor = material.name === "Rotor friction faces";
  const patina = /^(Hub iron|Hub patina|Hub mounting face)$/.test(
    material.name,
  );
  if (!rotor && !patina && material.name !== "Caliper casting") return;
  const treatment = rotor ? sweep : patina ? iron : cast;
  const finish = material.onBeforeCompile;
  const key = material.customProgramCacheKey();
  material.customProgramCacheKey = () => key + treatment;
  material.onBeforeCompile = (shader, renderer) => {
    finish(shader, renderer);
    shader.fragmentShader = shader.fragmentShader
      .replace("void main() {", castingNoise + "\nvoid main() {")
      .replace(
        "#include <roughnessmap_fragment>",
        "#include <roughnessmap_fragment>\n{\n" + machined + treatment + "\n}",
      );
  };
}
