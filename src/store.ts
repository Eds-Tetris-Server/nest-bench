// Saved jobs, in the browser's IndexedDB (database "nest-bench": this site's address is shared with other projects).
// A backup file holds them all; the browser may clear its storage (Safari after 7 days without a visit), so keep one.
import type { Zone } from "nest-pack";
import type { Job } from "./job.ts";

const DB = "nest-bench", JOBS = "jobs", SHEETS = "sheets";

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
}

let opened: Promise<IDBDatabase> | null = null;
function db(): Promise<IDBDatabase> {
  opened ??= new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, 2);
    r.onupgradeneeded = () => {
      const names = r.result.objectStoreNames;
      if (!names.contains(JOBS)) r.result.createObjectStore(JOBS, { keyPath: "id" });
      if (!names.contains(SHEETS)) r.result.createObjectStore(SHEETS, { keyPath: "id" });
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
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

/** A job as stored: plain data (the review's caches and open state left out). */
function plain(job: Job): Job {
  return JSON.parse(JSON.stringify(job));
}

export const saveJob = (job: Job) => request("readwrite", (s) => s.put(plain(job)));
export const loadJob = (id: string) => request<Job | undefined>("readonly", (s) => s.get(id));
export const deleteJob = (id: string) => request("readwrite", (s) => s.delete(id));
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

/** Asks the browser to keep this site's storage; true when it will. */
export async function keepStorage(): Promise<boolean> {
  if (!navigator.storage?.persist) return false;
  return (await navigator.storage.persisted()) || navigator.storage.persist();
}

export const BACKUP = "nest-bench backup 1";

export function backupText(jobs: Job[], sheets: StockSheet[]): string {
  return JSON.stringify({ format: BACKUP, saved: new Date().toISOString(), jobs, sheets });
}

/** The jobs and library sheets in a backup file; throws a sentence for the user. */
export function readBackup(text: string): { jobs: Job[]; sheets: StockSheet[] } {
  let data: unknown;
  try { data = JSON.parse(text); } catch { throw new Error("This file isn't a nest-bench backup (not JSON)."); }
  const d = data as { format?: string; jobs?: Job[]; sheets?: StockSheet[] };
  if (d.format !== BACKUP || !Array.isArray(d.jobs)) throw new Error("This file isn't a nest-bench backup.");
  return {
    jobs: d.jobs.filter((j) => j && typeof j.id === "string" && Array.isArray(j.sources)),
    sheets: (d.sheets || []).filter((s) => s && typeof s.id === "string" && Array.isArray(s.keepOut)),
  };
}
