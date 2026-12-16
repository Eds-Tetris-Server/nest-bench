import { test } from "node:test";
import assert from "node:assert/strict";
import { zipSync, strToU8 } from "fflate";
import { parseExport } from "nest-pack";
import { gather, importDrawing, defaultOptions, readDrawing } from "../src/import/index.ts";
import { toPart } from "../src/import/parts.ts";

const near = (a: number, b: number, tol = 1e-6) => assert.ok(Math.abs(a - b) <= tol, `${a} is not ${b} (±${tol})`);

/**
 * A closed mesh from a height map: cells `size` mm square, each with its top at heights[row][col] (0: no material),
 * all from z = 0. Walls where neighbours differ. Triangles counterclockwise seen from outside.
 */
function heightMesh(heights: number[][], size = 5): number[] {
  const out: number[] = [];
  const quad = (a: number[], b: number[], c: number[], d: number[]) => out.push(...a, ...b, ...c, ...a, ...c, ...d);
  const H = (r: number, c: number) => heights[r]?.[c] ?? 0;
  for (let r = 0; r < heights.length; r++) {
    for (let c = 0; c < heights[r].length; c++) {
      const h = H(r, c);
      if (!h) continue;
      const x0 = c * size, x1 = x0 + size, y0 = r * size, y1 = y0 + size;
      quad([x0, y0, h], [x1, y0, h], [x1, y1, h], [x0, y1, h]);           // top, up
      quad([x0, y0, 0], [x0, y1, 0], [x1, y1, 0], [x1, y0, 0]);           // bottom, down
      // walls where the neighbour is lower: from its top to ours, facing it
      const n = H(r, c + 1); if (n < h) quad([x1, y0, n], [x1, y1, n], [x1, y1, h], [x1, y0, h]);
      const s = H(r, c - 1); if (s < h) quad([x0, y1, s], [x0, y0, s], [x0, y0, h], [x0, y1, h]);
      const e = H(r + 1, c); if (e < h) quad([x1, y1, e], [x0, y1, e], [x0, y1, h], [x1, y1, h]);
      const w = H(r - 1, c); if (w < h) quad([x0, y0, w], [x1, y0, w], [x1, y0, h], [x0, y0, h]);
    }
  }
  return out;
}

/** A plate 50 x 30 x 3, a 10 x 10 hole through, and (pocket) a 10 x 10 pocket 1.5 deep from the top. */
function plate(pocket: boolean): number[] {
  const rows: number[][] = [];
  for (let r = 0; r < 6; r++) {
    const row: number[] = [];
    for (let c = 0; c < 10; c++) {
      const hole = r >= 2 && r < 4 && c >= 2 && c < 4, pock = pocket && r >= 2 && r < 4 && c >= 6 && c < 8;
      row.push(hole ? 0 : pock ? 1.5 : 3);
    }
    rows.push(row);
  }
  return heightMesh(rows);
}

/** Turned about an odd axis and moved: how it lies in the file must not matter. */
function turned(tri: number[]): number[] {
  const a = [0.3, -0.5, 0.81], l = Math.hypot(...a), [x, y, z] = a.map((v) => v / l), t = 1.1, c = Math.cos(t), s = Math.sin(t), C = 1 - c;
  const R = [c + x * x * C, x * y * C - z * s, x * z * C + y * s, y * x * C + z * s, c + y * y * C, y * z * C - x * s, z * x * C - y * s, z * y * C + x * s, c + z * z * C];
  const out: number[] = [];
  for (let i = 0; i < tri.length; i += 3) {
    const [p, q, r] = [tri[i], tri[i + 1], tri[i + 2]];
    out.push(R[0] * p + R[1] * q + R[2] * r + 100, R[3] * p + R[4] * q + R[5] * r - 40, R[6] * p + R[7] * q + R[8] * r + 7);
  }
  return out;
}

function stl(tri: number[]): Uint8Array {
  const n = tri.length / 9, b = new Uint8Array(84 + 50 * n), v = new DataView(b.buffer);
  v.setUint32(80, n, true);
  for (let i = 0; i < n; i++) for (let k = 0; k < 9; k++) v.setFloat32(84 + i * 50 + 12 + k * 4, tri[i * 9 + k], true);
  return b;
}

function load(name: string, data: string | Uint8Array) {
  const d = readDrawing(name, data);
  return { d, r: importDrawing(d, defaultOptions(d, "stl")) };
}

function valid(shapes: ReturnType<typeof load>["r"]["shapes"]) {
  const parts = shapes.map((s, i) => toPart(s, { id: `p${i}`, copies: 1, up: "any" }));
  const { error } = parseExport({ format: "nest-layout 4", units: "mm", settings: { sheet: { width: 1000, height: 1000, margin: 0 }, distance: 0 }, parts });
  assert.equal(error, undefined);
  return parts;
}

test("STL: a plate with a hole through and a pocket: its size, height, one hole (the pocket isn't), never turned over", () => {
  const { r } = load("plate.stl", stl(plate(true)));
  assert.equal(r.shapes.length, 1);
  const s = r.shapes[0];
  near(s.w, 50, 1e-4); near(s.h, 30, 1e-4); near(s.height!, 3, 1e-3);
  assert.equal(s.holes.length, 1);                      // the pocket is not a hole
  near(s.area, 1500 - 100, 1e-3);
  assert.equal(s.up, "fixed");
  const [p] = valid(r.shapes);
  assert.equal(p.t, undefined);
  assert.equal(p.up, "fixed");
});

test("STL: the same plate turned and moved in the file comes out the same", () => {
  const a = load("a.stl", stl(plate(false))).r.shapes[0];
  const b = load("b.stl", stl(turned(plate(false)))).r.shapes[0];
  near(b.w, a.w, 1e-3); near(b.h, a.h, 1e-3); near(b.height!, a.height!, 1e-3); near(b.area, a.area, 0.01);
  near(b.centre.x, a.centre.x, 0.01); near(b.centre.y, a.centre.y, 0.01);
});

test("STL: two plates in one file are two bodies", () => {
  const two = [...plate(false), ...plate(false).map((v, i) => (i % 3 === 0 ? v + 80 : v))];
  const { d, r } = load("two.stl", stl(two));
  assert.equal(d.bodies!.length, 2);
  assert.equal(gather(r.shapes).length, 1);
  assert.equal(gather(r.shapes)[0].count, 2);
});

test("3MF: a body stays as it lies on the plate (no laying flat): standing on its edge it is 3 x 50, 30 high", () => {
  const tri = plate(false);
  const verts: string[] = [], tris: string[] = [];
  for (let i = 0; i < tri.length; i += 3) verts.push(`<vertex x="${tri[i]}" y="${tri[i + 2]}" z="${tri[i + 1]}"/>`);  // y and z swapped: on its edge
  for (let i = 0; i < tri.length / 3; i += 3) tris.push(`<triangle v1="${i}" v2="${i + 2}" v3="${i + 1}"/>`);
  const model = `<model unit="millimeter"><resources><object id="1" type="model"><mesh><vertices>${verts.join("")}</vertices><triangles>${tris.join("")}</triangles></mesh></object></resources><build><item objectid="1"/></build></model>`;
  const d = readDrawing("edge.3mf", zipSync({ "3D/3dmodel.model": strToU8(model) }));
  const r = importDrawing(d, defaultOptions(d, "3mf"));
  const s = r.shapes[0];
  near(s.w, 50, 1e-4); near(s.h, 3, 1e-4); near(s.height!, 30, 1e-3);
  assert.equal(s.up, "fixed");
});

test("3MF: an overhang counts in the outline (seen from above)", () => {
  // one body with an overhang: a placed 3MF of a T (stem 10 wide, top 30 wide)
  const t: number[] = [];
  const q = (a: number[], b: number[], c: number[], d: number[]) => t.push(...a, ...b, ...c, ...a, ...c, ...d);
  // the T as one closed solid: profile in x-z, extruded 20 along y
  const prof = [[10, 0], [20, 0], [20, 10], [30, 10], [30, 15], [0, 15], [0, 10], [10, 10]];
  for (let k = 0; k < prof.length; k++) {
    const [ax, az] = prof[k], [bx, bz] = prof[(k + 1) % prof.length];
    q([ax, 0, az], [bx, 0, bz], [bx, 20, bz], [ax, 20, az]);
  }
  const cap = (y: number, flip: boolean) => {
    const rects = [[10, 0, 20, 10], [0, 10, 30, 15]];
    for (const [x0, z0, x1, z1] of rects) flip ? q([x0, y, z0], [x0, y, z1], [x1, y, z1], [x1, y, z0]) : q([x0, y, z0], [x1, y, z0], [x1, y, z1], [x0, y, z1]);
  };
  cap(0, false); cap(20, true);
  const verts: string[] = [], tris: string[] = [];
  for (let i = 0; i < t.length; i += 3) verts.push(`<vertex x="${t[i]}" y="${t[i + 1]}" z="${t[i + 2]}"/>`);
  for (let i = 0; i < t.length / 3; i += 3) tris.push(`<triangle v1="${i}" v2="${i + 1}" v3="${i + 2}"/>`);
  const model = `<model unit="millimeter"><resources><object id="1" type="model"><mesh><vertices>${verts.join("")}</vertices><triangles>${tris.join("")}</triangles></mesh></object></resources><build><item objectid="1"/></build></model>`;
  const d = readDrawing("t.3mf", zipSync({ "3D/3dmodel.model": strToU8(model) }));
  const s = importDrawing(d, defaultOptions(d, "3mf")).shapes[0];
  near(s.w, 30, 1e-4); near(s.h, 20, 1e-4); near(s.area, 600, 1e-3); near(s.height!, 15, 1e-4);
  assert.equal(s.outline.length, 4);                     // the top's rectangle: the stem is under it
});

test("OBJ: quads, named by o", () => {
  const v: string[] = [], f: string[] = [];
  const tri = plate(false);
  for (let i = 0; i < tri.length; i += 3) v.push(`v ${tri[i]} ${tri[i + 1]} ${tri[i + 2]}`);
  for (let i = 1; i <= tri.length / 3; i += 3) f.push(`f ${i} ${i + 1} ${i + 2}`);
  const { d, r } = load("p.obj", `o Bracket\n${v.join("\n")}\n${f.join("\n")}\n`);
  assert.equal(d.bodies![0].name, "Bracket");
  near(r.shapes[0].w, 50, 1e-4);
});

test("3MF: build items through transforms and components, units, and the plates Bambu Studio writes", () => {
  const tri = plate(false);
  const verts: string[] = [], tris: string[] = [];
  for (let i = 0; i < tri.length; i += 3) verts.push(`<vertex x="${tri[i] / 10}" y="${tri[i + 1] / 10}" z="${tri[i + 2] / 10}"/>`);
  for (let i = 0; i < tri.length / 3; i += 3) tris.push(`<triangle v1="${i}" v2="${i + 1}" v3="${i + 2}"/>`);
  const model = `<?xml version="1.0"?><model unit="centimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
    <resources><object id="1" type="model" name="Plate"><mesh><vertices>${verts.join("")}</vertices><triangles>${tris.join("")}</triangles></mesh></object>
    <object id="2" type="model" name="Plate copy"><components><component objectid="1" transform="0 1 0 -1 0 0 0 0 1 2 3 0"/></components></object></resources>
    <build><item objectid="1"/><item objectid="2" transform="1 0 0 0 1 0 0 0 1 20 0 0"/></build></model>`;
  const config = `<?xml version="1.0"?><config><plate><metadata key="plater_id" value="1"/><model_instance><metadata key="object_id" value="1"/></model_instance></plate>
    <plate><metadata key="plater_id" value="2"/><model_instance><metadata key="object_id" value="2"/></model_instance></plate></config>`;
  const zip = zipSync({ "3D/3dmodel.model": strToU8(model), "Metadata/model_settings.config": strToU8(config),
    "_rels/.rels": strToU8(`<Relationships><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>`) });
  const d = readDrawing("job.3mf", zip);
  assert.equal(d.units.mmPerUnit, 10);
  assert.deepEqual(d.bodies!.map((b) => b.name), ["plate 1 · Plate", "plate 2 · Plate copy"]);
  const r = importDrawing(d, defaultOptions(d, "3mf"));
  assert.equal(r.shapes.length, 2);
  assert.deepEqual(r.shapes.map((s) => s.up), ["fixed", "fixed"]);        // as the slicer placed it
  near(r.shapes[0].w, 50, 1e-4);
  const g = gather(r.shapes);
  assert.equal(g.length, 1);
  valid(r.shapes);
});

test("3MF: each body's filament from a slicer project; bodies on different filaments are different parts", async () => {
  const { project } = await import("./helpers.ts");
  const { newJob, sourceFrom, jobParts, toExport } = await import("../src/job.ts");
  const d = readDrawing("colours.3mf", project(true));
  const shapes = importDrawing(d, defaultOptions(d, "3mf")).shapes;
  assert.deepEqual(shapes.map((s) => s.material), [
    { name: "Porima PLA Yellow", colour: "#F8E45C", kind: "PLA" },
    { name: "Generic PETG", colour: "#000000", kind: "PETG" },
    { name: "mixed: Porima PLA Yellow + Generic PETG" },
  ]);
  assert.equal(gather(shapes).length, 3);              // the two bars are alike but not one filament
  const job = newJob();
  job.sources.push(sourceFrom("colours.3mf", project(true)));
  const e = toExport(job, jobParts(job));
  assert.deepEqual(e.parts.map((p) => [(p as { material?: string }).material, (p as { colour?: string }).colour]),
    [["Porima PLA Yellow", "#F8E45C"], ["Generic PETG", "#000000"], ["mixed: Porima PLA Yellow + Generic PETG", undefined]]);
  assert.equal(parseExport(e).error, undefined);       // nest-pack takes the extra fields
  // without filaments: none, and the bars are one part
  const plain = readDrawing("plain.3mf", project());
  const ps = importDrawing(plain, defaultOptions(plain, "3mf")).shapes;
  assert.equal(ps[0].material, undefined);
  assert.equal(gather(ps).length, 2);
});
