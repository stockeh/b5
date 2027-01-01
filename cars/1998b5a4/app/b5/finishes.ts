import { coachwork, optics, paintFinish, intake } from "./coachwork";
import { steeringLight } from "./steering";
import { scriptShadows } from "./badges";
import { castingNoise, tireFinish } from "./machining";
import { isEnamel, pearl, mica, lacquer, roadPaint } from "./pearl";
import { refinish } from "./scan";
import { glazingFinish, paneOptics, sealFinish } from "./glazing";
import * as THREE from "three";
import { realism } from "./realism";
import { carRealism } from "./realism-switch";

// The bumper aprons, lower door strips and rolled sills are the same
// moulded plastic. Keep their mesh names for deformation and part swaps.
const lowerTrim = new Set(["Scan returns", "Rocker rubber", "A4 lower door rubber", "Sill stone guard"]);

// Optical masks are measured in B5 coordinates. The body frame follows
// the car on the road and the turntable in the showroom.
export function bodywork(bodyFrame: THREE.Matrix4, showroom = false, probe?: {
  uniforms: Record<string, THREE.IUniform>;
  fragment: string;
}) {
  const revised = carRealism() ? realism(probe) : undefined;
  const brake = { value: 0 };
  const reverse = { value: 0 };
  const streetLight = { value: 0 };
  const rearSun = { value: 0 };
  const ignition = { value: 1 };
  const telltales = { value: 0 };
  const warm = { value: 0 },
    dusk = { value: 0 },
    vented = { value: 0 },
    overcast = { value: 0 },
    inspection = { value: 0 };
  const runningLights = { value: 0 };
  const lensSun = { value: showroom ? 0 : 1 };
  const glazing = `
    uniform mat4 bodyFrame, modelViewMatrix;
    vec3 facade(vec3 p, vec3 ray) { return vec3(0.); }
  `;
  const skyReflection = `
    vec3 windows(vec3 p, vec3 ray) {
      #ifdef ENVMAP_TYPE_PMREM
        vec3 radiance=textureLod(envMap,envMapRotation*mat3(bodyFrame)*ray,roughnessToMip(.093)).rgb;
        return radiance/(1.+radiance*.077);
      #else
        return vec3(.12);
      #endif
    }
  `;
  // The road and showroom both select compatible finishes with one uniform
  // so each lamp or trim piece needn't compile a separate PBR shader.
  const groups = new Map<string, string[]>();
  // The drive splits a shared finish across several distinct GPU programs
  // (wheels, crushed panels, glass decals, upholstery). Once those wrappers
  // are in place, compile only the treatments reachable in each program.
  // Keep the original IDs, including empty slots, across cloned materials.
  const slots = new Map<string, Set<number>>();
  const active = new Map<string, Set<number>>();
  const variant = (key: string, alpha: boolean, double: boolean) =>
    [key, alpha, double].join("|");
  function indexFinishes(model: THREE.Object3D) {
    model.traverse(part => {
      if (!(part instanceof THREE.Mesh)) return;
      const m = part.material as THREE.MeshStandardMaterial;
      if (Array.isArray(m) || m.transparent || m.normalMap) return;
      const key = m.customProgramCacheKey();
      if (!key.startsWith("finish/")) return;
      const id = variant(key, m.vertexColors && part.geometry.attributes.color?.itemSize === 4,
        m.side === THREE.DoubleSide);
      const used = active.get(id) ?? new Set<number>();
      for (const slot of slots.get(m.name) ?? []) used.add(slot);
      active.set(id, used);
    });
  }
  function finish(material: THREE.MeshStandardMaterial) {
    const name = material.name;
    const cladding = lowerTrim.has(name);
    let effect = optics(name);
    const enamel = isEnamel(name);
    const reflection = revised ? revised.env : enamel || name === "B5 window" ? probe : undefined;
    if (enamel && material instanceof THREE.MeshPhysicalMaterial) {
      pearl(material);
      const studioPaint = coachwork + `
        outgoingLight *= mix(.52,1.,smoothstep(.14,.62,pos.y));
        outgoingLight *= mix(.065,1.,smoothstep(.155,.225,pos.y));
        // Recess above the lamps when the hood is raised.
        outgoingLight *= 1.-.74*vented*(1.-smoothstep(.63,.8,pos.y))*
          (1.-smoothstep(-1.9,-1.6,pos.x))*(1.-smoothstep(.57,.72,abs(pos.z)));
      `;
      // Pulls sit well above the cover's paint cut, so both untextured
      // parts can use the same program, including the lower edge mask.
      effect = (showroom ? studioPaint : paintFinish) + (name === "B5 body" ? scriptShadows : intake);
    }
    if (name === "Quattro scan") {
      if (material instanceof THREE.MeshPhysicalMaterial) pearl(material);
      if (material.transparent) material.depthWrite = true;
      if (material.map) material.map.anisotropy = 4;
      effect = refinish;
    } else if (name === "Fitted glass") {
      material.depthWrite = true;
      effect = glazingFinish;
    } else if (cladding) {
      // Match the black swatch under the B-pillar UVs in B5 matte_colors.
      material.color.setHex(0x0e0e0e);
      material.metalness = 0.03;
      material.roughness = 0.47;
      effect = `
        vec3 trimPoint = carEye - (vec4(vViewPosition,0.)*carView).xyz;
        vec3 trimNormal = (vec4(normal,0.)*carView).xyz;
        // Tame direct glare. The studio needs a little more bounce to
        // separate the rolled edge from the dark turntable.
        float exposed = smoothstep(-.98,.58,trimNormal.y);
        float glare = dot(outgoingLight,vec3(.2126,.7152,.0722));
        outgoingLight *= (.6+.2*exposed)/(1.+9.*glare);
        outgoingLight += ${showroom ? ".006" : ".004"}*(1.+exposed)*(1.-dusk);
        // Dirt accumulates where the splash shield turns under the lip.
        float depth=abs(trimPoint.z);
        vec2 hub=trimPoint.xy-vec2(trimPoint.x<0.?-1.35:1.26,.315);
        float inside=(1.-smoothstep(.35,.39,abs(hub.x)))*(1.-smoothstep(.61,.82,depth));
        vec2 uv=hub+trimPoint.z*vec2(.52,.73);
        float dirt=.48*surfaceVariation(uv*19.)+.26*surfaceVariation(uv*77.)+.26*surfaceVariation(uv*358.);
        float wet=smoothstep(.39,.74,dirt)*(1.-smoothstep(.12,.34,hub.y));
        outgoingLight*=mix(vec3(1.),vec3(.43,.39,.35)+vec3(.63,.57,.52)*wet,inside);
        outgoingLight+=inside*.011*vec3(1.,.87,.74)*wet;
        // The tire and the rolled lip occlude the inner tub below the belt.
        outgoingLight*=1.-.65*inside*(1.-.62*inspection);
        // Keep the back of the recessed chin vent in shadow.
        float duct=(1.-smoothstep(-2.03,-1.99,trimPoint.x))*(1.-smoothstep(.602,.639,depth));
        outgoingLight*=1.-.82*duct*(1.-smoothstep(.009,.014,abs(trimPoint.y-.251)));
      `;
    } else if (name === "Shut line") {
      effect = "outgoingLight = vec3(.042,.038,.036) * (1.-.38*dusk);";
    } else if (name === "Glazing seal") {
      effect = sealFinish;
    } else if (
      name === "Pearl white" &&
      material instanceof THREE.MeshPhysicalMaterial
    ) {
      pearl(material);
      effect = `
        vec3 point = carEye - (vec4(vViewPosition,0.)*carView).xyz;
        outgoingLight *= mix(.7,1.,smoothstep(.15,.68,point.y));
      `;
    } else if (name === "Tire sidewalls" || name === "Tire tread") {
      material.metalness = 0;
      material.roughness = name === "Tire tread" ? .76 : .51;
      effect = tireFinish(showroom);
    } else if (name === "B5 black") {
      effect = `
        // The arch returns share their finish with the pillar and deck
        // trim. Only the narrow inner lips sit in the tire's shadow.
        vec3 point=carEye-vViewPosition*mat3(carView);
        vec2 hub=point.xy-vec2(point.x<0.?-1.35:1.26,.315);
        float radius=length(hub);
        float liner=(1.-smoothstep(.37,.418,radius))*smoothstep(.37,.48,abs(point.z));
        float depth=1.-smoothstep(.68,.871,abs(point.z));
        float crown=smoothstep(.0,.31,hub.y);
        outgoingLight*=1.-liner*(.43+.17*depth+.17*crown)*(1.-.63*inspection);
      `;
    } else if (
      /Rim barrel|Avus|Centre cap|Diamond turned|Chrome|alloy|stainless/.test(
        name,
      )
    ) {
      effect = `
        vec3 pos = carEye - (vec4(vViewPosition,0.)*carView).xyz;
        vec3 ray = (vec4(reflect(-normalize(vViewPosition),normal),0.)*carView).xyz;
        vec3 skyTint = ${showroom ? "vec3(1.)" : "mix(vec3(.71,.821,1.),vec3(1.09,1.,.87),smoothstep(.05,.35,ray.y))"};
        outgoingLight *= mix(skyTint,vec3(1.),max(warm,dusk));
        outgoingLight *= mix(vec3(1.),vec3(1.19,.86,.62),warm);
        outgoingLight += windows(pos,ray)*.018*smoothstep(.57,.88,metalnessFactor);
        // The inner rim sits in the shadow of the spokes and the wheel well.
        ${/Avus|Rim barrel|Diamond turned|Centre cap/.test(name) ? "outgoingLight *= mix(.16,.79,smoothstep(.77,.855,abs(pos.z)))*(1.-.32*smoothstep(.36,.56,pos.y));" : ""}
        ${showroom ? "outgoingLight *= mix(.44,1.,smoothstep(.005,.12,pos.y));" : ""}
        outgoingLight *= 1.+.25*max(warm,dusk);
        outgoingLight *= mix(vec3(1.),vec3(1.05,.852,.74),dusk);
      `;
    } else if (
      /Caliper|Rotor|Damper|Hub |Spring enamel|A4 strut mount|Zinc plated/.test(name)
    ) {
      effect = /Rotor|Caliper/.test(name)
        ? "outgoingLight *= mix(.31,1.43,inspection);"
        : "outgoingLight *= mix(.138,1.43,inspection);";
    }
    if (name === "B5 gauge_emissive" || name === "B5 gauge_needle") {
      // The daylight cluster has ivory pointers and white print.
      // Keep the atlas's red scale and redline until the backlight takes over.
      if (name === "B5 gauge_needle") material.color.setHex(0xfff5e7);
      effect += `
        float backlight=ignition*mix(.12*runningLights,1.,smoothstep(.02,.66,dusk));
        float marks=smoothstep(.018,.46,max(diffuseColor.r,diffuseColor.g));
        vec3 print=diffuseColor.rgb*vec3(.45,.42,.38)*ignition;
        outgoingLight*=1.-.72*backlight;
        outgoingLight+=mix(print,marks*vec3(1.13,.024,.035),backlight);
      `;
    }
    if (name === "B5 badge") {
      // Let the actual button finish show through the unprinted part
      // of the switch and radio labels. Keep the plaques opaque.
      effect += `
        vec3 label=carEye-vViewPosition*mat3(carView);
        bool consoleKey=abs(label.z)<.12 && label.x>-.66 && label.x<-.57 && label.y>.495 && label.y<.75;
        bool windowKey=label.z>.70 && label.x>-.35 && label.x<-.23 && label.y>.61 && label.y<.65;
        if((consoleKey || windowKey) && diffuseColor.g<.013) discard;
        // Only light the translucent key legends. The logos beside the
        // disc slot and on the cassette door are printed on the fascia.
        if((consoleKey || windowKey) && runningLights>0.){
          bool printed=abs(label.z)<.066 && ((label.y>.671 && label.y<.682 && abs(label.z)>.032)
            || (label.y>.613 && label.y<.625 && label.z<.035));
          if(!printed){
            float light=runningLights*ignition;
            outgoingLight=outgoingLight*(1.-.74*light)+light*vec3(.48,.008,.004)*diffuseColor.g;
          }
        }
        if(label.z<-.19 && label.x<-.65 && label.y>.83){
          if(diffuseColor.g<.008) discard;
          outgoingLight*=vec3(.61,.85,1.4);
        }
      `;
    }
    if (name === "B5 bump_plastic" || name === "B5 vent graphite" ||
        name === "B5 bump_plastic3" || name === "B5 tweeters") {
      // The shadow pass admits the unfiltered sun through the glass.
      // Account for transmission and the low-glare dash finish on that
      // direct lobe only. Keep the blue ambient bounce in the footwell.
      effect += `
        outgoingLight -= .30 * reflectedLight.directDiffuse
                       + .64 * reflectedLight.directSpecular;
      `;
    }
    if (name === "B5 vent graphite" || name === "B5 solid") {
      // The eight blades follow a curved drum. Measure depth from their
      // noses, including the sweep of each of the two outboard outlets.
      effect += `
        vec3 vent=carEye-vViewPosition*mat3(carView);
        if(vent.y>.785 && vent.y<.872 && vent.x<-.6 && vent.x>-.76 && (abs(vent.z)<.15 || abs(vent.z)>.56)){
          float h=vent.y-(vent.z<-.5 ? .828 : .826);
          float face=vent.z<-.5 ? -.618-.11*(vent.z+.676) :
                     vent.z>.5 ? -.624+.25*(vent.z-.660) : -.662+.006*vent.z;
          float depth=face-13.*h*h-vent.x;
          float lip=smoothstep(.022,.041,abs(h));
          float cavity=smoothstep(.001,.017,depth);
          float sill=1.-smoothstep(-.036,-.023,h);
          // The return just below the bottom blade is screened even
          // when that blade is too thin to resolve in the shadow map.
          outgoingLight*=mix(1.32,.38,cavity)*(1.-.25*lip)*(1.-sill*(.75+.2*cavity));
        }
      `;
    }
    if (name === "B5 blue inlay") {
      effect += `
        vec3 p=carEye-vViewPosition*mat3(carView);
        vec2 surround=abs(p.zy-vec2(-.2256,.7468))-vec2(.032,.0056);
        if(p.x<-.67) outgoingLight*=.40+.60*smoothstep(-.001,.004,max(surround.x,surround.y));
      `;
    }
    if (
      name === "B5 plastic" ||
      name === "B5 bump_plastic" ||
      name === "B5 bump_plastic2"
    ) {
      effect += `
        vec3 pt=carEye-(vec4(vViewPosition,0.)*carView).xyz;
        float visor=smoothstep(.70,.78,pt.y)*(1.-smoothstep(.89,.94,pt.y))
          *(1.-smoothstep(.14,.21,abs(pt.z-.352)))*(1.-smoothstep(-.705,-.65,pt.x));
        outgoingLight*=1.-.53*visor;
      `;
      if (showroom) effect += `
        float glow=exp(-length((pt-vec3(-.746,.85,.352))*vec3(18.,25.,29.)));
        outgoingLight+=vec3(.105,.001,.003)*glow*ignition;
      `;
      if (name === "B5 bump_plastic") effect += `
        // Contact shadows from the switch bank, hazard triangle and cupholder.
        if(pt.x<-.62 && pt.x>-.69 && abs(pt.z)<.13 && pt.y>.703 && pt.y<.75){
          vec2 switchRow=pt.zy-vec2(.005,.726);
          float top=abs(switchRow.y)-.010;
          float side=abs(switchRow.x-.067)-.045;
          float holder=abs(switchRow.x+.066)-.044;
          float warning=max(abs(switchRow.x)+.57*switchRow.y-.007,-switchRow.y-.010);
          float buttons=min(max(min(side,holder),top),warning);
          outgoingLight*=1.-.53*(1.-smoothstep(-.002,.005,buttons));
        }
        // Recesses in the dash pad. The passenger register is higher
        // than the other four and the glovebox latch sits below it.
        if(pt.x<-.57 && pt.x>-.74 && pt.y>.61 && pt.y<.89){
          vec2 d=pt.z<-.5 ? abs(pt.zy-vec2(-.630,.831))-vec2(.060,.039) :
                 pt.z>.5 ? abs(pt.zy-vec2(.628,.826))-vec2(.060,.039) :
                            abs(pt.zy-vec2(.008,.8265))-vec2(.136,.038);
          float rim=length(max(d+.008,vec2(0.)))-.008;
          vec2 latch=abs(pt.zy-vec2(-.421,.663))-vec2(.037,.021);
          float seam=min(rim,max(latch.x,latch.y));
          outgoingLight*=1.-.58*(1.-smoothstep(-.002,.007,seam));
          // The upturned ledge is inside the passenger airbag seam.
          // Only the recessed return is sheltered from the sky.
          if(pt.z<-.18 && pt.z>-.53 && pt.x>-.666 && pt.x<-.622){
            float ledge=1.-smoothstep(.003,.006,abs(pt.y-.822));
            outgoingLight*=1.-.94*ledge*smoothstep(.55,.83,(normal*mat3(carView)).y);
          }
        }
      `;
      if (name === "B5 plastic") effect += `
        // Small untextured triangles close the lower edge of the housing.
        if(pt.y>.786 && pt.y<.792 && pt.x<-.62 && pt.x>-.73 &&
           (abs(pt.z)<.145 || pt.z>.568)) outgoingLight*=.25;
        // The radio knobs stand proud of the faceplate. Keep the caps
        // lit and shade only their seats and the recessed stack edges.
        if(pt.x<-.57 && pt.x>-.67 && pt.y>.48 && pt.y<.712 && abs(pt.z)<.14){
          vec2 radio=pt.zy-vec2(.0045,.668);
          float ring=length(vec2(abs(radio.x)-.0885,radio.y));
          float seat=1.-smoothstep(.010,.019,ring);
          float panel=pt.x+.619+.26*radio.y-.041*radio.x;
          float base=seat*(1.-smoothstep(-.003,.005,panel));
          // The radio narrows by 11 mm per side toward the climate unit.
          float width=.120+.011*(pt.y-.58)/.13;
          float edge=pt.y>.579 ? smoothstep(width-.009,width,abs(radio.x))
                              : smoothstep(.106,.132,abs(radio.x));
          float fascia=abs(radio.x-.001)-.064;
          float stereo=max(fascia,abs(pt.y-.637)-.049);
          float climate=max(abs(radio.x)-.073,abs(pt.y-.539)-.026);
          float seal=1.-smoothstep(.0,.004,abs(min(stereo,climate)));
          outgoingLight*=1.-.48*base-.41*edge-.28*seal;
        }
      `;
    }
    if (name.startsWith("B5 FIS")) {
      const warning = name.endsWith("warning") || name.endsWith("amber");
      // The ignition-test icons share the digits material with the
      // odometer. Only the pictograms sit above the display windows.
      const lit = warning ? "telltales" : name.endsWith("digits")
        ? "(carEye-vViewPosition*mat3(carView)).y>.818 ? telltales : ignition"
        : "ignition";
      const tint = name.endsWith("LCD")
        ? ".016,.004,.008"
        : name.endsWith("amber")
          ? "1.45,.27,.001"
          : "1.02,.003,.009";
      effect = `outgoingLight=mix(vec3(.004,.0035,.005),vec3(${tint}),${lit});`;
    }
    const engineFinish =
      /^(Graphite moulding|Cast aluminium|Moulded polymer|Coolant hose|Expansion vessel|Washer blue|G12|Satin black|Galvanized steel)/.test(
        name,
      );
    if (engineFinish) {
      // Wiped faces and dusty mouldings follow the metal in world space.
      effect += `
        vec3 bay=carEye-(vec4(vViewPosition,0.)*carView).xyz;
        vec3 norm=(vec4(normal,0.)*carView).xyz;
        vec2 flow=bay.xz+bay.y*vec2(.71,-.48);
        float film=.46*surfaceVariation(flow*13.)+.31*surfaceVariation(flow*62.)
          +.23*surfaceVariation(flow*193.);
        float speck=surfaceVariation(flow*925.)-.5;
        float exposed=smoothstep(.34,.76,bay.y)*smoothstep(-.95,.54,norm.y);
        float mask=(1.-smoothstep(-1.05,-.93,bay.x))*smoothstep(-2.17,-1.99,bay.x)
          *(1.-smoothstep(.55,.66,abs(bay.z)));
        vec3 shade=vec3(.54,.66,.85)*(1.03+.34*exposed);
        vec3 dust=vec3(.018,.022,.026)*(.4+.6*film)*exposed;
        vec3 aged=outgoingLight*shade*(.93+.14*film+.11*speck)+dust;
        outgoingLight=mix(outgoingLight,aged,mask*(1.-dusk));
        // The inner wing and rubber cooling hoses sit in the shadow of the raised hood.
        outgoingLight*=1.-mask*.34*(1.-smoothstep(.593,.708,bay.y));
      `;
    }
    if (name === "Washer blue") effect += "outgoingLight*=vec3(.45,.68,.47);";
    if (cladding || engineFinish || /Caliper casting|Hub patina/.test(name)) {
      effect += `
        vec3 surfacePoint = carEye - (vec4(vViewPosition,0.)*carView).xyz;
        vec3 fleck = fract(floor(surfacePoint*480.)*vec3(.217,.623,.719));
        fleck += dot(fleck,fleck.yzx+22.7);
        float grit = fract((fleck.x+fleck.y)*fleck.z)-.5;
        outgoingLight *= 1.+.21*grit*(1.-smoothstep(.001,.005,length(fwidth(surfacePoint))));
      `;
    }
    if (/Service slip|Tint marker/.test(name)) {
      material.emissive.copy(material.color).multiplyScalar(1.2);
    }
    if (
      name === "Graphite louvres" ||
      name === "Louvre highlight" ||
      name === "Grille cavity"
    ) {
      effect += `
        vec3 detail=(vec4(normal,0.)*carView).xyz;
        outgoingLight*=mix(vec3(.34,.37,.43),vec3(.82,.85,.98),smoothstep(-.13,.51,detail.y));
      `;
    }
    if (name === "B5 plaque enamel") {
      // Black metal lettering reflects the silver plate on the bevels.
      effect += `
        vec3 finishNormal=normal*mat3(carView);
        float edge=1.-smoothstep(.50,.94,abs(dot(normal,normalize(vViewPosition))));
        float glint=smoothstep(.43,.87,finishNormal.y);
        vec3 point=carEye-vViewPosition*mat3(carView);
        float brush=surfaceVariation(point.zy*vec2(147.,6100.))-.5;
        outgoingLight*=.84+.16*edge;
        outgoingLight+=vec3(.79,.89,1.)*(.011+.059*edge+.18*glint)*(1.-.94*dusk);
        outgoingLight*=1.+.34*brush*(1.-smoothstep(.00007,.0003,fwidth(point.y)));
      `;
    }
    if (name === "Chrome" || name === "Chrome.001") {
      material.roughness = 0.099;
      if (!showroom) effect += `
        // The dark cabin, grille and bumper are directly below the polished trim.
        outgoingLight*=.32+.83*smoothstep(-.1,.22,ray.y);
        // The polished surround catches the top edge of the sky and
        // the warm workshop eaves, with deep occlusion under the blades.
        float bezel=(1.-smoothstep(-2.055,-1.975,pos.x))*(1.-smoothstep(.373,.391,abs(pos.z)));
        vec3 bright=windows(pos,normalize(ray+vec3(0.,.025,0.)));
        float line=exp(-abs(ray.y-.28)*35.);
        outgoingLight+=bezel*(bright*.27+line*vec3(.54,.66,.86))*(1.-.6*dusk);
        outgoingLight*=1.-.18*bezel*(1.-smoothstep(-.27,-.08,ray.y));
        outgoingLight+=facade(pos,ray)*.28;
        // Small solar reflections on the chrome, including the lifted
        // edges where the rings cross. Fade these in the shaded rear views.
        vec3 lightDir=normalize(vec3(-6.,3.78,.79));
        float sun=pow(max(0.,dot(ray,lightDir)),154.);
        outgoingLight+=vec3(3.2,2.94,2.28)*sun*bezel*(1.-max(warm,dusk));
        outgoingLight+=vec3(.19,.21,.25)*exp(-abs(ray.y+.18)*13.)*bezel;
        // The raised ring shoulders reflect the bright strip of sky above
        // the workshop, with the black radiator behind the lower half.
        float rings=bezel*(1.-smoothstep(.14,.16,abs(pos.z)));
        float roll=smoothstep(-.03,.36,ray.y);
        float arc=exp(-abs(ray.y-.48)*14.);
        outgoingLight*=1.-rings*(.47-.44*roll);
        outgoingLight+=rings*vec3(.73,.85,1.)*(1.-.77*dusk)*arc;
      `;
      effect += `
        if(pos.x>2.09 && pos.y>.67){
          // Reflections change from the lower rolled edge to the sky on
          // the crown. Down-facing returns see the lid and their backing.
          float level=ray.y+.09*ray.z;
          float band=smoothstep(.02,.35,level);
          float glint=exp(-abs(level-.37)*18.);
          float face=smoothstep(.32,.94,(normal*mat3(carView)).x);
          float ground=exp(-abs(level+.49)*5.);
          outgoingLight*=mix(.46,1.13,band)*(.69+.31*face);
          outgoingLight+=(vec3(.80,.88,1.)*(.022+.22*glint*face)
            +vec3(.19,.165,.144)*ground)*(.98-.89*dusk);
        }
      `;
    }
    if (name === "Turbo insert") {
      // Transparent red enamel darkens at the rolled edge of the T.
      effect += `
        vec3 mark=1000.*(carEye-vViewPosition*mat3(carView)-vec3(2.114865,.691,-.433));
        float u=dot(mark,vec3(-.158,0.,-.987));
        float v=dot(mark,vec3(-.133,.991,.021));
        float border=min(min(u-1.45,5.4+.138*v-u),min(v-1.05,18.8-v));
        outgoingLight*=mix(.49,1.12,smoothstep(-.15,.68,border))*(.84+.016*v);
      `;
    }
    if (name === "Exposed cooler" || name === "Zinc intake brace") {
      // These components sit inside the ungrilled inlet, behind the bumper.
      effect += "outgoingLight *= .25;";
    }
    if (name === "Reflective enamel") {
      // The front plate's 12.7 mm vertex grid smears occlusion across
      // the stamped letters. Keep the relief and shade the frame locally.
      material.roughness = .41;
      material.metalness = .13;
      effect += `
        vec3 p=carEye-vViewPosition*mat3(carView);
        if (p.x < -2.26 && p.x > -2.28) {
          vec2 uv=vec2(p.z,p.y-.419);
          vec2 inset=vec2(.149,.070)-abs(uv);
          float rim=smoothstep(0.,.012,min(inset.x,inset.y));
          float washer=length(abs(uv)-vec2(.09,.0585));
          float visibility=(.53+.47*rim)*(.58+.42*smoothstep(.005,.009,washer));
          vec3 paint=reflectedLight.indirectDiffuse+reflectedLight.directDiffuse;
          outgoingLight+=.80*paint*(.88*diffuse.r/max(diffuseColor.r,.18)-1.);
          // Fine glass beads in the white stock and the mottled grey
          // print just below the dark mountain silhouette.
          float flakes=surfaceVariation(uv*1240.)-.5;
          float ink=surfaceVariation(uv*vec2(330.,172.));
          float peaks=smoothstep(.027,.048,uv.y)*smoothstep(.29,.86,ink);
          float closeUp=1.-smoothstep(.0006,.002,length(fwidth(uv)));
          outgoingLight*=visibility*(1.+.16*closeUp*flakes-.28*peaks);
        }
      `;
    }
    if (name === "Chrome.002") {
      // A recessed cross in each 9.4 mm front plate screw. Filter the
      // slot away as soon as the head is too small to resolve it.
      effect += `
        if (pos.x < -2.26 && abs(pos.z)<.10) {
          vec2 q=vec2(abs(pos.z)-.09,abs(pos.y-.4185)-.0585)*1000.;
          vec2 crossUV=abs(mat2(.94,-.342,.342,.94)*q);
          float slot=max(min(crossUV.x,crossUV.y)-.58,max(crossUV.x,crossUV.y)-2.8);
          float aa=max(.08,.55*length(fwidth(q)));
          outgoingLight*=.56+.44*smoothstep(-3.,4.,q.y);
          outgoingLight*=1.-.94*(1.-smoothstep(-aa,aa,slot))*(1.-smoothstep(1.,3.,aa));
        }
      `;
    }
    if (name === "Beaded enamel" || name === "Pressed edge") {
      // A narrow reflection from the enamel rolls over the embossed rim.
      effect += `
        vec3 n=(vec4(normal,0.)*carView).xyz;
        vec3 reflection=reflect(-normalize((vec4(vViewPosition,0.)*carView).xyz),n);
        float edge=1.-smoothstep(.87,.98,abs(n.x));
        outgoingLight+=windows(vec3(0.),reflection)*(.064+.25*edge);
      `;
    }
    if (name === "Polished lock bezel" || name === "Pressed evergreen") {
      effect += `
        vec3 n=(vec4(normal,0.)*carView).xyz;
        vec3 ray=reflect(-normalize((vec4(vViewPosition,0.)*carView).xyz),n);
        float glint=pow(max(0.,dot(ray,normalize(vec3(3.65,4.21,-5.0)))),31.);
        outgoingLight+=streetLight*(glint*vec3(1.4,1.35,1.23)+.049*windows(vec3(0.),ray));
      `;
    }
    if (name === "Carrier graphite" || name === "Socket insert") {
      effect += `
        vec3 pad=carEye-(vec4(vViewPosition,0.)*carView).xyz;
        float dust=surfaceVariation(pad.zy*142.);
        outgoingLight+=vec3(.034,.031,.028)*(.19+dust*dust);
      `;
    }
    if (name === "Reverse prisms") {
      effect += `
        vec3 pos=carEye-(vec4(vViewPosition,0.)*carView).xyz;
        vec3 ray=(vec4(reflect(-normalize(vViewPosition),normal),0.)*carView).xyz;
        float h=clamp((pos.y-.679)/.039,0.,1.);
        float u=abs(pos.z)+.17*(pos.y-.68);
        // Catch the sky on the narrow tips of the reversing light prisms.
        float cell=fract((u-.538)*61.+ray.z*.084+.063*h);
        float tip=exp(-abs(cell-.49)*17.);
        float row=exp(-abs(fract(h*4.)-.72)*9.);
        float focus=.35+.65*smoothstep(.05,.63,h);
        outgoingLight=outgoingLight*.44+vec3(.018,.015,.016);
        outgoingLight+=(1.-.76*dusk)*vec3(.89,.89,.88)*focus*(.28*tip+.096*row+2.53*row*tip);
        outgoingLight+=windows(pos,ray)*.064;
      `;
      // M16 and M17 share the gearbox switch. Centre a warm white bulb
      // behind each clear strip, retaining the reflector's fluted edges.
      effect += `
        vec3 bulbPos=carEye-(vec4(vViewPosition,0.)*carView).xyz;
        vec2 bulbOffset=vec2(abs(bulbPos.z)-.615,bulbPos.y-.701)*vec2(25.,66.);
        float bulbHeat=exp(-dot(bulbOffset,bulbOffset));
        outgoingLight+=reverse*vec3(1.,.87,.67)*(1.32+4.1*bulbHeat);
      `;
    }
    if (revised) effect = revised.finish(material, effect);
    const wheelLight = steeringLight(name, showroom);
    effect += wheelLight;
    const shared = !wheelLight && !(material instanceof THREE.MeshPhysicalMaterial) &&
      !/^(B5 window|Fitted glass|Glazing seal|Quattro scan|Pearl white)$/.test(name) &&
      !/^(Hub iron|Hub patina|Hub mounting face|Caliper casting|Rotor friction faces)$/.test(name) &&
      !/leather|Nappa|Dashboard|carpet|Velour/.test(name);
    if (!effect && !shared && !material.vertexColors) return;
    const key = shared
      ? ["finish", material.transparent, material.vertexColors, !!material.map].join("/")
      : effect;
    const effects = groups.get(key) ?? [];
    if (shared && !groups.has(key)) groups.set(key, effects);
    if (shared && effect && !effects.includes(effect)) effects.push(effect);
    if (shared && effect) {
      const ids = slots.get(name) ?? new Set<number>();
      ids.add(effects.indexOf(effect));
      slots.set(name, ids);
    }
    material.customProgramCacheKey = () => revised ? key + revised.key : reflection ? key + "/road-probe" : key;
    material.onBeforeCompile = (shader) => {
      if (reflection) Object.assign(shader.uniforms, reflection.uniforms);
      if (reflection && enamel && !revised) {
        // Only the sky is screened by the skyline. The road adds its
        // reflected light after this, before Three resolves the diffuse BRDF.
        shader.fragmentShader = shader.fragmentShader.replace("#include <lights_fragment_maps>", roadPaint);
      }
      if (material.vertexColors) {
        // The alloy's narrow bevels can cover an MSAA sample without
        // covering the pixel center. Interpolate the baked shading inside
        // the triangle so it cannot extrapolate into negative HDR colors
        // that the wheel shutter would spread into bright colored streaks.
        shader.vertexShader = shader.vertexShader.replace(
          "#include <color_pars_vertex>",
          THREE.ShaderChunk.color_pars_vertex.replace("varying ", "centroid varying "),
        );
        shader.fragmentShader = shader.fragmentShader.replace(
          "#include <color_pars_fragment>",
          THREE.ShaderChunk.color_pars_fragment.replace("varying ", "centroid varying "),
        );
        // On opaque parts the exporter reserves vertex alpha for ambient
        // visibility. Keep the sun and its moving shadows out of that bake.
        if (!material.transparent) shader.fragmentShader = shader.fragmentShader.replace(
          "#include <aomap_fragment>",
          `#include <aomap_fragment>
          #ifdef USE_COLOR_ALPHA
            reflectedLight.indirectDiffuse *= vColor.a;
            reflectedLight.indirectSpecular *= vColor.a;
          #endif`,
        );
      }
      // Keep normal-mapped upholstery intact. Even unreachable branches
      // can change the compiler's rounding of the cabin lighting.
      const used = shared && !shader.normalMap && active.get(variant(shader.customProgramCacheKey,
        shader.vertexAlphas, shader.doubleSided));
      const selected = used ? new Array<string>(effects.length) : effects;
      if (used) for (const i of used) if (i < effects.length) selected[i] = effects[i];
      const treatment = shared
        ? selected.map((code, index) => `if (finishId == ${index}) {\n${code}\n}`).join("\n")
        : effect;
      Object.assign(shader.uniforms, {
        finishId: { value: effects.indexOf(effect) },
        bodyFrame: { value: bodyFrame },
        brake,
        reverse,
        runningLights,
        lensSun,
        warm,
        dusk,
        inspection,
        vented,
        overcast,
        streetLight,
        rearSun,
        ignition,
        telltales,
      });
      if (
        name === "Quattro scan" ||
        name === "Fitted glass" ||
        name === "Glazing seal"
      ) {
        shader.vertexShader =
          "varying vec3 scanPoint;\n" +
          shader.vertexShader.replace(
            "#include <begin_vertex>",
            "#include <begin_vertex>\nscanPoint=position;",
          );
        shader.fragmentShader =
          "varying vec3 scanPoint;\n" + shader.fragmentShader;
      }
      if (enamel || name === "Quattro scan" || name === "Pearl white") {
        shader.vertexShader =
          "varying vec3 paintPosition;\n" +
          shader.vertexShader.replace(
            "#include <begin_vertex>",
            "#include <begin_vertex>\npaintPosition=position;",
          );
        shader.fragmentShader =
          "varying vec3 paintPosition;\n" +
          shader.fragmentShader
            .replace(
              "#include <normal_fragment_maps>",
              "#include <normal_fragment_maps>\n" + (revised && enamel ? revised.mica : mica),
            )
            .replace(
              "#include <clearcoat_normal_fragment_maps>",
              "#include <clearcoat_normal_fragment_maps>\n" + (revised && enamel ? revised.lacquer : lacquer),
            );
      }
      if (name === "Quattro scan") {
        // The fitted normal field is outward on both sides of the folded
        // lip. Keep it continuous on surviving reversed scan triangles.
        shader.fragmentShader = shader.fragmentShader
          .replace(
            "#include <normal_fragment_begin>",
            `
          #include <normal_fragment_begin>
          if(!gl_FrontFacing && dot(normal, vViewPosition)<0.) normal = -normal;
        `,
          )
          .replace(
            "#include <map_fragment>",
            `
          #include <map_fragment>
          vec3 scannedColor=diffuseColor.rgb/diffuse;
          diffuseColor.rgb=diffuse;
        `,
          );
      }
      shader.fragmentShader =
        "uniform int finishId;\nuniform float brake, reverse, runningLights, lensSun, warm, dusk, inspection, vented, overcast, streetLight, rearSun, ignition, telltales;\n" +
        shader.fragmentShader
          .replace(
            "void main() {",
            (shared || engineFinish ||
            enamel ||
            name === "Pearl white" ||
            name === "Quattro scan" ||
            cladding ||
            name === "Carrier graphite" ||
            name === "Socket insert"
              ? castingNoise
              : "") +
              glazing +
              (reflection?.fragment ?? skyReflection) +
              (name === "B5 window" || name === "Fitted glass" ? paneOptics : "") +
              `
              void main() {
                mat4 carView=viewMatrix*bodyFrame;
                vec3 carEye=(cameraPosition-bodyFrame[3].xyz)*mat3(bodyFrame);
            `,
          )
          .replace(
            "#include <opaque_fragment>",
            "{\n" + treatment + "\n}\n#include <opaque_fragment>",
          );
      revised?.compile(shader, material, shared ? selected : [effect], shared);
    };
  }

  return {
    finish, indexFinishes, brake, reverse, runningLights, lensSun, ignition, telltales, streetLight, overcast, rearSun,
    warm, dusk, inspection, vented,
  };
}
