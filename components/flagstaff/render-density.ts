// Scene pixels per CSS pixel, per axis, including supersampling and the
// pixel budget. Bind this object directly as a shader uniform: the viewer
// updates it in place when the window moves to another display or resizes.
// 1 is a plain 1x render, 2 is full Retina density.
export const renderDensity = {
  value: typeof window === "undefined" ? 1 : Math.min(window.devicePixelRatio || 1, 2),
};

export function setRenderDensity(density: number) {
  if (Number.isFinite(density) && density > 0) renderDensity.value = density;
}
