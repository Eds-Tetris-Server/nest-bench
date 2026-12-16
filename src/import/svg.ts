// An SVG reader, written for nest-bench: the outlines of paths, rects, circles, ellipses, lines, polylines and polygons,
// through groups, <use> and transforms, exact (Béziers as B-splines, circular arcs as bulges, elliptical ones as
// rational splines). Lengths are the root's user units, y turned to point up; the root's width and viewBox say how
// long one is (the review can change it). Text and images are counted and left out; fills and strokes don't matter.
import type { Drawn } from "./chain.ts";
import type { Drawing, LayerInfo, Units } from "./dxf.ts";
import {
  type Mat, type Piece, type Pt, IDENTITY, bulgeOf, conicSpline, dist, makeSpline, multiply, rotate, scale, transformPiece, translate,
} from "./geom.ts";

// ---------------------------------------------------------------- a small XML reader

export interface El { name: string; attrs: Record<string, string>; children: El[] }

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
function decode(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (all, e: string) => {
    if (e[0] === "#") return String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
    return ENTITIES[e] ?? all;
  });
}

export function parseXml(text: string): El {
  const root: El = { name: "#root", attrs: {}, children: [] };
  const stack: El[] = [root];
  let i = 0;
  while (i < text.length) {
    const lt = text.indexOf("<", i);
    if (lt < 0) break;
    if (text.startsWith("<!--", lt)) { const e = text.indexOf("-->", lt + 4); i = e < 0 ? text.length : e + 3; continue; }
    if (text.startsWith("<![CDATA[", lt)) { const e = text.indexOf("]]>", lt); i = e < 0 ? text.length : e + 3; continue; }
    if (text.startsWith("<?", lt)) { const e = text.indexOf("?>", lt); i = e < 0 ? text.length : e + 2; continue; }
    if (text.startsWith("<!", lt)) {
      // a DOCTYPE, maybe with [an internal subset]
      let depth = 0, k = lt + 2;
      for (; k < text.length; k++) {
        if (text[k] === "[") depth++;
        else if (text[k] === "]") depth--;
        else if (text[k] === ">" && depth <= 0) break;
      }
      i = k + 1;
      continue;
    }
    if (text[lt + 1] === "/") {
      const e = text.indexOf(">", lt);
      const name = text.slice(lt + 2, e).trim();
      for (let k = stack.length - 1; k > 0; k--) if (stack[k].name === name) { stack.length = k; break; }
      i = e + 1;
      continue;
    }
    // an element: its name, then attributes, then > or />
    const m = /^<([^\s/>]+)/.exec(text.slice(lt, lt + 200));
    if (!m) { i = lt + 1; continue; }
    const el: El = { name: m[1], attrs: {}, children: [] };
    let k = lt + m[0].length;
    const attr = /\s*([^\s=/>]+)\s*=\s*("([^"]*)"|'([^']*)')|\s*(\/?>)/y;
    let closed = false;
    for (;;) {
      attr.lastIndex = k;
      const a = attr.exec(text);
      if (!a) { k = text.indexOf(">", k) + 1 || text.length; break; }
      k = attr.lastIndex;
      if (a[5]) { closed = a[5] === "/>"; break; }
      el.attrs[a[1]] = decode(a[3] ?? a[4] ?? "");
    }
    stack[stack.length - 1].children.push(el);
    if (!closed) stack.push(el);
    i = k;
  }
  return root;
}

// ---------------------------------------------------------------- numbers, lengths, transforms

const NUMBER = /[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/g;
const numbers = (s: string | undefined) => (s ? (s.match(NUMBER) || []).map(Number) : []);
const num = (s: string | undefined, d = 0) => { const n = numbers(s); return n.length ? n[0] : d; };

const MM_PER: Record<string, number> = { mm: 1, cm: 10, in: 25.4, pt: 25.4 / 72, pc: 25.4 / 6, px: 25.4 / 96, "": 25.4 / 96, q: 0.25 };
/** A length with its unit, in mm; null when it has none that is absolute (a percentage, or nothing). */
function lengthMm(s: string | undefined): { mm: number; unit: string } | null {
  if (!s) return null;
  const m = /^\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)\s*([a-z%]*)\s*$/i.exec(s);
  if (!m) return null;
  const unit = m[2].toLowerCase();
  const per = MM_PER[unit];
  return per === undefined ? null : { mm: parseFloat(m[1]) * per, unit: unit || "px" };
}

export function parseTransform(s: string | undefined): Mat {
  let m: Mat = IDENTITY;
  if (!s) return m;
  const re = /(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^)]*)\)/g;
  let f: RegExpExecArray | null;
  while ((f = re.exec(s))) {
    const a = numbers(f[2]);
    let t: Mat = IDENTITY;
    switch (f[1]) {
      case "matrix": if (a.length >= 6) t = [a[0], a[1], a[2], a[3], a[4], a[5]]; break;
      case "translate": t = translate(a[0] ?? 0, a[1] ?? 0); break;
      case "scale": t = scale(a[0] ?? 1, a[1] ?? a[0] ?? 1); break;
      case "rotate":
        t = rotate(a[0] ?? 0);
        if (a.length >= 3) t = multiply(translate(a[1], a[2]), multiply(t, translate(-a[1], -a[2])));
        break;
      case "skewX": t = [1, 0, Math.tan(((a[0] ?? 0) * Math.PI) / 180), 1, 0, 0]; break;
      case "skewY": t = [1, Math.tan(((a[0] ?? 0) * Math.PI) / 180), 0, 1, 0, 0]; break;
    }
    m = multiply(m, t);
  }
  return m;
}

function styleOf(el: El): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of ["display", "visibility", "stroke"]) if (el.attrs[k] !== undefined) out[k] = el.attrs[k].trim();
  for (const decl of (el.attrs.style || "").split(";")) {
    const c = decl.indexOf(":");
    if (c > 0) out[decl.slice(0, c).trim().toLowerCase()] = decl.slice(c + 1).trim();
  }
  return out;
}

// ---------------------------------------------------------------- paths

const pt = (x: number, y: number): Pt => ({ x, y });

/** An SVG arc (endpoint form) as pieces: circular ones as bulges, elliptical ones as splines (SVG 1.1, F.6.5). */
function arcPieces(p: Pt, rx: number, ry: number, phiDeg: number, large: boolean, sweepFlag: boolean, q: Pt): Piece[] {
  if (dist(p, q) < 1e-12) return [];
  rx = Math.abs(rx); ry = Math.abs(ry);
  if (rx === 0 || ry === 0) return [{ kind: "line", a: p, b: q }];
  const phi = (phiDeg * Math.PI) / 180, cos = Math.cos(phi), sin = Math.sin(phi);
  const dx = (p.x - q.x) / 2, dy = (p.y - q.y) / 2;
  const x1 = cos * dx + sin * dy, y1 = -sin * dx + cos * dy;
  const lambda = (x1 * x1) / (rx * rx) + (y1 * y1) / (ry * ry);
  if (lambda > 1) { const s = Math.sqrt(lambda); rx *= s; ry *= s; }
  const num2 = rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1;
  const den = rx * rx * y1 * y1 + ry * ry * x1 * x1;
  let k = Math.sqrt(Math.max(0, num2 / den));
  if (large === sweepFlag) k = -k;
  const cx1 = (k * rx * y1) / ry, cy1 = (-k * ry * x1) / rx;
  const c = pt(cos * cx1 - sin * cy1 + (p.x + q.x) / 2, sin * cx1 + cos * cy1 + (p.y + q.y) / 2);
  const ang = (ux: number, uy: number, vx: number, vy: number) => Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
  const t1 = ang(1, 0, (x1 - cx1) / rx, (y1 - cy1) / ry);
  let dt = ang((x1 - cx1) / rx, (y1 - cy1) / ry, (-x1 - cx1) / rx, (-y1 - cy1) / ry);
  if (!sweepFlag && dt > 0) dt -= 2 * Math.PI;
  else if (sweepFlag && dt < 0) dt += 2 * Math.PI;
  const halves = Math.abs(dt) > Math.PI ? 2 : 1;
  const out: Piece[] = [];
  if (Math.abs(rx - ry) <= 1e-9 * Math.max(rx, ry)) {
    // a circle: the ends as given, the middle (when cut in two) on the circle
    let a = p;
    for (let h = 1; h <= halves; h++) {
      const t = t1 + (dt * h) / halves;
      const b = h === halves ? q : pt(c.x + rx * Math.cos(t + phi), c.y + rx * Math.sin(t + phi));
      out.push({ kind: "arc", a, b, bulge: bulgeOf(dt / halves) });
      a = b;
    }
    return out;
  }
  const m = pt(rx * cos, rx * sin), n = pt(-ry * sin, ry * cos);
  for (let h = 0; h < halves; h++) {
    const s = makeSpline(conicSpline(c, m, n, t1 + (dt * h) / halves, dt / halves));
    if (s) out.push(s);
  }
  // (the ends exactly where the path says)
  if (out.length) { out[0] = { ...out[0], a: p }; out[out.length - 1] = { ...out[out.length - 1], b: q }; }
  return out;
}

function bezier(points: Pt[]): Piece | null {
  const flat: number[] = [];
  for (const q of points) flat.push(q.x, q.y);
  const d = points.length - 1;
  return makeSpline({ degree: d, knots: [...Array(d + 1).fill(0), ...Array(d + 1).fill(1)], points: flat });
}

export function pathPieces(d: string): Piece[] {
  const out: Piece[] = [];
  const tokens = d.match(/[MmLlHhVvCcSsQqTtAaZz]|[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/g) || [];
  let i = 0, cmd = "";
  let cur = pt(0, 0), start = pt(0, 0), lastC: Pt | null = null, lastQ: Pt | null = null;
  const isCmd = (t: string | undefined) => t !== undefined && /^[A-Za-z]$/.test(t);
  const n = () => parseFloat(tokens[i++]);
  // arc flags may be written together ("a1 1 0 00 10 10"): read one digit
  const flag = () => {
    const t = tokens[i];
    if (t === "0" || t === "1") { i++; return t === "1"; }
    tokens[i] = t.slice(1);
    return t[0] === "1";
  };
  const line = (q: Pt) => { if (dist(cur, q) > 0) out.push({ kind: "line", a: cur, b: q }); cur = q; };
  while (i < tokens.length) {
    if (isCmd(tokens[i])) cmd = tokens[i++];
    else if (!cmd) { i++; continue; }
    const rel = cmd === cmd.toLowerCase();
    const o = rel ? cur : pt(0, 0);
    const C = cmd.toUpperCase();
    let keepC: Pt | null = null, keepQ: Pt | null = null;
    try {
      switch (C) {
        case "M": cur = start = pt(o.x + n(), o.y + n()); cmd = rel ? "l" : "L"; break;
        case "L": line(pt(o.x + n(), o.y + n())); break;
        case "H": line(pt((rel ? cur.x : 0) + n(), cur.y)); break;
        case "V": line(pt(cur.x, (rel ? cur.y : 0) + n())); break;
        case "C": {
          const c1 = pt(o.x + n(), o.y + n()), c2 = pt(o.x + n(), o.y + n()), q = pt(o.x + n(), o.y + n());
          const s = bezier([cur, c1, c2, q]); if (s) out.push(s);
          cur = q; keepC = c2; break;
        }
        case "S": {
          const c1: Pt = lastC ? pt(2 * cur.x - lastC.x, 2 * cur.y - lastC.y) : cur;
          const c2 = pt(o.x + n(), o.y + n()), q = pt(o.x + n(), o.y + n());
          const s = bezier([cur, c1, c2, q]); if (s) out.push(s);
          cur = q; keepC = c2; break;
        }
        case "Q": {
          const c1 = pt(o.x + n(), o.y + n()), q = pt(o.x + n(), o.y + n());
          const s = bezier([cur, c1, q]); if (s) out.push(s);
          cur = q; keepQ = c1; break;
        }
        case "T": {
          const c1: Pt = lastQ ? pt(2 * cur.x - lastQ.x, 2 * cur.y - lastQ.y) : cur;
          const q = pt(o.x + n(), o.y + n());
          const s = bezier([cur, c1, q]); if (s) out.push(s);
          cur = q; keepQ = c1; break;
        }
        case "A": {
          const rx = n(), ry = n(), phi = n(), large = flag(), sweep = flag();
          const q = pt(o.x + n(), o.y + n());
          out.push(...arcPieces(cur, rx, ry, phi, large, sweep, q));
          cur = q; break;
        }
        case "Z": line(start); cur = start; break;
        default: i++;
      }
    } catch {
      break;
    }
    if ([cur.x, cur.y].some((v) => !Number.isFinite(v))) break;      // (ran out of numbers)
    lastC = keepC; lastQ = keepQ;
  }
  // splines whose control points all lie on one line are straight lines
  return out.map((p) => {
    if (p.kind !== "spline" || p.spline.weights) return p;
    const s = p.spline.points, ax = p.a.x, ay = p.a.y, bx = p.b.x - ax, by = p.b.y - ay, l = Math.hypot(bx, by);
    if (!(l > 0)) return p;
    for (let k = 0; k < s.length; k += 2) {
      const t = ((s[k] - ax) * bx + (s[k + 1] - ay) * by) / (l * l);
      if (Math.abs((s[k] - ax) * by - (s[k + 1] - ay) * bx) / l > 1e-9 || t < -1e-9 || t > 1 + 1e-9) return p;
    }
    return { kind: "line", a: p.a, b: p.b };
  });
}

function ellipsePieces(cx: number, cy: number, rx: number, ry: number): Piece[] {
  if (!(rx > 0 && ry > 0)) return [];
  if (rx === ry) {
    const a = pt(cx + rx, cy), b = pt(cx - rx, cy);
    return [{ kind: "arc", a, b, bulge: 1 }, { kind: "arc", a: b, b: a, bulge: 1 }];
  }
  const s = makeSpline(conicSpline(pt(cx, cy), pt(rx, 0), pt(0, ry), 0, 2 * Math.PI));
  return s ? [s] : [];
}

function rectPieces(el: El): Piece[] {
  const x = num(el.attrs.x), y = num(el.attrs.y), w = num(el.attrs.width), h = num(el.attrs.height);
  if (!(w > 0 && h > 0)) return [];
  let rx = el.attrs.rx !== undefined ? num(el.attrs.rx) : NaN, ry = el.attrs.ry !== undefined ? num(el.attrs.ry) : NaN;
  if (Number.isNaN(rx)) rx = Number.isNaN(ry) ? 0 : ry;
  if (Number.isNaN(ry)) ry = rx;
  rx = Math.min(Math.max(rx, 0), w / 2); ry = Math.min(Math.max(ry, 0), h / 2);
  if (!rx || !ry) {
    const c = [pt(x, y), pt(x + w, y), pt(x + w, y + h), pt(x, y + h)];
    return c.map((a, k) => ({ kind: "line" as const, a, b: c[(k + 1) % 4] }));
  }
  // as a path: the four sides and the four corners (SVG's y points down, so the corners turn clockwise there)
  return pathPieces(`M${x + rx},${y}H${x + w - rx}A${rx},${ry} 0 0 1 ${x + w},${y + ry}V${y + h - ry}` +
    `A${rx},${ry} 0 0 1 ${x + w - rx},${y + h}H${x + rx}A${rx},${ry} 0 0 1 ${x},${y + h - ry}V${y + ry}A${rx},${ry} 0 0 1 ${x + rx},${y}Z`);
}

// ---------------------------------------------------------------- the document

export function readSvg(text: string): Drawing {
  const doc = parseXml(text);
  const svg = doc.children.find((e) => e.name === "svg" || e.name.endsWith(":svg"));
  if (!svg) throw new Error("This isn't an SVG: there is no <svg> element in it.");
  const local = (e: El) => (e.name.includes(":") ? e.name.slice(e.name.indexOf(":") + 1) : e.name);
  const ids = new Map<string, El>();
  const index = (e: El) => { if (e.attrs.id) ids.set(e.attrs.id, e); e.children.forEach(index); };
  index(svg);

  // ---- units: the root's width over its viewBox
  const vb = numbers(svg.attrs.viewBox);
  const width = lengthMm(svg.attrs.width);
  let units: Units;
  let root: Mat = IDENTITY;
  if (vb.length === 4 && vb[2] > 0) {
    root = translate(-vb[0], -vb[1]);
    units = width && width.unit !== "px" ? { label: "from the width", mmPerUnit: width.mm / vb[2], from: `width ${svg.attrs.width} over a viewBox ${vb[2]} wide` }
      : width ? { label: "px", mmPerUnit: width.mm / vb[2], from: `width ${svg.attrs.width} (px, 96 to the inch) over a viewBox ${vb[2]} wide` }
      : { label: "px", mmPerUnit: null, from: "no width: one unit taken as a px (96 to the inch)?" };
  } else {
    units = width && width.unit !== "px" ? { label: "px", mmPerUnit: 25.4 / 96, from: "no viewBox: px, 96 to the inch" }
      : { label: "px", mmPerUnit: null, from: "no size given: one unit taken as a px (96 to the inch)?" };
  }

  const drawn: Drawn[] = [];
  const skipped: Record<string, number> = {};
  const skip = (what: string) => { skipped[what] = (skipped[what] || 0) + 1; };
  const NOT_DRAWN = new Set(["defs", "symbol", "clipPath", "mask", "marker", "pattern", "linearGradient", "radialGradient",
    "filter", "style", "script", "title", "desc", "metadata", "namedview", "foreignObject"]);

  function walk(el: El, m: Mat, layer: string, stroke: string, depth: number, viaUse = false) {
    const name = local(el);
    if (NOT_DRAWN.has(name) && !(viaUse && name === "symbol")) return;
    const style = styleOf(el);
    if (style.display === "none" || style.visibility === "hidden") return;
    if (style.stroke !== undefined) stroke = style.stroke;
    if (el.attrs["inkscape:groupmode"] === "layer") layer = el.attrs["inkscape:label"] || el.attrs.id || layer;
    const mat = multiply(m, parseTransform(el.attrs.transform));
    const emit = (pieces: Piece[]) => {
      const l = layer || (stroke && stroke !== "none" ? `stroke ${stroke}` : "no layer");
      for (const p of pieces) drawn.push({ piece: transformPiece(p, mat), layer: l });
    };
    const a = el.attrs;
    switch (name) {
      case "svg": case "g": case "a": case "switch": case "symbol":
        for (const c of el.children) walk(c, name === "svg" && depth > 0 ? multiply(mat, translate(num(a.x), num(a.y))) : mat, layer, stroke, depth + 1);
        return;
      case "use": {
        const ref = (a.href || a["xlink:href"] || "").replace(/^#/, "");
        const target = ids.get(ref);
        if (!target || depth > 32) { skip("use without its target"); return; }
        walk(target, multiply(mat, translate(num(a.x), num(a.y))), layer, stroke, depth + 1, true);
        return;
      }
      case "path": emit(pathPieces(a.d || "")); return;
      case "rect": emit(rectPieces(el)); return;
      case "circle": emit(ellipsePieces(num(a.cx), num(a.cy), num(a.r), num(a.r))); return;
      case "ellipse": emit(ellipsePieces(num(a.cx), num(a.cy), num(a.rx), num(a.ry))); return;
      case "line": emit(pathPieces(`M${num(a.x1)},${num(a.y1)}L${num(a.x2)},${num(a.y2)}`)); return;
      case "polyline": case "polygon": {
        const v = numbers(a.points);
        if (v.length < 4) return;
        emit(pathPieces(`M${v.slice(0, 2 * Math.floor(v.length / 2)).join(" ")}${name === "polygon" ? "Z" : ""}`));
        return;
      }
      default:
        skip(name);
    }
  }
  // y up: the SVG's y points down
  walk(svg, multiply(scale(1, -1), root), "", "", 0);

  const counts = new Map<string, number>();
  for (const d of drawn) counts.set(d.layer, (counts.get(d.layer) || 0) + 1);
  const layers: LayerInfo[] = [...counts].map(([name, pieces]) => ({ name, pieces, off: false }));
  return { drawn, layers, units, skipped, problems: [] };
}
