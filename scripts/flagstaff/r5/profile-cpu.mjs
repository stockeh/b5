// Folds a V8 CPU profile into a call tree and per-function totals.
const short = (url) => url.replace(/^https?:\/\/[^/]+\//, "").replace(/^components\/flagstaff\//, "").replace(/^cars\/1998b5a4\/app\/b5\//, "car/")
  .replace(/^node_modules\/three\/build\/.*/, "three").replace(/^node_modules\/three\/examples\/jsm\//, "three/").replace(/\.ts$/, "");

export function fold(profile, { root, scale = 1 } = {}) {
  const nodes = new Map(profile.nodes.map((n) => [n.id, n]));
  const parent = new Map();
  for (const n of profile.nodes) for (const c of n.children || []) parent.set(c, n.id);
  const time = new Map();
  for (let i = 0; i < profile.samples.length; i++) {
    const dt = (profile.timeDeltas[i + 1] ?? profile.timeDeltas[i]) / 1000;
    time.set(profile.samples[i], (time.get(profile.samples[i]) || 0) + dt);
  }
  const tree = { name: "root", ms: 0, self: 0, kids: new Map() };
  const self = new Map(), total = new Map(), files = new Map(), lines = new Map();
  for (const [id, ms0] of time) {
    const ms = ms0 * scale;
    let chain = [];
    for (let k = id; k; k = parent.get(k)) chain.push(nodes.get(k).callFrame);
    chain.reverse();
    chain.shift();
    if (!chain.length) continue;
    const leaf = chain[chain.length - 1];
    if (leaf.functionName === "(idle)") continue;
    let frames = chain.map((f) => ({ file: short(f.url), fn: f.functionName || "(anon)", line: f.lineNumber + 1 }));
    frames = frames.filter((f) => !/^(begin|end|op|P\.\w+|f)$/.test(f.fn) || f.file);
    if (root) {
      const i = frames.findIndex((f) => root.test(f.file + ":" + f.fn));
      if (i < 0) continue;
      frames = frames.slice(i);
    }
    const last = frames[frames.length - 1];
    const key = (f) => (f.file ? f.file + ":" : "") + f.fn;
    self.set(key(last), (self.get(key(last)) || 0) + ms);
    lines.set(key(last) + ":" + last.line, (lines.get(key(last) + ":" + last.line) || 0) + ms);
    const owner = [...frames].reverse().find((f) => f.file && f.file !== "three") || last;
    files.set(owner.file || owner.fn, (files.get(owner.file || owner.fn) || 0) + ms);
    const seen = new Set();
    let t = tree; t.ms += ms;
    for (const f of frames) {
      const k = key(f);
      if (!seen.has(k)) { seen.add(k); total.set(k, (total.get(k) || 0) + ms); }
      let c = t.kids.get(k);
      if (!c) t.kids.set(k, (c = { name: f.fn, file: f.file, line: f.line, ms: 0, self: 0, kids: new Map() }));
      c.ms += ms; t = c;
    }
    t.self += ms;
  }
  const rank = (m, n = 60) => [...m].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => [k, +v.toFixed(4)]);
  const prune = (t, min) => ({ name: t.name, file: t.file, line: t.line, ms: +t.ms.toFixed(4), self: +t.self.toFixed(4),
    kids: [...t.kids.values()].filter((k) => k.ms >= min).sort((a, b) => b.ms - a.ms).map((k) => prune(k, min)) });
  return { ms: tree.ms, self: rank(self), total: rank(total, 120), files: rank(files), lines: rank(lines), tree: prune(tree, tree.ms / 2000) };
}

export function foldHeap(profile, scale = 1) {
  const self = new Map(), total = new Map(), files = new Map();
  let all = 0;
  const walk = (n, stack) => {
    const f = n.callFrame, file = short(f.url), k = (file ? file + ":" : "") + (f.functionName || "(anon)") + ":" + (f.lineNumber + 1);
    const here = [...stack, { k, file }];
    const b = n.selfSize * scale;
    if (b) {
      all += b;
      self.set(k, (self.get(k) || 0) + b);
      const owner = [...here].reverse().find((x) => x.file && x.file !== "three") || here[here.length - 1];
      files.set(owner.file || "?", (files.get(owner.file || "?") || 0) + b);
      for (const s of new Set(here.map((x) => x.k))) total.set(s, (total.get(s) || 0) + b);
    }
    for (const c of n.children) walk(c, here);
  };
  walk(profile.head, []);
  const rank = (m, n = 40) => [...m].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => [k, Math.round(v)]);
  return { bytes: Math.round(all), self: rank(self), total: rank(total, 80), files: rank(files) };
}

export async function cpuProfile(cdp, fn, interval = 100) {
  await cdp.send("Profiler.enable");
  await cdp.send("Profiler.setSamplingInterval", { interval });
  await cdp.send("Profiler.start");
  await fn();
  const { profile } = await cdp.send("Profiler.stop");
  await cdp.send("Profiler.disable");
  return profile;
}
export async function heapProfile(cdp, fn) {
  await cdp.send("HeapProfiler.enable");
  await cdp.send("HeapProfiler.startSampling", { samplingInterval: 4096, includeObjectsCollectedByMajorGC: true, includeObjectsCollectedByMinorGC: true });
  await fn();
  const { profile } = await cdp.send("HeapProfiler.stopSampling");
  await cdp.send("HeapProfiler.disable");
  return profile;
}
