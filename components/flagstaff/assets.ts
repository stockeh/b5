// Share the server's resource hints and the viewer's device selection.
// Both versions of a scan must never be requested for one viewport.
export const compact = "(pointer: coarse) and (max-width: 1100px)";
export const fullSize = "not all and " + compact;

const materials = ["asphalt", "gravel", "rock", "ground", "bark", "rust", "timber"];
const maps = materials.flatMap((name) => ["color", "arm", "normal"].map((map) => name + "-" + map));
maps.push("straw-color", "litter-color", "litter-normal", "snow-detail");
export const surfaces = maps.map((file) => ({
  file,
  repeat: true,
  full: "/flagstaff/materials/" + file + ".webp",
  small: /^(asphalt|ground|rock|snow)-/.test(file)
    ? "/flagstaff/materials/mobile/" + file + ".webp"
    : null,
}));

export const photographs = [
  ...(["near", "west", "regional"] as const).map((file) => ({
    file,
    repeat: false,
    full: "/flagstaff/terrain-" + file + (file === "regional" ? ".webp" : ".jpg"),
    small: "/flagstaff/terrain-" + file + "-mobile.webp",
  })),
  { file: "bough" as const, repeat: false, full: "/flagstaff/forest/bough-atlas.webp", small: null },
];

// Rails and pavement are built after the landscape. Their normal and ARM
// maps can arrive last. Start the large 4K asphalt colour decode early.
export const roadScans = surfaces.filter(({ file }) => /^(asphalt|gravel)-(normal|arm)$/.test(file));
export const landscapeScans = [...photographs, ...surfaces.filter(scan => !roadScans.includes(scan))];
