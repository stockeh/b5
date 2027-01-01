import type * as THREE from "three";
import { displayFilter } from "./display-filter";
import { displayShading } from "./display-shading";
import { setRenderDensity } from "./render-density";

// Per-display quality. A 1x monitor shows each pixel at four times the
// area of a Retina pixel, so the same 4x MSAA, five foliage coverage
// levels and per-pixel dither read as hard edges. Standard-density
// displays render above native resolution inside the existing desktop
// budget, or beyond it while a capable GPU has headroom. High-density
// displays and phones keep the direct path.

const desktopBudget = 3350000;
const mobileBudget = 1200000;
// A 2560 x 1440 monitor at 1x is 3.69 MP. Showing it 1:1 avoids a soft
// browser upscale for a tenth more pixels than the usual budget.
const nativeBudget = 3700000;
// Room for 1.25x per axis on a fullscreen 2560 x 1440 monitor.
const headroomBudget = 5800000;
const maxSupersample = 1.5;

export type DisplayProfile = {
  name: "standard" | "scaled" | "retina" | "mobile";
  density: number; // device pixels per CSS pixel
  output: number; // canvas pixels per CSS pixel
  render: number; // scene pixels per CSS pixel
  supersample: number; // scene pixels per canvas pixel, per axis
  smoothing: number; // strength of the fallback edge filter
  resolve: boolean;
  extended: boolean; // draws more pixels than the usual desktop budget
};
export type DisplayState = { profile: DisplayProfile; width: number; height: number };

export function displayEnabled(search = typeof location === "undefined" ? "" : location.search) {
  const query = new URLSearchParams(search);
  return query.get("display") !== "0" && query.get("gfx") !== "0";
}

const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));

export function displayProfile(
  density: number, width: number, height: number, mobile = false, limit = maxSupersample,
  headroom = false,
): DisplayProfile {
  const dpr = Number.isFinite(density) && density > 0 ? density : 1;
  const area = Math.max(1, width * height);
  const budget = Math.sqrt((mobile ? mobileBudget : desktopBudget) / area);
  const base = Math.min(dpr, 2, budget);
  if (mobile || dpr >= 1.75) {
    return { name: mobile ? "mobile" : "retina", density: dpr, output: base, render: base,
      supersample: 1, smoothing: 0, resolve: false, extended: false };
  }
  const output = Math.max(base, Math.min(dpr, 1, Math.sqrt(nativeBudget / area)));
  // Taper the extra samples as the panel nears Retina density.
  const coarse = clamp((1.75 - dpr) / .75, 0, 1);
  const wanted = Math.max(output, Math.min(2, output * (1 + (limit - 1) * coarse)));
  const fitTo = (cap: number) => {
    const render = Math.max(output, Math.min(wanted, cap));
    // Below this the fallback filter does as well for less.
    return render < output * 1.15 ? output : render;
  };
  const usual = fitTo(budget);
  const render = headroom ? fitTo(Math.sqrt(headroomBudget / area)) : usual;
  const supersample = render / output;
  return {
    name: dpr > 1.1 ? "scaled" : "standard", density: dpr, output, render, supersample,
    smoothing: supersample > 1 ? 0 : .4 * (.5 + .5 * coarse), resolve: true,
    extended: render > usual,
  };
}

// WebGL reports no speed class, so read it from the adapter name. "fast"
// adapters start above the usual budget. "unknown" ones, such as Safari's
// masked "Apple GPU", try it once driving has run smoothly.
export type GpuClass = "fast" | "unknown" | "modest" | "software";
export function gpuClass(name: string): GpuClass {
  if (/swiftshader|llvmpipe|softpipe|software|basic render/i.test(name)) return "software";
  if (/apple m\d+ (pro|max|ultra)/i.test(name)) return "fast";
  if (/rtx\s*([3-9]0[6-9]0|20[7-9]0|a[4-6]000|[4-6]000)/i.test(name)) return "fast";
  if (/radeon.*(rx\s*[6-9][7-9]\d0|rx\s*90[67]0|pro w[6-9])/i.test(name)) return "fast";
  if (/arc.*(a7|b5)/i.test(name)) return "fast";
  if (/intel|uhd|iris|mali|adreno|powervr|apple m\d|radeon(\(tm\))? (graphics|vega)|geforce (mx|gt )/i.test(name)) return "modest";
  return "unknown";
}

// Give back supersampling when a desktop GPU cannot hold about 50 fps.
// If fewer pixels do not help, the limit is elsewhere (a 30 Hz panel, a
// frame cap or the CPU), so restore them and stop adjusting.
// `steps` are shares of the extra samples, highest first. Starting below
// the top, the governor tries the top after a smooth stretch.
export function supersampleGovernor(steps = [1, .5, 0], start = 0) {
  let level = 0, elapsed = 0, frames = 0, slow = 0, longest = 0;
  let calm = 0, patience = 20, settle = 1, trial = 0, locked = false, climbing = false, proving = 0;
  const reset = () => { elapsed = frames = slow = longest = 0; };
  function restart(next = steps, from = start) {
    steps = next; start = from;
    level = from; climbing = from > 0;
    calm = trial = proving = 0; patience = climbing ? 5 : 20; settle = 1; locked = false;
    reset();
  }
  restart();
  return {
    get share() { return steps[level]; },
    restart,
    update(dt: number) {
      if (locked || steps.length < 2) return false;
      if (dt <= 0 || dt >= .12) { reset(); return false; }
      if (settle > 0) { settle -= dt; return false; }
      elapsed += dt;
      frames++;
      if (dt > .021) slow++;
      longest = Math.max(longest, dt);
      if (elapsed < 2.5) return false;
      const mean = (elapsed - longest) / (frames - 1);
      const struggling = mean > .0205 && slow > .5 * frames;
      const span = elapsed;
      reset();
      const before = level;
      if (trial) {
        const helped = mean < trial * .93;
        trial = 0;
        if (!helped) { level--; locked = true; }
      } else if (struggling && level < steps.length - 1) {
        // Right after stepping up, the lower level is known to be smooth.
        trial = proving > 0 ? 0 : mean;
        proving = 0;
        level++;
        calm = 0;
        climbing = false;
        patience = Math.min(Math.max(patience, 20) * 2, 160);
      } else if (!struggling && level && mean < .0178) {
        calm += span;
        if (calm >= patience) {
          level = climbing ? 0 : level - 1;
          calm = 0;
          proving = 10;
          if (climbing) { climbing = false; patience = 20; }
        }
      } else calm = 0;
      if (level === before) proving -= span;
      if (level === before) return false;
      settle = 1;
      return true;
    },
  };
}

// Report a change of the display under this window. Moving between
// monitors can change devicePixelRatio at a constant CSS size, which a
// content-box ResizeObserver never reports.
export function watchDisplay(onChange: () => void, element?: Element, host: Window = window) {
  let density = host.devicePixelRatio;
  let query: MediaQueryList | undefined;
  let frame = 0;
  const controller = new AbortController();
  const { signal } = controller;
  function flush() {
    frame = 0;
    if (host.devicePixelRatio === density) return;
    density = host.devicePixelRatio;
    arm();
    onChange();
  }
  // One move raises several events. Handle them together next frame.
  function check() {
    if (signal.aborted || frame || host.devicePixelRatio === density) return;
    frame = host.requestAnimationFrame(flush);
  }
  function arm() {
    query?.removeEventListener("change", check);
    query = host.matchMedia(`(resolution: ${density}dppx)`);
    query.addEventListener("change", check, { signal });
  }
  arm();
  host.addEventListener("resize", check, { signal });
  host.addEventListener("pageshow", check, { signal });
  host.document?.addEventListener("visibilitychange", check, { signal });
  let observer: ResizeObserver | undefined;
  if (element && typeof ResizeObserver === "function") {
    observer = new ResizeObserver(check);
    try {
      observer.observe(element, { box: "device-pixel-content-box" });
    } catch {
      // Safari lacks this box. The media query still covers it.
      observer.disconnect();
    }
  }
  // Some environments, including device emulation, change the ratio
  // silently. A parked car draws nothing, so look once a second.
  const poll = host.setInterval(check, 1000);
  return () => {
    host.clearInterval(poll);
    controller.abort();
    observer?.disconnect();
    if (frame) host.cancelAnimationFrame(frame);
    frame = 0;
  };
}

function adapter(renderer: THREE.WebGLRenderer) {
  const gl = renderer.getContext();
  const info = gl.getExtension("WEBGL_debug_renderer_info");
  return gpuClass(String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER) ?? ""));
}

// Owned by the viewer. With ?display=0 or ?gfx=0 every hook is inert
// apart from publishing the render density.
type DisplayQuality = {
  fit(w: number, h: number, native: number): number;
  publish(ratio: number): void;
  due(dt: number): boolean;
  prepare(scene: THREE.Scene): Promise<void>;
  dispose(): void;
};

export function displayQuality(renderer: THREE.WebGLRenderer, mobile: boolean): DisplayQuality {
  const canvas = renderer.domElement;
  const cssWidth = () => Math.max(canvas.clientWidth, 1), cssHeight = () => Math.max(canvas.clientHeight, 1);
  if (!displayEnabled()) {
    setRenderDensity(Math.min(window.devicePixelRatio, 2,
      Math.sqrt((mobile ? mobileBudget : desktopBudget) / (cssWidth() * cssHeight()))));
    return {
      fit: (_w: number, _h: number, native: number) => native,
      publish: setRenderDensity,
      due: () => false,
      prepare: async () => {},
      dispose() {},
    };
  }
  // ?ssaa=N pins the supersampling limit for comparisons and lifts the budget.
  const pinned = Number(new URLSearchParams(location.search).get("ssaa"));
  const fixed = pinned >= 1;
  const gpu = mobile ? "modest" : adapter(renderer);
  const ceiling = fixed ? Math.min(pinned, 2) : gpu === "software" ? 1 : maxSupersample;
  const headroom = fixed || gpu === "fast" || gpu === "unknown";
  const governor = supersampleGovernor();
  let shading: ReturnType<typeof displayShading> | undefined;
  const profileAt = (w: number, h: number, share: number) => {
    const full = displayProfile(window.devicePixelRatio, w, h, mobile, ceiling, headroom);
    if (share === 1 || full.supersample === 1) return full;
    const reduced = 1 + (full.supersample - 1) * share;
    // Express the reduced factor before the density taper.
    const coarse = clamp((1.75 - full.density) / .75, .01, 1);
    return displayProfile(full.density, w, h, mobile, 1 + (reduced - 1) / coarse, headroom);
  };
  const choose = (w: number, h: number) => profileAt(w, h, governor.share);
  // Skip shares that land on the same resolution, so that each step
  // down saves enough work to judge.
  let planned = "";
  const plan = (w: number, h: number) => {
    const full = profileAt(w, h, 1);
    const usual = displayProfile(full.density, w, h, mobile, ceiling).supersample;
    const extra = full.supersample - 1;
    // Between the top and none, rest at the usual budget or halfway.
    const middle = full.extended && usual > 1 ? (usual - 1) / extra : .5;
    const between = extra > 0 ? profileAt(w, h, middle).supersample : 1;
    const steps = extra <= 0 ? [1] : between > 1 && full.supersample - between > .1 ? [1, middle, 0] : [1, 0];
    const key = `${full.density}/${steps.length}/${full.extended}`;
    if (key === planned) return;
    planned = key;
    const climb = !fixed && gpu === "unknown" && full.extended;
    governor.restart(steps, !climb ? 0 : usual > 1 && steps.length === 3 ? 1 : steps.length - 1);
  };
  plan(cssWidth(), cssHeight());
  const state: DisplayState = { profile: choose(cssWidth(), cssHeight()), width: 0, height: 0 };
  // Materials are built before the first resize.
  setRenderDensity(state.profile.render);
  // The page listens on the canvas and redraws even when parked.
  const unwatch = watchDisplay(() => canvas.dispatchEvent(new Event("displaychange")), canvas);
  const drawingBuffer = renderer.getDrawingBufferSize;
  const filter = mobile ? null : displayFilter(renderer, state);
  // Scene passes size their targets and subpixel geometry from the
  // drawing buffer. Report the scene buffer, which can exceed the canvas.
  if (filter) renderer.getDrawingBufferSize = size =>
    state.width ? size.set(state.width, state.height) : drawingBuffer.call(renderer, size);

  return {
    fit(w, h) {
      plan(w, h);
      const profile = state.profile = choose(w, h);
      const cw = Math.max(1, Math.floor(w * profile.output)), ch = Math.max(1, Math.floor(h * profile.output));
      state.width = Math.round(cw * profile.supersample);
      state.height = Math.round(ch * profile.supersample);
      canvas.dataset.display = profile.name;
      canvas.dataset.density = String(profile.density);
      canvas.dataset.supersample = profile.supersample.toFixed(2);
      filter?.fit();
      shading?.set(profile.resolve);
      return profile.output;
    },
    publish(ratio: number) {
      setRenderDensity(state.profile.supersample > 1 ? state.profile.render : ratio);
    },
    // True when the next frame needs resize(). Also covers browsers that
    // send no event for a density change.
    due(dt: number) {
      if (window.devicePixelRatio !== state.profile.density) return true;
      if (fixed || mobile || ceiling === 1) return false;
      return governor.update(dt);
    },
    prepare: async scene => {
      if (!filter) return;
      shading = displayShading(scene);
      shading.set(state.profile.resolve);
      await filter.prepare();
    },
    dispose() {
      unwatch();
      shading?.dispose();
      filter?.dispose();
      renderer.getDrawingBufferSize = drawingBuffer;
    },
  };
}
