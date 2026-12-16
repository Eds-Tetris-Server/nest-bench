import { test } from "node:test";
import assert from "node:assert/strict";
import { sheetSets, subStep } from "../src/export/split.ts";
import type { StepWrite } from "../src/import/step/index.ts";

test("files: one per job, per group (its sheets in a run), or per sheet", () => {
  const names = ["3.18 mm", "3.18 mm", "6.35 mm"];
  assert.deepEqual(sheetSets("job", 3, names), [{ label: "", sheets: [0, 1, 2] }]);
  assert.deepEqual(sheetSets("group", 3, names), [{ label: "3.18 mm", sheets: [0, 1] }, { label: "6.35 mm", sheets: [2] }]);
  assert.deepEqual(sheetSets("sheet", 3, names).map((s) => s.label), ["Sheet 1 · 3.18 mm", "Sheet 2 · 3.18 mm", "Sheet 3 · 6.35 mm"]);
  // not split by group: one per group is the job
  assert.deepEqual(sheetSets("group", 2, []), [{ label: "", sheets: [0, 1] }]);
  assert.deepEqual(sheetSets("sheet", 2, []).map((s) => s.label), ["Sheet 1", "Sheet 2"]);
});

test("a STEP job cut to some sheets: only their products and files, the sheets from the origin", () => {
  const f0 = new Uint8Array([0]), f1 = new Uint8Array([1]);
  const sj: StepWrite = {
    name: "job", files: [f0, f1],
    products: [{ name: "a", file: 0, body: 0, flat: [] }, { name: "b", file: 1, body: 2, flat: [] }, { name: "c", outline: [], holes: [], t: 3 }],
    sheets: [
      { name: "Sheet 1", w: 1000, h: 600, t: 6, at: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0], placed: [{ product: 0, name: "a 1", m: [] }] },
      { name: "Sheet 2", w: 1000, h: 600, t: 3, at: [1, 0, 0, 1100, 0, 1, 0, 0, 0, 0, 1, 0], placed: [{ product: 2, name: "c 1", m: [] }, { product: 1, name: "b 1", m: [] }] },
    ],
  };
  const two = subStep(sj, [1]);
  assert.deepEqual(two.products.map((p) => p.name), ["c", "b"]);
  assert.deepEqual(two.files, [f1]);
  assert.equal((two.products[1] as { file: number }).file, 0);
  assert.deepEqual(two.sheets[0].placed.map((p) => p.product), [0, 1]);
  assert.equal(two.sheets[0].at[3], 0);
  const both = subStep(sj, [0, 1]);
  assert.equal(both.sheets[1].at[3], 1100);
  assert.equal(both.files.length, 2);
});

test("DXFs of a job nested by material: one per group, one per sheet, or one", async () => {
  const { parseExport } = await import("nest-pack");
  const { newJob, sourceFrom, jobParts } = await import("../src/job.ts");
  const { groupExport, joinedExport, joinLayouts, nestGroups } = await import("../src/groups.ts");
  const { dxfFiles } = await import("../src/export/split.ts");
  const { project } = await import("./helpers.ts");
  const job = newJob();
  job.sheet = { width: 100, height: 100, margin: 1 };
  job.sources.push(sourceFrom("colours.3mf", project(true)));
  const parts = jobParts(job);
  const groups = nestGroups(job, parts);
  const layouts = groups.map((g, k) => {
    const d = parseExport(groupExport(job, g, groups)).data!;
    const p = d.parts[0];
    return { layout: { settings: d.settings, placements: [{ id: p.id, copy: 0, sheet: 0, x: 1, y: 1, angle: 0, flip: false, check: p.check }] }, sheets: 1 };
  });
  const whole = parseExport(joinedExport(job, parts)).data!;
  const j = joinLayouts(groups, layouts as never, whole.settings as never);
  const byGroup = dxfFiles("group", job, parts, whole, j.layout, j.sheets, j.names);
  assert.deepEqual(byGroup.map((f) => f.label), j.names);
  for (const f of byGroup) assert.match(f.text, /CUT-OUTSIDE/);
  assert.equal(dxfFiles("sheet", job, parts, whole, j.layout, j.sheets, j.names).length, 3);
  assert.equal(dxfFiles("job", job, parts, whole, j.layout, j.sheets, j.names).length, 1);
  // with a kerf: the cut paths, in every way of splitting (a part's frame from -kerf/2)
  const plain = (["group", "sheet", "job"] as const).map((s) => dxfFiles(s, job, parts, whole, j.layout, j.sheets, j.names).map((f) => f.text));
  job.kerf = 0.2;
  (["group", "sheet", "job"] as const).forEach((s, i) => dxfFiles(s, job, parts, whole, j.layout, j.sheets, j.names).forEach((f, k) => {
    assert.notEqual(f.text, plain[i][k]);
    assert.match(f.text, /\r\n10\r\n-0\.1\r\n/);
    // (without the cut paths: the parts' own lines)
    assert.equal(dxfFiles(s, job, parts, whole, j.layout, j.sheets, j.names, false)[k].text, plain[i][k]);
  }));
});

test("DXFs with common-line cutting and a kerf: the cut paths and the shared cuts, in every way of splitting", async () => {
  const { parseExport } = await import("nest-pack");
  const { newJob, sourceFrom, jobParts } = await import("../src/job.ts");
  const { groupExport, joinedExport, joinLayouts, nestGroups } = await import("../src/groups.ts");
  const { dxfFiles } = await import("../src/export/split.ts");
  const { dxf, lwpoly } = await import("./helpers.ts");
  const job = newJob();
  job.sheet = { width: 300, height: 200, margin: 1 };
  job.distance = 3; job.commonLine = true; job.kerf = 0.2;
  // (two parts of two materials: two groups, each two copies side by side a kerf apart)
  job.sources.push(sourceFrom("two.dxf", dxf([lwpoly([[0, 0], [40, 0], [40, 30], [0, 30]], true), lwpoly([[100, 0], [150, 0], [150, 20], [100, 20]], true)], { insunits: 4 })));
  const [a, b] = jobParts(job);
  job.edits[a.key] = { copies: 2, material: "Aluminium", t: 3 };
  job.edits[b.key] = { copies: 2, material: "Plywood", t: 6 };
  const parts = jobParts(job);
  const groups = nestGroups(job, parts);
  assert.equal(groups.length, 2);
  const layouts = groups.map((g) => {
    const d = parseExport(groupExport(job, g, groups)).data!;
    assert.equal(d.settings.commonLine, true); assert.equal(d.settings.kerf, 0.2);
    const p = d.parts[0];
    return { layout: { settings: d.settings, placements: [0, 1].map((c) => ({ id: p.id, copy: c, sheet: 0, x: 5 + c * (p.w + 0.2), y: 5, angle: 0, flip: false, check: p.check })) }, sheets: 1 };
  });
  const whole = parseExport(joinedExport(job, parts)).data!;
  assert.equal(whole.settings.kerf, 0.2);
  const j = joinLayouts(groups, layouts as never, whole.settings as never);
  for (const s of ["group", "sheet", "job"] as const) {
    const files = dxfFiles(s, job, parts, whole, j.layout, j.sheets, j.names);
    assert.ok(files.length >= 1);
    for (const f of files) assert.match(f.text, /\r\n8\r\nCOMMON\r\n/);
    for (const f of dxfFiles(s, job, parts, whole, j.layout, j.sheets, j.names, false)) assert.match(f.text, /\r\n8\r\nCOMMON\r\n/);
  }
});
