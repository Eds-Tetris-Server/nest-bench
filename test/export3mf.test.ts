import { test } from "node:test";
import assert from "node:assert/strict";
import { strFromU8, unzipSync } from "fflate";
import { readDrawing, importDrawing, defaultOptions, gather } from "../src/import/index.ts";
import { read3mf } from "../src/import/mesh.ts";
import { bedOf, plateOrigin, write3mf, type PrintPart } from "../src/export/threemf.ts";
import { project } from "./helpers.ts";

const near = (a: number, b: number, tol = 1e-6) => assert.ok(Math.abs(a - b) <= tol, `${a} is not ${b} (±${tol})`);

function partsOf(bytes: Uint8Array, plates: number[]) {
  const d = readDrawing("p.3mf", bytes);
  const layers = d.bodies!.filter((b) => plates.includes(b.plate ?? 0)).map((b) => b.name);
  const r = importDrawing(d, { ...defaultOptions(d, "3mf"), layers });
  const byName = new Map(d.bodies!.map((b) => [b.name, b]));
  return gather(r.shapes).map((g, k): PrintPart => ({
    id: `p${k}`,
    bodies: g.all.map((s) => { const b = byName.get(s.layers[0])!; return { item: b.item!, object: b.object!, plate: b.plate, move: s.move! }; }),
  }));
}

const boxOf = (tri: Float64Array) => {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let k = 0; k < tri.length; k += 3) { x0 = Math.min(x0, tri[k]); y0 = Math.min(y0, tri[k + 1]); x1 = Math.max(x1, tri[k]); y1 = Math.max(y1, tri[k + 1]); }
  return { x0, y0, x1, y1 };
};

test("3MF bed: the printable area and its no-go corner from the project's settings", () => {
  const b = bedOf(project())!;
  assert.deepEqual(b.bed, { x: 0, y: 0, width: 100, height: 100 });
  assert.equal(b.exclude.length, 4);
  // Bambu's plate grid: ⌈√n⌉ wide, 1.2 beds apart, rows to -y
  assert.deepEqual(plateOrigin(4, 5, b.bed), { x: 120, y: -120 });
});

test("3MF write-back: placed copies move to their sheet's plate, a third bar is a clone, the square keeps its own plate", () => {
  const bytes = project();
  const { bed } = bedOf(bytes)!;
  const parts = partsOf(bytes, [1]);                      // the bars only
  assert.equal(parts.length, 1);
  assert.equal(parts[0].bodies.length, 2);
  const placements = [
    { id: "p0", copy: 0, sheet: 0, x: 20, y: 20 },
    { id: "p0", copy: 1, sheet: 0, x: 20, y: 50, angle: 90 },
    { id: "p0", copy: 2, sheet: 1, x: 40, y: 30 },
  ];
  const w = write3mf(bytes, 1, parts, placements, bed);
  assert.equal(w.clones, 1);
  assert.equal(w.leftOver, 0);
  assert.equal(w.plates, 3);                              // two nested, the square's after them
  const files = unzipSync(w.bytes);
  assert.equal(files["Metadata/plate_1.png"], undefined);
  assert.equal(files["Metadata/plate_2.gcode"], undefined);
  assert.doesNotMatch(strFromU8(files["_rels/.rels"]), /plate_1\.png/);
  const config = strFromU8(files["Metadata/model_settings.config"]);
  assert.equal((config.match(/<plate>/g) ?? []).length, 3);
  assert.doesNotMatch(config, /thumbnail_file|old 1/);
  const back = read3mf(w.bytes);
  const bars = back.bodies.filter((b) => b.name.includes("bar"));
  assert.equal(bars.length, 3);
  const at = (plate: number) => plateOrigin(plate - 1, 3, bed);
  // copy 0: 30 x 10 at (20, 20) on plate 1
  let b = boxOf(bars[0].tri);
  assert.equal(bars[0].plate, 1);
  near(b.x0 - at(1).x, 20); near(b.y0 - at(1).y, 20); near(b.x1 - b.x0, 30); near(b.y1 - b.y0, 10);
  // copy 1: turned a quarter: 10 x 30, its own (0, 0) at (20, 50) so its box runs from x 10
  b = boxOf(bars[1].tri);
  near(b.x0 - at(1).x, 10); near(b.y0 - at(1).y, 50); near(b.x1 - b.x0, 10); near(b.y1 - b.y0, 30);
  // the clone on plate 2
  b = boxOf(bars[2].tri);
  assert.equal(bars[2].plate, 2);
  near(b.x0 - at(2).x, 40); near(b.y0 - at(2).y, 30);
  // the square where it was on its old plate, now plate 3
  const sq = back.bodies.find((x) => x.name.includes("square"))!;
  assert.equal(sq.plate, 3);
  b = boxOf(sq.tri);
  near(b.x0 - at(3).x, 50); near(b.y0 - at(3).y, 50);
});

test("3MF write-back: a copy the layout left out goes on a plate of its own, where it was", () => {
  const bytes = project();
  const { bed } = bedOf(bytes)!;
  const parts = partsOf(bytes, [1, 2]);
  const bar = parts.find((p) => p.bodies.length === 2)!, square = parts.find((p) => p.bodies.length === 1)!;
  const w = write3mf(bytes, 1, parts, [{ id: bar.id, copy: 0, sheet: 0, x: 20, y: 20 }, { id: bar.id, copy: 1, sheet: 0, x: 20, y: 40 }], bed);
  assert.equal(w.leftOver, 1);
  assert.equal(w.plates, 2);
  const back = read3mf(w.bytes);
  const sq = back.bodies.find((x) => x.name.includes("square"))!;
  assert.equal(sq.plate, 2);
  const b = boxOf(sq.tri), o = plateOrigin(1, 2, bed);
  near(b.x0 - o.x, 50); near(b.y0 - o.y, 50);
  assert.ok(square);
});
