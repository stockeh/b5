import * as THREE from "three";

// Print once on the shared car template. Use the donor's 512px coordinates
// so the scale stays registered to the existing needles and LCD apertures.
export function printDials(shell: THREE.Object3D) {
  const dial = shell.getObjectsByProperty("isMesh", true).find(
    part => part instanceof THREE.Mesh && part.material.name === "B5 gauge_emissive",
  );
  if (!(dial instanceof THREE.Mesh)) return;
  const map: THREE.Texture = dial.material.map;
  const canvas = document.createElement("canvas");
  const scale = matchMedia("(pointer: coarse)").matches ? 2 : 3;
  const left = 240, top = 84;
  canvas.width = (512 - left) * scale;
  canvas.height = (512 - top) * scale;
  const context = canvas.getContext("2d", { alpha: false });
  if (!context) return;
  const ctx = context;
  ctx.scale(scale, scale);
  ctx.translate(-left, -top);
  ctx.fillStyle = "#070707";
  ctx.fillRect(left, top, 512, 512);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const white = "#fff", red = "#f52221";
  function label(text: string, x: number, y: number, size: number, ink = white, width = 100) {
    ctx.fillStyle = ink;
    ctx.font = "bold " + size + "px Arial, sans-serif";
    ctx.fillText(text, x, y, width);
  }
  function tick(x: number, y: number, angle: number, r: number, length: number, width: number, ink = white) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle * Math.PI / 180);
    ctx.fillStyle = ink;
    ctx.fillRect(-width / 2, -r, width, length);
    ctx.restore();
  }
  function speedMark(value: number, angle: number, secondary = false) {
    const radius = secondary ? 55 : 71;
    const a = angle * Math.PI / 180;
    label(String(value), 421 + radius * Math.sin(a), 175 - radius * Math.cos(a),
      secondary ? 8 : 13, secondary ? red : white, secondary ? 13 : 19);
  }

  // The first 20 mph occupy a shorter arc. Match the two slopes in cockpit.ts.
  const speedAngle = (mph: number) => -132 + (mph < 20 ? mph * 1.25 : 25 + (mph - 20) * 1.57);
  for (let mph = 0; mph <= 170; mph += 5) {
    const angle = speedAngle(mph);
    const major = mph % 20 === 0;
    tick(421, 175, angle, 89, major ? 7 : 5, major ? 2.3 : 1.2);
    if (major) speedMark(mph, mph === 0 ? angle + 7 : angle);
  }
  label("MPH", 454, 194, 8.5, white, 20);
  label("km/h", 387, 193, 8, red, 18);
  for (let i = 1; i <= 13; i++) {
    const mph = i * 20 / 1.609344;
    const angle = speedAngle(mph);
    if (i % 2) speedMark(i * 20, angle, true);
    else tick(421, 175, angle, 58, 3.5, 1.3, red);
  }

  for (let i = 0; i < 34; i++) {
    const major = i % 5 === 0;
    tick(420, 361, (i - 20) * 6.6, 88, major ? 7 : 5, major ? 2.4 : 1.2);
  }
  for (let i = 0; i < 13; i++) tick(420, 361, 94 + i * 2.75, 88, 8, 2.1, red);
  [[350,378],[355,333],[381,302],[420,290],[459,302],[485,333],[490,375]]
    .forEach(([x,y], i) => label(String((i + 1) * 10), x, y, 13, i === 6 ? red : white, 17));
  label("1/min x 100", 464, 385, 8, white, 34);

  // Coolant, fuel, oil temperature and charging voltage.
  for (let i = -3; i <= 3; i++) tick(287, 221, i * 15, 49, 7, i % 3 ? 1.7 : 3.4);
  label("C", 255, 201, 13);
  label("H", 319, 201, 13);
  for (let i = -2; i <= 2; i++) {
    tick(286, 308, i * 21, 48, 7, i % 2 ? 1.7 : 3.6, i === -2 ? red : white);
    tick(287, 483, i * 22, 47, 7, i % 2 ? 1.7 : 3.6, Math.abs(i) === 2 ? red : white);
  }
  label("E", 257, 289, 12, red);
  label("F", 317, 289, 12);
  label("UNLEADED", 286, 278, 9.5, white, 44);
  label("FUEL ONLY", 286, 288, 9.5, white, 44);
  for (let i = -4; i <= 4; i++) tick(285, 391, i * 12, 47, 7, i % 4 ? 1.65 : 3.4, i === 4 ? red : white);
  label("150", 258, 373, 11.5, white, 20);
  label("250", 285, 359, 11.5);
  label("350", 310, 374, 11.5, red);
  label("°F", 306, 393, 12);
  label("8", 262, 462, 12, red);
  label("12", 287, 450, 12);
  label("16", 313, 461, 12, red);
  label("volt", 314, 481, 9);
  ctx.strokeStyle = white;
  ctx.lineWidth = 1.4;
  ctx.lineJoin = "round";
  ctx.stroke(new Path2D(
    "M264 211v9m0-7h4m-4 3h4M256 221q2-2 4 0t4 0t4 0t4 0M256 224q2-2 4 0t4 0t4 0t4 0" +
    "M260 312v-13h8v13m-9 0h10m-9-7h8m0 1q2 0 2 2v1q0 3 2 1v-7l-2-2" +
    "M252 390v5h9l5-5h-14l-3-2v3h3m3-3h4m-2 0v2m9 2v2" +
    "M257 481h15v9h-15zM259 479h3m5 0h3m-11 6h4m3 0h4m-2-2v4",
  ));

  // Keep the original radio atlas intact. Only the cluster uses this crop.
  const print = new THREE.CanvasTexture(canvas);
  print.flipY = false;
  print.colorSpace = map.colorSpace;
  print.offset.copy(map.offset).multiplyScalar(512).sub(new THREE.Vector2(left, top));
  const extent = new THREE.Vector2(512 - left, 512 - top);
  print.offset.divide(extent);
  print.repeat.copy(map.repeat).multiplyScalar(512).divide(extent);
  dial.material.map = print;
}
