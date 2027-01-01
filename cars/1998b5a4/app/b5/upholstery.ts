import * as THREE from "three";
import { joints, lacing, thread } from "./steering-rim";
import { steeringBadge } from "./steering-badge";

type Trim = THREE.MeshStandardMaterial & { upholstery?: THREE.Texture };

// Like the maps in the GLB, keep the texture on the material. Both renderers
// clone and dispose texture fields together, including this shared swatch.
export async function loadUpholstery(response: Response) {
  if (!response.ok) throw new Error("Could not load B5 upholstery");
  const image = new Image();
  const uri = URL.createObjectURL(await response.blob());
  try {
    image.src = uri;
    await image.decode();
  } finally {
    URL.revokeObjectURL(uri);
  }
  const texture = new THREE.Texture(image);
  texture.name = "B5 grain and pile";
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.anisotropy = 4;
  texture.needsUpdate = true;
  return texture;
}

export function bindUpholstery(model: THREE.Group, texture: THREE.Texture) {
  model.traverse((part) => {
    if (!(part instanceof THREE.Mesh)) return;
    const material: Trim = part.material;
    if (surfaces.has(material.name)) material.upholstery = texture;
  });
}

// The seat bolsters, inserts and wheel have no UV seams. Blend three
// quarter-metre projections, fixed to the trim even as the rim turns.
const projected = (repeat: string) => `
  vec3 p = leatherPoint*(${repeat});
  vec3 w = hideNormal*hideNormal;
  w *= w;
  w /= max(dot(w,vec3(1.)), .0001);
  vec3 grain = w.x*texture2D(upholstery,p.yz).rgb
             + w.y*texture2D(upholstery,p.zx).rgb
             + w.z*texture2D(upholstery,p.xy).rgb;
  float pores = dot(grain,vec3(.299,.587,.114));
  float crease = grain.r-pores;
  float relief = pores-.5;
`;

// Cross the stretched fibres with the finer grain of a second cut
// from the same hide. Both projections stay registered across the lace.
const crossGrain = `
  vec3 crossCut = w.x*texture2D(upholstery,vec2(-p.z,p.y)*1.23).rgb
                + w.y*texture2D(upholstery,vec2(-p.x,p.z)*1.23).rgb
                + w.z*texture2D(upholstery,vec2(-p.y,p.x)*1.23).rgb;
  float crossPore = dot(crossCut,vec3(.299,.587,.114));
  relief = mix(relief,crossPore-.5,.46);
  crease = mix(crease,crossCut.r-crossPore,.46);
`;

const leather = projected("steeringRim ? 8. : 4.") + `
  float height;
  if (steeringRim) {
    // The B5 sport wheel has a fine, even satin grain, with slightly
    // deeper creases where the wrap gathers at the spokes.
    vec3 d = leatherPoint - vec3(-.5073,.7814,.3513);
    float up = dot(d.xy,vec2(-.29436,.95569));
    float radius = length(vec2(up,d.z));
    float rim = smoothstep(.125,.17,radius);
    // The bottom wrap ends on the two modelled joins at five and seven.
    ${joints}
    ${crossGrain}
    height = .000060*relief + (.000092-.000042*rim)*crease - .00014*seam;
    diffuseColor.rgb *= 1.+.31*relief+.18*crease-.43*seam;
    roughnessFactor += .045*(1.-rim)-.085*relief-.045*crease;
  } else {
    height = .000055*relief + .00021*crease;
    diffuseColor.rgb *= 1. + .045*relief + .085*crease;
    // The original ecru seats have a very smooth top coat. Stretch
    // a filtered copy of the scan across the sewn rolls for the
    // shallow folds which interrupt the long satin highlights.
    vec2 across = vec2(p.y+.37*p.x,p.z-.67*p.x);
    vec3 roll = texture2D(upholstery,across*vec2(.57,.21),2.8).rgb;
    float fold = roll.r-dot(roll,vec3(.299,.587,.114));
    height += .00044*fold;
    diffuseColor.rgb *= 1.+.055*fold;
    // Two pairs of window rockers flank the narrower lock switch.
    // Follow the slope of the ivory armrest along the driver's door.
    if (leatherPoint.z>.69 && leatherPoint.y>.60 && leatherPoint.y<.66) {
      float dx = leatherPoint.x+.293;
      float dz = leatherPoint.z-.725-.109*dx;
      vec2 rocker = vec2(abs(abs(dx)-.032)-.020,abs(dz)-.0195);
      vec2 lock = abs(vec2(dx,dz))-vec2(.0055,.0145);
      float rim = min(max(rocker.x,rocker.y),max(lock.x,lock.y));
      diffuseColor.rgb *= .54+.46*smoothstep(-.002,.005,rim);
    }
    roughnessFactor -= .112+.038*relief+.09*crease+.075*fold;
    #ifdef USE_COLOR_ALPHA
      // A little interreflection from the opposite ivory panel
      // softens the baked creases without erasing the stitching.
      diffuseColor.rgb *= 1.+.22*(1.-vColor.r);
    #endif
  }
`;

const horn = projected("innerWrap ? 8. : 5.3") + `
  ${crossGrain}
  // The centre pad retains a deeper grain than the polished grip.
  float height = innerWrap ? .000060*relief + .000050*crease
                           : .000108*relief + .00012*crease;
  diffuseColor.rgb *= 1.+.31*relief+.18*crease;
  roughnessFactor -= .085*relief+.045*crease;
  ${thread}
`;

// Maritime Blue (1VE). The B5 dash has a slush-moulded PVC skin over
// foam. Keep the original mould grain and let a shallow, finer texture
// break up the broad reflection over the instrument hood.
const vinyl = `
  vec3 grain = texture2D(upholstery,vNormalMapUv*.49).rgb;
  float pebble = dot(grain,vec3(.299,.587,.114));
  float pore = pebble-.5;
  float emboss = grain.r-pebble;
  float height = .00012*pore + .00018*emboss;
  diffuseColor.rgb *= vec3(1.07,1.33,1.05)*(1.+.15*pore+.12*emboss);
  roughnessFactor += .147-.11*pore-.095*emboss;
`;

// The 31 cm fleece follows the tunnel and door pockets. Keep the broad
// lay, but lower its contrast beneath a dense, short cut pile.
const carpet = `
  vec3 nap = texture2D(upholstery, vMapUv*vec2(3.65,3.19)).rgb;
  float pile = nap.b-dot(nap,vec3(.299,.587,.114));
  float height = .0017*pile;
  normal = normalize(mix(nonPerturbedNormal,normal,.54));
  float grazing = 1.-abs(dot(nonPerturbedNormal,normalize(vViewPosition)));
  #ifdef USE_COLOR_ALPHA
    // The floor's grayscale dye mask averages .58 in linear light.
    diffuseColor.rgb = mix(diffuseColor.rgb,.58*diffuse*vColor.rgb,.62);
  #endif
  diffuseColor.rgb *= vec3(1.08,1.17,.97)*(1.+1.58*pile+.29*grazing*grazing);
  roughnessFactor = clamp(roughnessFactor-.17*pile-.06*grazing,.8,1.);
`;

// Resolve the screen derivatives of the filtered height in metres. The
// same slope works on unwrapped and projected patches without tangents.
const relief = `
  vec3 dx=dFdx(-vViewPosition), dy=dFdy(-vViewPosition);
  vec3 a=cross(dy,normal), b=cross(normal,dx);
  float det=dot(dx,a);
  vec3 ridge=dFdx(height)*a+dFdy(height)*b;
  normal=normalize(normal-sign(det)*ridge/max(abs(det),1.e-10));
`;

// The GLB groups the pedal faces with all the bright steel hardware.
// Project along the arc of each original shoe pad, in millimetres.
const pedals = `
  bool throttle = position.z < .26;
  bool clutch = position.z > .40;
  vec3 start = throttle ? vec3(-893.,361.,206.5)
                       : clutch ? vec3(-848.,367.,461.5) : vec3(-813.,388.,333.5);
  vec3 local = position*1000.-start;
  vec2 incline = throttle ? vec2(-.27,.963) : vec2(-.616,.788);
  float along = dot(local.xy,incline);
  float back = dot(local.xy,vec2(incline.y,-incline.x));
  float span = throttle ? 23.5 : 30.;
  bool pad = abs(local.z) < span+1. && along > -1. && along < 91. && back > -2.;
  grip = vec3(local.z,along,pad ? span : 0.);
  // The wheel insert shares this metal. Keep its existing silver
  // bezel and register the enamel in the tilted face before steering.
  vec3 plaque = position*1000.-vec3(-457.,642.5,365.8);
  if (abs(plaque.x)<6. && abs(plaque.y-6.)<9. && abs(plaque.z+12.)<17.) {
    grip = vec3(-plaque.z-.293*plaque.y,1.106*plaque.y,-1.);
  }
`;

const rubber = `
  // Stop the shallow ribs inside the moulded lip. Filter their edges
  // before the full tread pitch falls below two pixels.
  float side = abs(grip.x);
  float edge = min(grip.z-side,min(grip.y,88.-grip.y));
  float band = (grip.y+.19*side)/7.5;
  float footprint = fwidth(band);
  float tread = smoothstep(2.6,4.1,edge)*(1.-smoothstep(.14,.55,footprint));
  float groove = tread*(1.-smoothstep(.065,.19+.28*footprint,abs(fract(band)-.5)));
  float height = -.00075*groove;
  if (grip.z > 22.) {
    diffuseColor.rgb *= vec3(.066,.069,.073)*(1.-.47*groove);
    metalnessFactor = 0.;
    roughnessFactor = .61+.19*groove;
  } else if (grip.z < 0.) {
    ${steeringBadge}
  }
`;

const spokeShadow = `
  // Shadow under the airbag lip. The two side joints follow the
  // flare of the moulding, and the centre joint curves at its ends.
  vec3 delta = (leatherPoint - vec3(-.5073,.7814,.3513))*1000.;
  float y = dot(delta.xy,vec2(-.29436,.95569));
  float z = abs(delta.z);
  float bottom = abs(y+122.-.0011*z*z)+max(0.,z-31.);
  float joint = abs(z-131.+.010*(y+4.)*(y+4.))+max(0.,abs(y-7.)-25.);
  outgoingLight *= .18+.82*smoothstep(.4,3.3,min(joint,bottom));
`;

const treatments = { leather, horn, vinyl, carpet, rubber };
const surfaces = new Map<string, keyof typeof treatments>([
  ["B5 leather", "leather"], ["B5 bump_leather", "leather"],
  ["B5 wheel shroud", "horn"], ["B5 bump_stitching", "horn"],
  ["B5 bump_plastic", "vinyl"], ["B5 mottled", "carpet"],
]);

export function upholsteryFinish(material: Trim) {
  const texture = material.upholstery;
  const id = material.name === "B5 metal" ? "rubber" : texture && surfaces.get(material.name);
  if (!id) return;
  if (material.name === "B5 bump_leather" || material.name === "B5 bump_stitching") {
    material.color.setHex(0x292828);
    material.roughness = .305;
    material.metalness = 0;
  } else if (material.name === "B5 wheel shroud") {
    material.color.setHex(0x323131);
    material.roughness = .405;
  }
  const triplanar = id === "leather" || id === "horn";
  const finish = material.onBeforeCompile;
  const key = material.customProgramCacheKey();
  material.customProgramCacheKey = () => key + "/" + id;
  material.onBeforeCompile = (shader, renderer) => {
    finish(shader, renderer);
    if (texture) shader.uniforms.upholstery = { value: texture };
    if (id === "leather") shader.uniforms.steeringRim = { value: material.name === "B5 bump_leather" };
    if (id === "horn") shader.uniforms.innerWrap = { value: material.name === "B5 bump_stitching" };
    const varyings = (id === "rubber" ? "varying vec3 grip;\n" : triplanar ? "varying vec3 leatherPoint, hideNormal;\n" : "") +
      (id === "horn" ? "uniform bool innerWrap;\nvarying vec2 stitch;\n" : "");
    if (varyings) shader.vertexShader = varyings + shader.vertexShader.replace(
      "#include <begin_vertex>",
      "#include <begin_vertex>\n" + (id === "rubber" ? pedals : "leatherPoint = position; hideNormal = normal;") +
        (id === "horn" ? lacing : ""),
    );
    shader.fragmentShader = varyings + (texture ? "uniform sampler2D upholstery;\n" : "") +
      (id === "leather" ? "uniform bool steeringRim;\n" : "") +
      shader.fragmentShader.replace(
        "#include <normal_fragment_maps>",
        "#include <normal_fragment_maps>\n{\n" + treatments[id] + relief + "}\n",
      );
    if (material.name === "B5 bump_leather") shader.fragmentShader = shader.fragmentShader.replace(
      "#include <opaque_fragment>", "{\n" + spokeShadow + "}\n#include <opaque_fragment>",
    );
  };
}
