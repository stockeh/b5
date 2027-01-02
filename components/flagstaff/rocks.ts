import { loadSceneryRock, sceneryRock } from "./r5/scenery-stone";
import { cliffShader } from "./terrain-material";
import { outcropShader } from "./terrain-gfx";
import { landformStone } from "./landform-gfx";
import { landform } from "./landform-switch";
import { lodReady, middleRock } from "./landform-lod";
import { morphRocks, nestedMiddle, rockMorphOn } from "./r5/popping-rocks";
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { MeshoptSimplifier } from "three/addons/libs/meshopt_simplifier.module.js";
import { mergeVertices } from "three/addons/utils/BufferGeometryUtils.js";
import { onSideRoad } from "./road-junctions";
import { rootOcclusion } from "./forest-shadows";
import { gradeRoad, snowCover } from "./terrain-grade";
import { roadBank } from "./road-bank";
import { castsIntoView, shadowPixel } from "./shadow-grid";
import type { Layer, World } from "./world";
import { bakedAsset, bakedRockLod } from "./baked-assets";

// Keep a single copy of positions, normals and baked occlusion. Distant
// surfaces retain the hard seams, while depth alone can collapse them.
function reducedRock(source: THREE.BufferGeometry, shadow: boolean) {
  const { index, attributes: { position } } = source;
  if (!MeshoptSimplifier.supported || !index || !(position instanceof THREE.BufferAttribute) ||
      !(position.array instanceof Float32Array)) return source;
  const [indices] = MeshoptSimplifier.simplify(
    new Uint32Array(index.array), position.array, 3,
    3 * Math.floor(index.count / 15), shadow ? .025 : .012, shadow ? ["Permissive"] : [],
  );
  const geometry = new THREE.BufferGeometry();
  for (const [name, attribute] of Object.entries(source.attributes)) geometry.setAttribute(name, attribute);
  geometry.setIndex(new THREE.BufferAttribute(position.count < 65536 ? new Uint16Array(indices) : indices, 1));
  geometry.boundingSphere = source.boundingSphere;
  geometry.boundingBox = source.boundingBox;
  return geometry;
}

export async function outcrops(world: World, lamp?: THREE.SpotLight, direct?: THREE.DirectionalLight): Promise<Layer> {
  const stone = loadSceneryRock(world);
  const path = bakedAsset("/flagstaff/rocks.glb");
  const { request = fetch, signal } = world;
  const response = await request(path, { signal });
  if (!response.ok) throw new Error(`Could not load ${path} (${response.status})`);
  const { scene } = await new GLTFLoader().parseAsync(await response.arrayBuffer(), "/flagstaff/");
  if (world.mobile) await MeshoptSimplifier.ready;
  else if (landform) await lodReady();
  signal?.throwIfAborted();
  type Block = {
    matrix: THREE.Matrix4;
    tint: THREE.Color;
    kind: number;
    radius: number;
    retention: number;
    bank: number;
    height: number;
    toe?: number;
  };
  const cells = new Map<number, Block[]>();
  const tile = (x: number, z: number) => Math.floor(x / 64) + 65536 * Math.floor(z / 64);
  const material = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: world.texture("rock", "color"),
    normalMap: world.texture("rock", "normal"),
    vertexColors: true,
    roughnessMap: world.texture("rock", "arm"),
  });
  material.onBeforeCompile = (shader) => {
    shader.uniforms.wetness = world.wetness;
    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        `
        #include <common>
        attribute vec4 retention;
        varying vec3 vStonePosition;
        varying vec3 vStoneNormal;
        varying vec4 vExposure;
      `,
      )
      .replace(
        "#include <project_vertex>",
        `
        #include <project_vertex>
        vec3 offset = mat3(instanceMatrix) * transformed;
        vStonePosition = instanceMatrix[3].xyz + offset;
        // The cut rises along the block's local depth. Measure the gap
        // to this tangent plane in metres, even on a tilted or thin flake.
        float rise = 8.*retention.z;
        vec2 slope = -rise*normalize(instanceMatrix[2].xz);
        vec3 bank = vec3(slope.x,1.,slope.y)*inversesqrt(1.+rise*rise);
        float gap = dot(offset,bank) + 8.*retention.w*bank.y;
        // The tall fins pivot well above the soil and have baked occlusion.
        float contact = 1.-smoothstep(3.8,6.2,abs(instanceMatrix[1].y));
        // Soften the lighting seam into the surrounding weathered slope.
        vec3 stone = transpose(mat3(viewMatrix)) * normalize(transformedNormal);
        vStoneNormal = mix(stone,bank,.39*contact*(1.-smoothstep(-.04,.28,gap)));
        vExposure = vec4(retention.x, gap, retention.y, contact);
      `,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `
        #include <common>
        uniform float wetness;
        varying vec3 vStonePosition;
        varying vec3 vStoneNormal;
        varying vec4 vExposure;
        ${landformStone(outcropShader(cliffShader))}
      `,
      )
      .replace(
        "#include <map_fragment>",
        `
        // Dither only distant silhouettes. Keeping depth writes on works
        // with either a multisampled target or a single-sample phone.
        if (vExposure.z < 1. && cliffHash(floor(gl_FragCoord.xy)) >= vExposure.z) discard;
        vec3 surface = normalize(vStoneNormal);
        vec3 q = cliffCoords(vStonePosition);
        vec3 qx = dFdx(q), qy = dFdy(q);
        // Recover the flat face in camera space. Millimetre differences
        // can round to zero at the far end of the survey in world space.
        vec3 face = cross(dFdx(vViewPosition),dFdy(vViewPosition));
        vec3 plane = dot(face,face) > 0. ? normalize(face)*mat3(viewMatrix) : surface;
        // Avoid projecting the smooth normal along a steeply cut face.
        float alignment = smoothstep(.2,.87,dot(plane,surface));
        vec3 weights = cliffWeights(normalize(mix(plane,surface,alignment)));
        vec3 arm = triSample(roughnessMap,q,weights,qx,qy);
        // The scan's height and cavity channels share one mip footprint.
        // Keep the grains legible in shade and collect snow in their hollows.
        float grain = clamp((arm.r-.887)*2.35 + (arm.b-.5)*.48, -.42, .24);
        float grit = clamp(.5 + 1.5*grain,0.,1.);
        float exposed = surface.y - .28*(grit-.5) - .31*(arm.b-.5);
        float snow = smoothstep(.41,.84,vExposure.x) * smoothstep(.47,.86,exposed);
        // Connect eroded bands across adjacent blocks along the same dip
        // as the terrain. The scanned height breaks up their edges.
        const vec3 dip = vec3(-.24,.61,-.39);
        float bed = dot(vStonePosition,dip);
        float joint = dot(vStonePosition,vec3(.74,-.18,.65));
        float band = field(vec2(2.3*bed,.48*joint)) + .12*(arm.b-.5);
        float wash = smoothstep(.39,.92,band + .19*(grit-.5));
        // Silt and water climb into recesses near the actual soil line.
        float seamHeight = vExposure.y + .08*(arm.b-.5) + .06*(wash-.5);
        float foot = vExposure.w*(1.-smoothstep(-.05,.11,seamHeight));
        // Snow thaws against damp earth. A buried slab with just a few
        // centimetres exposed should not leave a solid white shard here.
        snow *= 1.-smoothstep(.025,.32,foot);
        float damp = max(wetness,vExposure.w*(1.-smoothstep(-.09,.27,seamHeight))*(.31+.45*wash));
        q += cliffOffset(surfaceRay(vViewPosition,surface),arm.b);
        vec3 fracture;
        vec3 granite = cliffColor(map,vStonePosition,q,weights,qx,qy,fracture);
        granite *= 1. + grain;
        granite *= (1.-.32*damp) * (1.-.14*wash) * (1.-.16*foot);
        diffuseColor.rgb *= mix(granite,vec3(.76,.79,.84)*(.89+.17*grit),snow);
      `,
      )
      .replace(
        "#include <roughnessmap_fragment>",
        `
        float roughnessFactor = mix(clamp(arm.g-.27*damp-.45*grain+.07*foot,.36,.96),.88,snow);
      `,
      )
      .replace(
        "#include <normal_fragment_maps>",
        `
        // Sample the normal scan in the same local projections as albedo.
        vec3 relief = fracture + dip*(.3*(band-.5));
        if (weights.x > 0.) relief.zy += (textureGrad(normalMap,q.zy,qx.zy,qy.zy).rg*2.-1.) * weights.x;
        if (weights.y > 0.) relief.xz += (textureGrad(normalMap,q.xz,qx.xz,qy.xz).rg*2.-1.) * weights.y;
        if (weights.z > 0.) relief.xy += (textureGrad(normalMap,q.xy,qx.xy,qy.xy).rg*2.-1.) * weights.z;
        relief -= surface * dot(surface,relief);
        vec3 facet = mix(surface,plane,(.36+.22*wash)*(1.-snow)*(1.-.62*foot));
        normal = normalize(mat3(viewMatrix)*(facet + relief*(.96-.68*snow)));
      `,
      )
      .replace(
        "#include <aomap_fragment>",
        `
        reflectedLight.indirectDiffuse *= mix((.27+.73*arm.r)*(1.-.21*foot),1.,snow);
        reflectedLight.indirectSpecular *= mix((.48+.52*arm.r)*(1.-.40*foot),1.,snow);
      `,
      );
  };
  await sceneryRock(world, material, stone);
  const ground = gradeRoad(world);
  // Scale after sampling so blocks elsewhere keep their placement.
  function outcropScale(hit: ReturnType<World["nearest"]>) {
    if (!hit) return 1;
    if (hit.lateral <= 0) return 1;
    // The uphill 12:22 pan resolves a loose, wooded bank above the snow line.
    return 0.18 + 0.82 * THREE.MathUtils.smoothstep(Math.abs(hit.s - 7333), 10, 21);
  }
  const obj = new THREE.Object3D();
  let seed = 106551;
  const rand = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  // Rock2 is only .61 as tall as it is wide. Limit it to a 2.6:1 aspect
  // to avoid compressing its deep clefts into rows of identical plates.
  // Keep the single random draw so every surveyed anchor stays fixed.
  function pickShape() {
    const index = rand() * 4;
    if (index >= 2 && index < 3 && obj.scale.x > 2.6 * .61 * obj.scale.y)
      return index < 2.5 ? 0 : 3;
    return Math.floor(index);
  }
  // Survey the exposed ribs across the entire corridor. Keep the joints
  // coherent within each ledge, including where the road doubles back.
  const visited = new Set<number>();
  for (let s = 0; s < world.length; s += 1.75) {
    const p = world.sample(s);
    for (let offset = -74; offset <= 74; offset += 1.8) {
      if (Math.abs(offset) < 4.8) continue;
      const ix = Math.round((p.x - p.dz * offset) / 1.95);
      const iz = Math.round((p.z + p.dx * offset) / 1.95);
      surveyCell(ix, iz);
    }
  }
  // The eastern escarpment is visible beyond the road corridor from
  // Gregory Canyon. Preserve its outcrops against the opening skyline.
  for (let ix = -12; ix <= 80; ix++) for (let iz = 905; iz <= 1160; iz++) surveyCell(ix, iz);
  function surveyCell(ix: number, iz: number) {
    const key = ix + iz * 65536;
    if (visited.has(key)) return;
    visited.add(key);
    const x = (ix + rand() * 0.8) * 1.95,
      z = (iz + rand() * 0.8) * 1.95;
    const y = world.height(x, z);
    const e = world.height(x + 1, z),
      w = world.height(x - 1, z);
    const n = world.height(x, z - 1),
      south = world.height(x, z + 1);
    const dx = (e - w) * 0.5,
      dz = (south - n) * 0.5;
    const slope = Math.sqrt(dx * dx + dz * dz);
    const ledge = y - (e + w + n + south) * 0.25;
    const escarpment = x > -24 && x < 156 && z > 1760 && z < 2262;
    if (slope + 2 * ledge < (escarpment ? 0.57 : 0.67) + rand() * 0.32 || onSideRoad(x, z, 2))
      return;
    const size = Math.min(5.2, 1.6 * slope + 1.1 * Math.abs(ledge)) * (0.64 + rand() * 0.7);
    const hit = world.nearest(x, z);
    if (hit && hit.distance < 4.58 + 0.95 * size) return;
    const face = Math.atan2(dx, dz) + 0.12 * Math.cos(0.12 * x + 0.06 * z);
    const cool = rand() * 0.25;
    const count = slope > 1.0 ? 3 : 1;
    const base = ground(x, z);
    const cell = tile(x, z);
    const retention = snowCover(world, x, y, z);
    if (!cells.has(cell)) cells.set(cell, []);
    for (let k = 0; k < count; k++) {
      const r = size * (k ? rand() * 0.6 + 0.25 : 1) * outcropScale(hit);
      const inset = k ? 0.22 * size : 0;
      const along = k ? (k - 1.5) * size * (rand() + 0.5) : 0;
      const u = x + Math.cos(face) * along - Math.sin(face) * inset;
      const v = z - Math.sin(face) * along - Math.cos(face) * inset;
      const buried = THREE.MathUtils.smoothstep(retention, 0.54, 0.86);
      const soil = k ? ground(u, v) : base;
      obj.position.set(u, Math.min(base, soil) - r * 0.26 - buried * 0.24, v);
      obj.rotation.set(0.16 + rand() * 0.18, face + rand() * 0.25, -0.22 + rand() * 0.37, "YXZ");
      // Where the surveyed ledge widens, let thin slabs break the face.
      const slab = 0.5 + 0.5 * Math.sin(0.43 * x + 0.17 * z + 0.05 * y);
      obj.scale.set(
        r * (0.72 + rand() * 0.78 + 0.33 * slab),
        r * (0.61 + rand() * 0.87 - 0.23 * slab),
        r * (0.56 + rand() * 0.46),
      );
      obj.updateMatrix();
      const tint = new THREE.Color(1, 0.94 + cool * 0.32, 0.94 + cool * 0.63).multiplyScalar(
        0.83 + rand() * 0.31,
      );
      const kind = pickShape();
      // The downhill landmarks below replace scattered blocks on the
      // tall face. Leave loose fragments along the foot, and clear the
      // three surveyed stems at the edges of the reconstructed ledges.
      // Keep all random draws above this filter so other sites stay fixed.
      if (hit && hit.lateral < -6.8 && hit.s > 763 && hit.s < 791) continue;
      const reach = (.9 * r + .35) ** 2;
      if ((u-40.25)**2 + (v-1782.5)**2 < reach ||
          (u+183)**2 + (v-1630.25)**2 < reach ||
          (u+1011.5)**2 + (v-2259.25)**2 < reach) continue;
      cells.get(cell)!.push({
        matrix: obj.matrix.clone(),
        tint, kind,
        radius: r,
        retention,
        bank: slope,
        height: obj.position.y - soil,
      });
    }
  }
  // At the base of a steep cut the grade interpolator bridges a ditch
  // and the first measured bench. Expose narrow bedding planes along it
  // without carrying a full boulder across the shoulder.
  for (let s = 0; s < world.length; s += 0.8 + rand() * 1.9) {
    const p = world.sample(s);
    for (const side of [-1, 1]) {
      const nx = -side * p.dz,
        nz = side * p.dx;
      const rise = world.height(p.x + nx * 6.45, p.z + nz * 6.45) - p.y;
      if (rise < 1.05 || rand() > 0.14 + 0.19 * rise) continue;
      const depth = 5.22 + 1.48 * rand();
      const x = p.x + nx * depth,
        z = p.z + nz * depth;
      const hit = world.nearest(x, z);
      if (!hit || hit.distance < 5.2 || onSideRoad(x, z, 1.4)) continue;
      const y = ground(x, z, hit);
      const bank = ground(x + .5*nx, z + .5*nz) - ground(x - .5*nx, z - .5*nz);
      const size = Math.min(1.85, rise * 0.67) * (0.67 + 0.54 * rand());
      const cell = tile(x, z);
      if (!cells.has(cell)) cells.set(cell, []);
      const retention = snowCover(world, x, y, z);
      const lean = 0.46 * Math.cos(p.y * 0.25 + s * 0.021);
      const pieces = rise > 2.1 ? 3 : 1;
      for (let k = 0; k < pieces; k++) {
        const r = size * (k === 0 ? 1 : 0.34 + rand() * 0.52) * outcropScale(hit);
        const offset = k ? (1.5 - k) * size * 0.72 : 0;
        const u = x + p.dx * offset, v = z + p.dz * offset;
        const soil = k ? ground(u, v) : y;
        obj.position.set(u, Math.min(y + offset * lean, soil) -
          r * (k ? 0.38 : 0.18) - 0.19 * retention, v);
        obj.rotation.set(
          0.28 + rand() * 0.31,
          Math.atan2(nx, nz) + 0.12 * (rand() - 0.5),
          -side * lean,
          "YXZ",
        );
        obj.scale.set(
          r * (1.05 + 0.75 * rand()),
          r * (0.78 + rand() * 0.64),
          r * (0.32 + 0.13 * rand()),
        );
        obj.updateMatrix();
        cells.get(cell)!.push({
          matrix: obj.matrix.clone(),
          tint: new THREE.Color(0.96, 0.98, 1).multiplyScalar(0.69 + 0.39 * rand()),
          kind: pickShape(),
          radius: r,
          retention,
          bank,
          height: obj.position.y - soil,
        });
      }
    }
  }
  // Larger blocks resolved in the second set of reference frames. The
  // metre grid records their bench but rounds off the vertical faces.
  // Along road, right of centre, shape, width, height, depth, rake and
  // optional pivot height above the road for the downhill landmarks.
  for (const [s, lateral, kind, width, height, depth, rake, lift] of [
    [737.4, 5.72, 3, 3.1, 2.72, 2.61, -0.21],
    [738.8, 5.68, 0, 1.35, 1.55, 1.46, 0.34],
    [2429, -5.32, 1, 2.81, 2.2, 2.3, 0.27],
    [2433, -5.59, 3, 3.44, 2.68, 2.5, -0.16],
    [2546.1, 5.85, 0, 3.72, 4.22, 3.1, -0.18],
    [2549.8, 4.91, 1, 1.34, 0.86, 1.36, 0.11],
    [2552.6, 4.78, 3, 0.91, 0.67, 0.91, 0.27],
    [4689.7, 6.42, 1, 3.96, 4.01, 3.31, 0.41],
    // Loose flakes where the main blocks meet the gravel.
    [2427.84, -4.92, 3, .39, .16, .32, -.08],
    [2428.17, -4.69, 0, .26, .15, .35, .11],
    [2430.17, -4.72, 3, .49, .15, .34, .12],
    [2544.98, 5.12, 0, .47, .18, .4, .17],
    [2545.41, 4.75, 1, .32, .14, .32, -.22],
    [4688.26, 5.71, 0, .53, .18, .48, .15],
    [4688.66, 5.52, 1, .41, .14, .32, -.16],
    [4688.91, 5.31, 0, .21, .12, .18, .13],
    [4690.16, 5.34, 3, .39, .16, .34, .09],
    // Downhill reference 4:08, behind the first long guardrail.
    [4515.2, 8.22, 1, 5.4, 9.6, 5.2, -.29, 2.14],
    [4511.5, 8.04, 3, 5.7, 8.7, 4.9, -.4, 2.36],
    [4506.9, 8.31, 0, 7.1, 9.4, 5.5, -.34, 2.42],
    // The split red rib opposite the short rail at 9:13. The DEM
    // resolves the shoulder and high back of this ledge, but not its lip.
    [1532.1, 8.94, 0, 6.4, 8.7, 5.5, .31, 2.04],
    [1529.3, 9.48, 1, 5.2, 6.7, 6.5, .22, 2.05],
    [1527.5, 8.63, 0, 3.1, 5.8, 4.1, -.12, 1.59],
    [1529.6, 7.91, 3, 4.15, 3.84, 3.95, .12, .59],
    // At 10:23 the face switches sides. We see the tall fins nearly
    // edge-on across the gully, above the thinner fragments by the ditch.
    [833.9, -8.3, 3, 6.8, 8.6, 5.9, .38, 2.3],
    [829.1, -8.4, 1, 5.8, 8.5, 6.1, .33, 2.05],
    [787.6, -8.7, 1, 7.8, 15.6, 8.6, .37, 5.7],
    [781.1, -8.55, 3, 8.1, 18.7, 8.9, .42, 6.4],
    [774.4, -9.13, 1, 8.3, 19.1, 9.5, .32, 6.9],
    [768.1, -9.24, 0, 8.9, 18.6, 8.7, .47, 6.1],
    [781.3, -14.51, 1, 8.7, 16.2, 7.1, .36, 19.8],
    [773.2, -14.34, 3, 8.3, 21.5, 8.7, .44, 21.7],
    [766.1, -15.16, 1, 6.8, 17.4, 7.1, .38, 19.9],
  ]) {
    const p = world.sample(s);
    const x = p.x - lateral * p.dz,
      z = p.z + lateral * p.dx;
    const y = ground(x, z);
    obj.position.set(x, lift === undefined ? Math.max(p.y - 0.61, Math.min(y, p.y + 0.32)) : p.y + lift, z);
    obj.scale.set(width, height, depth);
    obj.rotation.set(lift === undefined ? .18 : .27 * Math.sign(lateral), Math.atan2(-p.dz, p.dx), rake, "YXZ");
    const flake = height < .3;
    if (flake) obj.rotation.y += 3.7*rake;
    obj.updateMatrix();
    const index = tile(x, z);
    if (!cells.has(index)) cells.set(index, []);
    cells.get(index)!.push({
      matrix: obj.matrix.clone(),
      tint: flake ? new THREE.Color(.87, .94, .99) :
        lift === undefined ? new THREE.Color(1.15, 1.37, 1.48) : new THREE.Color(1.35, 1.27, 1.26),
      kind,
      radius: Math.max(width, height),
      retention: snowCover(world, x, y, z),
      bank: ground(x - .5*p.dz, z + .5*p.dx) - ground(x + .5*p.dz, z - .5*p.dx),
      height: obj.position.y - y,
      toe: lift === undefined ? .26 * Math.sign(lateral) : 0,
    });
  }
  // Preserve the survey boundary used by blender-houses.mjs. Allocate a
  // slot for every outcrop so the largest cut never evicts another block.
  const capacity = [0, 0, 0, 0];
  for (const blocks of cells.values()) for (const rock of blocks) capacity[rock.kind]++;

  const depth = new THREE.MeshDepthMaterial();
  depth.onBeforeCompile = (shader) => {
    shader.uniforms.rockEye = { value: world.camera.position };
    shader.uniforms.shadowPhase = { value: world.shadowPhase };
    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        `
        #include <common>
        uniform vec3 rockEye;
        varying float shadowCover;
      `,
      )
      .replace(
        "#include <project_vertex>",
        `
        #include <project_vertex>
        float metres = distance(instanceMatrix[3].xyz,rockEye);
        shadowCover = 1. - smoothstep(58., 84., metres);
      `,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `
        #include <common>
        varying float shadowCover;
        uniform vec2 shadowPhase;
      `,
      )
      .replace(
        "#include <clipping_planes_fragment>",
        `
        #include <clipping_planes_fragment>
        // A soft contact transition through the existing PCF kernel.
        float noise = fract(52.9829189*fract(dot(${shadowPixel(world.mobile)},vec2(.06711056,.00583715))));
        if (noise >= shadowCover) discard;
      `,
      );
  };
  function surfaceBatch(geometry: THREE.BufferGeometry, count: number, name: string) {
    // Store the bank gradient and vertical offset in the same eight
    // bytes as the original two floats. Coverage keeps 15 bits.
    const surface = new THREE.InstancedBufferAttribute(new Int16Array(count * 4), 4, true);
    geometry.setAttribute("retention", surface);
    const mesh = new THREE.InstancedMesh(geometry, material, count);
    mesh.name = name;
    mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(count * 3), 3);
    const attributes = [mesh.instanceMatrix, mesh.instanceColor];
    for (const attr of [...attributes, surface]) attr.setUsage(THREE.DynamicDrawUsage);
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    mesh.count = 0;
    return {
      mesh, surface, attributes, visibleSlots: [] as Block[],
      firstChange: Infinity, firstSurface: Infinity, endSurface: 0,
    };
  }
  const groups = capacity.map((count, i) => {
    const asset = scene.getObjectByName("Rock" + i) as THREE.Mesh;
    // Triplanar projection never reads the Blender UVs. Weld their seams
    // while retaining every hard normal, baked occlusion value and face.
    if (!asset.userData.lod) asset.geometry = mergeVertices(asset.geometry.deleteAttribute("uv"), 1e-8);
    asset.geometry.computeBoundingSphere();
    asset.geometry.computeBoundingBox();
    const lod = bakedRockLod(asset);
    const near = surfaceBatch(asset.geometry, count, "Flagstaff outcrops · " + i);
    const proxy = world.mobile || (landform && lod) ? lod ?? reducedRock(asset.geometry, true) : asset.geometry;
    const caster = new THREE.InstancedMesh(proxy, material, count);
    caster.name = "Flagstaff outcrop shadows · " + i;
    // Reuse the colour pass shader variant when the renderer prewarms
    // these meshes. The depth shader ignores the tint attribute.
    caster.instanceColor = near.mesh.instanceColor;
    caster.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    caster.frustumCulled = false;
    caster.castShadow = true;
    caster.customDepthMaterial = depth;
    caster.count = 0;
    const group = {
      ...near, lod, mid: landform && lod && !world.mobile ? (rockMorphOn(world) && nestedMiddle(asset.geometry, lod)) || middleRock(asset.geometry) : null, caster, shadows: 0, beam: 0,
      shadowSlots: [] as Block[], sunOnly: [] as Block[], firstShadowChange: Infinity,
    };
    caster.onBeforeShadow = (_renderer, _scene, _view, shadow) => {
      caster.count = lamp && shadow === lamp.shadow.camera ? group.beam : group.shadows;
    };
    caster.onAfterShadow = () => {
      caster.count = 0;
    };
    world.scene.add(near.mesh, caster);
    return group;
  });
  const distant = groups[0].lod || (world.mobile && MeshoptSimplifier.supported) ? groups.map(({ mesh, lod }, i) => {
    const batch = surfaceBatch(lod ?? reducedRock(mesh.geometry, false), capacity[i], "Distant outcrops · " + i);
    world.scene.add(batch.mesh);
    return batch;
  }) : null;
  const middle = groups.every(g => g.mid) ? groups.map(({ mid }, i) => {
    const batch = surfaceBatch(mid!.geometry, capacity[i], "Middle outcrops · " + i);
    world.scene.add(batch.mesh);
    return batch;
  }) : null;
  const surfaces = distant ? [...groups, ...distant, ...(middle ?? [])] : groups;
  if (rockMorphOn(world)) morphRocks(world.camera, material, groups, middle, distant);
  // Keep the survey resident. The only per-frame uploads are contiguous
  // prefixes for blocks in the image and those casting a nearby shadow.
  // Fit a capsule to each exposed ledge in its own rotated frame. Keep
  // the long axis of narrow slabs instead of blocking the whole shoulder
  // with the bounding sphere used for rendering.
  function obstacle(rock: Block) {
    const box = groups[rock.kind].mesh.geometry.boundingBox!;
    const m = rock.matrix.elements;
    const top = m[13] + m[5] * box.max.y;
    const bottom = m[13] + m[5] * box.min.y;
    if (top - bottom < 0.16) return;
    const width = Math.hypot(m[0], m[2]) * box.max.x;
    const depth = Math.hypot(m[8], m[10]) * box.max.z;
    const radius = Math.min(width, depth) * 0.89;
    const axis = width > depth ? 0 : 8;
    const extent = (Math.max(width, depth) * 0.95 - radius) / Math.hypot(m[axis], m[axis + 2]);
    const dx = m[axis] * extent, dz = m[axis + 2] * extent;
    const x = m[12] + m[4] * box.max.y * 0.32;
    const z = m[14] + m[6] * box.max.y * 0.32;
    world.collisions.wall(
      { x: x - dx, y: bottom, z: z - dz },
      { x: x + dx, y: bottom, z: z + dz },
      radius, top - bottom, 0.58,
    );
  }
  const patches = Array.from(cells.values(), (blocks) => {
    const bounds = new THREE.Sphere();
    const draws = blocks.map((rock) => {
      if (world.collisions) obstacle(rock);
      const sphere = groups[rock.kind].mesh.geometry
        .boundingSphere!.clone()
        .applyMatrix4(rock.matrix);
      bounds.union(sphere);
      return { rock, sphere, reach: middle ? groups[rock.kind].mid!.reach(rock.matrix) : 0 };
    });
    return { bounds, draws };
  });
  const contact = rootOcclusion(world);
  let contactVersion = -1;
  const footprint = new THREE.Sphere();
  const camera = world.camera;
  const frustum = new THREE.Frustum();
  const view = new THREE.Matrix4();
  const mirror = new THREE.Frustum();
  const normal = new THREE.Vector3();
  const incoming = world.sunDirection;
  const reflective = !world.mobile && world.wetness.value > 0;
  // Mirror the six planes in the road's local tangent plane. A rock
  // above the top of the frame can still be visible in wet asphalt.
  function reflectView(s: number) {
    const { x, y, z, dx, dz, grade } = world.sample(s);
    const crossfall = roadBank(world, s) - 0.018;
    normal.set(-grade * dx + crossfall * dz, 1, -grade * dz - crossfall * dx).normalize();
    const offset = 2 * (x * normal.x + y * normal.y + z * normal.z);
    for (let i = 0; i < 6; i++) {
      const source = frustum.planes[i],
        reflected = mirror.planes[i];
      reflected.normal.copy(source.normal).reflect(normal);
      reflected.constant = source.constant + offset * normal.dot(source.normal);
    }
  }
  function upload(attribute: THREE.InstancedBufferAttribute, count: number, first = 0) {
    if (first >= count) return;
    attribute.clearUpdateRanges();
    attribute.addUpdateRange(first * attribute.itemSize, (count - first) * attribute.itemSize);
    attribute.needsUpdate = true;
  }
  function addShadow(group: typeof groups[number], rock: Block) {
    const i = group.shadows++;
    if (group.shadowSlots[i] === rock) return;
    group.firstShadowChange = Math.min(group.firstShadowChange, i);
    group.shadowSlots[i] = rock;
    group.caster.setMatrixAt(i, rock.matrix);
  }
  return {
    update(s, rear) {
      function inView(bounds: THREE.Sphere) {
        return frustum.intersectsSphere(bounds) || (reflective && mirror.intersectsSphere(bounds))
          || rear?.intersectsSphere(bounds);
      }
      const eye = camera.position;
      const stamp = contact.texture.version !== contactVersion;
      contactVersion = contact.texture.version;
      frustum.setFromProjectionMatrix(
        view.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse),
      );
      if (reflective) reflectView(s);
      // The first switchbacks look across the entire eastern escarpment.
      // Reach depends only on station and physical size, never on where
      // the camera points or how many other stones share the view.
      const open = 1 - THREE.MathUtils.smoothstep(s, 130, 635);
      const focal = camera.projectionMatrix.elements[5];
      const detail = 38 * focal;
      const range = 232 + open * 196;
      const size = (world.mobile ? 56 : 75) + open * (world.mobile ? 93 : 130);
      // Sunlight refreshes the active headlamp frustum before batching,
      // including on the first frame after a seek.
      const cone = lamp?.intensity ? lamp.shadow.getFrustum() : null;
      const directional = direct?.shadow.autoUpdate !== false;
      for (const group of groups) {
        group.shadows = group.sunOnly.length = 0;
        group.firstShadowChange = Infinity;
      }
      for (const group of surfaces) {
        group.mesh.count = 0;
        group.firstChange = group.firstSurface = Infinity;
        group.endSurface = 0;
      }
      for (const { bounds, draws } of patches) {
        const dx = eye.x - bounds.center.x,
          dz = eye.z - bounds.center.z;
        const distance2 = dx * dx + dz * dz;
        const near = distance2 < (bounds.radius + 84) ** 2;
        const visible = distance2 < (bounds.radius + range) ** 2 && inView(bounds);
        if (!visible && !near) continue;
        for (const { rock, sphere, reach } of draws) {
          const m = rock.matrix.elements;
          const dx = m[12] - eye.x,
            dz = m[14] - eye.z;
          const horizontal = dx * dx + dz * dz;
          const dy = m[13] - eye.y;
          const d = horizontal + dy * dy;
          const caster = groups[rock.kind];
          // A rock at the edge of the image can still shade the bank.
          // Include the contact kernel plus clearance for steep cuts.
          if (stamp && horizontal < 65 * 65) {
            footprint.center.set(m[12], m[13], m[14]);
            footprint.radius = 2.0 * rock.radius + 2.5;
            if (inView(footprint)) {
              // The back is embedded in the bank. Place the darkest
              // contact toward the exposed edge along the local depth.
              const toe = rock.toe ?? .22;
              contact.stamp(m[12] - toe*m[8], m[14] - toe*m[10], rock.radius * .95, .77);
            }
          }
          if (d < 84 * 84) {
            // Put the headlamp casters first. Append any blocks needed
            // only by the sun or moon without uploading a second buffer.
            if (cone?.intersectsSphere(sphere)) addShadow(caster, rock);
            else if (directional &&
              (castsIntoView(sphere, frustum, incoming) || (reflective && castsIntoView(sphere, mirror, incoming))
                || rear?.views.some(v => castsIntoView(sphere, v.frustum, incoming)))) {
              if (cone) caster.sunOnly.push(rock);
              else addShadow(caster, rock);
            }
          }
          if (!visible) continue;
          const end = Math.min(
            range * range,
            Math.max(84 * 84, (rock.radius * rock.radius + 0.1) * size * size),
          );
          if (d >= end || !inView(sphere)) continue;
          // Switch only small projected silhouettes. The focal length
          // keeps a zoomed photo on the original mesh. One batch owns
          // each rock throughout its fade, with a shared caster above.
          const group = distant && d > (sphere.radius * detail) ** 2
            ? distant[rock.kind] : middle && d > (reach * focal) ** 2 ? middle[rock.kind] : caster;
          const i = group.mesh.count++;
          // The survey order and transforms are fixed. A small camera
          // move usually leaves a long prefix of both streams untouched.
          const changed = group.visibleSlots[i] !== rock;
          if (changed) {
            group.firstChange = Math.min(group.firstChange, i);
            group.visibleSlots[i] = rock;
            group.mesh.setMatrixAt(i, rock.matrix);
            group.mesh.setColorAt(i, rock.tint);
          }
          // Near slots stay opaque. A camera pan or a stationary frame
          // only needs to upload slots that actually changed, including
          // the distant fade rounded to the GPU's stored precision.
          const cover = d <= .54 * end ? 32767 :
            Math.round(32767 * (1 - THREE.MathUtils.smoothstep(d / end, .54, 1)));
          const offset = 4*i + 1;
          if (changed || group.surface.array[offset] !== cover) {
            if (changed) {
              group.surface.setX(i, rock.retention);
              group.surface.setZ(i, THREE.MathUtils.clamp(rock.bank/8, -1, 1));
              group.surface.setW(i, THREE.MathUtils.clamp(rock.height/8, -1, 1));
            }
            group.surface.array[offset] = cover;
            group.firstSurface = Math.min(group.firstSurface, i);
            group.endSurface = i + 1;
          }
        }
      }
      for (const group of groups) {
        group.beam = group.shadows;
        for (const rock of group.sunOnly) addShadow(group, rock);
        const { caster, shadows, firstShadowChange } = group;
        caster.visible = shadows > 0;
        if (caster.visible) upload(caster.instanceMatrix, shadows, firstShadowChange);
      }
      for (const { mesh, surface, attributes, firstChange, firstSurface, endSurface } of surfaces) {
        mesh.visible = mesh.count > 0;
        if (mesh.visible) {
          for (const attr of attributes) upload(attr, mesh.count, firstChange);
          upload(surface, endSurface, firstSurface);
        }
      }
    },
    dispose() {
      depth.dispose();
    },
  };
}
