// Nesting by group: parts of one material (a 3MF's filament) and one thickness (a STEP plate's) are a group; each
// group is nested on sheets of its own, and the layouts are joined into one whose sheets come group after group.
// nest-pack nests one export at a time, so each group gets its own.
import type { ExportData, Layout } from "nest-pack";
import { type Job, type JobPart, toExport } from "./job.ts";
import type { Material } from "./import/parts.ts";

export interface Group { key: string; label: string; material?: Material; t?: number; parts: JobPart[]; copies: number }

const round = (t: number) => Math.round(t * 100) / 100;
const keyOf = (p: JobPart) => `${p.material?.name ?? ""}|${p.part.t !== undefined ? round(p.part.t) : ""}`;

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
 * whole. A job on a partly used sheet from the library starts with the group of most copies, which gets that sheet as
 * its first (sheet 1 of the job). */
export function nestGroups(job: Job, parts: JobPart[]): Group[] {
  if (job.byMaterial === false) return [];
  const groups = partGroups(parts.filter((p) => p.part.copies > 0));
  if (groups.length < 2) return [];
  if (job.stock) {
    const most = groups.reduce((m, g, k) => (g.copies > groups[m].copies ? k : m), 0);
    groups.unshift(...groups.splice(most, 1));
  }
  return groups;
}

/** A group's export: its parts on the job's sheet; only the first starts on the partly used sheet. */
export function groupExport(job: Job, g: Group, first: boolean): ExportData {
  return toExport(first ? job : { ...job, stock: undefined }, g.parts);
}

/** The whole job's export as the joined layout is checked against: no sheet limit (each group had its own). */
export function joinedExport(job: Job, parts: JobPart[]): ExportData {
  const e = toExport(job, parts);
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
