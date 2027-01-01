import type { CameraView } from "@/components/flagstaff/chase";

// Pointer events handle the game gestures. Cancel the separate native
// touch gesture before Safari starts its long-press magnifier.
export function suppressLongPress(surface: HTMLElement, signal: AbortSignal) {
  surface.addEventListener("touchstart", event => {
    if (event.cancelable) event.preventDefault();
  }, { passive: false, signal });
}

function cameraDrag(
  canvas: HTMLCanvasElement,
  drag: (dx: number, dy: number, span: number, height: number) => void,
  release: () => void,
  start?: () => void,
) {
  let pointer: number | undefined;
  let x = 0, y = 0;
  let moved = false;

  function down(event: PointerEvent) {
    if (event.button !== 0 || pointer !== undefined) return;
    canvas.setPointerCapture(event.pointerId);
    pointer = event.pointerId;
    x = event.clientX;
    y = event.clientY;
    moved = false;
    start?.();
  }

  function move(event: PointerEvent) {
    if (event.pointerId !== pointer) return;
    const dx = event.clientX - x, dy = event.clientY - y;
    if (!moved && Math.hypot(dx, dy) < (event.pointerType === "touch" ? 8 : 2)) return;
    moved = true;
    x = event.clientX;
    y = event.clientY;
    const height = canvas.parentElement!.clientHeight;
    const span = Math.max(550, Math.min(canvas.clientWidth, height * 1.6));
    drag(dx, dy, span, height);
  }

  function up(event: PointerEvent) {
    if (event.pointerId !== pointer) return;
    pointer = undefined;
    release();
  }

  function releasePointers() {
    if (pointer !== undefined) {
      if (canvas.hasPointerCapture(pointer)) canvas.releasePointerCapture(pointer);
      release();
    }
    pointer = undefined;
  }

  const controller = new AbortController();
  const options = { signal: controller.signal };
  suppressLongPress(canvas, controller.signal);
  canvas.addEventListener("touchstart", event => {
    if (event.targetTouches.length > 1) releasePointers();
  }, options);
  canvas.addEventListener("pointerdown", down, options);
  canvas.addEventListener("pointermove", move, options);
  canvas.addEventListener("pointerup", up, options);
  canvas.addEventListener("pointercancel", up, options);
  canvas.addEventListener("lostpointercapture", up, options);
  window.addEventListener("resize", releasePointers, options);
  window.addEventListener("pagehide", releasePointers, options);
  return {
    releasePointers,
    dispose() {
      controller.abort();
      releasePointers();
    },
  };
}

export function homePointers(canvas: HTMLCanvasElement, preview: {
  pan: (azimuth: number, elevation: number) => void;
  release: () => void;
}, redraw: () => void) {
  return cameraDrag(canvas, (dx, dy, span, height) => {
    preview.pan(dx * 2 * Math.PI / span, dy * 2.2 / height);
    redraw();
  }, preview.release);
}

// Each mounted view keeps its own aim for the lifetime of the drive.
export function cameraAngles() {
  return {
    chase: { azimuth: 0, elevation: 0 },
    hood: { azimuth: 0, elevation: 0 },
    driver: { azimuth: 0, elevation: 0 },
  };
}

// Only the scene receives camera drags. Capturing keeps the same gesture
// when a finger crosses a driving control or the footer.
export function drivingPointers(
  canvas: HTMLCanvasElement,
  angles = cameraAngles(),
  view: CameraView = "chase",
) {
  let offset = angles[view];
  let changed = false;
  let returnAt = 0;
  let fromAzimuth = 0, fromElevation = 0;

  // Resume from the angle held during Settings, with the same grace
  // period as a newly released drag.
  function scheduleReturn() {
    if (view !== "chase" || (!offset.azimuth && !offset.elevation)) return;
    fromAzimuth = offset.azimuth;
    fromElevation = offset.elevation;
    returnAt = performance.now() + 2300;
  }
  scheduleReturn();

  const { releasePointers, dispose } = cameraDrag(canvas, (dx, dy, span, height) => {
    const elevation = offset.elevation + dy * 2.2 / height;
    if (view === "chase") {
      const angle = offset.azimuth + dx * 2 * Math.PI / span;
      // Take the shorter arc back, even after dragging multiple full circles.
      offset.azimuth = Math.atan2(Math.sin(angle), Math.cos(angle));
      offset.elevation = Math.max(-0.19, Math.min(0.76, elevation));
    } else {
      const limit = view === "driver" ? 1.72 : 1.45;
      offset.azimuth = Math.max(-limit, Math.min(limit, offset.azimuth + dx * Math.PI / span));
      // Leave the hood stop in place, but let the driver look overhead.
      offset.elevation = Math.max(view === "driver" ? -1.65 : -0.45, Math.min(0.65, elevation));
    }
    changed = true;
  }, scheduleReturn, () => { returnAt = 0; });

  function resetChase() {
    returnAt = 0;
    if (view === "chase") offset.azimuth = offset.elevation = 0;
    changed = true;
  }

  function update(now: number) {
    if (returnAt && now >= returnAt) {
      // Ease with zero velocity and acceleration at both ends.
      const t = Math.min(1, (now - returnAt) / 1450);
      const weight = 1 - t ** 3 * (10 - 15 * t + 6 * t * t);
      offset.azimuth = weight * fromAzimuth;
      offset.elevation = weight * fromElevation;
      if (t === 1) returnAt = 0;
      changed = true;
    }
    const redraw = changed;
    changed = false;
    return redraw;
  }

  return {
    update,
    reset() {
      releasePointers();
      resetChase();
    },
    get offset() { return offset; },
    get view() { return view; },
    setView(next: CameraView) {
      view = next;
      offset = angles[view];
      resetChase();
    },
    dispose,
  };
}

export function bindPinch(
  canvas: HTMLCanvasElement, read: () => number, change: (value: number) => void,
  min: number, max: number,
) {
  const controller = new AbortController();
  const options = { passive: false, signal: controller.signal };
  let distance = 0;
  let fov = read();
  function zoom(scale: number) {
    fov = Math.max(min, Math.min(max, fov * scale));
    change(Math.round(fov));
  }

  function pinch(event: TouchEvent) {
    const touches = event.targetTouches;
    if (touches.length !== 2) {
      distance = 0;
      return;
    }
    if (event.cancelable) event.preventDefault();
    const [a, b] = touches;
    const next = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
    if (!distance) fov = read();
    else if (next) zoom(distance / next);
    distance = next;
  }
  canvas.addEventListener("touchstart", pinch, options);
  canvas.addEventListener("touchmove", pinch, options);
  canvas.addEventListener("touchend", pinch, options);
  canvas.addEventListener("touchcancel", pinch, options);

  // Safari trackpads send gesture events without screen touches.
  let previousScale = 1;
  canvas.addEventListener("gesturestart", event => {
    event.preventDefault();
    previousScale = 1;
    fov = read();
  }, options);
  canvas.addEventListener("gesturechange", event => {
    event.preventDefault();
    const { scale } = event as Event & { scale: number };
    if (!distance && scale > 0) zoom(previousScale / scale);
    previousScale = scale;
  }, options);

  // Chromium and Firefox expose trackpad pinches as Ctrl+wheel.
  let lastWheel = -Infinity;
  canvas.addEventListener("wheel", event => {
    if (!event.ctrlKey) return;
    event.preventDefault();
    if (event.timeStamp - lastWheel > 200) fov = read();
    lastWheel = event.timeStamp;
    zoom(Math.exp(event.deltaY / 100));
  }, options);
  return () => controller.abort();
}
