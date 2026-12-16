// A nested job's DXF and STEP downloads as one file, one per group (material and thickness) or one per sheet.
import { type ExportData, type Layout, parseExport, toDxf } from "nest-pack";
import type { StepWrite } from "../import/step/index.ts";
import type { Job, JobPart } from "../job.ts";
import { fileLabel, groupExport, nestGroups, splitLayout } from "../groups.ts";

export type FileSplit = "job" | "group" | "sheet";

/** The sheets each file holds (by number, from 0) and its label ("" for the whole job). names: each sheet's group label
 * (none when the job isn't split by group: then one per group is one file). */
export function sheetSets(split: FileSplit, sheets: number, names: string[]): { label: string; sheets: number[] }[] {
  const all = Array.from({ length: sheets }, (_, i) => i);
  if (split === "sheet") return all.map((i) => ({ label: `Sheet ${i + 1}${names[i] ? ` · ${names[i]}` : ""}`, sheets: [i] }));
  if (split === "group" && names.length) {
    const sets: { label: string; sheets: number[] }[] = [];
    for (const i of all) {
      const last = sets[sets.length - 1];
      if (last && last.label === names[i]) last.sheets.push(i);
      else sets.push({ label: names[i] ?? "", sheets: [i] });
    }
    return sets;
  }
  return [{ label: "", sheets: all }];
}

/** A STEP job cut down to some of its sheets: those sheets side by side again from the origin, and only the products
 * and files they use. */
export function subStep(sj: StepWrite, sheets: number[], gap = 100): StepWrite {
  const picked = sheets.map((i) => sj.sheets[i]).filter(Boolean);
  const productMap = new Map<number, number>(), fileMap = new Map<number, number>();
  const products: StepWrite["products"] = [], files: Uint8Array[] = [];
  const productOf = (i: number) => {
    let j = productMap.get(i);
    if (j !== undefined) return j;
    const p = sj.products[i];
    let q = p;
    if ("file" in p) {
      let f = fileMap.get(p.file);
      if (f === undefined) { f = files.length; files.push(sj.files[p.file]); fileMap.set(p.file, f); }
      q = { ...p, file: f };
    }
    j = products.length; products.push(q); productMap.set(i, j);
    return j;
  };
  let x = 0;
  const out = picked.map((s) => {
    const at = [1, 0, 0, x, 0, 1, 0, 0, 0, 0, 1, 0];
    x += s.w + gap;
    return { ...s, at, placed: s.placed.map((p) => ({ ...p, product: productOf(p.product) })) };
  });
  return { ...sj, products, files, sheets: out };
}

/** The nest as DXF files: each with its name's label ("" for the whole job) and text. data: the export the layout was
 * checked against (the joined one, for a job split by group); names: each sheet's group label. A group's file is its
 * own job and layout, as nest-pack ran it (its sheets from 0, the library sheet only its own). */
export function dxfFiles(split: FileSplit, job: Job, parts: JobPart[], data: ExportData, layout: Layout, sheets: number, names: string[], cutPaths = true): { label: string; sheets: number; text: string }[] {
  const sets = sheetSets(split, sheets, names);
  const groups = nestGroups(job, parts);
  const own = split === "group" && groups.length && names.length ? splitLayout(job, groups, layout, names) : null;
  // (with a kerf, the cut paths, so the parts come out true; without them, the parts' own lines, for CAM)
  const kerf = cutPaths ? job.kerf ?? 0 : 0;
  return sets.map((set) => {
    if (split === "sheet") return { label: set.label, sheets: 1, text: toDxf(data, layout, { sheet: set.sheets[0], kerf }) };
    if (own) {
      const k = groups.findIndex((g) => g.label === set.label);
      return { label: set.label, sheets: set.sheets.length, text: toDxf(parseExport(groupExport(job, groups[k], groups)).data!, own[k], { kerf }) };
    }
    return { label: set.label, sheets: set.sheets.length, text: toDxf(data, layout, { kerf }) };
  });
}

/** A file's name: the job's, then what it holds. */
export const splitName = (base: string, label: string) => `${base}${label ? ` - ${fileLabel(label)}` : ""}`;
