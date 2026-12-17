// A job: the files it was made from (kept whole, with the choices made in their review), what was changed on each part
// afterwards, and the sheet. The nest-layout export (the JSON nest-pack runs) is made from it; everything that changes
// the layout is in that export.
import { guessMaterial } from "./materials.ts";
import type { JobHolding } from "./holding.ts";
import { uuid } from "./uuid.ts";
import type { ExportData, Layout, Part, Zone } from "nest-pack";
import { loopPieces } from "./draw.ts";
import type { Plate } from "./import/step/index.ts";
import type { Piece } from "./import/geom.ts";
import { type Drawing, type ImportOptions, type ImportResult, type Kind, type Shape, defaultOptions, gather, importDrawing, kindOf, readDrawing } from "./import/index.ts";
import { type Material, toPart } from "./import/parts.ts";

/** How a part may turn: any way nest-pack likes, only half turns (keeps a grain), or not at all. */
export type Turn = "any" | "grain" | "none";

/** A sheet from the library as a job keeps it: its used area, and its material and thickness when it says. */
export interface Stock { id: string; name: string; keepOut: Zone[]; material?: string; t?: number }

/** The job's sheets from the library (an older job's one sheet too). */
export const stocksOf = (job: Job): Stock[] => job.stocks ?? (job.stock ? [job.stock] : []);

export interface PartEdit {
  name?: string; copies?: number; flip?: boolean; topAssigned?: boolean; turn?: Turn; removed?: boolean;
  /** What it is made of, set in the part list ("": none); a print's is its filament and isn't set here. */
  material?: string;
  /** Its thickness in mm, set in the part list (not a STEP plate's or a print's: theirs is their shape's). */
  t?: number;
}

export interface Source {
  id: string;
  name: string;
  kind: Kind | "json";
  text: string;
  options?: ImportOptions;
  /** Count identical parts as copies of one. */
  /** No longer read: repeated parts are always copies of one part. */
  merge?: boolean;
  /** The review is open. */
  open?: boolean;
  /** Saved: the file's SHA-256 in the store (its text is then left out of the saved job). */
  file?: string;
  /** How `text` holds the file: base64 for a binary one (STL, 3MF). */
  encoding?: "base64";
  /** The units were chosen in the review (so a file that doesn't say its units no longer needs a look). */
  unitsSet?: boolean;
  /** A STEP: its bodies as the STEP worker read them (kept, so the job opens without reading the file again). */
  plates?: Plate[];
  /** The STEP reader's version that read them (none: 1, before colours were read). */
  reader?: number;
}

/** The STEP reader's version: a saved job's plates read by an older one are read again when it opens. 2: colours. */
export const STEP_READER = 2;

export interface Job {
  id: string;
  name: string;
  created: number;
  updated: number;
  sources: Source[];
  /** By part key (source id : index). */
  edits: Record<string, PartEdit>;
  sheet: { width: number; height: number; margin: number };
  distance: number;
  grain?: "width" | "height";
  partsInHoles: boolean;
  maxSheets?: number;
  /** Common-line cutting: straight edges of two parts lined up to be cut once (nest-layout 4's settings.commonLine). */
  commonLine?: boolean;
  /** mm: the cut's width. The DXF draws the cut paths (the parts come out true), and common-line cutting puts shared
   * edges this far apart. 0 or none: the lines as drawn (shared edges touch). */
  kerf?: number;
  /** The side of the last sheet (each run's, by material) kept clear for parts added later: nest-pack packs that sheet
   * against the other side (nest-layout 4's settings.freeSide). None: nest-pack picks. */
  freeSide?: FreeSide;
  /** Its job type's id (defaults.ts); none: guessed from its files. */
  type?: string;
  /** false: all materials on the same sheets (default: each material on its own, when the parts have several). */
  byMaterial?: boolean;
  /** No-go zones of the job's own (from a nest-layout export opened into it), as it gave them. */
  keepOut?: Zone[];
  /** Sheets from the library to start on, in order: each one's used area a no-go zone on its sheet (the first of its
   * group's sheets, the next, ...). */
  stocks?: Stock[];
  /** The demo it was made from (demos.ts): its notes are shown with it. */
  demo?: string;
  /** Workholding from its library: its zones on every sheet. None: the job type's (main.ts fills them in). */
  holdings?: JobHolding[];
  /** (Jobs saved before several could be chosen: the one sheet from the library. Read by stocksOf.) */
  stock?: Stock;
  /** The best layout of the last run, with the export it was made for (to tell when it is out of date). */
  result?: { layout: Layout; sheets: number; efficiency?: number; madeFor: string; at: number; names?: string[] };
}

export const FREE_SIDES = ["right", "left", "top", "bottom"] as const;
export type FreeSide = (typeof FREE_SIDES)[number];
export const isFreeSide = (v: unknown): v is FreeSide => (FREE_SIDES as readonly unknown[]).includes(v);

export function newJob(): Job {
  const now = Date.now();
  return {
    id: uuid(), name: "New job", created: now, updated: now, sources: [], edits: {},
    sheet: { width: 1000, height: 600, margin: 10 }, distance: 5, partsInHoles: true,
  };
}

/** One row of the part list. */
export interface JobPart {
  key: string;
  source: Source;
  /** The part as nest-layout writes it, edits applied (id, copies, up, angles). */
  part: Part;
  outline: Piece[];
  holes: Piece[][];
  /** Copies found in the file. */
  found: number;
  /** A print's height, mm. */
  height?: number;
  /** A mesh's parts: the bodies the copies are, in copy order (copy k is members[k]; copies past them are clones). */
  members?: Shape[];
  /** A designated top face rules out flipping. An unassigned part can still forbid flipping. */
  topAssigned: boolean;
  /** What it is made of, when its file says. */
  material?: Material;
  /** Its colour in the file (a STEP body's), for the previews. */
  colour?: string;
  edit: PartEdit;
}

/** A part as nest-layout writes it, with its material: nest-pack keeps fields it doesn't know, so the JSON carries it. */
type PartWithMaterial = Part & { material?: string; colour?: string };

// ---------------------------------------------------------------- reading the sources (kept while the text is the same)

const drawings = new WeakMap<Source, { text: string; drawing?: Drawing; error?: string }>();
const imports = new Map<string, ImportResult>();

export function drawingOf(s: Source): { drawing?: Drawing; error?: string } {
  let c = drawings.get(s);
  if (!c || c.text !== s.text) {
    c = { text: s.text };
    try { c.drawing = readDrawing(s.name, s.encoding === "base64" ? fromBase64(s.text) : s.text, s.plates); } catch (e) { c.error = (e as Error).message; }
    drawings.set(s, c);
  }
  return c;
}

/** Forget what was read of a source (its plates were read again). */
export function forget(s: Source): void {
  drawings.delete(s);
  for (const k of [...imports.keys()]) if (k.startsWith(`${s.id} `)) imports.delete(k);
}

export function importOf(s: Source): ImportResult | null {
  const { drawing } = drawingOf(s);
  if (!drawing) return null;
  if (!s.options) s.options = defaultOptions(drawing, s.kind as Kind);
  const key = `${s.id} ${s.text.length} ${JSON.stringify(s.options)}`;
  let r = imports.get(key);
  if (!r) {
    r = importDrawing(drawing, s.options);
    imports.set(key, r);
    if (imports.size > 40) imports.delete(imports.keys().next().value!);
  }
  return r;
}

/** A file as a source: text, or bytes (kept as base64, so a job stays plain JSON); a STEP with its plates. */
export function sourceFrom(name: string, data: string | Uint8Array, plates?: Plate[]): Source {
  const text = typeof data === "string" ? data : "";
  const kind = kindOf(name, text) ?? (text.trimStart().startsWith("{") ? "json" : null);
  if (!kind) throw new Error(`"${name}" isn't a DXF, SVG, STL, OBJ, 3MF, STEP or nest-layout export.`);
  const s: Source = { id: uuid().slice(0, 8), name, kind, text, open: kind !== "json" };
  if (plates) { s.plates = plates; s.reader = STEP_READER; }
  if (typeof data !== "string") { s.text = toBase64(data); s.encoding = "base64"; }
  return s;
}

export function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
export function fromBase64(text: string): Uint8Array {
  const s = atob(text), out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

const base = (name: string) => name.replace(/\.[^.]*$/, "");

/** Every part of the job, edits applied, ids unique. */
export function jobParts(job: Job): JobPart[] {
  const out: JobPart[] = [];
  for (const s of job.sources) {
    if (s.kind === "json") {
      let parts: Part[] = [];
      try { parts = (JSON.parse(s.text) as ExportData).parts || []; } catch { /* the review says so */ }
      parts.forEach((p) => {
        const key = `${s.id}:${p.id}`, edit = job.edits[key] || {};
        const m = p as PartWithMaterial;
        out.push({
          key, source: s, found: p.copies, edit, outline: loopPieces(p.outline), holes: (p.holes || []).map(loopPieces),
          topAssigned: edit.topAssigned ?? false,
          ...(typeof m.material === "string" ? { material: { name: m.material, ...(typeof m.colour === "string" ? { colour: m.colour } : {}) } } : {}),
          part: applyEdit({ ...p }, edit, p.id, p.copies, job.grain, edit.topAssigned),
        });
        setKind(out[out.length - 1], p.id, false, true);
      });
      continue;
    }
    const r = importOf(s);
    if (!r) continue;
    // the same part drawn several times is always one part with copies (old jobs' merge: false is no longer read)
    const groups: { shape: Shape; count: number; all: Shape[] }[] = gather(r.shapes);
    const keys = shapeKeys(s, groups.map((g) => g.shape));
    groups.forEach(({ shape, count, all }, k) => {
      const key = keys[k], edit = job.edits[key] || {};
      const print = s.kind === "stl" || s.kind === "obj" || s.kind === "3mf";
      const topAssigned = edit.topAssigned ?? shape.topAssigned ?? false;
      // a mesh's parts are named by their bodies
      const name = shape.name ? shape.name : groups.length === 1 ? base(s.name) : shape.height !== undefined && shape.layers[0] ? shape.layers[0].replace(/^plate \d+ · /, "") : `${base(s.name)} ${k + 1}`;
      const part: PartWithMaterial = applyEdit(toPart(shape, { id: name, copies: count, up: "any" }), edit, name, count, job.grain, topAssigned || print);
      if (shape.material) { part.material = shape.material.name; if (shape.material.colour) part.colour = shape.material.colour; }
      out.push({
        key, source: s, found: count, edit, outline: shape.outline, holes: shape.holes, height: shape.height,
        members: print || s.kind === "step" ? all : undefined, topAssigned, material: shape.material, part,
        ...(shape.colour ? { colour: shape.colour } : {}),
      });
      setKind(out[out.length - 1], name, print, s.kind !== "step");
    });
  }
  // ids must differ: a second "plate" becomes "plate (2)"
  const seen = new Set<string>();
  for (const p of out) {
    let id = p.part.id, k = 2;
    while (seen.has(id)) id = `${p.part.id} (${k++})`;
    seen.add(id);
    p.part.id = id;
  }
  return out;
}

/** A part's material and thickness: a print's are its own (filament, height); otherwise the part list's, else the
 * file's material, else what its name says (STEP files carry none: "Plate, Alu, Gearbox"); its thickness is set only
 * when it isn't the plate's own (a STEP's). The export's part carries them, so groups, files and checks agree. */
function setKind(p: JobPart, name: string, print: boolean, thicknessFree: boolean): void {
  if (print) return;
  const m = p.edit.material !== undefined ? p.edit.material : p.material?.name ?? guessMaterial(name);
  if (!m) delete p.material;
  else if (m !== p.material?.name) p.material = { name: m };
  const out = p.part as PartWithMaterial;
  if (p.material) out.material = p.material.name; else delete out.material;
  if (!p.material?.colour) delete out.colour;
  if (thicknessFree && p.edit.t !== undefined) p.part.t = p.edit.t;
}

/** Whether a part's thickness is its shape's (a STEP plate's, a print's height), not set in the part list. */
export const ownThickness = (p: JobPart) => p.source.kind === "step" || p.height !== undefined;

/**
 * Each shape's key for its edits: what it is (size, area, holes, in the file's own units, so changing the units keeps
 * it), and where it lies in the drawing when the same shape is there more than once. Its place in the list is no good:
 * the list changes when layers, joining or merging do.
 */
export function shapeKeys(s: Source, shapes: Shape[]): string[] {
  const u = s.options?.mmPerUnit || 1;
  const r = (v: number) => +(v).toPrecision(6);
  const sig = shapes.map((sh) => `${r(sh.w / u)}x${r(sh.h / u)}a${r(sh.area / (u * u))}h${sh.holes.length}`);
  return shapes.map((sh, k) => {
    const same = shapes.filter((_, i) => sig[i] === sig[k]);
    if (same.length === 1) return `${s.id}:${sig[k]}`;
    return `${s.id}:${sig[k]}@${r(sh.at.x / u)},${r(sh.at.y / u)}`;
  });
}

/** With the sheet's grain: the turns that line a part's drawn width up with it. */
export const grainAngles = (grain?: "width" | "height") => (grain === "height" ? [90, 270] : [0, 180]);

function applyEdit(p: Part, e: PartEdit, name: string, copies: number, grain?: "width" | "height", forceUp = false): Part {
  p.id = e.name?.trim() || name;
  p.copies = e.removed ? 0 : e.copies ?? copies;
  if (forceUp) p.up = "fixed";
  else if (e.flip !== undefined) p.up = e.flip ? "any" : "fixed";
  // a sheet with a grain: parts follow it unless told otherwise
  const turn = e.turn ?? (grain ? "grain" : undefined);
  if (turn === "grain") p.angles = grainAngles(grain);
  else if (turn === "none") p.angles = [0];
  else if (turn === "any") delete p.angles;
  return p;
}

/** The job as nest-pack's input: a nest-layout 4 export. stocks: the library sheets it starts on, the first on sheet 1. */
export function toExport(job: Job, parts = jobParts(job), stocks = stocksOf(job)): ExportData {
  const settings: ExportData["settings"] = { sheet: { ...job.sheet }, distance: job.distance, partsInHoles: job.partsInHoles };
  if (job.grain) settings.grain = job.grain;
  if (job.maxSheets) settings.maxSheets = job.maxSheets;
  if (job.commonLine) { settings.commonLine = true; settings.kerf = job.kerf ?? 0; }
  if (job.freeSide) settings.freeSide = job.freeSide;
  const zones = [...(job.keepOut || []), ...stocks.flatMap((st, i) => st.keepOut.map((z) => ({ ...z, sheet: i }))),
    ...(job.holdings ?? []).flatMap((h) => h.zones.map((z) => { const { sheet: _, ...every } = z; return every; }))];
  if (zones.length) settings.keepOut = zones;
  return { format: "nest-layout 4", units: "mm", settings, parts: parts.filter((p) => p.part.copies > 0).map((p) => p.part) };
}

/** Settings from a nest-layout export opened into an empty job. */
export function settingsFrom(job: Job, text: string) {
  try {
    const e = JSON.parse(text) as ExportData;
    if (e.settings?.sheet) job.sheet = { ...e.settings.sheet };
    if (typeof e.settings?.distance === "number") job.distance = e.settings.distance;
    if (e.settings?.grain === "width" || e.settings?.grain === "height") job.grain = e.settings.grain;
    if (typeof e.settings?.partsInHoles === "boolean") job.partsInHoles = e.settings.partsInHoles;
    if (typeof e.settings?.maxSheets === "number") job.maxSheets = e.settings.maxSheets;
    if (e.settings?.commonLine === true) {
      job.commonLine = true;
      // (left out, the export's kerf is its distance)
      job.kerf = typeof e.settings.kerf === "number" ? e.settings.kerf : job.distance;
    }
    if (isFreeSide(e.settings?.freeSide)) job.freeSide = e.settings.freeSide;
    if (Array.isArray(e.settings?.keepOut) && e.settings.keepOut.length) job.keepOut = e.settings.keepOut;
  } catch { /* not JSON: the review says so */ }
}
