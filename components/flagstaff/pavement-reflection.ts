import * as THREE from "three";
import { roadBank } from "./road-bank";
import type { RearView, World } from "./world";

// Wet asphalt reflects a real mirrored render of the scene, so trunks,
// branches and the car keep their shape. The pass is amortised:
// - It covers only the band of the screen the road can occupy.
// - Ground cover, distant scenery and small or hidden car parts are left out.
// - While the camera moves steadily the image is redrawn every few frames
//   and reprojected in between. A mirrored point is fixed in the world
//   while the plane holds, so scenery reprojects along the reflected ray
//   and the car reprojects through its own motion.

const width = 896, height = 512;
// Assumed distance of reflected scenery beyond the road, in metres.
const reach = 28;

const interior = /leather|cloth|headliner|gauge|FIS|display|needle|wheel shroud|stitch|horn|steering|tweeter|overhead|defrost|Rear-view|inscription|Caliper|Rotor|Damper|Spring|strut|Chrome\.002|valve|Centre cap|bezel|Lock|plaque| ink|Granite|Registration|lettering|Stripe|filament|capsule|wiper|nozzle|blade|solar glass|Tire tread|recesses|Recess shadow/i;
const essential = /body|bumper|light|lens|glass_red|reflector|Reflective enamel|Beaded enamel|Tire sidewalls|alloy|Avus|Merged trim/i;

export function planarReflection(world: World, road: THREE.Object3D) {
  const { renderer, scene, camera } = world;
  const target = new THREE.WebGLRenderTarget(width, height, {
    type: THREE.HalfFloatType, generateMipmaps: true,
    minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter,
  });
  target.texture.name = "Wet road reflection";
  const lens = new THREE.PerspectiveCamera();
  lens.matrixAutoUpdate = false;

  const uniforms = {
    wetImage: { value: target.texture as THREE.Texture },
    wetView: { value: new THREE.Matrix4() },
    wetPlane: { value: new THREE.Vector4(0, 1, 0, 0) },
    wetFrame: { value: new THREE.Matrix4() },
    wetCarry: { value: new THREE.Matrix4() },
    // x: texels per radian, y: 1 with a car in the image, z: 1 once drawn.
    wetInfo: { value: new THREE.Vector4(400, 0, 0, 0) },
  };

  // ---- What the pass draws ----
  let car: THREE.Object3D | undefined, carRoot: THREE.Object3D | undefined;
  const lamps: THREE.Light[] = [];
  let sun: THREE.DirectionalLight | undefined;
  let scanned = false;
  function scan() {
    scanned = true;
    scene.traverse(object => {
      const light = object as THREE.Light;
      if (!light.isLight) return;
      if ((light as THREE.DirectionalLight).isDirectionalLight) sun ??= light as THREE.DirectionalLight;
      if ((light as THREE.SpotLight).isSpotLight) {
        lamps.push(light);
        if (!car && light.parent && light.parent !== scene) {
          car = light.parent;
          carRoot = car;
          while (carRoot.parent && carRoot.parent !== scene) carRoot = carRoot.parent;
          uniforms.wetFrame.value = car.matrixWorld;
        }
      }
    });
  }

  // 0 draw, 1 skip, 2 draw only nearby, 3 part of the car.
  const verdicts = new WeakMap<THREE.Object3D, number>();
  const size = new THREE.Vector3(), sphere = new THREE.Sphere();
  function classify(object: THREE.Object3D) {
    let verdict = verdicts.get(object);
    if (verdict !== undefined) return verdict;
    verdict = 0;
    const mesh = object as THREE.Mesh, geometry = mesh.geometry;
    const material = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material) as THREE.MeshStandardMaterial;
    let root = object;
    while (root.parent && root.parent !== scene) root = root.parent;
    if (!geometry?.attributes.position || !material) verdict = 1;
    else if (root === carRoot) {
      if (!geometry.boundingBox) geometry.computeBoundingBox();
      geometry.boundingBox!.getSize(size).multiply(mesh.getWorldScale(new THREE.Vector3()));
      const extent = Math.max(size.x, size.y, size.z), name = material.name;
      if (interior.test(name) || /Powertrain|Hood|Steering|Damper|pedal/i.test(object.parent?.name ?? "")) verdict = 1;
      else verdict = extent < (essential.test(name) ? .2 : .45) ? 1 : 3;
    } else if ((object as THREE.Points).isPoints || !material.colorWrite || /^Tire spray|^Ejected|^Glass debris/.test(object.name)) verdict = 1;
    else if (geometry.attributes.vergeCover) {
      // Grass and litter vanish in a rippled reflection. Keep taller brush.
      if (!geometry.boundingBox) geometry.computeBoundingBox();
      if (geometry.boundingBox!.max.y < .55 || geometry.attributes.midrib) verdict = 1;
    } else if (geometry.attributes.parentCell) {
      const step = parseFloat(/([\d.]+)m$/.exec(object.name)?.[1] ?? "0");
      if (step >= 16 || (object.frustumCulled && !step)) verdict = 1;
    } else if (/^Distant outcrops/.test(object.name) || root.name === "Boulder and Chautauqua") verdict = 1;
    else if (object.frustumCulled && !(mesh as THREE.InstancedMesh).isInstancedMesh) verdict = 2;
    verdicts.set(object, verdict);
    return verdict;
  }

  let submit = renderer.renderBufferDirect, showCar = true;
  const eye = new THREE.Vector3();
  const filter: typeof renderer.renderBufferDirect = (view, pass, geometry, material, object, group) => {
    if (view === lens && pass) {
      const verdict = classify(object);
      if (verdict === 1 || (verdict === 3 && !showCar)) return;
      if (verdict === 2) {
        if (!geometry.boundingSphere) geometry.computeBoundingSphere();
        sphere.copy(geometry.boundingSphere!).applyMatrix4(object.matrixWorld);
        if (sphere.distanceToPoint(eye) > 70) return;
      }
      if ((object as THREE.InstancedMesh).isInstancedMesh && !(object as THREE.InstancedMesh).count) return;
    }
    submit.call(renderer, view, pass, geometry, material, object, group);
  };
  const hidden: THREE.Object3D[] = [];

  // ---- Mirror camera ----
  const plane = new THREE.Plane(), next = new THREE.Plane();
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  const clip = new THREE.Matrix4(), crop = new THREE.Matrix4();
  const viewPlane = new THREE.Plane(), q = new THREE.Vector4(), k = new THREE.Vector4();

  function fitPlane(s: number, out: THREE.Plane) {
    // Average the grade over a short stretch so the plane turns gently.
    const here = world.sample(s);
    const back = world.sample(Math.max(0, s - 5)), fore = world.sample(Math.min(world.length, s + 5));
    const run = Math.hypot(fore.x - back.x, fore.z - back.z);
    const grade = run > 1 ? (fore.y - back.y) / run : here.grade;
    const crossfall = roadBank(world, s) - .018;
    out.normal.set(-grade * here.dx + crossfall * here.dz, 1, -grade * here.dz - crossfall * here.dx).normalize();
    out.setFromNormalAndCoplanarPoint(out.normal, a.set(here.x, here.y, here.z));
    return out;
  }

  const mirrorPoint = (p: THREE.Vector3, out: THREE.Vector3) => out.copy(p).addScaledVector(plane.normal, -2 * plane.distanceToPoint(p));

  // Highest screen row the road reaches, in normalised device units.
  function ceiling(s: number) {
    clip.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    // Horizon of the plane straight ahead.
    camera.getWorldDirection(a);
    a.addScaledVector(plane.normal, -a.dot(plane.normal));
    if (a.lengthSq() < 1e-4) return 1;
    a.normalize().multiplyScalar(5000).add(eye);
    let top = a.applyMatrix4(clip).y;
    for (let i = -8; i <= 8; i++) {
      const at = world.sample(THREE.MathUtils.clamp(s + i * 15, 0, world.length));
      k.set(at.x, at.y + 1, at.z, 1).applyMatrix4(clip);
      if (k.w > .5 && Math.abs(k.x / k.w) < 1.3) top = Math.max(top, k.y / k.w);
    }
    return Math.min(1.04, Math.max(-.2, top + .16));
  }

  function aim(s: number) {
    const e = camera.matrixWorld.elements;
    mirrorPoint(eye, lens.position);
    b.set(-e[8], -e[9], -e[10]).reflect(plane.normal).add(lens.position);
    c.set(e[4], e[5], e[6]).reflect(plane.normal);
    lens.up.copy(c);
    lens.matrixWorld.lookAt(lens.position, b, c).setPosition(lens.position);
    lens.matrixWorldInverse.copy(lens.matrixWorld).invert();
    lens.near = camera.near; lens.far = camera.far; lens.fov = camera.fov; lens.aspect = camera.aspect;
    const p = lens.projectionMatrix.copy(camera.projectionMatrix).elements;
    p[8] *= -1; p[12] *= -1;
    // Overscan the sides and bottom for reprojection; crop above the road.
    const x0 = -1.06, x1 = 1.06, y0 = -1.06, y1 = ceiling(s);
    crop.set(2 / (x1 - x0), 0, 0, -(x1 + x0) / (x1 - x0), 0, 2 / (y1 - y0), 0, -(y1 + y0) / (y1 - y0), 0, 0, 1, 0, 0, 0, 0, 1);
    lens.projectionMatrix.premultiply(crop);
    uniforms.wetView.value.multiplyMatrices(lens.projectionMatrix, lens.matrixWorldInverse);
    uniforms.wetInfo.value.x = .5 * height * p[5];
    // Oblique near plane (Lengyel), lowered a little so trunks standing
    // just below the fitted plane keep their feet.
    viewPlane.copy(plane);
    viewPlane.constant += .25;
    viewPlane.applyMatrix4(lens.matrixWorldInverse);
    k.set(viewPlane.normal.x, viewPlane.normal.y, viewPlane.normal.z, viewPlane.constant);
    q.set((Math.sign(k.x) + p[8]) / p[0], (Math.sign(k.y) + p[9]) / p[5], -1, (1 + p[10]) / p[14]);
    k.multiplyScalar(2 / k.dot(q));
    p[2] = k.x; p[6] = k.y; p[10] = k.z + 1; p[14] = k.w;
    lens.projectionMatrixInverse.copy(lens.projectionMatrix).invert();
  }

  // ---- Scheduling ----
  const storedEye = new THREE.Vector3(), storedDir = new THREE.Vector3(), storedCar = new THREE.Matrix4();
  const storedLens = new THREE.Matrix4(), lastEye = new THREE.Vector3(), lastDir = new THREE.Vector3();
  const lastCar = new THREE.Matrix4(), storedSun = new THREE.Vector3();
  const dir = new THREE.Vector3(), rel = new THREE.Vector3(), storedRel = new THREE.Vector3(), inv = new THREE.Matrix4();
  let valid = false, age = 0, stale = false, lastTime = 0, lastWind = 0, storedLight = NaN;
  let pending = false, station = 0;

  function lighting() {
    let sum = (sun?.intensity ?? 0) * 7 + scene.environmentIntensity * 3;
    for (const lamp of lamps) sum += lamp.intensity * .37 + lamp.color.g;
    return sum;
  }

  function draw(s: number) {
    plane.copy(next);
    aim(s);
    uniforms.wetPlane.value.set(plane.normal.x, plane.normal.y, plane.normal.z, plane.constant);
    uniforms.wetCarry.value.identity();
    uniforms.wetInfo.value.y = showCar && car ? 1 : 0;
    uniforms.wetInfo.value.z = 1;
    if (car) storedCar.copy(car.matrixWorld);
    storedRel.copy(rel);
    storedEye.copy(eye); storedDir.copy(dir); storedLens.copy(camera.projectionMatrix);
    storedSun.copy(world.sunDirection);
    storedLight = lighting();
    valid = true; stale = false; age = 0; pending = false;

    hidden.length = 0;
    const hide = (o: THREE.Object3D) => { if (o.visible) { o.visible = false; hidden.push(o); } };
    hide(road);
    // Casters stay in the graph so a shadow update here remains complete.
    for (const o of scene.children) {
      const mesh = o as THREE.Mesh;
      if (o.visible && (mesh.isMesh || (o as THREE.Points).isPoints) && !o.castShadow && classify(o) === 1) hide(o);
    }
    const previous = renderer.getRenderTarget(), auto = renderer.shadowMap.autoUpdate;
    submit = renderer.renderBufferDirect;
    renderer.renderBufferDirect = filter;
    renderer.shadowMap.autoUpdate = false;
    try {
      renderer.setRenderTarget(target);
      renderer.state.buffers.depth.setMask(true);
      if (!renderer.autoClear) renderer.clear();
      renderer.render(scene, lens);
    } finally {
      renderer.renderBufferDirect = submit;
      renderer.shadowMap.autoUpdate = auto;
      renderer.setRenderTarget(previous);
      for (const o of hidden) o.visible = true;
    }
  }

  return {
    uniforms,
    update(s: number, rear?: RearView, cut = true) {
      if (!scanned) scan();
      camera.updateMatrixWorld();
      eye.setFromMatrixPosition(camera.matrixWorld);
      camera.getWorldDirection(dir);
      if (car) {
        car.updateWorldMatrix(true, false);
        rel.copy(eye).applyMatrix4(inv.copy(car.matrixWorld).invert());
      }
      fitPlane(s, next);
      const now = performance.now(), wind = world.windTime?.value ?? 0, dt = wind - lastWind;
      // An isolated on-demand frame may be the last one for a while.
      const isolated = dt > 0 ? dt >= .1 : now - lastTime > 250;
      lastTime = now; lastWind = wind;
      const step = eye.distanceTo(lastEye), turn = dir.distanceTo(lastDir);
      const carStep = car ? Math.hypot(car.matrixWorld.elements[12] - lastCar.elements[12], car.matrixWorld.elements[13] - lastCar.elements[13], car.matrixWorld.elements[14] - lastCar.elements[14]) : 0;
      lastEye.copy(eye); lastDir.copy(dir);
      if (car) lastCar.copy(car.matrixWorld);

      const inside = !!car && Math.abs(rel.x) < 2.3 && Math.abs(rel.z) < 1 && rel.y < 1.8;
      const wantCar = !!car && !rear && !inside;
      if (next.distanceToPoint(eye) < .05) { valid = pending = stale = false; uniforms.wetInfo.value.z = 0; return; }

      age++;
      let refresh = !valid || pending || cut || isolated || wantCar !== showCar ||
        Math.abs(lighting() - storedLight) > .02 || storedSun.distanceToSquared(world.sunDirection) > 1e-5 ||
        Math.abs(storedLens.elements[5] - camera.projectionMatrix.elements[5]) > 1e-3 ||
        Math.abs(storedLens.elements[0] - camera.projectionMatrix.elements[0]) > 1e-3;
      showCar = wantCar;
      if (!refresh) {
        // Parallax error in radians for scenery at half the assumed depth.
        // Faster travel tolerates more, since motion hides the error.
        a.subVectors(eye, storedEye);
        const along = a.dot(dir), travel = a.length();
        const across = Math.sqrt(Math.max(0, travel * travel - along * along));
        const error = (across + .3 * Math.abs(along)) / (reach + 10);
        const swing = dir.distanceTo(storedDir);
        const orbit = showCar ? rel.distanceTo(storedRel) : 0;
        const tilt = plane.normal.distanceTo(next.normal);
        const moved = travel > 1e-3 || swing > 1e-4 || orbit > 1e-3;
        const settling = step < .01 && turn < 2e-4 && carStep < .01;
        if (moved) stale = true;
        const slack = 1 + Math.min(2, step * 3);
        refresh = error > .012 * slack || swing > .05 || orbit > .25 * slack || tilt > .02 ||
          (stale && (age >= 3 || settling)) || (!stale && age >= 30);
      }
      station = s;
      if (refresh) pending = true;
      else if (car) uniforms.wetCarry.value.multiplyMatrices(storedCar, inv);
    },
    // Runs after the car has baked the surroundings its paint reflects.
    // Returns true while the image shown is a carried one.
    flush() {
      if (pending) draw(station);
      return stale;
    },
    dispose() { target.dispose(); },
  };
}

export type PlanarReflection = ReturnType<typeof planarReflection>;

export const planarCommon = /* glsl */ `
uniform sampler2D wetImage;
uniform mat4 wetView, wetFrame, wetCarry;
uniform vec4 wetPlane, wetInfo;
varying vec3 wetPoint;

// Radiance in rgb, confidence in a. bend tilts the mirror normal.
vec4 wetSurroundings(vec3 point, vec3 bend, float rough, float range) {
  vec3 n = wetPlane.xyz;
  vec3 v = normalize(point - cameraPosition);
  float fall = min(dot(v, n), -.004);
  float t0 = min(-(dot(cameraPosition, n) + wetPlane.w) / fall, 400.);
  vec3 o = cameraPosition + v * t0;
  vec3 r = reflect(v, normalize(n + bend));
  r = normalize(r + n * max(0., .01 - dot(r, n)));
  vec3 hit = o + r * ${reach}.;
  float onCar = 0.;
  if (wetInfo.y > .5) {
    mat3 frame = mat3(wetFrame);
    vec3 p = (o - wetFrame[3].xyz) * frame - vec3(0., .7, 0.);
    if (dot(p, p) < 900.) {
      vec3 d = r * frame;
      vec3 inv = mix(vec3(-1.), vec3(1.), step(vec3(0.), d)) / max(abs(d), vec3(1e-4));
      vec3 mid = -p * inv, ext = abs(inv) * vec3(2.35, .8, 1.);
      vec3 lo = mid - ext, hi = mid + ext;
      float enter = max(0., max(lo.x, max(lo.y, lo.z)));
      float leave = min(hi.x, min(hi.y, hi.z));
      if (leave > enter) {
        onCar = 1.;
        hit = (wetCarry * vec4(o + r * mix(enter, leave, .3), 1.)).xyz;
      }
    }
  }
  vec4 clip = wetView * vec4(hit, 1.);
  vec2 uv = clip.xy / max(clip.w, 1e-3) * .5 + .5;
  vec2 margin = min(uv, 1. - uv);
  float confidence = smoothstep(-.01, .025, min(margin.x, margin.y)) * step(0., clip.w) * wetInfo.z;
  confidence *= 1. - smoothstep(70., 160., range);
  if (confidence <= 0.) return vec4(0.);

  // At grazing angles a microfacet lobe is far taller than wide. Keep
  // the horizontal footprint narrow so trunks stay distinct, and spread
  // three taps vertically.
  float alpha = rough * rough;
  float wide = alpha * wetInfo.x;
  float lod = clamp(log2(max(1., wide * .45)), 0., 5.5);
  float lift = alpha * wetInfo.x * 1.1 / ${height}.;
  lift *= 1. - .5*onCar;
  vec3 sum = textureLod(wetImage, uv, lod).rgb * .4;
  sum += textureLod(wetImage, uv + vec2(0., lift), lod + .5).rgb * .3;
  sum += textureLod(wetImage, uv - vec2(0., lift * .8), lod + .5).rgb * .3;
  return vec4(sum, confidence);
}
`;
