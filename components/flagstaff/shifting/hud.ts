// Driving HUD under the minimap: RPM line over gear and speed. Plain DOM, updated
// once per animation frame and only where a value changed.

// Mirrors ShiftState in ./state.
export interface ShiftHudState {
  gear: number;        // -1 reverse, 0 neutral, 1..N forward
  rpm: number;
  redlineRpm: number;  // where redline starts
  maxRpm: number;      // right end of the line
  speedMph: number;    // absolute value
  manual: boolean;
  limiter: boolean;    // on the limiter or over-revving
  rejectedAt: number;  // performance.now() of last refused shift, 0 if none
}

export type ShiftHudUnits = "mph" | "km/h";

const kmPerMile = 3.6 / 2.236936;
const rejectWindow = 400; // ms; older refusals are stale on mount or reveal
const limiterHold = 120;  // ms; bridges the gaps between limiter cuts

const css = `
[data-shift-hud] {
  position: relative;
  container-type: inline-size;
  margin-top: 12px;
  isolation: isolate;
  pointer-events: none;
  user-select: none;
  -webkit-user-select: none;
  color: #fff;
  font-family: var(--font-red-hat-text, sans-serif);
  font-variant-numeric: tabular-nums;
  font-weight: 650;
  line-height: 1;
  white-space: nowrap;
  text-shadow: 0 0 1px #000c, 0 1px 3px #000d, 0 1px 8px #000a, 0 0 18px #0006;
}
[data-shift-hud][hidden] { display: none; }
/* Soft shade so white type and the thin line hold up over snow. */
[data-shift-hud] .shift-shade {
  position: absolute;
  inset: -40px -70px -60px calc(-1 * var(--edge, 32px));
  z-index: -1;
  overflow: hidden;
}
[data-shift-hud] .shift-shade::before {
  content: "";
  position: absolute;
  inset: 0 0 0 calc(var(--edge, 32px) - 70px);
  background: radial-gradient(closest-side, #00000066, #0000004a 35%, #00000026 62%, #0000000a 84%, transparent);
}
[data-shift-hud] .shift-rpm {
  position: relative;
  height: 4px;
  margin: 0 6% 10px;
  overflow: hidden;
  border-radius: 2px;
  background: #101112b3;
  box-shadow: 0 0 0 1px #00000073, 0 1px 5px #0009;
  transform: translateZ(0);
}
[data-shift-hud] .shift-rpm > div {
  position: absolute;
  inset: 0;
  overflow: hidden;
  background: #ffffff47;
}
[data-shift-hud] .shift-rpm > div > i {
  position: absolute;
  inset: 0;
  background: #fff;
  transform: translateX(-100%);
  will-change: transform;
}
[data-shift-hud] .shift-rpm > .shift-red {
  left: 100%;
  background: #b3201a;
}
[data-shift-hud] .shift-rpm > .shift-red > i { background: #ff6a5c; }
[data-shift-hud] .shift-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin: 0 6%;
  font-size: min(20cqi, 34px);
  letter-spacing: -0.035em;
}
[data-shift-hud] .shift-gear {
  box-sizing: border-box;
  display: grid;
  place-items: center;
  flex: none;
  width: 1.4em;
  aspect-ratio: 1;
  font-size: .7em;
  border: var(--hud-border, 1px solid #fffb);
  border-radius: 5px;
  background: var(--hud-fill, #1116);
}
[data-shift-hud] .shift-gear > span { display: block; }
[data-shift-hud] .shift-speed { text-align: right; }
[data-shift-hud] .shift-speed small {
  margin-left: .3em;
  font-size: .52em;
  font-weight: 550;
  letter-spacing: 0;
}
[data-shift-hud][data-limiter] .shift-rpm { box-shadow: 0 0 0 1px #00000059, 0 0 8px 1px #ff3b30b3; }
[data-shift-hud][data-limiter] .shift-rpm > div > i { background: #ff6a5c; }
[data-shift-hud][data-limiter] .shift-gear { border-color: #ff5a4f; }
[data-shift-hud][data-rejected] .shift-gear { border-color: #ff6a5c; background: #5a15127a; }

@media (prefers-reduced-motion: no-preference) {
  [data-shift-hud][data-limiter] .shift-rpm > div > i { animation: shift-limiter 140ms linear infinite alternate; }
  @keyframes shift-limiter { to { opacity: .65; } }
}

@container (max-width: 150px) {
  [data-shift-hud] .shift-rpm,
  [data-shift-hud] .shift-row { margin-inline: 0; }
}
@media (pointer: coarse) and (max-width: 1100px) {
  [data-shift-hud] .shift-row { font-size: min(19cqi, 34px); }
  [data-shift-hud] .shift-gear {
    width: 26px;
    border-radius: var(--hud-radius);
    font: var(--hud-font);
    letter-spacing: var(--hud-tracking);
    text-shadow: var(--hud-shadow);
  }
}
@media (any-pointer: coarse) and (max-height: 320px) {
  [data-shift-hud] { margin-top: 8px; }
  [data-shift-hud] .shift-rpm { height: 3px; margin-bottom: 6px; }
}
`;

const clamp01 = (v: number) => (v > 0 ? (v < 1 ? v : 1) : 0);

/**
 * Mounts the HUD in the flow of its parent, normally under the minimap.
 * `units` may be a getter so a settings change applies on the next frame.
 */
export function mountShiftHud(
  parent: HTMLElement,
  read: () => Readonly<ShiftHudState>,
  units: ShiftHudUnits | (() => ShiftHudUnits) = "mph",
): { setVisible(v: boolean): void; dispose(): void } {
  const doc = parent.ownerDocument;
  const win = doc.defaultView ?? window;
  const root = doc.createElement("div");
  root.setAttribute("data-shift-hud", "");
  root.innerHTML = `<style>${css}</style><div class="shift-shade"></div>`
    + `<div class="shift-rpm" aria-hidden="true"><div><i></i></div><div class="shift-red"><i></i></div></div>`
    + `<div class="shift-row"><span class="shift-gear" aria-label="Gear"><span></span></span>`
    + `<span class="shift-speed" aria-label="Speed"><span></span><small></small></span></div>`;
  const find = (selector: string) => root.querySelector<HTMLElement>(selector)!;
  const normal = find(".shift-rpm > div");
  const red = find(".shift-red");
  const normalFill = normal.firstElementChild as HTMLElement;
  const redFill = red.firstElementChild as HTMLElement;
  const gearBox = find(".shift-gear");
  const gearText = find(".shift-gear > span");
  const speedText = find(".shift-speed > span");
  const unitText = find(".shift-speed small");
  const motion = win.matchMedia("(prefers-reduced-motion: no-preference)");

  let request = 0;
  let visible = true;
  let disposed = false;
  let fresh = true;
  let split = -1, filled = -1, gear = NaN, speed = -1;
  let shownUnits: ShiftHudUnits | "" = "";
  let limiter = false, limiterUntil = -Infinity;
  let rejectedAt = 0, rejectedUntil = 0;
  let animation: Animation | undefined;

  function animate(target: HTMLElement, frames: Keyframe[], duration: number) {
    animation?.cancel();
    animation = motion.matches ? target.animate(frames, { duration, easing: "ease-out" }) : undefined;
  }

  function update() {
    const s = read();
    const now = win.performance.now();

    const max = s.maxRpm > 0 ? s.maxRpm : 0;
    const nextSplit = max ? clamp01(s.redlineRpm / max) : 1;
    if (nextSplit !== split) {
      split = nextSplit;
      filled = -1;
      normal.style.right = `${(1 - split) * 100}%`;
      red.style.left = `${split * 100}%`;
    }
    // Quantize to about a quarter pixel.
    const nextFill = max ? Math.round(clamp01(s.rpm / max) * 1000) / 1000 : 0;
    if (nextFill !== filled) {
      filled = nextFill;
      const a = split > 0 ? clamp01(filled / split) : 0;
      const b = split < 1 ? clamp01((filled - split) / (1 - split)) : 0;
      normalFill.style.transform = `translateX(${(a - 1) * 100}%)`;
      redFill.style.transform = `translateX(${(b - 1) * 100}%)`;
    }

    if (s.gear !== gear) {
      gearText.textContent = s.gear < 0 ? "R" : s.gear === 0 ? "N" : String(s.gear);
      if (!fresh && s.manual) {
        animate(gearText, [{ transform: `translateY(${s.gear > gear ? 6 : -6}px)`, opacity: .3 }, { transform: "none", opacity: 1 }], 160);
      }
      gear = s.gear;
    }

    const nextUnits = typeof units === "function" ? units() : units;
    if (nextUnits !== shownUnits) unitText.textContent = shownUnits = nextUnits;
    const nextSpeed = Math.round(Math.abs(s.speedMph) * (shownUnits === "km/h" ? kmPerMile : 1)) || 0;
    if (nextSpeed !== speed) speedText.textContent = String(speed = nextSpeed);

    if (s.limiter) limiterUntil = now + limiterHold;
    const nextLimiter = now < limiterUntil;
    if (nextLimiter !== limiter) root.toggleAttribute("data-limiter", limiter = nextLimiter);

    if (s.rejectedAt !== rejectedAt) {
      rejectedAt = s.rejectedAt;
      if (rejectedAt && now - rejectedAt < rejectWindow) {
        rejectedUntil = rejectedAt + rejectWindow;
        root.setAttribute("data-rejected", "");
        animate(gearBox, [0, -4, 4, -3, 2, 0].map((x) => ({ transform: `translateX(${x}px)` })), 300);
      }
    }
    if (rejectedUntil && now >= rejectedUntil) {
      rejectedUntil = 0;
      root.removeAttribute("data-rejected");
    }
    fresh = false;
  }

  function frame() {
    update();
    request = win.requestAnimationFrame(frame);
  }

  function stop() {
    win.cancelAnimationFrame(request);
    request = 0;
    animation?.cancel();
    animation = undefined;
    limiterUntil = -Infinity;
    rejectedUntil = 0;
    root.removeAttribute("data-rejected");
  }

  update();
  parent.appendChild(root);
  request = win.requestAnimationFrame(frame);

  return {
    setVisible(v) {
      if (disposed || v === visible) return;
      visible = v;
      root.hidden = !v;
      if (v) {
        fresh = true;
        frame();
      } else stop();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      stop();
      root.remove();
    },
  };
}
