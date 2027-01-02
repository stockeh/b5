import type { GhostChoice, GhostLevel } from "@/components/flagstaff/ghost";

type Point = { x: number; z: number };

const colors: Record<GhostLevel, [fill: string, rim: string]> = {
  easy: ["#5aa8ff", "#c4e2ff"],
  hard: ["#ff4a3a", "#ffc2b8"],
};

// The ghost's dot over the minimap. It sits outside the map's canvas,
// which is filtered to grayscale, and follows the same projection:
// 160 units across, the player at (80, 96), 0.57 units per metre.
export function ghostMarker(map: HTMLCanvasElement) {
  const layer = document.createElement("div");
  layer.setAttribute("aria-hidden", "true");
  layer.dataset.ghostMarker = "";
  layer.style.cssText = "position:absolute;left:1px;top:1px;width:calc(100% - 2px);aspect-ratio:1;border-radius:50%;overflow:hidden;pointer-events:none";
  const dot = document.createElement("i");
  dot.style.cssText = "position:absolute;left:0;top:0;width:100%;height:100%";
  const pip = document.createElement("i");
  pip.style.cssText = "position:absolute;left:0;top:0;width:6.5%;height:6.5%;transform:translate(-50%,-50%);box-sizing:border-box;border-radius:50%;" +
    "border:1.5px solid;box-shadow:0 0 0 1.5px #161616";
  dot.append(pip);
  layer.append(dot);
  layer.hidden = true;
  map.after(layer);
  let shown: GhostChoice = "off";

  return {
    draw(player: Point & { yaw: number }, ghost: Point | undefined, choice: GhostChoice) {
      const level = ghost ? choice : "off";
      if (level !== shown) {
        shown = level;
        layer.hidden = level === "off";
        layer.dataset.ghostMarker = level;
        if (level !== "off") [pip.style.background, pip.style.borderColor] = colors[level];
      }
      if (!ghost || level === "off") return;
      const dx = ghost.x - player.x, dz = ghost.z - player.z;
      const cos = Math.cos(player.yaw), sin = Math.sin(player.yaw);
      const x = 80 + .57 * (dx * cos + dz * sin), y = 96 + .57 * (dz * cos - dx * sin);
      dot.hidden = Math.hypot(x - 80, y - 80) > 86; // Fully outside the circle.
      if (!dot.hidden) dot.style.transform = `translate(${x / 1.6}%, ${y / 1.6}%)`;
    },
    dispose: () => layer.remove(),
  };
}
