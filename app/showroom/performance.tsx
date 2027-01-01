"use client";

import { ChevronDown, ChevronUp, Mountain, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { chassis } from "@/components/flagstaff/dynamics";
import { dyno, gears, mph, roadTest } from "@/components/flagstaff/performance";
import { fullLoad, lbFt, powertrain } from "@/components/flagstaff/powertrain";
import { readSettings, type Settings } from "../home";
import styles from "./performance.module.css";

const { idle, redline, cutoff, tune, engine, turbos, transmission, shifter } = powertrain;
type Curve = ReturnType<typeof dyno>;
type Preferences = Pick<Settings, "mode" | "units">;
const integer = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 }).format;
const rpmX = (rpm: number) => 100 * (rpm - idle) / (redline - idle);
const feet = 0.3048;

function units(metric: boolean) {
  return {
    torque: metric ? "N·m" : "lb-ft",
    torqueScale: metric ? 1 : 1 / lbFt,
    boost: metric ? "bar" : "psi",
    pressure: (bar: number) => metric ? bar.toFixed(2) : (bar * 14.5037738).toFixed(1),
    speed: metric ? "km/h" : "mph",
    speedScale: metric ? 3.6 : 1 / mph,
    distance: (m: number) => metric ? integer(m) + " m" : integer(m / feet) + " ft",
    weight: metric ? integer(chassis.mass) + " kg" : integer(chassis.mass / 0.45359237) + " lb",
  };
}

// Both the small preview and interactive plot use the same axes and samples.
function plot(curve: Curve, scale: number) {
  const max = Math.max(curve.power.hp, curve.torque.torque * scale);
  const tick = Math.max(25, Math.ceil(max / 5 / 25) * 25);
  const y = (value: number) => 100 * (1 - value / (tick * 5));
  const path = (key: "hp" | "torque", factor: number) => "M" + curve.samples.map(point =>
    rpmX(point.rpm).toFixed(2) + " " + y(point[key] * factor).toFixed(2)).join("L");
  return { hp: path("hp", 1), torque: path("torque", scale), tick, y };
}

type Plot = ReturnType<typeof plot>;

function Dyno({ curve, lines, altitude, metric }: {
  curve: Curve;
  lines: Plot;
  altitude: number;
  metric: boolean;
}) {
  const [rpm, setRpm] = useState<number>();
  const point = rpm === undefined ? undefined : fullLoad(rpm, altitude);
  const { torque, torqueScale, boost, pressure } = units(metric);
  const powerPoint = point ?? curve.power;
  const torquePoint = point ?? curve.torque;
  const boostPoint = point ?? curve.boost;
  const hp = integer(powerPoint.hp);
  const twist = integer(torquePoint.torque * torqueScale);
  const gauge = pressure(boostPoint.boost);
  const ticks = [];
  for (let n = Math.ceil(idle / 1000) * 1000; n <= redline; n += 1000) ticks.push(n);

  return (
    <section aria-label="Engine dyno">
      <div className={styles.peaks}>
        {[
          { label: "Power", value: hp, unit: "hp", peak: integer(curve.power.hp), at: curve.power.rpm, color: styles.power },
          { label: "Torque", value: twist, unit: torque, peak: integer(curve.torque.torque * torqueScale), at: curve.torque.rpm, color: styles.torque },
          { label: "Boost", value: gauge, unit: boost, peak: pressure(curve.boost.boost), at: curve.boost.rpm },
        ].map(({ label, value, unit, peak, at, color }) => (
          <div key={label} className={color}>
            <span>{point ? label : "Peak " + label.toLowerCase()}</span>
            <strong>{value} <small>{unit}</small></strong>
            <span>{point ? `Peak ${peak} ${unit}` : integer(at) + " rpm"}</span>
          </div>
        ))}
      </div>
      <div className={styles.chart}>
        {[0, 1, 2, 3, 4, 5].map(i => (
          <div key={i} className={styles.gridline} style={{ bottom: i * 20 + "%" }}>
            <span>{i * lines.tick}</span>
          </div>
        ))}
        {ticks.map(n => (
          <span key={n} className={styles.tick} style={{ left: rpmX(n) + "%" }}>{n / 1000}k</span>
        ))}
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden>
          <defs>
            {["power", "torque"].map(name => (
              <linearGradient key={name} id={name} x2="0" y2="1" className={styles[name]}>
                <stop stopColor="currentColor" stopOpacity=".18" />
                <stop offset="1" stopColor="currentColor" stopOpacity="0" />
              </linearGradient>
            ))}
          </defs>
          <path d={lines.torque + "L100 100H0Z"} fill="url(#torque)" />
          <path d={lines.hp + "L100 100H0Z"} fill="url(#power)" />
          <path d={lines.torque} className={styles.torque} />
          <path d={lines.hp} className={styles.power} />
        </svg>
        {point && <i className={styles.cursor} style={{ left: rpmX(point.rpm) + "%" }} />}
        <i className={styles.power}
          style={{ left: rpmX(powerPoint.rpm) + "%", top: lines.y(powerPoint.hp) + "%" }} />
        <i className={styles.torque}
          style={{ left: rpmX(torquePoint.rpm) + "%", top: lines.y(torquePoint.torque * torqueScale) + "%" }} />
        <input type="range" min={idle} max={redline} step={1} value={powerPoint.rpm} aria-label="Engine speed"
          aria-valuetext={`${integer(powerPoint.rpm)} rpm, ${hp} hp, ${integer(powerPoint.torque * torqueScale)} ${torque}, ${pressure(powerPoint.boost)} ${boost}`}
          onChange={event => setRpm(event.currentTarget.valueAsNumber)}
          onKeyDown={event => {
            if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
            event.preventDefault();
            const step = event.key === "ArrowRight" ? 1 : -1;
            setRpm(Math.min(redline, Math.max(idle, 50 * (Math.round(powerPoint.rpm / 50) + step))));
          }}
          onPointerMove={event => {
            if (event.pointerType !== "mouse" || event.buttons) return;
            const rect = event.currentTarget.getBoundingClientRect();
            setRpm(Math.round(idle + (redline - idle) * (event.clientX - rect.left) / rect.width));
          }}
          onPointerLeave={event => { if (event.pointerType === "mouse") setRpm(undefined); }}
          onFocus={event => setRpm(event.currentTarget.valueAsNumber)}
          onBlur={() => setRpm(undefined)} />
      </div>
      <div className={styles.caption}>
        <span>Full throttle · Crank output</span>
        <span>{point ? integer(point.rpm) + " rpm" : "Drag to read rpm"}</span>
      </div>
    </section>
  );
}

function RoadTest({ altitude, metric, mode, curve }: {
  altitude: number;
  metric: boolean;
  mode: Preferences["mode"];
  curve: Curve;
}) {
  const { speed, speedScale, weight } = units(metric);
  const target = metric ? 100 : 60;
  const result = useMemo(() => roadTest(altitude, mode, target / speedScale), [altitude, mode, target, speedScale]);
  const { acceleration, braking, elapsed, terminalSpeed } = result;
  return (
    <section className={styles.road} aria-label="Road test">
      <h3>Road test</h3>
      <span>{mode === "casual" ? "Casual" : "Realism"} · Dry, level asphalt</span>
      <dl>
        <dt>0–{target} {speed}</dt><dd>{acceleration ? acceleration.toFixed(2) + " s" : "—"}</dd>
        <dt>¼ mile</dt><dd>{elapsed ? elapsed.toFixed(2) + " s" : "—"}</dd>
        <dt>¼ mile speed</dt><dd>{terminalSpeed ? integer(terminalSpeed * speedScale) + " " + speed : "—"}</dd>
        <dt>{target}–0 {speed}</dt><dd>{braking ? (metric ? braking : braking / feet).toFixed(1) + (metric ? " m" : " ft") : "—"}</dd>
        <dt>Weight with driver</dt><dd>{weight}</dd>
        <dt>Power to weight</dt><dd>{integer(curve.hpPerTonne)} hp/tonne</dd>
      </dl>
    </section>
  );
}

function Specs({ metric }: { metric: boolean }) {
  const { speed, speedScale } = units(metric);
  const front = chassis.frontFraction * 100;
  const length = (m: number) => metric ? integer(m * 1000) + " mm" : (m / 0.0254).toFixed(1) + " in";
  return (
    <details className={styles.specs}>
      <summary>Gearing &amp; chassis <ChevronDown size={17} aria-hidden /></summary>
      <div className={styles.columns}>
        <div>
          <table aria-label="Gear ratios and shift points">
            <thead><tr><th>Gear</th><th>Ratio</th><th>rpm</th><th>{speed}</th></tr></thead>
            <tbody>
              {gears.map(({ gear, ratio, rpm, speed }) => (
                <tr key={gear}><td>{gear}</td><td>{ratio.toFixed(3)}</td>
                  <td>{integer(rpm)}</td><td>{(speed * speedScale).toFixed(1)}</td></tr>
              ))}
            </tbody>
          </table>
          <span>Shift speeds assume full throttle and no slip. The last row gives the theoretical speed at redline.</span>
        </div>
        <dl>
          <dt>Final drive</dt><dd>{powertrain.finalDrive.toFixed(3)}</dd>
          <dt>Shifter</dt><dd>{shifter.name}</dd>
          <dt>Lever travel</dt><dd>−{integer(shifter.reduction * 100)}%</dd>
          <dt>Shift time</dt><dd>{integer(powertrain.shiftTime * 1000)} ms</dd>
          <dt>Gear selection</dt><dd>{integer(powertrain.selectorTime * 1000)} ms</dd>
          <dt>Clutch take-up</dt><dd>{integer(powertrain.clutchTime * 1000)} ms</dd>
          <dt>Driveline efficiency</dt><dd>{integer(powertrain.efficiency * 100)}%</dd>
          <dt>Rev limiter</dt><dd>{integer(redline)}–{integer(cutoff)} rpm</dd>
          <dt>Front / rear weight</dt><dd>{integer(front)}% / {integer(100 - front)}%</dd>
          <dt>Wheelbase</dt><dd>{length(chassis.wheelbase)}</dd>
          <dt>Rolling radius</dt><dd>{length(chassis.radius)}</dd>
        </dl>
      </div>
    </details>
  );
}

export default function Performance({ settings, elevation }: { settings?: Preferences; elevation: number }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [opened, setOpened] = useState(false);
  const [preferences, setPreferences] = useState(settings);
  const metric = preferences?.units === "km/h";
  const { torque, torqueScale, distance } = units(metric);
  const curve = useMemo(() => dyno(elevation), [elevation]);
  const lines = useMemo(() => plot(curve, torqueScale), [curve, torqueScale]);

  // A direct link renders on the server before saved units are available.
  useEffect(() => {
    if (preferences) return;
    const frame = requestAnimationFrame(() => setPreferences(readSettings()));
    return () => cancelAnimationFrame(frame);
  }, [preferences]);

  useEffect(() => {
    if (opened) dialog.current!.showModal();
  }, [opened]);

  return (
    <>
      <button className={styles.preview} aria-haspopup="dialog" title="Performance"
        aria-label={`Performance, ${tune}, ${integer(curve.power.hp)} hp, ${integer(curve.torque.torque * torqueScale)} ${torque}`}
        onClick={() => {
          if (!preferences) setPreferences(readSettings());
          setOpened(true);
        }}>
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden>
          <path d={lines.torque} className={styles.torque} />
          <path d={lines.hp} className={styles.power} />
        </svg>
        <span><strong>{tune}</strong>{integer(curve.power.hp)} hp · {integer(curve.torque.torque * torqueScale)} {torque}</span>
        <ChevronUp size={17} aria-hidden />
      </button>
      {opened && preferences && (
        <dialog ref={dialog} className={styles.panel} aria-labelledby="performance-title"
          onClose={() => setOpened(false)}
          onClick={event => { if (event.target === event.currentTarget) dialog.current?.close(); }}>
          <div className={styles.sheet}>
            <div className={styles.heading}>
              <div>
                <h2 id="performance-title">{tune} performance</h2>
                <span>Simulated {engine} · {turbos} · {transmission} quattro</span>
              </div>
              <div className={styles.location}>
                <Mountain size={18} aria-hidden />
                Flagstaff Road · {distance(elevation)}
              </div>
              <button className={styles.close} aria-label="Close performance" onClick={() => dialog.current?.close()}>
                <X size={19} aria-hidden />
              </button>
            </div>
            <div className={styles.columns}>
              <Dyno curve={curve} lines={lines} altitude={elevation} metric={metric} />
              <RoadTest curve={curve} altitude={elevation} metric={metric} mode={preferences.mode} />
            </div>
            <Specs metric={metric} />
            <div className={styles.footer}>
              <span>Colorado tune · Up to {integer(powertrain.boostCompensation * 100)}% extra boost at altitude</span>
              <div className={styles.segment} role="group" aria-label="Display units">
                {(["mph", "km/h"] as const).map(units => (
                  <button key={units} aria-pressed={preferences.units === units}
                    onClick={() => setPreferences({ ...preferences, units })}>
                    {units === "mph" ? "US" : "Metric"}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </dialog>
      )}
    </>
  );
}
