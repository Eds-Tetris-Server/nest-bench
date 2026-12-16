// Nesting by group: parts of one material (a 3MF's filament) and one thickness (a STEP plate's) are a group; each
// group is nested on sheets of its own, and the layouts are joined into one whose sheets come group after group.
// nest-pack nests one export at a time, so each group gets its own.
import type { ExportData, Layout } from "nest-pack";
import { type Job, type JobPart, type Stock, stocksOf, toExport } from "./job.ts";
import type { Material } from "./import/parts.ts";

export interface Group { key: string; label: string; material?: Material; t?: number; parts: JobPart[]; copies: number }

const round = (t: number) => Math.round(t * 100) / 100;
const key = (material: string | undefined, t: number | undefined) => `${material ?? ""}|${t !== undefined ? round(t) : ""}`;
const keyOf = (p: JobPart) => key(p.material?.name, p.part.t);

/** What a sheet from the library is for: its material and thickness, as a group's key; "" when it doesn't say (a
 * sheet saved before they were kept: it goes to the group of most copies). */
export const stockKey = (s: { material?: string; t?: number }) => (s.material === undefined && s.t === undefined ? "" : key(s.material, s.t));

/** Whether a library sheet is for a group: of its material and thickness, where the sheet says them (one saved before
 * materials were set says only its thickness). */
export const stockFits = (s: { material?: string; t?: number }, g: { material?: { name: string }; t?: number }) =>
  (s.material === undefined || s.material === g.material?.name) && (s.t === undefined || round(s.t) === g.t);

/** The material and thickness of some parts, when they are all one (for a sheet saved as cut). */
export function sheetKind(parts: JobPart[]): { material?: string; t?: number } {
  const keys = new Set(parts.map(keyOf));
  if (keys.size !== 1 || !parts.length) return {};
  const p = parts[0];
  return { ...(p.material?.name ? { material: p.material.name } : {}), ...(p.part.t !== undefined ? { t: round(p.part.t) } : {}) };
}

/** Each group's sheets from the library, in the job's order: those of its material and thickness; a sheet that
 * doesn't say what it is goes to the group of most copies. A sheet of a kind no group is of is used by none. */
export function groupStocks(job: Job, groups: Group[]): Stock[][] {
  const out = groups.map((): Stock[] => []);
  if (!groups.length) return out;
  const most = groups.reduce((m, g, i) => (g.copies > groups[m].copies ? i : m), 0);
  for (const st of stocksOf(job)) {
    const i = stockKey(st) ? groups.findIndex((g) => stockFits(st, g)) : most;
    if (i >= 0) out[i].push(st);
  }
  return out;
}

/** The parts by material and thickness, in an order that stays put: by material's name (none first), then thin to
 * thick. (Most copies first made the part list and the sheets jump about whenever a copy count changed.) */
export function partGroups(parts: JobPart[]): Group[] {
  const by = new Map<string, Group>();
  for (const p of parts) {
    const k = keyOf(p);
    let g = by.get(k);
    if (!g) {
      const t = p.part.t !== undefined ? round(p.part.t) : undefined;
      const label = [p.material?.name, t !== undefined ? `${t} mm` : ""].filter(Boolean).join(", ") || "No material";
      by.set(k, (g = { key: k, label, material: p.material, t, parts: [], copies: 0 }));
    }
    g.parts.push(p); g.copies += p.part.copies;
  }
  return [...by.values()].sort((a, b) =>
    (a.material?.name ?? "").localeCompare(b.material?.name ?? "") || (a.t ?? Infinity) - (b.t ?? Infinity) || a.label.localeCompare(b.label));
}

/** The groups to nest apart, in partGroups' order; none when the job isn't split (one group, or switched off): nest it
 * whole. */
export function nestGroups(job: Job, parts: JobPart[]): Group[] {
  if (job.byMaterial === false) return [];
  const groups = partGroups(parts.filter((p) => p.part.copies > 0));
  return groups.length < 2 ? [] : groups;
}

/** A group's export: its parts on the job's sheet, starting on its own sheets from the library (groupStocks). */
export function groupExport(job: Job, g: Group, groups: Group[]): ExportData {
  return toExport(job, g.parts, groupStocks(job, groups)[groups.indexOf(g)] ?? []);
}

/** The whole job's export as the joined layout is checked against: no sheet limit (each group had its own); each
 * group's library sheets on its first sheets, where names (each sheet's group label, from joinLayouts) put them. */
export function joinedExport(job: Job, parts: JobPart[], names: string[] = []): ExportData {
  const groups = nestGroups(job, parts);
  if (!groups.length) { const e = toExport(job, parts); delete e.settings.maxSheets; return e; }
  const e = toExport(job, parts, []);
  const stocks = groupStocks(job, groups);
  const zones = groups.flatMap((g, k) => {
    const first = names.indexOf(g.label), count = names.filter((n) => n === g.label).length;
    return first < 0 ? [] : stocks[k].slice(0, count).flatMap((st, i) => st.keepOut.map((z) => ({ ...z, sheet: first + i })));
  });
  if (zones.length) e.settings.keepOut = [...(e.settings.keepOut ?? []), ...zones];
  delete e.settings.maxSheets;
  return e;
}

/** The library sheet a sheet of the nest was cut from, if any: by its group's sheets (names) or, nested whole, by its
 * number. */
export function stockOn(job: Job, parts: JobPart[], sheet: number, names: string[]): Stock | undefined {
  const groups = nestGroups(job, parts);
  if (!groups.length) return stocksOf(job)[sheet];
  const k = groups.findIndex((g) => g.label === names[sheet]);
  if (k < 0) return undefined;
  return groupStocks(job, groups)[k][sheet - names.indexOf(names[sheet])];
}

/** The groups' layouts one after another: each group's sheets numbered on from the last; names, one per sheet. A group
 * without a layout yet adds nothing (its copies are missing). */
export function joinLayouts(groups: Group[], layouts: ({ layout: Layout; sheets: number } | null)[], settings: Layout["settings"]): { layout: Layout; sheets: number; names: string[] } {
  const placements: Layout["placements"] = [];
  const names: string[] = [];
  let at = 0;
  groups.forEach((g, k) => {
    const l = layouts[k];
    if (!l) return;
    for (const p of l.layout.placements) placements.push({ ...p, sheet: p.sheet + at });
    for (let i = 0; i < l.sheets; i++) names.push(g.label);
    at += l.sheets;
  });
  return { layout: { settings, placements }, sheets: at, names };
}

/** The joined layout cut back into each group's own (its sheets from 0, with its own export's settings): the jobs as
 * nest-pack ran them. names: each sheet's group label, as joinLayouts gave it. */
export function splitLayout(job: Job, groups: Group[], layout: Layout, names: string[]): Layout[] {
  return groups.map((g, k) => {
    const first = names.indexOf(g.label);
    const placements = first < 0 ? [] : layout.placements.filter((p) => names[p.sheet] === g.label).map((p) => ({ ...p, sheet: p.sheet - first }));
    return { settings: groupExport(job, g, groups).settings as Layout["settings"], placements };
  });
}

/** A file name's safe form of a group's label. */
export const fileLabel = (label: string) => label.replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim();
