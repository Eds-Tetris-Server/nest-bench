import { test } from "node:test";
import assert from "node:assert/strict";
import type { ExportData, Part } from "nest-pack";
import { surelyTooBig, withoutTooBig } from "../src/fits.ts";

const settings: ExportData["settings"] = { sheet: { width: 1000, height: 600, margin: 5 }, distance: 2 };
const rect = (id: string, w: number, h: number, angles?: number[]): Part =>
  ({ id, copies: 1, w, h, outline: [0, 0, 0, w, 0, 0, w, h, 0, 0, h, 0], ...(angles ? { angles } : {}) }) as Part;

test("too big for the sheet: only parts that surely fit at no angle they may take", () => {
  assert.equal(surelyTooBig(rect("a", 812.8, 711.2), settings), true);     // wider than the sheet's short side both ways
  assert.equal(surelyTooBig(rect("b", 980, 580), settings), false);
  assert.equal(surelyTooBig(rect("c", 580, 980), settings), false);        // fits turned
  assert.equal(surelyTooBig(rect("d", 580, 980, [0]), settings), true);    // may not turn
  assert.equal(surelyTooBig(rect("e", 580, 980, [0, 90]), settings), false);
  // a long thin strip on the slant: its narrowest is 20 mm, so it is left to nest-pack
  const slant = { id: "f", copies: 1, w: 1100, h: 400, outline: [0, 0, 0, 1080, 380, 0, 1100, 400, 0, 20, 20, 0] } as unknown as Part;
  assert.equal(surelyTooBig(slant, settings), false);
  // with grain and no angles of its own: left to nest-pack
  assert.equal(surelyTooBig(rect("g", 812.8, 711.2), { ...settings, grain: "width" }), false);
  const w = withoutTooBig({ format: "nest-layout 4", units: "mm", settings, parts: [rect("a", 812.8, 711.2), rect("b", 100, 100)] } as ExportData);
  assert.deepEqual(w.tooBig, ["a"]);
  assert.deepEqual(w.e.parts.map((p) => p.id), ["b"]);
});
