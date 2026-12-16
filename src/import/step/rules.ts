// A STEP solid as a part, by Nest's rules: what nest-pack's Sheet layout exports for it in Onshape (docs/STEP.md).
// The logic is nest-pack's featurescript (nestCommon.fs, nestExternal.fs, nestPlace.fs; master), followed step by step
// in new code; the measuring is the OpenCascade bridge's (occt/bridge/nest_step.cpp). Sheet layout's path: each part
// as it lies in its file ("as drawn": the layout tool turns it), no top face picked, no grain edge.
//
// Lengths from the bridge are millimetres; the rules work in micrometres where Nest does.

/** The bridge, as one call: a request in, its answer out (src/import/step/bridge.ts). */
import type { Loop as LayoutLoop, Part } from "nest-pack";

export type Call = (q: Record<string, unknown>) => any;

type V3 = [number, number, number];
type P2 = [number, number];

interface Face { kind: "plane" | "cylinder" | "other"; n?: V3; o?: V3; area?: number; axis?: V3 }
interface Edge { kind: "line" | "arc" | "curve" | "hidden" | "none"; d?: V3 }
interface Topology { faces: Face[]; edges: Edge[]; faceEdges: number[][] }

/** A B-spline as the export writes it: points in micrometres, flat. */
export interface Spline { degree: number; knots: number[]; points: P2[]; weights?: number[]; periodic: boolean }
/** [x, y, edge] (micrometres): edge 0 for a straight piece, a bulge for an arc, or a spline. */
export type Entry = [number, number, number | Spline];

/** How a part lies flat: world (mm) to flat frame (micrometres) is p -> R·p − shift, then × 1000. */
export interface Flat { x: V3; y: V3; up: V3; min: V3; w: number; h: number; t: number }

export interface StepPart {
  w: number; h: number; t: number;        // micrometres (w and h rounded up, as Nest stores them)
  up: "any" | "fixed";
  check: string;
  outline: Entry[];                       // counterclockwise
  holes: Entry[][];                       // clockwise
  exact: boolean;                         // false: the part's rectangle stands for its outline
  flat: Flat;                             // for applying a layout back to the solid (STEP out)
  facts: PlateFacts;                      // for the review: what was found (nothing here changes the part)
}

/** What the reader found in a solid, for the review. Depths in micrometres. */
export interface PlateFacts {
  /** Flat faces between the bottom and the top: pocket floors (or steps), by the side they are seen from and depth. */
  pockets: { side: "top" | "bottom"; depth: number; floors: number }[];
  /** Flat faces neither level nor upright: chamfers, countersinks, slopes. */
  slanted: number;
  /** Where the outline came from: the bottom or top face, a cut at half the thickness, or the box (no outline). */
  outline: "face" | "cut" | "box";
}

/** The pocket floors and slanted faces of a solid laid flat. */
function factsOf(topo: Topology, flat: Flat, outline: PlateFacts["outline"]): PlateFacts {
  const by = new Map<string, PlateFacts["pockets"][number]>();
  let slanted = 0;
  for (const f of topo.faces) {
    if (f.kind !== "plane" || !f.n) continue;
    const nz = dirFlat(flat, f.n)[2];
    if (Math.abs(nz) <= 1e-6) continue;
    if (Math.abs(nz) < 1 - 1e-9) { slanted++; continue; }
    const z = toFlat(flat, f.o!)[2];
    if (Math.abs(z) <= NEST_SAME_THICKNESS || Math.abs(z - flat.t) <= NEST_SAME_THICKNESS) continue;
    // a floor facing up is seen from the top: its depth from the top; facing down, from the bottom
    const side = nz > 0 ? "top" : "bottom", depth = Math.round(side === "top" ? flat.t - z : z);
    const k = `${side}|${Math.round(depth / 10)}`;
    const p = by.get(k);
    if (p) p.floors++; else by.set(k, { side, depth, floors: 1 });
  }
  return { pockets: [...by.values()].sort((a, b) => (a.side === b.side ? a.depth - b.depth : a.side === "top" ? -1 : 1)), slanted, outline };
}

const NEST_SAME_THICKNESS = 10;   // micrometres
const NEST_NEAR = 5;              // micrometres: ends this close are one point
const NEST_TOLERANCE = 2;         // micrometres
const debug = (...a: unknown[]) => { if (typeof process !== "undefined" && process.env?.STEP_DEBUG) console.error(...a); };

const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const scale = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const normalize = (a: V3): V3 => scale(a, 1 / Math.hypot(...a));
/** FeatureScript's round: halves away from zero. */
const round = (x: number) => (x < 0 ? -Math.round(-x) : Math.round(x));

// ---------------------------------------------------------------- units (nestCommon.fs)

const um = (mm: number) => round(mm * 1000);
const umUp = (mm: number) => Math.ceil(mm * 1000 - 0.01);

// ---------------------------------------------------------------- laying a part flat (nestCommon.fs)

/** nestReference: world X in the plane, or world Y when X is its normal. */
function reference(up: V3): V3 {
  const x: V3 = Math.abs(up[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  return normalize(sub(x, scale(up, dot(x, up))));
}

/** nestLower: the direction pointing further down (then -Y, -X) comes first. */
function lower(a: V3, b: V3): boolean {
  for (const i of [2, 1, 0]) if (Math.abs(a[i] - b[i]) > 1e-6) return a[i] < b[i];
  return false;
}

/** nestUp: the direction that ends up on top: the largest planar face goes down. */
function upOf(topo: Topology): V3 | undefined {
  let best: V3 | undefined;
  let bestArea = 0;
  for (const f of topo.faces) {
    if (f.kind !== "plane" || !f.n) continue;
    const area = f.area!;
    if (area < bestArea * (1 - 1e-6)) continue;
    if (best === undefined || area > bestArea * (1 + 1e-6) || lower(f.n, best)) best = f.n;
    bestArea = Math.max(area, bestArea);
  }
  return best && scale(best, -1);
}

/** A world point (mm) in the flat frame, in micrometres. */
function toFlat(flat: Flat, p: V3): V3 {
  return [(dot(p, flat.x) - flat.min[0]) * 1000, (dot(p, flat.y) - flat.min[1]) * 1000, (dot(p, flat.up) - flat.min[2]) * 1000];
}
/** A flat point (micrometres) back in the world (mm). */
function fromFlat(flat: Flat, p: V3): V3 {
  const a = p[0] / 1000 + flat.min[0], b = p[1] / 1000 + flat.min[1], c = p[2] / 1000 + flat.min[2];
  return [flat.x[0] * a + flat.y[0] * b + flat.up[0] * c, flat.x[1] * a + flat.y[1] * b + flat.up[1] * c, flat.x[2] * a + flat.y[2] * b + flat.up[2] * c];
}
/** A direction in the flat frame. */
const dirFlat = (flat: Flat, d: V3): V3 => [dot(d, flat.x), dot(d, flat.y), dot(d, flat.up)];

/** nestFlat with asDrawn (nestFlatAt, angle 0): the part as it lies, its box's low corner at the origin. */
function flatOf(call: Call, s: number, up: V3): Flat {
  const x = reference(up);
  const y = cross(up, x);
  const bb = call({ op: "box", s, o: [0, 0, 0], x, z: up });
  const d = sub(bb.max, bb.min);
  return { x, y, up, min: bb.min, w: umUp(d[0]), h: umUp(d[1]), t: um(d[2]) };
}

// ---------------------------------------------------------------- the outline (nestExternal.fs)

interface FlatEdge { points: P2[]; kind: "line" | "arc" | "curve"; closed: boolean; spline?: Spline }
interface Loop { edges: FlatEdge[]; polygon: P2[]; area: number; bounds: { x0: number; y0: number; x1: number; y1: number } }

const near = (p: P2, q: P2) => Math.abs(p[0] - q[0]) <= NEST_NEAR && Math.abs(p[1] - q[1]) <= NEST_NEAR;

function reverseSpline(s: Spline): Spline {
  const a = s.knots[0], b = s.knots[s.knots.length - 1];
  return { ...s, knots: s.knots.map((k) => a + b - k).reverse(), points: [...s.points].reverse(), ...(s.weights ? { weights: [...s.weights].reverse() } : {}) };
}
function reverseEdge(e: FlatEdge): FlatEdge {
  return { ...e, points: [...e.points].reverse(), ...(e.spline ? { spline: reverseSpline(e.spline) } : {}) };
}

function inPolygon(p: P2, polygon: P2[]): boolean {
  let inside = false;
  const n = polygon.length;
  for (let i = 0; i < n; i++) {
    const a = polygon[i], b = polygon[(i + 1) % n];
    if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < a[0] + ((p[1] - a[1]) * (b[0] - a[0])) / (b[1] - a[1])) inside = !inside;
  }
  return inside;
}

function loopOf(chain: FlatEdge[]): Loop {
  const polygon: P2[] = [];
  for (const e of chain) for (let k = 0; k < 4; k++) polygon.push(e.points[k]);
  let area = 0;
  const bounds = { x0: 1e12, y0: 1e12, x1: -1e12, y1: -1e12 };
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i], b = polygon[(i + 1) % polygon.length];
    area += 0.5 * (a[0] * b[1] - b[0] * a[1]);
    bounds.x0 = Math.min(bounds.x0, a[0]); bounds.y0 = Math.min(bounds.y0, a[1]);
    bounds.x1 = Math.max(bounds.x1, a[0]); bounds.y1 = Math.max(bounds.y1, a[1]);
  }
  return { edges: chain, polygon, area, bounds };
}

/** A shape's planar faces lying flat at a height (micrometres), facing up or down (nestLevelFaces, nestCutShape). */
function levelFaces(topo: Topology, flat: Flat, z: number, down: boolean): number[] {
  const faces: number[] = [];
  topo.faces.forEach((f, i) => {
    if (f.kind !== "plane" || !f.n) return;
    const nz = dirFlat(flat, f.n)[2];
    const fz = toFlat(flat, f.o!)[2];
    if (down ? nz < -1 + 1e-9 && Math.abs(fz - z) < NEST_SAME_THICKNESS : nz > 1 - 1e-9 && Math.abs(fz - z) < NEST_SAME_THICKNESS) faces.push(i);
  });
  return faces;
}

/** The edges around some faces (qAdjacent), in the shape's order. */
function edgesOf(topo: Topology, faces: number[]): number[] {
  return [...new Set(faces.flatMap((f) => topo.faceEdges[f]))].sort((a, b) => a - b);
}

/** nestFacesReach: the faces reach the part's box on all four sides, within NEST_NEAR. */
function facesReach(call: Call, s: number, faces: number[], flat: Flat): boolean {
  if (!faces.length) return false;
  const o = fromFlat(flat, [0, 0, 0]);
  const bb = call({ op: "box", s, faces, o, x: flat.x, z: flat.up });
  const lo = scale(bb.min, 1000), hi = scale(bb.max, 1000);
  return lo[0] <= NEST_NEAR && lo[1] <= NEST_NEAR && hi[0] >= flat.w - NEST_NEAR && hi[1] >= flat.h - NEST_NEAR;
}

/** nestFacesLoops: the loops around faces lying flat, largest first, or undefined when one doesn't close. */
function facesLoops(call: Call, s: number, topo: Topology, faces: number[], flat: Flat): Loop[] | undefined {
  if (!faces.length) return undefined;
  const edges = edgesOf(topo, faces).filter((e) => topo.edges[e].kind !== "hidden" && topo.edges[e].kind !== "none");
  const curves = edges.filter((e) => topo.edges[e].kind === "curve");
  const data = call({ op: "edges", s, edges, splines: curves }) as { points: V3[]; spline?: { degree: number; knots: number[]; points: V3[]; weights?: number[]; periodic: boolean } }[];
  const all: FlatEdge[] = edges.map((e, i) => {
    const points = data[i].points.map((p) => toFlat(flat, p).slice(0, 2) as P2);
    const kind = topo.edges[e].kind as FlatEdge["kind"];
    const result: FlatEdge = { points, kind, closed: near(points[0], points[4]) };
    if (kind === "curve") {
      const c = data[i].spline!;
      let spline: Spline = { degree: c.degree, knots: c.knots, points: c.points.map((p) => toFlat(flat, p).slice(0, 2) as P2), periodic: c.periodic === true };
      if (c.weights) spline.weights = c.weights;
      if (!spline.periodic && !result.closed && !near(spline.points[0], points[0]) && near(spline.points[0], points[4])) spline = reverseSpline(spline);
      result.spline = spline;
    }
    return result;
  });
  // edges joined end to end; "at" holds the open edges' ends by point key: [edge, 0 for its start or 1 for its end]
  const at = new Map<string, [number, number][]>();
  all.forEach((e, i) => {
    if (e.closed) return;
    for (const end of [0, 1]) {
      const p = e.points[4 * end];
      const k = `${round(p[0] / 5)},${round(p[1] / 5)}`;
      at.set(k, [...(at.get(k) ?? []), [i, end]]);
    }
  });
  const used = all.map(() => false);
  const loops: Loop[] = [];
  for (let i = 0; i < all.length; i++) {
    if (used[i]) continue;
    used[i] = true;
    const chain = [all[i]];
    const start = all[i].points[0];
    let end = all[i].points[4];
    while (!all[i].closed && !near(end, start)) {
      let next: [number, number] | undefined;
      const kx = round(end[0] / 5), ky = round(end[1] / 5);
      for (const dx of [0, -1, 1])
        for (const dy of [0, -1, 1])
          for (const c of at.get(`${kx + dx},${ky + dy}`) ?? [])
            if (next === undefined && !used[c[0]] && near(all[c[0]].points[4 * c[1]], end)) next = c;
      if (next === undefined) return undefined;   // an open end
      used[next[0]] = true;
      const e = next[1] === 0 ? all[next[0]] : reverseEdge(all[next[0]]);
      chain.push(e);
      end = e.points[4];
    }
    loops.push(loopOf(chain));
  }
  // FeatureScript's sort is stable
  return loops.map((l, i) => [l, i] as const).sort((a, b) => Math.abs(b[0].area) - Math.abs(a[0].area) || a[1] - b[1]).map((x) => x[0]);
}

/** nestArcOf: an arc edge as { cx, cy, r, start, sweep } from its sampled points, or undefined when they lie on a line. */
function arcOf(e: FlatEdge) {
  const a = e.points[0], b = e.points[e.closed ? 1 : 2], c = e.points[e.closed ? 2 : 4];
  const bx = b[0] - a[0], by = b[1] - a[1], cx = c[0] - a[0], cy = c[1] - a[1];
  const d = 2 * (bx * cy - by * cx);
  if (Math.abs(d) < 1e-9 * (bx * bx + by * by + cx * cx + cy * cy)) return undefined;
  const ux = (cy * (bx * bx + by * by) - by * (cx * cx + cy * cy)) / d;
  const uy = (bx * (cx * cx + cy * cy) - cx * (bx * bx + by * by)) / d;
  const centre: P2 = [a[0] + ux, a[1] + uy];
  const angle = (p: P2) => Math.atan2(p[1] - centre[1], p[0] - centre[0]);
  const turn = (x: number) => x - Math.floor(x / (2 * Math.PI)) * 2 * Math.PI;
  const start = angle(a);
  let sweep: number;
  if (e.closed) sweep = d > 0 ? 2 * Math.PI : -2 * Math.PI;
  else {
    const ccw = turn(angle(e.points[4]) - start);
    sweep = turn(angle(e.points[2]) - start) < ccw ? ccw : ccw - 2 * Math.PI;
  }
  return { cx: centre[0], cy: centre[1], r: Math.sqrt(ux * ux + uy * uy), start, sweep };
}

/** nestFinePolygon: a loop's polygon with its arcs followed to within NEST_NEAR. */
function finePolygon(loop: Loop): P2[] {
  const polygon: P2[] = [];
  for (const e of loop.edges) {
    const arc = e.kind === "arc" ? arcOf(e) : undefined;
    if (!arc) { for (let k = 0; k < 4; k++) polygon.push(e.points[k]); continue; }
    const step = 2 * Math.acos(Math.max(-1, 1 - NEST_NEAR / arc.r));
    const n = Math.min(2000, Math.max(4, Math.ceil(Math.abs(arc.sweep) / step)));
    for (let k = 0; k < n; k++) {
      const t = arc.start + (arc.sweep * k) / n;
      polygon.push([arc.cx + arc.r * Math.cos(t), arc.cy + arc.r * Math.sin(t)]);
    }
  }
  return polygon;
}

/** nestLevelValid: the first loop holds all the others. */
function levelValid(loops: Loop[] | undefined): loops is Loop[] {
  if (!loops || !loops.length) return false;
  let fine: P2[] | undefined;
  for (let i = 1; i < loops.length; i++)
    if (!inPolygon(loops[i].polygon[0], loops[0].polygon)) {
      fine ??= finePolygon(loops[0]);
      if (!inPolygon(loops[i].polygon[0], fine)) return false;
    }
  return true;
}

/** nestLoopsOverlap: a hole in the bottom and one in the top are the same hole through the part. */
function loopsOverlap(a: Loop, b: Loop): boolean {
  if (a.bounds.x0 > b.bounds.x1 || b.bounds.x0 > a.bounds.x1 || a.bounds.y0 > b.bounds.y1 || b.bounds.y0 > a.bounds.y1) return false;
  if (Math.abs(a.bounds.x0 - b.bounds.x0) <= NEST_NEAR && Math.abs(a.bounds.y0 - b.bounds.y0) <= NEST_NEAR &&
      Math.abs(a.bounds.x1 - b.bounds.x1) <= NEST_NEAR && Math.abs(a.bounds.y1 - b.bounds.y1) <= NEST_NEAR) return true;
  return inPolygon(a.polygon[0], b.polygon) || inPolygon(b.polygon[0], a.polygon);
}

/** nestBulge: tan(sweep / 4) of the arc from a through m to b, positive counterclockwise. */
function bulge(a: P2, m: P2, b: P2): number {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const chord = Math.sqrt(dx * dx + dy * dy);
  const left = (dx * (m[1] - a[1]) - dy * (m[0] - a[0])) / chord;
  return (-2 * left) / chord;
}

/** nestEntries: a loop as entries, counterclockwise or not. */
function entries(loop: Loop, counterclockwise: boolean): Entry[] {
  let chain = loop.edges;
  if ((loop.area > 0) !== counterclockwise) chain = [...chain].reverse().map(reverseEdge);
  const out: Entry[] = [];
  for (const e of chain) {
    const p = e.points;
    if (e.kind === "line") out.push([p[0][0], p[0][1], 0]);
    else if (e.kind === "arc" && e.closed) out.push([p[0][0], p[0][1], bulge(p[0], p[1], p[2])], [p[2][0], p[2][1], bulge(p[2], p[3], p[4])]);
    else if (e.kind === "arc") out.push([p[0][0], p[0][1], bulge(p[0], p[2], p[4])]);
    else out.push([p[0][0], p[0][1], e.spline!]);
  }
  return out;
}

/** nestHoleThrough: a vertical line just inside a hole's loop misses the part. */
function holeThrough(call: Call, s: number, flat: Flat, loop: Loop): boolean {
  const poly = loop.polygon;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    const d: P2 = [b[0] - a[0], b[1] - a[1]];
    const len = Math.sqrt(d[0] * d[0] + d[1] * d[1]);
    if (len < 4 * NEST_NEAR) continue;
    const step = Math.min(20, len / 4) / len;   // 20 µm in from the middle of one side, on the hole's side
    for (const sign of [1, -1]) {
      const p: P2 = [(a[0] + b[0]) / 2 - sign * d[1] * step, (a[1] + b[1]) / 2 + sign * d[0] * step];
      if (inPolygon(p, poly)) return call({ op: "lineDistance", s, p: fromFlat(flat, [p[0], p[1], 0]), d: flat.up }) > 1e-4;
    }
  }
  return false;
}

interface Shape { outer: Entry[]; holes: Entry[][]; exact: boolean; cut?: boolean }

/** nestCutShape: the part's outline where a copy is cut at half its thickness, with the holes that go all the way through. */
function cutShape(call: Call, s: number, flat: Flat): Shape | undefined {
  let made: number | undefined;
  try {
    made = call({ op: "cut", s, o: fromFlat(flat, [0, 0, flat.t / 2]), n: flat.up }).s as number;
    const topo = call({ op: "topology", s: made }) as Topology;
    const faces = levelFaces(topo, flat, flat.t / 2, false);
    const loops = facesLoops(call, made, topo, faces, flat);
    debug("cut:", faces.length, "faces at half the thickness;", loops ? loops.length + " loops, valid " + levelValid(loops) : "no loops");
    if (!levelValid(loops) || !facesReach(call, made, faces, flat)) return undefined;
    const holes: Entry[][] = [];
    for (let i = 1; i < loops.length; i++) if (holeThrough(call, s, flat, loops[i])) holes.push(entries(loops[i], false));
    return { outer: entries(loops[0], true), holes, exact: true, cut: true };
  } catch (e) {
    if (typeof process !== "undefined" && process.env?.STEP_DEBUG) console.error("cut failed:", e);
    return undefined;
  } finally {
    if (made !== undefined) call({ op: "drop", s: made });
  }
}

/** nestShape: the outline seen from above, exactly; else the part's rectangle. */
function shapeOf(call: Call, s: number, topo: Topology, flat: Flat): Shape {
  const rectangle: Shape = { outer: [[0, 0, 0], [flat.w, 0, 0], [flat.w, flat.h, 0], [0, flat.h, 0]], holes: [], exact: false };
  const faces = [levelFaces(topo, flat, 0, true), levelFaces(topo, flat, flat.t, false)];
  const levels = [facesLoops(call, s, topo, faces[0], flat), facesLoops(call, s, topo, faces[1], flat)];
  const valid = [levelValid(levels[0]), levelValid(levels[1])];
  debug("levels: valid", valid, "loops", levels.map((l) => l?.length), "w h t", flat.w, flat.h, flat.t);
  if (!valid[0] && !valid[1]) return rectangle;
  let at = valid[0] ? 0 : 1;
  if (valid[0] && valid[1]) {
    at = Math.abs(levels[1]![0].area) > Math.abs(levels[0]![0].area) ? 1 : 0;
    const big = levels[at]![0].bounds, small = levels[1 - at]![0].bounds;
    if (small.x0 < big.x0 - NEST_NEAR || small.y0 < big.y0 - NEST_NEAR || small.x1 > big.x1 + NEST_NEAR || small.y1 > big.y1 + NEST_NEAR) return rectangle;
  }
  // a side sticking out between the bottom and the top: the cut at half the thickness, or the rectangle
  if (!facesReach(call, s, faces[at], flat)) { debug("level", at, "doesn't reach the box: cut"); return cutShape(call, s, flat) ?? rectangle; }
  const loops = levels[at]!;
  const other = valid[1 - at] ? levels[1 - at]! : [];
  const holes: Entry[][] = [];
  for (let i = 1; i < loops.length; i++) {
    let hole: Loop | undefined;
    for (let j = 1; j < other.length && !hole; j++)
      if (loopsOverlap(loops[i], other[j])) hole = Math.abs(other[j].area) < Math.abs(loops[i].area) ? other[j] : loops[i];
    if (!hole && holeThrough(call, s, flat, loops[i])) hole = loops[i];
    if (hole) holes.push(entries(hole, false));
  }
  return { outer: entries(loops[0], true), holes, exact: true };
}

/** nestUpAny: every face lies flat at the bottom or the top, or stands upright: the part may be turned over. */
function upAny(call: Call, s: number, topo: Topology, flat: Flat): boolean {
  const up = flat.up;
  // qFacesParallelToDirection (as local-featurescript has it): planes square to up, cylinders along it
  const parallel = (f: Face) =>
    f.kind === "plane" ? !!f.n && Math.abs(dot(f.n, up)) <= 1e-9 : f.kind === "cylinder" && !!f.axis && Math.hypot(...cross(f.axis, up)) <= 1e-9;
  const rest = topo.faces.map((f, i) => [f, i] as const).filter(([f]) => !parallel(f));
  for (const [f] of rest) {
    if (f.kind !== "plane" || !f.n) continue;
    const nz = dirFlat(flat, f.n)[2];
    const z = toFlat(flat, f.o!)[2];
    if (Math.abs(nz) > 1 - 1e-9 ? Math.abs(z) > NEST_SAME_THICKNESS && Math.abs(z - flat.t) > NEST_SAME_THICKNESS : Math.abs(nz) > 1e-6) return false;
  }
  const uv: number[] = [];
  for (const u of [0.1, 0.5, 0.9]) for (const v of [0.1, 0.5, 0.9]) uv.push(u, v);
  for (const [f, i] of rest) {
    if (f.kind === "plane" && f.n) continue;
    for (const n of call({ op: "normals", s, face: i, uv }) as (V3 | null)[]) if (n && Math.abs(dirFlat(flat, n)[2]) > 1e-6) return false;
  }
  return true;
}

/** nestMeasure: the check: box, footprint, and the footprint's edges (count, length, middle, spread). */
function measure(call: Call, s: number, topo: Topology, flat: Flat): { area: number; check: string } {
  const faces = topo.faces.map((f, i) => [f, i] as const)
    .filter(([f]) => f.kind === "plane" && !!f.n && dirFlat(flat, f.n)[2] < -1 + 1e-9 && Math.abs(toFlat(flat, f.o!)[2] / 1000) < 1e-2)
    .map(([, i]) => i);
  const area = faces.reduce((a, i) => a + topo.faces[i].area!, 0);
  let numbers = [flat.w, flat.h, round(area * 100)];
  const edges = faces.length ? edgesOf(topo, faces).filter((e) => topo.edges[e].kind !== "hidden" && topo.edges[e].kind !== "none") : [];
  if (edges.length) {
    const m = call({ op: "edgeMass", s, edges, o: fromFlat(flat, [flat.w / 2, flat.h / 2, 0]), x: flat.x, z: flat.up });
    const I = m.inertia as number[];
    numbers = [...numbers, edges.length, m.length * 1000, Math.abs(m.centroid[0] * 1000), Math.abs(m.centroid[1] * 1000), I[0] * 1000, I[4] * 1000, I[1] * 1000];
  }
  numbers = numbers.map(round);
  return { area: numbers[2], check: numbers.map((n) => String(n)).join(",") };
}

// ---------------------------------------------------------------- one body

/** A solid as Sheet layout exports it, or a reason it can't be one. */
export function stepPart(call: Call, s: number): StepPart | { error: string } {
  const topo = call({ op: "topology", s }) as Topology;
  const up = upOf(topo);
  if (!up) return { error: "has no flat face" };
  const flat = flatOf(call, s, up);
  const { check } = measure(call, s, topo, flat);
  const shape = shapeOf(call, s, topo, flat);
  return { w: flat.w, h: flat.h, t: flat.t, up: upAny(call, s, topo, flat) ? "any" : "fixed", check, outline: shape.outer, holes: shape.holes, exact: shape.exact, flat,
    facts: factsOf(topo, flat, !shape.exact ? "box" : shape.cut ? "cut" : "face") };
}

/** For checking against Sheet layout: each level's loops (start point, bounds, area), as nestShape sees them. */
export function levelsOf(call: Call, s: number) {
  const topo = call({ op: "topology", s }) as Topology;
  const flat = flatOf(call, s, upOf(topo)!);
  const faces = [levelFaces(topo, flat, 0, true), levelFaces(topo, flat, flat.t, false)];
  return faces.map((f) => (facesLoops(call, s, topo, f, flat) ?? []).map((l) => ({ start: l.polygon[0], bounds: l.bounds, area: l.area, kinds: l.edges.map((e) => e.kind + (e.closed ? "*" : "")).join(" ") })));
}

// ---------------------------------------------------------------- as the export's text has it (nestExternal.fs)

/** nestDecimal's rounding, as a number. */
export const decimal = (value: number, digits: number) => round(value * 10 ** digits) / 10 ** digits;

/** An entry list as the export writes it: mm to 3 decimals, bulges, knots and weights to 6 (knots on 0 to 1). */
export function entriesInMm(list: Entry[]): LayoutLoop {
  const out: LayoutLoop = [];
  for (const [x, y, e] of list) {
    out.push(decimal(x / 1000, 3), decimal(y / 1000, 3));
    if (typeof e === "number") { out.push(decimal(e, 6)); continue; }
    const a = e.knots[e.degree], b = e.knots[e.knots.length - 1 - e.degree];
    out.push({
      degree: e.degree,
      knots: e.knots.map((k) => decimal((k - a) / (b - a), 6)),
      points: e.points.flatMap((p) => [decimal(p[0] / 1000, 3), decimal(p[1] / 1000, 3)]),
      ...(e.weights ? { weights: e.weights.map((w) => decimal(w, 6)) } : {}),
      ...(e.periodic ? { periodic: true } : {}),
    });
  }
  return out;
}

/** The part as an export part (nest-layout format): sizes in mm. */
export function exportPart(p: StepPart, id: string, copies = 1): Part {
  return {
    id, copies, w: decimal(p.w / 1000, 3), h: decimal(p.h / 1000, 3), t: decimal(p.t / 1000, 3), up: p.up, check: p.check,
    outline: entriesInMm(p.outline), ...(p.holes.length ? { holes: p.holes.map(entriesInMm) } : {}),
  };
}

export { NEST_TOLERANCE };
