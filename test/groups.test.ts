import { test } from "node:test";
import assert from "node:assert/strict";
import { strFromU8, unzipSync } from "fflate";
import { checkLayout, parseExport, type Layout } from "nest-pack";
import { newJob, sourceFrom, jobParts, toExport, type JobPart } from "../src/job.ts";
import { groupExport, joinedExport, joinLayouts, nestGroups, splitLayout } from "../src/groups.ts";
import { bedOf, write3mf } from "../src/export/threemf.ts";
import { drawingOf } from "../src/job.ts";
import { project } from "./helpers.ts";

test("nest by material: one export per filament, joined into one layout that nest-pack accepts, plates named", () => {
  const job = newJob();
  job.sheet = { width: 100, height: 100, margin: 1 };
  job.maxSheets = 1;
  const bytes = project(true);
  job.sources.push(sourceFrom("colours.3mf", bytes));
  const parts = jobParts(job);
  const groups = nestGroups(job, parts);
  assert.equal(groups.length, 3);
  // each material nested alone: here one copy each, at the margin
  const layouts = groups.map((g, k) => {
    const d = parseExport(groupExport(job, g, k === 0)).data!;
    assert.equal(d.parts.length, 1);
    assert.equal(d.settings.maxSheets, 1);              // the limit is each material's
    const p = d.parts[0];
    return { layout: { settings: d.settings, placements: [{ id: p.id, copy: 0, sheet: 0, x: 1, y: 1, angle: 0, flip: false, check: p.check }] } as Layout, sheets: 1 };
  });
  const whole = parseExport(joinedExport(job, parts)).data!;
  const j = joinLayouts(groups, layouts, whole.settings as Layout["settings"]);
  assert.equal(j.sheets, 3);
  assert.deepEqual(j.layout.placements.map((p) => p.sheet), [0, 1, 2]);
  const c = checkLayout(whole, j.layout);
  assert.deepEqual(c.problems, []);
  assert.equal(c.placed.length, 3);
  assert.deepEqual(new Set(j.names), new Set(["Porima PLA Yellow", "Generic PETG", "mixed: Porima PLA Yellow + Generic PETG"]));
  // cut back into each group's own job and layout: each as nest-pack takes it
  splitLayout(job, groups, j.layout, j.names).forEach((l, k) => {
    const d = parseExport(groupExport(job, groups[k], k === 0)).data!;
    assert.deepEqual(l.placements.map((p) => p.sheet), [0]);
    const ck = checkLayout(d, l);
    assert.deepEqual(ck.problems, []);
    assert.equal(ck.placed.length, 1);
  });
  // the 3MF: a plate per material, named by it
  const bodies = drawingOf(job.sources[0]).drawing!.bodies!;
  const byName = new Map(bodies.map((b) => [b.name, b]));
  const print = parts.map((p) => ({ id: p.part.id, bodies: p.members!.map((m) => { const b = byName.get(m.layers[0])!; return { item: b.item!, object: b.object!, plate: b.plate, move: m.move! }; }) }));
  const w = write3mf(bytes, 1, print, j.layout.placements, bedOf(bytes)!.bed, j.names);
  const config = strFromU8(unzipSync(w.bytes)["Metadata/model_settings.config"]);
  const plateNames = [...config.matchAll(/plater_name" value="([^"]*)"/g)].map((m) => m[1]);
  assert.deepEqual(plateNames, j.names);
  // one material, or switched off: nested whole
  job.byMaterial = false;
  assert.equal(nestGroups(job, parts).length, 0);
  assert.equal(toExport(job, parts).settings.maxSheets, 1);
});

test("groups keep their order: by material, then thin to thick, whatever the copies; on a used sheet the most copies first", () => {
  const job = newJob();
  const part = (id: string, t: number, copies: number, material?: string) =>
    ({ key: id, part: { id, w: 10, h: 10, t, copies, outline: [], holes: [] }, ...(material ? { material: { name: material } } : {}) }) as unknown as JobPart;
  const parts = [part("a", 6.35, 5), part("b", 3.175, 1), part("c", 12, 9), part("d", 3.175, 2, "PC")];
  const order = () => nestGroups(job, parts).map((g) => g.label);
  assert.deepEqual(order(), ["3.18 mm", "6.35 mm", "12 mm", "PC, 3.18 mm"]);
  parts[1].part.copies = 50;
  assert.deepEqual(order(), ["3.18 mm", "6.35 mm", "12 mm", "PC, 3.18 mm"]);
  job.stock = { id: "s", name: "offcut", keepOut: [] };
  assert.deepEqual(order(), ["3.18 mm", "6.35 mm", "12 mm", "PC, 3.18 mm"]);
  parts[2].part.copies = 99;
  assert.deepEqual(order(), ["12 mm", "3.18 mm", "6.35 mm", "PC, 3.18 mm"]);
});
