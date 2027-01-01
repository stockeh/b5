import * as THREE from "three";
import { frameCorners } from "three/addons/utils/CameraUtils.js";

function finish(name: string) {
  return (part: THREE.Object3D): part is THREE.Mesh => {
    const mesh = part as THREE.Mesh;
    return mesh.isMesh && !Array.isArray(mesh.material) && mesh.material.name === name;
  };
}

// The donor's 288 mm housing and socket are part of the cabin plastics.
// Fit a 236 mm mirror a little higher on the same windscreen arm. Only
// edit private copies, since the drive and showroom share the GLB data.
function fitHousing(pane: THREE.Mesh, normal: THREE.Vector3) {
  const frame = pane.parent!.children.find(finish("B5 plastic"));
  if (!frame) return;
  const socket = new THREE.Vector3(-.504, 1.158, -.001);
  const original = new THREE.Vector3(.9207, -.059, .386).normalize();
  const turn = new THREE.Quaternion().setFromUnitVectors(original, normal);
  const point = new THREE.Vector3(), direction = new THREE.Vector3();
  for (const part of [frame, pane]) {
    const geometry: THREE.BufferGeometry = part.geometry;
    const positions = geometry.getAttribute("position").clone();
    const normals = geometry.getAttribute("normal").clone();
    for (let i = 0; i < positions.count; i++) {
      point.fromBufferAttribute(positions, i).sub(socket);
      if (point.y < -.05 || point.y > .04 || Math.abs(point.z) > .16) continue;
      const depth = point.dot(original);
      if (depth < .004 || depth > .045) continue;
      // Taper the outer lip without opening the seam around the glass.
      point.y -= .002 * Math.sign(point.y) * THREE.MathUtils.smoothstep(Math.abs(point.y), .031, .035);
      point.multiplyScalar(.82).applyQuaternion(turn).add(socket);
      positions.setXYZ(i, point.x, point.y + .009, point.z);
      direction.fromBufferAttribute(normals, i).applyQuaternion(turn);
      normals.setXYZ(i, direction.x, direction.y, direction.z);
    }
    geometry.setAttribute("position", positions);
    geometry.setAttribute("normal", normals);
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
  }
}

// Carry a stored reflection to the current eye. Each ray from the new eye
// is followed to the depth found in the stored view, refined twice. The
// car writes zero alpha and moves with the mirror, so it stays put.
const carry = /* glsl */ `
  uniform highp sampler2D mirrorDepth;
  uniform mat4 mirrorToStored, mirrorFromStored;
  uniform bool mirrorCarried;
  vec2 mirrorLookup(vec2 uv) {
    if (!mirrorCarried) return uv;
    vec2 ndc = uv * 2. - 1.;
    float z = textureLod(mirrorDepth, uv, 0.).r;
    vec2 found = uv;
    for (int i = 0; i < 3; i++) {
      vec4 p = mirrorToStored * vec4(ndc, min(z, .9999999) * 2. - 1., 1.);
      found = clamp(p.xy / p.w * .5 + .5, vec2(.002), vec2(.998));
      float stored = textureLod(mirrorDepth, found, 0.).r;
      vec4 q = mirrorFromStored * vec4(found * 2. - 1., min(stored, .9999999) * 2. - 1., 1.);
      z = q.z / q.w * .5 + .5;
    }
    // Scenery seen through the rear glass keeps part of its alpha.
    if (textureLod(map, uv, 0.).a < .05 || textureLod(map, found, 0.).a < .05) return uv;
    return found;
  }
`;

// Points across the view, in NDC, and their distances in metres. Their
// drift since the last refresh decides when a mirror is redrawn.
const probes = [[0, 0, 60], [-.7, -.5, 12], [.7, -.5, 12], [-.7, .3, 25], [.7, .3, 25], [0, -.8, 8]];

function mirrorPane(
  pane: THREE.Mesh, renderer: THREE.WebGLRenderer, normal: THREE.Vector3,
  width: number, height: number, radius = Infinity, scheduled = false,
) {
  const silver = pane.material;
  const target = new THREE.WebGLRenderTarget(width, height, {
    type: renderer.extensions.has("EXT_color_buffer_float") ? THREE.HalfFloatType : THREE.UnsignedByteType,
    ...(scheduled ? { depthTexture: new THREE.DepthTexture(width, height, THREE.UnsignedIntType) } : {}),
  });
  const glass = new THREE.MeshBasicMaterial({
    map: target.texture, color: radius === Infinity ? 0xe1ebef : 0xc5deef,
    blending: THREE.NoBlending, opacity: 0,
  });
  const uniforms = {
    mirrorDepth: { value: target.depthTexture },
    mirrorToStored: { value: new THREE.Matrix4() },
    mirrorFromStored: { value: new THREE.Matrix4() },
    mirrorCarried: { value: false },
  };
  if (scheduled) {
    glass.customProgramCacheKey = () => "carried-mirror";
    glass.onBeforeCompile = shader => {
      Object.assign(shader.uniforms, uniforms);
      shader.fragmentShader = shader.fragmentShader
        .replace("void main() {", carry + "void main() {")
        .replace("#include <map_fragment>", "diffuseColor *= texture2D(map, mirrorLookup(vMapUv));");
    };
  }

  // Looking back along +X, camera right is +Z (the driver's left).
  const right = normal.clone().cross(new THREE.Vector3(0, 1, 0)).normalize();
  const up = right.clone().cross(normal);
  const geometry = pane.geometry;
  if (!geometry.boundingBox) geometry.computeBoundingBox();
  const center = geometry.boundingBox!.getCenter(new THREE.Vector3());
  const position = geometry.getAttribute("position");
  const points = Array.from({ length: position.count }, (_, i) => {
    const p = new THREE.Vector3().fromBufferAttribute(position, i).sub(center);
    return new THREE.Vector2(p.dot(right), p.dot(up));
  });
  const bounds = new THREE.Box2().setFromPoints(points);
  const uv = new THREE.BufferAttribute(new Float32Array(points.length * 2), 2);
  points.forEach((p, i) => {
    bounds.getParameter(p, p);
    uv.setXY(i, p.x, p.y);
  });
  geometry.setAttribute("uv", uv);
  const corner = (x: number, y: number) => center.clone().addScaledVector(right, x).addScaledVector(up, y);
  const { min, max } = bounds;
  const bottomLeft = corner(min.x, min.y);
  const bottomRight = corner(max.x, min.y);
  const topLeft = corner(min.x, max.y);
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  const rear = new THREE.PerspectiveCamera();
  const frustum = new THREE.Frustum();
  const clip = new THREE.Matrix4();
  const live = new THREE.Matrix4(), stored = new THREE.Matrix4(), unproject = new THREE.Matrix4();
  const marks = probes.map(() => new THREE.Vector3());
  const storedEye = new THREE.Vector3(), probe = new THREE.Vector3();
  // On-screen size of the glass in pixels.
  const extent = new THREE.Vector2(width, height);
  let valid = false, age = 0, drift = 0;
  return {
    camera: rear,
    frustum,
    get valid() { return valid; },
    get age() { return age; },
    get drift() { return drift; },
    get area() { return extent.x * extent.y; },
    forget() { valid = false; },
    // Largest movement of the reflected scene, in screen pixels, since
    // this mirror was last drawn.
    measure(dt: number) {
      age += dt;
      drift = Infinity;
      if (!valid || storedEye.distanceTo(rear.position) > 6) { valid = false; return; }
      drift = 0;
      for (let i = 0; i < marks.length; i++) {
        probe.copy(marks[i]).applyMatrix4(live);
        drift = Math.max(drift, Math.hypot((probe.x - probes[i][0]) * .5 * extent.x, (probe.y - probes[i][1]) * .5 * extent.y));
      }
    },
    hold() {
      unproject.copy(live).invert();
      uniforms.mirrorToStored.value.multiplyMatrices(stored, unproject);
      uniforms.mirrorFromStored.value.copy(uniforms.mirrorToStored.value).invert();
      uniforms.mirrorCarried.value = drift > .05;
      pane.material = glass;
    },
    prepare() {
      renderer.initRenderTarget(target);
      return new THREE.Mesh(geometry, glass);
    },
    aim(camera: THREE.PerspectiveCamera, seated: boolean) {
      pane.material = silver;
      if (!seated) return false;
      pane.updateWorldMatrix(true, false);
      clip.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).multiply(pane.matrixWorld);
      if (!frustum.setFromProjectionMatrix(clip).intersectsBox(geometry.boundingBox!)) return false;

      // Reflect the driver's eye in the glass. Approximate each convex
      // side mirror by its virtual image distance (focal length R/2).
      // This widens the field while preserving the centre ray and parallax.
      const eye = rear.position.copy(camera.position).applyMatrix4(clip.copy(pane.matrixWorld).invert()).sub(center);
      if (eye.dot(normal) <= 0) return false;
      eye.multiplyScalar(1 / (1 + 2 * eye.length() / radius));
      rear.near = eye.dot(normal) + .04; // clip the housing and glass lettering
      eye.reflect(normal).add(center).applyMatrix4(pane.matrixWorld);
      rear.far = camera.far;
      frameCorners(rear,
        a.copy(bottomLeft).applyMatrix4(pane.matrixWorld),
        b.copy(bottomRight).applyMatrix4(pane.matrixWorld),
        c.copy(topLeft).applyMatrix4(pane.matrixWorld),
      );
      rear.updateMatrixWorld();
      frustum.setFromProjectionMatrix(clip.multiplyMatrices(rear.projectionMatrix, rear.matrixWorldInverse));
      if (scheduled) {
        live.copy(clip);
        const canvas = renderer.domElement;
        clip.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
        a.applyMatrix4(clip); b.applyMatrix4(clip); c.applyMatrix4(clip);
        const w = .5 * canvas.width, h = .5 * canvas.height;
        extent.set(Math.min(4 * width, Math.hypot((b.x - a.x) * w, (b.y - a.y) * h)),
          Math.min(4 * height, Math.hypot((c.x - a.x) * w, (c.y - a.y) * h)));
      }
      return true;
    },
    render(scene: THREE.Scene) {
      const previous = renderer.getRenderTarget();
      pane.visible = false;
      try {
        renderer.setRenderTarget(target);
        renderer.render(scene, rear);
        pane.material = glass;
        if (scheduled) {
          stored.copy(live);
          storedEye.copy(rear.position);
          unproject.copy(live).invert();
          const e = rear.projectionMatrix.elements;
          for (let i = 0; i < probes.length; i++) {
            const [x, y, d] = probes[i];
            marks[i].set(x, y, (e[14] - e[10] * d) / d).applyMatrix4(unproject);
          }
          valid = true; age = drift = 0;
          uniforms.mirrorCarried.value = false;
        }
      } finally {
        pane.visible = true;
        renderer.setRenderTarget(previous);
      }
    },
    dispose() {
      pane.material = silver;
      glass.dispose();
      target.depthTexture?.dispose();
      target.dispose();
    },
  };
}

// With `scheduled`, continuous frames redraw one drifted mirror at a time
// and carry the others forward. Cuts redraw them all.
export function rearView(model: THREE.Group, renderer: THREE.WebGLRenderer, mobile = false, scheduled = false) {
  const mirrors: ReturnType<typeof mirrorPane>[] = [];
  const scale = mobile ? .5 : 1;
  const center = model.getObjectByName("B5Shell")?.children.find(finish("Rear-view silver"));
  if (center) {
    const normal = new THREE.Vector3(.955, -.052, .294).normalize();
    fitHousing(center, normal);
    mirrors.push(mirrorPane(center, renderer, normal, 512 * scale, 112 * scale, Infinity, scheduled));
  }

  // Adjust the glass independently of the painted caps. The normals
  // bisect the sightline from the seat and a ray just outside each flank.
  // Radii in metres match the curved panes in mirror_refine.py.
  const sides = model.getObjectByName("A4Mirrors") ?? model.getObjectByName("S4Mirrors");
  const driver = sides?.children.find(finish("Driver mirror silver")) ?? sides?.children.find(finish("B5 mirrorLeft"));
  const passenger = sides?.children.find(finish("Passenger mirror silver")) ?? sides?.children.find(finish("B5 mirrorRight"));
  if (driver) mirrors.push(mirrorPane(driver, renderer,
    new THREE.Vector3(.958, .073, -.278).normalize(), 320 * scale, 192 * scale, 3.9, scheduled));
  if (passenger) mirrors.push(mirrorPane(passenger, renderer,
    new THREE.Vector3(.88, .046, .473).normalize(), 224 * scale, 176 * scale, 1.38, scheduled));
  if (!mirrors.length) return;

  const views: typeof mirrors = [];
  const reflection = {
    views,
    intersectsSphere(sphere: THREE.Sphere) {
      for (const view of views) if (view.frustum.intersectsSphere(sphere)) return true;
      return false;
    },
    // Returns true while a mirror still shows a carried view.
    render(scene: THREE.Scene, dt = 0) {
      // Isolated on-demand frames, such as a lamp toggle while parked,
      // arrive after a long gap and may be the last for a while.
      if (!scheduled || !(dt > 0) || dt >= .1) {
        for (const view of views) view.render(scene);
        return false;
      }
      let next: (typeof views)[number] | undefined, most = 0, fresh = false;
      for (const view of views) {
        view.measure(dt);
        if (!view.valid) { fresh = true; continue; }
        // The longest wait goes first, so that mirrors take turns. Drift
        // and the size of the glass break ties. A still view is refreshed
        // now and then for moving shadows, lamps and wind.
        const waited = Math.round(view.age / dt);
        const need = waited + Math.min(.99, view.drift * Math.sqrt(view.area) / 1e5);
        if ((view.drift > .5 || view.age > .25) && need > most) { most = need; next = view; }
      }
      let carried = false;
      for (const view of views) {
        // Past a few dozen pixels, or a missed turn, carrying shows.
        const overdue = view.drift > 40 || (view.drift > .5 && view.age > (Math.max(3, views.length) + .5) * dt);
        if (!view.valid || overdue || (!fresh && view === next)) view.render(scene);
        else {
          view.hold();
          if (view.drift > .5) carried = true;
        }
      }
      return carried;
    },
  };
  return {
    // The live glass replaces silver only when seated, so it is absent
    // from the normal exterior shader compilation.
    prepare() {
      return new THREE.Group().add(...mirrors.map(mirror => mirror.prepare()));
    },
    aim(camera: THREE.PerspectiveCamera, seated: boolean) {
      views.length = 0;
      if (seated) camera.updateMatrixWorld();
      for (const mirror of mirrors) {
        if (mirror.aim(camera, seated)) views.push(mirror);
        else mirror.forget();
      }
      if (views.length) return reflection;
    },
    dispose() {
      for (const mirror of mirrors) mirror.dispose();
    },
  };
}
