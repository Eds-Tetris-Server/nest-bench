// Saved jobs, in the browser's IndexedDB (database "nest-bench": this site's address is shared with other projects).
// A backup file holds them all; the browser may clear its storage (Safari after 7 days without a visit), so keep one.
import type { Job } from "./job.ts";

const DB = "nest-bench", JOBS = "jobs";

let opened: Promise<IDBDatabase> | null = null;
function db(): Promise<IDBDatabase> {
  opened ??= new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => { r.result.createObjectStore(JOBS, { keyPath: "id" }); };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
  return opened;
}

function request<T>(mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return db().then((d) => new Promise<T>((resolve, reject) => {
    const r = f(d.transaction(JOBS, mode).objectStore(JOBS));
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

/** Asks the browser to keep this site's storage; true when it will. */
export async function keepStorage(): Promise<boolean> {
  if (!navigator.storage?.persist) return false;
  return (await navigator.storage.persisted()) || navigator.storage.persist();
}

export const BACKUP = "nest-bench backup 1";

export function backupText(jobs: Job[]): string {
  return JSON.stringify({ format: BACKUP, saved: new Date().toISOString(), jobs });
}

/** The jobs in a backup file (or one job's file); throws a sentence for the user. */
export function readBackup(text: string): Job[] {
  let data: unknown;
  try { data = JSON.parse(text); } catch { throw new Error("This file isn't a nest-bench backup (not JSON)."); }
  const d = data as { format?: string; jobs?: Job[] };
  if (d.format !== BACKUP || !Array.isArray(d.jobs)) throw new Error("This file isn't a nest-bench backup.");
  return d.jobs.filter((j) => j && typeof j.id === "string" && Array.isArray(j.sources));
}
