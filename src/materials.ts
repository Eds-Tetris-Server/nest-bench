// What a part is made of and how thick, as the part list lets them be set: a guess from its name, the usual stock,
// and thicknesses typed in mm or inches.
import { inches } from "./import/step/describe.ts";

/** Materials a name may say, in the words teams use ("Plate, Alu, Gearbox", "6061 plate", "PC cover"). */
const NAMED: [RegExp, string][] = [
  [/\b(alu(minium|minum)?|6061|7075|5052|al)\b/i, "Aluminium"],
  [/\b(polycarb(onate)?|pc|lexan)\b/i, "Polycarbonate"],
  [/\bsrpp\b/i, "SRPP"],
  [/\bhdpe\b/i, "HDPE"],
  [/\b(delrin|acetal|pom)\b/i, "Delrin"],
  [/\b(acrylic|pmma|plexi(glas)?)\b/i, "Acrylic"],
  [/\b(steel|stainless)\b/i, "Steel"],
  [/\b(plywood|ply|mdf|wood)\b/i, "Wood"],
  [/\b(carbon|cf|g10|fr4)\b/i, "Composite"],
  [/\bplastic\b/i, "Plastic"],
];

/** The material a part's name says, if any. */
export function guessMaterial(name: string): string | undefined {
  const words = name.replace(/[_\-.,()]/g, " ");
  return NAMED.find(([re]) => re.test(words))?.[1];
}

/** Offered in the material fields, after the job's own. */
export const COMMON_MATERIALS = ["Aluminium", "Polycarbonate", "SRPP", "HDPE", "Delrin", "Acrylic", "Steel", "Wood"];

/** Offered in the thickness fields: the usual plate, in inches, then metric. */
export const COMMON_THICKNESSES = ['1/16"', '1/8"', '3/16"', '1/4"', '3/8"', '1/2"', "1 mm", "2 mm", "3 mm", "4 mm", "5 mm", "6 mm", "8 mm", "10 mm", "12 mm"];

/** A thickness as typed, in mm: "6.35", "6.35 mm", '1/4"', "1/4 in", "0.25 in", '1 1/2"'; undefined if it isn't one. */
export function parseThickness(text: string): number | undefined {
  const s = text.trim().toLowerCase();
  const m = s.match(/^(\d+(?:\.\d+)?)?\s*(?:(\d+)\s*\/\s*(\d+))?\s*(mm|in|inch|inches|"|”)?$/);
  if (!m || (!m[1] && !m[2])) return undefined;
  let v: number;
  if (m[2]) {
    if (!+m[3]) return undefined;
    v = (m[1] ? +m[1] : 0) + +m[2] / +m[3];
    if (m[1] && !m[4]) return undefined; // "1 1/2" with no unit
  } else v = +m[1];
  const inch = m[4] && m[4] !== "mm" || (m[2] && !m[4]);
  const mm = inch ? v * 25.4 : v;
  return mm > 0 && mm < 1000 ? Math.round(mm * 1e6) / 1e6 : undefined;
}

/** A thickness to show: its inches when it is a whole number of 64ths, else mm. */
export const showThickness = (mm: number) => inches(mm) || `${Math.round(mm * 1000) / 1000} mm`;
