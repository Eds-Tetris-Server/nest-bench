// Small DXF writers for the tests: a drawing from entities given as [code, value] lists.
export type Ent = [number, string | number][];

export function dxf(entities: Ent[], { insunits, blocks = [] }: { insunits?: number; blocks?: { name: string; base?: [number, number]; entities: Ent[] }[] } = {}): string {
  const out: (string | number)[] = [];
  const put = (list: Ent) => { for (const [c, v] of list) out.push(c, v); };
  if (insunits !== undefined) put([[0, "SECTION"], [2, "HEADER"], [9, "$INSUNITS"], [70, insunits], [0, "ENDSEC"]]);
  put([[0, "SECTION"], [2, "TABLES"], [0, "TABLE"], [2, "LAYER"], [0, "LAYER"], [2, "cut"], [70, 0], [62, 7],
    [0, "LAYER"], [2, "hidden"], [70, 0], [62, -7], [0, "ENDTAB"], [0, "ENDSEC"]]);
  put([[0, "SECTION"], [2, "BLOCKS"]]);
  for (const b of blocks) {
    put([[0, "BLOCK"], [8, "0"], [2, b.name], [70, 0], [10, b.base?.[0] ?? 0], [20, b.base?.[1] ?? 0]]);
    for (const e of b.entities) put(e);
    put([[0, "ENDBLK"]]);
  }
  put([[0, "ENDSEC"], [0, "SECTION"], [2, "ENTITIES"]]);
  for (const e of entities) put(e);
  put([[0, "ENDSEC"], [0, "EOF"]]);
  return out.join("\n") + "\n";
}

export const line = (x1: number, y1: number, x2: number, y2: number, layer = "cut"): Ent =>
  [[0, "LINE"], [8, layer], [10, x1], [20, y1], [11, x2], [21, y2]];
export const arc = (cx: number, cy: number, r: number, a0: number, a1: number, layer = "cut", extra: Ent = []): Ent =>
  [[0, "ARC"], [8, layer], [10, cx], [20, cy], [40, r], ...extra, [50, a0], [51, a1]];
export const circle = (cx: number, cy: number, r: number, layer = "cut"): Ent => [[0, "CIRCLE"], [8, layer], [10, cx], [20, cy], [40, r]];
export function lwpoly(points: [number, number, number?][], closed: boolean, layer = "cut"): Ent {
  const e: Ent = [[0, "LWPOLYLINE"], [8, layer], [90, points.length], [70, closed ? 1 : 0]];
  for (const [x, y, b] of points) { e.push([10, x], [20, y]); if (b) e.push([42, b]); }
  return e;
}
