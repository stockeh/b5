import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { trimRoadside } from "./roadside-visibility";
import { roadBank } from "./road-bank";
import { triangulatedHeight } from "./terrain-grade";
import { rootOcclusion } from "./forest-shadows";
import { fetchData } from "./survey";
import type { AssetFetch } from "./loading";
import type { World, Layer } from "./world";
import { roadsideRealism, hash } from "./roadside-finish";
import { retroSheet, tagSheet, tagRise, sheetArray, postSteel, consolidate } from "./roadside-signs";
import { legendContext } from "./r5/loading-canvas";

interface Sign {
  x: number;
  z: number;
  w: number;
  h: number;
  code: string;
  face: string | null;
  label: string;
  continuation?: boolean;
}

const diamond = (code: string) => code.startsWith("W") && !/^(W13|W16|W1-8|W1-6)/.test(code);
const parkingSign = (code: string) => code.startsWith("R7") || code.startsWith("R8");
const fixingOffset = .398; // Fraction of the full vertical extent, from the centre.

// County captions vary for identical artwork. Share the canvas and draw
// batch, preserving arrow direction, mile numbers and custom placards.
function legendKey({ code, label }: Sign, left: boolean) {
  if (parkingSign(code)) {
    if (!label.includes("ARROW")) return "parking";
    return "parking " + (label.match(/LEFT|RIGHT/)?.[0] ?? "both");
  }
  if (code === "W1-8" || code === "W1-6") return code + " " + left;
  if (/^(W1-|W11-|W13-|W16-|R2-)/.test(code)) return code;
  return code + " " + label;
}

// Only the reflective sheets and marker prisms catch the faint spill above
// the dipped beam. Apply the return before the projector's shadow test so
// a panel hidden behind a tree or wall cannot shine through it.
const projector = "getSpotLightInfo( spotLight, geometryPosition, directLight );";
const returnLight = THREE.ShaderChunk.lights_fragment_begin.replace(projector, `
  ${projector}
  #if UNROLLED_LOOP_INDEX == 0
    if (spotLight.color.r > 0.) {
      vec3 offset = spotLight.position - geometryPosition;
      float rangeSq = dot(offset,offset);
      float cone = smoothstep(.805,.99,dot(directLight.direction,spotLight.direction));
      float alignment = smoothstep(.954,.999,dot(geometryViewDir,directLight.direction));
      float falloff = 1.-smoothstep(.35,1.,rangeSq/(spotLight.distance*spotLight.distance));
      // The black arrow masks the reflective backing even when the
      // surface of the clear film catches a headlamp highlight.
      float film = smoothstep(.008,.22,max3(diffuseColor.rgb));
      directLight.color += spotLight.color * (emissive.r*film*cone*alignment*falloff/(510.+rangeSq));
      directLight.visible = directLight.color != vec3(0.);
    }
  #endif
`);

export function reflectiveSheet(options: THREE.MeshStandardMaterialParameters) {
  const sheet = new THREE.MeshStandardMaterial(options);
  if (!sheet.map) sheet.defines = { ...sheet.defines, USE_UV: 1 };
  sheet.onBeforeCompile = shader => {
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <lights_fragment_begin>", returnLight)
      .replace("#include <emissivemap_fragment>", `
        #ifdef USE_MAP
          // The sign artwork doubles as the mask for the reflective film.
          totalEmissiveRadiance *= diffuseColor.rgb;
        #else
          // The mounting lip around the lens is opaque. Filter its width
          // away as the whole marker approaches a single pixel.
          vec2 edge = abs(vUv-.5);
          float span = max(fwidth(vUv.x),fwidth(vUv.y));
          float rim = smoothstep(.398,.49,max(edge.x,edge.y)) * (1.-smoothstep(.08,.42,span));
          diffuseColor.rgb *= 1.-.73*rim;
          totalEmissiveRadiance *= 1.-rim;
        #endif
        #if NUM_HEMI_LIGHTS > 0
          // Skylight excites the film during the day. Without headlamps
          // the night response follows the available moonlight.
          totalEmissiveRadiance *= saturate(hemisphereLights[0].skyColor.b);
        #endif
      `);
  };
  return sheet;
}

function enamel(sign: Sign, left: boolean) {
  const { code, label } = sign;
  const warning = code.startsWith("W") || label.startsWith("NEXT");
  const parking = parkingSign(code);
  const mile = code.startsWith("D10");
  const chevron = code === "W1-8";
  const phone = code === "D9-1";
  const ink = parking ? "#b22a23" : mile || phone ? "#efefdc" : "#13130f";
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 256;
  const c = legendContext(canvas);
  c.translate(128, 128);
  c.scale(2.55, 2.55);
  c.fillStyle = warning ? "#ffbd28" : mile ? "#365c49" : phone ? "#155888" : "#f0eee2";
  c.fillRect(-51, -51, 102, 102);
  c.strokeStyle = ink;
  c.fillStyle = ink;
  c.lineWidth = 2;
  if (!chevron) {
    c.beginPath();
    c.roundRect(-47, -47, 94, 94, 5);
    c.stroke();
  }
  if (diamond(code)) c.rotate(Math.PI / 4);
  c.textAlign = "center";
  c.textBaseline = "middle";
  function line(str: string, y: number, size: number, width = 83) {
    c.font = "bold " + size + "px Arial, sans-serif";
    c.fillText(str, 0, y, width);
  }
  if (phone) {
    line("EMERGENCY", -34, 12);
    c.fill(new Path2D("M-9 -22 L-1 -8 L-9 -1 Q-7 7 4 16 L13 10 L25 22 L18 31 Q3 35 -13 15 Q-30 -7 -22 -20 Z"));
  } else if (code.startsWith("R2")) {
    line("SPEED", -32, 19);
    line("LIMIT", -13, 19);
    line(code.slice(-2), 21, 53);
  } else if (parking) {
    line("NO", -32, 19);
    line("PARKING", -12, 20);
    line("ANY TIME", 12, 14);
    if (label.includes("ARROW")) {
      c.lineWidth = 5;
      c.stroke(new Path2D("M-24 31 H24"));
      if (!label.includes("RIGHT")) c.fill(new Path2D("M-32 31 L-17 22 V40 Z"));
      if (!label.includes("LEFT")) c.fill(new Path2D("M32 31 L17 22 V40 Z"));
    }
  } else if (mile) {
    line("MILE", -27, 18);
    line(label.replace(/\D/g, ""), 10, 54);
  } else if (code.startsWith("W13")) {
    line(code.slice(-2), -9, 60);
    line("MPH", 29, 20);
  } else if (chevron) {
    if (left) c.scale(-1, 1);
    c.fill(new Path2D("M-46 -51 H-7 L46 0 L-7 51 H-46 L7 0 Z"));
  } else if (code === "W1-6") {
    if (left) c.scale(-1, 1);
    c.fill(new Path2D("M-40 -9 H6 V-33 L40 0 L6 33 V9 H-40 Z"));
  } else if (code.startsWith("W1-")) {
    if (code.endsWith("L")) c.scale(-1, 1);
    c.lineWidth = 12;
    if (code.includes("11")) {
      c.stroke(new Path2D("M-24 25 V-2 A22 22 0 0 1 20 -2 V4"));
      c.fill(new Path2D("M5 2 H35 L20 25 Z"));
    } else if (/^W1-[345]/.test(code)) {
      c.lineWidth = 9;
      c.stroke(
        new Path2D(
          code.startsWith("W1-5")
            ? "M0 34 V27 C0 19 15 20 15 10 C15 -1 -13 2 -13 -10 Q-13 -18 0 -22"
            : "M-12 33 V19 Q-12 8 0 8 Q12 8 12 -4 V-17",
        ),
      );
      c.fill(
        new Path2D(
          code.startsWith("W1-5") ? "M-13 -26 L12 -35 L-1 -11 Z" : "M-2 -15 H26 L12 -36 Z",
        ),
      );
    } else {
      c.stroke(new Path2D("M-12 34 V-4 Q-12 -12 -4 -12 H12"));
      c.fill(new Path2D("M9 -28 V4 L36 -12 Z"));
    }
  } else if (code === "W11-2") {
    c.fill(new Path2D(
      "M-23 -3 L-8 -16 Q-4 -20 1 -17 L13 -9 L17 6 L12 7 L8 -5 L4 -7 L5 4 L16 25 L9 28 L-3 10 L-11 30 L-18 27 L-7 2 L-9 -8 L-20 1 Z",
    ));
    c.beginPath();
    c.arc(-5, -26, 6, 0, Math.PI * 2);
    c.fill();
  } else if (code === "W7-1") {
    c.fill(new Path2D("M-29 -12 L26 25 H-29 Z"));
    c.rotate(.59);
    c.fillRect(-24, -23, 28, 15);
    c.fill(new Path2D("M6 -21 H14 L20 -14 V-8 H6 Z"));
    for (const x of [-18, 0, 14]) {
      c.beginPath();
      c.arc(x, -4, 3.3, 0, Math.PI * 2);
      c.fill();
    }
  } else if (code === "W11-1") {
    for (const x of [-22, 22]) {
      c.beginPath();
      c.arc(x, 10, 11, 0, Math.PI * 2);
      c.stroke();
    }
    c.lineWidth = 5;
    c.stroke(new Path2D("M0 15 L2 1 L-12 -6 L0 -19 L10 -8 H18 M-7 -3 L-21 10"));
    c.beginPath();
    c.arc(8, -23, 6, 0, Math.PI * 2);
    c.fill();
  } else if (code === "W16-7P") {
    // The arrow on the right shoulder points down toward the crossing.
    c.fill(new Path2D("M-28 30 V-17 L-19 1 L19 -37 L26 -23 L-12 15 L-4 30 Z"));
  } else if (code === "W16-9P") {
    // The condensed legend fills half the height of the 2:1 plate at 19:13.
    line("AHEAD", 2, 66, 80);
  } else if (code === "W11-8") {
    c.fillRect(-25, -9, 32, 19);
    c.fill(new Path2D("M9 -12 H20 L26 -3 V10 H9 Z"));
    c.fillRect(-26, -17, 35, 4);
    for (const x of [-16, 17]) {
      c.beginPath();
      c.arc(x, 12, 6, 0, Math.PI * 2);
      c.fill();
    }
  } else if (code === "W2-2") {
    c.fillRect(-6, -35, 12, 70);
    c.fillRect(0, 0, 27, 10);
  } else if (label.includes("SNOW")) {
    ["SNOW TIRES", "OR CHAINS", "REQUIRED", "OCT 1   THRU", "MAY 31"].forEach((t, i) =>
      line(t, i * 16 - 32, 14),
    );
  } else {
    const text = label || (code === "W42-8" ? "HIDDEN DRIVE" : "CAUTION");
    const lines = code === "W42-8" ? ["HIDDEN", "DRIVE"] : text.match(/.{1,12}(?:\s|$)/g) ?? [text];
    lines.forEach((t, i) =>
      line(t.trim(), (i - (lines.length - 1) * 0.5) * 19, 18, diamond(code) ? 62 : 78),
    );
  }
  // Road spray accumulates along the lower lip. Apply before resetTransform
  // so gravity is vertical on diamond plates too.
  c.setTransform(2.55, 0, 0, 2.55, 128, 128);
  if (diamond(code)) c.rotate(Math.PI / 4);
  const radius = diamond(code) ? 71 : 50;
  const dust = c.createLinearGradient(0, -radius, 0, radius);
  dust.addColorStop(0, "rgba(255,249,230,.055)");
  dust.addColorStop(.6, "rgba(109,95,78,0)");
  dust.addColorStop(.92, "rgba(104,78,59,.06)");
  dust.addColorStop(1, "rgba(75,51,34,.23)");
  c.fillStyle = dust;
  c.fillRect(-72, -72, 144, 144);
  // Washer contact and a narrow runoff trail below each fastening. The
  // same fraction sets the bolt centres in the assembled metal batch.
  for (const direction of [-1, 1]) {
    c.save();
    c.translate(0, direction * 2 * radius * fixingOffset);
    // The canvas is square even on tall mile markers and wide plates.
    c.scale(25 / sign.w, 25 / sign.h);
    const stain = c.createLinearGradient(0, 0, 0, 13);
    stain.addColorStop(0, "rgba(85,52,28,.28)");
    stain.addColorStop(1, "rgba(85,52,28,0)");
    c.fillStyle = stain;
    c.fillRect(-1.7, 0, 3.4, 13);
    const contact = c.createRadialGradient(0, 0, 1.7, 0, 0, 4.9);
    contact.addColorStop(0, "rgba(32,21,14,.66)");
    contact.addColorStop(1, "rgba(32,21,14,0)");
    c.fillStyle = contact;
    c.fillRect(-5, -5, 10, 10);
    c.restore();
  }
  c.resetTransform();
  let seed = code.length + label.length * 83;
  const rand = () => ((seed = Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  for (let i = 0; i < 1200; i++) {
    c.fillStyle = i % 3 ? "rgba(78,49,34,.14)" : "rgba(255,249,220,.18)";
    c.fillRect(rand() * 256, rand() * 256, rand() * 2, rand() * 1.5);
  }
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 4;
  return reflectiveSheet({
    map,
    roughness: 0.58,
    metalness: 0,
    emissiveMap: map,
    emissive: new THREE.Color(0xfff6dc),
    emissiveIntensity: 0.075,
  });
}

// The steel web has inch-spaced mounting holes. A single strip repeats on
// all uprights, with enough bleed at the edges to filter at a distance.
function galvanizedWeb(steel: THREE.MeshStandardMaterial) {
  const canvas = document.createElement("canvas");
  canvas.width = 64;
  canvas.height = 32;
  const c = canvas.getContext("2d")!;
  const g = c.createLinearGradient(0, 0, 64, 0);
  g.addColorStop(0, "#ffffff");
  g.addColorStop(.15, "#96958b");
  g.addColorStop(.45, "#d0cfc8");
  g.addColorStop(.85, "#bdbdb9");
  g.addColorStop(1, "#ffffff");
  c.fillStyle = g;
  c.fillRect(0, 0, 64, 32);
  // Rolled rim and recessed web. Repeat a full inch of the plate so
  // neighbouring holes share exactly the same edge at every mip.
  const rim = c.createLinearGradient(0, 7, 0, 25);
  rim.addColorStop(0, "#646156");
  rim.addColorStop(1, "#f1efe4");
  c.fillStyle = rim;
  c.beginPath();
  c.arc(32, 16, 9, 0, Math.PI * 2);
  c.fill();
  c.fillStyle = "#24282a";
  c.beginPath();
  c.arc(32, 16, 7, 0, Math.PI * 2);
  c.fill();
  const web = steel.clone();
  web.map = new THREE.CanvasTexture(canvas);
  web.map.wrapT = THREE.RepeatWrapping;
  web.map.colorSpace = THREE.SRGBColorSpace;
  web.map.anisotropy = 4;
  return web;
}

// The front and back share the same radiused outline. Extrude just the
// rim so the reflective sheeting never fights a second coplanar front.
function blank(w: number, h: number) {
  const a = w / 2, b = h / 2, r = Math.min(w, h) * 0.055;
  const shape = new THREE.Shape();
  shape.moveTo(a - r, b);
  shape.lineTo(-a + r, b);
  shape.quadraticCurveTo(-a, b, -a, b - r);
  shape.lineTo(-a, -b + r);
  shape.quadraticCurveTo(-a, -b, -a + r, -b);
  shape.lineTo(a - r, -b);
  shape.quadraticCurveTo(a, -b, a, -b + r);
  shape.lineTo(a, b - r);
  shape.quadraticCurveTo(a, b, a - r, b);
  const face = new THREE.ShapeGeometry(shape, 3);
  const uv = face.getAttribute("uv");
  for (let i = 0; i < uv.count; i++) {
    uv.setXY(i, 0.5 + uv.getX(i) / w, 0.5 + uv.getY(i) / h);
  }
  const back = face.clone().rotateY(Math.PI).translate(0, 0, 0.021);
  const path = shape.getPoints(3);
  const rim = new THREE.PlaneGeometry(1, 1, path.length - 1);
  const pos = rim.getAttribute("position");
  path.forEach(({ x, y }, i) => {
    pos.setXYZ(i, x, y, 0.026);
    pos.setXYZ(i + path.length, x, y, 0.021);
  });
  rim.computeVertexNormals();
  return { face: face.translate(0, 0, 0.026), back, rim };
}

// Each plate has its own survey fix. Attach supplementary plates to the
// corresponding post, including when their recorded compass octants differ.
function signPost(panel: Sign, data: Sign[], chevrons: Sign[]) {
  // At 2:22 the parking arrow sits below the chevron on the same post.
  if (panel.code === "R7-31A") {
    return chevrons.find((c) => Math.hypot(c.x - panel.x, c.z - panel.z) < 2) ?? panel;
  }
  const parent = panel.code.startsWith("W13")
    ? /^W1-(?!8)/
    : panel.code.startsWith("W16")
      ? /^W11-2$/
      : panel.label.includes("SNOW")
        ? /^R2-/
        : panel.label.startsWith("NEXT")
          ? /^(W11-1|W7-1)$/
          : null;
  if (!parent) return panel;
  let best = panel,
    distance = 6;
  for (const sign of data) {
    if (!parent.test(sign.code)) continue;
    const gap = Math.hypot(sign.x - panel.x, sign.z - panel.z);
    if (gap < distance) {
      best = sign;
      distance = gap;
    }
  }
  return best;
}

// Corrections from driver-height approach views. Key by the original survey
// fix, never the array index. Move the whole post, including its collider.
type Site = [shift: number, distanceFromCentre: number, clearance?: number];
const sites: Record<string, Site> = {
  "411.79,2200.33": [-6, 5.5], // R7-31A at 18 m
  "402.81,2199.74": [0, 5.25], // PLACARD at 26 m
  "-31.8,1684.07": [1, 5.1], // W1-8 at 991 m
  "-34.29,1680.7": [6, 5.1], // W1-8 at 994 m
  "-7.81,1573.2": [0, 5.1], // D10-1 at 1105 m
  "-167.77,1525.87": [0, 4.52], // R7-31A at 1418 m
  "-188.2,1786.44": [0, 4.85], // W11-2 at 1725 m
  "-157.84,2091.32": [0, 4.52, 1.82], // W1-8 above the rail at 3:39
  "-190.5,1872.48": [0, 4.95], // W1-8 at 2479 m
  "-268.43,1916.2": [-7, 4.52], // W1-11R at 2569 m
  "-271.79,2028.2": [0, 4.76, 1.33], // W1-11R at 2697 m, inside the pine at 4:48
  "-561.87,2178.36": [0, 4.7], // W1-11R at 3224 m
  "-597.69,2242.47": [0, 6.3], // W1-8 at 3291 m
  "-613.67,2243.93": [0, 5.5], // W1-8 at 3300 m
  "-541.77,1943.06": [0, 5.3], // W11-2 at 3620 m
  "-508.67,1891.04": [0, 5.2, 1.22], // W1-11L at 3688 m
  "-480.64,1864.15": [0, 5.95, 1.98], // W1-8 above the rail at 6:40
  "-498.5,1840.82": [-11.8, 5.05, 2.38], // W1-8 at the edge of the turnout
  "-797.68,2127.59": [0, 5.2], // W11-2 at 4227 m
  "-1385.03,2511.59": [16, 5.1], // R7-1 at 4957 m
  "-1383.29,2524.78": [2, 6.25], // R7-1 at 4963 m
  "-1410.99,2545.69": [5, 5.7], // R7-1 at 4998 m
  "-1529.18,2604.75": [5, 4.52], // W1-3L at 5131 m
  "-1959.24,3186.42": [1.8, 6.3, 1.30], // W1-8 above the snow at 10:18
  "-1978.98,3186.26": [0, 6.55, 1.35], // W1-8 at 6124 m
  "-2222.09,3205.78": [6, 4.52], // W1-1L at 6466 m
  "-2302.83,3666.43": [0, 4.52], // R7-1 at 6996 m
  "-2338.33,3714.04": [2, 4.52], // R7-1 at 7059 m
  "-2482.06,3832.12": [4, 4.52], // W1-4AL at 7245 m
  "-2475.21,3886.15": [0, 4.52], // R7-1 at 7349 m
  "-2450.25,3874.9": [8, 4.52], // R7-1 at 7424 m
  "-2473.63,3904.79": [0, 4.52], // R7-1 at 7461 m
  "-2510.35,3991.5": [0, 4.52], // W1-4AL at 7556 m
  "-2636.4,4055.29": [-4, 4.6], // R7-1 at 7698 m
  "-2670.16,4063.66": [0, 4.52], // R7-1 at 7730 m
  "-2665,4083.05": [0, 5.6], // W7-1 at 7738 m
  "-2699.29,4085.75": [0, 5.25], // R7-1 at 7766 m
  "-2725.77,4106.18": [-7, 4.52], // R7-1 at 7799 m
  "-2747.61,4133.2": [0, 4.52], // R7-1 at 7833 m
  "-2812.03,4180.88": [0, 4.52], // R2-1-25 at 7916 m
  "-2842.02,4194.31": [0, 5.35], // R7-1 at 7949 m
  "-2889.96,4222.91": [0, 5.1], // R7-1 at 8004 m
  "-3435.81,4451.46": [0, 4.52], // R2-1-25 at 8609 m
  "-3449.91,4493.96": [2, 4.52], // W1-1R at 8653 m
  "-3471.03,4516.11": [6, 4.52], // W11-8 at 8683 m
  "-3506.82,4613.84": [2, 4.52], // W11-8 at 8787 m
  "-3559.76,4735.24": [5, 4.52], // W1-3R at 8919 m
  "-3592.43,4846.12": [-1, 4.52], // W1-8 at 9034 m
  "-3694.58,4913.46": [0, 5.7], // D10-1 at 9156 m
  "-3681.2,5005.36": [1, 4.52], // W1-3R at 9247 m
  "-3687.45,5051.89": [9, 4.52], // W42-8 at 9293 m
  "-3773.46,5305.69": [1, 4.52], // R2-1-25 at 9575 m
  "-3809.2,5489.7": [14, 4.52], // W1-5R at 9774 m
  "-3909.19,5586.84": [0, 4.52], // W1-11L at 9941 m
  "-3932.37,5665.05": [0, 4.52], // W1-5R at 10090 m
  "-3884.42,6240.24": [-7, 4.52], // D10-1 at 10775 m
  "-3931.24,6536.57": [0, 4.52], // R7 at 11076 m
  "-3859.8,6696.71": [0, 5.1], // R7 at 11255 m
  "-3873.9,6701.21": [0, 5.1], // R7 at 11259 m
  "-3856.52,6785.48": [0, 6.3], // PLACARD at 11344 m
  "-3868,6804.63": [0, 4.52], // W1-1L at 11363 m
  "-3873.55,6836.25": [0, 5.35], // R7 at 11396 m
  "-3864.29,6887.03": [0, 5.1], // W1-8 at 11445 m
  "-3781.75,7043.76": [0, 5.4], // R7-1TL at 11632 m
  "-3796.42,7147.02": [0, 5.1], // R7-1 at 11746 m
  "-3819.44,7207.99": [0, 5.1], // R7-31A at 11810 m
  "-3855.58,7262.37": [0, 5.1, 1.55], // W1-1R at 11874 m
};

function signAssemblies(data: Sign[]) {
  // Opposing arrows on the same bend have separate survey fixes. Attach
  // both to one post instead of dropping one or planting coincident posts.
  const chevrons: Sign[] = [];
  const pairs = new Map<Sign, Sign>();
  for (const panel of data) {
    if (panel.code !== "W1-8") continue;
    const other = chevrons.find(c => {
      if (pairs.has(c)) return false;
      const distance = Math.hypot(c.x - panel.x, c.z - panel.z);
      // The opposite bearings at 10:14 are surveyed 6.3 m apart.
      // Keep close, same-facing neighbours at 1:42 on separate posts.
      return distance < 2.6 || (distance < 6.5 && c.face !== panel.face);
    });
    if (other) pairs.set(other, panel);
    else chevrons.push(panel);
  }
  const posts = new Map<Sign, Sign[]>();
  for (const panel of data) {
    if (panel.code === "W1-8" && !chevrons.includes(panel)) continue;
    const parent = signPost(panel, data, chevrons);
    if (!posts.has(parent)) posts.set(parent, [parent]);
    if (panel !== parent) posts.get(parent)!.push(panel);
  }
  // At 3:41 the return arrow is immediately below the uphill one.
  for (const [post, other] of pairs) posts.get(post)!.splice(1, 0, other);
  return { posts, pairs };
}

// Visual estimates from the exposed post relative to the known plate height.
// The 4:48 hairpin has a shorter upright than the advisory at 5:47.
function signClearance(parent: Sign, lowest: Sign) {
  if (lowest.label.includes("SNOW")) return 1.22;
  if (parent.code === "W1-8") return lowest === parent ? 1.92 : lowest.code === "W1-8" ? 1.55 : 1.44;
  if (parent.code === "D10-1") return 1.32;
  if (lowest.code.startsWith("W13")) return 2;
  return parent.code.startsWith("W") ? 1.83 : 1.75;
}

export function* signLayout(world: World, data: Sign[]) {
  const crossing = world.sample(7364);
  // The uphill crossing warning visible at 12:27 is missing from the inventory.
  const { posts, pairs } = signAssemblies([...data, {
    x: crossing.x - crossing.dz * 4.8, z: crossing.z + crossing.dx * 4.8,
    code: "W11-2", face: null, w: 30, h: 30, label: "",
  }]);
  const ground = triangulatedHeight(world);
  for (const [parent, plates] of posts) {
    const { x, z, face, continuation } = parent;
    const near = world.nearest(x, z);
    if (!near) continue;
    const site = sites[`${x},${z}`];
    const s = near.s + (site?.[0] ?? 0);
    const p = world.sample(s);
    const side = Math.sign(near.lateral);
    const lateral = side * (site?.[1] ?? THREE.MathUtils.clamp(near.distance, 4.52, 7.6));
    const postX = continuation ? x : p.x - p.dz * lateral;
    const postZ = continuation ? z : p.z + p.dx * lateral;
    const base = ground(postX, postZ);
    const edge = continuation ? base : p.y + 3.42 * (side * roadBank(world, s) - .018);
    let bottom = Math.max(base, edge) + (site?.[2] ?? signClearance(parent, plates[plates.length - 1]));

    // Warnings and regulations face the lane on their side. Chevrons stand
    // on the outside of a curve, so match the surveyed bearing to the two
    // actual approach vectors. At 1:42 all three North faces serve the return.
    const chevron = parent.code === "W1-8";
    const reach = chevron ? 14 : 22;
    const before = world.sample(s - reach);
    const ahead = world.sample(s + reach);
    const turnLeft = ahead.dz * before.dx - before.dz * ahead.dx < 0;
    function approach(eye: typeof p, lane: number) {
      return Math.atan2(eye.x - eye.dz * lane - postX, eye.z + eye.dx * lane - postZ);
    }
    const forward = approach(before, 1.3);
    const reverse = approach(ahead, -1.3);
    const bearing = face === "North" ? Math.PI : face === "East" ? Math.PI / 2 :
      face === "West" ? -Math.PI / 2 : 0;
    // West is ambiguous on the 12:32 switchback. The three arrows
    // above the concrete barrier all point left for the return trip.
    const returning = (s > 7390 && s < 7415) ||
      (face && Math.cos(reverse - bearing) > Math.cos(forward - bearing));
    const pair = pairs.get(parent);
    // At 6:40 the near arrow is below the return arrow. At 19:14 both
    // parking signs before the Walker Ranch turn face the arriving driver.
    let direction = side;
    if (chevron) direction = (pair ? s > 3720 && s < 3730 : returning) ? -1 : 1;
    else if (parent.code === "D9-1" || (parkingSign(parent.code) && Math.abs(s - 11858) < 1))
      direction = 1;
    // On tight switchbacks the two approach vectors can be only 70° apart.
    // Open the pair symmetrically so the opposing arrow turns away from view.
    const separation = Math.atan2(Math.sin(reverse - forward), Math.cos(reverse - forward));
    const spread = pair ? Math.sign(separation) *
      Math.max(0, THREE.MathUtils.degToRad(124) - Math.abs(separation)) / 2 : 0;
    for (let i = plates.length - 1; i >= 0; i--) {
      const panel = plates[i];
      const w = panel.w * .0254, h = panel.h * .0254;
      const rotated = diamond(panel.code);
      const extent = rotated ? (w + h) * Math.SQRT1_2 : h;
      const center = bottom + extent / 2;
      const dir = panel === pair ? -direction : direction;
      const left = dir > 0 ? turnLeft : !turnLeft;
      const angle = continuation ? (face === "East" ? Math.PI * .575 : -Math.PI * .5)
        : dir > 0 ? forward - spread : reverse + spread;
      const placement = { parent, panel, s, dir, angle, left, lateral, postX, postZ, base, edge,
        w, h, center, extent, rotated };
      // At 6:42 the two arrows meet on a vertical fold. The inventory
      // records this fixture once. Both leaves share an upright.
      if (chevron && !pair && s > 3730 && s < 3740) {
        yield { ...placement, shift: w / 2 };
        yield { ...placement, panel: { ...panel }, dir: -dir, left: !left, angle: reverse, shift: -w / 2 };
      } else {
        yield { ...placement, shift: 0 };
      }
      bottom += extent + .0254;
    }
  }
}

export async function signs(world: World, signal: AbortSignal, request: AssetFetch = fetch): Promise<Layer> {
  trailheads(world);
  const data: Sign[] = await (await fetchData("signs.json", signal, request)).json();
  signal.throwIfAborted();
  const steel = new THREE.MeshStandardMaterial({
    color: 0xb3b4af,
    roughness: 0.82,
    roughnessMap: world.texture("rust", "arm"),
    normalMap: world.texture("rust", "normal"),
    normalScale: new THREE.Vector2(0.23, 0.23),
    metalness: 0.48,
  });
  const web = galvanizedWeb(steel);
  const real = roadsideRealism(world);
  if (real) { postSteel(world, steel, false); postSteel(world, web, true); }
  // In the browser every legend shares one array texture and one draw.
  // Headless checks inspect each legend's canvas, so they keep them apart.
  const packed = real && !!world.renderer;
  const sheets = packed ? new THREE.MeshBasicMaterial() : null;
  const legends: HTMLCanvasElement[] = [];
  const layerOf = new Map<string, number>();
  const paints = new Map<string, THREE.Material>();
  // Triangulate each stock panel size and the common bolt only once.
  const blanks = new Map<string, ReturnType<typeof blank>>();
  const bolt = new THREE.CylinderGeometry(.012, .016, .011, 6)
    .rotateX(Math.PI / 2).translate(0, 0, .031);
  // The cylinder's last group is its rear cap, embedded 0.5 mm inside
  // the plate. Trim the shared index before merging the two bolts per face.
  const indices = bolt.getIndex()!.array;
  bolt.setIndex(new THREE.BufferAttribute(indices.subarray(0, bolt.groups[2].start), 1));
  bolt.clearGroups();
  const mount = new THREE.Matrix4();
  const groups = new Map<THREE.Material, THREE.BufferGeometry[]>();
  let footing = 0;
  function batch(g: THREE.BufferGeometry, material: THREE.Material) {
    if (real && (material === steel || material === web)) tagRise(g, footing);
    if (!groups.has(material)) groups.set(material, []);
    groups.get(material)!.push(g);
  }
  // Sort by station before merging. A single steel batch spans the whole
  // course. Cameras and lights can now skip the off-screen ends of it.
  for (const site of [...signLayout(world, data)].sort((a,b) => a.s - b.s)) {
    const { parent, panel, angle, left, postX: u, postZ: v, base, w, h, center, rotated } = site;
    mount.makeRotationY(angle);
    footing = base;
    const boltY = (rotated ? Math.min(w, h) * Math.SQRT2 : h) * fixingOffset;
    const id = legendKey(panel, left);
    if (!paints.has(id)) {
      const paint = enamel(panel, left);
      layerOf.set(id, legends.push(paint.map!.image as HTMLCanvasElement) - 1);
      paints.set(id, real && !packed ? retroSheet(world, { map: paint.map, emissiveMap: paint.map, emissive: paint.emissive, emissiveIntensity: .075 }) : paint);
    }
    const size = [panel.w, panel.h, rotated].join(" ");
    if (!blanks.has(size)) {
      const plate = blank(w, h);
      if (rotated) for (const g of Object.values(plate)) g.rotateZ(Math.PI / 4);
      blanks.set(size, plate);
    }
    const plate = blanks.get(size)!;
    // Clear the return flanges of the steel post when the lower plate
    // faces oncoming traffic in the opposite lane.
    const gap = panel !== parent && panel.code === "W1-8" && !site.shift ? .018 : 0;
    const x = u + gap * Math.sin(angle) + site.shift * Math.cos(angle);
    const z = v + gap * Math.cos(angle) - site.shift * Math.sin(angle);
    mount.setPosition(x, center, z);
    for (const g of [plate.face, plate.back, plate.rim]) {
      const placed = new THREE.BufferGeometry().copy(g);
      if (real && g === plate.face) tagSheet(placed, layerOf.get(id)!, hash(u, center, v));
      placed.applyMatrix4(mount);
      batch(placed, g === plate.face ? sheets ?? paints.get(id)! : steel);
    }
    for (const offset of [-boltY, boltY]) {
      mount.setPosition(x, center + offset, z);
      batch(new THREE.BufferGeometry().copy(bolt).applyMatrix4(mount), steel);
      if (site.shift) {
        mount.setPosition((u + x) / 2, center + offset, (v + z) / 2);
        batch(new THREE.BoxGeometry(w / 2 + .03, .035, .03).applyMatrix4(mount), steel);
      }
    }
    if (panel !== parent) continue;
    // Folded steel upright, buried below the actual triangulated verge.
    const top = center + boltY + 0.04;
    const height = top - base + 0.35;
    world.collisions.post(u, base - 0.35, v, 0.032, height);
    rootOcclusion(world).post(u, v, .19);
    const post = (x: number, z: number, w: number, d: number) => {
      const geo = new THREE.BoxGeometry(w, height, d);
      if (!x) {
        const uv = geo.getAttribute("uv"), normal = geo.getAttribute("normal");
        for (let i = 0; i < uv.count; i++) {
          // The perforations only go through the broad faces.
          if (!normal.getZ(i)) uv.setX(i, .13 * uv.getX(i));
          uv.setY(i, uv.getY(i) * height / .0254);
        }
      }
      geo.translate(x, 0, z).rotateY(angle).translate(u, top - height / 2, v);
      batch(geo, x ? steel : web);
    };
    post(0, 0.017, 0.055, 0.008);
    for (const x of [-0.024, 0.024]) post(x, -0.004, 0.007, 0.036);
  }
  if (sheets && legends.length) {
    const final = retroSheet(world, { roughness: .4, emissive: new THREE.Color(0xfff6dc), emissiveIntensity: .075 }, sheetArray(legends));
    groups.set(final, groups.get(sheets)!);
    groups.delete(sheets);
  }
  for (const [material, list] of groups) {
    const part = new THREE.Mesh(mergeGeometries(list), material);
    // Four uprights per web block, one plate per legend block.
    trimRoadside(part, material === steel ? 192 : material === web ? 48 : packed ? 56 : 14);
    part.castShadow = part.receiveShadow = true;
    world.scene.add(part);
    list.forEach((g) => g.dispose());
  }
  return {};
}

// Entrance signs are absent from the county traffic-sign inventory.
// Dimensions and post arrangements are estimated from the driving footage.
function trailheads(world: World) {
  const paint = new THREE.MeshStandardMaterial({
    color: new THREE.Color(1.65, .85, .5),
    roughness: 0.89,
    map: world.texture("timber", "color"),
    normalMap: world.texture("timber", "normal"),
    normalScale: new THREE.Vector2(0.45, 0.45),
  });
  const ground = triangulatedHeight(world);
  for (const [s, offset, width, height] of [
    [270.5, -6.4, 2, 0.75],
    [11869.9, 6.5, 1.08, .70],
    [11953, 7.7, 1.20, .70],
  ]) {
    const walker = s > 11900;
    const approach = !walker && s > 10000;
    const p = world.sample(s);
    const x = walker ? -3834.46 : p.x - p.dz * offset,
      z = walker ? 7334.95 : p.z + p.dx * offset;
    const group = new THREE.Group();
    group.position.set(x, ground(x, z), z);
    const eye = world.sample(s - 14);
    group.rotation.y = walker ? Math.PI - .22 : Math.atan2(eye.x - x, eye.z - z);
    const bottom = walker ? .60 : approach ? 1.37 : 1.2;
    const center = bottom + height * 0.5;
    const uprights = walker || approach ? [0] : [-0.72, 0.72];
    for (const u of uprights) {
      const post = new THREE.Mesh(
        new THREE.BoxGeometry(walker ? .46 : approach ? .18 : 0.14, bottom + height + 0.48, 0.16),
        paint,
      );
      post.position.set(u, (bottom + height - 0.53) * 0.5, -0.13);
      const base = group.localToWorld(new THREE.Vector3(u, -.52, -.13));
      world.collisions.post(base.x, base.y, base.z, walker ? .21 : .09, bottom + height + .48, 0, "wood");
      rootOcclusion(world).post(base.x, base.z, walker ? .52 : .35);
      const uv = post.geometry.getAttribute("uv");
      for (let i = 0; i < uv.count; i++) {
        uv.setXY(i, .22 + uv.getX(i) * (walker ? .55 : .16), uv.getY(i) * 1.7);
      }
      group.add(post);
    }
    const canvas = document.createElement("canvas");
    canvas.width = 768;
    canvas.height = Math.round((768 * height) / width);
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = walker ? "#4d2f23" : "#483026";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.strokeStyle = "#bcad8b";
    ctx.lineWidth = 4;
    if (!walker) ctx.strokeRect(10, 10, canvas.width - 20, canvas.height - 20);
    ctx.fillStyle = "#f4ebd1";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    if (walker) {
      ctx.font = "italic 75px Georgia,serif";
      ctx.fillText("Walker Ranch", 384, 107);
      ctx.fillText("Loop", 384, 216);
      ctx.font = "bold 33px Arial,sans-serif";
      ctx.fillText("T R A I L H E A D", 384, 313);
      ctx.font = "25px Arial,sans-serif";
      ctx.fillText("Boulder County Parks and Open Space", 409, 408);
      ctx.fillStyle = "#679450";
      ctx.beginPath();
      ctx.arc(95, 406, 31, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = "#f4ebd1";
      ctx.fill(new Path2D("M71 413 L89 390 L99 403 L107 395 L119 413 L107 404 L98 411 L89 400 Z"));
    } else if (approach) {
      ctx.font = "bold 78px Arial,sans-serif";
      ctx.fillText("WALKER RANCH", 384, 100, 670);
      ctx.fillText("LOOP TRAILHEAD", 384, 195, 684);
      ctx.fillText("& PARKING LOT", 384, 290, 670);
      ctx.fill(new Path2D("M234 398 L328 351 V378 H534 V418 H328 V445 Z"));
    } else {
      ctx.font = "bold 72px Arial,sans-serif";
      ctx.fillText("Gregory Canyon", 384, canvas.height / 2);
    }
    const runoff = ctx.createLinearGradient(0, 0, 0, canvas.height);
    runoff.addColorStop(0, "rgba(255,234,204,.08)");
    runoff.addColorStop(.65, "rgba(114,71,34,.03)");
    runoff.addColorStop(1, "rgba(36,23,14,.28)");
    ctx.fillStyle = runoff;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    for (const u of walker ? [-.15, .15] : uprights) {
      for (const v of [25, canvas.height - 25]) {
        const x = canvas.width * (.5 + u / width);
        ctx.fillStyle = "#241a12";
        ctx.beginPath();
        ctx.arc(x, v, 5, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "#98836c";
        ctx.beginPath();
        ctx.arc(x - .7, v - 1, 3.6, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    const map = new THREE.CanvasTexture(canvas);
    map.colorSpace = THREE.SRGBColorSpace;
    map.anisotropy = 4;
    const face = new THREE.MeshStandardMaterial({
      map,
      roughness: 0.83,
      roughnessMap: world.texture("timber", "arm"),
      normalMap: world.texture("timber", "normal"),
      normalScale: new THREE.Vector2(.27, .27),
    });
    const panel = new THREE.Mesh(new THREE.BoxGeometry(width, height, 0.11), [
      paint,
      paint,
      paint,
      paint,
      face,
      paint,
    ]);
    panel.position.y = center;
    group.add(panel);
    for (const part of group.children) part.receiveShadow = part.castShadow = true;
    if (roadsideRealism(world)) consolidate(world, group, paint);
    world.scene.add(group);
  }
  visitorRules(world, ground(-3827.75,7334.81));
}

// The separate visitor rules plaque stands just to the right of the
// distribution pole in the final camera view. The type is reconstructed.
function visitorRules(world: World, base: number) {
  const group = new THREE.Group();
  group.name = "Walker Ranch visitor rules";
  group.position.set(-3827.75,base,7334.81);
  group.rotation.y = Math.PI+.36;
  const metal = new THREE.MeshStandardMaterial({
    color:0x777b73,roughness:.62,metalness:.3,
    normalMap:world.texture("rust","normal"),normalScale:new THREE.Vector2(.18,.18),
  });
  const post = new THREE.Mesh(new THREE.BoxGeometry(.283,2.12,.176),new THREE.MeshStandardMaterial({color:0x946e63,map:world.texture("timber","color"),roughness:.85}));
  post.position.set(0,.728,-.069);
  const foot = group.localToWorld(new THREE.Vector3(0,-.332,-.069));
  world.collisions.post(foot.x,foot.y,foot.z,.14,2.12,0,"wood");
  rootOcclusion(world).post(foot.x, foot.z, .42);
  group.add(post);
  const canvas=document.createElement("canvas");
  canvas.width=384;
  canvas.height=576;
  const ctx=canvas.getContext("2d")!;
  ctx.fillStyle="#eee9d7";
  ctx.fillRect(0,0,384,576);
  ctx.strokeStyle=ctx.fillStyle="#a33225";
  ctx.lineWidth=5;
  ctx.beginPath();
  ctx.roundRect(12,12,360,552,14);
  ctx.stroke();
  ctx.textAlign="center";
  ctx.textBaseline="middle";
  ctx.font="bold 41px Arial,sans-serif";
  for (const [i,lines] of [
    ["AREA CLOSED","AT SUNSET","OPENS AT SUNRISE"],
    ["PARKING IN","DESIGNATED","SPACES ONLY"],
    ["DOGS MUST BE","ON LEASH"],
  ].entries()) {
    if (i) ctx.fillRect(24,8+i*187,336,4);
    lines.forEach((text,j)=>ctx.fillText(text,192,65+i*187+j*46,320));
  }
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy=4;
  const enamel = new THREE.MeshStandardMaterial({map,roughness:.65});
  const plate = blank(.79,1.16);
  for (const part of [plate.face,plate.rim,plate.back]) {
    const panel = new THREE.Mesh(part,part===plate.face?enamel:metal);
    panel.position.y=1.42;
    group.add(panel);
  }
  for (const h of [.911,1.932]) {
    const bolt = new THREE.Mesh(new THREE.CylinderGeometry(.009,.014,.008,6),metal);
    bolt.rotateX(Math.PI*.5);
    bolt.position.set(0,h,.029);
    group.add(bolt);
  }
  for (const part of group.children) part.castShadow = part.receiveShadow = true;
  if (roadsideRealism(world)) consolidate(world, group);
  world.scene.add(group);
}
