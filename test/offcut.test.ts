import { test } from "node:test";
import assert from "node:assert/strict";
import { checkLayout, parseExport } from "nest-pack";
import { usedArea } from "../src/offcut.ts";

const rect = (x0: number, y0: number, x1: number, y1: number) => [
  { x: x0, y: y0, b: 0 }, { x: x1, y: y0, b: 0 }, { x: x1, y: y1, b: 0 }, { x: x0, y: y1, b: 0 }];
const sheet = { width: 1000, height: 600 };

test("the used area follows the parts' far edge in bands, closes one-band notches, and comes back the same from itself", () => {
  // a long part along the bottom, a short one at the top, nothing in between but a one-band gap
  const u = usedArea(sheet, [rect(10, 10, 400, 290), rect(10, 305, 200, 590)], [], 15)!;
  assert.ok(u);
  const pts: number[][] = [];
  for (let k = 0; k < u.zone.outline.length; k += 3) pts.push([u.zone.outline[k] as number, u.zone.outline[k + 1] as number]);
  const reaches = new Set(pts.map((p) => p[0]));
  assert.ok(reaches.has(400) && reaches.has(200) && reaches.has(-1));
  assert.ok(!reaches.has(0), "the band between them (290 to 305) is closed over");
  assert.ok(u.used > (390 * 290 + 190 * 285) / 600000 && u.used < 0.5);
  const again = usedArea(sheet, [], [u.zone], 15)!;
  assert.deepEqual(again.zone.outline, u.zone.outline);
  // the zone works as nest-pack's keepOut: a part left of it breaks the rules, one right of it doesn't
  const part = { id: "p", copies: 1, w: 50, h: 50, up: "any", check: "x", outline: [0, 0, 0, 50, 0, 0, 50, 50, 0, 0, 50, 0] };
  const { data } = parseExport({ format: "nest-layout 4", units: "mm", settings: { sheet: { ...sheet, margin: 5 }, distance: 5, keepOut: [u.zone] }, parts: [part] });
  assert.ok(data);
  const at = (x: number, y: number) => checkLayout(data!, [{ id: "p", copy: 0, sheet: 0, x, y, angle: 0, check: "x" }]).problems.length;
  assert.ok(at(300, 100) > 0);
  assert.equal(at(410, 100), 0);
  assert.equal(at(210, 400), 0);
});

test("a sheet taller than wide is used from its bottom", () => {
  const u = usedArea({ width: 300, height: 600 }, [rect(10, 10, 290, 150)])!;
  const ys = new Set<number>();
  for (let k = 1; k < u.zone.outline.length; k += 3) ys.add(u.zone.outline[k] as number);
  assert.ok(ys.has(150));
  assert.ok(u.used > 0.22 && u.used <= 0.25);   // (the margin strips no part reaches stay out)
});
