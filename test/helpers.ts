import { zipSync, strToU8 } from "fflate";
// Small DXF writers for the tests: a drawing from entities given as [code, value] lists.
export type Ent = [number, string | number][];

export function dxf(entities: Ent[], { insunits, blocks = [] }: { insunits?: number; blocks?: { name: string; base?: [number, number]; entities: Ent[] }[] } = {}): string {
  const out: (string | number)[] = [];
  const put = (list: Ent) => { for (const [c, v] of list) out.push(c, v); };
  if (insunits !== undefined) put([[0, "SECTION"], [2, "HEADER"], [9, "$INSUNITS"], [70, insunits], [0, "ENDSEC"]]);
  put([[0, "SECTION"], [2, "TABLES"], [0, "TABLE"], [2, "LAYER"], [0, "LAYER"], [2, "cut"], [70, 0], [62, 7],
    [0, "LAYER"], [2, "hidden"], [70, 0], [62, -7], [0, "ENDTAB"], [0, "ENDSEC"]]);
  put([[0, "SECTION"], [2, "BLOCKS"]]);
  for (const b of blocks) {
    put([[0, "BLOCK"], [8, "0"], [2, b.name], [70, 0], [10, b.base?.[0] ?? 0], [20, b.base?.[1] ?? 0]]);
    for (const e of b.entities) put(e);
    put([[0, "ENDBLK"]]);
  }
  put([[0, "ENDSEC"], [0, "SECTION"], [2, "ENTITIES"]]);
  for (const e of entities) put(e);
  put([[0, "ENDSEC"], [0, "EOF"]]);
  return out.join("\n") + "\n";
}

export const line = (x1: number, y1: number, x2: number, y2: number, layer = "cut"): Ent =>
  [[0, "LINE"], [8, layer], [10, x1], [20, y1], [11, x2], [21, y2]];
export const arc = (cx: number, cy: number, r: number, a0: number, a1: number, layer = "cut", extra: Ent = []): Ent =>
  [[0, "ARC"], [8, layer], [10, cx], [20, cy], [40, r], ...extra, [50, a0], [51, a1]];
export const circle = (cx: number, cy: number, r: number, layer = "cut"): Ent => [[0, "CIRCLE"], [8, layer], [10, cx], [20, cy], [40, r]];
export function lwpoly(points: [number, number, number?][], closed: boolean, layer = "cut"): Ent {
  const e: Ent = [[0, "LWPOLYLINE"], [8, layer], [90, points.length], [70, closed ? 1 : 0]];
  for (const [x, y, b] of points) { e.push([10, x], [20, y]); if (b) e.push([42, b]); }
  return e;
}

/** A box w x h x z as a 3MF mesh object. */
function box(id: number, name: string, w: number, h: number, z: number): string {
  const v = [[0, 0, 0], [w, 0, 0], [w, h, 0], [0, h, 0], [0, 0, z], [w, 0, z], [w, h, z], [0, h, z]];
  const t = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]];
  return `<object id="${id}" name="${name}" type="model"><mesh><vertices>${v.map(([x, y, zz]) => `<vertex x="${x}" y="${y}" z="${zz}"/>`).join("")}</vertices>` +
    `<triangles>${t.map(([a, b, c]) => `<triangle v1="${a}" v2="${b}" v3="${c}"/>`).join("")}</triangles></mesh></object>`;
}

/** A Bambu-like project: a 100 x 100 bed (pitch 120), plate 1 holds two 30 x 10 bars, plate 2 a 20 x 20 square. */
/** A Bambu-like project: two bars on plate 1, a square on plate 2, a 100 mm bed. With filaments: the bars on filaments 1
 * and 2, the square's two parts on both. */
export function project(filaments = false): Uint8Array {
  const tr = (x: number, y: number) => `1 0 0 0 1 0 0 0 1 ${x} ${y} 0`;
  const model = `<?xml version="1.0"?><model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources>` +
    box(1, "bar", 30, 10, 5) + box(2, "bar", 30, 10, 5) + box(3, "square", 20, 20, 3) + `</resources><build>` +
    `<item objectid="1" transform="${tr(10, 10)}"/><item objectid="2" transform="${tr(10, 40)}"/><item objectid="3" transform="${tr(120 + 50, 50)}"/></build></model>`;
  const plate = (n: number, objects: number[]) => `<plate><metadata key="plater_id" value="${n}"/><metadata key="plater_name" value="old ${n}"/><metadata key="locked" value="true"/>` +
    `<metadata key="thumbnail_file" value="Metadata/plate_${n}.png"/>` +
    objects.map((o) => `<model_instance><metadata key="object_id" value="${o}"/><metadata key="instance_id" value="0"/><metadata key="identify_id" value="${100 + o}"/></model_instance>`).join("") + `</plate>`;
  const ext = (k: number) => (filaments ? `<metadata key="extruder" value="${k}"/>` : "");
  const config = `<?xml version="1.0"?><config><object id="1"><metadata key="name" value="bar"/>${ext(1)}</object><object id="2"><metadata key="name" value="bar"/>${ext(2)}</object>` +
    `<object id="3"><metadata key="name" value="square"/>${ext(1)}${filaments ? `<part id="1" subtype="normal_part"></part><part id="2" subtype="normal_part">${ext(2)}</part>` : ""}</object>${plate(1, [1, 2])}${plate(2, [3])}</config>`;
  const settings = { printable_area: ["0x0", "100x0", "100x100", "0x100"], bed_exclude_area: ["0x0", "10x0", "10x10", "0x10"],
    ...(filaments ? { filament_colour: ["#F8E45C", "#000000FF"], filament_type: ["PLA", "PETG"], filament_settings_id: ["Porima PLA Yellow", "Generic PETG @BBL A1M"] } : {}) };
  return zipSync({
    "3D/3dmodel.model": strToU8(model), "Metadata/model_settings.config": strToU8(config),
    "Metadata/project_settings.config": strToU8(JSON.stringify(settings)),
    "Metadata/plate_1.png": new Uint8Array(4), "Metadata/plate_2.gcode": new Uint8Array(4),
    "_rels/.rels": strToU8(`<Relationships><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/><Relationship Target="/Metadata/plate_1.png" Id="rel1" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/thumbnail"/></Relationships>`),
  });
}

