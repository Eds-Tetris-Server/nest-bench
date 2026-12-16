// Nesting by material: one nest per material (a 3MF's filament), each on sheets of its own, joined into one layout
// whose sheets come material after material. nest-pack nests one export at a time, so each material gets its own.
import type { ExportData, Layout } from "nest-pack";
import { type Job, type JobPart, toExport } from "./job.ts";
import type { Material } from "./import/parts.ts";

export interface Group { material?: Material; parts: JobPart[]; copies: number }

/** The job's materials, most copies first (the first gets a partly used sheet, when there is one). One group, or none
 * when the job isn't split: nest it whole. */
export function materialGroups(job: Job, parts: JobPart[]): Group[] {
  if (job.byMaterial === false) return [];
  const used = parts.filter((p) => p.part.copies > 0);
  const by = new Map<string, Group>();
  for (const p of used) {
    const k = p.material?.name ?? "";
    const g = by.get(k) ?? { material: p.material, parts: [], copies: 0 };
    g.parts.push(p); g.copies += p.part.copies;
    by.set(k, g);
  }
  const groups = [...by.values()].sort((a, b) => b.copies - a.copies);
  return groups.length > 1 ? groups : [];
}

/** A group's export: its parts on the job's sheet; only the first starts on the partly used sheet. */
export function groupExport(job: Job, g: Group, first: boolean): ExportData {
  return toExport(first ? job : { ...job, stock: undefined }, g.parts);
}

/** The whole job's export as the joined layout is checked against: no sheet limit (each material had its own). */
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
    for (let i = 0; i < l.sheets; i++) names.push(g.material?.name ?? "");
    at += l.sheets;
  });
  return { layout: { settings, placements }, sheets: at, names };
}
