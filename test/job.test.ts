import { test } from "node:test";
import assert from "node:assert/strict";
import { importOf, jobParts, newJob, settingsFrom, sourceFrom, toExport } from "../src/job.ts";
import { circle, dxf, lwpoly } from "./helpers.ts";

function twoLayerJob() {
  const job = newJob();
  // three shapes, two on "cut", one (the biggest, so first in the list) on "big"
  job.sources.push(sourceFrom("two.dxf", dxf([
    lwpoly([[0, 0], [100, 0], [100, 50], [0, 50]], true), circle(200, 0, 10),
    lwpoly([[300, 0], [600, 0], [600, 300], [300, 300]], true, "big"),
  ], { insunits: 4 })));
  return job;
}

test("a part's edits stay with it when the list changes (a layer left out, other units)", () => {
  const job = twoLayerJob();
  let parts = jobParts(job);
  assert.equal(parts.length, 3);
  const disc = parts.find((p) => Math.abs(p.part.w - 20) < 1e-9)!;
  job.edits[disc.key] = { name: "disc", copies: 7 };
  job.sources[0].options!.layers = ["cut"];
  parts = jobParts(job);
  assert.equal(parts.length, 2);
  const named = parts.find((p) => p.part.id === "disc")!;
  assert.ok(Math.abs(named.part.w - 20) < 1e-9);
  assert.equal(named.part.copies, 7);
  job.sources[0].options!.mmPerUnit = 25.4;
  assert.equal(jobParts(job).find((p) => p.part.id === "disc")?.part.copies, 7);
});

test("copies drawn apart and not merged keep their own edits", () => {
  const job = newJob();
  job.sources.push(sourceFrom("discs.dxf", dxf([circle(0, 0, 5), circle(50, 0, 5), circle(100, 0, 5)])));
  job.sources[0].merge = false;
  let parts = jobParts(job);
  assert.equal(new Set(parts.map((p) => p.key)).size, 3);
  job.edits[parts[1].key] = { removed: true };
  parts = jobParts(job);
  assert.equal(parts.filter((p) => p.part.copies === 0).length, 1);
});

test("the sheet's grain turns parts with it: along the width 0 and 180, along the height 90 and 270", () => {
  const job = twoLayerJob();
  assert.equal(jobParts(job)[0].part.angles, undefined);
  job.grain = "width";
  assert.deepEqual(jobParts(job)[0].part.angles, [0, 180]);
  job.grain = "height";
  assert.deepEqual(jobParts(job)[0].part.angles, [90, 270]);
  const k = jobParts(job)[0].key;
  job.edits[k] = { turn: "any" };
  assert.equal(jobParts(job)[0].part.angles, undefined);
});

test("a nest-layout export opened into a job brings its sheet and its no-go zones", () => {
  const text = JSON.stringify({
    format: "nest-layout 4", units: "mm",
    settings: { sheet: { width: 500, height: 300, margin: 10 }, distance: 5, keepOut: [{ sheet: 0, outline: [0, 0, 0, 60, 0, 0, 60, 40, 0, 0, 40, 0] }] },
    parts: [{ id: "Plate", copies: 3, w: 200, h: 100, up: "any", check: "c", outline: [0, 0, 0, 200, 0, 0, 200, 100, 0, 0, 100, 0] }],
  });
  const job = newJob();
  settingsFrom(job, text);
  job.sources.push(sourceFrom("job.json", text));
  const e = toExport(job);
  assert.equal(e.settings.sheet.width, 500);
  assert.equal(e.settings.keepOut?.length, 1);
  assert.equal(e.parts[0].copies, 3);
});

test("an imported top can be cleared or restored without changing rotation", () => {
  const job = twoLayerJob();
  const shape = importOf(job.sources[0])!.shapes[0];
  shape.topAssigned = true;
  shape.up = "fixed";
  const { key } = jobParts(job)[0];
  job.edits[key] = { flip: true, turn: "none" };
  assert.equal(jobParts(job)[0].topAssigned, true);
  assert.equal(toExport(job).parts[0].up, "fixed");
  job.edits[key].topAssigned = false;
  assert.equal(toExport(job).parts[0].up, "any");
  assert.deepEqual(toExport(job).parts[0].angles, [0]);
  job.edits[key].flip = false;
  assert.equal(jobParts(job)[0].topAssigned, false);
  assert.equal(toExport(job).parts[0].up, "fixed");
  delete job.edits[key].topAssigned;
  assert.equal(jobParts(job)[0].topAssigned, true);
});
