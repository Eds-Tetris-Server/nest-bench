// Parts that can't go on the sheet at any angle they may take, found before nesting. With parts in holes, nest-pack
// (v0.9.3) fills holes before it knows a host fits: small parts put in a too-big part's holes are lost with it (a job
// of 1/8" plates lost 38 copies in 8 such hosts). So they are left out of the nest and listed as too big, as nest-pack
// would list them.
//
// Only a part that surely can't fit is left out: its outline's points (the ends of its pieces, which lie on it) span
// no more than the outline does, so when even they don't fit, the part doesn't.
import type { ExportData, Part } from "nest-pack";

type P = [number, number];

/** The points of a nest-layout loop that lie on it: each piece's start ([x, y, edge] triples). */
function loopPoints(loop: unknown[]): P[] {
  const out: P[] = [];
  for (let i = 0; i + 1 < loop.length; i += 3) if (typeof loop[i] === "number" && typeof loop[i + 1] === "number") out.push([loop[i] as number, loop[i + 1] as number]);
  return out;
}

/** The convex hull, counterclockwise (Andrew's monotone chain). */
function hull(points: P[]): P[] {
  const p = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const cross = (o: P, a: P, b: P) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: P[] = [], upper: P[] = [];
  for (const q of p) { while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop(); lower.push(q); }
  for (const q of [...p].reverse()) { while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop(); upper.push(q); }
  return lower.slice(0, -1).concat(upper.slice(0, -1));
}

/** The narrowest the points get, over every direction (rotating calipers: the narrowest is across one of the hull's edges). */
function minWidth(h: P[]): number {
  if (h.length < 3) return 0;
  let best = Infinity;
  for (let i = 0; i < h.length; i++) {
    const a = h[i], b = h[(i + 1) % h.length];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (!len) continue;
    let far = 0;
    for (const q of h) far = Math.max(far, Math.abs((b[0] - a[0]) * (q[1] - a[1]) - (b[1] - a[1]) * (q[0] - a[0])) / len);
    best = Math.min(best, far);
  }
  return best;
}

/** The points' box turned by an angle (degrees): its width and height. */
function spanAt(points: P[], degrees: number): P {
  const r = (degrees * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r);
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const [x, y] of points) {
    const u = c * x - s * y, v = s * x + c * y;
    x0 = Math.min(x0, u); x1 = Math.max(x1, u); y0 = Math.min(y0, v); y1 = Math.max(y1, v);
  }
  return [x1 - x0, y1 - y0];
}

const TOLERANCE = 0.01; // mm

/** The part surely fits on no sheet of these settings at any angle it may take (turned over or not: the same span). */
export function surelyTooBig(part: Part, settings: ExportData["settings"]): boolean {
  const s = settings.sheet, w = s.width - 2 * s.margin + TOLERANCE, h = s.height - 2 * s.margin + TOLERANCE;
  const points = loopPoints(part.outline as unknown[]);
  if (points.length < 3) return false;
  const angles = part.angles ?? (settings.grain ? undefined : null);
  // with grain and no angles of its own, which angles a part may take is nest-pack's call: left to it
  if (angles === undefined) return false;
  if (angles === null) return minWidth(hull(points)) > Math.min(w, h);
  return angles.every((a) => { const [x, y] = spanAt(points, a); return x > w || y > h; });
}

/** The export without the parts that surely fit on no sheet, and their ids. */
export function withoutTooBig(e: ExportData): { e: ExportData; tooBig: string[] } {
  const tooBig = e.parts.filter((p) => surelyTooBig(p, e.settings)).map((p) => p.id);
  if (!tooBig.length) return { e, tooBig };
  const out = new Set(tooBig);
  return { e: { ...e, parts: e.parts.filter((p) => !out.has(p.id)) }, tooBig };
}
