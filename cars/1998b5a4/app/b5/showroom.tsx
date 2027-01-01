"use client";

import {
  ArrowLeft,
  Camera,
  CarFront,
  Check,
  Cog,
  Disc3,
  Gauge,
  Maximize,
  Minimize,
  Minus,
  Pause,
  Play,
  Plus,
  RotateCcw,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { preload } from "react-dom";
import { b5URL } from "./asset-url";
import type { View, createViewer } from "./viewer";
import { defaultWheels, rememberWheels, selectedWheels, wheelOptions, type WheelChoice } from "./wheel-choice";
import styles from "./showroom.module.css";

const views = {
  Exterior: CarFront,
  Cockpit: Gauge,
  Engine: Cog,
  Brakes: Disc3,
};

function poster(choice: WheelChoice, portrait = false) {
  const wheel = choice === "b7" ? "" : "-" + choice;
  return b5URL("/b5/showroom" + wheel + (portrait ? "-portrait" : "") + ".webp");
}

function preloadPoster(choice: WheelChoice) {
  // Match the two fits in the exterior camera (5.54 m by 3.96 m).
  preload(poster(choice), {
    as: "image", fetchPriority: "high", media: "(aspect-ratio >= 277/198)",
  });
  preload(poster(choice, true), {
    as: "image", fetchPriority: "high", media: "(aspect-ratio < 277/198)",
  });
}

export function warmShowroom() {
  preloadPoster(selectedWheels());
  return import("./viewer");
}

const choices = Object.keys(wheelOptions) as WheelChoice[];

type Picker = "views" | "wheels";

function Dock({ selected, select, wheels, equip, children }: {
  selected: View;
  select: (view: View) => void;
  wheels: WheelChoice;
  equip: (choice: WheelChoice) => void;
  children?: React.ReactNode;
}) {
  const [open, setOpen] = useState<Picker | null>(null);
  const dock = useRef<HTMLDivElement>(null);
  const camera = useRef<HTMLButtonElement>(null);
  const wheel = useRef<HTMLButtonElement>(null);
  const expanded = open === "views";

  useEffect(() => {
    if (!open) return;
    const root = dock.current!;
    const trigger = open === "views" ? camera.current : wheel.current;
    function dismiss(event: Event) {
      if (!root.contains(event.target as Node)) setOpen(null);
    }
    function escape(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setOpen(null);
        trigger?.focus();
      }
    }
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("focusin", dismiss);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("focusin", dismiss);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);

  function navigate(event: React.KeyboardEvent, picker: Picker) {
    const step = event.key === "ArrowDown" || event.key === "ArrowRight" ? 1 :
      event.key === "ArrowUp" || event.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    const group = event.currentTarget;
    if (open !== picker) {
      setOpen(picker);
      requestAnimationFrame(() =>
        group.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus({ preventScroll: true }),
      );
      return;
    }
    const buttons = Array.from(group.querySelectorAll<HTMLButtonElement>("button[aria-pressed]"));
    const index = buttons.indexOf(event.target as HTMLButtonElement);
    const next = index < 0 ? buttons.find(button => button.ariaPressed === "true")
      : buttons[(index + step + buttons.length) % buttons.length];
    next?.focus({ preventScroll: true });
  }

  return (
    <div className={styles.dock} ref={dock} data-expanded={expanded}>
      <nav className={styles.cameras} aria-label="Camera view"
        onKeyDown={event => navigate(event, "views")}>
        <button
          className={styles.round} ref={camera} aria-expanded={expanded}
          title={expanded ? "Close views" : `Camera views · ${selected}`}
          aria-label={`Camera views, ${selected}`}
          onClick={() => setOpen(expanded ? null : "views")}
        >
          <Camera aria-hidden />
          <X aria-hidden />
        </button>
        <div className={styles.views} inert={!expanded} aria-hidden={!expanded}>
          {(Object.keys(views) as View[]).map(view => {
            const Icon = views[view];
            return (
              <button key={view} aria-pressed={view === selected} onClick={() => {
                if (view !== selected) select(view);
                setOpen(null);
                camera.current?.focus();
              }}>
                <Icon aria-hidden />{view}
              </button>
            );
          })}
        </div>
      </nav>
      <div className={styles.extras} inert={expanded} aria-hidden={expanded}>
        {children && <div onClickCapture={() => setOpen(null)}>{children}</div>}
        {selected === "Exterior" && (
          <div className={styles.wheels} onKeyDown={event => navigate(event, "wheels")}>
            <button className={styles.round} ref={wheel} title={`Wheels · ${wheelOptions[wheels].label}`}
              aria-label={`Wheels, ${wheelOptions[wheels].label}`} aria-expanded={open === "wheels"}
              onClick={() => setOpen(open === "wheels" ? null : "wheels")}>
              <svg viewBox="0 0 24 24" stroke="currentColor" fill="none" aria-hidden>
                <circle cx="12" cy="12" r="10" />
                <circle cx="12" cy="12" r="2.5" />
                <path d="M12 2v7.5m9.5-.6-7.1 2.3m3.5 8.9-4.4-6.1m-7.4 6.1 4.4-6.1m-8-5.1 7.1 2.3" />
              </svg>
            </button>
            {open === "wheels" && (
              <div className={styles.wheelOptions} role="group" aria-label="Wheels">
                {choices.map(choice => (
                  <button key={choice} aria-pressed={wheels === choice} onClick={() => {
                    equip(choice);
                    setOpen(null);
                    wheel.current?.focus();
                  }}>
                    {wheelOptions[choice].label}
                    <span>{wheelOptions[choice].finish}</span>
                    {wheels === choice && <Check aria-hidden />}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

export default function Showroom({
  showHome = false,
  onHome,
  onWheels,
  children,
}: {
  children?: React.ReactNode;
  showHome?: boolean;
  onHome?: () => void;
  onWheels?: (choice: WheelChoice) => void;
} = {}) {
  // The in-game route already has a decoded A4.
  if (!onHome) {
    preload(b5URL("/b5/rebuilt.glb"), { as: "fetch", crossOrigin: "anonymous" });
    preload(b5URL("/b5/upholstery.webp"), { as: "fetch", crossOrigin: "anonymous" });
  }
  const canvas = useRef<HTMLCanvasElement>(null);
  const viewer = useRef<Awaited<ReturnType<typeof createViewer>> | null>(null);
  const [selected, setSelected] = useState<View>("Exterior");
  // In-game visits mount on the client with a known wheel choice.
  const [wheels, setWheels] = useState<WheelChoice>(() => onHome ? selectedWheels() : defaultWheels);
  const [spinning, setSpinning] = useState(true);
  const [full, setFull] = useState(false);
  const [canFullscreen, setCanFullscreen] = useState(false);
  const [ready, setReady] = useState(false);
  if (!ready) preloadPoster(wheels);
  const [error, setError] = useState(false);
  // Controls are live over the first-frame image. Apply the most recent
  // choice even if the user changes views before the model is decoded.
  const pending = useRef<{ view?: View; spinning?: boolean; wheels?: WheelChoice }>({});

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const onFullscreen = () => setFull(!!document.fullscreenElement);
    document.addEventListener("fullscreenchange", onFullscreen, { signal });
    import("./viewer")
      .then(async ({ createViewer }) => {
        signal.throwIfAborted();
        pending.current.wheels ??= selectedWheels();
        setWheels(pending.current.wheels);
        setCanFullscreen(document.fullscreenEnabled);
        const instance = await createViewer(canvas.current!, signal, pending.current, setSpinning);
        signal.throwIfAborted();
        viewer.current = instance;
        setSelected(instance.initialView);
        setReady(true);
      })
      .catch((reason) => {
        if (signal.aborted) return;
        controller.abort();
        console.error(reason);
        setError(true);
      });
    return () => {
      controller.abort();
      viewer.current = null;
    };
  }, []);

  function select(view: View) {
    pending.current.view = view;
    viewer.current?.select(view);
    setSelected(view);
  }

  function equip(choice: WheelChoice) {
    pending.current.wheels = choice;
    viewer.current?.equip(choice);
    setWheels(choice);
    rememberWheels(choice);
    onWheels?.(choice);
  }

  function home() {
    if (onHome) return onHome();
    const source = new URLSearchParams(location.search);
    const url = new URL("/", location.href);
    if (source.has("m")) url.searchParams.set("m", source.get("m")!);
    if (source.has("wheels")) url.searchParams.set("wheels", wheels);
    location.assign(url);
  }

  const Fullscreen = full ? Minimize : Maximize;
  const Motion = spinning ? Pause : Play;
  return (
    <main className={styles.showroom} data-ready={ready} data-view={selected}
      style={ready ? undefined : {
        "--opening": `url("${poster(wheels)}")`,
        "--portrait": `url("${poster(wheels, true)}")`,
      } as React.CSSProperties}>
      <canvas
        ref={canvas}
        aria-label="3D Audi A4. Drag to rotate, scroll or pinch to zoom, and shift-drag to pan the exterior."
      />
      <header>
        {showHome && (
          <button className={styles.home} onClick={home} aria-label="Home" title="Home">
            <ArrowLeft aria-hidden />
          </button>
        )}
        <svg viewBox="0 0 108 39" aria-hidden fill="none" stroke="currentColor" strokeWidth="3.2">
          {[19, 42, 65, 88].map((x) => (
            <circle key={x} cx={x} cy="19.5" r="17" />
          ))}
        </svg>
        <div>
          <h1>Audi A4 1.8T</h1>
          <p>
            <a href="/b5/credits.txt" title="Model credits" target="_blank" rel="noreferrer">
              1998 <span>·</span> B5 <span>·</span> Pearl White
            </a>
          </p>
        </div>
      </header>
      {error ? (
        <div role="alert">Couldn’t start the 3D view. Check WebGL 2 support and reload.</div>
      ) : (
        <>
          <div className={styles.tools}>
            <div className={styles.zoom}>
              <button title="Zoom out" aria-label="Zoom out" onClick={() => viewer.current?.zoom(1)}>
                <Minus />
              </button>
              <button title="Zoom in" aria-label="Zoom in" onClick={() => viewer.current?.zoom(-1)}>
                <Plus />
              </button>
            </div>
            {selected === "Exterior" && (
              <button
                title={spinning ? "Pause rotation" : "Start rotation"}
                aria-label={spinning ? "Pause rotation" : "Start rotation"}
                onClick={() => {
                  if (viewer.current) viewer.current.rotate(!spinning);
                  else {
                    pending.current.spinning = !spinning;
                    setSpinning(!spinning);
                  }
                }}
              >
                <Motion />
              </button>
            )}
            <button title="Reset view" aria-label="Reset view" onClick={() => select(selected)}>
              <RotateCcw />
            </button>
            {canFullscreen && (
              <button
                title={full ? "Exit fullscreen" : "Fullscreen"}
                aria-label={full ? "Exit fullscreen" : "Fullscreen"}
                onClick={() => {
                  if (full) void document.exitFullscreen();
                  else void canvas.current?.parentElement?.requestFullscreen();
                }}
              >
                <Fullscreen />
              </button>
            )}
          </div>
          <Dock selected={selected} select={select} wheels={wheels} equip={equip}>
            {children}
          </Dock>
        </>
      )}
    </main>
  );
}
