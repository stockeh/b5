import * as THREE from "three";
import { GraphicsError } from "./loading";

type Program = NonNullable<THREE.WebGLRenderer["info"]["programs"]>[number];
type Progress = (done: number, total: number) => Promise<void>;

function surface(object: THREE.Object3D) {
  return object instanceof THREE.Mesh || object instanceof THREE.Line ||
    object instanceof THREE.Points || object instanceof THREE.Sprite;
}

// A material count is a poor estimate of GPU work. Hundreds of trim
// pieces can share a program and a single pane can link two (front/back).
// Refill on individual link completions without waiting for the slowest
// program or forcing a synchronous uniform lookup on its peers.
export function shaderQueue(
  renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera,
  target: THREE.WebGLRenderTarget, parallel: KHR_parallel_shader_compile, signal: AbortSignal,
) {
  const gl = renderer.getContext();
  const programs = renderer.info.programs!;
  const limit = Math.min(12, Math.max(4, navigator.hardwareConcurrency || 4));

  async function link(
    objects: THREE.Object3D[], capacity: number, progress?: Progress,
    post?: { scene: THREE.Scene; camera: THREE.Camera },
    append?: () => Promise<void>,
  ) {
    const pending = new Set<Program>();
    let next = 0, reported = 0, lastLink = performance.now();
    const group = new THREE.Group();
    // Three acquires each program synchronously during traverse. Borrow
    // the actual meshes without reparenting or descending into children.
    group.traverse = visit => {
      const stop = programs.length + capacity - pending.size;
      while (next < objects.length && programs.length < stop) visit(objects[next++]);
    };

    while (post || append || next < objects.length || pending.size) {
      signal.throwIfAborted();
      if (append && next === objects.length) {
        await append();
        append = undefined;
        continue;
      }
      if (gl.isContextLost()) throw new GraphicsError("WebGL context lost");
      if (pending.size < capacity && (post || next < objects.length)) {
        const previous = renderer.getRenderTarget();
        const start = programs.length;
        try {
          if (post) {
            renderer.setRenderTarget(null);
            renderer.compile(post.scene, post.camera);
            post = undefined;
          }
          renderer.setRenderTarget(target);
          renderer.compile(group, camera, scene);
        } finally {
          renderer.setRenderTarget(previous);
        }
        for (let i = start; i < programs.length; i++) pending.add(programs[i]);
        gl.flush();
        // Checking even KHR status directly behind a cold render pass
        // can force a synchronous trip through WebKit's GPU process.
        if (!progress && pending.size) {
          await new Promise(resolve => setTimeout(resolve, 16));
          signal.throwIfAborted();
        }
      }
      let finished = 0;
      for (const program of pending) {
        if (!gl.getProgramParameter(program.program as WebGLProgram, parallel.COMPLETION_STATUS_KHR)) continue;
        program.getUniforms();
        pending.delete(program);
        finished++;
        // Spread reflection of optional bindings over separate frames.
        if (!progress) break;
      }
      if (finished) lastLink = performance.now();
      // Startup has its own visibility-aware watchdog. A stalled optional
      // link after Play must not keep a timer and the scene alive forever.
      else if (!progress && performance.now() - lastLink > 30_000) return;
      if (finished && next > reported && next < objects.length) {
        reported = next;
        await progress?.(next, objects.length);
      }
      if (pending.size && (!finished || !progress))
        await new Promise(resolve => setTimeout(resolve, progress ? 8 : 16));
    }
  }

  return async function prepare(
    variants: THREE.Group, post: THREE.Scene, screen: THREE.Camera, model: THREE.Group,
    settled: Promise<void>, progress?: Progress,
  ) {
    const first = new Set<THREE.Object3D>();
    const include = (object: THREE.Object3D) => { if (surface(object)) first.add(object); };
    variants.traverse(include);
    // Capture the intact car before camera-specific occlusion hides the
    // cockpit. Keep all depth variants and mirror materials in this pass.
    model.traverseVisible(include);
    const foreground = [...first];
    const split = foreground.length;
    const report = (n: number, total: number) => {
      const part = n < split ? .5 * n / split : .5 + .5 * (n - split) / (total - split);
      return progress?.(part, 1) ?? Promise.resolve();
    };
    // Append scenery as soon as its instance tiles are selected. When
    // linking is slow, keep feeding the same queue across the boundary.
    await link(foreground, limit, report, { scene: post, camera: screen }, async () => {
      await settled;
      signal.throwIfAborted();
      const local: THREE.Object3D[] = [];
      scene.traverseVisible(object => {
        if (surface(object) && !first.has(object)) {
          first.add(object);
          local.push(object);
        }
      });
      // Start the layered asphalt early alongside the terrain.
      const physical = (o: THREE.Object3D) => (o as THREE.Mesh).material instanceof THREE.MeshPhysicalMaterial;
      local.sort((a, b) => Number(physical(b)) - Number(physical(a)));
      foreground.push(...local);
    });
    const spare: THREE.Object3D[] = [];
    scene.traverse(object => {
      if (surface(object) && !first.has(object)) spare.push(object);
    });
    // Only optional precompilation continues. No visibility, layer, or
    // draw state changes. A mesh needed sooner can always render normally.
    // Nearby instances can enter view before damage or a wheel swap.
    spare.sort((a, b) => Number(b instanceof THREE.InstancedMesh) - Number(a instanceof THREE.InstancedMesh));
    return () => link(spare, 3);
  };
}
