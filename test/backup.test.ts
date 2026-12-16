import { test } from "node:test";
import assert from "node:assert/strict";
import { strToU8 } from "fflate";
import { BACKUP, readBackupFile, writeBackupFile } from "../src/backup.ts";
import { jobParts, newJob, sourceFrom } from "../src/job.ts";
import { project } from "./helpers.ts";

test("backup: a zip of the jobs and each file once (bytes stay bytes), read back whole", () => {
  const job = newJob();
  const s = sourceFrom("two-plates.3mf", project());
  job.sources.push(s);
  const before = jobParts(job).map((p) => `${p.part.id} ${p.part.copies} ${p.part.check}`);
  const hash = "a".repeat(64);
  const stored = { ...JSON.parse(JSON.stringify(job)), sources: [{ ...JSON.parse(JSON.stringify(s)), text: "", file: hash }] };
  const zip = writeBackupFile([stored], [], new Map([[hash, project()]]));
  const b = readBackupFile(zip);
  assert.equal(b.jobs.length, 1);
  const got = b.files.get(hash);
  assert.ok(got instanceof Uint8Array);
  // the job again, its file from the backup: the same parts
  const again = b.jobs[0];
  again.sources[0].text = Buffer.from(got as Uint8Array).toString("base64");
  delete again.sources[0].file;
  assert.equal(again.sources[0].encoding, "base64");
  assert.equal(again.sources[0].kind, "3mf");
  assert.deepEqual(jobParts(again).map((p) => `${p.part.id} ${p.part.copies} ${p.part.check}`), before);
});

test("backup: the old one-JSON backups still open; anything else is refused with a sentence", () => {
  const old = JSON.stringify({ format: "nest-bench backup 1", jobs: [{ id: "x", name: "old", sources: [] }], sheets: [] });
  assert.equal(readBackupFile(strToU8(old)).jobs[0].name, "old");
  assert.throws(() => readBackupFile(strToU8("{}")), /isn't a nest-bench backup/);
  assert.equal(BACKUP, "nest-bench backup 2");
});
