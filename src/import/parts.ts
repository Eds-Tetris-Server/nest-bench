// Closed contours into parts: a contour inside an even number of others is a part's outline, inside an odd number a
// hole of the one around it (so a part lying in another part's hole is a part of its own). Each part is moved so its
// box (on the true curves) starts at (0, 0), its outline counterclockwise and its holes clockwise, as nest-layout wants.
import type { Loop, Part } from "nest-pack";
import { type Mat, type Piece, type Pt, loopArea, pieceBox, pieceLength, pieceSamples, reversePiece, transformPiece, translate } from "./geom.ts";

export interface ShapeLoop { pieces: Piece[]; area: number; poly: Pt[]; box: { x0: number; y0: number; x1: number; y1: number } }

function polyBox(poly: Pt[]) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of poly) { x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y); }
  return { x0, y0, x1, y1 };
}
const overlap = (a: ShapeLoop["box"], b: ShapeLoop["box"]) => a.x0 <= b.x1 && b.x0 <= a.x1 && a.y0 <= b.y1 && b.y0 <= a.y1;

/** A part as imported: its loops in its own frame (box from 0, 0), and the numbers the review and the merging use. */
export interface Shape {
  outline: Piece[];
  holes: Piece[][];
  w: number;
  h: number;
  /** mm², the holes taken off. */
  area: number;
  perimeter: number;
  /** Where it was in the drawing (mm): its own (0, 0) there. */
  at: Pt;
  /** Its area's middle, and its xy moment about it, for telling mirror images apart. */
  centre: Pt;
  ixy: number;
  layers: string[];
  /** Thickness, mm (a plate's, from a STEP). */
  t?: number;
  /** Its name in the file, when the file gives one (a DXF block it was inserted from). */
  name?: string;
  /** Its colour in the file (a STEP body's), for the previews: not what it is made of. */
  colour?: string;
  /** What it is made of, when the file says (a slicer 3MF's filament): parts of different materials never merge. */
  material?: Material;
  /** The block it was inserted from: shapes from one block are copies of one part, whichever way each lies. */
  block?: string;
  /** Height, mm (a print's, from a mesh): shown, not nested by. */
  height?: number;
  /** A mesh body's move from its file (mm) to the part's frame: 3 x 4, rows x, y, z. */
  move?: number[];
  /** Whether it may be turned over, when the file says (a print may not). */
  up?: "any" | "fixed";
  /** The importer has selected the face shown on top. Independent of in-plane angles. */
  topAssigned?: boolean;
  /** Its check as Sheet layout writes it (a STEP's plate), kept instead of nest-bench's own. */
  check?: string;
  /** A STEP's plate: its body in the file, and its move from the file to the part's frame (3 x 4, rows x, y, z; mm). */
  step?: { body: number; flat: number[] };
}

/** The loop as points, for telling what lies inside what and for the moments: a quarter of pieceSamples' density
 * (8 points per spline span and degree, an arc's every 4°) is plenty for both, and big layouts have many curves. */
/** A part's material: its name, and its colour (#rrggbb) and kind (PLA, ...) when known. "mixed" when a print uses
 * several filaments (it has its own plates: none of them is its colour). */
export interface Material { name: string; colour?: string; kind?: string }

function polygon(pieces: Piece[]): Pt[] {
  const out: Pt[] = [];
  for (const p of pieces) out.push(...pieceSamples(p, 0.25));
  return out;
}

/** A polygon's edges sorted into horizontal bands, so a point test looks only at the edges at its height. */
interface Banded { y0: number; h: number; bands: number[][] }
const banded = new WeakMap<Pt[], Banded>();
function bandsOf(poly: Pt[]): Banded {
  let b = banded.get(poly);
  if (!b) {
    let y0 = Infinity, y1 = -Infinity;
    for (const p of poly) { y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y); }
    const n = Math.max(1, Math.min(256, Math.floor(poly.length / 8))), h = (y1 - y0) / n || 1;
    const bands: number[][] = Array.from({ length: n }, () => []);
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const lo = Math.max(0, Math.floor((Math.min(poly[i].y, poly[j].y) - y0) / h)), hi = Math.min(n - 1, Math.floor((Math.max(poly[i].y, poly[j].y) - y0) / h));
      for (let k = lo; k <= hi; k++) bands[k].push(i);
    }
    b = { y0, h, bands };
    banded.set(poly, b);
  }
  return b;
}

function inside(p: Pt, poly: Pt[]): boolean {
  let c = false;
  if (poly.length < 64) {
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const a = poly[i], b = poly[j];
      if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) c = !c;
    }
    return c;
  }
  const { y0, h, bands } = bandsOf(poly);
  const k = Math.floor((p.y - y0) / h);
  if (k < 0 || k >= bands.length) return false;
  for (const i of bands[k]) {
    const a = poly[i], b = poly[(i + poly.length - 1) % poly.length];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) c = !c;
  }
  return c;
}

/** Whether loop a lies inside loop b: most of a's points are (a point on b's edge, where they touch, can go either way). */
function within(a: ShapeLoop, b: ShapeLoop): boolean {
  if (Math.abs(a.area) >= Math.abs(b.area)) return false;
  // (inside needs its box inside the other's, give or take where they touch)
  const e = 1e-6 * Math.max(b.box.x1 - b.box.x0, b.box.y1 - b.box.y0, 1);
  if (a.box.x0 < b.box.x0 - e || a.box.y0 < b.box.y0 - e || a.box.x1 > b.box.x1 + e || a.box.y1 > b.box.y1 + e) return false;
  const step = Math.max(1, Math.floor(a.poly.length / 15));
  let yes = 0, all = 0;
  for (let i = 0; i < a.poly.length; i += step) { all++; if (inside(a.poly[i], b.poly)) yes++; }
  return yes * 2 > all;
}

export function reverseLoop(pieces: Piece[]): Piece[] {
  return pieces.slice().reverse().map(reversePiece);
}

function boxOf(pieces: Piece[]) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of pieces) {
    const b = pieceBox(p);
    x0 = Math.min(x0, b.x0); y0 = Math.min(y0, b.y0); x1 = Math.max(x1, b.x1); y1 = Math.max(y1, b.y1);
  }
  return { x0, y0, x1, y1 };
}

/** Area-weighted middle and the xy product moment about it, from the loops' polygons (holes counted negative). */
function moments(loops: Pt[][]): { centre: Pt; ixy: number } {
  let A = 0, cx = 0, cy = 0, sxy = 0;
  for (const poly of loops) {
    for (let i = 0; i < poly.length; i++) {
      const p = poly[i], q = poly[(i + 1) % poly.length];
      const c = p.x * q.y - q.x * p.y;
      A += c / 2;
      cx += ((p.x + q.x) * c) / 6;
      cy += ((p.y + q.y) * c) / 6;
      sxy += ((p.x * q.y + 2 * p.x * p.y + 2 * q.x * q.y + q.x * p.y) * c) / 24;
    }
  }
  if (!A) return { centre: { x: 0, y: 0 }, ixy: 0 };
  const centre = { x: cx / A, y: cy / A };
  return { centre, ixy: sxy - A * centre.x * centre.y };
}

/** A block's name as a part's: nest-pack's DXF writes "P5 Plate_ Alu_ Gearbox Back" for "Plate, Alu, Gearbox Back". */
export function blockName(name: string): string {
  const m = /^P\d+ (.+)$/.exec(name);
  // (nest-pack writes < > / \ " : ; ? * | = ` and commas as "_": "Plate_ Alu_ Gear" was "Plate, Alu, Gear"; a lone
  // " _ " could have been anything, so it stays)
  return m ? m[1].replace(/(\S)_ /g, "$1, ") : name;
}

/** nest-pack's DXF writes a copy it turned over as its mirror image, its block named "... (turned over)". */
const TURNED = " (turned over)";

/** The shape turned over (a half turn about its upright middle line): what was drawn turned over, as it is. */
export function turnOver(s: Shape): Shape {
  const m: Mat = [-1, 0, 0, 1, s.w, 0];
  const flip = (loop: Piece[]) => reverseLoop(loop.map((p) => transformPiece(p, m)));
  return { ...s, outline: flip(s.outline), holes: s.holes.map(flip), centre: { x: s.w - s.centre.x, y: s.centre.y }, ixy: -s.ixy };
}

export interface ShapesResult { shapes: Shape[]; tiny: number; crossing: number }

/**
 * Closed contours (mm) into parts. Loops of no area (under 1e-6 mm²) are dropped and counted. A loop is a part's
 * outline or a hole by how deep it lies (outside, inside one, inside two...), unless its `role` says (from its layer).
 */
export function shapes(contours: { pieces: Piece[]; layers: string[]; blocks?: string[]; role?: "outline" | "hole" }[]): ShapesResult {
  let tiny = 0;
  const loops: (ShapeLoop & { layers: string[]; blocks?: string[]; role?: "outline" | "hole" })[] = [];
  for (const c of contours) {
    const area = loopArea(c.pieces);
    if (Math.abs(area) < 1e-6) { tiny++; continue; }
    const poly = polygon(c.pieces);
    loops.push({ pieces: c.pieces, area, poly, box: polyBox(poly), layers: c.layers, blocks: c.blocks, role: c.role });
  }
  // biggest first, so a loop's parent (the smallest loop around it) is already placed when it comes
  loops.sort((a, b) => Math.abs(b.area) - Math.abs(a.area));
  // a grid over the drawing: each cell lists the loops whose box covers it, in order (so bigger ones first)
  let gx0 = Infinity, gy0 = Infinity, gx1 = -Infinity, gy1 = -Infinity;
  for (const l of loops) { gx0 = Math.min(gx0, l.box.x0); gy0 = Math.min(gy0, l.box.y0); gx1 = Math.max(gx1, l.box.x1); gy1 = Math.max(gy1, l.box.y1); }
  const G = Math.max(1, Math.min(128, Math.ceil(Math.sqrt(loops.length)))), cw = (gx1 - gx0) / G || 1, ch = (gy1 - gy0) / G || 1;
  const cells: number[][] = Array.from({ length: G * G }, () => []);
  const span = (b: ShapeLoop["box"]) => [
    Math.max(0, Math.min(G - 1, Math.floor((b.x0 - gx0) / cw))), Math.max(0, Math.min(G - 1, Math.floor((b.y0 - gy0) / ch))),
    Math.max(0, Math.min(G - 1, Math.floor((b.x1 - gx0) / cw))), Math.max(0, Math.min(G - 1, Math.floor((b.y1 - gy0) / ch))),
  ];
  const parent: number[] = [], isOutline: boolean[] = [];
  loops.forEach((l, i) => {
    let best = -1;
    // a loop around this one covers the cell its box's corner is in: the latest such (the smallest) that holds it
    const [cx, cy] = span(l.box), cell = cells[cy * G + cx];
    for (let k = cell.length - 1; k >= 0; k--) if (within(l, loops[cell[k]])) { best = cell[k]; break; }
    const [x0, y0, x1, y1] = span(l.box);
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) cells[y * G + x].push(i);
    parent.push(best);
    isOutline.push(l.role ? l.role === "outline" : best < 0 || !isOutline[best]);
  });
  // a hole belongs to the nearest outline around it (none: it is dropped)
  const owner = loops.map((_, i) => { let a = parent[i]; while (a >= 0 && !isOutline[a]) a = parent[a]; return a; });
  // Loops that cross each other: neither inside the other, but some points of one inside it.
  let crossing = 0;
  for (let i = 0; i < loops.length; i++) {
    const near = new Set<number>();
    const [x0, y0, x1, y1] = span(loops[i].box);
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) for (const j of cells[y * G + x]) { if (j >= i) break; near.add(j); }
    for (const j of near) {
      if (!overlap(loops[i].box, loops[j].box)) continue;
      let anc = parent[i];
      while (anc >= 0 && anc !== j) anc = parent[anc];
      if (anc === j) continue;
      const step = Math.max(1, Math.floor(loops[i].poly.length / 15));
      let yes = 0, all = 0;
      for (let k = 0; k < loops[i].poly.length; k += step) { all++; if (inside(loops[i].poly[k], loops[j].poly)) yes++; }
      if (yes >= 2 && all - yes >= 2) { crossing++; break; }
    }
  }

  const holesOf = new Map<number, number[]>();
  owner.forEach((o, j) => { if (o >= 0 && !isOutline[j]) { const l = holesOf.get(o); if (l) l.push(j); else holesOf.set(o, [j]); } });
  const out: Shape[] = [];
  loops.forEach((l, i) => {
    if (!isOutline[i]) return;
    const outline = l.area > 0 ? l.pieces : reverseLoop(l.pieces);
    const holeLoops = (holesOf.get(i) ?? []).map((j) => loops[j]);
    const holes = holeLoops.map((h) => (h.area < 0 ? h.pieces : reverseLoop(h.pieces)));
    const box = boxOf(outline);
    const move = translate(-box.x0, -box.y0);
    const o = outline.map((p) => transformPiece(p, move));
    const hs = holes.map((h) => h.map((p) => transformPiece(p, move)));
    const area = Math.abs(l.area) - holeLoops.reduce((s, h) => s + Math.abs(h.area), 0);
    const perimeter = [o, ...hs].reduce((s, loop) => s + loop.reduce((t, p) => t + pieceLength(p), 0), 0);
    const { centre, ixy } = moments([polygon(o), ...hs.map(polygon)]);
    const layers = new Set([...l.layers, ...holeLoops.flatMap((h) => h.layers)]);
    const blocks = new Set([...(l.blocks ?? []), ...holeLoops.flatMap((h) => h.blocks ?? [])]);
    const named = blocks.size === 1 ? blockName([...blocks][0]) : undefined;
    const turned = named?.endsWith(TURNED);
    const block = blocks.size === 1 ? [...blocks][0].replace(/ \(turned over\)$/, "") : undefined;
    out.push((turned ? turnOver : (x: Shape) => x)({
      ...(named ? { name: turned ? named.slice(0, -TURNED.length) : named, block } : {}),
      outline: o, holes: hs, w: box.x1 - box.x0, h: box.y1 - box.y0, area, perimeter,
      at: { x: box.x0, y: box.y0 }, centre, ixy, layers: [...layers],
    }));
  });
  return { shapes: out, tiny, crossing };
}

/** A part made elsewhere (a STEP's plate, by Nest's rules): its loops as they are, in its own frame, w by h. */
export function plateShape(outline: Piece[], holes: Piece[][], w: number, h: number, name: string): Shape {
  const area = Math.abs(loopArea(outline)) - holes.reduce((s, l) => s + Math.abs(loopArea(l)), 0);
  const perimeter = [outline, ...holes].reduce((s, loop) => s + loop.reduce((t, p) => t + pieceLength(p), 0), 0);
  const { centre, ixy } = moments([polygon(outline), ...holes.map(polygon)]);
  return { name, outline, holes, w, h, area, perimeter, at: { x: 0, y: 0 }, centre, ixy, layers: [name] };
}

/** Whether two shapes are the same part as drawn (not turned): same size, area, length of edge, holes and middle. */
export function sameShape(a: Shape, b: Shape): boolean {
  const near = (x: number, y: number, abs: number, rel = 0) => Math.abs(x - y) <= abs + rel * Math.max(Math.abs(x), Math.abs(y));
  return a.holes.length === b.holes.length && near(a.w, b.w, 0.01) && near(a.h, b.h, 0.01) &&
    near(a.area, b.area, 0.01, 1e-5) && near(a.perimeter, b.perimeter, 0.01, 1e-5) &&
    near(a.centre.x, b.centre.x, 0.01) && near(a.centre.y, b.centre.y, 0.01) &&
    near(a.ixy, b.ixy, 1, 1e-4) && near(a.height ?? 0, b.height ?? 0, 0.01) &&
    a.material?.name === b.material?.name;
}

// ---------------------------------------------------------------- to nest-layout

const r6 = (v: number) => Math.round(v * 1e6) / 1e6;

/** A loop of pieces as nest-layout writes it: x, y, edge triples (FORMAT.md, Loops). */
export function toLoop(pieces: Piece[]): Loop {
  const out: Loop = [];
  for (const p of pieces) {
    out.push(r6(p.a.x), r6(p.a.y));
    if (p.kind === "line") out.push(0);
    else if (p.kind === "arc") out.push(r6(p.bulge));
    else {
      const s = p.spline;
      const sp: Exclude<Loop[number], number> = { degree: s.degree, knots: s.knots.map((k) => Math.round(k * 1e9) / 1e9), points: s.points.map(r6) };
      if (s.weights) sp.weights = s.weights.map((w) => Math.round(w * 1e9) / 1e9);
      out.push(sp);
    }
  }
  return out;
}

/** A short text that changes when the shape does (nest-layout's `check`): box and area, then a hash of the loops. */
function checkText(s: Shape, loops: Loop[]): string {
  let h = 0x811c9dc5;
  const text = JSON.stringify(loops);
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return `${Math.round(s.w * 1000)},${Math.round(s.h * 1000)},${Math.round(s.area * 100)},${h.toString(16).padStart(8, "0")}`;
}

export interface PartOptions { id: string; copies: number; up: "any" | "fixed"; angles?: number[]; t?: number }

export function toPart(s: Shape, o: PartOptions): Part {
  const outline = toLoop(s.outline);
  const holes = s.holes.map(toLoop);
  const part: Part = {
    id: o.id, copies: o.copies, w: r6(s.w), h: r6(s.h), up: s.up ?? o.up,
    check: s.check ?? checkText(s, [outline, ...holes]), outline,
  };
  if (holes.length) part.holes = holes;
  if (o.angles) part.angles = o.angles;
  const t = o.t ?? s.t;
  if (t !== undefined) part.t = t;
  return part;
}
