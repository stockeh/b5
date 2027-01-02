import type { SceneProgress } from "./loading";
import type { Layer } from "./world";
import { smooth } from "./smooth-switch";
import { fittedDaylight, revisedLighting, spectralAtmosphere } from "./lighting-switch";
import { useCanopy, useGrownTrees } from "./trees-switch";
import { useUndergrowth } from "./undergrowth-switch";
import { landform } from "./landform-switch";
import { pavementUpgrade } from "./road-switch";
import { frameEnabled } from "./render-budget-switch";
import { secondRound } from "./round-switch";
import { reweigh } from "./r5/loading-plan";
import { loadingActive } from "./r5/loading-ready";

// [id, typical cost in ms, title, detail]
export type LoadTask = [id: string, cost: number, title: string, note: string];

export interface LoadFeatures {
  mobile: boolean;
  atmosphere: boolean;
  daylight: boolean;
  lighting: boolean;
  clouds: boolean;
  airlight: boolean;
  trees: "canopy" | "grown" | "atlas";
  undergrowth: boolean;
  shrubs: boolean;
  landform: boolean;
  pavement: boolean;
  merged: boolean;
  wet: boolean;
}

export function loadFeatures(mobile: boolean, search = typeof location === "undefined" ? "" : location.search): LoadFeatures {
  const query = new URLSearchParams(search);
  const on = (name: string) => query.get(name) !== "0" && secondRound(query);
  return {
    mobile,
    atmosphere: spectralAtmosphere,
    daylight: fittedDaylight,
    lighting: revisedLighting,
    clouds: fittedDaylight && !mobile && on("clouds"),
    airlight: revisedLighting && !mobile && on("airlight"),
    trees: useCanopy ? "canopy" : useGrownTrees ? "grown" : "atlas",
    undergrowth: useUndergrowth && !mobile,
    shrubs: useUndergrowth && !mobile && on("shrubs"),
    landform,
    pavement: pavementUpgrade,
    merged: !mobile && frameEnabled(search),
    wet: Number(query.get("wet")) > 0,
  };
}

const list = (...items: (string | false)[]) => {
  const kept = items.filter(Boolean) as string[];
  const text = kept.length > 1 ? kept.slice(0, -1).join(", ") + " and " + kept[kept.length - 1] : kept[0] ?? "";
  return text.charAt(0).toUpperCase() + text.slice(1);
};

// Every job between the first byte and the first visible frame, in the
// order the viewer runs them. Costs come from a desktop profile.
export function loadPlan(f: LoadFeatures): LoadTask[] {
  const sky = list(f.atmosphere ? "spectral atmosphere" : "sky light", f.clouds ? "volumetric clouds" : "clouds", "stars");
  const trees = f.trees === "canopy" ? "Needle canopies, aspens and distant treelines"
    : f.trees === "grown" ? "Needle tufts, aspens and distant treelines" : "Pines, aspens and distant treelines";
  const tasks: (LoadTask | false)[] = [
    ["decode", 800, "Decoding surfaces", f.merged ? "Unpacking elevation and compressing scans" : "Unpacking elevation and surface scans"],
    ["materials", 70, "Preparing materials", "Stacking rock, soil and snow detail"],
    ["car", 60, "Assembling the car", "Body, cabin and instruments"],
    ["forest", 680, "Growing the forest", trees],
    ["terrain", 60, "Shaping the terrain", f.landform ? "Ridges, road cuts and spring snowpack" : "Ridges, road cuts and snow cover"],
    ["sky", 140, "Lighting the sky", sky],
    ["rocks", 120, "Placing outcrops", "Granite and sandstone along the cuts"],
    ["signs", 120, "Posting road signs", "Curve warnings and trailhead boards"],
    ["rails", 80, "Lining the road", "Guardrails, fences and posts"],
    ["town", 50, "Placing buildings", "Canyon homes and the city of Boulder"],
    ["verge", f.shrubs ? 460 : 190, "Planting the roadside", f.shrubs ? "Growing branching shrubs, grasses and forest litter"
      : f.undergrowth ? "Shrubs, grasses and forest litter" : "Grasses, stones and forest litter"],
    ["road", 300, "Paving Flagstaff Road", f.pavement
      ? list("weathered asphalt", "tyre wear", f.wet ? "wet reflections" : "gravel shoulders")
      : "Asphalt, markings and gravel shoulders"],
    ["shadows", 40, "Preparing light and shadow", "Sun shadows, ground bounce and contact shade"],
    ["batch", 270, "Preparing the car", "Body panels and breakaway parts"],
    ["lod", 310, "Preparing the car", f.merged ? "Levels of detail and merged trim" : "Levels of detail"],
    ["shaders", f.mobile ? 900 : 130, "Compiling shaders", list("surfaces", "shadows", !f.mobile && f.lighting && "occlusion", f.airlight && "light shafts")],
    f.landform && ["snow", 300, "Surveying the snowpack", "Sun exposure along the whole route"],
    ["bake", 160, f.clouds ? "Baking clouds and light" : "Setting the light", f.clouds ? "Ray-marched cloud panorama and sun shadows" : "Sun position, sky colour and shadows"],
    ["ground", 80, "Building nearby ground", f.landform && !f.mobile ? "Terrain rings and cached ground detail" : "Terrain rings around the car"],
    ["stand", 140, "Placing nearby scenery", "Indexing the forest, grass and rocks"],
    ["upload", 170, "Uploading geometry", f.mobile ? "Car and nearby scenery" : "Every mesh along the route"],
    ["mirrors", 40, "Preparing mirrors", "Driver’s view and rear reflections"],
    ["warm", 160, "Warming up the drive", list("moving frames", f.clouds && "cloud buffers", f.airlight && "daylight air", "cameras")],
    ["first", 120, "Rendering the first frame", "Waiting for the GPU to finish"],
  ];
  return tasks.filter(Boolean) as LoadTask[];
}

// Let the browser paint between long jobs.
export function nextPaint() {
  if (typeof document === "undefined" || document.hidden) return Promise.resolve();
  return new Promise<void>(resolve => {
    // A throttled tab may never deliver the frame.
    const timer = setTimeout(resolve, 100);
    requestAnimationFrame(() => setTimeout(() => { clearTimeout(timer); resolve(); }, 0));
  });
}

const scenery = ["sky", "terrain", "forest", "rocks", "signs"];

export function loadTracker(progress: SceneProgress | undefined, mobile: boolean, scans: number, signal: AbortSignal) {
  const meter = smooth && progress?.plan ? progress : undefined;
  if (meter) { const plan = loadPlan(loadFeatures(mobile)); meter.plan!(loadingActive() ? reweigh(plan) : plan); }
  meter?.step!("decode");
  let decoded = 0, paused = 0;
  const begin = (id: string) => meter?.step!(id);
  const end = (id: string) => meter?.done!(id);
  async function paint() {
    if (!meter) return;
    await nextPaint();
    paused = performance.now();
    signal.throwIfAborted();
  }
  return {
    active: !!meter,
    decoded() {
      decoded++;
      meter?.work!("decode", decoded / scans, `${decoded} of ${scans} surface scans`);
    },
    begin, end,
    async enter(id: string) {
      if (!meter) return;
      begin(id);
      await paint();
    },
    // Opens the parallel landscape jobs, naming the costliest first.
    async landscape() {
      if (!meter) return;
      for (const id of ["signs", "rocks", "sky", "terrain", "forest"]) begin(id);
      await paint();
    },
    built(i: number) { end(scenery[i]); },
    // A checkpoint inside one long job. Yields only after a visible stretch.
    async pause(id: string, part: number, note?: string) {
      if (!meter) return;
      meter.work!(id, part, note);
      if (performance.now() - paused > 80) await paint();
    },
    work(id: string, part: number, note?: string) { meter?.work!(id, part, note); },
    paint,
    // Runs the first round of layer updates in their usual order, one
    // job at a time, so each can be shown.
    async settle(layers: Layer[], s: number, jobs: Map<Layer, string>) {
      let open = "";
      const seen = new Set<string>();
      for (const layer of layers) {
        const id = jobs.get(layer);
        if (id) {
          if (open) end(open);
          open = id;
          seen.add(id);
          begin(id);
          await paint();
        }
        layer.update?.(s, undefined, true);
      }
      if (open) end(open);
      for (const id of ["bake", "ground", "stand"]) if (!seen.has(id)) end(id);
    },
    finish() { meter?.finish!(); },
  };
}

export type LoadTracker = ReturnType<typeof loadTracker>;
