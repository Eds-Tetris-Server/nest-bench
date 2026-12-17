// Job types: Laser cut, CNC, Printed, and any the user adds. Each keeps the defaults a job of its kind starts with,
// for what the files don't say (sheet, margin, gap, ...); a slicer 3MF's bed still sets the sheet's size and no-go
// zone. A job's type is guessed from its files (prints: a printing type; else the cutting type used last) and can be
// changed. Kept in this browser (localStorage).
import type { FreeSide, Job } from "./job.ts";

export interface Defaults {
  sheet: { width: number; height: number; margin: number };
  distance: number;
  partsInHoles: boolean;
  grain?: "width" | "height";
  maxSheets?: number;
  byMaterial?: boolean;
  /** Common-line cutting (nest-layout 4's settings.commonLine); the kerf, mm (0 when left out): the DXF's cut paths. */
  commonLine?: boolean;
  kerf?: number;
  /** The side of each run's last sheet kept clear for parts added later (nest-layout 4's settings.freeSide). */
  freeSide?: FreeSide;
}

export interface JobType {
  id: string; name: string; prints: boolean; defaults: Defaults;
  /** Whether its jobs use the sheet library (partly used sheets saved as cut); default: not for prints. */
  library?: boolean;
  /** The workholding its new jobs start with (ids in the workholding library). */
  holdings?: string[];
}

export const usesLibrary = (t: JobType) => t.library ?? !t.prints;

export const BUILT_IN: JobType[] = [
  { id: "laser", name: "Laser cut", prints: false, defaults: { sheet: { width: 1000, height: 600, margin: 5 }, distance: 2, partsInHoles: true } },
  { id: "cnc", name: "CNC", prints: false, defaults: { sheet: { width: 2440, height: 1220, margin: 10 }, distance: 8, partsInHoles: true } },
  { id: "print", name: "Printed", prints: true, defaults: { sheet: { width: 256, height: 256, margin: 1 }, distance: 5, partsInHoles: true } },
];

const PRINTS = new Set(["stl", "obj", "3mf"]);
export const isPrint = (kind: string) => PRINTS.has(kind);
export const hasPrints = (job: Job) => job.sources.some((s) => PRINTS.has(s.kind));

/** The job's settings that defaults keep. */
export function defaultsOf(job: Job): Defaults {
  const d: Defaults = { sheet: { ...job.sheet }, distance: job.distance, partsInHoles: job.partsInHoles };
  if (job.grain) d.grain = job.grain;
  if (job.maxSheets) d.maxSheets = job.maxSheets;
  if (job.byMaterial === false) d.byMaterial = false;
  if (job.commonLine) d.commonLine = true;
  if (job.kerf) d.kerf = job.kerf;
  if (job.freeSide) d.freeSide = job.freeSide;
  return d;
}

export function applyDefaults(job: Job, d: Defaults) {
  job.sheet = { ...d.sheet };
  job.distance = d.distance;
  job.partsInHoles = d.partsInHoles;
  if (d.grain) job.grain = d.grain; else delete job.grain;
  if (d.maxSheets) job.maxSheets = d.maxSheets; else delete job.maxSheets;
  if (d.byMaterial === false) job.byMaterial = false; else delete job.byMaterial;
  if (d.commonLine) job.commonLine = true; else delete job.commonLine;
  if (d.kerf) job.kerf = d.kerf; else delete job.kerf;
  if (d.freeSide) job.freeSide = d.freeSide; else delete job.freeSide;
}

/** Whether the job's settings are these (nothing changed by hand); with a bed, its size doesn't count. */
export function sameAs(job: Job, d: Defaults, bed = false): boolean {
  const mine = defaultsOf(job), theirs: Defaults = { ...d, sheet: { ...d.sheet } };
  if (bed) { theirs.sheet.width = mine.sheet.width; theirs.sheet.height = mine.sheet.height; }
  const norm = (x: Defaults) => JSON.stringify([x.sheet.width, x.sheet.height, x.sheet.margin, x.distance, x.partsInHoles, x.grain ?? "", x.maxSheets ?? 0, x.byMaterial !== false, !!x.commonLine, x.kerf ?? 0, x.freeSide ?? ""]);
  return norm(mine) === norm(theirs);
}

// ---------------------------------------------------------------- kept in this browser

const TYPES = "nest-bench job types", LAST_CUT = "nest-bench last cutting type";
const store = {
  get: (k: string) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* not kept */ } },
};

export const validType = (t: JobType) => !!t && typeof t.id === "string" && typeof t.name === "string" && t.defaults?.sheet?.width > 0 &&
  t.defaults.sheet.height > 0 && t.defaults.sheet.margin >= 0 && t.defaults.distance >= 0;
const valid = validType;

export function loadTypes(): JobType[] {
  try {
    const kept = JSON.parse(store.get(TYPES) ?? "null") as JobType[] | null;
    if (Array.isArray(kept)) { const ok = kept.filter(valid); if (ok.length) return ok; }
  } catch { /* the built-in ones */ }
  return structuredClone(BUILT_IN);
}

export function saveTypes(types: JobType[]) { store.set(TYPES, JSON.stringify(types)); }

/** Job types from a backup into this browser's: each replaces the one with its id, or is added. */
export function mergeTypes(from: JobType[]): number {
  const types = loadTypes();
  for (const t of from) { const i = types.findIndex((x) => x.id === t.id); if (i >= 0) types[i] = t; else types.push(t); }
  if (from.length) saveTypes(types);
  return from.length;
}

/** The page's choices kept in this browser (job types are apart), for a backup; and back. */
export function pageSettings(): Record<string, string> {
  const out: Record<string, string> = {};
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)!;
      if (k.startsWith("nest-bench ") && k !== TYPES) out[k] = localStorage.getItem(k)!;
    }
  } catch { /* none */ }
  return out;
}
export function setPageSettings(s: Record<string, string>) { for (const [k, v] of Object.entries(s)) if (k !== TYPES) store.set(k, v); }

/** The job's type: its own when it has one, else guessed from its files. */
export function typeOf(job: Job, types = loadTypes()): JobType {
  const own = types.find((t) => t.id === job.type);
  if (own) return own;
  if (hasPrints(job)) return types.find((t) => t.prints) ?? types[0];
  const last = store.get(LAST_CUT);
  return types.find((t) => t.id === last && !t.prints) ?? types.find((t) => !t.prints) ?? types[0];
}

export function usedType(t: JobType) { if (!t.prints) store.set(LAST_CUT, t.id); }

export function newTypeId(name: string, types: JobType[]): string {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "type";
  let id = base, k = 2;
  while (types.some((t) => t.id === id)) id = `${base}-${k++}`;
  return id;
}
