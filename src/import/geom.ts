// Curves as drawn: lines, circular arcs (bulges) and B-splines, the three kinds a nest-layout loop holds
// (nest-pack's FORMAT.md). Everything here stays exact: arcs stay arcs under a turn, a move, a mirror or an even scale;
// under any other transform (an uneven scale, a skew) an arc becomes the rational spline that is exactly its image.
import type { Spline } from "nest-pack";

export type Pt = { x: number; y: number };

/** One piece of a contour, from a to b. A spline runs over u from 0 (a) to 1 (b). */
export type Piece =
  | { kind: "line"; a: Pt; b: Pt }
  | { kind: "arc"; a: Pt; b: Pt; bulge: number }
  | { kind: "spline"; a: Pt; b: Pt; spline: Spline };

/** An affine transform, as SVG writes it: x' = a x + c y + e, y' = b x + d y + f. */
export type Mat = [number, number, number, number, number, number];

export const IDENTITY: Mat = [1, 0, 0, 1, 0, 0];

export const dist = (p: Pt, q: Pt) => Math.hypot(p.x - q.x, p.y - q.y);

export function apply(m: Mat, p: Pt): Pt {
  return { x: m[0] * p.x + m[2] * p.y + m[4], y: m[1] * p.x + m[3] * p.y + m[5] };
}

/** m after n: (m · n)(p) = m(n(p)). */
export function multiply(m: Mat, n: Mat): Mat {
  return [
    m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5],
  ];
}

export const translate = (x: number, y: number): Mat => [1, 0, 0, 1, x, y];
export const scale = (sx: number, sy = sx): Mat => [sx, 0, 0, sy, 0, 0];
export function rotate(degrees: number): Mat {
  const r = (degrees * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r);
  return [c, s, -s, c, 0, 0];
}

const det = (m: Mat) => m[0] * m[3] - m[1] * m[2];

/** A turn, a mirror and an even scale (circles stay circles). */
export function isSimilar(m: Mat): boolean {
  const s = Math.abs(det(m));
  if (!(s > 0)) return false;
  const eps = 1e-9 * s;
  return Math.abs(m[0] * m[0] + m[1] * m[1] - (m[2] * m[2] + m[3] * m[3])) <= eps &&
    Math.abs(m[0] * m[2] + m[1] * m[3]) <= eps;
}

// ---------------------------------------------------------------- arcs

/** The centre and radius of an arc from p to q with bulge b (b not 0). */
export function arcCentre(p: Pt, q: Pt, b: number): { c: Pt; r: number } {
  const k = (1 - b * b) / (4 * b);
  const c = { x: (p.x + q.x) / 2 - (q.y - p.y) * k, y: (p.y + q.y) / 2 + (q.x - p.x) * k };
  return { c, r: (dist(p, q) * (1 + b * b)) / (4 * Math.abs(b)) };
}

/** A point of an arc from p to q with bulge b, s from 0 (p) to 1 (q). */
export function arcPoint(p: Pt, q: Pt, b: number, s: number): Pt {
  const { c } = arcCentre(p, q, b);
  const a = 4 * Math.atan(b) * s, dx = p.x - c.x, dy = p.y - c.y;
  return { x: c.x + dx * Math.cos(a) - dy * Math.sin(a), y: c.y + dx * Math.sin(a) + dy * Math.cos(a) };
}

/** The bulge of an arc that sweeps this many radians (positive: counterclockwise). */
export const bulgeOf = (sweep: number) => Math.tan(sweep / 4);

// ---------------------------------------------------------------- splines

/** A point of a B-spline at u (de Boor, with weights; FORMAT.md's own code). */
export function splinePoint({ degree: p, knots, points, weights }: Spline, u: number): Pt {
  const n = points.length / 2;
  let k = p;
  while (k < n - 1 && u >= knots[k + 1]) k++;
  const d: number[][] = [];
  for (let j = 0; j <= p; j++) {
    const i = k - p + j, w = weights ? weights[i] : 1;
    d.push([points[2 * i] * w, points[2 * i + 1] * w, w]);
  }
  for (let r = 1; r <= p; r++) {
    for (let j = p; j >= r; j--) {
      const i = k - p + j, span = knots[i + p - r + 1] - knots[i];
      const t = span > 0 ? (u - knots[i]) / span : 0;
      d[j] = d[j].map((v, c) => (1 - t) * d[j - 1][c] + t * v);
    }
  }
  return { x: d[p][0] / d[p][2], y: d[p][1] / d[p][2] };
}

/** The spline's knots moved so its curve runs over u from 0 to 1. Null when the knots don't fit the points. */
export function normaliseSpline(s: Spline): Spline | null {
  const n = s.points.length / 2, p = s.degree;
  if (!Number.isInteger(n) || p < 1 || n <= p || s.knots.length !== n + p + 1) return null;
  for (let i = 1; i < s.knots.length; i++) if (s.knots[i] < s.knots[i - 1]) return null;
  if (s.weights && (s.weights.length !== n || s.weights.some((w) => !(w > 0)))) return null;
  const k0 = s.knots[p], k1 = s.knots[n];
  if (!(k1 > k0)) return null;
  const out: Spline = { degree: p, knots: s.knots.map((k) => (k - k0) / (k1 - k0)), points: s.points.slice() };
  out.knots[p] = 0;
  out.knots[n] = 1;
  if (s.weights && s.weights.some((w) => w !== 1)) out.weights = s.weights.slice();
  if (s.periodic) out.periodic = true;
  return out;
}

/** The same spline run the other way (its knots on 0 to 1). */
export function reverseSpline(s: Spline): Spline {
  const points: number[] = [];
  for (let i = s.points.length - 2; i >= 0; i -= 2) points.push(s.points[i], s.points[i + 1]);
  const out: Spline = { ...s, knots: s.knots.map((k) => 1 - k).reverse(), points };
  if (s.weights) out.weights = s.weights.slice().reverse();
  return out;
}

/** Whether the curve starts at its first control point and ends at its last (so moving those moves its ends). */
export function isClamped(s: Spline): boolean {
  const p = s.degree, k = s.knots, m = k.length;
  for (let i = 1; i <= p; i++) if (k[i] !== k[0] || k[m - 1 - i] !== k[m - 1]) return false;
  return k[0] === 0 && k[m - 1] === 1;
}

/**
 * An arc of a conic as an exact rational quadratic spline: E(t) = c + m cos t + n sin t, t from t0 over sweep (an ellipse,
 * or a circle when m and n are perpendicular and as long). Cut into pieces of at most a quarter turn, each a rational
 * Bézier with its middle weight cos(half its sweep).
 */
export function conicSpline(c: Pt, m: Pt, n: Pt, t0: number, sweep: number): Spline {
  const k = Math.max(1, Math.ceil(Math.abs(sweep) / (Math.PI / 2) - 1e-9));
  const h = sweep / k / 2, w = Math.cos(h);
  const at = (t: number, f = 1) => [c.x + (m.x * Math.cos(t) + n.x * Math.sin(t)) * f, c.y + (m.y * Math.cos(t) + n.y * Math.sin(t)) * f];
  const points: number[] = [...at(t0)];
  const weights: number[] = [1];
  const knots = [0, 0, 0];
  for (let i = 0; i < k; i++) {
    const ta = t0 + 2 * h * i;
    const mid = at(ta + h, 1 / w);
    points.push(mid[0], mid[1], ...at(ta + 2 * h));
    weights.push(w, 1);
    if (i < k - 1) knots.push((i + 1) / k, (i + 1) / k);
  }
  knots.push(1, 1, 1);
  return { degree: 2, knots, points, weights };
}

/** An arc from p to q with bulge b, as the rational spline that is exactly it. */
export function arcSpline(p: Pt, q: Pt, b: number): Spline {
  const { c, r } = arcCentre(p, q, b);
  const t0 = Math.atan2(p.y - c.y, p.x - c.x);
  return conicSpline(c, { x: r, y: 0 }, { x: 0, y: r }, t0, 4 * Math.atan(b));
}

function splinePiece(spline: Spline): Piece {
  return { kind: "spline", a: splinePoint(spline, 0), b: splinePoint(spline, 1), spline };
}

/** A spline as a piece, its knots on 0 to 1; null when it isn't a B-spline. */
export function makeSpline(s: Spline): Piece | null {
  const n = normaliseSpline(s);
  return n && splinePiece(n);
}

// ---------------------------------------------------------------- pieces

export function reversePiece(p: Piece): Piece {
  if (p.kind === "line") return { kind: "line", a: p.b, b: p.a };
  if (p.kind === "arc") return { kind: "arc", a: p.b, b: p.a, bulge: -p.bulge };
  return { kind: "spline", a: p.b, b: p.a, spline: reverseSpline(p.spline) };
}

/** The piece moved by m: exact (an arc under an uneven scale or skew becomes a spline). */
export function transformPiece(p: Piece, m: Mat): Piece {
  if (p.kind === "line") return { kind: "line", a: apply(m, p.a), b: apply(m, p.b) };
  if (p.kind === "arc") {
    if (isSimilar(m)) return { kind: "arc", a: apply(m, p.a), b: apply(m, p.b), bulge: det(m) < 0 ? -p.bulge : p.bulge };
    return transformPiece({ kind: "spline", a: p.a, b: p.b, spline: arcSpline(p.a, p.b, p.bulge) }, m);
  }
  const points: number[] = [];
  for (let i = 0; i < p.spline.points.length; i += 2) {
    const q = apply(m, { x: p.spline.points[i], y: p.spline.points[i + 1] });
    points.push(q.x, q.y);
  }
  return { kind: "spline", a: apply(m, p.a), b: apply(m, p.b), spline: { ...p.spline, points } };
}

/** A point of the piece, s from 0 (a) to 1 (b). */
export function pieceAt(p: Piece, s: number): Pt {
  if (p.kind === "line") return { x: p.a.x + (p.b.x - p.a.x) * s, y: p.a.y + (p.b.y - p.a.y) * s };
  if (p.kind === "arc") return arcPoint(p.a, p.b, p.bulge, s);
  return splinePoint(p.spline, s);
}

/** Points along the piece, a first, b left out (the next piece starts there). Arcs every degree at most. */
export function pieceSamples(p: Piece, fine = 1): Pt[] {
  if (p.kind === "line") return [p.a];
  let count: number;
  if (p.kind === "arc") count = Math.max(2, Math.ceil((Math.abs(4 * Math.atan(p.bulge)) * 180) / Math.PI * fine));
  else count = Math.max(8, (p.spline.points.length / 2 - p.spline.degree) * 32 * p.spline.degree * fine);
  const out: Pt[] = [p.a];
  for (let i = 1; i < count; i++) out.push(pieceAt(p, i / count));
  return out;
}

/** The piece's box, on the curve itself (an arc's exactly; a spline's to well under a micrometre). */
export function pieceBox(p: Piece): { x0: number; y0: number; x1: number; y1: number } {
  const b = { x0: Math.min(p.a.x, p.b.x), y0: Math.min(p.a.y, p.b.y), x1: Math.max(p.a.x, p.b.x), y1: Math.max(p.a.y, p.b.y) };
  const add = (q: Pt) => {
    b.x0 = Math.min(b.x0, q.x); b.y0 = Math.min(b.y0, q.y); b.x1 = Math.max(b.x1, q.x); b.y1 = Math.max(b.y1, q.y);
  };
  if (p.kind === "line") return b;
  if (p.kind === "arc") {
    const { c, r } = arcCentre(p.a, p.b, p.bulge);
    const sweep = 4 * Math.atan(p.bulge);
    const start = Math.atan2(p.a.y - c.y, p.a.x - c.x);
    for (let k = -8; k <= 8; k++) {
      const t = (k * Math.PI) / 2;
      const s = (t - start) / sweep;
      if (s > 0 && s < 1) add({ x: c.x + r * Math.cos(t), y: c.y + r * Math.sin(t) });
    }
    return b;
  }
  // A spline: dense samples, then each side's extreme refined between its neighbours (golden section).
  const count = Math.max(64, (p.spline.points.length / 2) * 64);
  const us: number[] = [];
  for (let i = 0; i <= count; i++) us.push(i / count);
  const pts = us.map((u) => splinePoint(p.spline, u));
  pts.forEach(add);
  const refine = (f: (q: Pt) => number) => {
    let best = 0;
    for (let i = 1; i < pts.length; i++) if (f(pts[i]) > f(pts[best])) best = i;
    let lo = us[Math.max(0, best - 1)], hi = us[Math.min(count, best + 1)];
    const g = (Math.sqrt(5) - 1) / 2;
    for (let it = 0; it < 60 && hi - lo > 1e-12; it++) {
      const a = hi - g * (hi - lo), c = lo + g * (hi - lo);
      if (f(splinePoint(p.spline, a)) >= f(splinePoint(p.spline, c))) hi = c; else lo = a;
    }
    add(splinePoint(p.spline, (lo + hi) / 2));
  };
  refine((q) => q.x); refine((q) => -q.x); refine((q) => q.y); refine((q) => -q.y);
  return b;
}

export function pieceLength(p: Piece): number {
  if (p.kind === "line") return dist(p.a, p.b);
  if (p.kind === "arc") {
    const { r } = arcCentre(p.a, p.b, p.bulge);
    return r * Math.abs(4 * Math.atan(p.bulge));
  }
  // chords at n and 2n points, extrapolated (Richardson: the chords' error goes as 1/n²)
  const s = pieceSamples(p, 1);
  s.push(p.b);
  let fine = 0, coarse = 0;
  for (let i = 1; i < s.length; i++) fine += dist(s[i - 1], s[i]);
  for (let i = 2; i < s.length; i += 2) coarse += dist(s[i - 2], s[i]);
  return s.length % 2 ? (4 * fine - coarse) / 3 : fine;
}

/** The signed area a loop of pieces encloses (counterclockwise positive): exact for lines and arcs. */
export function loopArea(pieces: Piece[]): number {
  let a = 0;
  for (const p of pieces) {
    if (p.kind === "spline") {
      // the chords' area at n and 2n points, extrapolated (Richardson), as for the length
      const s = pieceSamples(p, 1);
      s.push(p.b);
      let fine = 0, coarse = 0;
      for (let i = 1; i < s.length; i++) fine += s[i - 1].x * s[i].y - s[i].x * s[i - 1].y;
      for (let i = 2; i < s.length; i += 2) coarse += s[i - 2].x * s[i].y - s[i].x * s[i - 2].y;
      a += s.length % 2 ? (4 * fine - coarse) / 3 : fine;
      continue;
    }
    a += p.a.x * p.b.y - p.b.x * p.a.y;
    if (p.kind === "arc") {
      const { r } = arcCentre(p.a, p.b, p.bulge);
      const t = Math.abs(4 * Math.atan(p.bulge));
      a += Math.sign(p.bulge) * r * r * (t - Math.sin(t));
    }
  }
  return a / 2;
}
