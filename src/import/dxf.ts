// A DXF reader, written for nest-bench: the 2D curves of the model space, exact. LINE, ARC, CIRCLE, LWPOLYLINE and
// POLYLINE (with bulges), SPLINE (rational too), ELLIPSE, and INSERT (blocks, nested, mirrored, scaled, arrays). Lengths
// stay in the drawing's units; $INSUNITS says which (the review can change it). Anything else (text, dimensions,
// hatches) is counted and left out.
import type { Drawn } from "./chain.ts";
import {
  type Mat, type Piece, type Pt, IDENTITY, bulgeOf, conicSpline, makeSpline, multiply, rotate, scale, transformPiece, translate,
} from "./geom.ts";

export interface LayerInfo { name: string; off: boolean; pieces: number }

export interface Units { label: string; mmPerUnit: number | null; from: string }

export interface Drawing {
  drawn: Drawn[];
  /** A mesh's bodies (STL, OBJ, 3MF): then `layers` are the bodies, and `drawn` is empty. */
  bodies?: import("./mesh.ts").MeshBody[];
  /** A STEP's bodies, read by the STEP worker into parts: then `layers` are the bodies' names, and `drawn` is empty. */
  plates?: import("./step/index.ts").Plate[];
  layers: LayerInfo[];
  units: Units;
  /** What was left out, by kind, e.g. { TEXT: 3 }. */
  skipped: Record<string, number>;
  problems: string[];
}

/** $INSUNITS: code -> [name, mm per unit]. */
const INSUNITS: Record<number, [string, number]> = {
  1: ["inches", 25.4], 2: ["feet", 304.8], 3: ["miles", 1609344], 4: ["mm", 1], 5: ["cm", 10], 6: ["m", 1000], 7: ["km", 1e6],
  8: ["microinches", 25.4e-6], 9: ["mils", 0.0254], 10: ["yards", 914.4], 11: ["ångströms", 1e-7], 12: ["nanometres", 1e-6],
  13: ["micrometres", 1e-3], 14: ["decimetres", 100], 15: ["decametres", 1e4], 16: ["hectometres", 1e5],
};

type Pair = [number, string];
interface Entity { type: string; pairs: Pair[]; children: Entity[] }

const num = (v: string | undefined, d = 0) => { const n = v === undefined ? NaN : parseFloat(v); return Number.isFinite(n) ? n : d; };
function get(e: Entity, code: number): string | undefined { for (const [c, v] of e.pairs) if (c === code) return v; return undefined; }
function all(e: Entity, code: number): number[] { const out: number[] = []; for (const [c, v] of e.pairs) if (c === code) out.push(num(v)); return out; }

function pairs(text: string): Pair[] {
  const lines = text.split(/\r\n|\r|\n/);
  const out: Pair[] = [];
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = parseInt(lines[i].trim(), 10);
    if (!Number.isFinite(code)) throw new Error(`Line ${i + 1} should be a group code, not "${lines[i].trim().slice(0, 20)}".`);
    out.push([code, lines[i + 1].trim()]);
  }
  return out;
}

/** The entities from i on, until ENDSEC or ENDBLK; POLYLINE gets its VERTEXes, INSERT its ATTRIBs. */
function entities(p: Pair[], i: number, stop: string[]): { list: Entity[]; next: number } {
  const list: Entity[] = [];
  let open: Entity | null = null;          // a POLYLINE or INSERT taking VERTEX/ATTRIB until SEQEND
  while (i < p.length) {
    if (p[i][0] !== 0) { i++; continue; }
    const type = p[i][1];
    if (stop.includes(type)) break;
    const e: Entity = { type, pairs: [], children: [] };
    i++;
    while (i < p.length && p[i][0] !== 0) e.pairs.push(p[i++]);
    if (type === "SEQEND") { open = null; continue; }
    if (open && (type === "VERTEX" || type === "ATTRIB")) { open.children.push(e); continue; }
    open = type === "POLYLINE" || (type === "INSERT" && get(e, 66) === "1") ? e : null;
    list.push(e);
  }
  return { list, next: i };
}

export function readDxf(text: string): Drawing {
  if (text.startsWith("AutoCAD Binary DXF")) throw new Error("This is a binary DXF: save it as an ASCII DXF and open that.");
  const p = pairs(text);
  let insunits = 0;
  const layerTable = new Map<string, boolean>();          // name -> off (off or frozen)
  const blocks = new Map<string, { base: Pt; list: Entity[] }>();
  let model: Entity[] = [];
  for (let i = 0; i < p.length; i++) {
    if (p[i][0] !== 0 || p[i][1] !== "SECTION") continue;
    const name = p[i + 1]?.[1];
    i += 2;
    if (name === "HEADER") {
      for (; i < p.length && !(p[i][0] === 0 && p[i][1] === "ENDSEC"); i++) {
        if (p[i][0] === 9 && p[i][1] === "$INSUNITS" && p[i + 1]?.[0] === 70) insunits = parseInt(p[i + 1][1], 10);
      }
    } else if (name === "TABLES") {
      for (; i < p.length && !(p[i][0] === 0 && p[i][1] === "ENDSEC"); i++) {
        if (p[i][0] !== 0 || p[i][1] !== "LAYER") continue;
        let layer = "", flags = 0, colour = 1;
        for (i++; i < p.length && p[i][0] !== 0; i++) {
          if (p[i][0] === 2) layer = p[i][1];
          else if (p[i][0] === 70) flags = parseInt(p[i][1], 10) || 0;
          else if (p[i][0] === 62) colour = parseInt(p[i][1], 10) || 0;
        }
        i--;
        if (layer) layerTable.set(layer, colour < 0 || (flags & 1) !== 0);
      }
    } else if (name === "BLOCKS") {
      while (i < p.length && !(p[i][0] === 0 && p[i][1] === "ENDSEC")) {
        if (p[i][0] === 0 && p[i][1] === "BLOCK") {
          const head: Entity = { type: "BLOCK", pairs: [], children: [] };
          for (i++; i < p.length && p[i][0] !== 0; i++) head.pairs.push(p[i]);
          const { list, next } = entities(p, i, ["ENDBLK"]);
          blocks.set(get(head, 2) ?? "", { base: { x: num(get(head, 10)), y: num(get(head, 20)) }, list });
          i = next + 1;
        } else i++;
      }
    } else if (name === "ENTITIES") {
      const { list, next } = entities(p, i, ["ENDSEC"]);
      model = list;
      i = next;
    }
  }

  const drawn: Drawn[] = [];
  const skipped: Record<string, number> = {};
  const problems = new Set<string>();
  const skip = (what: string) => { skipped[what] = (skipped[what] || 0) + 1; };

  function emit(e: Entity, m: Mat, inherited: string, depth: number, block?: string) {
    if (get(e, 67) === "1") { skip("paper space"); return; }
    let layer = get(e, 8) ?? "0";
    if (layer === "0" && inherited) layer = inherited;
    // Arcs, circles, 2D polylines, inserts lie in their object coordinate system: seen from below (extrusion z < 0),
    // its x runs the other way.
    const ez = num(get(e, 230), 1);
    const ocs: Mat = ez < 0 ? multiply(m, scale(-1, 1)) : m;
    const out = (piece: Piece | null, mat: Mat) => { if (piece) drawn.push({ piece: transformPiece(piece, mat), layer, block }); };
    const pt = (x: number, y: number) => ({ x, y });

    switch (e.type) {
      case "LINE":
        out({ kind: "line", a: pt(num(get(e, 10)), num(get(e, 20))), b: pt(num(get(e, 11)), num(get(e, 21))) }, m);
        return;
      case "CIRCLE": {
        const c = pt(num(get(e, 10)), num(get(e, 20))), r = num(get(e, 40));
        if (!(r > 0)) return;
        const a = pt(c.x + r, c.y), b = pt(c.x - r, c.y);
        out({ kind: "arc", a, b, bulge: 1 }, ocs);
        out({ kind: "arc", a: b, b: a, bulge: 1 }, ocs);
        return;
      }
      case "ARC": {
        const c = pt(num(get(e, 10)), num(get(e, 20))), r = num(get(e, 40));
        const s = (num(get(e, 50)) * Math.PI) / 180;
        let sweep = (num(get(e, 51)) * Math.PI) / 180 - s;
        while (sweep <= 0) sweep += 2 * Math.PI;
        while (sweep > 2 * Math.PI) sweep -= 2 * Math.PI;
        if (!(r > 0)) return;
        // (more than half a turn: two arcs, so no piece starts and ends at nearly the same point)
        const parts = sweep > Math.PI ? 2 : 1;
        for (let k = 0; k < parts; k++) {
          const t0 = s + (sweep * k) / parts, t1 = s + (sweep * (k + 1)) / parts;
          out({ kind: "arc", a: pt(c.x + r * Math.cos(t0), c.y + r * Math.sin(t0)), b: pt(c.x + r * Math.cos(t1), c.y + r * Math.sin(t1)), bulge: bulgeOf(sweep / parts) }, ocs);
        }
        return;
      }
      case "ELLIPSE": {
        const c = pt(num(get(e, 10)), num(get(e, 20))), major = pt(num(get(e, 11)), num(get(e, 21)));
        const ratio = num(get(e, 40), 1);
        const t0 = num(get(e, 41)), t1 = num(get(e, 42), 2 * Math.PI);
        let sweep = t1 - t0;
        while (sweep <= 1e-12) sweep += 2 * Math.PI;
        while (sweep > 2 * Math.PI + 1e-12) sweep -= 2 * Math.PI;
        // (the minor axis is the major turned a quarter about the extrusion; its centre and axes are in world coordinates)
        const sign = ez < 0 ? -1 : 1;
        const minor = pt(-major.y * ratio * sign, major.x * ratio * sign);
        const parts = sweep > Math.PI + 1e-9 && sweep < 2 * Math.PI - 1e-9 ? 2 : 1;
        for (let k = 0; k < parts; k++) out(makeSpline(conicSpline(c, major, minor, t0 + (sweep * k) / parts, sweep / parts)), m);
        return;
      }
      case "LWPOLYLINE": {
        const verts: { x: number; y: number; b: number }[] = [];
        for (const [code, v] of e.pairs) {
          if (code === 10) verts.push({ x: num(v), y: 0, b: 0 });
          else if (code === 20 && verts.length) verts[verts.length - 1].y = num(v);
          else if (code === 42 && verts.length) verts[verts.length - 1].b = num(v);
        }
        polyline(verts, (parseInt(get(e, 70) ?? "0", 10) & 1) !== 0, ocs);
        return;
      }
      case "POLYLINE": {
        const flags = parseInt(get(e, 70) ?? "0", 10) || 0;
        if (flags & (16 | 64)) { skip("mesh"); return; }
        const is3d = (flags & 8) !== 0;
        const fitted = (flags & 4) !== 0;
        const verts = e.children.filter((v) => v.type === "VERTEX").filter((v) => {
          const f = parseInt(get(v, 70) ?? "0", 10) || 0;
          return fitted ? (f & 16) === 0 : true;          // a spline-fit polyline: its fitted points, not its frame
        }).map((v) => ({ x: num(get(v, 10)), y: num(get(v, 20)), b: is3d ? 0 : num(get(v, 42)) }));
        polyline(verts, (flags & 1) !== 0, is3d ? m : ocs);
        return;
      }
      case "SPLINE": {
        const degree = parseInt(get(e, 71) ?? "3", 10);
        const xs = all(e, 10), ys = all(e, 20);
        if (!xs.length) { problems.add("A SPLINE has only fit points (no control points): left out."); return; }
        const points: number[] = [];
        xs.forEach((x, k) => points.push(x, ys[k] ?? 0));
        const weights = all(e, 41);
        const s = makeSpline({ degree, knots: all(e, 40), points, ...(weights.length === xs.length ? { weights } : {}) });
        if (!s) { problems.add("A SPLINE whose knots don't match its control points: left out."); return; }
        out(s, m);
        return;
      }
      case "INSERT": {
        const outerBlock = block;
        const block2 = blocks.get(get(e, 2) ?? "");
        if (!block2) { problems.add(`An INSERT of a block that isn't there ("${get(e, 2)}"): left out.`); return; }
        if (depth > 16) { problems.add("Blocks inserted more than 16 deep: the deeper ones left out."); return; }
        const sx = num(get(e, 41), 1), sy = num(get(e, 42), 1), rot = num(get(e, 50));
        const cols = Math.max(1, parseInt(get(e, 70) ?? "1", 10) || 1), rows = Math.max(1, parseInt(get(e, 71) ?? "1", 10) || 1);
        const dc = num(get(e, 44)), dr = num(get(e, 45));
        const at = multiply(ocs, multiply(translate(num(get(e, 10)), num(get(e, 20))), rotate(rot)));
        for (let r = 0; r < rows; r++) {
          for (let c = 0; c < cols; c++) {
            const mat = multiply(at, multiply(translate(c * dc, r * dr), multiply(scale(sx, sy), translate(-block2.base.x, -block2.base.y))));
            const name = get(e, 2) ?? "";
            for (const child of block2.list) emit(child, mat, layer, depth + 1, outerBlock ?? (name.startsWith("*") ? undefined : name));
          }
        }
        return;
      }
      default:
        skip(e.type);
    }

    function polyline(verts: { x: number; y: number; b: number }[], closed: boolean, mat: Mat) {
      const n = verts.length;
      for (let k = 0; k < (closed ? n : n - 1); k++) {
        const a = verts[k], b = verts[(k + 1) % n];
        if (a.x === b.x && a.y === b.y) continue;
        if (Math.abs(a.b) < 1e-12) { out({ kind: "line", a: pt(a.x, a.y), b: pt(b.x, b.y) }, mat); continue; }
        // (over half a turn: cut in two at its middle, so each piece is under half a turn)
        if (Math.abs(a.b) > 1) {
          const sweep = 4 * Math.atan(a.b), h = bulgeOf(sweep / 2);
          const m2 = arcMid(a, b, a.b);
          out({ kind: "arc", a: pt(a.x, a.y), b: m2, bulge: h }, mat);
          out({ kind: "arc", a: m2, b: pt(b.x, b.y), bulge: h }, mat);
          continue;
        }
        out({ kind: "arc", a: pt(a.x, a.y), b: pt(b.x, b.y), bulge: a.b }, mat);
      }
    }
  }

  for (const e of model) emit(e, IDENTITY, "", 0);

  const counts = new Map<string, number>();
  for (const d of drawn) counts.set(d.layer, (counts.get(d.layer) || 0) + 1);
  const layers: LayerInfo[] = [...counts].map(([name, pieces]) => ({
    name, pieces, off: layerTable.get(name) === true || name.toLowerCase() === "defpoints",
  }));
  const u = INSUNITS[insunits];
  const units: Units = u ? { label: u[0], mmPerUnit: u[1], from: `$INSUNITS ${insunits}, ${u[0]}` }
    : { label: "not given", mmPerUnit: null, from: insunits ? `$INSUNITS ${insunits}, unknown` : "the file doesn't say" };
  return { drawn, layers, units, skipped, problems: [...problems] };
}

function arcMid(a: Pt, b: Pt, bulge: number): Pt {
  // the middle of the arc: from the chord's middle, out by the sagitta (bulge · half the chord), to the right of a -> b
  const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2, dx = b.x - a.x, dy = b.y - a.y;
  const s = bulge / 2;
  return { x: mx + dy * s, y: my - dx * s };
}
