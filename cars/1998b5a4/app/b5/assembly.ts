import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/addons/libs/meshopt_decoder.module.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { machinedFinish } from "./machining";
import { fitSteeringWheel } from "./steering";
import { steeringFinish } from "./steering-hub";
import { fitLamps } from "./lamp-fit";
import { printDials } from "./dials";
import { fitBadges } from "./badges";
import { isEnamel } from "./pearl";
import { bindUpholstery, loadUpholstery, upholsteryFinish } from "./upholstery";
import { variants, type Build } from "./variants";

export type View = "Exterior" | "Cockpit" | "Engine" | "Brakes";

// Only explicit development builds of the drive still use the older scan.
function previousBuild(gltf: THREE.Group, scan: THREE.Group) {
  gltf.add(scan);
  // Keep the packed atlas only for details captured by the source camera.
  const enamel = new THREE.MeshPhysicalMaterial({
    color: 0xffffff,
    side: THREE.DoubleSide,
    metalness: 0.24,
    roughness: 0.34,
    clearcoat: 0.88,
    clearcoatRoughness: 0.145,
  });
  scan.traverse((obj) => {
    if (obj instanceof THREE.Mesh && obj.material.name === "Quattro scan") {
      enamel.name = "Quattro scan";
      enamel.map = obj.material.map;
      obj.material = enamel;
    }
  });
  const hood = gltf.getObjectByName("Hood")!;
  const hinge = new THREE.Group();
  hinge.position.set(-0.87, 0.905, 0);
  gltf.add(hinge);

  const support = gltf.getObjectByName("BonnetStrut")!;
  const wheel = gltf.getObjectByName("WheelFL")!;
  hinge.attach(hood);
  hinge.attach(scan.getObjectByName("Grille_carrier")!);
  hinge.attach(scan.getObjectByName("Scan_Bonnet")!);
  hinge.attach(scan.getObjectByName("Hood_edge_shadow")!);

  const power = gltf.getObjectByName("Powertrain")!;
  const registration = gltf.getObjectByName("FrontRegistration")!;
  return (view: View, photo: string) => {
    const engine = view === "Engine";
    hinge.rotation.z = engine ? -0.995 : 0;
    support.visible = hood.visible = power.visible = engine;
    wheel.visible = view !== "Brakes" && photo !== "5613";
    registration.visible = photo !== "3463";
  };
}

// The road and showroom use different pivots, shader hooks and index
// buffers. Share the decoded vertex data and image sources, while keeping
// each renderer free to simplify, batch and dispose of its own resources.
let source: THREE.Group | undefined;
function instance(template: THREE.Group) {
  const model = template.clone();
  const geometries = new Map<THREE.BufferGeometry, THREE.BufferGeometry>();
  const materials = new Map<THREE.Material, THREE.Material>();
  const textures = new Map<THREE.Texture, THREE.Texture>();
  model.traverse((part) => {
    if (!(part instanceof THREE.Mesh)) return;
    const { geometry, material } = part;
    if (!geometries.has(geometry)) {
      const copy = new THREE.BufferGeometry();
      copy.attributes = { ...geometry.attributes };
      copy.index = geometry.index;
      copy.boundingBox = geometry.boundingBox?.clone() ?? null;
      copy.boundingSphere = geometry.boundingSphere?.clone() ?? null;
      geometries.set(geometry, copy);
    }
    part.geometry = geometries.get(geometry)!;
    if (!materials.has(material)) {
      const copy = material.clone();
      for (const [key, value] of Object.entries(material)) {
        if (!(value instanceof THREE.Texture)) continue;
        if (!textures.has(value)) textures.set(value, value.clone());
        copy[key] = textures.get(value)!;
      }
      materials.set(material, copy);
    }
    part.material = materials.get(material)!;
  });
  return model;
}

// The donor has a three-button garage remote on the driver's visor.
// Its case, controls and labels form separate islands in three larger
// meshes. Also clear both islands of the donor's flat dash plaque.
function removeDonorDetails(shell: THREE.Object3D) {
  shell.traverse(part => {
    if (!(part instanceof THREE.Mesh) ||
        !/^(B5 overhead trim|B5 plastic|B5 badge|B5 chrome)$/.test(part.material.name)) return;
    const geometry: THREE.BufferGeometry = part.geometry;
    const { index, attributes: { position } } = geometry;
    if (!index) return;
    const remote = (i: number) => part.material.name !== "B5 chrome" &&
      position.getX(i) > -.34 && position.getX(i) < -.21 &&
      position.getY(i) > 1.218 && position.getY(i) < 1.26 &&
      position.getZ(i) > .19 && position.getZ(i) < .295;
    const plaque = (i: number) => (part.material.name === "B5 badge" || part.material.name === "B5 chrome") &&
      position.getX(i) < -.68 && position.getY(i) > .74 && position.getY(i) < .76 &&
      position.getZ(i) < -.19 && position.getZ(i) > -.26;
    const keep = [];
    for (let i = 0; i < index.count; i += 3) {
      const a = index.getX(i), b = index.getX(i + 1), c = index.getX(i + 2);
      if (remote(a) && remote(b) && remote(c)) continue;
      if (plaque(a) && plaque(b) && plaque(c)) continue;
      keep.push(a, b, c);
    }
    if (keep.length < index.count) geometry.setIndex(keep);
  });
}

// The donor grouped the switch surround with the decorative inlay. Move
// just that moulding into the grained dash, keeping the quattro strip and
// its original finish. The back of the moulding follows the skew of the dash.
export function fitCenterStack(shell: THREE.Object3D) {
  const meshes = new Map<string, THREE.Mesh<THREE.BufferGeometry>>();
  shell.traverse(part => {
    if (part instanceof THREE.Mesh) meshes.set(part.material.name, part);
  });
  const trim = (name: string) => meshes.get(name)!;
  const dash = trim("B5 bump_plastic");
  const inlay = trim("B5 blue inlay").geometry;
  const { position, normal, color } = inlay.attributes;
  const panel = (i: number) => position.getY(i) > .705 && position.getY(i) < .753 &&
    Math.abs(position.getZ(i)) < .142 && position.getX(i) > -.695 + .04 * position.getZ(i);
  const keep: number[] = [], move: number[] = [];
  const index = inlay.index!;
  for (let i = 0; i < index.count; i += 3) {
    const a = index.getX(i), b = index.getX(i + 1), c = index.getX(i + 2);
    (panel(a) && panel(b) && panel(c) ? move : keep).push(a, b, c);
  }
  if (move.length) {
    const vertices = [...new Set(move)];
    const ids = new Map(vertices.map((i, j) => [i, j]));
    const moulding = new THREE.BufferGeometry().setIndex(move.map(i => ids.get(i)!));
    const uv = new THREE.Uint16BufferAttribute(vertices.length * 2, 2, true);
    for (const [name, attr] of Object.entries({ position, normal, color })) {
      const Storage = attr.array.constructor as THREE.TypedArrayConstructor;
      const copy = new THREE.BufferAttribute(new Storage(vertices.length * attr.itemSize), attr.itemSize, attr.normalized);
      vertices.forEach((i, j) => {
        for (let c = 0; c < attr.itemSize; c++) copy.setComponent(j, c, attr.getComponent(i, c));
      });
      moulding.setAttribute(name, copy);
    }
    // Match the neighbouring dash UV density, wrapping over the rolled lip.
    vertices.forEach((i, j) => {
      const rise = position.getY(i) - .71, depth = -.64 - position.getX(i) + .04 * position.getZ(i);
      uv.setXY(j, .5 - .44 * position.getZ(i), .3 - .48 * (.86 * rise + .64 * depth));
    });
    moulding.setAttribute("uv", uv);
    const combined = mergeGeometries([dash.geometry, moulding]);
    if (combined) {
      dash.geometry = combined;
      inlay.setIndex(keep);
    }
  }

  // The radio face was smoothed into the side walls over the full width
  // of each outer key bank. Continue the shallow crown of the fascia out
  // to its edges, leaving the actual vertical returns and buttons alone.
  const { position: p, normal: n } = trim("B5 plastic").geometry.attributes;
  const face = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    const y = p.getY(i);
    if (y < .579 || y > .71 || p.getX(i) < -.65 || p.getX(i) > -.59) continue;
    const z = p.getZ(i), halfWidth = .120 + .011 * (y - .58) / .13;
    if (Math.abs(Math.abs(z - .0045) - halfWidth) > .002 || n.getX(i) < .45) continue;
    face.set(1, .24 + .09 * THREE.MathUtils.smoothstep(y, .61, .72), -.036 + .24 * z).normalize();
    n.setXYZ(i, face.x, face.y, face.z);
  }
}

// Some corners of the silk-screened legends intersect the curved keys
// after mesh compression. Stand the ink a fraction of a mm off the face.
function fitConsoleLabels(shell: THREE.Object3D) {
  shell.traverse(part => {
    if (!(part instanceof THREE.Mesh) || part.material.name !== "B5 badge") return;
    const p = part.geometry.getAttribute("position");
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i), y = p.getY(i);
      if (x > -.66 && x < -.57 && y > .495 && y < .75 && Math.abs(p.getZ(i)) < .12)
        p.setX(i, x + .00055);
    }
  });
}

export async function loadB5(
  signal: AbortSignal, includeScan: boolean, keepForShowroom = false,
  request: (url: string, options: RequestInit) => Promise<Response> = fetch,
) {
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  // Use the same image-element upload path as the mobile scenery. The
  // embedded PNGs also lose paint and trim if a bitmap upload is blank.
  if (typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches) {
    loader.register(parser => {
      parser.textureLoader = new THREE.TextureLoader(loader.manager);
      return { name: "B5MobileTextures" };
    });
  }
  async function mesh(file: string) {
    const path = "/b5/" + file + ".glb";
    const response = await request(path, { signal });
    if (!response.ok) throw new Error("Could not load " + path);
    return (await loader.parseAsync(await response.arrayBuffer(), "/b5/")).scene;
  }
  async function cabin() {
    const [rebuilt, upholstery] = await Promise.all([
      mesh("rebuilt"),
      request("/b5/upholstery.webp", { signal }).then(loadUpholstery),
    ]);
    const shell = rebuilt.getObjectByName("B5Shell")!;
    removeDonorDetails(shell);
    fitSteeringWheel(shell);
    bindUpholstery(rebuilt, upholstery);
    fitCenterStack(shell);
    if (typeof document !== "undefined") printDials(shell);
    fitConsoleLabels(shell);
    fitBadges(shell, rebuilt.getObjectByName("A4Tail")!, rebuilt.getObjectByName("A4Bonnet")!);
    fitLamps(rebuilt.getObjectByName("A4Lights")!);
    return rebuilt;
  }
  const [template, previous, scan] = await Promise.all([
    source ?? cabin(),
    includeScan ? mesh("assemblies") : new THREE.Group(),
    includeScan ? mesh("quattro") : null,
  ]);
  signal.throwIfAborted();
  if (keepForShowroom) source = template;
  const rebuilt = source ? instance(template) : template;
  const compare = scan && previousBuild(previous, scan);
  const model = new THREE.Group();
  model.name = "B5";
  model.add(previous, rebuilt);
  const build = variants(rebuilt, previous);

  function applyBuild(state: Build, view: View, photo = "") {
    compare?.(view, photo);
    build(state, view, photo);
  }

  return { model, applyBuild };
}

// donor_flank.grip exports each lever face as one flat polygon. Follow
// the quadratic profile across the pull and a 0.5 mm crown vertically.
// Leave its perimeter bevels and the shared GLB attributes untouched.
function pullNormals(geometry: THREE.BufferGeometry) {
  const { position, normal } = geometry.attributes;
  const curved = new THREE.BufferAttribute(new Int16Array(normal.count * 3), 3, true);
  const n = new THREE.Vector3();
  for (let i = 0; i < normal.count; i++) {
    n.fromBufferAttribute(normal, i);
    if (Math.abs(n.z) > .96) {
      const x = position.getX(i), front = x < .5;
      const u = x - (front ? .013 : .895);
      const v = position.getY(i) - (front ? .7743 : .7978) - .012 * u;
      n.x += u;
      n.y += 8 * v;
      n.normalize();
    }
    curved.setXYZ(i, n.x, n.y, n.z);
  }
  geometry.setAttribute("normal", curved);
}

// Bind the same PBR components and optical treatments in both scenes.
// Lighting, camera and wheel transforms are supplied by the host scene.
export function paintB5(
  model: THREE.Group,
  finish: (material: THREE.MeshStandardMaterial) => void,
) {
  const materials = new Set<THREE.MeshStandardMaterial>();
  model.traverse((part) => {
    if (!(part instanceof THREE.Mesh)) return;
    let material = part.material as THREE.MeshStandardMaterial;
    if (isEnamel(material.name) && !(material instanceof THREE.MeshPhysicalMaterial)) {
      if (material.name === "Door pull pearl") pullNormals(part.geometry);
      const physical = new THREE.MeshPhysicalMaterial();
      THREE.MeshStandardMaterial.prototype.copy.call(physical, material);
      physical.name = material.name;
      material = part.material = physical;
    }
    // The donor's defroster mesh spans the entire backlight. Its fine
    // conductive traces need an alpha mask to see through the glass.
    if (material.name === "B5 defrost_lines") material.transparent = true;
    // From above, the far side windows sit behind the tinted sunroof.
    // Blend them first so their silhouettes never cut into its reflection.
    if (material.name === "A4 solar glass") part.renderOrder = 4;
    else if (material.name === "B5 window") part.renderOrder = 3;
    else if (material.name.startsWith("B5 ") && material.transparent)
      part.renderOrder = material.name.includes("lens") ? 2 : 1;
    // Preserve the GLB's face culling. The glossy windshield border and
    // its matte backing share a plane and must each draw from one side.
    if (material.name === "Fitted glass") {
      material.transparent = true;
      material.side = THREE.FrontSide;
      part.renderOrder = 3;
    }
    if (material.transparent) {
      material.depthWrite = false;
      // All eight outward-facing panes share one mesh. Draw their inside
      // faces first so the far window cannot overwrite a near reflection.
      material.forceSinglePass = material.name !== "B5 window";
    }
    part.castShadow = !material.transparent;
    part.receiveShadow = !material.transparent;
    if (material.name.startsWith("Glass •")) part.renderOrder = 2;
    if (materials.has(material)) return;
    if (material.normalMap && (material.name === "B5 bump_plastic" || material.name === "B5 headliner")) {
      material.normalMap.anisotropy = 4;
      // The tight cloth weave should barely perturb the sunlit A-pillar.
      if (material.name === "B5 headliner") material.normalScale.multiplyScalar(.20);
    }
    finish(material);
    machinedFinish(material);
    upholsteryFinish(material);
    steeringFinish(material);
    materials.add(material);
  });
  return materials;
}
