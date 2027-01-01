"use client";

import { ArrowLeft, ChevronDown, Pause, Play, RotateCcw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { preload } from "react-dom";
import { scenarios } from "@/components/flagstaff/crash-test";
import type { createRoom, Phase, Result } from "./room";
import styles from "./room.module.css";

const initial = { scenario: "offset", speed: 64, rate: 0.25 };

export default function CrashRoom() {
  preload("/b5/rebuilt.glb", { as: "fetch", crossOrigin: "anonymous" });
  preload("/b5/upholstery.webp", { as: "fetch", crossOrigin: "anonymous" });
  const canvas = useRef<HTMLCanvasElement>(null);
  const room = useRef<Awaited<ReturnType<typeof createRoom>> | null>(null);
  const [phase, setPhase] = useState<Phase | "loading" | "error">("loading");
  const [settings, setSettings] = useState(initial);
  const [result, setResult] = useState<Result | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    import("./room").then(async ({ createRoom }) => {
      signal.throwIfAborted();
      const view = await createRoom(canvas.current!, signal, initial, setPhase, setResult);
      signal.throwIfAborted();
      room.current = view;
      window.addEventListener("keydown", (event) => {
        if (event.altKey || event.metaKey || event.ctrlKey || event.repeat ||
            event.target instanceof HTMLSelectElement) return;
        if (event.code === "KeyR") view.reset();
        if (event.code === "Space" && !(event.target instanceof HTMLButtonElement)) {
          event.preventDefault();
          view.play();
        }
      }, { signal });
    }).catch((error) => {
      if (signal.aborted) return;
      controller.abort();
      console.error(error);
      setPhase("error");
    });
    return () => {
      controller.abort();
      room.current = null;
    };
  }, []);

  function change(next: typeof settings) {
    setSettings(next);
    room.current?.configure(next);
  }

  function home() {
    const params = new URLSearchParams(location.search);
    const url = new URL("/", location.href);
    for (const key of ["m", "wheels"]) {
      if (params.has(key)) url.searchParams.set(key, params.get(key)!);
    }
    location.assign(url);
  }

  const { scenario, speed, rate } = settings;
  const action = phase === "running" ? "Pause" : phase === "paused" ? "Resume" :
    phase === "done" ? "Replay" : "Run";
  const Icon = phase === "running" ? Pause : Play;
  return (
    <main className={styles.room} data-phase={phase}>
      <canvas ref={canvas} aria-label="3D Audi A4. Drag to orbit, pinch or scroll to zoom, shift-drag to pan." />
      <header>
        <button onClick={home} aria-label="Home" title="Home"><ArrowLeft aria-hidden /></button>
        <h1>Crash room</h1>
        {result && (
          <div className={styles.result}>
            <span>Crush <strong>{result.mm} mm</strong></span>
            <span>Dissipated <strong>{result.kJ} kJ</strong></span>
          </div>
        )}
      </header>
      {phase === "loading" ? (
        <p role="status">Loading Audi A4…</p>
      ) : phase === "error" ? (
        <p role="alert">Couldn’t start the crash room. Check WebGL 2 support and reload.</p>
      ) : (
        <div className={styles.controls} role="group" aria-label="Crash test">
          <div className={styles.scenarios}>
            <select value={scenario} aria-label="Impact scenario"
              onChange={event => change({ ...settings, scenario: event.currentTarget.value })}>
              {Object.entries(scenarios).map(([key, label]) => (
                <option key={key} value={key}>{label}</option>
              ))}
            </select>
            <ChevronDown aria-hidden />
          </div>
          <div className={styles.speed}>
            <input id="speed" type="range" min={5} max={120} value={speed}
              aria-label="Launch speed" aria-valuetext={speed + " km/h"}
              onChange={event => change({ ...settings, speed: event.currentTarget.valueAsNumber })} />
            <output htmlFor="speed">{speed} km/h</output>
          </div>
          <button className={styles.rate} aria-label="Slow motion" aria-pressed={rate !== 1}
            title={rate === 1 ? "Slow motion" : "Normal speed"}
            onClick={() => change({ ...settings, rate: rate === 1 ? 0.25 : 1 })}>
            {rate}×
          </button>
          <button aria-label="Reset" title="Reset (R)" aria-keyshortcuts="R"
            onClick={() => room.current?.reset()}>
            <RotateCcw aria-hidden />
          </button>
          <button className={styles.run} title={action + " (Space)"} aria-keyshortcuts="Space"
            onClick={() => room.current?.play()}>
            <Icon fill="currentColor" aria-hidden />{action}
          </button>
        </div>
      )}
    </main>
  );
}
