import type { AssetFetch } from "../loading";

// Orders scene downloads by when startup needs them and starts the ones
// that layers would otherwise request late.

const MEMORY = "flagstaff.r5.late";
// Inputs of the background bakes and of the first layers.
const critical = /\/(route\.json|elevation[^/]*|forest\/trees\.bin|boulder\.bin)$/;
const deferred = /\/(asphalt|gravel)-(normal|arm)\.webp$|\/flagstaff\/(r5|bush)\//;

export function priorityOf(url: string): RequestPriority {
  if (critical.test(url) || url.startsWith("/b5/")) return "high";
  return deferred.test(url) ? "low" : "auto";
}

function remembered(key: string): string[] {
  try {
    const list: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    return Array.isArray(list) ? list.filter((u): u is string => typeof u === "string" && /^\/flagstaff\/[\w/.-]+$/.test(u)).slice(0, 64) : [];
  } catch { return []; }
}

export function streamRequests(request: AssetFetch, signal: AbortSignal, known: string[], variant: string, learn = true,
                               exists: (url: string) => boolean = () => true) {
  const key = MEMORY + (variant ? ":" + variant : "");
  const early = new Map<string, Promise<Response>>();
  const late = new Set<string>();
  let building = false;

  const send: AssetFetch = (url, options) => request(url, { ...options, priority: priorityOf(url) });
  function prefetch(url: string) {
    if (early.has(url)) return;
    const task = send(url, { signal });
    task.catch(() => {});
    early.set(url, task);
  }

  const wrapped: AssetFetch = (url, options) => {
    if (building && url.startsWith("/flagstaff/")) late.add(url);
    const hit = early.get(url);
    if (!hit) return send(url, options);
    early.delete(url);
    // A failed head start leaves the caller's own request to decide.
    return hit.catch(error => { signal.throwIfAborted(); if (options.signal?.aborted) throw error; return send(url, options); });
  };

  return {
    request: wrapped,
    prefetch,
    // Called once the survey is in and the link has room.
    ahead() { for (const url of [...known, ...(learn ? remembered(key).filter(exists) : [])]) prefetch(url); },
    building() { building = true; },
    finish() {
      building = false;
      early.clear();
      if (!learn) return;
      // Files the page already preloads gain nothing here.
      const list = [...late].filter(url => /\/flagstaff\/(r5|bush)\//.test(url));
      try { localStorage.setItem(key, JSON.stringify(list)); } catch { /* Storage is optional. */ }
    },
    settled: (url: string): Promise<unknown> => early.get(url) ?? Promise.resolve(),
  };
}
