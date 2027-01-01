// Local, licensed inputs only. Read individual channels from the verified
// Fab archives in memory. No extracted source map goes in the public tree.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { hash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";

const sharp = createRequire(import.meta.resolve("next"))("sharp");
const folder = "build/flagstaff/megascans/";
const scans = {
  pine_bark: "pine_bark_tfdmafdu_2k.zip",
  grass_ground: "forest_floor_vl4led3lw_2k.zip",
  grass: "grass_omimg2_4k.zip",
  dry_grass: "dry_grass_odfaecrh2_4k.zip",
  thatch: "grass_dried_olrhw0_2k.zip",
  needles: "pine_needles_rfwdsga2_2k.zip",
  debris: "pine_debris_sl2qdhh_2k.zip",
  juniper: "juniper_qieux2_2k.zip",
  bearberry: "bearberry_branch_shnmfiki2_2k.zip",
  leaves: "bearberry_shnjce3i2_2k.zip",
  gravel_ground_01: "gravel_dirt_road_ukgjeadew_2k.zip",
  tiger_rock: "granite_rock_face_vissbgb_2k.zip",
  rust_coarse_01: "old_galvanized_metal_sbikorp0_2k.zip",
  split: "asphalt_crack_rmopqjp2_2k.zip",
  fork: "asphalt_crack_rmopu2p2_2k.zip",
};
// Means of the checksummed sources, in 8-bit code values. Keep the
// low-frequency tint of the existing material beneath the scan.
//                      RGB          AO   height  roughness  normal XY
const calibration = {
  pine_bark:       [90, 77, 69,      173,   120,      217,    129, 128],
  grass_ground:    [97, 84, 64,      152,   104,      206,    131, 131],
  gravel_ground_01:[120, 109, 99,    167,   161,      197,    129, 128],
  tiger_rock:      [97, 84, 69,      238,   146,      215,    129, 129],
  rust_coarse_01:  [77, 68, 54,      222,   122,      191,    127, 128],
};
const clamp = n => Math.min(1, Math.max(0, n));
const byte = n => Math.min(255, Math.max(0, Math.round(n)));

export function checkSources(checksums, required) {
  const files = Object.values(scans);
  if (!required && files.every(file => !existsSync(folder + file))) {
    console.warn("No local Fab archives. Building the Poly Haven edition (see materials.md).");
    return false;
  }
  for (const file of files) {
    assert(existsSync(folder + file), "Missing licensed input " + folder + file + " (see materials.md)");
    assert.equal(hash("sha256", readFileSync(folder + file)), checksums[file], file);
  }
  return true;
}

export async function channel(id, name, size) {
  const jpeg = execFileSync("unzip", ["-p", folder + scans[id], "*_" + name + ".jpg"],
    { maxBuffer: 24 * 1024 * 1024 });
  const input = sharp(jpeg).resize({ height: size, fastShrinkOnLoad: false });
  if (name !== "BaseColor" && name !== "Normal") input.extractChannel(0);
  const { data, info } = await input.raw().toBuffer({ resolveWithObject: true });
  // The bark scan is one metre across and two high. Repeat horizontally
  // before compositing with the two-metre square, keeping the ridges narrow.
  if (info.width === size) return data;
  assert.equal(info.width * 2, size);
  const result = Buffer.alloc(data.length * 2);
  const stride = info.width * info.channels;
  for (let i = 0; i < data.length; i += stride) {
    data.copy(result, 2*i, i, i+stride);
    data.copy(result, 2*i+stride, i, i+stride);
  }
  return result;
}

// Two oblique fracture masks share the spare channel of the gravel
// texture. Opaque means no fracture, including on the CC0-only version.
// Keep a minimum alpha for reliable unpremultiplication in mobile decoders.
async function fractures(size) {
  const half = size / 2;
  const alpha = Buffer.alloc(size * size, 255);
  for (const [index, id] of ["split", "fork"].entries()) {
    const mask = await channel(id, "Opacity", half);
    const h = await channel(id, "Displacement", half);
    const ao = await channel(id, "AO", half);
    for (let y = 0; y < half; y++) {
      for (let x = 0; x < half; x++) {
        const i = y * half + x;
        const taper = clamp((Math.min(x, y, half-1-x, half-1-y) / half - .035) * 9);
        const depression = clamp((178 - h[i]) / 112 + (224 - ao[i]) / 150);
        const coverage = mask[i] * taper * (.15 + .55 * depression);
        alpha[(y + half/2) * size + x + index*half] = byte(255 - coverage);
      }
    }
  }
  return alpha;
}

// Fall from the pines breaks up five of the eight broadleaf drifts.
// Cut the sprays from the opacity scan at their photographed scale.
// A narrow fade keeps each needle inside its cell through mip filtering.
export async function pineLitter(rgba, normals) {
  const size = 384;
  async function scan(name) {
    const [colour, mask, normal] = await Promise.all(["BaseColor", "Opacity", "Normal"]
      .map(map => channel(name, map, size)));
    return { colour, mask, normal };
  }
  const twigs = await scan("needles"), cones = await scan("debris");
  // Each record selects one broken shoot and the centre of its cutout.
  // The first two also hold a dense patch of cone scales and dry needles.
  for (const [slot, left, top, right, bottom, cx, cy] of [
    [1, 0, 207, 186, 382, 108, 152], [6, 177, 0, 266, 234, 170, 127],
    [0, 18, 0, 173, 203, 147, 121], [3, 265, 0, 382, 256, 116, 126],
    [4, 188, 260, 376, 375, 136, 118],
  ]) {
    const pile = slot === 1 || slot === 6;
    const flip = slot === 6 ? -1 : 1;
    for (let y = 0; y < 256; y++) for (let x = 0; x < 256; x++) {
      const p = ((slot >> 2)*256 + y)*1024 + (slot % 4)*256 + x;
      const edge = clamp((Math.min(x,y,255-x,255-y) - 6)/12);
      const radial = Math.hypot(x - 128, y - 128);
      rgba[4*p+3] = byte(rgba[4*p+3] * clamp((pile ? 89 : 148) / 60 - radial/60));
      function lay({ colour, mask, normal }, u, v, sign, light) {
        const q = u + size*v;
        const weight = edge * clamp((mask[q]-4)/195);
        if (!weight) return;
        const alpha = rgba[4*p+3]/255;
        const coverage = alpha + (1-alpha)*weight;
        const portion = weight / coverage;
        for (let c = 0; c < 3; c++) {
          const j = 4*p+c, k = 3*p+c, n = normal[3*q+c];
          rgba[j] = byte(rgba[j]*(1-portion) + colour[3*q+c]*portion*light);
          normals[k] = byte(normals[k]*(1-portion) + (c < 2 && sign < 0 ? 255-n : n)*portion);
        }
        rgba[4*p+3] = byte(255 * coverage);
      }
      if (pile) lay(cones, 187 + flip*(x-128), 187 + flip*(y-128), flip, .88);
      const u = x-cx + ((left+right)>>1), v = y-cy + ((top+bottom)>>1);
      if (u >= left && u < right && v >= top && v < bottom) lay(twigs, u, v, 1, .93);
    }
  }
}

// Use the lower row's second and fourth cells for the small evergreen
// mounds. All six stems point down to their base, even the leafless one.
// The coordinates are measured on a 512 px proof of each source.
export async function evergreenSprays(rgba, normals, licensed) {
  const clips = [
    ["leaves",  31, 86, 177, 298, 384, 256, 128, 256],
    ["leaves", 239, 47, 186, 352, 256, 256, 128, 256],
    ["juniper", 124, 12, 126, 146, 768, 256, 128, 128],
    ["juniper", 119, 170, 131, 112, 896, 256, 128, 128],
    ["juniper", 342, 305, 151, 199, 768, 384, 128, 128],
    ["bearberry", 181, 38, 163, 236, 896, 384, 128, 128],
  ];
  let previous, channels;
  for (const [id,left,top,w,h,x,y,width,height] of clips) {
    if (licensed && id !== previous) {
      channels = await Promise.all(["BaseColor", "Normal", "Opacity"].map(map => channel(id,map,1024)));
      previous = id;
    }
    const pad = 4, innerWidth = width-2*pad, innerHeight = height-2*pad;
    const maps = licensed ? await Promise.all(channels.map((src, i) => {
      const map = sharp(src, { raw: { width: 1024, height: 1024, channels: i === 2 ? 1 : 3 } })
        .extract({ left: 2*left, top: 2*top, width: 2*w, height: 2*h })
        .resize(innerWidth, innerHeight, { fit: "fill" });
      if (i === 2) map.extractChannel(0);
      return map.raw().toBuffer();
    })) : null;
    for (let j = 0; j < height; j++) for (let i = 0; i < width; i++) {
      const a = (y+j)*1024 + x+i;
      const u = i-pad, v = j-pad;
      const inside = u >= 0 && v >= 0 && u < innerWidth && v < innerHeight;
      const b = Math.max(0,Math.min(innerHeight-1,v))*innerWidth + Math.max(0,Math.min(innerWidth-1,u));
      if (maps) {
        const [colour, normal, mask] = maps;
        // Keep winter foliage in the same muted range as the pine stand.
        const woody = id === "bearberry";
        const broad = id === "leaves";
        rgba[4*a] = byte(colour[b*3]*(woody ? 1.35 : broad ? .98 : 1.03));
        rgba[4*a+1] = byte(colour[b*3+1]*(broad ? .94 : .99));
        rgba[4*a+2] = byte(colour[b*3+2]*(broad ? 1.35 : 1.14));
        rgba[4*a+3] = inside ? byte(mask[b] * (woody ? 1.32 : 1.10)) : 0;
        normal.copy(normals, 3*a, 3*b, 3*b+3);
      } else {
        // Keep the same UV contract for the standalone CC0 bake. Cut
        // a simple pinnate profile from the original winter leaf pixels.
        const t = v / innerHeight;
        const dx = u / innerWidth - .5 - .035*Math.sin(t*8 + x*.09);
        const r = Math.abs(dx);
        const phase = (id === "leaves" ? 33 : 62)*t - 10*r + (dx > 0 ? 1.1 : 0) + y*.08;
        const leaflet = Math.sin(phase) > -.37 && r < .42*Math.sin(Math.PI*t);
        const stem = r < .018;
        const visible = inside && (stem || (id !== "bearberry" && leaflet));
        rgba[4*a+3] = visible ? 255 : 0;
        rgba[4*a] = byte(.75 * rgba[4*a]);
        // The ground scan's crevices do not follow these artificial
        // leaves. Curl the blades across their width and round the stem.
        const nx = visible ? (stem ? dx*26 : Math.sign(dx)*(.18+.15*Math.cos(phase))) : 0;
        const ny = visible && !stem ? .28*Math.cos(phase) : 0;
        normals[3*a] = byte(127.5*(1+nx));
        normals[3*a+1] = byte(127.5*(1+ny));
        normals[3*a+2] = byte(127.5*(1+Math.sqrt(1-nx*nx-ny*ny)));
      }
    }
  }
}

// The 0.87 m photograph represents two small beds across the 2.51 m
// soil tile. Pack the laid stems in the same projection as their relief.
// Keep the wider clumps of withered grass in alpha for the snowy pasture.
async function thatch(base, directions, packed, width, size) {
  const colour = await channel("thatch", "BaseColor", width / 2);
  const slope = await channel("thatch", "Normal", size / 2);
  const ao = await channel("thatch", "AO", size / 2);
  const ratio = width / size;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      const row = y % (size / 2), col = x % (size / 2);
      const q = row * (size / 2) + col;
      // Skip the darkest holes in the underlying soil. Break up identical
      // stalks across adjacent beds with the existing sod height field.
      const tuft = clamp(.48 + (packed[3*i+2] - 128) / 89 + (directions[4*i+3] - 141) / 115);
      const layer = .16 + .59 * tuft;
      const shade = ao[q] - 222;
      let light = 0;
      for (let dy = 0; dy < ratio; dy++) {
        const r = (y * ratio + dy) * width + x * ratio;
        const t = (row * ratio + dy) * (width / 2) + col * ratio;
        for (let dx = 0; dx < ratio; dx++) {
          const b = 3 * (r + dx), a = 3 * (t + dx);
          const red = colour[a] - 122, green = colour[a+1] - 98, blue = colour[a+2] - 69;
          const luminance = .3*red + .59*green + .11*blue;
          light += luminance;
          // Extend the warm stalk through the surface colour without
          // transferring the dense thatch's orange cast to the road bank.
          const grain = .71 * luminance + .09 * shade;
          base[b] = byte(base[b] + layer * (grain + .18*red));
          base[b+1] = byte(base[b+1] + layer * (grain + .18*green));
          base[b+2] = byte(base[b+2] + layer * (.81*grain + .18*blue));
        }
      }
      const k = 4*i, j = 3*q;
      const a = (1 - .39*layer) / Math.max(20, directions[k+2]-127.5);
      const b = layer / Math.max(40, slope[j+2]-127.5);
      const u = (directions[k]-127.5)*a + (slope[j]-127)*b;
      const v = (directions[k+1]-127.5)*a + (slope[j+1]-127)*b;
      const scale = 127.5 / Math.sqrt(1 + u*u + v*v);
      directions[k] = byte(127.5 + u*scale);
      directions[k+1] = byte(127.5 + v*scale);
      directions[k+2] = byte(127.5 + scale);
      directions[k+3] = byte(141 + .82*(directions[k+3]-141) + .34*light/(ratio*ratio) + .075*shade);
    }
  }
}

// Use a single height-aware selection for the paired maps. A worn shoulder
// exposes individual larger stones, old bark splits below the plate and
// winter duff catches on high twigs. Keep the existing colour calibration
// by adding deviations from the mean of each source instead of its tint.
export async function weather(id, color, normal, arm, width, size) {
  if (!(id in calibration)) return { color, normal, arm };
  const bark = id === "pine_bark", soil = id === "grass_ground";
  const granite = id === "tiger_rock", steel = id === "rust_coarse_01";
  const base = await color.raw().toBuffer();
  const directions = await normal.raw().toBuffer();
  const packed = await arm.raw().toBuffer();
  const pigment = await channel(id, "BaseColor", width);
  const slope = await channel(id, "Normal", size);
  const height = await channel(id, "Displacement", size);
  const ao = await channel(id, "AO", size);
  const rough = soil ? null : await channel(id, "Roughness", size);
  const [red, green, blue, occlusion, level, finish, nx, ny] = calibration[id];
  const stride = soil ? 4 : 3;
  const ratio = width / size;
  let heightSum = 0;
  for (let i = 0; i < height.length; i++) {
    const j = 3*i, k = stride*i;
    const d = height[i] - level, cavity = ao[i] - occlusion;
    const recess = 128 - packed[j+2];
    // Keep the long bedding planes on the outcrops. Expose the second
    // scan at chipped edges and leave small raised flecks of zinc in
    // the weathered steel where the coating is still intact.
    let weight;
    if (granite) weight = .19 + .52*clamp(.17 + Math.abs(d)/80 - cavity/65 + recess/224);
    else if (steel) weight = .18 + .34*clamp(.36 + d/110 + cavity/86 - recess/42);
    else if (bark) weight = .22 + .54*clamp(.38 - d/120 - cavity/225);
    else if (soil) weight = .08 + .55*clamp(.25 + d/82 + recess/90);
    else weight = .25 + .56*clamp(.42 + d/64 + recess/135);
    const colorWeight = weight * (soil ? .78 : granite ? .86 : 1);
    for (let y = 0; y < ratio; y++) {
      const row = (Math.floor(i / size) * ratio + y) * width;
      for (let x = 0; x < ratio; x++) {
        const p = 3 * (row + (i % size)*ratio + x);
        const shading = .10*cavity + .11*d;
        base[p] = byte(base[p] + colorWeight*(pigment[p]-red+shading));
        base[p+1] = byte(base[p+1] + colorWeight*(pigment[p+1]-green+shading));
        base[p+2] = byte(base[p+2] + colorWeight*(pigment[p+2]-blue+shading));
      }
    }
    // These sets and the base scans use positive-Y tangent normals.
    // Blend slopes and renormalize. Preserve Walker's grass in alpha.
    const a = (1 - .52*weight) / Math.max(20, directions[k+2]-127.5);
    const b = weight / Math.max(48, slope[j+2]-127.5);
    const u = (directions[k]-127.5)*a + (slope[j]-nx)*b;
    const v = (directions[k+1]-127.5)*a + (slope[j+1]-ny)*b;
    const scale = 127.5/Math.sqrt(1 + u*u + v*v);
    directions[k] = byte(127.5 + u*scale);
    directions[k+1] = byte(127.5 + v*scale);
    directions[k+2] = byte(127.5 + scale);
    // Ground ARM also positions the roots on displaced triangles. Leave
    // that entire map byte-for-byte intact so stones and roots stay put.
    if (!soil) {
      packed[j] = byte(packed[j] + .66*weight*cavity);
      packed[j+1] = byte(packed[j+1] + weight*(rough[i] - finish));
      packed[j+2] = byte(packed[j+2] + (steel ? .34 : .74)*weight*d);
      heightSum += packed[j+2];
    }
  }
  if (soil) {
    await thatch(base, directions, packed, width, size);
  } else {
    const offset = Math.round(127.5 - heightSum / height.length);
    for (let j = 2; j < packed.length; j += 3) packed[j] = byte(packed[j] + offset);
  }
  const raw = (pixels, n, channels = 3) => sharp(pixels, { raw: { width: n, height: n, channels } });
  const surface = raw(packed, size);
  if (id === "gravel_ground_01") {
    surface.joinChannel(await fractures(size), { raw: { width: size, height: size, channels: 1 } });
  }
  return { color: raw(base, width), normal: raw(directions, size, stride), arm: surface };
}
