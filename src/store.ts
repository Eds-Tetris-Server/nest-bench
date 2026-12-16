// Saved jobs, in the browser's IndexedDB (database "nest-bench": this site's address is shared with other projects).
// A backup file holds them all; the browser may clear its storage (Safari after 7 days without a visit), so keep one.
// A job's files are kept once each, by their SHA-256, as their bytes (or text), apart from the jobs: saving a job
// (every edit) then writes only the job, not its files again.
import type { Zone } from "nest-pack";
import type { Job, Source } from "./job.ts";
import type { Holding } from "./holding.ts";
import { fromBase64, toBase64 } from "./job.ts";
import { type FileData, BACKUP, readBackupFile, writeBackupFile } from "./backup.ts";
import { loadTypes, mergeTypes, pageSettings, setPageSettings } from "./defaults.ts";

const DB = "nest-bench", JOBS = "jobs", SHEETS = "sheets", FILES = "files", HOLDINGS = "holdings";

/** A sheet in the library: partly used (its used area a no-go zone), to start another job on. */
export interface StockSheet {
  id: string;
  name: string;
  width: number;
  height: number;
  margin: number;
  /** The used area, in the sheet's frame (no `sheet` field: it goes on whichever sheet the job starts with). */
  keepOut: Zone[];
  /** Share of the sheet used, 0 to 1. */
  used: number;
  /** The jobs cut from it, newest last. */
  jobs: string[];
  updated: number;
  /** What it is (from the parts cut on it): only a job's parts of this material and thickness start on it. Sheets
   * saved before this was kept have neither. */
  material?: string;
  t?: number;
}

let opened: Promise<IDBDatabase> | null = null;

/** Said to the page: "blocked" when another tab (an older nest-bench) holds the saved jobs open, so this one can't
 * open them (it waits, and goes on once that tab is closed); "newer" when a newer nest-bench in another tab needs
 * them, and this tab let go (it has to be reloaded to save again). */
export const storeEvents = new EventTarget();
function db(): Promise<IDBDatabase> {
  opened ??= new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, 4);
    r.onupgradeneeded = () => {
      const names = r.result.objectStoreNames;
      if (!names.contains(JOBS)) r.result.createObjectStore(JOBS, { keyPath: "id" });
      if (!names.contains(SHEETS)) r.result.createObjectStore(SHEETS, { keyPath: "id" });
      if (!names.contains(FILES)) r.result.createObjectStore(FILES, { keyPath: "hash" });
      if (!names.contains(HOLDINGS)) r.result.createObjectStore(HOLDINGS, { keyPath: "id" });
    };
    r.onblocked = () => storeEvents.dispatchEvent(new Event("blocked"));
    r.onsuccess = () => {
      const d = r.result;
      // a newer version in another tab: let go at once, rather than leave that tab waiting
      d.onversionchange = () => { d.close(); opened = null; storeEvents.dispatchEvent(new Event("newer")); };
      storeEvents.dispatchEvent(new Event("open"));
      resolve(d);
    };
    r.onerror = () => { opened = null; reject(r.error); };
  });
  return opened;
}

function request<T>(mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest<T>, store = JOBS): Promise<T> {
  return db().then((d) => new Promise<T>((resolve, reject) => {
    const r = f(d.transaction(store, mode).objectStore(store));
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  }));
}

/** A source's file as stored: bytes for a binary one, else its text. */
function fileData(s: Source): FileData { return s.encoding === "base64" ? fromBase64(s.text) : s.text; }

/** A file's name in the store: its SHA-256, in hex. Worked out once per source. */
const hashes = new WeakMap<Source, string>();
async function hashOf(s: Source): Promise<string> {
  let h = hashes.get(s);
  if (!h) {
    const d = fileData(s);
    const bytes = typeof d === "string" ? new TextEncoder().encode(d) : d;
    const digest = crypto.subtle
      ? new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>))
      : (await import("@noble/hashes/sha2.js")).sha256(bytes);
    h = Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
    hashes.set(s, h);
  }
  return h;
}
/** Files already in the store (this visit). */
const stored = new Set<string>();

/** A job as stored: plain data, each source's file by its hash (the review's caches and open state left out). */
async function stripped(job: Job): Promise<Job> {
  const j: Job = JSON.parse(JSON.stringify({ ...job, sources: [] }));
  for (const s of job.sources) {
    const { text: _text, open: _open, ...rest } = s;
    j.sources.push({ ...JSON.parse(JSON.stringify(rest)), text: "", file: await hashOf(s) });
  }
  return j;
}

/** A stored job's sources with their files again. */
async function filled(job: Job, get: (hash: string) => Promise<FileData | undefined>): Promise<Job> {
  for (const s of job.sources) {
    if (!s.file) continue;                              // (saved before files were kept apart: its text is in it)
    const d = await get(s.file);
    if (d === undefined) throw new Error(`The file "${s.name}" of the job "${job.name}" is missing from this browser.`);
    s.text = typeof d === "string" ? d : toBase64(d);
    hashes.set(s, s.file);
    delete s.file;
  }
  return job;
}

const getFile = async (hash: string): Promise<FileData | undefined> => {
  const r = await request<{ hash: string; data: FileData | Blob } | undefined>("readonly", (st) => st.get(hash), FILES);
  if (!r) return undefined;
  return r.data instanceof Blob ? new Uint8Array(await r.data.arrayBuffer()) : r.data;
};

export async function saveJob(job: Job): Promise<void> {
  const j = await stripped(job);
  for (let k = 0; k < job.sources.length; k++) {
    const hash = j.sources[k].file!;
    if (stored.has(hash)) continue;
    const there = await request<number>("readonly", (st) => st.count(hash), FILES);
    if (!there) {
      const d = fileData(job.sources[k]);
      await request("readwrite", (st) => st.put({ hash, data: typeof d === "string" ? d : new Blob([d as Uint8Array<ArrayBuffer>]) }), FILES);
    }
    stored.add(hash);
  }
  await request("readwrite", (s) => s.put(j));
}

/** A job with its files. */
export async function loadJob(id: string): Promise<Job | undefined> {
  const j = await request<Job | undefined>("readonly", (s) => s.get(id));
  return j && filled(j, getFile);
}

/** Deletes a job, and the files no other job has. */
export async function deleteJob(id: string): Promise<void> {
  await request("readwrite", (s) => s.delete(id));
  const keep = new Set((await listJobs()).flatMap((j) => j.sources.map((s) => s.file).filter(Boolean)));
  const all = await request<IDBValidKey[]>("readonly", (st) => st.getAllKeys(), FILES);
  for (const hash of all) if (!keep.has(String(hash))) { await request("readwrite", (st) => st.delete(hash), FILES); stored.delete(String(hash)); }
}

/** The saved jobs, newest first, without their files (for listing; `loadJob` gives one whole). */
export async function listJobs(): Promise<Job[]> {
  const all = await request<Job[]>("readonly", (s) => s.getAll());
  return all.sort((a, b) => b.updated - a.updated);
}

export const saveSheet = (s: StockSheet) => request("readwrite", (st) => st.put(JSON.parse(JSON.stringify(s))), SHEETS);
export const deleteSheet = (id: string) => request("readwrite", (st) => st.delete(id), SHEETS);
export async function listSheets(): Promise<StockSheet[]> {
  const all = await request<StockSheet[]>("readonly", (st) => st.getAll(), SHEETS);
  return all.sort((a, b) => b.updated - a.updated);
}

export const saveHolding = (h: Holding) => request("readwrite", (st) => st.put(JSON.parse(JSON.stringify(h))), HOLDINGS);
export const deleteHolding = (id: string) => request("readwrite", (st) => st.delete(id), HOLDINGS);
/** The workholding library, by name. */
export async function listHoldings(): Promise<Holding[]> {
  const all = await request<Holding[]>("readonly", (st) => st.getAll(), HOLDINGS);
  return all.sort((a, b) => a.name.localeCompare(b.name));
}

/** Asks the browser to keep this site's storage; true when it will. */
export async function keepStorage(): Promise<boolean> {
  if (!navigator.storage?.persist) return false;
  return (await navigator.storage.persisted()) || navigator.storage.persist();
}

/** Every job, library sheet, workholding and file, as one backup file (a zip). */
export async function backup(): Promise<Uint8Array> {
  const jobs = await listJobs();
  const files = new Map<string, FileData>();
  for (const hash of new Set(jobs.flatMap((j) => j.sources.map((s) => s.file).filter((f): f is string => !!f)))) {
    const d = await getFile(hash);
    if (d !== undefined) files.set(hash, d);
  }
  // jobs saved before files were kept apart carry their text: kept as it is
  return writeBackupFile(jobs, await listSheets(), files, { holdings: await listHoldings(), types: loadTypes(), settings: pageSettings() });
}

/** Opens a backup file into this browser: its jobs (with their files), library sheets, workholding, job types and the
 * page's choices; how many of each. */
export async function restoreBackup(bytes: Uint8Array): Promise<{ jobs: number; sheets: number; holdings: number; types: number }> {
  const b = readBackupFile(bytes);
  for (const j of b.jobs) await saveJob(await filled(j, async (h) => b.files.get(h)));
  for (const s of b.sheets) await saveSheet(s);
  for (const h of b.holdings) await saveHolding(h);
  setPageSettings(b.settings);
  return { jobs: b.jobs.length, sheets: b.sheets.length, holdings: b.holdings.length, types: mergeTypes(b.types) };
}

export { BACKUP };
