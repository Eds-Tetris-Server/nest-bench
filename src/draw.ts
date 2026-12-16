// Drawing shapes as SVG for the page: the review's preview of a file, and each part's thumbnail.
// (SVG's y points down: every y is turned.)
import type { Loop } from "nest-pack";
import { type Piece, type Pt, arcCentre, splinePoint } from "./import/geom.ts";

const n = (v: number) => +v.toFixed(3);

/** One loop of pieces as path data (y turned), starting with M. */
export function piecesPath(pieces: Piece[], close = true): string {
  if (!pieces.length) return "";
  let d = `M${n(pieces[0].a.x)} ${n(-pieces[0].a.y)}`;
  for (const p of pieces) {
    if (p.kind === "line") d += `L${n(p.b.x)} ${n(-p.b.y)}`;
    else if (p.kind === "arc") {
      const { r } = arcCentre(p.a, p.b, p.bulge);
      // (y turned: counterclockwise becomes SVG's sweep 0)
      d += `A${n(r)} ${n(r)} 0 ${Math.abs(p.bulge) > 1 ? 1 : 0} ${p.bulge > 0 ? 0 : 1} ${n(p.b.x)} ${n(-p.b.y)}`;
    } else {
      const count = Math.max(16, (p.spline.points.length / 2) * 12);
      for (let i = 1; i <= count; i++) { const q = splinePoint(p.spline, i / count); d += `L${n(q.x)} ${n(-q.y)}`; }
    }
  }
  return close ? d + "Z" : d;
}

/** A nest-layout loop (x, y, edge triples) as pieces. */
export function loopPieces(loop: Loop): Piece[] {
  const pts: { at: Pt; edge: Loop[number] }[] = [];
  for (let i = 0; i < loop.length; i += 3) pts.push({ at: { x: loop[i] as number, y: loop[i + 1] as number }, edge: loop[i + 2] });
  return pts.map(({ at, edge }, i): Piece => {
    const b = pts[(i + 1) % pts.length].at;
    if (typeof edge === "number") return edge === 0 ? { kind: "line", a: at, b } : { kind: "arc", a: at, b, bulge: edge };
    return { kind: "spline", a: at, b, spline: edge };
  });
}

/** A part's thumbnail: its outline and holes, filled even-odd, fitting a box `size` px wide. */
export function thumbnail(outline: Piece[], holes: Piece[][], w: number, h: number, size = 56, colour?: string): string {
  const pad = Math.max(w, h) * 0.04;
  const d = [outline, ...holes].map((l) => piecesPath(l)).join("");
  return `<svg class="thumb" width="${size}" height="${size}" viewBox="${n(-pad)} ${n(-h - pad)} ${n(w + 2 * pad)} ${n(h + 2 * pad)}" ` +
    `role="img" aria-hidden="true"><path fill-rule="evenodd" vector-effect="non-scaling-stroke"${fillOf(colour)} d="${d}"/></svg>`;
}

/** A part's own colour (its filament's) as an SVG fill, when it has one: the page's CSS draws the rest. */
export function fillOf(colour?: string): string {
  return colour && /^#[0-9a-f]{6}$/i.test(colour) ? ` fill="${colour}"` : "";
}
