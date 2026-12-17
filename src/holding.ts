// Workholding: clamps, screws and fixtures, as no-go zones on every sheet of a job. Kept for good in a library of its
// own (cutting doesn't change it, and it is for any material), measured from the sheet's corner. Made from a drawing
// (DXF or SVG: its closed shapes) or typed in (rectangles and circles).
import type { Loop, Zone } from "nest-pack";
import { defaultOptions, importDrawing, kindOf, readDrawing } from "./import/index.ts";
import { toLoop } from "./import/parts.ts";

/** One zone of a workholding entry, with what it is in words ("Rectangle 40 × 20 at 10, 10"). */
export interface HoldItem { label: string; zone: Zone }

/** An entry of the workholding library. */
export interface Holding {
  id: string;
  name: string;
  items: HoldItem[];
  updated: number;
  /** The drawing it was made from, if any. */
  from?: string;
}

/** An entry as a job keeps it: its zones (on every sheet). */
export interface JobHolding { id: string; name: string; zones: Zone[] }

const r3 = (v: number) => Math.round(v * 1000) / 1000;
const num = (v: number) => String(r3(v));

/**
 * An item's words with its numbers (mm, as kept) in another unit: `say` writes one number, `unit` names the unit at
 * the end ("Rectangle 2 × 0.5 at 1, 1 in"). Words in another form are kept as they are.
 */
export function itemLabel(label: string, say: (mm: number) => string, unit: string): string {
  const n = String.raw`(-?\d+(?:\.\d+)?)`;
  const box = label.match(new RegExp(`^(Rectangle|Shape) ${n} × ${n} at ${n}, ${n}$`));
  if (box) return `${box[1]} ${say(+box[2])} × ${say(+box[3])} at ${say(+box[4])}, ${say(+box[5])} ${unit}`;
  const circle = label.match(new RegExp(`^Circle ⌀${n} at ${n}, ${n}$`));
  if (circle) return `Circle ⌀${say(+circle[1])} at ${say(+circle[2])}, ${say(+circle[3])} ${unit}`;
  return label;
}

/** A rectangle from its corner nearest the sheet's corner (x, y) and its size. */
export function rectItem(x: number, y: number, w: number, h: number): HoldItem {
  return { label: `Rectangle ${num(w)} × ${num(h)} at ${num(x)}, ${num(y)}`, zone: { outline: [x, y, 0, x + w, y, 0, x + w, y + h, 0, x, y + h, 0] } };
}

/** A circle from its middle and its diameter: two half turns, counter-clockwise. */
export function circleItem(cx: number, cy: number, d: number): HoldItem {
  const r = d / 2;
  return { label: `Circle ⌀${num(d)} at ${num(cx)}, ${num(cy)}`, zone: { outline: [cx + r, cy, 1, cx - r, cy, 1] } };
}

/** A layer that is the sheet itself: the drawing's zones are measured from its corner. */
const isSheetLayer = (name: string) => /^(sheets?|sheet-?edges?|stock|border|bed)$/.test(name.trim().toLowerCase().replace(/[\s_]+/g, "-"));

/** A loop moved by (dx, dy): its points, and a spline's control points (x, y pairs). */
const moved = (loop: Loop, dx: number, dy: number): Loop => loop.map((v, i) => {
  if (typeof v !== "number") return { ...v, points: v.points.map((p, k) => r3(p + (k % 2 ? dy : dx))) };
  return i % 3 === 0 ? r3(v + dx) : i % 3 === 1 ? r3(v + dy) : v;
});

/**
 * A drawing's zones: each closed shape, with its holes, measured from the drawing's origin, or from the lower left
 * corner of the shape on a layer named sheet (or stock, border, bed), which isn't a zone itself. Throws a sentence for
 * the user.
 */
export function itemsFromDrawing(name: string, data: string | Uint8Array): { items: HoldItem[]; origin: "sheet" | "drawing" } {
  const text = typeof data === "string" ? data : "";
  const kind = kindOf(name, text);
  if (kind !== "dxf" && kind !== "svg") throw new Error(`"${name}" isn't a DXF or SVG drawing.`);
  const d = readDrawing(name, data);
  const o = defaultOptions(d, kind);
  // (apart: drawn with the rest, everything inside the sheet would be its holes)
  const sheetLayers = d.layers.filter((l) => isSheetLayer(l.name)).map((l) => l.name);
  const sheet = sheetLayers.length ? importDrawing(d, { ...o, layers: sheetLayers }).shapes.sort((a, b) => b.area - a.area)[0] : undefined;
  const r = importDrawing(d, { ...o, layers: d.layers.filter((l) => !isSheetLayer(l.name)).map((l) => l.name) });
  const ox = sheet ? sheet.at.x : 0, oy = sheet ? sheet.at.y : 0;
  const items = r.shapes.map((s): HoldItem => {
    const dx = s.at.x - ox, dy = s.at.y - oy;
    const zone: Zone = { outline: moved(toLoop(s.outline), dx, dy) };
    if (s.holes.length) zone.holes = s.holes.map((h) => moved(toLoop(h), dx, dy));
    return { label: `Shape ${num(s.w)} × ${num(s.h)} at ${num(dx)}, ${num(dy)}`, zone };
  });
  if (!items.length) throw new Error(`"${name}" has no closed shapes${sheet ? " besides the sheet" : ""}.`);
  return { items, origin: sheet ? "sheet" : "drawing" };
}

/** What a job keeps of an entry. */
export const jobHolding = (h: Holding): JobHolding => ({ id: h.id, name: h.name, zones: h.items.map((i) => i.zone) });
