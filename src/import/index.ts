// Files into parts: read (DXF or SVG), keep the chosen layers, scale to mm, join the pieces into contours, and the closed
// contours into parts. Every choice the review offers is an option here, so a job can be imported again with others.
import { type ChainResult, type Contour, chain } from "./chain.ts";
import { type Drawing, readDxf } from "./dxf.ts";
import { type Mat, scale, transformPiece } from "./geom.ts";
import { type Shape, sameShape, shapes } from "./parts.ts";
import { readSvg } from "./svg.ts";
import { flatten, read3mf, readObj, readStl } from "./mesh.ts";
import { plateShape } from "./parts.ts";
import { loopPieces } from "../draw.ts";
import type { Plate } from "./step/index.ts";

export type { Drawing } from "./dxf.ts";
export type { Shape } from "./parts.ts";
export type { Contour } from "./chain.ts";

export type Kind = "dxf" | "svg" | "stl" | "obj" | "3mf" | "step";

/** Kinds read as bytes, not text. */
export const BINARY: Kind[] = ["stl", "3mf", "step"];
export const MESH: Kind[] = ["stl", "obj", "3mf"];

export function kindOf(name: string, text: string): Kind | null {
  const ext = name.toLowerCase().split(".").pop();
  if (ext === "dxf" || ext === "svg" || ext === "stl" || ext === "obj" || ext === "3mf") return ext;
  if (ext === "step" || ext === "stp") return "step";
  const head = text.slice(0, 2000).trimStart();
  if (/^0\s*\r?\n\s*SECTION/.test(head)) return "dxf";
  if (head.startsWith("<") && /<svg[\s>]/.test(head)) return "svg";
  return null;
}

/** A file read: text for DXF, SVG and OBJ, bytes for STL and 3MF; a STEP as the STEP worker read it (its plates). */
export function readDrawing(name: string, data: string | Uint8Array, plates?: Plate[]): Drawing {
  const text = typeof data === "string" ? data : "";
  const kind = kindOf(name, text);
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  const base = name.replace(/\.[^.]*$/, "");
  if (kind === "step") {
    if (!plates) throw new Error(`"${name}" hasn't been read yet.`);
    const count = new Map<string, number>();
    for (const p of plates) count.set(p.name, (count.get(p.name) ?? 0) + 1);
    return {
      drawn: [], plates, layers: [...count].map(([n, k]) => ({ name: n, pieces: k, off: false })),
      units: { label: "mm", mmPerUnit: 1, from: "STEP" }, skipped: {}, problems: [],
    };
  }
  if (kind === "dxf") return readDxf(typeof data === "string" ? data : new TextDecoder().decode(data));
  if (kind === "svg") return readSvg(typeof data === "string" ? data : new TextDecoder().decode(data));
  if (kind === "stl" || kind === "obj" || kind === "3mf") {
    const m = kind === "stl" ? readStl(bytes, base) : kind === "obj" ? readObj(typeof data === "string" ? data : new TextDecoder().decode(data), base) : read3mf(bytes);
    return { drawn: [], bodies: m.bodies, layers: m.bodies.map((b) => ({ name: b.name, pieces: b.tri.length / 9, off: false })), units: m.units, skipped: {}, problems: m.problems };
  }
  throw new Error(`"${name}" isn't a DXF, SVG, STL, OBJ, 3MF or STEP.`);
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

/**
 * What a layer's name says its closed contours are, as CAM layouts name them (nest-pack's own DXF: CUT-OUTSIDE,
 * CUT-INSIDE, SHEET): parts' outlines, holes, or the sheet's edge (left out unless chosen). Others: by nesting depth.
 */
export function layerRole(name: string): "outline" | "hole" | "sheet" | undefined {
  const n = name.trim().toLowerCase().replace(/[\s_]+/g, "-");
  if (/^(cut-?)?(outside|outer|exterior|external|profile)(-?(cut|contour|profile|line))?$/.test(n)) return "outline";
  if (/^(cut-?)?(inside|inner|interior|internal|holes?)(-?(cut|contour|profile|line))?$/.test(n)) return "hole";
  if (/^(sheets?|sheet-?edges?|stock|material|border|no-?go|keep-?out)$/.test(n)) return "sheet";
  return undefined;
}

export function defaultOptions(d: Drawing, kind: Kind): ImportOptions {
  return {
    mmPerUnit: d.units.mmPerUnit ?? (kind === "svg" ? 25.4 / 96 : 1),
    layers: d.layers.filter((l) => !l.off && (d.bodies || layerRole(l.name) !== "sheet")).map((l) => l.name), join: JOIN,
  };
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
  /** Mesh bodies left out, with why. */
  leftOut: string[];
}

/** A body laid flat once per scale: ticking bodies on and off doesn't do it again. */
const flattened = new WeakMap<object, Map<number, ReturnType<typeof flatten>>>();

export function importDrawing(d: Drawing, o: ImportOptions): ImportResult {
  const layers = new Set(o.layers ?? d.layers.filter((l) => !l.off).map((l) => l.name));
  if (d.plates) {
    // as Sheet layout made them, side by side in the preview (by their place in the file, so choosing others keeps it)
    const out: Shape[] = [], leftOut: string[] = [];
    let x = 0;
    for (const p of d.plates) {
      const at = x;
      if (p.part) x += p.part.w + 10;
      if (!layers.has(p.name)) continue;
      if (!p.part || !p.flat) { leftOut.push(`${p.name}: ${p.error ?? "not a part"}`); continue; }
      const s = plateShape(loopPieces(p.part.outline), (p.part.holes ?? []).map(loopPieces), p.part.w, p.part.h, p.name);
      const f = p.flat;
      out.push({
        ...s, at: { x: at, y: 0 }, t: p.part.t, up: p.part.up, check: p.part.check,
        // p' = (x·p, y·p, up·p) − min
        step: { body: p.body, flat: [...f.x, -f.min[0], ...f.y, -f.min[1], ...f.up, -f.min[2]] },
      });
    }
    return { shapes: out, open: [], closedByLine: 0, tiny: 0, crossing: 0, duplicates: 0, branches: [], widestJoin: 0, leftOut };
  }
  if (d.bodies) {
    const out: Shape[] = [], leftOut: string[] = [];
    for (const b of d.bodies) {
      if (!layers.has(b.name)) continue;
      let byUnit = flattened.get(b);
      if (!byUnit) flattened.set(b, (byUnit = new Map()));
      let f = byUnit.get(o.mmPerUnit);
      if (!f) {
        f = flatten(o.mmPerUnit === 1 ? b.tri : b.tri.map((v) => v * o.mmPerUnit), b.name, b.placed);
        byUnit.set(o.mmPerUnit, f);
      }
      if (f.shape) f = { ...f, shape: { ...f.shape, ...(b.material ? { material: b.material } : {}) } };
      if (f.shape) out.push(f.shape);
      else leftOut.push(`${b.name}: ${f.error}`);
    }
    return { shapes: out, open: [], closedByLine: 0, tiny: 0, crossing: 0, duplicates: 0, branches: [], widestJoin: 0, leftOut };
  }
  const m: Mat = scale(o.mmPerUnit);
  const drawn = d.drawn.filter((x) => layers.has(x.layer)).map((x) => ({ piece: transformPiece(x.piece, m), layer: x.layer, block: x.block }));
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
  const s = shapes(closed.map((k) => {
    const roles = new Set(k.layers.map(layerRole));
    const role = roles.size === 1 ? [...roles][0] : undefined;
    return { ...k, role: role === "outline" || role === "hole" ? role : undefined };
  }));
  return {
    shapes: s.shapes, open: o.closeOpen ? [] : open, closedByLine, tiny: s.tiny, crossing: s.crossing, leftOut: [],
    duplicates: c.duplicates, branches: c.branches, widestJoin: c.widestJoin,
  };
}

/** Shapes that are the same part as drawn, gathered: each with how many there are. */
export function gather(list: Shape[]): { shape: Shape; count: number; all: Shape[] }[] {
  const out: { shape: Shape; count: number; all: Shape[] }[] = [];
  for (const s of list) {
    const same = out.find((g) => !!g.shape.topAssigned === !!s.topAssigned && g.shape.up === s.up &&
      (g.shape.block && s.block ? g.shape.block === s.block : sameShape(g.shape, s)));
    if (same) { same.count++; same.all.push(s); } else out.push({ shape: s, count: 1, all: [s] });
  }
  return out;
}
