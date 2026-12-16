import { test } from "node:test";
import assert from "node:assert/strict";
import { checkLayout, parseExport, partLoops, box } from "nest-pack";
import type { Part } from "nest-pack";
import { gather, importDrawing, defaultOptions, readDrawing, layerRole } from "../src/import/index.ts";
import { toPart, type Shape } from "../src/import/parts.ts";
import { arc, circle, dxf, line, lwpoly } from "./helpers.ts";

const near = (a: number, b: number, tol = 1e-6) => assert.ok(Math.abs(a - b) <= tol, `${a} is not ${b} (±${tol})`);

function load(name: string, text: string, over = {}) {
  const d = readDrawing(name, text);
  const kind = name.endsWith(".svg") ? "svg" : "dxf";
  return { d, r: importDrawing(d, { ...defaultOptions(d, kind), ...over }) };
}

/** The shapes as a nest-layout 4 export, read back by nest-pack, with every part's box checked against nest-pack's. */
function asExport(list: Shape[]) {
  const parts: Part[] = list.map((s, i) => toPart(s, { id: `p${i}`, copies: 1, up: "any" }));
  const { data, error } = parseExport({ format: "nest-layout 4", units: "mm", settings: { sheet: { width: 5000, height: 5000, margin: 0 }, distance: 0 }, parts });
  assert.equal(error, undefined);
  for (const p of data!.parts) {
    const b = box(partLoops(p, "dense").outline);
    near(b.x0, 0, 0.002); near(b.y0, 0, 0.002); near(b.x1, p.w, 0.002); near(b.y1, p.h, 0.002);
  }
  return data!;
}

// FORMAT.md's whole example: 200 x 100, a corner rounded r 40, a hole r 15 at (40, 50). Area 18949.78 mm².
const PLATE_AREA = 200 * 100 - (1600 - Math.PI * 400) - Math.PI * 225;

test("DXF: a polyline with a bulge and a circle make one part with a hole", () => {
  const { r } = load("plate.dxf", dxf([lwpoly([[0, 0], [200, 0], [200, 60, 0.414214], [160, 100], [0, 100]], true), circle(40, 50, 15)]));
  assert.equal(r.shapes.length, 1);
  const s = r.shapes[0];
  assert.equal(s.holes.length, 1);
  near(s.w, 200); near(s.h, 100);
  near(s.area, PLATE_AREA, 0.01);
  asExport(r.shapes);
});

test("DXF: loose lines and arcs, shuffled, some backwards, with 2 µm gaps, join into the same part", () => {
  const ents = [
    line(200, 60, 200, 0), line(0, 0, 200.002, 0), arc(160, 60, 40, 0, 90), line(0, 100, 160, 100), line(0, 100, 0, 0.002),
    arc(40, 50, 15, 0, 180), arc(40, 50, 15, 180, 360),
  ].reverse();
  const { r } = load("loose.dxf", dxf(ents));
  assert.equal(r.open.length, 0);
  assert.equal(r.shapes.length, 1);
  near(r.shapes[0].area, PLATE_AREA, 0.5);
  assert.ok(r.widestJoin > 0.001 && r.widestJoin < 0.005);
  asExport(r.shapes);
});

test("DXF: wider gaps stay open unless joined wider, or closed with a line", () => {
  const ents = [line(0, 0, 100, 0), line(100, 0, 100, 50), line(100, 50, 0, 50), line(0, 50, 0, 0.1)];
  assert.equal(load("gap.dxf", dxf(ents)).r.open.length, 1);
  assert.equal(load("gap.dxf", dxf(ents)).r.shapes.length, 0);
  assert.equal(load("gap.dxf", dxf(ents), { join: 0.2 }).r.shapes.length, 1);
  const closed = load("gap.dxf", dxf(ents), { closeOpen: true }).r;
  assert.equal(closed.shapes.length, 1);
  assert.equal(closed.closedByLine, 1);
});

test("DXF: pieces drawn twice count once; layers that are off are left out", () => {
  const sq = [line(0, 0, 10, 0), line(10, 0, 10, 10), line(10, 10, 0, 10), line(0, 10, 0, 0)];
  const { d, r } = load("dup.dxf", dxf([...sq, line(10, 0, 0, 0), ...sq.map((e) => e.map(([c, v]) => (c === 8 ? [8, "hidden"] : [c, v])) as typeof e).map((e, i) => i ? e : e)]));
  assert.equal(r.duplicates, 1);
  assert.equal(r.shapes.length, 1);
  assert.deepEqual(d.layers.find((l) => l.name === "hidden")?.off, true);
});

test("DXF: a part lying in another part's hole is a part of its own", () => {
  const { r } = load("nested.dxf", dxf([lwpoly([[0, 0], [100, 0], [100, 100], [0, 100]], true), circle(50, 50, 40), circle(50, 50, 20), circle(50, 50, 5)]));
  assert.equal(r.shapes.length, 2);
  const [big, ring] = r.shapes;
  assert.equal(big.holes.length, 1);
  assert.equal(ring.holes.length, 1);
  near(ring.w, 40); near(ring.at.x, 30);
  asExport(r.shapes);
});

test("DXF: units from $INSUNITS (inches)", () => {
  const { d, r } = load("in.dxf", dxf([lwpoly([[0, 0], [2, 0], [2, 1], [0, 1]], true)], { insunits: 1 }));
  assert.equal(d.units.mmPerUnit, 25.4);
  near(r.shapes[0].w, 50.8); near(r.shapes[0].h, 25.4);
});

test("DXF: an ellipse becomes an exact rational spline", () => {
  const e: [number, number | string][] = [[0, "ELLIPSE"], [8, "cut"], [10, 50], [20, 30], [11, 0], [21, 40], [40, 0.5], [41, 0], [42, 2 * Math.PI]];
  const { r } = load("ellipse.dxf", dxf([e]));
  assert.equal(r.shapes.length, 1);
  const s = r.shapes[0];
  near(s.w, 40, 1e-6); near(s.h, 80, 1e-6);           // major axis along y, 40 long each way; minor 20
  near(s.area, Math.PI * 40 * 20, 0.01);
  assert.equal(s.outline.length, 1);
  assert.equal(s.outline[0].kind, "spline");
  asExport(r.shapes);
});

test("DXF: a half ellipse and a line make a D", () => {
  const e: [number, number | string][] = [[0, "ELLIPSE"], [8, "cut"], [10, 0], [20, 0], [11, 30], [21, 0], [40, 0.5], [41, 0], [42, Math.PI]];
  const { r } = load("d.dxf", dxf([e, line(-30, 0, 30, 0)]));
  assert.equal(r.shapes.length, 1);
  near(r.shapes[0].w, 60); near(r.shapes[0].h, 15);
  near(r.shapes[0].area, (Math.PI * 30 * 15) / 2, 0.01);
  asExport(r.shapes);
});

test("DXF: a clamped cubic SPLINE and a line make a loop", () => {
  const sp: [number, number | string][] = [[0, "SPLINE"], [8, "cut"], [70, 8], [71, 3], [72, 8], [73, 4],
    ...[0, 0, 0, 0, 2, 2, 2, 2].map((k) => [40, k] as [number, number]),
    [10, 0], [20, 0], [10, 0], [20, 40], [10, 60], [20, 40], [10, 60], [20, 0]];
  const { r } = load("spline.dxf", dxf([sp, line(60, 0, 0, 0)]));
  assert.equal(r.shapes.length, 1);
  near(r.shapes[0].h, 30, 1e-6);                     // a cubic Bézier with both inner points at 40 peaks at 3/4 of it
  asExport(r.shapes);
});

test("DXF: blocks inserted turned, scaled, mirrored and nested; an arc seen from below", () => {
  const plate = [lwpoly([[0, 0], [20, 0], [20, 10], [0, 10]], true, "0"), circle(5, 5, 2, "0")];
  const ins = (name: string, x: number, y: number, sx: number, sy: number, rot: number): [number, number | string][] =>
    [[0, "INSERT"], [8, "cut"], [2, name], [10, x], [20, y], [41, sx], [42, sy], [50, rot]];
  const text = dxf([ins("pair", 100, 100, 1, 1, 90), ins("plate", 0, 0, -1, 1, 0),
    arc(0, -50, 10, 0, 90, "cut", [[210, 0], [220, 0], [230, -1]]), line(-10, -50, 0, -50), line(0, -50, 0, -40)], {
    blocks: [{ name: "plate", entities: plate }, { name: "pair", entities: [ins("plate", 0, 0, 1, 1, 0), ins("plate", 0, 20, 2, 2, 0)] }],
  });
  const { d, r } = load("blocks.dxf", text);
  assert.ok(d.layers.every((l) => l.name === "cut"));    // layer 0 in a block takes the INSERT's
  assert.equal(r.shapes.length, 4);
  const sizes = r.shapes.map((s) => `${s.w.toFixed(3)}x${s.h.toFixed(3)}`).sort();
  assert.deepEqual(sizes, ["10.000x10.000", "10.000x20.000", "20.000x10.000", "20.000x40.000"]);
  const quarter = r.shapes.find((s) => s.holes.length === 0)!;
  near(quarter.at.x, -10); near(quarter.area, (Math.PI * 100) / 4, 1e-6);   // (the arc, mirrored, is in x < 0)
  const mirrored = r.shapes.find((s) => Math.abs(s.w - 20) < 1e-9 && Math.abs(s.h - 10) < 1e-9)!;
  near(mirrored.at.x, -20);
  asExport(r.shapes);
});

test("gather: copies of one part counted, its mirror image apart", () => {
  const L = (x: number, m = 1) => lwpoly([[x, 0], [x + 30 * m, 0], [x + 30 * m, 10], [x + 10 * m, 10], [x + 10 * m, 40], [x, 40]], true);
  const { r } = load("l.dxf", dxf([L(0), L(50), L(100), L(200, -1)]));
  const g = gather(r.shapes);
  assert.deepEqual(g.map((x) => x.count).sort(), [1, 3]);
});

// ---------------------------------------------------------------- SVG

const svgDoc = (body: string, attrs = 'width="200mm" height="100mm" viewBox="0 0 200 100"') =>
  `<?xml version="1.0"?>\n<!-- made by hand -->\n<svg xmlns="http://www.w3.org/2000/svg" ${attrs}>${body}</svg>`;

test("SVG: units from width over viewBox; y turned up; a rect with round corners", () => {
  const { d, r } = load("a.svg", svgDoc('<rect x="10" y="10" width="50" height="30" rx="5"/>', 'width="20cm" height="10cm" viewBox="0 0 100 50"'));
  near(d.units.mmPerUnit!, 2);
  assert.equal(r.shapes.length, 1);
  const s = r.shapes[0];
  near(s.w, 100); near(s.h, 60);
  near(s.area, 100 * 60 - (4 - Math.PI) * 100, 1e-6);
  near(s.at.y, -80);                                     // (y up: the rect's bottom edge, y = 40 there, is at -80 mm)
  assert.ok(s.outline.some((p) => p.kind === "arc"));
  asExport(r.shapes);
});

test("SVG: a path with arcs, Béziers and relative commands; a hole; a circle squashed by a transform", () => {
  const body = `<g transform="translate(100 0)"><path d="M0,0 h60 a20,20 0 0 1 20,20 v20 c0,10 -10,20 -20,20 H0 z M10 10 l10 0 0 10 -10 0z"/></g>
    <circle cx="20" cy="50" r="10" transform="scale(2 1)"/>`;
  const { r } = load("b.svg", svgDoc(body));
  assert.equal(r.shapes.length, 2);
  const path = r.shapes.find((s) => s.holes.length === 1)!;
  near(path.w, 80); near(path.h, 60);
  const ellipse = r.shapes.find((s) => s.holes.length === 0)!;
  near(ellipse.w, 40, 1e-6); near(ellipse.h, 20, 1e-6);
  near(ellipse.area, Math.PI * 20 * 10, 0.01);
  asExport(r.shapes);
});

test("SVG: Inkscape layers, hidden groups, <use>, packed numbers and arc flags", () => {
  const body = `<defs><path id="tri" d="M0,0L10,0L5,8z"/></defs>
    <g inkscape:groupmode="layer" inkscape:label="Cut" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape">
      <use href="#tri" x="20" y="20"/><use xlink:href="#tri" x="40" y="20"/>
      <path d="M100.5.5h10v10h-10z"/>
      <path d="M150,50a10 10 0 1110 10z"/>
    </g>
    <g style="display:none"><rect width="5" height="5"/></g>
    <text x="0" y="0">label</text>`;
  const { d, r } = load("c.svg", svgDoc(body));
  assert.deepEqual(d.layers.map((l) => l.name), ["Cut"]);
  assert.equal(d.skipped.text, 1);
  assert.equal(r.shapes.length, 4);
  assert.equal(gather(r.shapes).find((g) => g.count === 2)?.shape.w, 10);
  asExport(r.shapes);
});

test("SVG: a viewBox without a width is taken as px, and says it isn't sure", () => {
  const { d, r } = load("d.svg", svgDoc('<rect width="96" height="48"/>', 'viewBox="0 0 200 100"'));
  assert.equal(d.units.mmPerUnit, null);
  near(r.shapes[0].w, 25.4);
});

test("DXF: a cut layout's layers say what is what: the sheet's edge left out, CUT-OUTSIDE outlines, CUT-INSIDE holes", () => {
  const rect = (x: number, y: number, w: number, h: number, layer: string) => lwpoly([[x, y], [x + w, y], [x + w, y + h], [x, y + h]], true, layer);
  const text = dxf([
    rect(0, 0, 300, 600, "SHEET"),
    rect(10, 10, 100, 50, "CUT-OUTSIDE"), circle(30, 35, 5, "CUT-INSIDE"),
    // a part inside another part's cut-out: still its own part
    rect(150, 10, 120, 120, "CUT-OUTSIDE"), rect(160, 20, 100, 100, "CUT-INSIDE"), rect(170, 30, 20, 20, "CUT-OUTSIDE"),
  ], { insunits: 4 });
  const d = readDrawing("layout.dxf", text);
  const o = defaultOptions(d, "dxf");
  assert.deepEqual(o.layers, ["SHEET", "CUT-OUTSIDE", "CUT-INSIDE"].filter((l) => l !== "SHEET"));
  const r = importDrawing(d, o);
  const sizes = r.shapes.map((s) => `${s.w}x${s.h}/${s.holes.length}`).sort();
  assert.deepEqual(sizes, ["100x50/1", "120x120/1", "20x20/0"]);
  assert.equal(layerRole("Outer Contour"), "outline");
  assert.equal(layerRole("inside_cut"), "hole");
  assert.equal(layerRole("Bracket"), undefined);
});

test("DXF: parts named by the blocks they were inserted from; nest-pack's turned-over copies turned back", () => {
  const L = (m: number) => lwpoly([[0, 0], [40 * m, 0], [40 * m, 10], [10 * m, 10], [10 * m, 30], [0, 30]], true, "CUT-OUTSIDE");
  const insert = (name: string, x: number, y: number) => [[0, "INSERT"], [8, "0"], [2, name], [10, x], [20, y]] as [number, string | number][];
  const text = dxf([insert("P1 Plate_ Alu_ Ell", 0, 0), insert("P1 Plate_ Alu_ Ell (turned over)", 100, 0)], {
    insunits: 4,
    blocks: [{ name: "P1 Plate_ Alu_ Ell", entities: [L(1)] }, { name: "P1 Plate_ Alu_ Ell (turned over)", entities: [L(-1)] }],
  });
  const d = readDrawing("layout.dxf", text);
  const g = gather(importDrawing(d, defaultOptions(d, "dxf")).shapes);
  assert.equal(g.length, 1);
  assert.equal(g[0].count, 2);
  assert.equal(g[0].shape.name, "Plate, Alu, Ell");
  // copies of one block are one part whichever way each lies (a layout turns them)
  const turnedCopy = [[0, "INSERT"], [8, "0"], [2, "P1 Plate_ Alu_ Ell"], [10, 300], [20, 0], [50, 37]] as [number, string | number][];
  const d2 = readDrawing("layout.dxf", dxf([insert("P1 Plate_ Alu_ Ell", 0, 0), turnedCopy], { insunits: 4, blocks: [{ name: "P1 Plate_ Alu_ Ell", entities: [L(1)] }] }));
  const g2 = gather(importDrawing(d2, defaultOptions(d2, "dxf")).shapes);
  assert.equal(g2.length, 1);
  assert.equal(g2[0].count, 2);
});
