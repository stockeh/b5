"use client";

import { Play, Settings as Gear, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { compact } from "@/components/flagstaff/assets";
import { DEFAULT_MINUTES } from "@/components/flagstaff/astronomy";
import { DEFAULT_DRIVER_FOV, DEFAULT_FOV, MAX_FOV, MIN_FOV } from "@/components/flagstaff/chase";
import type { DrivingMode } from "@/components/flagstaff/game";
import type { GhostChoice } from "@/components/flagstaff/ghost";
import { sceneURL } from "@/components/flagstaff/loading";
import { canShiftByHand, manualFor, shiftingEnabled, type Transmission } from "@/components/flagstaff/shifting/state";
import bounds from "../public/flagstaff/relief.json";
import styles from "./home.module.css";

export type Settings = {
  mode: DrivingMode;
  transmission: Transmission; // Applies in Realism.
  units: "mph" | "km/h";
  fov: number;
  driverFov: number;
  minutes: number;
  volume: number;
  ghost: GhostChoice;
};

const defaultSettings: Settings = {
  mode: "realism", transmission: "manual", units: "mph", fov: DEFAULT_FOV, driverFov: DEFAULT_DRIVER_FOV, minutes: DEFAULT_MINUTES, volume: 25, ghost: "easy",
};
const storageKey = "flagstaff.settings";
const bindings = [
  ["Gas", "W", "Hold Gas"],
  ["Brake / reverse", "S", "Hold Brake"],
  ["Steer", "A / D", "Slide left or right"],
  ["Handbrake", "Space", "Hold Handbrake"],
  ["Headlights", "L", "Automatic"],
  ["Camera view", "V", "Tap the eye icon"],
];
const manualBindings = [
  bindings[0],
  ["Brake", "S", "Hold Brake"],
  ...bindings.slice(2, 4),
  ["Downshift / upshift", "< / >", ""],
  ...bindings.slice(4),
];

// `?shift=0` restores the single-row key guide.
const shiftGuide = typeof window !== "undefined" && shiftingEnabled();

function validFov(value: number) {
  return Number.isInteger(value) && value >= MIN_FOV && value <= MAX_FOV;
}

export function readSettings(): Settings {
  if (typeof window === "undefined") return defaultSettings;
  const mode = window.matchMedia(compact).matches ? "casual" : "realism";
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) ?? "null");
    // Older saves also stored the previous start time when changing unrelated settings.
    const minutes = saved?.minutes === 17 * 60 + 47 && !saved.minutesDefault
      ? DEFAULT_MINUTES : saved?.minutes;
    // Older saves wrote the 45° default even when only the clock changed.
    const fov = saved?.fov === 45 && !saved.fovDefault ? DEFAULT_FOV : saved?.fov;
    // Keep a custom angle from the old shared slider. Merely saving the
    // volume or time also wrote 60°, so use the new default for those saves.
    const driverFov = saved?.driverFov ?? (fov !== DEFAULT_FOV ? fov : undefined);
    return {
      mode,
      transmission: saved?.transmission === "auto" ? "auto" : "manual",
      units: saved?.units === "km/h" ? "km/h" : "mph",
      fov: validFov(fov) ? fov : DEFAULT_FOV,
      driverFov: validFov(driverFov) ? driverFov : DEFAULT_DRIVER_FOV,
      minutes: Number.isInteger(minutes) && minutes >= 0 && minutes < 1440 ? minutes : DEFAULT_MINUTES,
      volume: Number.isInteger(saved?.volume) && saved.volume >= 0 && saved.volume <= 100
        ? saved.volume : defaultSettings.volume,
      ghost: defaultSettings.ghost,
    };
  } catch {
    return { ...defaultSettings, mode };
  }
}

export function useSettings() {
  const [settings, setSettings] = useState(readSettings);
  function update(next: Settings) {
    setSettings(next);
    try {
      // Driving mode and the ghost last through Home and Play, but reset on page load.
      const { transmission, units, fov, driverFov, minutes, volume } = next;
      localStorage.setItem(storageKey, JSON.stringify({
        transmission, units, fov, driverFov, fovDefault: DEFAULT_FOV, minutes, minutesDefault: DEFAULT_MINUTES, volume,
      }));
    } catch {
      // Storage may be blocked. Keep changes for this session.
    }
  }
  return [settings, update] as const;
}

export function SettingsButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      aria-label="Settings"
      title="Settings"
      aria-haspopup="dialog"
      onClick={onClick}
    >
      <Gear size={20} aria-hidden />
    </button>
  );
}

export function SettingsDialog({
  settings,
  fovKey,
  onSettings,
  onClose,
}: {
  settings: Settings;
  fovKey: "fov" | "driverFov";
  onSettings: (next: Settings) => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    dialog.current!.showModal();
  }, []);

  function dismiss() {
    // The browser queues "close" until a later frame. Resume controls now
    // so a second Escape immediately after dismissal can still go Home.
    dialog.current!.close();
    onClose();
  }

  const { minutes, volume } = settings;
  const manual = manualFor(settings.mode, settings.transmission);
  const fov = settings[fovKey];
  const hour = Math.floor(minutes / 60);
  const time = `${hour % 12 || 12}:${String(minutes % 60).padStart(2, "0")} ${hour < 12 ? "AM" : "PM"}`;

  return (
    <dialog
      ref={dialog}
      className={styles.dialog}
      aria-labelledby="settings-title"
      onCancel={(event) => {
        event.preventDefault();
        dismiss();
      }}
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) dismiss();
      }}
    >
      <div>
        <div className={styles.heading}>
          <h2 id="settings-title">Settings</h2>
          <button aria-label="Close settings" onClick={dismiss}>
            <X size={20} aria-hidden />
          </button>
        </div>
        <div className={styles.row} role="group" aria-label="Speed">
          Speed
          {(["mph", "km/h"] as const).map((units) => (
            <button
              key={units}
              aria-pressed={units === settings.units}
              onClick={() => onSettings({ ...settings, units })}
            >
              {units}
            </button>
          ))}
        </div>
        {settings.mode === "realism" && canShiftByHand() && (
          <div className={styles.row} role="group" aria-label="Shifting">
            Shifting
            {(["manual", "auto"] as const).map((transmission) => (
              <button
                key={transmission}
                aria-pressed={transmission === settings.transmission}
                onClick={() => onSettings({ ...settings, transmission })}
              >
                {transmission === "manual" ? "Manual" : "Auto"}
              </button>
            ))}
          </div>
        )}
        <div className={styles.slider}>
          <label htmlFor="fov">FOV</label>
          <input
            id="fov" type="range" min={MIN_FOV} max={MAX_FOV} value={fov}
            aria-valuetext={fov + " degrees"}
            onChange={(event) => onSettings({ ...settings, [fovKey]: event.currentTarget.valueAsNumber })}
          />
          <output htmlFor="fov">{fov}°</output>
        </div>
        <div className={styles.slider} title="Flagstaff Road · March 13, 2023 · MDT">
          <label htmlFor="time">Time</label>
          <input
            id="time" type="range" min={0} max={1439} value={minutes}
            aria-valuetext={time + " MDT"}
            onChange={(event) => onSettings({ ...settings, minutes: event.currentTarget.valueAsNumber })}
          />
          <output htmlFor="time">{time}</output>
        </div>
        <div className={styles.slider}>
          <label htmlFor="volume">Volume</label>
          <input
            id="volume" type="range" min={0} max={100} value={volume}
            aria-valuetext={volume ? volume + "%" : "Muted"}
            onChange={(event) => onSettings({ ...settings, volume: event.currentTarget.valueAsNumber })}
          />
          <output htmlFor="volume">{volume ? volume + "%" : "Muted"}</output>
        </div>
        <dl className={manual ? `${styles.bindings} ${styles.manualBindings}` : styles.bindings}>
          {(manual ? manualBindings : bindings).map(([action, key, gesture]) => (
            <div key={action}>
              <dt>{action}</dt>
              <dd className={styles.keyboard}>{key}</dd>
              <dd className={styles.touch}>{gesture}</dd>
            </div>
          ))}
        </dl>
      </div>
    </dialog>
  );
}

export type LoadingPreview = { points: string[] };

export function LoadingScreen({ preview, ready, onFinish }: {
  preview: LoadingPreview;
  ready: boolean;
  onFinish: () => void;
}) {
  const { x, z, width, height } = bounds;
  const [cx, cy] = preview.points[0].split(" ");
  return (
    <div
      className={styles.loading}
      style={{ "--relief": `url("${sceneURL("/flagstaff/relief.webp")}")` } as React.CSSProperties}
      role="progressbar"
      aria-label="Loading scene assets"
      aria-valuenow={0}
      aria-hidden={ready}
      data-scene-loader=""
      suppressHydrationWarning
      onAnimationEnd={event => {
        if (event.target === event.currentTarget) onFinish();
      }}
    >
      <div className={styles.map} aria-hidden>
        <svg viewBox={`${x} ${z} ${width} ${height}`}>
          <defs>
            <marker id="origin" markerWidth="6" markerHeight="6" refX="3" refY="3">
              <circle cx="3" cy="3" r="1.5" fill="currentColor" stroke="none" />
            </marker>
            <marker id="destination" markerWidth="6" markerHeight="6" refX="3" refY="3">
              <circle cx="3" cy="3" r="1.75" fill="#141414" strokeWidth=".8" />
            </marker>
          </defs>
          <polyline points={preview.points.join(" ")} strokeOpacity=".38"
            markerStart="url(#origin)" markerEnd="url(#destination)" />
          <polyline points="" suppressHydrationWarning />
          <g suppressHydrationWarning transform={`translate(${cx} ${cy})`} fill="currentColor" stroke="none">
            <circle className={styles.halo} />
            <circle className={styles.marker} />
          </g>
        </svg>
      </div>
      <div className={styles.progress}>
        <span className={styles.detail} data-detail="" suppressHydrationWarning> </span>
        <span className={styles.amount} data-label="" suppressHydrationWarning>Loading assets</span>
        <div className={styles.track}>
          <div data-fill="" suppressHydrationWarning />
        </div>
        <span data-value="" suppressHydrationWarning>0%</span>
      </div>
    </div>
  );
}

export function DrivingKeys({ dismissed, remind, manual }: { dismissed?: boolean; remind?: boolean; manual: boolean }) {
  // Hidden shift keys keep their place, so the other keys never move.
  const shiftKeys = (hidden = false) => {
    const className = hidden ? styles.unused : undefined;
    return (
      <>
        <span className={className}><kbd title="Downshift">{"<"}</kbd>Downshift</span>
        <span className={className}><kbd title="Upshift">{">"}</kbd>Upshift</span>
      </>
    );
  };
  const drive = (
    <>
      <span><kbd title="Gas">W</kbd>Gas</span>
      <span><kbd title="Left">A</kbd>Left</span>
      <span><kbd title="Brake">S</kbd>Brake</span>
      <span><kbd title="Right">D</kbd>Right</span>
    </>
  );
  const keys = shiftGuide ? (
    <div className={`${styles.keys} ${styles.guide}`} aria-hidden={dismissed} role="group" aria-label="Driving controls">
      {drive}
      <span className={styles.space}><kbd title="Handbrake">Space</kbd>Handbrake</span>
      {shiftKeys(!manual)}
    </div>
  ) : (
    <div className={styles.keys} aria-hidden={dismissed} role="group" aria-label="Driving controls">
      {drive}
      <span><kbd title="Handbrake">Space</kbd>Handbrake</span>
    </div>
  );
  if (dismissed === undefined) return keys;
  return (
    <div className={`${styles.home} ${styles.hintsOnly}${shiftGuide ? " " + styles.lowered : ""}`}>
      {keys}
      {manual && remind !== undefined && (
        <div
          className={`${styles.keys} ${styles.guide}`} aria-hidden={!remind || !dismissed}
          role="group" aria-label="Shift controls"
        >
          {shiftKeys()}
        </div>
      )}
    </div>
  );
}

const ghostBody = "M5 20V10.5a7 7 0 0 1 14 0V20l-2.33-1.8-2.34 1.8L12 18.2 9.67 20l-2.34-1.8Z";
const ghostEyes = "M9.5 8.8a1.6 1.6 0 1 0 0 3.2 1.6 1.6 0 0 0 0-3.2Zm5 0a1.6 1.6 0 1 0 0 3.2 1.6 1.6 0 0 0 0-3.2Z";

const ghostFlame = "M5 20V12.5c0-2.6 1-4.3 2.6-6.3.2 1.3.7 2.2 1.5 2.7C9.3 6 10.8 3.6 13.4 2c-.3 2.3.4 4 1.6 5.2.6-.6 1-1.4 1.1-2.4C18 6.8 19 9.6 19 12.5V20l-2.33-1.8-2.34 1.8L12 18.2 9.67 20l-2.34-1.8Z";
const ghostFlameEyes = "M7.8 11.4 11.1 12.6C11 13.9 10.3 14.6 9.4 14.6 8.4 14.6 7.8 13.8 7.8 12.6ZM16.2 11.4 12.9 12.6C13 13.9 13.7 14.6 14.6 14.6 15.6 14.6 16.2 13.8 16.2 12.6Z";
const ghostNames = { easy: "Easy", hard: "Hard", off: "Off" };

// Each press moves to the next choice.
function GhostToggle({ choice, onNext }: { choice: GhostChoice; onNext: () => void }) {
  const label = `AI ghost: ${ghostNames[choice]}`;
  const [body, eyes] = choice === "hard" ? [ghostFlame, ghostFlameEyes] : [ghostBody, ghostEyes];
  return (
    <button className={styles.ghost} data-ghost={choice} aria-label={label} title={label} onClick={onNext}>
      <svg
        width="22" height="22" viewBox="0 0 24 24" aria-hidden
        fill="none" stroke="currentColor" strokeWidth="1.8"
        strokeLinecap="round" strokeLinejoin="round"
      >
        {choice !== "off" ? (
          <>
            <path d={body + eyes} fill="currentColor" fillRule="evenodd" stroke="none" />
            <path d={body} />
          </>
        ) : (
          <>
            <mask id="ghost-slash">
              <rect width="24" height="24" fill="#fff" stroke="none" />
              <path d="M3 3l18 18" stroke="#000" strokeWidth="5.5" />
            </mask>
            <g mask="url(#ghost-slash)">
              <path d={ghostBody} />
              <path d="M9.5 10.4h.01M14.5 10.4h.01" strokeWidth="2.8" />
            </g>
            <path d="M3 3l18 18" />
          </>
        )}
      </svg>
    </button>
  );
}

type HomeProps = {
  mode: DrivingMode;
  manual: boolean;
  onMode: (mode: DrivingMode) => void;
  ghost?: GhostChoice; // Undefined when no ghost is available.
  onGhost: () => void;
  onPlay: () => void;
  onShowroom: () => void;
  onOpenSettings: () => void;
};

export default function Home({
  mode,
  manual,
  onMode,
  ghost,
  onGhost,
  onPlay,
  onShowroom,
  onOpenSettings,
}: HomeProps) {
  return (
    <div className={shiftGuide ? `${styles.home} ${styles.lowered}` : styles.home}>
      <nav className={styles.actions} aria-label="Home">
        <button aria-label="Showroom" title="Showroom" onClick={onShowroom}>
          <svg
            width="32" height="20" viewBox="0 0 36 20" aria-hidden
            fill="none" stroke="currentColor" strokeWidth="1.8"
            strokeLinecap="round" strokeLinejoin="round"
          >
            <path d="M5.5 14.5 2 14l.5-6 5-.8 4-3a4 4 0 0 1 2.4-.8h5.6c1.5 0 2.4.3 3.5 1.1l4.5 3.2 5 1.3Q34 9.4 34 11v3l-3.5.5m-5 0h-15" />
            <path d="M8 7.5h19M17 3.5v4" strokeWidth="1.4" />
            <circle cx="8" cy="14.5" r="2.5" />
            <circle cx="28" cy="14.5" r="2.5" />
          </svg>
        </button>
        <SettingsButton onClick={onOpenSettings} />
      </nav>
      <div className={styles.modes} role="radiogroup" aria-label="Driving mode">
        {(["casual", "realism"] as const).map((option) => (
          <label key={option}>
            <input
              type="radio"
              name="mode"
              value={option}
              checked={mode === option}
              onChange={() => onMode(option)}
            />
            <span>{option === "casual" ? "Casual" : "Realism"}</span>
          </label>
        ))}
      </div>
      <div className={styles.start}>
        <button className={styles.play} onClick={onPlay}>
          <Play size={16} fill="currentColor" aria-hidden />
          Play
        </button>
        {ghost !== undefined && <GhostToggle choice={ghost} onNext={onGhost} />}
      </div>
      <DrivingKeys manual={manual} />
    </div>
  );
}
