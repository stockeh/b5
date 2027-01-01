// Boulder County road sign inventory. Retain physical fields only.
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
const dir = "build/flagstaff";
mkdirSync(dir, { recursive: true });
const file = dir + "/signs.json";
if (!existsSync(file)) {
  const url = new URL(
    "https://amsagsprod1-bouldercounty.msappproxy.net/server/rest/services/PW/publicTransportation_Signs/FeatureServer/0/query",
  );
  url.search = new URLSearchParams({
    where: "UPPER(STREET_NAME) LIKE '%FLAGSTAFF%'",
    outFields: "*",
    outSR: "32613",
    f: "json",
  });
  const response = await fetch(url);
  if (!response.ok) throw new Error(response.statusText);
  writeFileSync(file, await response.text());
}
const { features } = JSON.parse(readFileSync(file));
const points = JSON.parse(readFileSync("public/flagstaff/route.json"));
const panels = [];
for (const { geometry, attributes } of features) {
  const { MUTCD: code, SIGN_DIMENSIONS, BEARING: face, CAPTION: label } = attributes;
  const x = +(geometry.x - 475000).toFixed(2),
    z = +(4430000 - geometry.y).toFixed(2);
  // At the entrance the main carriageway continues west. Include both
  // pedestrian assemblies there even after the camera has turned away.
  const continuation = x < -3864 && x > -3873 && z > 7298 && z < 7316;
  const phone = code === "D9-1" && x > -3843 && x < -3840 && z > 7312 && z < 7315;
  if (!continuation && !points.some(([u, , v]) => (u - x) ** 2 + (v - z) ** 2 < 150)) continue;
  if (!phone && !/^(W|R[278]|D10|PLACARD)/.test(code)) continue;
  const [w, h] = (SIGN_DIMENSIONS || "24 X 24").split(/ *X */).map(Number);
  panels.push({ x, z, code, face, w: w || 12, h: h || 18, label, ...(continuation ? {continuation} : {}) });
}
writeFileSync("public/flagstaff/signs.json", JSON.stringify(panels) + "\n");
