import { test } from "node:test";
import assert from "node:assert/strict";
import { importOf, jobParts, newJob, settingsFrom, sourceFrom, toExport } from "../src/job.ts";
import { circle, dxf, lwpoly } from "./helpers.ts";
import { readFileSync } from "node:fs";
const fixture = (name: string) => new URL(`./fixtures/${name}`, import.meta.url);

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

test("the same part drawn several times is one part with copies, also in an old job saved with merge off", () => {
  const job = newJob();
  job.sources.push(sourceFrom("discs.dxf", dxf([circle(0, 0, 5), circle(50, 0, 5), circle(100, 0, 5)])));
  job.sources[0].merge = false;
  const parts = jobParts(job);
  assert.equal(parts.length, 1);
  assert.equal(parts[0].part.copies, 3);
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

test("a part's material: the list's, else the file's, else its name's; its thickness the list's unless it is its shape's", async () => {
  const { guessMaterial, parseThickness, showThickness } = await import("../src/materials.ts");
  assert.equal(guessMaterial("Plate, Alu, Gearbox"), "Aluminium");
  assert.equal(guessMaterial("Plate, SRPP, EE Hand"), "SRPP");
  assert.equal(guessMaterial("Plate, Plastic, Top Hardstop"), "Plastic");
  assert.equal(guessMaterial("PC cover"), "Polycarbonate");
  assert.equal(guessMaterial("PCB holder"), undefined);
  assert.equal(guessMaterial("bracket 2"), undefined);
  assert.equal(parseThickness('1/4"'), 6.35);
  assert.equal(parseThickness("0.25 in"), 6.35);
  assert.equal(parseThickness("3"), 3);
  assert.equal(parseThickness("6.35 mm"), 6.35);
  assert.equal(parseThickness("1 1/2\""), 38.1);
  assert.equal(parseThickness("thick"), undefined);
  assert.equal(showThickness(9.525), '3/8"');
  assert.equal(showThickness(3), "3 mm");

  const job = newJob();
  job.sources.push(sourceFrom("Plate, Alu, bracket.svg", readFileSync(fixture("brackets.svg"), "utf8")));
  let [p] = jobParts(job);
  assert.equal(p.material?.name, "Aluminium");
  assert.equal((p.part as { material?: string }).material, "Aluminium");
  job.edits[p.key] = { material: "Plastic", t: 9.525 };
  [p] = jobParts(job);
  assert.equal(p.material?.name, "Plastic");
  assert.equal(p.part.t, 9.525);
  job.edits[p.key] = { material: "" };
  [p] = jobParts(job);
  assert.equal(p.material, undefined);
  assert.equal(p.part.t, undefined);
});

test("common-line cutting: the export asks for it with its kerf (0 when none), and two parts touching share one cut", async () => {
  const { checkLayout, commonLines, toDxf } = await import("nest-pack");
  const job = newJob();
  job.sources.push(sourceFrom("two.dxf", dxf([
    lwpoly([[0, 0], [100, 0], [100, 50], [0, 50]], true), lwpoly([[200, 0], [300, 0], [300, 50], [200, 50]], true),
  ], { insunits: 4 })));
  assert.equal(toExport(job).settings.commonLine, undefined);
  job.commonLine = true;
  const e = toExport(job);
  assert.equal(e.settings.commonLine, true);
  assert.equal(e.settings.kerf, 0);
  job.kerf = 0.2;
  assert.equal(toExport(job).settings.kerf, 0.2);
  // side by side, touching (kerf 0): closer than the gap only along the shared edge
  // (the same rectangle twice: one part, two copies)
  assert.deepEqual(e.parts.map((p) => p.copies), [2]);
  const { id, check } = e.parts[0];
  const layout = [{ id, copy: 0, sheet: 0, x: 10, y: 10, angle: 0, check }, { id, copy: 1, sheet: 0, x: 110, y: 10, angle: 0, check }];
  assert.deepEqual(checkLayout(e, layout).problems, []);
  assert.equal(Math.round(commonLines(e, layout).shared), 50);
  const text = toDxf(e, layout, { blocks: false });
  const on = (layer: string) => text.split("\r\n").filter((l, i, all) => l === layer && all[i - 1] === "8").length;
  assert.equal(on("COMMON"), 1);
  // with a kerf: shared edges that far apart; the DXF's cut paths meet on the shared cut, cut once
  job.kerf = 0.2;
  const ek = toExport(job), byKerf = [{ ...layout[0] }, { ...layout[1], x: 110.2 }];
  assert.deepEqual(checkLayout(ek, byKerf).problems, []);
  const cut = toDxf(ek, byKerf, { blocks: false, kerf: 0.2 });
  assert.equal(cut.split("\r\n").filter((l, i, all) => l === "COMMON" && all[i - 1] === "8").length, 1);
  assert.match(cut, /\r\n10\r\n110\.1\r\n/);
  assert.throws(() => toDxf(ek, byKerf, { kerf: 0.3 }));
  delete job.kerf;
  // without it, the same layout is too close
  delete job.commonLine;
  assert.ok(checkLayout(toExport(job), layout).problems.length);
});

test("an export with common-line cutting opened into a job: on, with its kerf (its distance when it gives none)", () => {
  const job = newJob();
  settingsFrom(job, JSON.stringify({ format: "nest-layout 4", units: "mm", settings: { sheet: { width: 500, height: 300, margin: 10 }, distance: 3, commonLine: true }, parts: [] }));
  assert.equal(job.commonLine, true);
  assert.equal(job.kerf, 3);
});

test("keep free: the export asks for the side, an export opened into a job sets it, and nonsense is ignored", () => {
  const job = newJob();
  assert.equal(toExport(job).settings.freeSide, undefined);
  job.freeSide = "top";
  assert.equal(toExport(job).settings.freeSide, "top");
  const opened = newJob();
  const text = (side: unknown) => JSON.stringify({ format: "nest-layout 4", units: "mm", settings: { sheet: { width: 500, height: 300, margin: 10 }, distance: 3, freeSide: side }, parts: [] });
  settingsFrom(opened, text("left"));
  assert.equal(opened.freeSide, "left");
  const other = newJob();
  settingsFrom(other, text("up"));
  assert.equal(other.freeSide, undefined);
});
