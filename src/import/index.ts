// Files into parts: read (DXF or SVG), keep the chosen layers, scale to mm, join the pieces into contours, and the closed
// contours into parts. Every choice the review offers is an option here, so a job can be imported again with others.
import { type ChainResult, type Contour, chain } from "./chain.ts";
import { type Drawing, readDxf } from "./dxf.ts";
import { type Mat, scale, transformPiece } from "./geom.ts";
import { type Shape, sameShape, shapes } from "./parts.ts";
import { readSvg } from "./svg.ts";
import { flatten, read3mf, readObj, readStl } from "./mesh.ts";

export type { Drawing } from "./dxf.ts";
export type { Shape } from "./parts.ts";
export type { Contour } from "./chain.ts";

export type Kind = "dxf" | "svg" | "stl" | "obj" | "3mf";

/** Kinds read as bytes, not text. */
export const BINARY: Kind[] = ["stl", "3mf"];
export const MESH: Kind[] = ["stl", "obj", "3mf"];

export function kindOf(name: string, text: string): Kind | null {
  const ext = name.toLowerCase().split(".").pop();
  if (ext === "dxf" || ext === "svg" || ext === "stl" || ext === "obj" || ext === "3mf") return ext;
  const head = text.slice(0, 2000).trimStart();
  if (/^0\s*\r?\n\s*SECTION/.test(head)) return "dxf";
  if (head.startsWith("<") && /<svg[\s>]/.test(head)) return "svg";
  return null;
}

/** A file read: text for DXF, SVG and OBJ, bytes for STL and 3MF. */
export function readDrawing(name: string, data: string | Uint8Array): Drawing {
  const text = typeof data === "string" ? data : "";
  const kind = kindOf(name, text);
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  const base = name.replace(/\.[^.]*$/, "");
  if (kind === "dxf") return readDxf(typeof data === "string" ? data : new TextDecoder().decode(data));
  if (kind === "svg") return readSvg(typeof data === "string" ? data : new TextDecoder().decode(data));
  if (kind === "stl" || kind === "obj" || kind === "3mf") {
    const m = kind === "stl" ? readStl(bytes, base) : kind === "obj" ? readObj(typeof data === "string" ? data : new TextDecoder().decode(data), base) : read3mf(bytes);
    return { drawn: [], bodies: m.bodies, layers: m.bodies.map((b) => ({ name: b.name, pieces: b.tri.length / 9, off: false })), units: m.units, skipped: {}, problems: m.problems };
  }
  throw new Error(`"${name}" isn't a DXF, SVG, STL, OBJ or 3MF.`);
}

export interface ImportOptions {
  /** mm in one of the drawing's units. */
  mmPerUnit: number;
  /** The layers to take; every layer that isn't off when left out. */
  layers?: string[];
  /** mm: ends this close are joined. 0.005 by default (5 µm). */
  join?: number;
  /** Close each open contour with a straight line from its end to its start. */
  closeOpen?: boolean;
}

export const JOIN = 0.005;

export function defaultOptions(d: Drawing, kind: Kind): ImportOptions {
  return { mmPerUnit: d.units.mmPerUnit ?? (kind === "svg" ? 25.4 / 96 : 1), layers: d.layers.filter((l) => !l.off).map((l) => l.name), join: JOIN };
}

export interface ImportResult extends Omit<ChainResult, "contours"> {
  shapes: Shape[];
  /** Contours that don't close (mm), after joining, and the ones closed by a line when asked. */
  open: Contour[];
  closedByLine: number;
  /** Loops of no area, dropped. */
  tiny: number;
  /** Loops that cross another (neither inside nor outside it): the parts made of them are likely wrong. */
  crossing: number;
  /** Mesh bodies that aren't plates, with why. */
  notPlates: string[];
  /** Mesh bodies whose outline is their rectangle (their bottom and top don't give one). */
  rectangles: string[];
}

/** A body laid flat once per scale: ticking bodies on and off doesn't do it again. */
const flattened = new WeakMap<object, Map<number, ReturnType<typeof flatten>>>();

export function importDrawing(d: Drawing, o: ImportOptions): ImportResult {
  const layers = new Set(o.layers ?? d.layers.filter((l) => !l.off).map((l) => l.name));
  if (d.bodies) {
    const out: Shape[] = [], notPlates: string[] = [], rectangles: string[] = [];
    for (const b of d.bodies) {
      if (!layers.has(b.name)) continue;
      let byUnit = flattened.get(b);
      if (!byUnit) flattened.set(b, (byUnit = new Map()));
      let f = byUnit.get(o.mmPerUnit);
      if (!f) {
        f = flatten(o.mmPerUnit === 1 ? b.tri : b.tri.map((v) => v * o.mmPerUnit), b.name, b.placed);
        byUnit.set(o.mmPerUnit, f);
      }
      if (f.shape) f = { ...f, shape: { ...f.shape } };
      if (f.shape) { out.push(f.shape); if (f.outline === "rectangle") rectangles.push(b.name); }
      else notPlates.push(`${b.name}: ${f.error}`);
    }
    return { shapes: out, open: [], closedByLine: 0, tiny: 0, crossing: 0, duplicates: 0, branches: [], widestJoin: 0, notPlates, rectangles };
  }
  const m: Mat = scale(o.mmPerUnit);
  const drawn = d.drawn.filter((x) => layers.has(x.layer)).map((x) => ({ piece: transformPiece(x.piece, m), layer: x.layer }));
  const c = chain(drawn, o.join ?? JOIN);
  const closed = c.contours.filter((k) => k.closed);
  const open = c.contours.filter((k) => !k.closed);
  let closedByLine = 0;
  if (o.closeOpen) {
    for (const k of open) {
      const a = k.pieces[k.pieces.length - 1].b, b = k.pieces[0].a;
      closed.push({ ...k, pieces: [...k.pieces, { kind: "line", a, b }], closed: true });
      closedByLine++;
    }
  }
  const s = shapes(closed);
  return {
    shapes: s.shapes, open: o.closeOpen ? [] : open, closedByLine, tiny: s.tiny, crossing: s.crossing, notPlates: [], rectangles: [],
    duplicates: c.duplicates, branches: c.branches, widestJoin: c.widestJoin,
  };
}

/** Shapes that are the same part as drawn, gathered: each with how many there are. */
export function gather(list: Shape[]): { shape: Shape; count: number }[] {
  const out: { shape: Shape; count: number }[] = [];
  for (const s of list) {
    const same = out.find((g) => sameShape(g.shape, s));
    if (same) same.count++; else out.push({ shape: s, count: 1 });
  }
  return out;
}
