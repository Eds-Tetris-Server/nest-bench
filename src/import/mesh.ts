// Meshes (STL, OBJ, 3MF) into parts for 3D printing: nested by what the bed sees, the body seen from above. A 3MF's
// bodies stay as the slicer placed them; an STL's or OBJ's lie on their largest flat face (Nest's nestUp, see
// docs/STEP.md), and each is turned in the plane by its shape (Nest's nestFlat). Prints are never turned over.
import { unzipSync, strFromU8 } from "fflate";
import type { Units } from "./dxf.ts";
import type { Piece, Pt } from "./geom.ts";
import { type Material, type Shape, shapes } from "./parts.ts";
import { parseXml, type El } from "./svg.ts";
import ClipperLib, { type Path } from "clipper-lib";

export interface MeshBody {
  name: string;
  /** 9 numbers per triangle (three corners), in the file's units. */
  tri: Float64Array;
  /** The slicer plate it is on (3MF from Bambu Studio or OrcaSlicer), from 1. */
  plate?: number;
  /** Already lying as it is made (a 3MF's build plate): its +Z is up and it isn't turned over. */
  placed?: boolean;
  /** A 3MF's: which build item it is (in the root model's order), and its object. */
  item?: number;
  object?: string;
  /** Its filament (a slicer 3MF's), or its base material (a plain 3MF's). */
  material?: Material;
}

export interface MeshFile { bodies: MeshBody[]; units: Units; problems: string[] }

// ---------------------------------------------------------------- reading

/** STL, binary or text. Every connected piece is a body of its own. */
export function readStl(bytes: Uint8Array, name = "part"): MeshFile {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = bytes.length >= 84 ? view.getUint32(80, true) : -1;
  let tri: Float64Array;
  if (count >= 0 && bytes.length === 84 + 50 * count) {
    tri = new Float64Array(count * 9);
    for (let i = 0; i < count; i++) for (let k = 0; k < 9; k++) tri[i * 9 + k] = view.getFloat32(84 + i * 50 + 12 + k * 4, true);
  } else {
    const text = strFromU8(bytes);
    const v: number[] = [];
    const re = /vertex\s+(\S+)\s+(\S+)\s+(\S+)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text))) v.push(+m[1], +m[2], +m[3]);
    if (!v.length) throw new Error("This STL has no triangles.");
    tri = new Float64Array(v.slice(0, v.length - (v.length % 9)));
  }
  return { bodies: split({ name, tri }), units: { label: "mm", mmPerUnit: 1, from: "STL has no units: mm, as slicers take it" }, problems: [] };
}

/** OBJ: its faces (polygons in fans). Every connected piece is a body, named by its o or g. */
export function readObj(text: string, name = "part"): MeshFile {
  const v: number[] = [];
  const out: number[] = [];
  const names: string[] = [];
  let current = name;
  for (const line of text.split(/\r?\n/)) {
    const t = line.trim().split(/\s+/);
    if (t[0] === "v") v.push(+t[1], +t[2], +t[3]);
    else if (t[0] === "o" || t[0] === "g") current = t.slice(1).join(" ") || current;
    else if (t[0] === "f") {
      const idx = t.slice(1).map((s) => { const i = parseInt(s, 10); return i < 0 ? v.length / 3 + i : i - 1; });
      for (let k = 1; k + 1 < idx.length; k++) {
        for (const i of [idx[0], idx[k], idx[k + 1]]) out.push(v[3 * i], v[3 * i + 1], v[3 * i + 2]);
        names.push(current);
      }
    }
  }
  if (!out.length) throw new Error("This OBJ has no faces.");
  const bodies = split({ name, tri: new Float64Array(out) }).map((b) => b);
  // name each piece by the o/g of its first triangle
  return { bodies: nameBy(bodies, out, names), units: { label: "mm", mmPerUnit: 1, from: "OBJ has no units: mm, as slicers take it" }, problems: [] };
}

function nameBy(bodies: MeshBody[], all: number[], names: string[]): MeshBody[] {
  const key = (a: ArrayLike<number>, i: number) => `${a[i]},${a[i + 1]},${a[i + 2]},${a[i + 3]}`;
  const first = new Map<string, string>();
  for (let i = 0; i < names.length; i++) { const k = key(all, i * 9); if (!first.has(k)) first.set(k, names[i]); }
  const seen = new Map<string, number>();
  return bodies.map((b) => {
    const base = first.get(key(b.tri, 0)) ?? b.name;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return { ...b, name: n > 1 ? `${base} ${n}` : base };
  });
}

const UNITS_3MF: Record<string, number> = { micron: 0.001, millimeter: 1, centimeter: 10, inch: 25.4, foot: 304.8, meter: 1000 };

/** 3MF: every build item a body (components and other model files followed), with its plate when the file says. */
export function read3mf(bytes: Uint8Array): MeshFile {
  let files: Record<string, Uint8Array>;
  try { files = unzipSync(bytes); } catch { throw new Error("This 3MF can't be opened (not a zip)."); }
  const find = (path: string) => files[path.replace(/^\//, "")] ?? files[Object.keys(files).find((k) => k.toLowerCase() === path.replace(/^\//, "").toLowerCase()) ?? ""];
  let rootPath = "3D/3dmodel.model";
  const rels = find("_rels/.rels");
  if (rels) {
    const target = /Target="([^"]+)"[^>]*Type="[^"]*3dmodel"|Type="[^"]*3dmodel"[^>]*Target="([^"]+)"/.exec(strFromU8(rels));
    if (target) rootPath = (target[1] ?? target[2]).replace(/^\//, "");
  }
  const models = new Map<string, El>();
  // (meshes are most of a model's text: they are cut out before the XML is read, and read on their own, quickly)
  const meshes: string[] = [];
  const model = (path: string): El | undefined => {
    if (!models.has(path)) {
      const f = find(path);
      if (!f) return undefined;
      const text = strFromU8(f).replace(/<((?:\w+:)?mesh)\b[^>]*>([\s\S]*?)<\/\1>/g, (_all, _tag, body: string) => `<mesh ref="${meshes.push(body) - 1}"/>`);
      const doc = parseXml(text);
      models.set(path, doc.children.find((e) => local(e.name) === "model") ?? doc);
    }
    return models.get(path);
  };
  const meshOf = (ref: string) => {
    const body = meshes[+ref] ?? "";
    const attr = (tag: string, name: string) => { const m = new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`).exec(tag); return m ? +m[1] : NaN; };
    const v: number[] = [], t: number[] = [];
    for (const m of body.matchAll(/<(?:\w+:)?vertex\b([^>]*)>/g)) v.push(attr(m[1], "x"), attr(m[1], "y"), attr(m[1], "z"));
    for (const m of body.matchAll(/<(?:\w+:)?triangle\b([^>]*)>/g)) t.push(attr(m[1], "v1"), attr(m[1], "v2"), attr(m[1], "v3"));
    return { v, t };
  };
  const root = model(rootPath);
  if (!root) throw new Error("This 3MF has no 3D model in it.");
  const unit = root.attrs.unit || "millimeter";
  const problems: string[] = [];

  const objectOf = (path: string, id: string): El | undefined => {
    const m = model(path);
    const res = m?.children.find((e) => local(e.name) === "resources");
    return res?.children.find((e) => local(e.name) === "object" && e.attrs.id === id);
  };
  // an object's triangles, its components' too, through their transforms
  const triangles = (path: string, id: string, m: number[], out: number[], depth = 0) => {
    const obj = objectOf(path, id);
    if (!obj || depth > 16) { problems.push(`An object (${id}) the file refers to isn't in it.`); return; }
    for (const c of obj.children) {
      if (local(c.name) === "mesh") {
        const { v, t } = meshOf(c.attrs.ref);
        const p = new Float64Array(v.length);
        for (let i = 0; i < v.length; i += 3) { const q = apply3(m, v[i], v[i + 1], v[i + 2]); p[i] = q[0]; p[i + 1] = q[1]; p[i + 2] = q[2]; }
        for (const i of t) out.push(p[3 * i], p[3 * i + 1], p[3 * i + 2]);
      } else if (local(c.name) === "components") {
        for (const comp of c.children) {
          if (local(comp.name) !== "component") continue;
          const sub = comp.attrs["p:path"] ? comp.attrs["p:path"].replace(/^\//, "") : path;
          triangles(sub, comp.attrs.objectid, mul3(m, matrix3mf(comp.attrs.transform)), out, depth + 1);
        }
      }
    }
  };

  // plates: Bambu Studio and OrcaSlicer write which object is on which plate
  const plateOf = new Map<string, number>();
  const nameOf = new Map<string, string>();
  // filaments: Bambu Studio and OrcaSlicer write each object's extruder (its parts' when they differ), and the
  // filaments' names and colours in the project settings
  const filamentOf = new Map<string, number[]>();
  let filaments: { colour?: string[]; id?: string[]; kind?: string[] } = {};
  const project = find("Metadata/project_settings.config");
  if (project) {
    try {
      const j = JSON.parse(strFromU8(project));
      filaments = { colour: j.filament_colour, id: j.filament_settings_id, kind: j.filament_type };
    } catch { /* no filaments then */ }
  }
  const settings = find("Metadata/model_settings.config");
  if (settings) {
    const doc = parseXml(strFromU8(settings));
    const config = doc.children.find((e) => e.name === "config");
    for (const o of config?.children.filter((e) => e.name === "object") ?? []) {
      const n = o.children.find((c) => c.name === "metadata" && c.attrs.key === "name")?.attrs.value;
      if (n) nameOf.set(o.attrs.id, n);
      const ext = (e: El) => e.children.find((c) => c.name === "metadata" && c.attrs.key === "extruder")?.attrs.value;
      const own = +(ext(o) ?? 1) || 1;
      // a part takes the object's filament unless it names its own; a modifier counts only when it names one
      const ks = new Set<number>();
      for (const p of o.children.filter((c) => c.name === "part")) {
        const sub = p.attrs.subtype ?? "normal_part", k = ext(p);
        if (sub === "normal_part") ks.add(+(k ?? own) || own);
        else if (sub === "modifier_part" && k) ks.add(+k || own);
      }
      if (!ks.size) ks.add(own);
      filamentOf.set(o.attrs.id, [...ks].sort((a, b) => a - b));
    }
    for (const plate of config?.children.filter((e) => e.name === "plate") ?? []) {
      const meta = (e: El, key: string) => e.children.find((c) => c.name === "metadata" && c.attrs.key === key)?.attrs.value;
      const n = +(meta(plate, "plater_id") ?? 0);
      for (const inst of plate.children.filter((e) => e.name === "model_instance")) {
        const id = meta(inst, "object_id");
        if (id && n) plateOf.set(id, n);
      }
    }
  }

  const filament = (k: number): Material => {
    const colour = filaments.colour?.[k - 1]?.slice(0, 7);
    const kind = filaments.kind?.[k - 1];
    const name = filaments.id?.[k - 1]?.replace(/ @.*$/, "").trim() || [kind, colour].filter(Boolean).join(" ") || `filament ${k}`;
    return { name, ...(colour && /^#[0-9a-f]{6}$/i.test(colour) ? { colour } : {}), ...(kind ? { kind } : {}) };
  };
  const materialOf = (id: string, obj?: El): Material | undefined => {
    const ks = filamentOf.get(id);
    if (ks && filaments.id?.length) {
      if (ks.length === 1) return filament(ks[0]);
      return { name: `mixed: ${ks.map((k) => filament(k).name).join(" + ")}` };
    }
    // a plain 3MF: the object's base material
    const pid = obj?.attrs.pid, res = model(rootPath)?.children.find((e) => local(e.name) === "resources");
    const group = pid ? res?.children.find((e) => local(e.name) === "basematerials" && e.attrs.id === pid) : undefined;
    const base = group?.children.filter((e) => local(e.name) === "base")[+(obj?.attrs.pindex ?? 0)];
    if (!base) return undefined;
    const colour = base.attrs.displaycolor?.slice(0, 7);
    return { name: base.attrs.name || colour || "material", ...(colour && /^#[0-9a-f]{6}$/i.test(colour) ? { colour } : {}) };
  };

  const bodies: MeshBody[] = [];
  const build = root.children.find((e) => local(e.name) === "build");
  let itemIndex = -1;
  for (const item of build?.children ?? []) {
    if (local(item.name) !== "item") continue;
    itemIndex++;
    const path = item.attrs["p:path"] ? item.attrs["p:path"].replace(/^\//, "") : rootPath;
    const obj = objectOf(path, item.attrs.objectid);
    if (obj && obj.attrs.type && obj.attrs.type !== "model") continue;      // supports and the like
    const out: number[] = [];
    triangles(path, item.attrs.objectid, matrix3mf(item.attrs.transform), out);
    if (!out.length) continue;
    const name = nameOf.get(item.attrs.objectid) || obj?.attrs.name || `object ${item.attrs.objectid}`;
    const material = materialOf(item.attrs.objectid, obj);
    bodies.push({ name, tri: new Float64Array(out), plate: plateOf.get(item.attrs.objectid), placed: true, item: itemIndex, object: item.attrs.objectid, ...(material ? { material } : {}) });
  }
  if (!bodies.length) throw new Error("This 3MF has nothing on its build plate.");
  // names told apart
  const seen = new Map<string, number>();
  for (const b of bodies) {
    const n = (seen.get(b.name) ?? 0) + 1;
    seen.set(b.name, n);
    if (n > 1) b.name = `${b.name} ${n}`;
  }
  for (const b of bodies) if (b.plate) b.name = `plate ${b.plate} · ${b.name}`;
  const mm = UNITS_3MF[unit];
  return { bodies, units: mm ? { label: unit, mmPerUnit: mm, from: `3MF unit "${unit}"` } : { label: unit, mmPerUnit: null, from: `3MF unit "${unit}", unknown` }, problems: [...new Set(problems)] };
}

const local = (n: string) => (n.includes(":") ? n.slice(n.indexOf(":") + 1) : n);

/** A 3MF transform "m00 m01 m02 m10 ... m32" as [a b c tx; d e f ty; g h i tz] acting on column points. */
function matrix3mf(s: string | undefined): number[] {
  const v = (s || "").trim().split(/\s+/).map(Number);
  if (v.length !== 12 || v.some((x) => !Number.isFinite(x))) return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
  // x' = x m00 + y m10 + z m20 + m30
  return [v[0], v[3], v[6], v[9], v[1], v[4], v[7], v[10], v[2], v[5], v[8], v[11]];
}
function apply3(m: number[], x: number, y: number, z: number): [number, number, number] {
  return [m[0] * x + m[1] * y + m[2] * z + m[3], m[4] * x + m[5] * y + m[6] * z + m[7], m[8] * x + m[9] * y + m[10] * z + m[11]];
}
/** m after n. */
function mul3(m: number[], n: number[]): number[] {
  const o: number[] = [];
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 4; c++) {
      let s = c === 3 ? m[r * 4 + 3] : 0;
      for (let k = 0; k < 3; k++) s += m[r * 4 + k] * n[k * 4 + c];
      o.push(s);
    }
  }
  return o;
}

// ---------------------------------------------------------------- welding and pieces

interface Welded { p: Float64Array; t: Uint32Array }

/** Corners closer than 0.1 µm (in file units × 1e-4) become one vertex; triangles with two corners the same are dropped. */
function weld(tri: Float64Array, q = 1e-4): Welded {
  const index = new Map<string, number>();
  const p: number[] = [];
  const t: number[] = [];
  const corner = (i: number) => {
    const k = `${Math.round(tri[i] / q)},${Math.round(tri[i + 1] / q)},${Math.round(tri[i + 2] / q)}`;
    let n = index.get(k);
    if (n === undefined) { n = p.length / 3; index.set(k, n); p.push(tri[i], tri[i + 1], tri[i + 2]); }
    return n;
  };
  for (let i = 0; i < tri.length; i += 9) {
    const a = corner(i), b = corner(i + 3), c = corner(i + 6);
    if (a !== b && b !== c && a !== c) t.push(a, b, c);
  }
  return { p: new Float64Array(p), t: new Uint32Array(t) };
}

/** A body split into its connected pieces (by shared corners). */
function split(body: MeshBody): MeshBody[] {
  const w = weld(body.tri);
  const n = w.p.length / 3, parent = new Int32Array(n).map((_, i) => i);
  const find = (i: number): number => { while (parent[i] !== i) i = parent[i] = parent[parent[i]]; return i; };
  for (let i = 0; i < w.t.length; i += 3) { const a = find(w.t[i]); parent[find(w.t[i + 1])] = a; parent[find(w.t[i + 2])] = a; }
  const groups = new Map<number, number[]>();
  for (let i = 0; i < w.t.length; i += 3) {
    const g = find(w.t[i]);
    let list = groups.get(g);
    if (!list) groups.set(g, (list = []));
    for (let k = 0; k < 3; k++) { const v = w.t[i + k]; list.push(w.p[3 * v], w.p[3 * v + 1], w.p[3 * v + 2]); }
  }
  const out = [...groups.values()].map((list) => new Float64Array(list));
  out.sort((a, b) => b.length - a.length);
  return out.map((tri, i) => ({ name: out.length > 1 ? `${body.name} ${i + 1}` : body.name, tri }));
}

// ---------------------------------------------------------------- lying flat (Nest's rules)

type V3 = [number, number, number];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a: V3): V3 => { const l = Math.hypot(...a); return [a[0] / l, a[1] / l, a[2] / l]; };


/** The x axis angles are measured from: world X in the plane, or world Y when X is its normal (nestReference). */
function reference(up: V3): V3 {
  const x: V3 = Math.abs(up[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const d = dot(x, up);
  return norm([x[0] - up[0] * d, x[1] - up[1] * d, x[2] - up[2] * d]);
}

/** True when a comes before b: the direction pointing further down (then -Y, -X) wins (nestLower). */
function lower(a: V3, b: V3): boolean {
  for (const i of [2, 1, 0]) if (Math.abs(a[i] - b[i]) > 1e-6) return a[i] < b[i];
  return false;
}

function hull(pts: Pt[]): Pt[] {
  const p = pts.slice().sort((a, b) => a.x - b.x || a.y - b.y);
  if (p.length < 3) return p;
  const c = (o: Pt, a: Pt, b: Pt) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lo: Pt[] = [], up: Pt[] = [];
  for (const q of p) { while (lo.length >= 2 && c(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); }
  for (let i = p.length - 1; i >= 0; i--) { const q = p[i]; while (up.length >= 2 && c(up[up.length - 2], up[up.length - 1], q) <= 0) up.pop(); up.push(q); }
  return lo.slice(0, -1).concat(up.slice(0, -1));
}

export interface FlatResult {
  shape?: Shape;
  error?: string;
}

/** A body (mm) as a part to print: its outline seen from above, and its height. */
export function flatten(tri: Float64Array, layer: string, placed = false): FlatResult {
  const w = weld(tri);
  const P = (i: number): V3 => [w.p[3 * i], w.p[3 * i + 1], w.p[3 * i + 2]];
  const T = w.t.length / 3;
  if (!T) return { error: "has no triangles" };
  const normal: V3[] = [], area = new Float64Array(T);
  let total = 0;
  for (let i = 0; i < T; i++) {
    const a = P(w.t[3 * i]), b = P(w.t[3 * i + 1]), c = P(w.t[3 * i + 2]);
    const n = cross([b[0] - a[0], b[1] - a[1], b[2] - a[2]], [c[0] - a[0], c[1] - a[1], c[2] - a[2]]);
    const l = Math.hypot(...n);
    area[i] = l / 2;
    total += l / 2;
    normal.push(l > 0 ? [n[0] / l, n[1] / l, n[2] / l] : [0, 0, 0]);
  }
  // edges: which triangles share each
  const edges = new Map<number, number[]>();
  const nv = w.p.length / 3;
  const ek = (a: number, b: number) => (a < b ? a * nv + b : b * nv + a);
  for (let i = 0; i < T; i++) {
    for (let k = 0; k < 3; k++) {
      const key = ek(w.t[3 * i + k], w.t[3 * i + ((k + 1) % 3)]);
      const l = edges.get(key);
      if (l) l.push(i); else edges.set(key, [i]);
    }
  }
  // flat faces: connected triangles in one plane (corners within 1 µm of it)
  const region = new Int32Array(T).fill(-1);
  const regions: { tris: number[]; area: number; n: V3 }[] = [];
  for (let s = 0; s < T; s++) {
    if (region[s] >= 0 || !area[s]) continue;
    const n0 = normal[s], d0 = dot(n0, P(w.t[3 * s]));
    const r = { tris: [] as number[], area: 0, n: [0, 0, 0] as V3 };
    const stack = [s];
    region[s] = regions.length;
    while (stack.length) {
      const i = stack.pop()!;
      r.tris.push(i);
      r.area += area[i];
      for (let k = 0; k < 3; k++) {
        for (const j of edges.get(ek(w.t[3 * i + k], w.t[3 * i + ((k + 1) % 3)]))!) {
          if (region[j] >= 0 || !area[j] || dot(normal[j], n0) < 0.999) continue;
          let flat = true;
          for (let c = 0; c < 3 && flat; c++) flat = Math.abs(dot(n0, P(w.t[3 * j + c])) - d0) < 1e-3;
          if (!flat) continue;
          region[j] = regions.length;
          stack.push(j);
        }
      }
    }
    for (const i of r.tris) for (let c = 0; c < 3; c++) r.n[c] += normal[i][c] * area[i];
    r.n = norm(r.n);
    regions.push(r);
  }

  // which side is down: the largest flat face (nestUp), unless it already lies as it is made (a slicer's plate)
  let up: V3 = [0, 0, 1];
  if (!placed) {
    let best: V3 | null = null, bestArea = 0;
    for (const r of regions) {
      if (r.area < bestArea * (1 - 1e-6)) continue;
      if (!best || r.area > bestArea * (1 + 1e-6) || lower(r.n, best)) best = r.n;
      bestArea = Math.max(bestArea, r.area);
    }
    if (!best || bestArea < 0.05 * total) return { error: "has no flat face to lie on" };
    up = [-best[0], -best[1], -best[2]];
  }
  const x = reference(up), y = cross(up, x);

  // candidate angles: the straight edges of the faces lying straight up or down (nestAngles), modulo 90
  let angles: number[] = [];
  const seenAngle = new Set<number>();
  const level = regions.map((r) => Math.abs(dot(r.n, up)) > 1 - 1e-5);
  for (const [key, tris] of edges) {
    const inLevel = tris.filter((i) => region[i] >= 0 && level[region[i]]);
    if (!inLevel.length || (tris.length === 2 && region[tris[0]] === region[tris[1]])) continue;
    const a = Math.floor(key / nv), b = key % nv;
    const d: V3 = [w.p[3 * b] - w.p[3 * a], w.p[3 * b + 1] - w.p[3 * a + 1], w.p[3 * b + 2] - w.p[3 * a + 2]];
    let deg = (Math.atan2(dot(d, y), dot(d, x)) * 180) / Math.PI;
    deg -= Math.floor(deg / 90) * 90;
    if (deg > 90 - 1e-6 || deg < 1e-6) deg = 0;
    const k = Math.round(deg * 1e4);
    if (!seenAngle.has(k)) { seenAngle.add(k); angles.push(deg); }
  }
  // (a mesh's curves are many short straight edges: past 180 directions, every half degree is enough)
  if (angles.length > 180) angles = [...new Set(angles.map((a) => (Math.round(a * 2) / 2) % 90))];
  if (!angles.length) for (let a = 0; a < 90; a += 5) angles.push(a);

  // the box at each angle, from the hull seen from above; the candidate that comes first wins (nestFlat)
  const n = w.p.length / 3;
  const flat2: Pt[] = [];
  let z0 = Infinity, z1 = -Infinity;
  for (let i = 0; i < n; i++) {
    const p = P(i);
    flat2.push({ x: dot(p, x), y: dot(p, y) });
    const z = dot(p, up);
    z0 = Math.min(z0, z); z1 = Math.max(z1, z);
  }
  const t = z1 - z0;
  const h2 = hull(flat2);
  // the centre of the volume (of the corners, for a mesh that isn't closed)
  let vol = 0, cx = 0, cy = 0;
  for (let i = 0; i < T; i++) {
    const a = flat2[w.t[3 * i]], b = flat2[w.t[3 * i + 1]], c = flat2[w.t[3 * i + 2]];
    const za = dot(P(w.t[3 * i]), up), zb = dot(P(w.t[3 * i + 1]), up), zc = dot(P(w.t[3 * i + 2]), up);
    const v = dot([a.x, a.y, za], cross([b.x, b.y, zb], [c.x, c.y, zc])) / 6;
    vol += v; cx += (v * (a.x + b.x + c.x)) / 4; cy += (v * (a.y + b.y + c.y)) / 4;
  }
  const centre: Pt = Math.abs(vol) > 1e-9 ? { x: cx / vol, y: cy / vol } : { x: flat2.reduce((s, p) => s + p.x, 0) / n, y: flat2.reduce((s, p) => s + p.y, 0) / n };

  let chosen: { key: number[]; to: (p: Pt) => Pt; w: number; h: number } | null = null;
  for (const a of angles) {
    const c = Math.cos((a * Math.PI) / 180), s = Math.sin((a * Math.PI) / 180);
    const rot = (p: Pt) => ({ x: p.x * c + p.y * s, y: -p.x * s + p.y * c });
    let u0 = Infinity, v0 = Infinity, u1 = -Infinity, v1 = -Infinity;
    for (const p of h2) { const q = rot(p); u0 = Math.min(u0, q.x); v0 = Math.min(v0, q.y); u1 = Math.max(u1, q.x); v1 = Math.max(v1, q.y); }
    const d0 = u1 - u0, d1 = v1 - v0;
    const square = Math.abs(d0 - d1) < 2e-6;
    for (const turn of square ? [0, 90, 180, 270] : d0 > d1 ? [0, 180] : [90, 270]) {
      const side = turn === 90 || turn === 270;
      const W = side ? d1 : d0, H = side ? d0 : d1;
      const to = (p: Pt): Pt => {
        const q = rot(p), u = q.x - u0, v = q.y - v0;
        return turn === 0 ? { x: u, y: v } : turn === 90 ? { x: d1 - v, y: u } : turn === 180 ? { x: d0 - u, y: d1 - v } : { x: v, y: d0 - u };
      };
      const cc = to(centre);
      const key = [W * H, -W, cc.x, cc.y], tol = [1e-6 * W * H, 1e-5 * W, 1e-3 * W, 1e-3 * W];
      let before = !chosen;
      if (chosen) {
        for (let i = 0; i < 4; i++) if (Math.abs(key[i] - chosen.key[i]) > tol[i]) { before = key[i] < chosen.key[i]; break; }
      }
      if (before) chosen = { key, to, w: W, h: H };
    }
  }
  const to = chosen!.to;
  const fx = new Float64Array(n), fy = new Float64Array(n);
  for (let i = 0; i < n; i++) { const q = to(flat2[i]); fx[i] = q.x; fy[i] = q.y; }

  // the outline: the body seen from above (every face that isn't upright, projected, all of them together), as a
  // printer's bed sees it: overhangs count, and holes are only where one can see through. Points on a 0.1 µm grid.
  const Q = 1e4;
  // Every face that isn't upright counts once where it lies seen from above (turned counterclockwise, whichever way
  // it faces or its corners run), so the outline is where the count isn't 0. An edge two such faces share runs both
  // ways and cancels, unless they fold over each other there: only what is left goes to Clipper (as loops), not every
  // triangle. The same outline as all the triangles' union, for a fraction of the work.
  const count = new Map<number, number>();
  const dkey = (a: number, b: number) => a * nv + b;
  for (let i = 0; i < T; i++) {
    if (!area[i]) continue;
    const ids = [w.t[3 * i], w.t[3 * i + 1], w.t[3 * i + 2]];
    const cr = (fx[ids[1]] - fx[ids[0]]) * (fy[ids[2]] - fy[ids[0]]) - (fy[ids[1]] - fy[ids[0]]) * (fx[ids[2]] - fx[ids[0]]);
    if (Math.abs(cr) < 1e-12) continue;
    if (cr < 0) ids.reverse();
    for (let k = 0; k < 3; k++) {
      const a = ids[k], b = ids[(k + 1) % 3], back = dkey(b, a), n = count.get(back);
      if (n) { if (n === 1) count.delete(back); else count.set(back, n - 1); }
      else count.set(dkey(a, b), (count.get(dkey(a, b)) ?? 0) + 1);
    }
  }
  const next = new Map<number, number[]>();
  for (const [key, n] of count) {
    const a = Math.floor(key / nv), b = key % nv;
    const l = next.get(a) ?? [];
    for (let k = 0; k < n; k++) l.push(b);
    next.set(a, l);
  }
  const tris: Path[] = [];
  for (const [start, outs] of next) {
    while (outs.length) {
      const loop = [start];
      let at = outs.pop()!;
      while (at !== start) {
        loop.push(at);
        const l = next.get(at);
        if (!l?.length) break;                        // (a badly oriented mesh: closed where it stops)
        at = l.pop()!;
      }
      if (loop.length >= 3) tris.push(loop.map((v) => ({ X: Math.round(fx[v] * Q), Y: Math.round(fy[v] * Q) })));
    }
  }
  const clipper = new ClipperLib.Clipper();
  clipper.AddPaths(tris, ClipperLib.PolyType.ptSubject, true);
  const union: Path[] = [];
  clipper.Execute(ClipperLib.ClipType.ctUnion, union, ClipperLib.PolyFillType.pftNonZero, ClipperLib.PolyFillType.pftNonZero);
  // points within 1 µm of their neighbours' line dropped (a mesh's outline has many on what was one straight edge), and
  // slivers left by rounding (under 0.001 mm²) dropped
  const loops = ClipperLib.Clipper.CleanPolygons(union, 10)
    .filter((path) => path.length >= 3 && Math.abs(ClipperLib.Clipper.Area(path)) > 0.001 * Q * Q)
    .map((path) => path.map((p) => ({ x: p.X / Q, y: p.Y / Q })));
  const asPieces = (pts: Pt[]): Piece[] => pts.map((a, k) => ({ kind: "line", a, b: pts[(k + 1) % pts.length] }));
  const s = shapes(loops.map((c) => ({ pieces: asPieces(c), layers: [layer] })));
  // one body is one outline: anything else is a sliver of rounding
  const shape = s.shapes.reduce<Shape | undefined>((b, x) => (!b || x.area > b.area ? x : b), undefined);
  if (!shape) return { error: "has no outline" };
  // the move from the file (mm) to the part's own frame, as a 3 x 4 matrix (rows x, y, z): up, the turn in the plane,
  // the box's corner to (0, 0) and the bottom to z = 0. Kept for writing the arranged parts back (a 3MF).
  const o = to({ x: 0, y: 0 }), ex = to({ x: 1, y: 0 }), ey = to({ x: 0, y: 1 });
  const a = [ex.x - o.x, ey.x - o.x, ex.y - o.y, ey.y - o.y];
  const row = (c0: number, c1: number, t0: number): number[] =>
    [c0 * x[0] + c1 * y[0], c0 * x[1] + c1 * y[1], c0 * x[2] + c1 * y[2], t0];
  shape.move = [
    ...row(a[0], a[1], o.x - shape.at.x),
    ...row(a[2], a[3], o.y - shape.at.y),
    up[0], up[1], up[2], -z0,
  ];
  shape.height = Math.round(t * 1000) / 1000;
  shape.up = "fixed";                                 // a print isn't turned over
  return { shape };
}
