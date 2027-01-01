import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { lighting } from "@/cars/1998b5a4/app/b5/reflections";
import { crashCar } from "@/components/flagstaff/car";
import { crashTest } from "@/components/flagstaff/crash-test";
import { cg } from "@/components/flagstaff/collisions";
import { stepSeconds } from "@/components/flagstaff/game";

export type Phase = "ready" | "running" | "paused" | "done";
export type Result = { mm: number; kJ: number };
type Settings = { scenario: string; speed: number; rate: number };
type Test = ReturnType<typeof crashTest>;

function obstacle({ width, depth, height, pole }: Test["barrier"]) {
  const geometry = pole
    ? new THREE.CylinderGeometry(width / 2, width / 2, height, 48)
    : new RoundedBoxGeometry(width, height, depth, 2, .018);
  const material = new THREE.MeshStandardMaterial({ color: 0x5d636a, roughness: .78, transparent: true });
  // Mark the target with a strip of safety tape, continuous around the ends.
  material.onBeforeCompile = shader => {
    shader.vertexShader = "varying vec3 local;\n" + shader.vertexShader.replace(
      "#include <begin_vertex>", "#include <begin_vertex>\n local = position;",
    );
    shader.fragmentShader = "varying vec3 local;\n" + shader.fragmentShader.replace(
      "#include <color_fragment>", `
      #include <color_fragment>
      float band = ${(height / 2).toFixed(4)} - local.y;
      if (band > .06 && band < .22) {
        float stripe = (local.x + local.z + local.y) * 3.;
        diffuseColor.rgb = mix(vec3(.012), vec3(1.,.48,.015), step(.5,fract(stripe)));
        diffuseColor.a = mix(.23, 1., diffuseColor.a);
      }`,
    );
  };
  material.customProgramCacheKey = () => "barrier/" + height;
  const mesh = new THREE.Mesh(geometry, material);
  mesh.renderOrder = 10;
  mesh.castShadow = mesh.receiveShadow = true;
  return mesh;
}

function floor(environment: THREE.Texture, pose: THREE.Vector4) {
  const material = new THREE.MeshStandardMaterial({
    color: 0x959da8, roughness: .93, envMap: environment, envMapIntensity: .16,
  });
  // One-metre squares give the approach and loose parts a fixed scale. Add
  // diffuse occlusion under the floorpan to the moving directional shadow.
  material.onBeforeCompile = shader => {
    shader.uniforms.pose = { value: pose };
    shader.vertexShader = "varying vec2 point;\n" + shader.vertexShader.replace(
      "#include <begin_vertex>", "#include <begin_vertex>\n point = vec2(position.x, -position.y);",
    );
    shader.fragmentShader = "varying vec2 point; uniform vec4 pose;\n" + shader.fragmentShader.replace(
      "#include <opaque_fragment>", `
      vec2 dist = abs(fract(point + .5) - .5);
      vec2 aa = max(.5*fwidth(point), vec2(.001));
      vec2 lines = 1.-smoothstep(.004-aa, .004+aa, dist);
      float grid = max(lines.x, lines.y);
      vec2 offset = point - pose.xy;
      vec2 body = abs(vec2(dot(offset,pose.zw), dot(offset,vec2(pose.w,-pose.z))));
      vec2 d = max(body - vec2(.51,1.44), 0.) / .44;
      float noise = fract(52.982 * fract(dot(gl_FragCoord.xy,vec2(.06711,.005837))));
      outgoingLight *= (.3+.7*exp(-.015*dot(offset,offset))) *
        (1.-.88*exp(-dot(d,d))) * (1.+.23*grid+.035*(noise-.5));
      #include <opaque_fragment>`,
    );
  };
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(240, 240), material);
  mesh.rotation.x = -Math.PI / 2;
  mesh.receiveShadow = true;
  return mesh;
}

function release(mesh: THREE.Mesh<THREE.BufferGeometry, THREE.Material>) {
  mesh.removeFromParent();
  mesh.geometry.dispose();
  mesh.material.dispose();
}

export async function createRoom(
  canvas: HTMLCanvasElement, signal: AbortSignal, initial: Settings,
  onPhase: (phase: Phase) => void, onResult: (result: Result | null) => void,
) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = .88;
  renderer.shadowMap.enabled = true;
  const scene = new THREE.Scene();
  const environment = lighting(renderer);
  scene.environment = environment.texture;
  scene.background = new THREE.Color(0x242831);
  const fog = new THREE.Fog(scene.background, 20, 34);
  scene.fog = fog;
  const key = new THREE.DirectionalLight(0xfff9f2, 1.15);
  key.castShadow = true;
  key.shadow.mapSize.setScalar(matchMedia("(pointer: coarse)").matches ? 1024 : 2048);
  Object.assign(key.shadow.camera, { left: -8, right: 8, top: 8, bottom: -8, near: .2, far: 24 });
  key.shadow.camera.updateProjectionMatrix();
  key.shadow.normalBias = .012;
  key.shadow.radius = 3;
  const pose = new THREE.Vector4();
  const surface = floor(environment.texture, pose);
  let settings = initial;
  let test = crashTest(settings.scenario, settings.speed);
  let target = obstacle(test.barrier);
  scene.add(surface, target, key, key.target);

  const camera = new THREE.PerspectiveCamera(28, 1, .035, 55);
  const controls = new OrbitControls(camera, canvas);
  controls.rotateSpeed = .55;
  controls.panSpeed = .65;
  controls.maxPolarAngle = Math.PI / 2 - .02;
  controls.minDistance = .8;
  controls.maxDistance = 17;
  controls.maxTargetRadius = 2.8;
  let automatic = true;
  controls.addEventListener("start", () => { automatic = false; });
  let frame = 0;
  let previous = 0;
  let pending = 0;
  let revision = 0;
  let phase: Phase = "ready";

  function resize() {
    const { clientWidth: width, clientHeight: height } = canvas;
    if (!width || !height) return;
    const ratio = Math.min(devicePixelRatio, 2, Math.sqrt(2500000 / (width * height)));
    renderer.setDrawingBufferSize(width, height, ratio);
    camera.aspect = width / height;
    const portrait = camera.aspect < .7;
    const span = portrait ? Math.max(6.65 / camera.aspect, 13.5) : Math.max(9.25 / camera.aspect, 5.25);
    camera.fov = THREE.MathUtils.radToDeg(2 * Math.atan(span / 24));
    camera.updateProjectionMatrix();
    requestFrame();
  }

  // Frame the approach, then ease around the damaged corner after impact.
  // Dragging or zooming leaves the inspection angle under manual control.
  const delta = new THREE.Vector3();
  function follow() {
    const { x, z, yaw, damage } = test.state;
    const { barrier } = test;
    target.position.set(barrier.x, barrier.height / 2, barrier.z);
    target.rotation.y = barrier.yaw;
    const c = Math.cos(yaw), s = Math.sin(yaw);
    pose.set(x - cg*s, z + cg*c, c, s);
    key.target.position.set(x, 0, z);
    key.position.set(x - 4, 10, z - 3);
    const after = damage?.hits.length ? damage.clock - damage.hits[0].time : 0;
    const reveal = THREE.MathUtils.smoothstep(after, .55, 1.25);
    target.material.opacity = 1 - .76 * reveal;
    target.castShadow = reveal < .75;
    const portrait = camera.aspect < .7;
    const wheel = settings.scenario === "wheel";
    const gap = pose.y - barrier.z - barrier.depth / 2;
    const lead = THREE.MathUtils.clamp((gap - 1.95) * .57, 0, wheel ? 1.43 : 1.8);
    delta.set(pose.x, .38, pose.y - lead).sub(controls.cursor);
    controls.cursor.add(delta);
    if (automatic) {
      controls.target.copy(controls.cursor);
      const side = barrier.x > 0 ? 1 : -1;
      const turn = THREE.MathUtils.smoothstep(after, .12, 1.05);
      if (wheel) {
        // Look down the runway so a separated wheel stays in view as it rolls.
        if (portrait) camera.position.set(3.25, 7, 9.1);
        else camera.position.set(9, 3, 7.7);
        if (damage?.wheels[1] === 1) {
          camera.position.lerp(portrait ? delta.set(-1.2, 5.6, 10.2) : delta.set(-.5, 3.3, 11.3), turn);
        }
      } else {
        if (settings.scenario === "side") camera.position.set(5.5, 4.6, -9.6);
        else if (portrait) camera.position.set(barrier.width > 3 ? 0 : side * 4.8, 8.4, -7.5);
        else camera.position.set(side * 10.95, 3.92, -3.05);
        if (barrier.x) camera.position.applyAxisAngle(camera.up, -turn * THREE.MathUtils.clamp(.65*yaw, -1, 1));
        camera.position.multiplyScalar(1 - .13 * turn);
      }
      camera.position.add(controls.target);
    } else {
      controls.target.add(delta);
      camera.position.add(delta);
    }
  }

  function requestFrame() {
    if (!frame && !signal.aborted) frame = requestAnimationFrame(draw);
  }

  function setPhase(next: Phase) {
    phase = next;
    previous = 0;
    onPhase(phase);
    requestFrame();
  }

  function draw(time: number) {
    frame = 0;
    if (phase === "running") {
      if (previous) pending += Math.min(.05, (time - previous) / 1000) * settings.rate;
      previous = time;
      // Check mount failures at the debris solver's 120 Hz even if the
      // display misses a frame. A replay at 1× and one at quarter speed
      // should release the same folded shape with the same momentum.
      const tick = 2 * stepSeconds;
      while (pending >= tick && !test.done) {
        test.advance(tick);
        pending -= tick;
        // Keep every release tick, but only upload the last visible shape.
        car.update(test.state, test.ground, test.collisions, pending < tick || test.done);
      }
      const damage = test.state.damage;
      if (damage?.hits.length && damage.revision !== revision) {
        revision = damage.revision;
        const mm = Math.round(1000 * Math.max(0, ...damage.hits.map(hit => hit.depth)));
        const kJ = Math.round(damage.hits.reduce((sum, hit) => sum + hit.energy, 0) / 1000);
        onResult({ mm, kJ });
      }
      if (test.done) setPhase("done");
      else requestFrame();
    }
    follow();
    controls.target.y = Math.max(.12, controls.target.y);
    controls.update();
    renderer.render(scene, camera);
  }

  function reset(next = settings, reframe = true) {
    test = crashTest(next.scenario, next.speed);
    pending = 0;
    car.update(test.state, test.ground, test.collisions);
    if (settings.scenario !== next.scenario) {
      release(target);
      target = obstacle(test.barrier);
      scene.add(target);
      // The wheel can roll several car lengths past the pole.
      const wheel = next.scenario === "wheel";
      fog.far = wheel ? 48 : 34;
      key.shadow.camera.left = wheel ? -34 : -8;
      key.shadow.camera.updateProjectionMatrix();
    }
    settings = next;
    revision = 0;
    onResult(null);
    if (reframe) automatic = true;
    setPhase("ready");
  }

  const observer = new ResizeObserver(resize);
  let car: Awaited<ReturnType<typeof crashCar>>;
  function dispose() {
    cancelAnimationFrame(frame);
    observer.disconnect();
    controls.dispose();
    car?.dispose();
    key.shadow.dispose();
    release(surface);
    release(target);
    environment.dispose();
    renderer.dispose();
    renderer.forceContextLoss();
  }
  // compileAsync polls the WebGL programs until they finish. If the user
  // leaves during warmup, release the context once the poll has stopped.
  try {
    car = await crashCar(scene, signal);
    signal.throwIfAborted();
    follow();
    controls.update();
    car.update(test.state, test.ground, test.collisions);
    await renderer.compileAsync(scene, camera);
    signal.throwIfAborted();
    // compileAsync doesn't upload buffers or warm the shadow pass. Prime
    // the hidden engine bay and breakaway meshes before enabling Run.
    for (const program of renderer.info.programs ?? []) program.getUniforms();
    const hidden: THREE.Object3D[] = [];
    const culled: THREE.Object3D[] = [];
    scene.traverse(object => {
      if (!object.visible) {
        hidden.push(object);
        object.visible = true;
      }
      // The approach camera can miss the spare taillamps and rear trim.
      if (object.frustumCulled) {
        culled.push(object);
        object.frustumCulled = false;
      }
    });
    renderer.setScissor(0, 0, 1, 1);
    renderer.setScissorTest(true);
    renderer.render(scene, camera);
    renderer.setScissorTest(false);
    for (const object of hidden) object.visible = false;
    for (const object of culled) object.frustumCulled = true;
  } catch (error) {
    dispose();
    throw error;
  }
  signal.addEventListener("abort", dispose, { once: true });
  controls.addEventListener("change", requestFrame);
  resize();
  observer.observe(canvas);
  setPhase("ready");
  return {
    reset,
    configure(next: Settings) {
      const changed = settings.scenario !== next.scenario;
      if (changed || settings.speed !== next.speed) reset(next, changed);
      else settings = next;
    },
    play() {
      if (phase === "done") reset(settings, false);
      setPhase(phase === "running" ? "paused" : "running");
    },
  };
}
