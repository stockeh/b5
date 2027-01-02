import { loadingActive } from "./loading-ready";

// Sign legends are read back once to fill an array texture. A canvas
// kept in memory skips one GPU round trip per legend.
export function legendContext(canvas: HTMLCanvasElement) {
  return (loadingActive() ? canvas.getContext("2d", { willReadFrequently: true }) : canvas.getContext("2d"))!;
}
