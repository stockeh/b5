import * as THREE from "three";

export type Readings = { minutes: number; tripMiles: number; odometer: number };

// B5 LCD numerals have a roughly 5:7 face, narrow bars and chamfered
// ends. The same seven segments light up on all three instrument faces.
const digits: Record<string, string> = {
  "0": "abcdef", "1": "bc", "2": "abdeg", "3": "abcdg", "4": "bcfg",
  "5": "acdfg", "6": "acdefg", "7": "abc", "8": "abcdefg", "9": "abcdfg",
};
const meridiem = {
  A: ["01110", "10001", "10001", "11111", "10001", "10001", "10001"],
  P: ["11110", "10001", "10001", "11110", "10000", "10000", "10000"],
  M: ["10001", "11011", "10101", "10101", "10001", "10001", "10001"],
};

// Attach the readouts to the original faces, preserving the bevels, glass,
// and steering wheel occlusion. The two side windows share a single map.
export function display(mesh: THREE.Mesh, center: boolean) {
  const position = mesh.geometry.attributes.position;
  const uv = new THREE.BufferAttribute(new Float32Array(position.count * 2), 2);
  const point = new THREE.Vector3();
  for (let i = 0; i < position.count; i++) {
    point.fromBufferAttribute(position, i).applyMatrix4(mesh.matrixWorld);
    const left = point.z > .35;
    const z = point.z - (center ? .3524 : left ? .43695 : .264);
    const y = point.y - (center ? .8142 : left ? .7966 : .7994);
    // The cluster is slightly rolled within the dash. +Z is driver's left.
    const across = -(z - .048 * y), down = -(y + .046 * z);
    uv.setXY(i, center ? .5 + across / .048 : (left ? .25 : .75) + across / .062,
      .5 + down / (center ? .057 : .0115));
  }
  mesh.geometry.setAttribute("uv", uv);

  // The tilted face stretches the Y axis. Size the texture so an LCD
  // pixel looks square from the driver's seat.
  const width = center ? 144 : 256, height = center ? 204 : 56;
  const pixels = new Uint8Array(width * height * 4);
  const map = new THREE.DataTexture(pixels, width, height);
  map.generateMipmaps = true;
  map.magFilter = THREE.LinearFilter;
  map.minFilter = THREE.LinearMipmapLinearFilter;
  mesh.material = new THREE.MeshBasicMaterial({
    name: center ? "B5 FIS LCD" : "B5 display filter", map, side: THREE.DoubleSide,
    blending: THREE.NoBlending, opacity: 0,
  });

  const lit = [255, 2, 7, 0];
  // Only the active segments glow red against the smoked LCD panels.
  const dark = [4, 1, 2, 0];
  function bar(x: number, y: number, w: number, h: number, bevel = false) {
    for (let i = 0; i < h; i++) {
      const cut = bevel && (i === 0 || i === h - 1) ? 1 : 0;
      const row = ((y + i) * width + x) * 4;
      for (let j = cut; j < w - cut; j++) pixels.set(lit, row + j * 4);
    }
  }

  // 15 × 21 dots per digit. Leave a small notch at each joint, including
  // between the upper and lower halves of a straight vertical stroke.
  function draw(text: string, x: number, y: number) {
    for (const char of text) {
      if (char === "." || char === ":") {
        if (char === ":") bar(x, y + 5, 3, 3);
        bar(x, y + (char === ":" ? 13 : 18), 3, 3);
        x += 8;
        continue;
      }
      const mask = digits[char];
      if (mask.includes("a")) bar(x + 1, y, 13, 3, true);
      if (mask.includes("b")) bar(x + 12, y + 1, 3, 9, true);
      if (mask.includes("c")) bar(x + 12, y + 11, 3, 9, true);
      if (mask.includes("d")) bar(x + 1, y + 18, 13, 3, true);
      if (mask.includes("e")) bar(x, y + 11, 3, 9, true);
      if (mask.includes("f")) bar(x, y + 1, 3, 9, true);
      if (mask.includes("g")) bar(x + 1, y + 9, 13, 3, true);
      x += 20;
    }
    return x;
  }

  let last = -1, total = -1;
  return ({ minutes, tripMiles, odometer }: Readings) => {
    const value = center ? Math.floor(minutes) % 1440 : Math.floor(tripMiles * 10);
    const miles = center ? 0 : Math.floor(odometer);
    if (value === last && miles === total) return;
    last = value;
    total = miles;
    for (let i = 0; i < pixels.length; i += 4) pixels.set(dark, i);
    if (center) {
      const hour = Math.floor(value / 60);
      const time = `${hour % 12 || 12}:${String(value % 60).padStart(2, "0")}`;
      // Optically centre a leading 1 by removing its empty left bearing.
      const start = (time.length === 5 ? 16 : 26) - (time.startsWith("1") ? 6 : 0);
      let x = draw(time, start, 23) + 2;
      for (const rows of [hour < 12 ? meridiem.A : meridiem.P, meridiem.M]) {
        rows.forEach((row, i) => {
          for (let j = 0; j < row.length; j++) {
            if (row[j] === "1") bar(x + 2 * j, 30 + 2 * i, 2, 2);
          }
        });
        x += 2 * (rows[0].length + 1);
      }
    } else {
      // Continuous whole miles, as on the original six-digit odometer.
      draw(String(miles), 6, 17);
      const trip = (value / 10).toFixed(1);
      draw(trip, width - 20 * trip.length + 5, 17);
    }
    map.needsUpdate = true;
  };
}
