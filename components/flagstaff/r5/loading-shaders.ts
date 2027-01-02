import * as THREE from "three";
import { crownCoverage } from "../display-shading";

// Starts linking desktop shaders while the CPU is still building.
// Reuses the frame's own prepare() so every program is compiled against
// the same targets. The regular prepare() later finds them linked and
// compiles anything that changed since.

type Prepare = (signal: AbortSignal) => Promise<unknown>;

export function shaderPrewarm(world: { renderer: THREE.WebGLRenderer; scene: THREE.Scene }, prepare: Prepare, signal: AbortSignal) {
  const { renderer, scene } = world;
  const gl = renderer.getContext();
  const supported = !!gl.getExtension("KHR_parallel_shader_compile");
  const stats = { passes: 0, scenery: 0 };

  function link(objects: THREE.Object3D[]) {
    if (!supported || signal.aborted || gl.isContextLost()) return 0;
    const before = renderer.info.programs?.length ?? 0;
    const own = Object.prototype.hasOwnProperty.call(scene, "traverse"), traverse = scene.traverse;
    // prepare() walks the scene synchronously before its first await.
    // Lights are gathered with traverseVisible and stay complete.
    scene.traverse = visit => { for (const object of objects) visit(object); };
    try {
      prepare(signal).catch(() => {});
    } catch { /* The regular pass reports real failures. */ } finally {
      if (own) scene.traverse = traverse; else Reflect.deleteProperty(scene, "traverse");
    }
    gl.flush();
    return (renderer.info.programs?.length ?? 0) - before;
  }

  return {
    stats,
    // Full-screen passes depend on nothing built later.
    passes() { stats.passes = link([]); },
    // Scenery is final once sunlight has wrapped it. The car is still
    // being assembled, and display shading edits two cutouts later.
    scenery(car: THREE.Object3D) {
      if (!supported) return;
      const skip = new Set<THREE.Object3D>(), shared = new Set<THREE.Material>();
      car.traverse(o => {
        skip.add(o);
        const m = (o as THREE.Mesh).material;
        if (m) for (const one of [m].flat()) shared.add(one);
      });
      const later = (o: THREE.Mesh) => [o.material].flat().some(m => shared.has(m) ||
        ((m as THREE.ShaderMaterial).isShaderMaterial ? !!crownCoverage((m as THREE.ShaderMaterial).fragmentShader)
          : !!o.geometry?.attributes.retention));
      const objects: THREE.Object3D[] = [];
      scene.traverse(o => {
        const mesh = o as THREE.Mesh;
        if (!skip.has(o) && mesh.material && !later(mesh)) objects.push(o);
      });
      stats.scenery = link(objects);
    },
  };
}
