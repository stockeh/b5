"use client";

import { type RefObject, useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { ChevronsUp, Eye, House } from "lucide-react";
import { usePathname } from "next/navigation";
import Showroom, { warmShowroom } from "@/cars/1998b5a4/app/b5/showroom";
import { MIN_FOV, MAX_FOV, type CameraView } from "@/components/flagstaff/chase";
import type { Controls } from "@/components/flagstaff/game";
import { automaticHeadlights } from "@/components/flagstaff/headlamps";
import { meters } from "@/components/flagstaff/course";
import { compact } from "@/components/flagstaff/assets";
import { AssetError, GraphicsError, watchStartup, type SceneProgress } from "@/components/flagstaff/loading";
import { mountShiftHud } from "@/components/flagstaff/shifting/hud";
import { shiftReminder, type ShiftHint } from "@/components/flagstaff/shifting/reminder";
import {
  getShiftState, manualFor, publishShiftState, rejectShift, shiftKey, shiftingEnabled,
} from "@/components/flagstaff/shifting/state";
import type { GhostChoice } from "@/components/flagstaff/ghost";
import { createViewer, type DriveRecovery } from "@/components/flagstaff/viewer";
import Home, {
  DrivingKeys, LoadingScreen, SettingsButton, SettingsDialog, useSettings, type LoadingPreview, type Settings,
} from "./home";
import { ghostMarker } from "./ghost-marker";
import { minimap } from "./minimap";
import { bindPinch, cameraAngles, drivingPointers, homePointers } from "./pointers";
import Performance from "./showroom/performance";
import TouchControls, { bindTouchControls, ResetButton } from "./touch-controls";
import styles from "./drive.module.css";

type Viewer = Awaited<ReturnType<typeof createViewer>>;
const drivingKeys = new Set(["KeyW", "KeyA", "KeyS", "KeyD", "Space"]);
const nextView: Record<CameraView, CameraView> = { chase: "hood", hood: "driver", driver: "chase" };
const cameraTitle = { chase: "Chase camera", hood: "Hood camera", driver: "Driver’s seat camera" };
const mileageKey = "flagstaff.sessionMeters";

function sessionMeters() {
  try {
    const value = Number(sessionStorage.getItem(mileageKey));
    if (Number.isFinite(value) && value >= 0) return value;
  } catch { /* Storage is optional. */ }
  return 0;
}

// Optional on-device check. Count only consecutive game draws, using the
// browser's presentation timestamps. Parked frames are rendered on demand.
function frameMeter(label: HTMLSpanElement, canvas: HTMLCanvasElement) {
  const samples = new Float32Array(512);
  let last = 0, count = 0, elapsed = 0;
  return (time: number) => {
    if (time && last && time > last) {
      samples[count++] = time - last;
      elapsed += time - last;
      if (elapsed >= 1000 || count === samples.length) {
        const p95 = samples.subarray(0, count).sort()[Math.ceil(count * .95) - 1];
        const scale = canvas.dataset.renderScale;
        const detail = scale && scale !== "100" ? ` · ${scale}% res` : "";
        label.textContent = `${Math.round(1000 * count / elapsed)} FPS · ${p95.toFixed(1)} ms p95${detail}`;
        count = elapsed = 0;
      }
    } else if (last) {
      count = elapsed = 0;
      label.textContent = "";
    }
    last = time;
  };
}

function Game({
  viewer,
  cameraView,
  angles,
  onCamera,
  settings,
  paused,
  onOpenSettings,
  onHome,
}: {
  viewer: Viewer;
  cameraView: CameraView;
  angles: RefObject<ReturnType<typeof cameraAngles>>;
  onCamera: () => void;
  settings: Settings;
  paused: boolean;
  onOpenSettings: () => void;
  onHome: () => void;
}) {
  const [hasDriven, setHasDriven] = useState(false);
  const [remind, setRemind] = useState<ShiftHint>(0);
  const lightOverride = useRef<boolean | undefined>(undefined);
  const map = useRef<HTMLCanvasElement>(null);
  const speed = useRef<HTMLSpanElement>(null);
  const gear = useRef<HTMLSpanElement>(null);
  const timing = useRef<HTMLSpanElement>(null);
  const hudSlot = useRef<HTMLDivElement>(null);
  const slider = useRef<HTMLInputElement>(null);
  const percentage = useRef<HTMLOutputElement>(null);
  const pad = useRef<HTMLDivElement>(null);
  const resetButton = useRef<HTMLButtonElement>(null);
  const readSettings = useEffectEvent(() => settings);
  const readView = useEffectEvent(() => cameraView);
  const cycleCamera = useEffectEvent(onCamera);

  const [hud] = useState(shiftingEnabled);
  // Mounted apart from the game loop so pausing doesn't rebuild it.
  useEffect(() => {
    if (!hud) return;
    publishShiftState(viewer.drive.state);
    const mounted = mountShiftHud(hudSlot.current!, getShiftState, () => readSettings().units);
    return () => {
      mounted.dispose();
      shiftReminder.hide();
    };
  }, [viewer, hud]);

  useEffect(() => {
    const { drive } = viewer;
    const headlightsOn = () => lightOverride.current ?? automaticHeadlights(drive.trip.minutes);
    const range = slider.current!;
    const reset = resetButton.current;
    const drawMap = minimap(map.current!, viewer.route, viewer.relief);
    const marker = ghostMarker(map.current!);
    const keys = new Set<string>();
    const controls: Controls = { throttle: 0, brake: 0, steer: 0, handbrake: false };
    const canvas = viewer.canvas;
    const meter = new URLSearchParams(location.search).get("fps") === "1" ? frameMeter(timing.current!, canvas) : null;
    const camera = drivingPointers(canvas, angles.current, readView());
    const touch: Controls = { throttle: 0, brake: 0, steer: 0, handbrake: false };
    const padInput = pad.current && bindTouchControls(pad.current, touch, applyInputs);
    let previousPosition = "";
    drive.setManual(manualFor(readSettings().mode, readSettings().transmission));
    publishShiftState(drive.state);

    function instruments(units: Settings["units"]) {
      const { state, percent } = drive;
      const velocity = Math.hypot(state.vx, state.vz);
      const number = Math.round(velocity * (units === "mph" ? 2.236936 : 3.6));
      const label = state.gear < 0 ? "R" : state.gear === 0 ? "N" : String(state.gear);
      if (speed.current && speed.current.textContent !== String(number)) speed.current.textContent = String(number);
      if (gear.current && gear.current.textContent !== label) gear.current.textContent = label;
      publishShiftState(state);
      canvas.dataset.rpm = String(Math.round(state.rpm));
      padInput?.setReverse(state.gear < 0 && !state.manual);
      if (reset && reset.hidden === drive.canReset) reset.hidden = !drive.canReset;
      const position = percent.toFixed(2);
      if (position !== previousPosition) {
        previousPosition = position;
        range.value = position;
        percentage.current!.value = position + "%";
      }
      canvas.dataset.speed = velocity.toFixed(3);
      canvas.dataset.gear = label;
      canvas.dataset.heading = state.yaw.toFixed(4);
      canvas.dataset.camera = camera.view;
      canvas.dataset.azimuth = camera.offset.azimuth.toFixed(4);
      canvas.dataset.elevation = camera.offset.elevation.toFixed(4);
      canvas.dataset.surface = state.wheels.map((w) => w.surface).join(" ");
      canvas.dataset.position = drive.station.toFixed(2);
      canvas.dataset.minutes = String(Math.floor(drive.trip.minutes));
      canvas.dataset.tripMiles = drive.trip.tripMiles.toFixed(4);
      canvas.dataset.odometer = String(drive.trip.odometer);
      drawMap(drive.renderState);
      const { ghost } = readSettings(), levels = viewer.ghostLevels;
      marker.draw(drive.renderState, viewer.ghostPosition, ghost === "off" || levels.includes(ghost) ? ghost : levels[0] ?? "off");
    }

    let last = performance.now();
    let request = 0;
    let dirty = true;
    // Integrate up to every input edge as well as each paint. A short tap
    // between two slow frames still reaches the steering rack.
    function simulate(now: number) {
      if (paused || document.hidden) return;
      const elapsed = Math.max(0, now - last);
      last = now;
      // Don't lose clock time to the physics catch-up cap. Parked cars
      // need an occasional frame too, for the moving sun and LCD.
      if (drive.trip.tick(elapsed)) dirty = true;
      const dt = Math.min(0.12, elapsed / 1000);
      if (drive.advance(controls, dt, readSettings().mode)) dirty = true;
      const reminded = shiftReminder.hint;
      const gas = controls.throttle > 0 && !controls.brake && !controls.handbrake;
      const hint = shiftReminder.update(getShiftState(), gas, dt);
      if (hint !== reminded) setRemind(hint);
    }
    let previousDraw = 0;
    let resized = false;
    let previousSettings: Settings | undefined;
    function tick(frameTime = performance.now()) {
      // Use the display clock, unaffected by work queued ahead of this
      // callback. An input edge may already have advanced past that time.
      const now = Math.max(frameTime, last);
      const current = readSettings();
      const view = readView();
      if (view !== camera.view) {
        camera.setView(view);
        previousDraw = 0;
        dirty = true;
      }
      simulate(now);
      // Changing the WebGL buffer clears it. Redraw in the same frame,
      // including during Safari's toolbar animation.
      if (resized) {
        viewer.resize();
        resized = false;
        previousDraw = 0;
        dirty = true;
      }
      const render = (!paused && camera.update(now)) || dirty || current !== previousSettings;
      if (render) {
        const dt = previousDraw && !paused ? Math.min(0.12, (now - previousDraw) / 1000) : 0;
        // Allow the boom to settle clear of obstacles even when parked.
        const headlights = headlightsOn();
        canvas.dataset.headlights = String(headlights);
        dirty = viewer.redraw("play", { fov: current.fov, driverFov: current.driverFov, minutes: drive.trip.minutes, headlights, ghost: current.ghost },
          dt, camera.offset.azimuth, camera.offset.elevation, view);
        previousDraw = now;
        previousSettings = current;
        instruments(current.units);
      } else if (!paused) viewer.audio.idle(drive.state);
      meter?.(render && !paused && !document.hidden ? frameTime : 0);
      request = requestAnimationFrame(tick);
    }
    function applyInputs() {
      simulate(performance.now());
      controls.throttle = Math.max(Number(keys.has("KeyW")), touch.throttle);
      controls.brake = Math.max(Number(keys.has("KeyS")), touch.brake);
      const turn = Number(keys.has("KeyD")) - Number(keys.has("KeyA"));
      // Keep the last steering source through its return to center.
      if (turn || touch.steer) controls.analogSteer = !turn;
      controls.steer = Math.max(-1, Math.min(1, turn + touch.steer));
      controls.handbrake = keys.has("Space") || touch.handbrake;
      canvas.dataset.steer = controls.steer.toFixed(3);
      canvas.dataset.throttle = controls.throttle.toFixed(3);
      canvas.dataset.brake = controls.brake.toFixed(3);
      canvas.dataset.handbrake = String(Number(controls.handbrake));
    }
    function recover() {
      if (!drive.reset()) return;
      shiftReminder.hide();
      setRemind(0);
      viewer.audio.resetContacts();
      camera.reset();
      last = performance.now();
      previousDraw = 0;
      dirty = true;
      if (reset) reset.hidden = true;
    }
    function key(event: KeyboardEvent) {
      const down = event.type === "keydown";
      if (down && (event.metaKey || event.ctrlKey || event.altKey)) return;
      if (down && event.code === "KeyR" && !event.repeat && drive.canReset) {
        event.preventDefault();
        viewer.audio.click();
        recover();
        return;
      }
      if (down && event.key === "Escape" && !event.repeat) {
        event.preventDefault();
        viewer.audio.click();
        onHome();
        return;
      }
      if (down && event.code === "KeyL" && !event.repeat) {
        viewer.audio.click();
        lightOverride.current = !headlightsOn();
        dirty = true;
        return;
      }
      if (down && event.code === "KeyV" && !event.repeat) {
        viewer.audio.click();
        cycleCamera();
        return;
      }
      // A focused slider keeps its arrow keys.
      const seeking = event.target === range && event.code.startsWith("Arrow");
      const shift = drive.state.manual && !seeking ? shiftKey(event.code) : 0;
      if (shift) {
        event.preventDefault();
        if (!down || event.repeat) return;
        const now = performance.now();
        simulate(now);
        if (drive.shift(shift)) {
          dirty = true;
          publishShiftState(drive.state);
          shiftReminder.shifted(shift, getShiftState());
          setRemind(shiftReminder.hint);
        } else rejectShift(now);
        return;
      }
      if (!drivingKeys.has(event.code)) return;
      event.preventDefault();
      if (event.repeat) return;
      if (down) {
        keys.add(event.code);
        setHasDriven(true);
      } else keys.delete(event.code);
      applyInputs();
    }
    function release() {
      meter?.(0);
      camera.reset();
      keys.clear();
      padInput?.reset();
      last = performance.now();
      applyInputs();
    }
    function place() {
      release();
      drive.place(meters(range.valueAsNumber));
      shiftReminder.hide();
      setRemind(0);
      viewer.audio.resetContacts();
      previousDraw = 0;
      previousPosition = "";
      dirty = true;
      percentage.current!.value = range.valueAsNumber.toFixed(2) + "%";
    }
    const observer = new ResizeObserver(() => { resized = true; });
    const moved = () => { resized = true; };
    canvas.addEventListener("displaychange", moved);
    observer.observe(canvas);
    observer.observe(canvas.parentElement!);
    if (!paused) {
      window.addEventListener("keydown", key);
      window.addEventListener("keyup", key);
      range.addEventListener("input", place);
      reset?.addEventListener("click", recover);
    }
    window.addEventListener("blur", release);
    document.addEventListener("visibilitychange", release);
    applyInputs();
    tick();
    return () => {
      cancelAnimationFrame(request);
      marker.dispose();
      observer.disconnect();
      canvas.removeEventListener("displaychange", moved);
      camera.dispose();
      padInput?.dispose();
      window.removeEventListener("keydown", key);
      window.removeEventListener("keyup", key);
      window.removeEventListener("blur", release);
      document.removeEventListener("visibilitychange", release);
      range.removeEventListener("input", place);
      reset?.removeEventListener("click", recover);
    };
  }, [viewer, paused, onHome, angles]);

  return (
    <>
      <div className={styles.instruments}>
        <canvas aria-label="Minimap" ref={map} width={360} height={360} />
        {hud ? <div ref={hudSlot} /> : (
          <div className={styles.readout}>
            <span aria-label="Speed"><span ref={speed} /><small>{settings.units}</small></span>
            <span aria-label="Gear" className={styles.gear} ref={gear} />
          </div>
        )}
        <span ref={timing} className={styles.timing} aria-hidden="true" />
      </div>
      {!paused && <TouchControls ref={pad} />}
      {!paused && <ResetButton ref={resetButton} />}
      <footer
        className={styles.transport}
        onClickCapture={(event) => {
          // Keep keyboard focus for Tab and arrow keys. After a pointer
          // click or scrub, WASD shouldn't put a ring on the last control.
          if (event.detail > 0) event.currentTarget.querySelector<HTMLElement>(":focus")?.blur();
        }}
      >
        <button aria-label="Home" title="Home" onClick={onHome}>
          <House size={20} aria-hidden />
        </button>
        <SettingsButton onClick={onOpenSettings} />
        <button aria-label="Camera" title={cameraTitle[cameraView]} onClick={onCamera}>
          <Eye size={20} aria-hidden />
        </button>
        <input ref={slider} aria-label="Course position" type="range" min={0} max={100} step={0.01} />
        <output aria-label="Course percentage" ref={percentage} />
      </footer>
      <DrivingKeys dismissed={hasDriven} remind={!!remind} manual={manualFor(settings.mode, settings.transmission)} />
    </>
  );
}

export default function Drive({ loading }: { loading: LoadingPreview }) {
  const inShowroom = usePathname() === "/showroom";
  const canvas = useRef<HTMLCanvasElement>(null);
  const [viewer, setViewer] = useState<Viewer>();
  const [showLoader, setShowLoader] = useState(true);
  const [failed, setFailed] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  const lastLoss = useRef(-Infinity);
  const resume = useRef<DriveRecovery | undefined>(undefined);
  const [playing, setPlaying] = useState(false);
  const angles = useRef(cameraAngles());
  const [cameraView, setCameraView] = useState<CameraView>("chase");
  const [settings, setSettings] = useSettings();
  const currentSettings = useEffectEvent(() => settings);
  // Undefined when no ghost loaded. A missing level falls back to the first.
  const ghostChoices: GhostChoice[] = viewer?.ghostLevels.length ? [...viewer.ghostLevels, "off"] : [];
  const ghost: GhostChoice | undefined = ghostChoices.includes(settings.ghost) ? settings.ghost : ghostChoices[0];
  const [editingMinute, setEditingMinute] = useState<number>();
  const settingsOpen = editingMinute !== undefined;
  const fovKey = playing && cameraView === "driver" ? "driverFov" : "fov";
  const readFov = useEffectEvent(() => settings[fovKey]);
  const changeFov = useEffectEvent((value: number) => {
    if (settings[fovKey] !== value) setSettings({ ...settings, [fovKey]: value });
  });
  useEffect(() => {
    if (!viewer || inShowroom || settingsOpen) return;
    return bindPinch(viewer.canvas, readFov, changeFov, MIN_FOV, MAX_FOV);
  }, [viewer, inShowroom, settingsOpen, fovKey]);

  const openSettings = () => setEditingMinute(Math.floor(viewer?.drive.trip.minutes ?? settings.minutes));
  function editSettings(next: Settings) {
    // Unmuting a previously silent page must happen inside the input gesture.
    if (!settings.volume && next.volume) {
      viewer?.audio.configure(next.volume, true, true);
      viewer?.audio.unlock();
    }
    // The slider shows live time, but only an explicit time change should
    // replace the preferred starting time or discard fractional minutes.
    if (next.minutes !== editingMinute) {
      viewer?.drive.trip.setTime(next.minutes);
      setEditingMinute(next.minutes);
      setSettings(next);
    } else setSettings({ ...next, minutes: settings.minutes });
  }
  const goHome = useCallback(() => setPlaying(false), []);
  useLayoutEffect(() => {
    if (inShowroom || !matchMedia("(pointer: coarse)").matches) return;
    const game = canvas.current!.parentElement!;
    let timer: number;
    // A flick can consume the entire page. Refill the scroll space after
    // momentum stops, keeping Safari off the top edge and its bars as-is.
    function align() {
      window.clearTimeout(timer);
      const style = getComputedStyle(game);
      if (style.position === "fixed") return;
      const top = style.position === "sticky" ? 1 : game.offsetTop;
      if (window.scrollY !== top) window.scrollTo(0, top);
    }
    function settle() {
      window.clearTimeout(timer);
      timer = window.setTimeout(align, 250);
    }
    // The loader has no wheel. Align it immediately, then let Safari
    // handle the complete gesture, including on browsers without scrollend.
    const onChange = viewer ? settle : align;
    const controller = new AbortController();
    const options = { signal: controller.signal };
    align();
    window.addEventListener("resize", onChange, options);
    window.addEventListener("pageshow", align, options);
    window.addEventListener("scroll", onChange, options);
    window.addEventListener("scrollend", align, options);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [inShowroom, viewer, playing]);

  useEffect(() => {
    viewer?.audio.configure(settings.volume, settingsOpen, !inShowroom && !failed);
  }, [viewer, settings.volume, settingsOpen, inShowroom, failed]);

  const restart = useCallback(() => {
    setViewer(undefined);
    setFailed(undefined);
    setShowLoader(true);
    setAttempt(n => n + 1);
  }, []);
  // Don't compete with the showroom for GPU memory if Safari evicts
  // the hidden road. Rebuild it when the driver returns.
  const deferred = inShowroom && !viewer;
  useEffect(() => {
    if (failed || deferred) return;
    const surface = canvas.current!;
    const controller = new AbortController();
    const { signal } = controller;
    let active: Viewer | undefined;

    function lost(event: Event) {
      event.preventDefault();
      resume.current ??= {};
      if (active) {
        const { station, trip } = active.drive;
        resume.current = { station, trip };
      }
      // Mobile textures release their source pixels after upload. Recreate
      // the whole viewer on a fresh canvas, with the car safely parked.
      controller.abort();
      setEditingMinute(undefined);
      const now = performance.now();
      if (now - lastLoss.current < 60_000) {
        setViewer(undefined);
        setFailed("The browser lost the graphics connection again. Close other tabs and retry.");
        return;
      }
      lastLoss.current = now;
      restart();
    }
    surface.addEventListener("webglcontextlost", lost, { signal });
    async function begin() {
      if (signal.aborted) return;
      if (document.hidden) {
        document.addEventListener("visibilitychange", begin, { once: true, signal });
        return;
      }
      const root = surface.parentElement!.querySelector<HTMLElement & { meter?: SceneProgress }>("[data-scene-loader]");
      if (root && !root.meter) {
        const script = document.getElementById("scene-meter") as HTMLScriptElement & { startMeter?: () => void } | null;
        script?.startMeter?.();
      }
      const meter = watchStartup(root?.meter ?? {
        mobile: matchMedia(compact).matches, bytes() {}, omit() {}, stage() {}, stop() {},
      }, controller);
      const saved = resume.current;
      const settings = currentSettings();
      try {
        const v = await createViewer(surface, signal, meter,
          saved?.trip ? { ...settings, minutes: saved.trip.minutes } : settings, sessionMeters(), saved);
        if (signal.aborted) return v.dispose();
        active = v;
        setViewer(v);
        // This prefetch includes a high priority poster. Leave the drive
        // transfers and the first render uncontested.
        void warmShowroom().catch(() => {});
      } catch (error) {
        if (signal.aborted && signal.reason?.name !== "TimeoutError") return;
        console.error("Drive startup failed", error);
        setFailed(signal.aborted ? "Loading stalled. Retry to restart the drive."
          : error instanceof GraphicsError ? "This browser couldn’t start WebGL 2. Close other tabs and retry."
          : error instanceof AssetError ? "Couldn’t download part of the drive. Check your connection and retry."
          : "The drive couldn’t finish preparing the scene.");
      } finally {
        meter.stop();
      }
    }
    // Strict Mode immediately replays this effect before the first task.
    queueMicrotask(begin);
    return () => {
      controller.abort();
      active?.dispose();
    };
  }, [attempt, deferred, failed, restart]);

  useEffect(() => {
    if (!viewer) return;
    const { trip } = viewer.drive;
    function saveMileage() {
      try {
        sessionStorage.setItem(mileageKey, String(trip.meters));
      } catch { /* The current page still retains its mileage. */ }
    }
    window.addEventListener("pagehide", saveMileage);
    return () => window.removeEventListener("pagehide", saveMileage);
  }, [viewer]);

  const previewOptions = useEffectEvent(() => ({ settings, paused: settingsOpen }));
  useEffect(() => {
    if (!viewer || playing || inShowroom) return;
    viewer.preview.begin(viewer.drive.station);
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    let request = 0;
    let last = 0;
    let dirty = true;
    let previous: Settings | undefined;
    const observer = new ResizeObserver(() => { dirty = true; });
    const moved = () => { dirty = true; };
    viewer.canvas.addEventListener("displaychange", moved);
    observer.observe(viewer.canvas);
    observer.observe(viewer.canvas.parentElement!);
    let panned = false;
    const camera = homePointers(viewer.canvas, viewer.preview, () => { panned = true; });
    const tick = (now: number) => {
      const { settings, paused: menuOpen } = previewOptions();
      const paused = menuOpen || reducedMotion.matches;
      const dt = last && !paused ? Math.min(.1, (now - last) / 1000) : 0;
      if (panned || dirty || settings !== previous || (!paused && now - last >= 1000 / 30 - 1)) {
        if (dirty) viewer.resize();
        viewer.redraw("home", { fov: settings.fov, minutes: viewer.drive.trip.minutes }, dt);
        panned = false;
        previous = settings;
        dirty = false;
        last = now;
      }
      if (paused) last = 0;
      request = requestAnimationFrame(tick);
    };
    request = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(request);
      camera.dispose();
      observer.disconnect();
      viewer.canvas.removeEventListener("displaychange", moved);
    };
  }, [viewer, playing, inShowroom]);

  function showroom() {
    // Keep the road and its WebGL resources alive across Back and Forward.
    // A reload or a shared link still opens the standalone showroom route.
    if (!viewer) return;
    const url = new URL("/showroom", location.href);
    url.searchParams.set("m", viewer.drive.station.toFixed(2));
    if (new URLSearchParams(location.search).has("wheels") && viewer.canvas.dataset.wheels)
      url.searchParams.set("wheels", viewer.canvas.dataset.wheels);
    history.pushState(null, "", url);
  }

  const road = (
    <main
      hidden={inShowroom} className={styles.drive} data-ready={!!viewer && !failed}
      onPointerDownCapture={viewer?.audio.unlock}
      onPointerUpCapture={viewer?.audio.unlock}
      onKeyDownCapture={viewer?.audio.unlock}
      onClickCapture={event => {
        viewer?.audio.unlock();
        if ((event.target as Element).closest("button, input[type=radio]")) viewer?.audio.click();
      }}
    >
      <canvas
        key={attempt}
        className={viewer ? styles.interactive : styles.scene}
        ref={canvas}
        aria-label="B5 on Flagstaff Road"
      />
      {inShowroom ? null : failed ? (
        <div className={styles.error} role="alert">
          {failed}
          <button onClick={() => { lastLoss.current = -Infinity; restart(); }}>Retry</button>
        </div>
      ) : !viewer ? null : playing ? (
        <Game
          viewer={viewer}
          cameraView={cameraView}
          angles={angles}
          onCamera={() => setCameraView((view) => nextView[view])}
          settings={settings}
          paused={settingsOpen}
          onOpenSettings={openSettings}
          onHome={goHome}
        />
      ) : (
        <>
          <Home
            mode={settings.mode}
            manual={manualFor(settings.mode, settings.transmission)}
            onMode={(mode) => setSettings({ ...settings, mode })}
            ghost={ghost}
            onGhost={() => setSettings({ ...settings, ghost: ghostChoices[(ghostChoices.indexOf(ghost) + 1) % ghostChoices.length] })}
            onPlay={() => {
              viewer.drive.trip.beginRun();
              setPlaying(true);
            }}
            onShowroom={showroom}
            onOpenSettings={openSettings}
          />
          {!settingsOpen && (
            <div className={styles.swipe} role="img" aria-label="Swipe up to minimize the browser toolbar">
              <span><ChevronsUp size={32} strokeWidth={2.25} aria-hidden /></span>
            </div>
          )}
        </>
      )}
      {!inShowroom && !failed && showLoader && (
        <LoadingScreen key={`loader-${attempt}`} preview={loading} ready={!!viewer} onFinish={() => setShowLoader(false)} />
      )}
      {settingsOpen && viewer && !failed && !inShowroom && (
        <SettingsDialog
          settings={{ ...settings, minutes: editingMinute }}
          fovKey={fovKey}
          onSettings={editSettings}
          onClose={() => setEditingMinute(undefined)}
        />
      )}
    </main>
  );
  return (
    <>
      {road}
      {inShowroom && (
        <Showroom showHome onHome={() => history.back()} onWheels={viewer?.equip}>
          {viewer && <Performance settings={settings} elevation={viewer.drive.state.y} />}
        </Showroom>
      )}
    </>
  );
}
