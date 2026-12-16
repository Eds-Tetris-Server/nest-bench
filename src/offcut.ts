// A sheet "as cut": the area its parts used, as one no-go zone for the next job on it. Not each part's outline (the gaps
// between parts are too small to use, and many zones slow the packing) and not one rectangle (a ragged edge leaves
// good material): a rough outline of where the used part of the sheet ends. nest-pack presses parts along the sheet's
// long edge, so the used part starts there; across the sheet, in bands, the zone reaches as far as the parts do.
import type { Loop, Zone } from "nest-pack";
import { arcPoint } from "./import/geom.ts";

/** A placed loop on the sheet, as nest-pack's checkLayout gives it: points, each with the bulge of the piece from it. */
type PlacedLoop = { x: number; y: number; b: number }[];

export interface UsedArea {
  /** The zone (sheet frame), reaching past the sheet's edges where it meets them. */
  zone: Zone;
  /** Share of the sheet's area inside it, 0 to 1. */
  used: number;
}

/**
 * The rough used area of one sheet: its parts' outlines, and the no-go zones it had already (a sheet cut before).
 * `step`: the width of the bands across the sheet, mm (default: a 40th of the sheet's short side, at least 5 mm).
 */
export function usedArea(sheet: { width: number; height: number }, parts: PlacedLoop[], zones: Zone[] = [], step?: number): UsedArea | null {
  const tall = sheet.height > sheet.width;
  // a: along the packing (from the edge the parts are pressed to), s: across it
  const along = tall ? sheet.height : sheet.width, across = tall ? sheet.width : sheet.height;
  const toAS = (x: number, y: number) => (tall ? { a: y, s: x } : { a: x, s: y });
  step ??= Math.max(5, across / 40);
  const n = Math.max(1, Math.ceil(across / step - 1e-9));
  const band = across / n;
  const far = new Array<number>(n).fill(-Infinity);
  const put = (a: number, s: number) => {
    if (s < -1e-9 || s > across + 1e-9) return;
    const i = Math.min(n - 1, Math.max(0, Math.floor(s / band)));
    if (a > far[i]) far[i] = Math.min(a, along);
  };

  // parts: points along every edge, closer together than half a band across, so each band an edge crosses gets one
  for (const loop of parts) {
    for (let k = 0; k < loop.length; k++) {
      const p = loop[k], q = loop[(k + 1) % loop.length];
      const count = p.b ? 24 : Math.max(1, Math.ceil(Math.abs(toAS(q.x, q.y).s - toAS(p.x, p.y).s) / (band / 2)));
      for (let j = 0; j <= count; j++) {
        const pt = p.b ? arcPoint(p, q, p.b, j / count) : { x: p.x + ((q.x - p.x) * j) / count, y: p.y + ((q.y - p.y) * j) / count };
        const { a, s } = toAS(pt.x, pt.y);
        put(a, s);
      }
    }
  }
  // zones it had: how far each reaches at the middle of each band (a scan line, so a zone made here comes back the same)
  for (const z of zones) {
    const pts: { a: number; s: number }[] = [];
    for (let k = 0; k < z.outline.length; k += 3) pts.push(toAS(z.outline[k] as number, z.outline[k + 1] as number));
    for (let i = 0; i < n; i++) {
      const s = (i + 0.5) * band;
      for (let k = 0; k < pts.length; k++) {
        const p = pts[k], q = pts[(k + 1) % pts.length];
        if ((p.s > s) === (q.s > s)) continue;
        const a = p.a + ((q.a - p.a) * (s - p.s)) / (q.s - p.s);
        if (a > far[i]) far[i] = Math.min(a, along);
      }
    }
  }
  if (far.every((a) => a === -Infinity)) return null;

  // a band no part reaches between two that are reached is closed over (a notch a band wide is no use)
  const reach = far.map((a) => Math.max(0, a));
  const filled = reach.map((a, i) => Math.max(a, Math.min(reach[i - 1] ?? 0, reach[i + 1] ?? 0)));

  // the outline: from past the sheet's edge, along each band's reach, back (counterclockwise in a, s)
  const up = (v: number) => Math.ceil(v * 100) / 100;
  const pts: [number, number][] = [[-1, -1]];
  for (let i = 0; i < n; i++) {
    const a = up(filled[i]), s0 = i === 0 ? -1 : +(i * band).toFixed(3), s1 = i === n - 1 ? across + 1 : +((i + 1) * band).toFixed(3);
    if (pts.length > 1 && pts[pts.length - 1][0] === a) pts[pts.length - 1] = [a, s1];
    else pts.push([a, s0], [a, s1]);
  }
  pts.push([-1, across + 1]);
  const outline: Loop = [];
  for (const [a, s] of pts) { if (tall) outline.push(s, a, 0); else outline.push(a, s, 0); }
  const used = filled.reduce((t, a) => t + Math.min(a, along) * band, 0) / (along * across);
  return { zone: { outline }, used };
}
