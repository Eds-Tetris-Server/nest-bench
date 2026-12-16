// A STEP plate in words, for the review: its size and thickness, how it lay in the file, its holes and half pockets,
// which side up, and where its outline came from.
import type { Plate } from "./index.ts";

const num = (x: number) => String(+x.toFixed(3));

/** A thickness in inches, when it is a 64th of one (sheet sizes outside Europe): 6.35 → 1/4". */
export function inches(mm: number): string {
  const n = (mm / 25.4) * 64, k = Math.round(n);
  if (!k || Math.abs(n - k) * (25.4 / 64) > 0.002) return "";
  let a = k, b = 64;
  while (a % 2 === 0 && b > 1) { a /= 2; b /= 2; }
  const whole = Math.floor(a / b), rest = a % b;
  return `${whole ? whole + (rest ? " " : "") : ""}${rest ? `${rest}/${b}` : ""}"`;
}

/** How the plate lay in the file: its up (the side facing up once laid flat) along a file axis, or at an angle. */
function lay(up: number[]): string {
  const axis = [0, 1, 2].reduce((m, i) => (Math.abs(up[i]) > Math.abs(up[m]) ? i : m), 0);
  if (Math.abs(up[axis]) < 1 - 1e-6) return "In the file: at an angle (laid flat on its largest face).";
  const name = "XYZ"[axis], sign = up[axis] > 0 ? "+" : "−";
  if (axis === 2) return up[2] > 0 ? "In the file: lying flat, as it is cut." : "In the file: lying flat, upside down (turned over to lie on its largest face).";
  return `In the file: standing up, its face along ${sign}${name} (laid down on it).`;
}

/** The lines the review shows for a plate. */
export function describePlate(p: Plate): string[] {
  if (p.error || !p.part) return [`Not a part: ${p.error ?? "couldn't be read"}.`];
  const part = p.part, f = p.facts;
  const lines: string[] = [];
  const inch = inches(part.t ?? 0);
  lines.push(`${num(part.w)} × ${num(part.h)} mm, ${num(part.t ?? 0)} mm thick${inch ? ` (${inch})` : ""}.`);
  if (p.flat) lines.push(lay(p.flat.up));
  const holes = part.holes?.length ?? 0;
  const pockets = f?.pockets ?? [];
  // a floor is a flat face: mostly one per pocket (a pocket over two levels has two)
  const where = pockets.map((k) => `${k.floors} at ${num(k.depth / 1000)} mm deep from the ${k.side}`);
  lines.push(`${holes ? `${holes} hole${holes > 1 ? "s" : ""} through` : "No holes through"}. ` +
    (f ? (pockets.length ? `Half pockets: ${where.join("; ")}.` : "No half pockets.") : ""));
  if (part.up === "any") lines.push("Either side up: may be turned over.");
  else {
    const why = [
      pockets.length && new Set(pockets.map((k) => k.side)).size === 1 ? `pockets on the ${pockets[0].side} only` : pockets.length ? "pockets on both sides, not alike" : "",
      f?.slanted ? `${f.slanted} slanted face${f.slanted > 1 ? "s" : ""} (chamfers, countersinks)` : "",
    ].filter(Boolean);
    lines.push(`One side up${why.length ? `: ${why.join(", ")}` : f ? ": curved faces that aren't upright (rounds, countersinks)" : ""}.`);
  }
  if (f?.outline === "cut" || p.exact === false)
    lines.push(f?.outline === "cut" ? "Outline: where it is cut at half the thickness (its sides aren't straight up)." : "Outline: its box only (the outline couldn't be traced).");
  return lines;
}
