import type { CameraView } from "./chase";
import type { World } from "./world";
import type { LoadTracker } from "./smooth-loading";

// Resolves once the GPU has executed everything queued so far, without
// blocking the page. Some browsers report fences late or never, so after
// `limit` ms a one-pixel readback finishes the wait.
export function gpuIdle(gl: WebGL2RenderingContext, limit = 250) {
  const drain = () => {
    if (gl.isContextLost() || gl.getParameter(gl.READ_FRAMEBUFFER_BINDING)) return;
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
  };
  const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
  if (!fence) { drain(); return Promise.resolve(); }
  gl.flush();
  const until = performance.now() + limit;
  return new Promise<void>(resolve => {
    const poll = () => {
      const idle = gl.getSyncParameter(fence, gl.SYNC_STATUS) === gl.SIGNALED || gl.isContextLost();
      if (idle || performance.now() > until) {
        gl.deleteSync(fence);
        if (!idle) drain();
        resolve();
      } else setTimeout(poll, 4);
    };
    poll();
  });
}

interface Warmup {
  world: World;
  minutes: number;
  fixedSun: boolean;
  // Draws one frame. `minutes` and `headlights` override the settings.
  frame(mode: "home" | "play", view: CameraView, dt: number, minutes: number, headlights?: boolean): void;
  restart(): void;
}

const step = 1 / 60;

// Runs the paths that only open once the car moves: the second cloud
// panorama, scheduled mirrors, motion blur, daylight scattering after a
// night start, and the headlamps. Ends where the first frame begins.
export async function warmDrive({ world, minutes, fixedSun, frame, restart }: Warmup, track: LoadTracker) {
  const views: CameraView[] = world.mobile ? ["chase", "driver"] : ["chase", "hood", "driver"];
  const night = world.sky.sun.y < .05;
  const jobs: [string, () => void][] = [];
  if (night && !fixedSun) jobs.push(["Preparing daylight for later", () => {
    frame("play", "chase", 0, 800);
    frame("play", "chase", step, 800);
  }]);
  jobs.push(["Starting the cloud and light buffers", () => {
    frame("home", "chase", 0, minutes);
    for (let i = 0; i < 4; i++) frame("home", "chase", step, minutes);
  }]);
  const names: Record<CameraView, string> = { chase: "Chase camera", hood: "Hood camera", driver: "Driver’s seat and mirrors" };
  for (const view of views) jobs.push([names[view], () => {
    frame("play", view, 0, minutes);
    frame("play", view, step, minutes, true);
    frame("play", view, step, minutes);
  }]);
  for (let i = 0; i < jobs.length; i++) {
    track.work("warm", i / jobs.length, jobs[i][0]);
    await track.paint();
    jobs[i][1]();
  }
  restart();
  world.windTime.value = 0;
}
