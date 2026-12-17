import { test } from "node:test";
import assert from "node:assert/strict";
import { BUILT_IN, applyDefaults, defaultsOf, sameAs, typeOf } from "../src/defaults.ts";
import { newJob, sourceFrom } from "../src/job.ts";
import { partGroups } from "../src/groups.ts";
import { jobParts } from "../src/job.ts";
import { project } from "./helpers.ts";

test("job types: guessed from the files, chosen ones kept; defaults applied and compared", () => {
  const job = newJob();
  assert.equal(typeOf(job, BUILT_IN).id, "laser");              // nothing used yet: the first cutting type
  job.sources.push(sourceFrom("a.3mf", project()));
  assert.equal(typeOf(job, BUILT_IN).id, "print");              // prints: the printing type
  job.type = "cnc";
  assert.equal(typeOf(job, BUILT_IN).id, "cnc");                // chosen
  applyDefaults(job, BUILT_IN[1].defaults);
  assert.ok(sameAs(job, BUILT_IN[1].defaults));
  job.sheet.width = 300;                                        // a bed's size doesn't count
  assert.ok(!sameAs(job, BUILT_IN[1].defaults));
  assert.ok(sameAs(job, BUILT_IN[1].defaults, true));
  job.distance = 1;
  assert.ok(!sameAs(job, BUILT_IN[1].defaults, true));
  job.grain = "width";
  assert.equal(defaultsOf(job).grain, "width");
  applyDefaults(job, BUILT_IN[0].defaults);
  assert.equal(job.grain, undefined);
});

test("part groups: by filament, then by thickness", () => {
  const job = newJob();
  job.sources.push(sourceFrom("colours.3mf", project(true)));
  const g = partGroups(jobParts(job));
  assert.deepEqual(g.map((x) => [x.label, x.copies]).sort(), [["Generic PETG", 1], ["Porima PLA Yellow", 1], ["mixed: Porima PLA Yellow + Generic PETG", 1]]);
});

test("common-line cutting and its kerf are kept with a type's defaults", () => {
  const job = newJob();
  applyDefaults(job, BUILT_IN[0].defaults);
  job.commonLine = true; job.kerf = 0.15;
  const d = defaultsOf(job);
  assert.equal(d.commonLine, true); assert.equal(d.kerf, 0.15);
  assert.ok(!sameAs(job, BUILT_IN[0].defaults));
  applyDefaults(job, BUILT_IN[0].defaults);
  assert.equal(job.commonLine, undefined); assert.equal(job.kerf, undefined);
  applyDefaults(job, d);
  assert.ok(sameAs(job, d));
});

test("keep free is kept with a type's defaults", () => {
  const job = newJob();
  applyDefaults(job, BUILT_IN[1].defaults);
  job.freeSide = "bottom";
  const d = defaultsOf(job);
  assert.equal(d.freeSide, "bottom");
  assert.ok(!sameAs(job, BUILT_IN[1].defaults));
  applyDefaults(job, BUILT_IN[1].defaults);
  assert.equal(job.freeSide, undefined);
  applyDefaults(job, d);
  assert.equal(job.freeSide, "bottom");
  assert.ok(sameAs(job, d));
});
