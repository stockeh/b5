import { envReady } from "./loading-env";
import { clock, recordSpans } from "./loading-trace";

const scope = self as unknown as Worker;
let shared: unknown;
scope.onmessage = async ({ data }: MessageEvent<{ kind: string; input: unknown; shared?: unknown; trace?: boolean }>) => {
  try {
    const { jobs, buffersOf, withLand } = await import("./loading-jobs");
    const start = clock(), spans = data.trace ? recordSpans() : undefined;
    if (data.shared) shared = data.shared;
    const value = await (jobs[data.kind as keyof typeof jobs] as (input: unknown) => unknown)(withLand(data.kind, data.input, shared));
    // Bush bakes hand over buffers their modules keep, so retire after.
    const last = data.kind === "bushes" || data.kind === "bushChain";
    const copy = data.kind === "grow" || data.kind === "pixels";
    scope.postMessage({ value, ms: clock() - start, start, last, spans: spans?.() }, copy ? [] : [...buffersOf(value)]);
  } catch (error) {
    scope.postMessage({ error: String(error) });
  }
};
// Load the bakes before reporting in, so a broken bundle fails early.
import("./loading-jobs").then(() => scope.postMessage({ boot: envReady }), () => scope.postMessage({ boot: false }));
