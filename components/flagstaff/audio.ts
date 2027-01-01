import { audioLoops } from "./audio-loops";
import type { CameraView } from "./chase";
import type { Impact } from "./collisions";
import { createEngineAudio } from "./engine-audio";
import type { VehicleState } from "./game";
import { impactAudio } from "./impact-audio";
import { landscapeAudio } from "./landscape-audio";
import { roadAudio } from "./road-audio";
import { spatialAudio } from "./spatial";
import type { World } from "./world";

type Shot = CameraView | "home";

// One shared output. The vehicle can fade away under Settings while the
// wind, birds and dashboard switch remain audible at the selected volume.
export function createMix(
  context: BaseAudioContext,
  world: World,
  load: (url: string) => Promise<AudioBuffer>,
) {
  const master = context.createGain();
  master.gain.value = 0;
  const limiter = context.createDynamicsCompressor();
  limiter.threshold.value = -6;
  limiter.knee.value = 5;
  limiter.ratio.value = 12;
  limiter.attack.value = .003;
  limiter.release.value = .14;
  master.connect(limiter).connect(context.destination);
  const space = spatialAudio(context, master);

  function fader(output: AudioNode) {
    const gain = context.createGain();
    gain.gain.value = 0;
    gain.connect(output);
    return gain;
  }

  const pipes = fader(space.exhaust), intake = fader(space.intake), tires = fader(space.road);
  const engine = createEngineAudio(context, pipes, intake, load);
  const loops = audioLoops(context, load);
  const road = roadAudio(context, tires, loops);
  const landscape = landscapeAudio(context, space.ambience, space.canopy, loops);
  const impacts = impactAudio(context, tires, load);
  const button = load("/audio/switch.wav").catch(() => null);
  let disposed = false;
  let paused = false;
  let shot: Shot | undefined;

  function balance() {
    const now = context.currentTime;
    const driving = !paused && shot !== undefined && shot !== "home";
    // Trim before spatialisation so the reflected engine sound follows
    // the direct sound. Leave a little more room for tread under boost.
    pipes.gain.setTargetAtTime(driving ? .50 : 0, now, .06);
    intake.gain.setTargetAtTime(driving ? .42 : 0, now, .06);
    tires.gain.setTargetAtTime(paused ? 0 : driving ? 1 : .34, now, .085);
  }

  function configure(volume: number, menuOpen: boolean) {
    master.gain.setTargetAtTime((volume / 100) ** 1.6, context.currentTime, .023);
    if (menuOpen || !volume) impacts.reset();
    paused = menuOpen;
    balance();
  }

  function frame(state: VehicleState, view: Shot, dt: number, impact?: Impact) {
    if (view !== shot) {
      shot = view;
      balance();
      if (view === "home") impacts.reset();
      else engine.start();
    }
    const right = space.update(world, state, view, dt);
    const menu = view === "home" || paused;
    landscape.update(state, world, menu);
    road.update(state, world.wetness.value, menu ? 0 : dt, right);
    if (!menu) impacts.update(impact, right);
    if (view !== "home") engine.update(state);
  }

  return {
    configure,
    frame,
    // A camera cut or resize can also have dt = 0. Only a course seek or
    // recovery should cut short the sound of a collision during a drive.
    resetContacts: impacts.reset,
    idle(state: VehicleState) {
      // The parked scene may paint only twice a second. Let the raised
      // idle settle smoothly without waking the WebGL renderer.
      if (!paused && engine.cold) engine.update(state);
    },
    async click() {
      const when = context.currentTime;
      const sample = await button;
      if (!sample || disposed || context.currentTime - when > .25) return;
      const source = context.createBufferSource();
      source.buffer = sample;
      source.playbackRate.value = .94 + Math.random() * .1;
      const gain = context.createGain();
      gain.gain.value = .32;
      source.connect(gain).connect(master);
      source.start();
    },
    dispose() {
      disposed = true;
      engine.dispose();
      road.dispose();
      impacts.dispose();
      loops.dispose();
      space.dispose();
      limiter.disconnect();
    },
  };
}

// Browser policy requires a gesture. Keep a single context across Home,
// Settings and Play, including iOS audio interruptions and history navigation.
export function driveAudio(world: World) {
  const controller = new AbortController();
  const { signal } = controller;
  let context: AudioContext | undefined;
  let mix: ReturnType<typeof createMix> | undefined;
  let volume = 0, paused = false, active = false, audible = false;
  let lastState: VehicleState | undefined, lastView: Shot = "home";
  let suspendTimer: number | undefined;

  function sync() {
    if (!context || !mix) return;
    window.clearTimeout(suspendTimer);
    const wasAudible = audible;
    audible = active && !document.hidden && volume > 0;
    mix.configure(audible ? volume : 0, paused);
    if (audible) {
      if (!wasAudible && lastState) mix.frame(lastState, lastView, 0);
      if (context.state !== "running") void context.resume().catch(() => {});
    } else {
      // Background tabs can freeze timers immediately.
      if (document.hidden) void context.suspend().catch(() => {});
      else suspendTimer = window.setTimeout(() => void context?.suspend().catch(() => {}), 230);
    }
  }
  document.addEventListener("visibilitychange", sync, { signal });

  function unlock() {
    if (!active || !volume || document.hidden || context?.state === "running") return;
    if (!context && typeof AudioContext !== "undefined") {
      try {
        const ctx = new AudioContext({ latencyHint: "interactive" });
        context = ctx;
        mix = createMix(ctx, world, async url => {
          const response = await fetch(url, { signal });
          if (!response.ok) throw new Error("Could not load " + url);
          return ctx.decodeAudioData(await response.arrayBuffer());
        });
      } catch {
        // A device without Web Audio can still run the drive.
        void context?.close().catch(() => {});
        context = undefined;
        return;
      }
    }
    sync();
  }

  return {
    unlock,
    configure(level: number, menuOpen: boolean, visible: boolean) {
      volume = level;
      paused = menuOpen;
      active = visible;
      sync();
    },
    frame(state: VehicleState, view: Shot, dt: number, impact?: Impact) {
      lastState = state;
      lastView = view;
      if (audible) mix?.frame(state, view, dt, impact);
    },
    idle(state: VehicleState) { if (audible) mix?.idle(state); },
    resetContacts() { mix?.resetContacts(); },
    click() { if (audible) void mix?.click(); },
    dispose() {
      controller.abort();
      window.clearTimeout(suspendTimer);
      mix?.dispose();
      void context?.close().catch(() => {});
    },
  };
}
