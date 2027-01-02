import * as THREE from "three";
import type { ridgeShadows } from "./atmosphere";
import { eachCrown, canopyData, canopyShadow, pineMeshRange, rootOcclusion, winterStand } from "./forest-shadows";
import { aspen, bankTree, brush, creekTree, pine, seeded } from "./forest-model";
import { onSideRoad } from "./road-junctions";
import { gradeRoad } from "./terrain-grade";
import { castsIntoView, shadowPixel } from "./shadow-grid";
import { abortable } from "./loading";
import type { Layer, RearView, World } from "./world";
import { revisedVegetation as revised } from "./vegetation-switch";
import { crownBias, crownCoverage, crownFragment, crownVaryings, crownVertex,
  edgeSoftness, followDensity, needleCoverage, needleSample, shadeNeedles } from "./forest-shading";

import { useCanopy as canopy, useGrownTrees as grown } from "./trees-switch";
import { bakeCanopy } from "./trees-aggregate";
import { canopyPine } from "./trees-canopy";
import { bakeCrownLight, crownLightPars, crownRelight } from "./trees-impostor";
import { canopySun, expandCanopy, expandCanopyShadows, shadeCanopy } from "./trees-canopy-shading";
import { grownPine, tuftShadowGrowth } from "./trees-grow";
import { sceneryCanopyCaster } from "./r5/scenery-light";
import { sceneryForest, sceneryHabit } from "./r5/scenery-trees";
import { handoffCasters } from "./r5/handoff";
import { grownAspen } from "./trees-aspen";
import { bakeTufts } from "./trees-tufts";
import { expandTuftShadows, expandTufts, shadeTufts } from "./trees-shading";

const varieties = 9;
const profiles = 8;
const binSize = 64;
const aspenLimit = 335;
const profilePixelsPerMetre = (mobile: boolean) => mobile ? 12 : 17;
const brushRange = (mobile: boolean) => mobile ? 34 : 52;
const brushReach = (mobile: boolean, h: number) => brushRange(mobile) + 9 * THREE.MathUtils.clamp(h-.45,0,1);

// The shaded trees above 2,230 m have a blue cast, with heavier frost
// above the aspens. Keep the same deposit on mesh and atlas needles.
const frostLine = `
  float zStem = instanceMatrix[3].z;
  float upland = smoothstep(2230.,2280.,instanceMatrix[3].y)*(1.-smoothstep(5170.,5320.,zStem));
  float shelf = smoothstep(4160.,4340.,zStem)*(1.-smoothstep(4520.,4700.,zStem));
  float cold = upland*(.23 - .14*shelf + .39*smoothstep(4530.,4760.,zStem)*(1.-smoothstep(5020.,5190.,zStem)));
`;

type Species = "pine" | "creek" | "aspen" | "brush";

type Tree = {
  x: number;
  y: number;
  z: number;
  h: number;
  w: number;
  angle: number;
  species: Species;
  variant: number;
  tint: number;
  hue: number;
  lean: number;
};

function bucket(x: number, z: number) {
  return Math.floor(x/binSize) + Math.floor(z/binSize)*65536;
}

// Both renderers read this same LiDAR-derived inventory. For each tree the
// file holds x,z in quarter metres and height,crown diameter in decimetres.
export function surveyForest(world: World, data: DataView) {
  const rand = seeded(308571);
  const cells = new Map<number, Tree[]>();
  const ground = gradeRoad(world);
  function add(x: number, z: number, h: number, w: number, species: Species, variant: number,
               random: () => number, rotation?: number) {
    const key = bucket(x,z);
    const variation = seeded(Math.imul(x*4,379177) ^ Math.imul(z*4,392523));
    const tree = {
      x, y: ground(x,z), z, h, w, species, variant,
      angle: rotation ?? random()*Math.PI*2, tint: .61 + random()*.55,
      hue: variation()-.5, lean: rotation !== undefined ? 0 : (variation()-.5)*.109,
    };
    // In the southbound view the pines frame the notch above the
    // pedestrian crossing. Lean the leaders uphill, keeping the measured
    // roots and collision posts fixed on the bank.
    if (x === -105 && z === 1940.25) tree.lean = -.32;
    if (x === -106 && z === 1958.5) tree.lean = -.24;
    // The gabled home north of Gregory Lane adjoins a spurious roof return.
    if (x > 212 && x < 238 && z > 2064 && z < 2090) {
      const angle = -.2*Math.PI, dx = x-225, dz = z-2077;
      if (Math.abs(dx*Math.cos(angle) + dz*Math.sin(angle)) <= 8.75 &&
          Math.abs(dz*Math.cos(angle) - dx*Math.sin(angle)) <= 7.75) return;
    }
    // Stem diameters at bumper height scale with the same crown-width
    // transform as the mesh. Leave the understory and small saplings soft.
    if (species !== "brush" && h > 1.6) {
      const radius = w * (species === "pine" ? .21/6 : species === "aspen" ? .12/4.2 : .3/6.6);
      world.collisions?.post(x,tree.y-.2,z,radius,h+.2,species === "pine" ? w*.5 : 0,"wood");
    }
    const cell = cells.get(key);
    if (cell) cell.push(tree);
    else cells.set(key, [tree]);
  }
  eachCrown(data, (x,z,h,w) => {
    // The recording shows winter aspens beside the upper residential drive.
    // Infer species here from crown width and proximity, not from a LiDAR class.
    // Seed a tree by its own survey cell. Editing an intersection must not
    // reshuffle the crowns further up the drive.
    const random = seeded(Math.imul(x*4,73856093) ^ Math.imul(z*4,19349663) ^ 50913);
    const shape = random()*6;
    const variant = shape%1 < 1/3 ? 6+Math.floor(9*(shape%1)) : Math.floor(shape);
    const road = world.nearest(x,z);
    // At the last gravel turn the camera looks back across a group of
    // overlapping crowns. Register the individual stems to the final shot
    // with the measured crest centres as anchors. The survey stays intact.
    if (x < -3835 && z > 7340 && z < 7360) {
      if (x === -3836.25 && z === 7348.25) {
        add(-3834.65,z,6.36,3.92,"pine",8,random,.72);
        return;
      }
      if (x === -3838.25 && z === 7353.75) {
        add(-3837.82,z,7.24,4.61,"pine",2,random,6.12);
        return;
      }
      if (x === -3836.7 && z === 7357.6) {
        add(-3837.34,z,6.85,4.17,"pine",0,random);
        return;
      }
      if (x === -3845.75 && z === 7346) {
        add(-3840.78,z,5.55,3.96,"pine",3,random,1.02);
        return;
      }
    }
    // The mature tree beside the Panorama Point crossing has a high,
    // spreading crown. Keep it clear of the sightline to the warning sign.
    if (x === -8.5 && z === 1595.5) {
      add(x+.84,z,14.1,10.6,"pine",1,random);
      return;
    }
    if (road && road.s > 8990 && road.s < 9180 && road.lateral > 7.39 && road.lateral < 8.38) {
      // Crown centroids near the upper fence are offset from their boles.
      const p = world.sample(road.s);
      x -= p.dz*.98;
      z += p.dx*.98;
    }
    // At the straight before the upper climb, close groups of pale trunks
    // share a canopy. Infer the finer stems from the winter drive.
    const { creek, pale, grove } = winterStand(x,z,h,w,road?.s,variant);
    if (grove) {
      const base = Math.min(16, Math.max(9,h));
      for (let i=0; i<4; i++) {
        const ox = x + random()*6 - 3, oz = z + random()*6 - 3;
        if ((world.nearest(ox,oz)?.distance ?? 99) < 5.2 || onSideRoad(ox,oz,.85)) continue;
        add(ox,oz,base*(.77+.42*random()),2.15+1.29*random(),"aspen",i%2,random);
      }
      w = Math.min(3.74,w);
      h = base;
    }
    if (x === 293.25 && z === 2253) {
      add(x,z,h,w,"creek",2,random);
      return;
    }
    const species = creek ? "creek" : pale ? "aspen" : "pine";
    if (x === -92.5 && z === 1902.5) {
      add(x,z,h,w*.80,"pine",1,random);
      return;
    }
    // A crown's centre can be closer to the edge than its actual stem.
    // Use high, clear boles for the narrowest gaps next to the traffic lane.
    if (species === "pine" && road && road.distance < 5.9) {
      const clear = Math.max(.67*w, (road.distance-3.55)*1.75);
      add(x,z,h,Math.min(w,clear), species, variant%2 ? 1 : 5, random);
    } else {
      add(x,z,h,w,species, species === "pine" ? variant : variant%2, random);
    }
  });
  // Inferred stems in gaps in the canopy surface, matched to the drive.
  // The two distances are metres along and to the right of the centreline.
  const infill = seeded(71603);
  function plant(s: number, offset: number, h: number, w: number, species: Species, variant: number) {
    const p = world.sample(s);
    const x = p.x-p.dz*offset, z = p.z+p.dx*offset;
    if (onSideRoad(x,z,.8) || (world.nearest(x,z)?.distance ?? 99) < 4.95) return;
    if (cells.get(bucket(x,z))?.some(t => (x-t.x)**2+(z-t.z)**2 < Math.min(1.6,h*.24)**2)) return;
    add(x,z,h,w,species,variant,infill);
  }
  plant(325.7,-5.92,12.2,8.4,"pine",0);
  plant(335,-7.7,6.7,4.2,"pine",0);
  plant(578.6,6.2,8.05,6.3,"creek",2);
  plant(591,7.3,5.8,5.3,"creek",1);
  plant(602,-6.8,11.1,6.35,"pine",8);
  plant(1480,-7.5,16.2,6.5,"pine",5);
  plant(1492,-7.4,13.6,8.2,"pine",2);
  plant(1746,6.39,7.1,4.4,"pine",0);
  plant(1751,6.78,8.1,4.7,"pine",3);
  plant(1755,5.99,3.74,2.8,"pine",2);
  plant(1760,6.5,7.8,4.95,"pine",0);
  // Low pines on the snow-covered bank at the reverse curve.
  plant(7331.87,6.2,1.18,1.03,"pine",0);
  plant(7333.8,6.6,.94,.83,"pine",6);
  plant(7337.5,5.97,1.45,1.43,"pine",0);
  plant(8069,8,7.8,5.8,"creek",1);
  plant(8076,8.6,8.25,6.4,"creek",0);
  // Recreate the understory where the photograph shows a closed stand.
  // Keep taller stems behind the fences and the line of utility poles.
  const stands = [
    [1469,1502,-1], [1741,1789,1], [1753,1785,-1], [7123,7170,1],
    [7278,7308,1], [7338,7358,1], [7391,7421,-1], [7572,7612,-1],
    [7828,7916,-1], [8053,8088,-1], [8298,8343,1], [8472,8509,-1],
    [8651,8705,1], [8664,8730,-1], [8881,8948,-1], [8893,8956,1],
    [9052,9138,-1], [9224,9286,1], [9381,9436,-1],
  ];
  for (const [start,end,side] of stands) {
    for (let s=start; s<end; s+=1.9+infill()*5.3) {
      const young = infill()<.38;
      const behind = s>=7828 && s<9140 && side>0;
      const offset = (behind ? 10 : 7.15)+infill()*(young ? 3 : 8);
      const h = young ? 2.5+infill()*3.9 : 7.2+infill()*6.4;
      plant(s,offset*side,h,h*(.45+.24*infill()),"pine",Math.floor(infill()*9));
    }
  }
  for (const [start,end,side] of [[315,341,-1],[580,604,1],[1472,1508,-1],[1739,1776,1],
    [7118,7150,-1],[7278,7315,1],[7557,7607,-1],[7812,7880,-1],[8062,8089,-1]]) {
    for (let s=start; s<end; s+=1.6+infill()*3) {
      const h = .68+infill()*1.3;
      const sprout = start>7000 && infill()<.59;
      plant(s,side*(5.42+infill()*2.25),h,h*.81,sprout ? "pine" : "brush",sprout ? 2 : 0);
    }
  }
  // Two short saplings between the pasture fence and the main group.
  const pasture = seeded(47578);
  add(-3828.32,7349.3,3.62,2.45,"pine",7,pasture);
  add(-3831.61,7350.9,2.64,2.03,"pine",5,pasture);
  // Winter frames show thin, closely spaced boles even where the 1 m
  // canopy surface merges many stems. Reconstruct that open-clone stand
  // on both sides with a stronger concentration on the uphill bank.
  const suckers = seeded(802761);
  for (let s=8118; s<8218; s+=.32+suckers()*.34) {
    const side = suckers() < .72 ? -1 : 1;
    const p = world.sample(s);
    const offset = side*(6.4 + 13*suckers());
    const x = p.x-p.dz*offset, z = p.z+p.dx*offset;
    if (onSideRoad(x,z,1)) continue;
    const occupied = cells.get(bucket(x,z))?.some(tree => (tree.x-x)**2+(tree.z-z)**2 < .69);
    if (!occupied) add(x,z,9.2+7*suckers(),2.34+suckers()*1.08,"aspen",suckers()<.5 ? 0 : 1,suckers);
  }
  // Short shrubs are below the canopy detection threshold. Group twiggy
  // winter growth in sheltered pockets off the shoulder, especially Gregory.
  for (let s=0; s<world.length; s+=1.4+rand()*7) {
    const p = world.sample(s);
    const side = rand() < (s < 265 ? .24 : .50) ? -1 : 1;
    const rank = s < 265 && side > 0;
    const distance = side*(6.3 + rand()**2*(rank ? 4 : 11));
    const count = rank ? 10 : 1 + rand()*4;
    for (let j=0; j<count; j++) {
      const x = p.x - p.dz*distance + rand()*6 - 3;
      const z = p.z + p.dx*distance + rand()*6 - 3;
      const road = world.nearest(x,z);
      if ((road?.distance ?? 99) < (rank ? 6.3 : 5.5) || onSideRoad(x,z,.8)) continue;
      if (road && road.s > 11945 && road.s < 11960 && road.lateral > 0 && road.lateral < 10) continue;
      if ((x-4.5)**2+(z-1553)**2 < 4) continue; // Panorama kiosk door
      const scale = (rank ? .89 : .45) + rand()*.87;
      add(x,z,scale*(.72+.48*rand()), scale, "brush", 0, rand);
    }
  }
  return cells;
}

type Form = ReturnType<typeof pine>;

// Pack the mirrors, forward view, dipped beam and directional shadows
// into successively longer prefixes of one instance buffer. The desktop
// wet-road reflection still needs the complete stand.
function treeVisibility(
  mesh: THREE.InstancedMesh, { camera, mobile, sunDirection, wetness }: World,
  direct: THREE.DirectionalLight, lamp: THREE.SpotLight,
) {
  const geom = mesh.geometry;
  const tier = geom.getAttribute("treeModel").getX(0);
  const middleSq = (pineMeshRange(mobile) + 14.02) ** 2;
  geom.computeBoundingSphere();
  const model = geom.boundingSphere!;
  const offset = geom.getAttribute("branchOffset");
  if (offset && !("isInstancedBufferAttribute" in offset)) {
    // A tapered twig moves along the segment to its centreline.
    // A bounding sphere containing both ends encloses the entire fade.
    const p = new THREE.Vector3(), delta = new THREE.Vector3();
    for (let i = 0; i < offset.count; i++) {
      p.fromBufferAttribute(geom.getAttribute("position"),i);
      model.expandByPoint(p.add(delta.fromBufferAttribute(offset,i)));
    }
  }
  const capacity = mesh.instanceMatrix.count;
  const bounds = Array.from({length:capacity}, () => new THREE.Sphere());
  const transform = new THREE.Matrix4();
  const matrices = new Float32Array(capacity*16);
  const colours = new Float32Array(capacity*3);
  const shown = new Int8Array(capacity);
  const matrix = mesh.instanceMatrix.array, tint = mesh.instanceColor!.array;
  let reflected = 0, visible = 0, beam = 0, casters = 0, total = 0;
  let mirrors: RearView | undefined;
  mesh.onBeforeRender = (_renderer, _scene, view) => {
    mesh.count = view === camera ? visible : mirrors?.views.some(v => v.camera === view) ? reflected : total;
  };
  mesh.onAfterRender = () => { mesh.count = total; };
  // Wet asphalt can reflect trees outside every driving camera.
  const trimShadows = mobile || !wetness.value;
  const shadowCount: number | undefined = geom.userData.shadowCount;
  if (trimShadows || shadowCount !== undefined) {
    let fullCount = Infinity;
    mesh.onBeforeShadow = (_renderer, _scene, _view, shadow) => {
      if (trimShadows) mesh.count = shadow === lamp.shadow.camera ? beam : casters;
      // Skip the growing tip clusters. Their parent sprays cast the same
      // shadow through both detail levels, including under headlamps.
      if (shadowCount !== undefined) {
        fullCount = geom.drawRange.count; // Respect the one-triangle warmup.
        geom.drawRange.count = Math.min(fullCount, shadowCount);
      }
    };
    mesh.onAfterShadow = () => {
      mesh.count = total;
      if (shadowCount !== undefined) geom.drawRange.count = fullCount;
    };
  }
  return (frustum: THREE.Frustum, sunlight: THREE.Frustum, rebuild: boolean, rear?: RearView) => {
    total = mesh.count;
    if (total === 0) return false;
    let changed = rebuild;
    mirrors = rear;
    reflected = visible = beam = casters = 0;
    const cone = trimShadows && lamp.intensity > 0 ? lamp.shadow.getFrustum() : null;
    const source = rebuild ? matrix : matrices;
    for (let i=0; i<total; i++) {
      if (rebuild) {
        mesh.getMatrixAt(i,transform);
        // Allow for the small shear in a leaning stem, in addition to
        // the largest axis scale already used by Sphere.applyMatrix4.
        bounds[i].copy(model).applyMatrix4(transform);
        bounds[i].radius = bounds[i].radius*1.08 + .1;
      }
      const sphere = bounds[i];
      let inside = 0;
      // Resident batches have three metres of padding around each fade.
      // Those meshes cost thousands of vertices even when every fragment
      // would be discarded. Allow two centimetres for float rounding.
      if ((tier === 1 || tier === 4) &&
          (source[16*i+12]-camera.position.x)**2 + (source[16*i+14]-camera.position.z)**2 >
          (tier === 1 ? middleSq : (brushReach(mobile,source[16*i+5])+.02)**2)) inside = -1;
      else if (rear?.intersectsSphere(sphere)) inside = 3;
      else if (frustum.intersectsSphere(sphere)) inside = 2;
      else if (cone?.intersectsSphere(sphere)) inside = 1;
      else if (trimShadows && (!direct.shadow.autoUpdate || !sunlight.intersectsSphere(sphere) ||
        (!castsIntoView(sphere, frustum, sunDirection) &&
          !rear?.views.some(v => castsIntoView(sphere, v.frustum, sunDirection))))) inside = -1;
      changed ||= shown[i] !== inside;
      shown[i] = inside;
      if (inside === 3) reflected++;
      if (inside >= 2) visible++;
      if (inside >= 1) beam++;
      if (inside >= 0) casters++;
    }
    // A mobile reflection can only see the mirror prefixes. When even
    // the shadow prefix is empty, skip all draws for this variant.
    if (mobile) mesh.visible = casters > 0;
    if (!changed) return false;
    if (rebuild) {
      matrices.set(matrix.subarray(0,total*16));
      colours.set(tint.subarray(0,total*3));
    }
    if (!mesh.visible) return false;
    let mirror = 0, front = reflected, headlight = visible, shadow = beam, back = casters;
    for (let i=0; i<total; i++) {
      const to = shown[i] === 3 ? mirror++ : shown[i] === 2 ? front++ :
        shown[i] === 1 ? headlight++ : shown[i] === 0 ? shadow++ : back++;
      for (let j=0; j<16; j++) matrix[16*to+j] = matrices[16*i+j];
      for (let j=0; j<3; j++) tint[3*to+j] = colours[3*i+j];
    }
    return true;
  };
}

// Render eight different aspects of each model once. Far silhouettes keep
// individual branch gaps without shipping another map or adding draw calls.
async function treeline(world: World, forms: Form[], bark: THREE.Material, leaf: THREE.Material) {
  const { renderer } = world;
  const unit = profilePixelsPerMetre(world.mobile);
  const target = new THREE.WebGLRenderTarget(unit*12*varieties, unit*16*profiles, {
    generateMipmaps: true,
    minFilter: THREE.LinearMipmapLinearFilter,
    colorSpace: THREE.SRGBColorSpace,
  });
  const scene = new THREE.Scene();
  const lens = new THREE.OrthographicCamera(0, 12*varieties, 16*profiles-2, -2, 1, 40);
  lens.position.z = 20;
  // Bake only diffuse sky response and the sprays' own occlusion. A
  // directional light baked here always lights the same side of the
  // screen, even at sunset or on a slope hidden behind the ridge.
  scene.add(new THREE.HemisphereLight(0xffffff, 0xb9b6ad, Math.PI));
  for (let row=0; row<profiles; row++) for (let i=0; i<varieties; i++) {
    const wood = new THREE.Mesh(forms[i].bark, bark);
    const crown = new THREE.Mesh(forms[i].sprays, leaf);
    wood.position.set(i*12 + 6,row*16,0);
    crown.position.copy(wood.position);
    wood.rotation.y = crown.rotation.y = row*2*Math.PI/profiles;
    scene.add(wood,crown);
  }
  // Compile bark and needles together while the other landscape layers
  // finish. Never hold the atlas framebuffer across an asynchronous wait.
  if (world.mobile && renderer.extensions.has("KHR_parallel_shader_compile")) {
    const previous = renderer.getRenderTarget();
    try {
      let linked: Promise<unknown>;
      try {
        renderer.setRenderTarget(target);
        linked = renderer.compileAsync(scene, lens);
      } finally {
        renderer.setRenderTarget(previous);
      }
      await (world.signal ? abortable(linked, world.signal) : linked);
      world.signal?.throwIfAborted();
    } catch (error) {
      target.dispose();
      throw error;
    }
  }
  const prior = renderer.getRenderTarget();
  const clear = renderer.getClearColor(new THREE.Color());
  const alpha = renderer.getClearAlpha();
  try {
    renderer.setRenderTarget(target);
    // Opaque samples over transparent black give the mip chain colour
    // weighted by actual coverage, including subpixel branches.
    renderer.setClearColor(0x000000, 0);
    renderer.clear();
    renderer.render(scene,lens);
  } finally {
    renderer.setRenderTarget(prior);
    renderer.setClearColor(clear, alpha);
  }
  return target;
}

function atlasPlane(i: number, form: Form) {
  const plane = new THREE.PlaneGeometry(12,16);
  plane.translate(0,6,0);
  const uv = plane.getAttribute("uv");
  // Thousands of distant quads overlap on the hills. Bound every yaw
  // by the horizontal radius, retaining a margin for mip filtering.
  let radiusSq = 0, bottom = 0, top = 0;
  for (const part of [form.bark, form.sprays]) {
    const p = part.getAttribute("position");
    for (let j=0; j<p.count; j++) {
      radiusSq = Math.max(radiusSq,p.getX(j)**2+p.getZ(j)**2);
      bottom = Math.min(bottom,p.getY(j));
      top = Math.max(top,p.getY(j));
    }
  }
  // Needle clusters store only their centres.
  const pad: number = form.sprays.userData.reach ?? 0;
  if (pad) {
    radiusSq = (Math.sqrt(radiusSq)+pad)**2;
    top += pad; bottom -= pad;
  }
  const position = plane.getAttribute("position");
  const width = Math.min(6,Math.sqrt(radiusSq)+.4);
  for (let j=0; j<uv.count; j++) {
    const x = (2*uv.getX(j)-1)*width;
    const y = uv.getY(j) ? Math.min(14,top+.4) : Math.max(-2,bottom-.4);
    position.setXY(j,x,y);
    uv.setXY(j,(i+x/12+.5)/varieties,(y+2)/(16*profiles));
  }
  return plane;
}

// Only terminal sprays flex in the verge breeze. Their bases stay
// attached, and the parent bough casting their shadow stays still.
const needleWind = `
  if (dot(branchOffset,branchOffset) > 0.) {
    // Keep the sprays in place. Growing each cluster out from the
    // junction makes the whole tree appear to unfold as the car nears it.
    float tip = fract(2.*uv.y);
    float phase = dot(instanceMatrix[3].xz,vec2(.84,.47)) + (position.y + branchOffset.y)*.76;
    // Uncover different whorls at different rates. Anchor the phase at
    // the stem so the entire spray follows the same smooth curve.
    vClusterCover = (1. - retreat) * (1. + retreat * fract(phase * 3.17));
    float gust = sin(phase - 1.65*windTime) * smoothstep(0.,1.,windTime);
    vec3 wind = vec3(.019,0.,.011) * mat3(instanceMatrix);
    transformed += wind * (tip*tip*gust*vClusterCover);
  }
`;

function twigProjection(coverage: string) {
  return `
      // Keep the narrow twig profile broadside to this camera. Each pair
      // of points stores the same axis with opposite signs in branchOffset.
      float radius = length(branchOffset);
      if (radius > 0.) {
        vec3 axis = mat3(modelViewMatrix) * (mat3(instanceMatrix) * branchOffset);
        vec3 across = cross(mvPosition.xyz,axis);
        // Light the visible arc of the twig as a cylinder. The stored
        // horizontal normal may point away from the eye after projection.
        vNormal = normalize(cross(across,axis));
        float width = .86 * radius * length(instanceMatrix[0].xz);
        // Exchange subpixel width for fractional sample coverage so that
        // a distant shoot does not alternate between dark dots and gaps.
        float support = max(width, -mvPosition.z*twigPixel/projectionMatrix[1][1]);
        ${coverage} = width/support;
        mvPosition.xyz += across * (support * inversesqrt(max(1e-12, dot(across,across))));
        gl_Position = projectionMatrix * mvPosition;
      }
  `;
}

// Derive fade from the actual camera each frame, even while the list of
// instances stays unchanged. Opaque cutouts keep normal depth testing.
function blendModels(material: THREE.Material, ranges: THREE.Vector3, world: World,
                     boom: { value: boolean }) {
  const prepare = material.onBeforeCompile;
  const tufts: ((shader: THREE.WebGLProgramParametersWithUniforms) => void) | undefined = material.userData.tufts;
  material.onBeforeCompile = function(shader, renderer) {
    prepare.call(this, shader, renderer);
    shader.uniforms.treeRanges = {value:ranges};
    shader.uniforms.viewerEye = {value:world.camera.position};
    shader.uniforms.shadowPhase = {value:world.shadowPhase};
    const shrub = material.transparent && material instanceof THREE.MeshLambertMaterial;
    const needles = !shrub && material instanceof THREE.MeshLambertMaterial;
    const close = shrub || needles || material instanceof THREE.MeshStandardMaterial;
    const profile = material instanceof THREE.MeshBasicMaterial;
    const filtered = world.mobile && (needles || profile);
    if (close) shader.uniforms.onBoom = boom;
    if (needles) shader.uniforms.windTime = world.windTime;
    shader.vertexShader = `
      ${needles ? "uniform float windTime; varying float vClusterCover;" : ""}
      uniform vec3 treeRanges;
      uniform vec3 viewerEye;
      attribute float treeModel;
      ${tufts && needles ? "" : "attribute vec3 branchOffset;"}
      varying float vTreeFade;
    ` + shader.vertexShader.replace("#include <begin_vertex>", `
      #include <begin_vertex>
      float metres = distance(viewerEye.xz, instanceMatrix[3].xz);
      ${needles ? "vClusterCover = 1.;" : ""}
      ${close ? `
      if (treeModel < .5) {
        float retreat = smoothstep(.36*treeRanges.x, treeRanges.x-2., metres);
        ${tufts ? "" : needles ? needleWind : "transformed += branchOffset * retreat;"}
      }` : ""}
      float crossover = smoothstep(-14.,14.,metres-treeRanges.y);
      if (treeModel < 2.5) vTreeFade = crossover - step(1.5,treeModel)
                                     + smoothstep(-58.,-2.,metres-treeRanges.z);
      else if (treeModel < 3.5) vTreeFade = smoothstep(138.,175.,metres);
      else if (treeModel < 4.5) {
        // See taller bushes first. The lower shoots in the same patch
        // emerge later instead of a whole bank changing simultaneously.
        float reach = ${brushRange(world.mobile)}. + 9.*clamp(instanceMatrix[1].y-.45,0.,1.);
        vTreeFade = smoothstep(treeRanges.x-4.,reach,metres);
      }
      // Fine and distant bare crowns share the pine crossover but keep
      // their own soft horizon well beyond the straight into the grove.
      else vTreeFade = crossover - step(5.5,treeModel) + smoothstep(260.,${aspenLimit}.,metres);
      ${world.mobile && close && !needles ? `
      // Taper the wood onto its centreline as the profile fills in.
      // The solid trunk should never turn into a dotted line.
      if (treeModel > .5 && treeModel < 1.5) {
        transformed += branchOffset * (crossover*crossover);
        vTreeFade = 0.;
      }` : ""}
    `);
    const soften = !tufts && revised && !world.mobile && material.alphaToCoverage && (needles || profile);
    if (soften) shader.uniforms.edgeSoftness = edgeSoftness;
    if (needles && !tufts) {
      // Resolve individual fans on the nearest desktop boughs. At
      // driving distances use the usual mip footprint so the needles
      // gather into stable tufts. Phones keep the wider filter.
      shader.fragmentShader = "varying float vClusterCover;\n" + shader.fragmentShader.replace("#include <map_fragment>", `
        ${world.mobile ? `
        float bias = .26 + .34*smoothstep(9.,32.,vViewPosition.z);
        vec4 sampledDiffuseColor = texture2D(map,vMapUv,bias);` : soften ? needleSample : `
        float footprint = .68 + .32*smoothstep(5.,20.,vViewPosition.z);
        vec4 sampledDiffuseColor = textureGrad(map,vMapUv,footprint*dFdx(vMapUv),footprint*dFdy(vMapUv));`}
        diffuseColor *= sampledDiffuseColor;
        diffuseColor.a *= vClusterCover;
      `);
    }
    if (tufts) tufts(shader);
    else if (filtered) {
      // Erode each silhouette from its filtered edges in the overlap,
      // leaving the dense centres intact until their replacements cover
      // them. This also works on phones without multisample coverage.
      shader.fragmentShader = shader.fragmentShader.replace("#include <alphatest_fragment>", `
        float erosion = fade*fade*abs(fade);
        ${profile && !material.alphaToCoverage ? `
        if (fade < 0.) {
          // Fully opaque texels would switch in unison on a single
          // sample. Stagger their thresholds on the baked profile so
          // the pattern follows the tree through the mesh handoff.
          vec2 cell = floor(vMapUv * vec2(textureSize(map,0)));
          float grain = fract(52.9829189 * fract(dot(cell,vec2(.06711056,.00583715))));
          erosion *= 1. + .32*(grain-.5);
        }` : ""}
        float coverage = diffuseColor.a - erosion;
        ${material.alphaToCoverage ? `
        diffuseColor.a = smoothstep(.065,${needles ? ".59" : ".64"},coverage);
        if (diffuseColor.a == 0.) discard;` : `if (coverage < ${needles ? ".342" : ".29"}) discard;`}
      `);
    } else if ((needles || profile) && material.alphaToCoverage) {
      // Filtered mip alpha already measures spray coverage. A second
      // derivative-based threshold changes with subpixel camera motion
      // and can erase a whole fine spray on alternate frames.
      shader.fragmentShader = shader.fragmentShader.replace("#include <alphatest_fragment>", `
        ${revised ? (profile ? crownCoverage : needleCoverage) : `diffuseColor.a = smoothstep(.4*alphaTest, ${profile ? ".69" : ".76"}, diffuseColor.a);`}
        if (diffuseColor.a == 0.) discard;
      `);
    }
    if (soften) shader.fragmentShader = "uniform float edgeSoftness;\n" + shader.fragmentShader;
    // Branches can extend metres beyond the trunk the boom swept past.
    // Mounted cameras and mirrors have no gap to clear. Keep
    // the full silhouettes in the depth maps for sun and headlamp shadows.
    shader.fragmentShader = (close ? "uniform bool onBoom;\n" : "") +
      "varying float vTreeFade; uniform vec2 shadowPhase;\n" +
      shader.fragmentShader.replace("#include <clipping_planes_fragment>", `
        #include <clipping_planes_fragment>
        float fade = vTreeFade;
        ${close ? `
        if (onBoom && vViewPosition.z < 6.8) {
          float across = smoothstep(1.05,2.3,length(vViewPosition.xy));
          float along = smoothstep(4.7,6.8,vViewPosition.z);
          // The nearest needles can pass the boom through sample
          // coverage. Keep complementary pixel masks for the LOD fade.
          ${needles && material.alphaToCoverage && !world.mobile
            ? "diffuseColor.a *= 1.-(1.-across)*(1.-along);"
            : "fade = max(fade,(1.-across)*(1.-along));"}
        }` : ""}
        ${shrub ? "diffuseColor.a *= vShoot * (1. - fade);" : material.transparent ? `
        diffuseColor.a *= 1. - fade*fade;
        if (diffuseColor.a < .05) discard;` : filtered ? "" : `
        if (fade != 0.) {
          vec2 pixel = ${close ? "gl_FragCoord.xy" : shadowPixel(world.mobile)};
          vec3 hash = fract(pixel.xyx * vec3(.1031,.11369,.13787));
          hash += dot(hash,hash.yzx+19.19);
          float mask = fract((hash.x+hash.y)*hash.z);
          if (mask < fade || mask >= 1.+fade) discard;
        }`}
      `);
    if (tufts && filtered) shader.fragmentShader = shader.fragmentShader.replace("cover *= diffuseColor.a;", "cover = cover*diffuseColor.a - fade*fade*abs(fade);");
  };
  material.needsUpdate = true;
}

export async function forest(
  world: World, samples: number, ridge: ReturnType<typeof ridgeShadows>, direct: THREE.DirectionalLight,
  lamp: THREE.SpotLight, boom: { value: boolean },
): Promise<Layer> {
  const bough = grown ? null : world.photo("bough");
  const inventory = await canopyData(world);
  let cells: ReturnType<typeof surveyForest> | undefined;
  const roots = rootOcclusion(world);
  const bark = new THREE.MeshStandardMaterial({
    map: world.texture("bark", "color"), normalMap: world.texture("bark", "normal"),
    roughnessMap: world.texture("bark", "arm"),
    color: 0xd6dcdf, vertexColors: true, normalScale: new THREE.Vector2(1.36,1.35),
  });
  bark.onBeforeCompile = shader => {
    // Keep the scan close to its measured height on both saplings and
    // mature trees. Twist the grain without opening the trunk's UV seam.
    shader.vertexShader = shader.vertexShader.replace("#include <uv_vertex>", `
      #include <uv_vertex>
      #ifdef USE_INSTANCING
        vec2 seed = fract(instanceMatrix[3].xz * vec2(.317, .231));
        float along = uv.y * max(.4,instanceMatrix[1].y);
        vMapUv = seed + vec2(uv.x + along*(seed.x-.5)*.16, along*(.91+.18*seed.y));
        vNormalMapUv = vRoughnessMapUv = vMapUv;
      #endif
    `).replace("#include <begin_vertex>", `
      #include <begin_vertex>
      #ifndef USE_INSTANCING
        // Atlas bake only. Support a narrow leader by a fifth of a texel
        // and horizontal arms by up to half a texel to keep sprays attached.
        transformed += normal * (max(.4,abs(normal.y)) * ${.5/profilePixelsPerMetre(world.mobile)});
      #endif
    `);
    // One filtered sample supplies roughness, plate height and the
    // occlusion of the channels between plates, even in diffuse shade.
    shader.fragmentShader = shader.fragmentShader.replace("#include <map_fragment>", `
      vec3 barkProfile = texture2D(roughnessMap,vRoughnessMapUv).rgb;
      float plate = clamp(2.01*(barkProfile.b-.5) + .81*(barkProfile.r-.86), -.58, .25);
    `).replace("#include <roughnessmap_fragment>", `
      // Let grazing light glint on the exposed plates and scatter in
      // the recessed, porous seams between them.
      float roughnessFactor = roughness * clamp(barkProfile.g - .26*plate, .54, .95);
    `).replace("#include <normal_fragment_maps>", `
      // Slide both colour and normals along the view through the bark
      // plates. Filter at the unperturbed footprint to keep edges stable.
      vec3 ray = normalize(vViewPosition) * tbn;
      float relief = (1.-smoothstep(5.,15.,vViewPosition.z)) * .016 * (barkProfile.b-.5);
      vec2 barkUv = vMapUv + relief * ray.xy / max(.54,ray.z);
      vec2 bx = dFdx(vMapUv), by = dFdy(vMapUv);
      diffuseColor.rgb *= textureGrad(map,barkUv,bx,by).rgb * (1.+plate);
      vec3 grain = textureGrad(normalMap,barkUv,bx,by).rgb * 2.-1.;
      grain.xy *= normalScale;
      normal = normalize(tbn * grain);
    `).replace("#include <aomap_fragment>", `
      reflectedLight.indirectDiffuse *= .11 + .89*barkProfile.r;
      reflectedLight.indirectSpecular *= barkProfile.r;
      reflectedLight.directSpecular *= barkProfile.r;
    `);
  };
  const lowSun = {value:0};
  const leaf = new THREE.MeshLambertMaterial({
    map: bough, color: 0xcbcaca, alphaTest: .40, vertexColors: true,
    side: THREE.DoubleSide, shadowSide: THREE.DoubleSide,
  });
  // A needle tuft has one outward surface normal independent of whether
  // we see the front or the back of its support geometry.
  leaf.onBeforeCompile = shader => {
    shader.uniforms.lowSun = lowSun;
    shader.vertexShader = "varying vec3 vFrost; uniform float lowSun;\n" + shader.vertexShader.replace("#include <uv_vertex>", `
      #include <uv_vertex>
      vFrost = vec3(0.);
      #ifdef USE_INSTANCING
        ${frostLine}
        float top = smoothstep(1.,10.,position.y);
        float facing = .12+.88*smoothstep(.06,.78,normal.y);
        vFrost = vec3(upland,cold*facing*(.26+.74*top),lowSun*upland*(.24+.76*shelf)*(.14+.86*top));
      #endif
    `);
    shader.fragmentShader = "varying vec3 vFrost;\n" + shader.fragmentShader;
    shader.fragmentShader = shader.fragmentShader.replace(
      "#include <normal_fragment_begin>",
      "#include <normal_fragment_begin>\nnormal *= faceDirection;",
    );
    if (revised) return shadeNeedles(shader, world.mobile, samples);
    shader.fragmentShader = shader.fragmentShader.replace("#include <alphatest_fragment>", `
      #include <alphatest_fragment>
      // Distinguish needles from bare wood by the scan's original colour.
      // Only shade the samples that survive the coverage test.
      float needles = smoothstep(-.047,.014,sampledDiffuseColor.g-sampledDiffuseColor.r);
      float tip = fract(vMapUv.y*2.);
      float lum = dot(diffuseColor.rgb,vec3(.2126,.7152,.0722));
      vec3 wax = mix(vec3(.38,.72,1.04),vec3(.63,1.,.84),tip*tip);
      diffuseColor.rgb = mix(diffuseColor.rgb,lum*wax,.48*needles);
      diffuseColor.rgb = mix(diffuseColor.rgb,lum*vec3(.87,1.,1.04)+vec3(.012,.02,.029),vFrost.x*.51*needles);
      // Resolve the individual iced fans in each clump using the scan's
      // unlit needle detail. The deposit thins out towards the gaps.
      float fan = clamp(.65 + 1.62*sampledDiffuseColor.g + .14*sampledDiffuseColor.a, .72, 1.32);
      float frost = vFrost.y*needles*smoothstep(.027,.124,diffuseColor.g)*fan;
      diffuseColor.rgb = mix(diffuseColor.rgb,vec3(.54,.60,.68),.64*frost);
    `).replace("#include <opaque_fragment>", `
      // A little transmitted light opens the shadowed side of a needle tuft.
      #if NUM_DIR_LIGHTS > 0
        float forward = max(0.,-dot(geometryViewDir,directLight.direction));
        float back = max(0.,-dot(normal,directLight.direction));
        // Tips are more translucent than crowded inner needles. Filter
        // transmission through the same terrain and branch shadows as
        // reflected sunlight, and let the fill fall away at night.
        float thin = needles * (1.12 - .75*sampledDiffuseColor.a) * (1. - frost);
        float scatter = thin * (.11 + 1.68*tip) * (.08 + .44*back + .85*pow4(forward));
        // Low sunlight catches the exposed upper sprays on the shelf.
        // The scene's single sun leaves the shadow-filtered incident
        // light in directLight, including on backlit needles.
        float through = vFrost.z * needles * (.18 + .56*back + .26*forward);
        outgoingLight += diffuseColor.rgb * directLight.color *
          (scatter*vec3(.36,.32,.14) + through*vec3(1.34,.76,.17))
          + (vec3(.11,.067,.015) + vFrost.z*vec3(4.42,2.24,.36))*reflectedLight.directDiffuse
          + vec3(.13,.19,.18)*reflectedLight.indirectDiffuse;
        ${world.mobile && samples < 2 ? `
        // A single opaque sample cannot transmit the fraction of sky
        // between needles. Let thinner tufts carry more diffuse fill.
        outgoingLight += reflectedLight.indirectDiffuse * (.14+.72*(1.-sampledDiffuseColor.a))*needles;
        ` : ""}
      #endif
      #include <opaque_fragment>
    `);
  };
  if (revised) {
    leaf.color.set(0xc4c6c0);
    leaf.userData.foliageTaps = 6;
  }
  const tuftAtlas = canopy ? bakeCanopy(world.renderer, world.mobile) : grown ? bakeTufts(world.renderer, world.mobile) : null;
  const tuftShader = (shader: THREE.WebGLProgramParametersWithUniforms) => {
    shader.uniforms.lowSun = lowSun;
    (canopy ? shadeCanopy : shadeTufts)(shader, frostLine);
  };
  if (tuftAtlas) {
    leaf.map = tuftAtlas.colour;
    leaf.color.setRGB(.8, .8, .78);
    // The impostor bake runs before the instanced path is installed.
    leaf.onBeforeCompile = shader => {
      tuftShader(shader);
      if (canopy) expandCanopy(shader, world.mobile, samples, true);
      else expandTufts(shader, world.mobile, samples, true);
    };
    leaf.customProgramCacheKey = () => "tuft-bake";
    leaf.userData.tufts = (shader: THREE.WebGLProgramParametersWithUniforms) => canopy ? expandCanopy(shader, world.mobile, samples) : expandTufts(shader, world.mobile, samples);
  }
  const grow = (i: number, detail: boolean) => canopy ? canopyPine(i, detail, world.mobile, sceneryHabit(world, i)) : grown ? grownPine(i, detail, world.mobile) : pine(i, detail, true, world.mobile, revised);
  const forms = Array.from({ length: varieties }, (_, i) => grow(i, true));
  const shared = forms.map((_, i) => grow(i, false));
  const atlas = await treeline(world, shared, bark, leaf).catch(error => {
    tuftAtlas?.dispose();
    roots.texture.dispose();
    bark.dispose();
    leaf.dispose();
    throw error;
  });
  const crownLight = canopy ? bakeCrownLight(world.renderer, shared, profiles, world.mobile ? 4 : 6, tuftAtlas!.colour) : null;
  if (tuftAtlas) {
    leaf.onBeforeCompile = tuftShader;
    leaf.customProgramCacheKey = () => "tufts";
  }
  const multisampled = samples > 1;
  leaf.alphaToCoverage = multisampled;
  leaf.alphaTest = multisampled ? .22 : .39;
  const distant = new THREE.MeshBasicMaterial({
    map: atlas.texture, alphaTest: multisampled ? .26 : .38, alphaToCoverage: multisampled,
  });
  const sunlight = new THREE.Color();
  distant.onBeforeCompile = shader => {
    // View-dependent silhouettes use the measured position and actual
    // specimen rotation. Interpolate adjacent views to avoid a yaw snap
    // or a different tree appearing when the geometry goes away.
    Object.assign(shader.uniforms, ridge.uniforms, {
      treeLight: { value: sunlight }, treeRay: { value: world.sunDirection },
    });
    if (crownLight) shader.uniforms.crownTransfer = { value: crownLight.texture };
    const varyings = "varying vec4 vProfiles; varying vec3 vTreeSun;\n" + (revised ? crownVaryings : "");
    shader.vertexShader = varyings + `
      uniform sampler2D occluders;
      uniform vec4 ridgeArea;
      uniform vec3 ridgeDecode, treeRay;
    ` + shader.vertexShader.replace("#include <project_vertex>", `
      // The resident ring extends past both ends of the live fade. Drop
      // those quads before the view angle and mountain shadow lookup.
      if (abs(vTreeFade) >= 1.) {
        gl_Position = vec4(2.,2.,2.,1.);
        return;
      }
      vec2 view = normalize(cameraPosition.xz-instanceMatrix[3].xz);
      vec2 axis = normalize(instanceMatrix[2].xz);
      vec2 turn = vec2(dot(view,axis),axis.x*view.y-axis.y*view.x);
      transformed.xz = turn*position.x;
      float angle = atan(turn.y,turn.x);
      float index = fract(angle * .1591549431) * ${profiles}.;
      float row = floor(index);
      ${frostLine}
      vProfiles = vec4(row/${profiles}.,mod(row+1.,${profiles}.)/${profiles}.,
        smoothstep(.12,.88,fract(index)), cold);
      // A single height lookup per vertex places the line of mountain
      // shade across the crown. The upper sprays can still see the sun.
      vec2 cell = (instanceMatrix[3].xz - ridgeArea.xy)/ridgeArea.zw;
      float shade = dot(ridgeDecode,vec3(textureLod(occluders,cell,0.).rg,1.));
      vTreeSun.x = instanceMatrix[3].y + position.y*instanceMatrix[1].y - shade;
      // Rounded silhouette in the local frame of this billboard. Project
      // the live light onto the visible side of the crown in that frame.
      vec2 right = vec2(view.y,-view.x);
      // Carry some of the near needles' transmitted light into the
      // uphill silhouettes when the sun is directly behind the crown.
      float facing = dot(treeRay.xz,view);
      vTreeSun.y = max(.43*facing,-.06*facing) + .22*position.x*dot(treeRay.xz,right)
                 + (.28 + .044*position.y)*treeRay.y;
      // The nearby, individually lit sprays transmit more sky and sun
      // than the baked views. Match their brightness through the overlap
      // and return to the usual response on the distant hills.
      vTreeSun.z = 1. - smoothstep(14.,95.,metres-treeRanges.y);
      ${revised ? crownVertex : ""}
      #include <project_vertex>
    `);
    shader.fragmentShader = varyings + (crownLight ? crownLightPars : "") + "uniform vec3 treeLight;\n" + shader.fragmentShader.replace("#include <map_fragment>", `
      vec4 leftProfile = texture2D(map,vMapUv+vec2(0.,vProfiles.x)${world.mobile ? ",.39" : revised && multisampled ? crownBias : ""});
      vec4 rightProfile = texture2D(map,vMapUv+vec2(0.,vProfiles.y)${world.mobile ? ",.39" : revised && multisampled ? crownBias : ""});
      vec4 crown = mix(leftProfile, rightProfile, vProfiles.z);
      // Test the filtered silhouette before reconstructing colour, ice
      // and sunlight. The colour chunk supplies the instance tint.
      diffuseColor = vec4(1.,1.,1.,crown.a);
    `).replace("#include <alphatest_fragment>", `
      #include <alphatest_fragment>
      // Recover albedo after filtering both views. Weighting the colours
      // by alpha a second time turns thin sunlit tips into dark flecks.
      vec3 rgb = crown.rgb / max(.25,crown.a);
      float top = smoothstep(.17,.74,vMapUv.y*${profiles}.);
      float ice = (.19+.81*top)*vProfiles.w*smoothstep(.017,.107,rgb.g);
      rgb += vec3(.004,.008,.014)*min(1.,vProfiles.w*3.);
      rgb = mix(rgb,vec3(.34,.41,.48),.64*ice);
      ${crownLight ? crownRelight : revised ? crownFragment(profiles) : `float sun = smoothstep(-7.,-1.,vTreeSun.x) * (.21+.79*top)
                * clamp(.22+.75*vTreeSun.y, .06, 1.);
      diffuseColor.rgb *= rgb * (diffuse*(1.+.10*vTreeSun.z) + treeLight*sun*(1.+.23*vTreeSun.z));`}
    `);
  };
  const nearLimit = world.mobile ? 21 : 37;
  const middleLimit = pineMeshRange(world.mobile);
  const farLimit = world.mobile ? 420 : 700;
  const ranges = new THREE.Vector3(nearLimit, middleLimit, farLimit);
  const depth = new THREE.MeshDepthMaterial({depthPacking:THREE.RGBADepthPacking});
  const needleDepth = new THREE.MeshDepthMaterial({
    depthPacking:THREE.RGBADepthPacking, side:THREE.DoubleSide, map:bough, alphaTest:.32,
  });
  // Three applies a .5 shadow cutoff to alpha-to-coverage surfaces. Reuse
  // the needle depth program with independent bark bindings, keeping the
  // opaque trunk material out of the alpha-test path.
  const twigDepth = new THREE.MeshDepthMaterial({
    depthPacking:THREE.RGBADepthPacking, side:THREE.DoubleSide, map:bark.map, alphaTest:.5,
  });
  if (tuftAtlas) {
    needleDepth.map = tuftAtlas.colour;
    needleDepth.userData.tufts = (shader: THREE.WebGLProgramParametersWithUniforms) => canopy ? (expandCanopyShadows(shader, 1.15), sceneryCanopyCaster(world, shader)) : expandTuftShadows(shader, tuftShadowGrowth(world.mobile));
    needleDepth.customProgramCacheKey = () => "tuft-depth";
  }
  blendModels(distant, ranges, world, boom);
  for (const material of [bark,leaf,depth,needleDepth,twigDepth]) {
    blendModels(material,ranges,world,boom);
  }
  const meshes: THREE.InstancedMesh[] = [];
  const matrix = new THREE.Matrix4();
  const color = new THREE.Color();
  function batch(geometry: THREE.BufferGeometry, material: THREE.Material, capacity: number,
                 shadows: boolean, tier = 3) {
    geometry.setAttribute("treeModel", new THREE.InstancedBufferAttribute(
      new Float32Array([tier]), 1, false, capacity));
    if (!geometry.getAttribute("branchOffset")) geometry.setAttribute(
      "branchOffset", new THREE.InstancedBufferAttribute(new Float32Array(3), 3, false, capacity));
    const mesh = new THREE.InstancedMesh(geometry, material, capacity);
    if (shadows) {
      mesh.customDepthMaterial = material === leaf ? needleDepth : material.alphaToCoverage ? twigDepth : depth;
    }
    mesh.count = 0;
    mesh.castShadow = mesh.receiveShadow = shadows;
    // Distant quads frequently sit behind the next hillside. Let opaque
    // terrain reject them before the atlas lookups on both device tiers.
    if (tier === 2) mesh.renderOrder = 3;
    else if (world.mobile && material === leaf) mesh.renderOrder = 2;
    // An instanced bounding sphere reflects the first stand visited.
    // Use a stable far-to-near order for translucent mobile stems so a
    // seek cannot change which overlapping shoots blend first.
    if (world.mobile && material.transparent) {
      const layer = tier === 6 ? -3 : tier === 5 ? -2 : -1;
      mesh.renderOrder = layer + meshes.length / 1024;
    }
    mesh.frustumCulled = false;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.setColorAt(0, color);
    mesh.instanceColor!.setUsage(THREE.DynamicDrawUsage);
    world.scene.add(mesh);
    meshes.push(mesh);
    return mesh;
  }
  function group(model: Form, capacity: number, tier: number) {
    return [batch(model.bark,bark,capacity,true,tier), batch(model.sprays,leaf,capacity,true,tier)];
  }
  const close = forms.map(g => group(g, 96, 0));
  const medium = shared.map(g => group(g, 288, 1));
  // Survey peaks with the padded atlas are under 800 / 2,000 per form.
  const far = shared.map((form,i) => [
    batch(atlasPlane(i,form), distant, world.mobile ? 1536 : 3072, false, 2),
  ]);
  const twigPixel = {value: 0};
  // Even the thickest shrub stems can be narrower than one pixel. Render
  // them as a single translucent pass with the same width compensation
  // as aspen shoots. Keep the ground footprint for these fine shadows.
  const brushPixel = {value: 0};
  let scrubMaterial: THREE.Material = bark;
  if (world.mobile) {
    const shoots = new THREE.MeshLambertMaterial({
      color: 0x674f37, vertexColors: true, side: THREE.DoubleSide,
      transparent: true, opacity: .82, depthWrite: false, forceSinglePass: true,
    });
    shoots.onBeforeCompile = shader => {
      shader.uniforms.twigPixel = brushPixel;
      shader.vertexShader = "varying float vShoot; uniform float twigPixel;\n" + shader.vertexShader
        .replace("#include <project_vertex>", `
          #include <project_vertex>
          vShoot = 1.;
          ${twigProjection("vShoot")}
        `);
      shader.fragmentShader = "varying float vShoot;\n" + shader.fragmentShader;
    };
    blendModels(shoots,ranges,world,boom);
    scrubMaterial = shoots;
  }
  const scrub = [batch(brush(1,world.mobile), scrubMaterial, 288, !world.mobile, 4)];
  scrub[0].receiveShadow = true;
  const ivory = new THREE.MeshStandardMaterial({
    map: world.texture("bark","color"),
    color: 0xdad6c9, vertexColors: true, roughness: .92, alphaToCoverage: multisampled,
    transparent: world.mobile && !multisampled,
    shadowSide: multisampled ? THREE.DoubleSide : null,
    normalMap: world.texture("bark","normal"), normalScale: new THREE.Vector2(.4,.38),
    aoMap: world.texture("bark","arm"),
  });
  ivory.onBeforeCompile = shader => {
    // Stretch the scanned ridges across the bole to pick up the horizontal
    // striations and dark fissures of the thin, light bark.
    shader.uniforms.twigPixel = twigPixel;
    shader.vertexShader = "varying vec4 vBole; uniform float twigPixel;\n" + shader.vertexShader.replace("#include <uv_vertex>", `
      #include <uv_vertex>
      vec2 seed = fract(instanceMatrix[3].xz*vec2(.453,.641));
      float along = uv.y*instanceMatrix[1].y;
      // Broad stains follow the grain. Only the fine ridges turn
      // across the trunk, together with their normals and cavities.
      vMapUv = seed + vec2(uv.x+.092*along,along*1.42);
      vNormalMapUv = vAoMapUv = seed + vec2(along*(4.65 + seed.y), uv.x + .38*along);
      vBole.xy = vec2(uv.x,(2.32+.91*seed.x)*uv.y) + seed*vec2(1.,283.);
      vBole.z = 1.;
      vBole.w = .48+.65*seed.x + .40*dot(normal.xz,2.*seed-1.) - (.64+.4*seed.y)*position.y;
    `).replace("#include <project_vertex>", `
      #include <project_vertex>
      ${twigProjection("vBole.z")}
      if (radius > 0.) vBole.x = -1.;
      ${ivory.transparent ? `
      // On a single-sample target the last few metres of a slim leader
      // can be narrower than one pixel. Use the trunk's actual taper to
      // keep it continuous, reducing opacity in proportion to its width.
      if (radius == 0.) {
        float t = clamp(position.y / 12.,0.,1.);
        float width = (.108*(1.-t*t)+.014)*length(instanceMatrix[0].xz);
        float support = max(width,-mvPosition.z*twigPixel/projectionMatrix[1][1]);
        vec3 along = mat3(modelViewMatrix) * (mat3(instanceMatrix) * vec3(normal.x,0.,normal.z));
        mvPosition.xyz += along * ((support-width)*inversesqrt(max(1e-12,dot(along,along))));
        gl_Position = projectionMatrix * mvPosition;
        vBole.z = width/support;
      }` : ""}
    `);
    shader.fragmentShader = "varying vec4 vBole;\n" + shader.fragmentShader.replace("#include <map_fragment>", `
      diffuseColor.a *= vBole.z;
      ${ivory.transparent ? "if (diffuseColor.a < .06) discard;" : ""}
      float flake = texture2D(map, vMapUv).r;
      vec3 profile = texture2D(aoMap,vAoMapUv).rgb;
      // Rougher, older bark at the foot of a pale stem. The deeper
      // fissures in the scan darken the fine horizontal lenticels.
      float worn = smoothstep(.018,.152,flake);
      float split = 1.-smoothstep(.36,.50,profile.b);
      float age = smoothstep(.19,.85,vBole.w+1.68*(.5-profile.b)+2.4*(.13-flake));
      diffuseColor.rgb *= (.39+.51*worn+.32*(profile.b-.5)) * (1.-(.57-.21*worn)*split)
        * mix(vec3(1.),vec3(.33,.30,.26),age);
      // The discoloured eye and lifted lip left by a shed branch only
      // resolve on broad stems. Skip the scar on all fine twig strips.
      vec2 pixel = fwidth(vBole.xy);
      float visible = 1.-smoothstep(.09,.30,max(pixel.x,pixel.y));
      if (vBole.x >= 0. && visible > 0.) {
        float key = fract(sin(floor(vBole.y)*21.17 + 4.1)*294.53);
        float band = fract(key*7.19);
        float dx = fract(vBole.x + key) - .5;
        float dy = fract(vBole.y) - .31 - key*.36;
        dy -= (1.62+1.76*band)*dx*dx + .15*(flake-.13) + .22*(profile.b-.5) + (key-.46)*.77*dx;
        float knot = length(vec2(dx,dy*(1.55+1.2*band+4.1*abs(dx))))/(.058+.107*key+.025*band);
        float rim = smoothstep(.88,1.15,knot)*(1.-smoothstep(1.24,1.73,knot));
        float inside = 1.-smoothstep(.46,.96,knot);
        diffuseColor.rgb *= 1.-visible*(inside*(.96-.19*split)+rim*(.24+.41*split+.16*(1.-worn)));
      }
    `).replace("#include <roughnessmap_fragment>", `
      float roughnessFactor = roughness + .49*(profile.g-.707) - .07*age;
    `).replace("#include <aomap_fragment>", `
      reflectedLight.indirectDiffuse *= profile.r;
      reflectedLight.indirectSpecular *= profile.r;
    `);
  };
  blendModels(ivory,ranges,world,boom);
  const quaking = grown ? grownAspen : aspen;
  const aspens = [0,1].map(i => [batch(quaking(i,false,world.mobile), ivory, 384, true, 5)]);
  const bareAspens = [0,1].map(i => quaking(i,true));
  const farAspens = bareAspens.map(g => [batch(g, ivory, 384, true, 6)]);
  const others = {
    creek: [[batch(creekTree(0), bark, 64, true)],
            [batch(creekTree(1), bark, 64, true)],
            [batch(bankTree(), bark, 3, true)]],
    brush: [scrub],
  };
  const widths = { aspen: 4.2, creek: 6.6, brush: 1, pine: 6 };
  const heights = { aspen: 12, creek: 10.8, brush: 1, pine: 12 };
  const scale = new THREE.Vector3();
  // Holding a wider ring of cheap atlas quads avoids repacking thousands
  // of trees each time the detailed stand moves by three metres. Include
  // the full diagonal travel from this grid's centre to its furthest corner.
  const atlasStep = 24, padding = Math.ceil(atlasStep * Math.SQRT1_2);
  const atlasExtent = Math.ceil((farLimit+padding)/binSize);
  const localExtent = Math.ceil((aspenLimit+3)/binSize);
  const innerExtent = Math.ceil(178/binSize);
  const groves = new Map<number,Tree[]>();
  const limits = { pine: middleLimit+17, aspen: aspenLimit+3, brush: brushRange(world.mobile)+12, creek: 178 };
  const frustum = new THREE.Frustum();
  const sunVolume = new THREE.Frustum();
  const clip = new THREE.Matrix4();
  const batches = meshes.filter(mesh => mesh.receiveShadow).map(mesh => ({
    mesh, partition: treeVisibility(mesh, world, direct, lamp),
  }));
  // Offset each specimen's grid to spread uploads across successive frames.
  // A seek still fills every required batch before the first draw.
  const atlasBatches = far.map(([mesh],variant) => ({
    mesh, variant, x: NaN, z: NaN, shift: variant * atlasStep / varieties,
  }));
  const nearby: Tree[] = [];
  const variety = canopy ? sceneryForest(world) : null;
  function upload(mesh: THREE.InstancedMesh) {
    if (!mesh.count) return;
    for (const attr of [mesh.instanceMatrix, mesh.instanceColor!]) {
      attr.clearUpdateRanges();
      attr.addUpdateRange(0, mesh.count*attr.itemSize);
      attr.needsUpdate = true;
    }
  }
  function instance(lod: THREE.InstancedMesh[]) {
    for (const mesh of lod) {
      if (mesh.count >= mesh.instanceMatrix.count) continue;
      mesh.setMatrixAt(mesh.count, matrix);
      mesh.setColorAt(mesh.count, color);
      mesh.count++;
    }
  }
  function place(tree: Tree) {
    const {x,y,z,h,w,angle,species,tint,hue,lean} = tree;
    const width = w/widths[species];
    scale.set(width, h/heights[species], width);
    color.setRGB(tint*(1+.27*hue), .21+tint*.77, (.39+tint*.60)*(1-.51*hue));
    matrix.makeRotationY(angle).scale(scale).setPosition(x,y,z);
    matrix.elements[4] = scale.y*lean;
    matrix.elements[6] = scale.y*hue*.081;
    return variety?.apply(tree, matrix, color);
  }
  const wide = handoffCasters(world, direct, await canopyShadow(world), canopy ? tuftAtlas!.colour : null, [
    ...shared.map((g, variant) => ({ species: "pine", variant, parts: [{ geometry: g.sprays, needles: true }, { geometry: g.bark, needles: false }] })),
    ...bareAspens.map((geometry, variant) => ({ species: "aspen", variant, parts: [{ geometry, needles: false }] })),
    ...others.creek.map(([mesh], variant) => ({ species: "creek", variant, parts: [{ geometry: mesh.geometry, needles: false }] })),
  ], tree => { place(tree); return matrix; });
  void wide?.prepare().catch(() => {});
  function populate(cells: ReturnType<typeof surveyForest>, cx: number, cz: number, profile = -1) {
    const key = bucket(cx,cz);
    const atlasOnly = profile >= 0;
    const extent = atlasOnly ? atlasExtent : localExtent;
    for (let a=-extent; a<=extent; a++) {
      for (let b=-extent; b<=extent; b++) {
        const bins = atlasOnly || (Math.abs(a) <= innerExtent && Math.abs(b) <= innerExtent) ? cells : groves;
        const cell = bins.get(key+a+b*65536);
        if (!cell) continue;
        for (const tree of cell) {
          if (atlasOnly && tree.variant !== profile) continue;
          const {x,z,species,variant} = tree;
          const dx = cx-x, dz = cz-z;
          const d2 = dx*dx + dz*dz;
          if (atlasOnly) {
            if (species !== "pine" || d2 < (middleLimit-14-padding)**2 || d2 > (farLimit+padding)**2) continue;
          } else {
            const limit = limits[species];
            if (d2 > limit*limit) continue;
            if (d2 <= 72*72) nearby.push(tree);
          }
          const sapling = place(tree);
          if (atlasOnly) instance(far[variant]);
          else if (species === "aspen") {
            if (d2 < (middleLimit+17)**2) instance(aspens[variant]);
            if (d2 > (middleLimit-17)**2) instance(farAspens[variant]);
          } else if (species !== "pine") instance(others[species][variant]);
          else instance(d2 < (nearLimit+1)**2 && !sapling ? close[variant] : medium[variant]);
        }
      }
    }
  }
  let previousX = NaN, previousZ = NaN;
  return {
    update(_s, rear, cut) {
      // Build the spatial index during shader compilation, before the first drive.
      if (!cells) {
        cells = surveyForest(world, inventory);
        variety?.prepare(cells);
        // Only bare aspens need the wider search beyond the local stand.
        for (const [key, trees] of cells) {
          if (trees.some(tree => tree.species === "aspen")) groves.set(key,trees);
        }
      }
      if (revised) followDensity();
      if (world.mobile) brushPixel.value = 1.6/world.renderer.domElement.height;
      if (multisampled || world.mobile) {
        twigPixel.value = (multisampled ? .8 : 1.28)/world.renderer.domElement.height;
      }
      if (canopy) canopySun.value.copy(world.sunDirection);
      const elevation = world.sky.sun.y;
      lowSun.value = THREE.MathUtils.smoothstep(elevation,0,.035) *
        (1-THREE.MathUtils.smoothstep(elevation,.12,.47));
      distant.color.setScalar(.30 * world.scene.environmentIntensity);
      sunlight.copy(direct.color).multiplyScalar(direct.intensity / Math.PI);
      const camera = world.camera.position;
      // Follow the eye even outside the surveyed corridor. A fixed grid
      // limits the maximum diagonal offset to 2.13 m, within the 3 m
      // overlap at each tier. Fades and shadows still use the live eye.
      const cx = 3*Math.round(camera.x/3), cz = 3*Math.round(camera.z/3);
      wide?.update(cells, cut);
      const rebuild = cx !== previousX || cz !== previousZ;
      previousX = cx;
      previousZ = cz;
      if (rebuild) {
        nearby.length = 0;
        for (const {mesh} of batches) mesh.count = 0;
        populate(cells,cx,cz);
      }
      for (const profile of atlasBatches) {
        const {mesh,shift,variant} = profile;
        const ax = atlasStep*Math.round((camera.x-shift)/atlasStep)+shift;
        const az = atlasStep*Math.round((camera.z+shift)/atlasStep)-shift;
        if (ax === profile.x && az === profile.z) continue;
        profile.x = ax;
        profile.z = az;
        mesh.count = 0;
        populate(cells,ax,az,variant);
        mesh.visible = mesh.count > 0;
        upload(mesh);
      }
      // Reuse the contact candidates between grid crossings. The map
      // still follows the eye, including the brush's exact mesh fade.
      if (roots.reset(camera.x, camera.z, rear)) {
        for (const { x, z, w, h, species } of nearby) {
          const shrub = species === "brush";
          const falloff = shrub ? 1-THREE.MathUtils.smoothstep(
            Math.hypot(camera.x-x,camera.z-z),nearLimit-4,brushReach(world.mobile,h)) : 1;
          if (falloff > 0) roots.stamp(x,z, shrub ? w*.78 : w*.34, shrub ? .65*falloff : .98);
        }
      }
      frustum.setFromProjectionMatrix(clip.multiplyMatrices(
        world.camera.projectionMatrix, world.camera.matrixWorldInverse));
      // The lighting layer has positioned the sun. Derive this frame's
      // snapped shadow volume without changing Three's live depth camera.
      clip.identity().lookAt(direct.position,direct.target.position,direct.up).setPosition(direct.position).invert();
      sunVolume.setFromProjectionMatrix(clip.premultiply(direct.shadow.camera.projectionMatrix));
      for (const {mesh, partition} of batches) {
        mesh.visible = mesh.count > 0;
        if (partition(frustum, sunVolume, rebuild, rear)) upload(mesh);
      }
    },
    dispose() {
      depth.dispose();
      needleDepth.dispose();
      twigDepth.dispose();
      atlas.dispose();
      tuftAtlas?.dispose();
      crownLight?.dispose();
      roots.texture.dispose();
      wide?.dispose();
    },
  };
}
