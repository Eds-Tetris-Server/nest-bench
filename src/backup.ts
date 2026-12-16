// The backup file: a zip with backup.json (the jobs, each source's file named by its SHA-256, the library's sheets,
// the workholding, the job types and the page's choices kept in this browser) and files/<sha-256>.bin or .txt (each file once, as it was opened). Backups from before (one JSON with
// every file's text in its job) open too.
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import type { Job } from "./job.ts";
import type { StockSheet } from "./store.ts";
import type { Holding } from "./holding.ts";
import { type JobType, validType } from "./defaults.ts";

export type FileData = string | Uint8Array;

export const BACKUP = "nest-bench backup 2";
const OLD = "nest-bench backup 1";

/** What a backup holds besides the jobs and their files. */
export interface BackupMore { holdings?: Holding[]; types?: JobType[]; settings?: Record<string, string> }

export function writeBackupFile(jobs: Job[], sheets: StockSheet[], files: Map<string, FileData>, more: BackupMore = {}): Uint8Array {
  const { holdings = [], types, settings } = more;
  const zip: Record<string, Uint8Array> = {
    "backup.json": strToU8(JSON.stringify({ format: BACKUP, saved: new Date().toISOString(), jobs, sheets, holdings, ...(types ? { types } : {}), ...(settings ? { settings } : {}) })),
  };
  for (const [hash, d] of files) zip[`files/${hash}.${typeof d === "string" ? "txt" : "bin"}`] = typeof d === "string" ? strToU8(d) : d;
  // (files are mostly zips already, or text that packs well: level 6 is enough)
  return zipSync(zip, { level: 6 });
}

/** A backup's jobs, sheets and files; throws a sentence for the user. */
export function readBackupFile(bytes: Uint8Array): { jobs: Job[]; sheets: StockSheet[]; holdings: Holding[]; types: JobType[]; settings: Record<string, string>; files: Map<string, FileData> } {
  const files = new Map<string, FileData>();
  let data: unknown;
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
    let zip: Record<string, Uint8Array>;
    try { zip = unzipSync(bytes); } catch { throw new Error("This backup can't be opened (a broken zip)."); }
    if (!zip["backup.json"]) throw new Error("This zip isn't a nest-bench backup.");
    try { data = JSON.parse(strFromU8(zip["backup.json"])); } catch { throw new Error("This backup's list of jobs is broken."); }
    for (const [name, d] of Object.entries(zip)) {
      const m = /^files\/([0-9a-f]{64})\.(bin|txt)$/.exec(name);
      if (m) files.set(m[1], m[2] === "txt" ? strFromU8(d) : d);
    }
  } else {
    try { data = JSON.parse(strFromU8(bytes)); } catch { throw new Error("This file isn't a nest-bench backup."); }
  }
  const d = data as { format?: string; jobs?: Job[]; sheets?: StockSheet[]; holdings?: Holding[]; types?: JobType[]; settings?: Record<string, unknown> };
  if ((d.format !== BACKUP && d.format !== OLD) || !Array.isArray(d.jobs)) throw new Error("This file isn't a nest-bench backup.");
  return {
    jobs: d.jobs.filter((j) => j && typeof j.id === "string" && Array.isArray(j.sources)),
    sheets: (d.sheets || []).filter((s) => s && typeof s.id === "string" && Array.isArray(s.keepOut)),
    holdings: (d.holdings || []).filter((h) => h && typeof h.id === "string" && Array.isArray(h.items)),
    types: (Array.isArray(d.types) ? d.types : []).filter(validType),
    // (only the page's own keys)
    settings: Object.fromEntries(Object.entries(d.settings && typeof d.settings === "object" ? d.settings : {})
      .filter(([k, v]) => k.startsWith("nest-bench ") && typeof v === "string")) as Record<string, string>,
    files,
  };
}
