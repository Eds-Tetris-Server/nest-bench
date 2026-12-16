// Nesting by group: parts of one material (a 3MF's filament) and one thickness (a STEP plate's) are a group; each
// group is nested on sheets of its own, and the layouts are joined into one whose sheets come group after group.
// nest-pack nests one export at a time, so each group gets its own.
import type { ExportData, Layout } from "nest-pack";
import { type Job, type JobPart, toExport } from "./job.ts";
import type { Material } from "./import/parts.ts";

export interface Group { key: string; label: string; material?: Material; t?: number; parts: JobPart[]; copies: number }

const round = (t: number) => Math.round(t * 100) / 100;
const key = (material: string | undefined, t: number | undefined) => `${material ?? ""}|${t !== undefined ? round(t) : ""}`;
const keyOf = (p: JobPart) => key(p.material?.name, p.part.t);

/** What a sheet from the library is for: its material and thickness, as a group's key; "" when it doesn't say (a
 * sheet saved before they were kept: it goes to the group of most copies). */
export const stockKey = (s: { material?: string; t?: number }) => (s.material === undefined && s.t === undefined ? "" : key(s.material, s.t));

/** The material and thickness of some parts, when they are all one (for a sheet saved as cut). */
export function sheetKind(parts: JobPart[]): { material?: string; t?: number } {
  const keys = new Set(parts.map(keyOf));
  if (keys.size !== 1 || !parts.length) return {};
  const p = parts[0];
  return { ...(p.material?.name ? { material: p.material.name } : {}), ...(p.part.t !== undefined ? { t: round(p.part.t) } : {}) };
}

/** Which of the groups starts on the job's sheet from the library: the one of its material and thickness (-1: none
 * here), or for a sheet that doesn't say, the one of most copies. */
export function stockGroup(job: Job, groups: Group[]): number {
  if (!job.stock || !groups.length) return -1;
  const k = stockKey(job.stock);
  if (k) return groups.findIndex((g) => g.key === k);
  return groups.reduce((m, g, i) => (g.copies > groups[m].copies ? i : m), 0);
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
 * whole. A job on a partly used sheet from the library starts with the group of that sheet's material and thickness,
 * so the sheet is sheet 1 of the job. */
export function nestGroups(job: Job, parts: JobPart[]): Group[] {
  if (job.byMaterial === false) return [];
  const groups = partGroups(parts.filter((p) => p.part.copies > 0));
  if (groups.length < 2) return [];
  const k = stockGroup(job, groups);
  if (k > 0) groups.unshift(...groups.splice(k, 1));
  return groups;
}

/** A group's export: its parts on the job's sheet; only the group of the library sheet's kind starts on it (first, by
 * nestGroups). */
export function groupExport(job: Job, g: Group, first: boolean): ExportData {
  const k = job.stock ? stockKey(job.stock) : "";
  return toExport(first && (!k || k === g.key) ? job : { ...job, stock: undefined }, g.parts);
}

/** The whole job's export as the joined layout is checked against: no sheet limit (each group had its own); the
 * library sheet only when a group starts on it. */
export function joinedExport(job: Job, parts: JobPart[]): ExportData {
  const groups = nestGroups(job, parts);
  const e = toExport(!groups.length || stockGroup(job, groups) === 0 ? job : { ...job, stock: undefined }, parts);
  delete e.settings.maxSheets;
  return e;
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
    return { settings: groupExport(job, g, k === 0).settings as Layout["settings"], placements };
  });
}

/** A file name's safe form of a group's label. */
export const fileLabel = (label: string) => label.replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim();
