import type { SceneProgress } from "../loading";

// Startup trace in the Chrome trace event format, readable by Perfetto
// and chrome://tracing. Enabled with `?trace=1`; read it from
// `globalThis.__r5trace`.

export interface TraceEvent { name: string; cat: string; ph: "X" | "M" | "i"; ts: number; dur?: number; pid: number; tid: number; s?: string; args?: Record<string, unknown> }
export interface Span { name: string; start: number; end: number }

export const MAIN = 1, WAIT = 2, NET = 3, WORKER = 10;
// Wall clock shared by the page and its workers.
export const clock = () => performance.timeOrigin + performance.now();

export function startupTrace(origin = clock()) {
  const events: TraceEvent[] = [];
  const lanes = new Set<number>();
  const us = (t: number) => Math.round((t - origin) * 1000);
  const lane = (tid: number, name: string) => {
    if (lanes.has(tid)) return;
    lanes.add(tid);
    events.push({ name: "thread_name", cat: "__metadata", ph: "M", ts: 0, pid: 1, tid, args: { name } });
  };
  lane(MAIN, "main thread"); lane(WAIT, "main thread waiting"); lane(NET, "network");
  const trace = {
    events,
    span(tid: number, cat: string, name: string, start: number, end: number, args?: Record<string, unknown>) {
      if (tid >= WORKER) lane(tid, "worker " + (tid - WORKER + 1));
      events.push({ name, cat, ph: "X", ts: us(start), dur: Math.max(0, Math.round((end - start) * 1000)), pid: 1, tid, ...(args && { args }) });
    },
    mark(name: string, at = clock()) { events.push({ name, cat: "mark", ph: "i", s: "g", ts: us(at), pid: 1, tid: MAIN }); },
    time<T>(cat: string, name: string, run: () => T): T {
      const start = clock();
      try { return run(); } finally { trace.span(MAIN, cat, name, start, clock()); }
    },
    // Mirrors the loading meter's stages as spans.
    // Stages that overlap share one span, named after the first.
    meter(progress: SceneProgress): SceneProgress {
      const open = new Set<string>();
      let name = "", start = 0, parts: string[] = [];
      return { ...progress,
        step(id) {
          if (!open.size) { name = id; start = clock(); parts = []; }
          else if (open.size === 1 && name === "signs") name = "landscape";
          open.add(id);
          progress.step?.(id);
        },
        done(id) {
          if (open.delete(id)) {
            parts.push(id);
            if (!open.size) trace.span(MAIN, "stage", name, start, clock(), parts.length > 1 ? { parts } : undefined);
          }
          progress.done?.(id);
        },
      };
    },
  };
  return trace;
}
export type Trace = ReturnType<typeof startupTrace>;

// Sub-spans recorded inside a worker job.
let inner: Span[] | null = null;
export function recordSpans() { inner = []; return () => { const out = inner ?? []; inner = null; return out; }; }
export function traced<T>(name: string, run: () => T): T {
  if (!inner) return run();
  const start = clock();
  try { return run(); } finally { inner.push({ name, start, end: clock() }); }
}
