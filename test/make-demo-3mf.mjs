// Writes public/demos/printed-parts.3mf: the 3D printing demo, a Bambu-like project on a 256 mm bed (its corner a
// no-go zone), two filaments, and a few printed parts: spacers (round, with a hole), cable clips (an L in profile, as
// an extruded outline) and a name plate. Run: node test/make-demo-3mf.mjs
import { writeFileSync } from "node:fs";
import { strToU8, zipSync } from "fflate";

/** A prism: an outline (counter-clockwise) and optional holes, extruded to z. */
function prism(id, name, outline, holes, z) {
  const loops = [outline, ...holes];
  const v = [], t = [];
  const base = [];
  for (const loop of loops) { base.push(v.length); for (const [x, y] of loop) v.push([x, y, 0]); for (const [x, y] of loop) v.push([x, y, z]); }
  // sides
  loops.forEach((loop, k) => {
    const n = loop.length, b = base[k], flip = k > 0;
    for (let i = 0; i < n; i++) {
      const a = b + i, c = b + ((i + 1) % n), A = a + n, C = c + n;
      if (!flip) { t.push([a, c, C], [a, C, A]); } else { t.push([a, C, c], [a, A, C]); }
    }
  });
  // caps: a ring between the outline and its one hole (same count), else a fan
  const n = outline.length;
  if (holes.length === 1 && holes[0].length === n) {
    const o = base[0], h = base[1];
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      t.push([o + i, h + j, o + j], [o + i, h + i, h + j]);
      t.push([o + n + i, o + n + j, h + n + j], [o + n + i, h + n + j, h + n + i]);
    }
  } else {
    for (let i = 1; i < n - 1; i++) { t.push([0, i + 1, i]); t.push([n, n + i, n + i + 1]); }
  }
  return `<object id="${id}" name="${name}" type="model"><mesh><vertices>${v.map(([x, y, zz]) => `<vertex x="${x.toFixed(4)}" y="${y.toFixed(4)}" z="${zz}"/>`).join("")}</vertices>` +
    `<triangles>${t.map(([a, b, c]) => `<triangle v1="${a}" v2="${b}" v3="${c}"/>`).join("")}</triangles></mesh></object>`;
}
const circle = (r, n = 32, cw = false) => Array.from({ length: n }, (_, i) => { const a = ((cw ? -1 : 1) * 2 * Math.PI * i) / n; return [r + r * Math.cos(a), r + r * Math.sin(a)]; });
const ringHole = (r, R, n = 32) => circle(r, n, true).map(([x, y]) => [x + R - r, y + R - r]);

const objects = [
  { name: "Spacer", mesh: (id) => prism(id, "Spacer", circle(10), [ringHole(4, 10)], 12), ext: 1, count: 4 },
  { name: "Cable clip", mesh: (id) => prism(id, "Cable clip", [[0, 0], [40, 0], [40, 6], [6, 6], [6, 22], [0, 22]], [], 15), ext: 2, count: 3 },
  { name: "Name plate", mesh: (id) => prism(id, "Name plate", [[0, 0], [120, 0], [120, 35], [0, 35]], [], 3), ext: 1, count: 1 },
];
let id = 1;
const items = [], resources = [], config = [];
let x = 30;
for (const o of objects) for (let k = 0; k < o.count; k++, id++) {
  resources.push(o.mesh(id));
  items.push(`<item objectid="${id}" transform="1 0 0 0 1 0 0 0 1 ${x} ${40 + 30 * k} 0"/>`);
  config.push(`<object id="${id}"><metadata key="name" value="${o.name}"/><metadata key="extruder" value="${o.ext}"/></object>`);
  if (k === o.count - 1) x += 70;
}
const model = `<?xml version="1.0"?><model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources>${resources.join("")}</resources><build>${items.join("")}</build></model>`;
const plate = `<plate><metadata key="plater_id" value="1"/><metadata key="plater_name" value="demo"/>` +
  Array.from({ length: id - 1 }, (_, i) => `<model_instance><metadata key="object_id" value="${i + 1}"/><metadata key="instance_id" value="0"/><metadata key="identify_id" value="${100 + i}"/></model_instance>`).join("") + `</plate>`;
const settings = {
  printable_area: ["0x0", "256x0", "256x256", "0x256"], bed_exclude_area: ["0x0", "18x0", "18x28", "0x28"],
  filament_colour: ["#E01B24", "#241F31"], filament_type: ["PLA", "PETG"], filament_settings_id: ["Generic PLA Red", "Generic PETG Black"],
};
const zip = zipSync({
  "3D/3dmodel.model": strToU8(model),
  "Metadata/model_settings.config": strToU8(`<?xml version="1.0"?><config>${config.join("")}${plate}</config>`),
  "Metadata/project_settings.config": strToU8(JSON.stringify(settings)),
  "_rels/.rels": strToU8(`<Relationships><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>`),
});
writeFileSync(new URL("../public/demos/printed-parts.3mf", import.meta.url), zip);
console.log("public/demos/printed-parts.3mf", zip.length, "bytes");
