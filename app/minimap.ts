import type { VehicleState } from "@/components/flagstaff/game";
import type { Station } from "@/components/flagstaff/world";
import bounds from "../public/flagstaff/relief.json";

// Heading-up map. Keep geometry in survey metres, including both legs of
// every switchback, and transform around the actual car even off the road.
export function minimap(canvas: HTMLCanvasElement, route: Station[], terrain: HTMLImageElement) {
  const ctx = canvas.getContext("2d")!;
  const chunks: { x: number; z: number; path: Path2D }[] = [];
  for (let i = 0; i < route.length; i += 100) {
    const { x, z } = route[i];
    const path = new Path2D();
    path.moveTo(x, z);
    for (let j = i + 2; j < Math.min(i + 101, route.length); j += 2)
      path.lineTo(route[j].x, route[j].z);
    chunks.push({ x, z, path });
  }
  const arrow = new Path2D("M0 -10 L8 8 L0 5 L-8 8 Z");
  const nearby: Path2D[] = [];
  let centerX = Infinity, centerZ = Infinity;
  let lastX = Infinity, lastZ = Infinity, lastYaw = 0;
  function draw({ x, z, yaw }: VehicleState) {
    const scale = canvas.width / 160;
    // At 120 Hz, crawling or braking can leave the entire map within a
    // fraction of a pixel of its last position. Measure against the last
    // actual paint so that small movements accumulate.
    if (scale * (.57 * (Math.abs(x - lastX) + Math.abs(z - lastZ)) +
        125 * Math.abs(yaw - lastYaw)) < .25) return;
    lastX = x;
    lastZ = z;
    lastYaw = yaw;
    if (Math.abs(x - centerX) > 32 || Math.abs(z - centerZ) > 32) {
      centerX = x;
      centerZ = z;
      nearby.length = 0;
      for (const chunk of chunks)
        if (Math.abs(chunk.x - x) < 352 && Math.abs(chunk.z - z) < 352) nearby.push(chunk.path);
    }
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.clearRect(0, 0, 160, 160);
    ctx.save();
    ctx.translate(80, 96);
    ctx.rotate(-yaw);
    ctx.scale(0.57, 0.57);
    ctx.translate(-x, -z);
    if (terrain.naturalWidth) {
      ctx.globalAlpha = 0.35;
      ctx.drawImage(terrain, bounds.x, bounds.z, bounds.width, bounds.height);
      ctx.globalAlpha = 1;
    }
    ctx.lineCap = ctx.lineJoin = "round";
    ctx.strokeStyle = "#171717";
    ctx.lineWidth = 12;
    for (const path of nearby) ctx.stroke(path);
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 7;
    for (const path of nearby) ctx.stroke(path);
    ctx.restore();
    ctx.translate(80, 96);
    ctx.lineJoin = "round";
    ctx.strokeStyle = "#161616";
    ctx.fillStyle = "white";
    ctx.lineWidth = 5;
    ctx.stroke(arrow);
    ctx.fill(arrow);
  }
  return draw;
}
