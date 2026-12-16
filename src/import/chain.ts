// Loose pieces into contours: ends closer than the join distance are one point, pieces drawn twice count once, and each
// chain is followed until it closes (a loop) or runs out (an open contour, for the review to show).
import { type Piece, type Pt, dist, isClamped, pieceAt, reversePiece } from "./geom.ts";

export interface Contour {
  pieces: Piece[];
  closed: boolean;
  /** Where the source pieces came from (layer names), for the review. */
  layers: string[];
  /** The blocks its pieces came from (DXF INSERTs). */
  blocks?: string[];
}

export interface ChainResult {
  contours: Contour[];
  /** Pieces left out because the same piece was drawn already. */
  duplicates: number;
  /** Points where more than two ends meet (a T, or two loops touching): the chains there may be cut the wrong way. */
  branches: Pt[];
  /** How far apart the farthest two ends joined into one point were, mm. */
  widestJoin: number;
}

export interface Drawn {
  piece: Piece;
  layer: string;
  /** The block it was inserted from (the outermost), when it was: often a part's name. */
  block?: string;
}

/** Whether the piece's end at a (0) or b (1) can be moved without changing what it is (a spline that isn't clamped can't). */
function movable(p: Piece, end: 0 | 1): boolean {
  return p.kind !== "spline" || isClamped(p.spline);
}

function moveEnd(p: Piece, end: 0 | 1, to: Pt): Piece {
  const at = end === 0 ? p.a : p.b;
  if (at.x === to.x && at.y === to.y) return p;
  if (p.kind !== "spline") return end === 0 ? { ...p, a: to } : { ...p, b: to };
  if (!isClamped(p.spline)) return p;
  const points = p.spline.points.slice();
  const i = end === 0 ? 0 : points.length - 2;
  points[i] = to.x;
  points[i + 1] = to.y;
  return end === 0 ? { ...p, a: to, spline: { ...p.spline, points } } : { ...p, b: to, spline: { ...p.spline, points } };
}

export function chain(drawn: Drawn[], join: number): ChainResult {
  // Too short to matter: pieces whose ends are within the join distance and that don't go anywhere (not a whole loop).
  const items = drawn.filter(({ piece: p }) => !(p.kind === "line" && dist(p.a, p.b) <= Math.max(join, 1e-9)));

  // ---- ends into points (a grid of the join distance; ends within it are joined, transitively)
  const ends: Pt[] = [];
  for (const { piece } of items) ends.push(piece.a, piece.b);
  const parent = ends.map((_, i) => i);
  const find = (i: number): number => { while (parent[i] !== i) i = parent[i] = parent[parent[i]]; return i; };
  const cell = Math.max(join, 1e-9);
  const grid = new Map<string, number[]>();
  const key = (x: number, y: number) => `${x},${y}`;
  ends.forEach((p, i) => {
    const gx = Math.floor(p.x / cell), gy = Math.floor(p.y / cell);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (const j of grid.get(key(gx + dx, gy + dy)) || []) {
          if (dist(p, ends[j]) <= join) parent[find(i)] = find(j);
        }
      }
    }
    const k = key(gx, gy);
    const list = grid.get(k);
    if (list) list.push(i); else grid.set(k, [i]);
  });
  const node = ends.map((_, i) => find(i));

  // Each point's place: the end that can't move if there is one (a spline that isn't clamped), else the mean.
  const members = new Map<number, number[]>();
  node.forEach((n, i) => { const m = members.get(n); if (m) m.push(i); else members.set(n, [i]); });
  const where = new Map<number, Pt>();
  let widestJoin = 0;
  for (const [n, list] of members) {
    const fixed = list.find((i) => !movable(items[i >> 1].piece, (i & 1) as 0 | 1));
    let at: Pt;
    if (fixed !== undefined) at = ends[fixed];
    else {
      at = { x: 0, y: 0 };
      for (const i of list) { at.x += ends[i].x; at.y += ends[i].y; }
      at = { x: at.x / list.length, y: at.y / list.length };
    }
    for (const i of list) for (const j of list) widestJoin = Math.max(widestJoin, dist(ends[i], ends[j]));
    where.set(n, at);
  }
  let pieces = items.map(({ piece, layer, block }, k) => ({
    piece: moveEnd(moveEnd(piece, 0, where.get(node[2 * k])!), 1, where.get(node[2 * k + 1])!),
    layer, block, from: node[2 * k], to: node[2 * k + 1],
  }));

  // ---- the same piece drawn twice (either way round): kept once
  const seen = new Map<string, Pt[]>();
  let duplicates = 0;
  pieces = pieces.filter(({ piece, from, to }) => {
    const k = `${piece.kind} ${Math.min(from, to)} ${Math.max(from, to)}`;
    const mid = pieceAt(piece, 0.5);
    const list = seen.get(k);
    if (list && list.some((m) => dist(m, mid) <= Math.max(join, 1e-6))) { duplicates++; return false; }
    if (list) list.push(mid); else seen.set(k, [mid]);
    return true;
  });

  // ---- follow the chains
  const at = new Map<number, number[]>();
  pieces.forEach(({ from, to }, i) => {
    for (const n of from === to ? [from] : [from, to]) { const l = at.get(n); if (l) l.push(i); else at.set(n, [i]); }
  });
  const branches: Pt[] = [];
  for (const [n, list] of at) if (list.length > 2) branches.push(where.get(n)!);
  const used = new Array(pieces.length).fill(false);
  const contours: Contour[] = [];
  const next = (n: number) => (at.get(n) || []).find((i) => !used[i]);

  for (let s = 0; s < pieces.length; s++) {
    if (used[s]) continue;
    used[s] = true;
    const first = pieces[s];
    const run: Piece[] = [first.piece];
    const layers = new Set([first.layer]);
    const blocks = new Set<string>(first.block ? [first.block] : []);
    const start = first.from;
    let end = first.to;
    // forward from its end, then (if it doesn't close) backward from its start
    while (end !== start) {
      const i = next(end);
      if (i === undefined) break;
      used[i] = true;
      const q = pieces[i];
      layers.add(q.layer); if (q.block) blocks.add(q.block);
      if (q.from === end) { run.push(q.piece); end = q.to; } else { run.push(reversePiece(q.piece)); end = q.from; }
    }
    let head = start;
    if (end !== start) {
      for (;;) {
        const i = next(head);
        if (i === undefined) break;
        used[i] = true;
        const q = pieces[i];
        layers.add(q.layer); if (q.block) blocks.add(q.block);
        if (q.to === head) { run.unshift(q.piece); head = q.from; } else { run.unshift(reversePiece(q.piece)); head = q.to; }
        if (head === end) break;
      }
    }
    contours.push({ pieces: run, closed: head === end, layers: [...layers], blocks: [...blocks] });
  }
  return { contours, duplicates, branches, widestJoin };
}
