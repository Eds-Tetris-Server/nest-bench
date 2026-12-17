import { test } from "node:test";
import assert from "node:assert/strict";
import { circleItem, itemsFromDrawing, rectItem } from "../src/holding.ts";
import { circle, dxf, lwpoly } from "./helpers.ts";

test("workholding typed in: a rectangle from its corner, a circle from its middle", () => {
  const r = rectItem(10, 20, 40, 15);
  assert.equal(r.label, "Rectangle 40 × 15 at 10, 20");
  assert.deepEqual(r.zone.outline, [10, 20, 0, 50, 20, 0, 50, 35, 0, 10, 35, 0]);
  const c = circleItem(100, 50, 12);
  assert.equal(c.label, "Circle ⌀12 at 100, 50");
  assert.deepEqual(c.zone.outline, [106, 50, 1, 94, 50, 1]);
});

test("workholding from a drawing: its closed shapes, from the sheet layer's corner when there is one", () => {
  const clamps = [lwpoly([[110, 210], [150, 210], [150, 230], [110, 230]], true, "clamps"), circle(300, 250, 5, "screws")];
  const sheet = lwpoly([[100, 200], [700, 200], [700, 500], [100, 500]], true, "Sheet");
  const on = itemsFromDrawing("bed.dxf", dxf([sheet, ...clamps]));
  assert.equal(on.origin, "sheet");
  assert.deepEqual(on.items.map((i) => i.label).sort(), ["Shape 10 × 10 at 195, 45", "Shape 40 × 20 at 10, 10"]);
  const rect = on.items.find((i) => i.label.startsWith("Shape 40"))!;
  assert.deepEqual((rect.zone.outline.filter((_, k) => k % 3 !== 2) as number[]).sort((a, b) => a - b), [10, 10, 10, 10, 30, 30, 50, 50]);
  // no sheet layer: from the drawing's own origin
  const off = itemsFromDrawing("bed.dxf", dxf(clamps));
  assert.equal(off.origin, "drawing");
  assert.ok(off.items.some((i) => i.label === "Shape 40 × 20 at 110, 210"));
  assert.throws(() => itemsFromDrawing("bed.dxf", dxf([sheet])), /no closed shapes besides the sheet/);
  assert.throws(() => itemsFromDrawing("bed.stl", "solid x"), /isn't a DXF or SVG/);
});

test("an item's words in another unit", async () => {
  const { itemLabel, rectItem, circleItem } = await import("../src/holding.ts");
  const inch = (mm: number) => String(Math.round((mm / 25.4) * 1000) / 1000);
  assert.equal(itemLabel(rectItem(25.4, 25.4, 50.8, 12.7).label, inch, "in"), "Rectangle 2 × 0.5 at 1, 1 in");
  assert.equal(itemLabel(circleItem(127, -12.7, 6.35).label, inch, "in"), "Circle ⌀0.25 at 5, -0.5 in");
  assert.equal(itemLabel("Shape 100 × 50 at 0, 0", inch, "in"), "Shape 3.937 × 1.969 at 0, 0 in");
  assert.equal(itemLabel("Something else", inch, "in"), "Something else");
});
