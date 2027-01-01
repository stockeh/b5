import type { CameraView } from "./chase";
import type { World } from "./world";
import type { LoadTracker } from "./smooth-loading";

// Give queued draws a chance to finish. If a driver never signals the
// fence, let presentation catch up without forcing a synchronous readback.
export function gpuIdle(gl: WebGL2RenderingContext, limit = 250) {
  const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
  gl.flush();
  if (!fence) return Promise.resolve();
  const until = performance.now() + limit;
  return new Promise<void>(resolve => {
    const poll = () => {
      const idle = gl.getSyncParameter(fence, gl.SYNC_STATUS) === gl.SIGNALED || gl.isContextLost();
      if (idle || performance.now() > until) {
        gl.deleteSync(fence);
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
    // Phones use the single sky layer, without a second cloud panorama.
    const movingFrames = world.mobile ? 1 : 4;
    for (let i = 0; i < movingFrames; i++) frame("home", "chase", step, minutes);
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
