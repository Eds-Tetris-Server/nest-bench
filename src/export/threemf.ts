// A nested job written back into the 3MF it came from: each sheet a build plate (Bambu Studio and OrcaSlicer plates),
// each copy its own body moved to where the layout put it. Everything else in the file (objects, colours, settings)
// stays; what the slicer made from the old plates (pictures, sliced G-code) goes, as it no longer fits.
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";

export interface Placement { id: string; copy: number; sheet: number; x: number; y: number; angle?: number; flip?: boolean }

/** A part as the job has it: its copies are these bodies (copy k is bodies[k]; past them, clones of them). */
export interface PrintPart {
  id: string;
  /** For each body: its build item (root model order), its object, its plate before, and its move (file mm → part). */
  bodies: { item: number; object: string; plate?: number; move: number[] }[];
}

export interface Bed {
  /** The printable area: its corner and size, mm (where the sheet's (0, 0) is on each plate). */
  x: number; y: number; width: number; height: number;
}

export interface Written { bytes: Uint8Array; plates: number; leftOver: number; clones: number }

type M = number[];   // 3 x 4, rows x, y, z: [a b c tx, d e f ty, g h i tz]

function mul(m: M, n: M): M {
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
const shift = (x: number, y: number, z = 0): M => [1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z];
const scaled = (s: number): M => [s, 0, 0, 0, 0, s, 0, 0, 0, 0, s, 0];
function turn(deg: number): M {
  const a = (deg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  return [c, -s, 0, 0, s, c, 0, 0, 0, 0, 1, 0];
}

/** A 3MF transform attribute: "m00 m01 m02 m10 ... m32", x' = x m00 + y m10 + z m20 + m30. */
export function readTransform(s: string | undefined): M {
  const v = (s || "").trim().split(/\s+/).map(Number);
  if (v.length !== 12 || v.some((x) => !Number.isFinite(x))) return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
  return [v[0], v[3], v[6], v[9], v[1], v[4], v[7], v[10], v[2], v[5], v[8], v[11]];
}
function writeTransform(m: M): string {
  const r = (v: number) => { const x = Math.round(v * 1e9) / 1e9; return Object.is(x, -0) ? "0" : String(x); };
  return [m[0], m[4], m[8], m[1], m[5], m[9], m[2], m[6], m[10], m[3], m[7], m[11]].map(r).join(" ");
}

/** Where plate n (from 0) of `count` lies in a Bambu Studio / OrcaSlicer project: a grid, ⌈√count⌉ wide, rows to -y. */
export function plateOrigin(n: number, count: number, bed: Bed): { x: number; y: number } {
  const v = Math.sqrt(count), cols = Math.max(1, v > Math.round(v) ? Math.round(v) + 1 : Math.round(v));
  const pitchX = bed.width * 1.2, pitchY = bed.height * 1.2;
  return { x: (n % cols) * pitchX, y: -Math.floor(n / cols) * pitchY };
}

/** The bed a Bambu Studio / OrcaSlicer project prints on, and its no-go area, from its settings; null when it has none. */
export function bedOf(bytes: Uint8Array): { bed: Bed; exclude: { x: number; y: number }[] } | null {
  const files = unzipSync(bytes, { filter: (f) => f.name === "Metadata/project_settings.config" });
  const f = files["Metadata/project_settings.config"];
  if (!f) return null;
  let settings: Record<string, unknown>;
  try { settings = JSON.parse(strFromU8(f)); } catch { return null; }
  const points = (v: unknown) => (Array.isArray(v) ? v : []).map((p) => String(p).split("x").map(Number)).filter((p) => p.length === 2 && p.every(Number.isFinite)).map(([x, y]) => ({ x, y }));
  const area = points(settings.printable_area);
  if (area.length < 3) return null;
  const xs = area.map((p) => p.x), ys = area.map((p) => p.y);
  const x = Math.min(...xs), y = Math.min(...ys);
  return { bed: { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y }, exclude: points(settings.bed_exclude_area) };
}

const ITEM = /<((?:\w+:)?item)\b[^>]*?(?:\/>|>[\s\S]*?<\/\1>)/g;
const attr = (tag: string, name: string) => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1];
const setAttr = (tag: string, name: string, value: string) =>
  new RegExp(`\\s${name}="[^"]*"`).test(tag) ? tag.replace(new RegExp(`\\s${name}="[^"]*"`), ` ${name}="${value}"`) : tag.replace(/^<([\w:]+)/, `<$1 ${name}="${value}"`);

/**
 * The 3MF `bytes` with its build arranged as `placements` say: sheet n is plate n + 1. `mmPerUnit` is the file's unit.
 * Copies the layout left out go on a plate after the last, where they were on theirs.
 */
/** names: each nested plate's name (its filament, when nested by material); the rest are left unnamed. */
export function write3mf(bytes: Uint8Array, mmPerUnit: number, parts: PrintPart[], placements: Placement[], bed: Bed, names: string[] = []): Written {
  const files = unzipSync(bytes);
  let rootPath = "3D/3dmodel.model";
  const rels = files["_rels/.rels"];
  if (rels) {
    const t = /Target="\/?([^"]+)"[^>]*Type="[^"]*3dmodel"|Type="[^"]*3dmodel"[^>]*Target="\/?([^"]+)"/.exec(strFromU8(rels));
    if (t) rootPath = t[1] ?? t[2];
  }
  let model = strFromU8(files[rootPath]);
  const settingsFile = files["Metadata/model_settings.config"];
  let settings = settingsFile ? strFromU8(settingsFile) : null;

  const buildMatch = /<((?:\w+:)?build)\b[^>]*>([\s\S]*?)<\/\1>/.exec(model);
  if (!buildMatch) throw new Error("This 3MF has no build.");
  const items = [...buildMatch[2].matchAll(ITEM)].map((m) => m[0]);
  const oldPlates = settings ? (settings.match(/<plate>/g) ?? []).length : 0;

  // every copy: its body (a clone past the ones found), its new move
  const byId = new Map(parts.map((p) => [p.id, p]));
  const placedAt = new Map<string, Placement>();
  for (const p of placements) placedAt.set(`${p.id}\u0000${p.copy}`, p);
  let nextObject = Math.max(0, ...[...model.matchAll(/<(?:\w+:)?object\b[^>]*\sid="(\d+)"/g)].map((m) => +m[1])) + 1;
  let identify = 1e6;
  const sheets = Math.max(0, ...placements.map((p) => p.sheet + 1));
  const newItems: string[] = [...items];               // in the file's order; clones after
  const cloneItems: string[] = [];
  const onPlate: { object: string; plate: number }[] = [];
  const leftOverList: { item: string; object: string; oldPlate?: number }[] = [];
  const clonedObjects: string[] = [];
  const clonedSettings: string[] = [];
  let clones = 0;
  const toFile = scaled(1 / mmPerUnit), fromFile = scaled(mmPerUnit);
  const plateCount = (extra: boolean) => sheets + (extra ? 1 : 0);

  // which copies there are: every placement, and every body not placed
  const copies: { part: PrintPart; copy: number }[] = [];
  for (const part of parts) {
    const n = Math.max(part.bodies.length, ...placements.filter((p) => p.id === part.id).map((p) => p.copy + 1));
    for (let k = 0; k < n; k++) copies.push({ part, copy: k });
  }
  const anyLeft = copies.some(({ part, copy }) => !placedAt.has(`${part.id}\u0000${copy}`));
  // bodies that aren't in the job keep their plates, after the nested ones (and the one for what was left out)
  const plateOfObject = new Map<string, number>();
  if (settings) {
    for (const plate of settings.matchAll(/<plate>([\s\S]*?)<\/plate>/g)) {
      const n = +(/plater_id" value="(\d+)"/.exec(plate[1])?.[1] ?? 0);
      for (const o of plate[1].matchAll(/object_id" value="(\d+)"/g)) plateOfObject.set(o[1], n);
    }
  }
  const inJob = new Set(parts.flatMap((p) => p.bodies.map((b) => b.item)));
  const untouched = items.map((item, i) => ({ item, i, object: attr(item, "objectid") ?? "" })).filter((x) => !inJob.has(x.i));
  const keptPlates = [...new Set(untouched.map((x) => plateOfObject.get(x.object) ?? 0))].sort((a, b) => a - b);
  const count = plateCount(anyLeft) + keptPlates.length;

  for (const { part, copy } of copies) {
    const body = part.bodies[copy % part.bodies.length];
    let item = items[body.item];
    let object = body.object;
    if (copy >= part.bodies.length) {
      // a clone: the same object again under a new id (Bambu Studio writes one item per object)
      const id = String(nextObject++);
      const obj = new RegExp(`<((?:\\w+:)?object)\\b[^>]*\\sid="${body.object}"[\\s\\S]*?</\\1>`).exec(model)?.[0];
      if (!obj) throw new Error(`Object ${body.object} isn't in the model.`);
      clonedObjects.push(setAttr(obj, "id", id).replace(/\sp:UUID="[^"]*"/, ` p:UUID="${crypto.randomUUID()}"`));
      const own = settings ? new RegExp(`<object id="${body.object}">[\\s\\S]*?</object>`).exec(settings)?.[0] : undefined;
      if (own) clonedSettings.push(own.replace(`<object id="${body.object}">`, `<object id="${id}">`));
      item = setAttr(item, "objectid", id).replace(/\sp:UUID="[^"]*"/, ` p:UUID="${crypto.randomUUID()}"`);
      object = id;
      clones++;
    }
    const old = readTransform(attr(item, "transform"));
    const p = placedAt.get(`${part.id}\u0000${copy}`);
    let world: M;
    if (p) {
      if (p.flip) throw new Error(`${part.id} is turned over in this layout: a print can't be.`);
      const o = plateOrigin(p.sheet, count, bed);
      // file → mm → the part's frame → turned and moved on its sheet → onto its plate → file units
      world = mul(toFile, mul(shift(o.x + bed.x, o.y + bed.y), mul(shift(p.x, p.y), mul(turn(p.angle ?? 0), mul(body.move, mul(fromFile, old))))));
      onPlate.push({ object, plate: p.sheet });
    } else {
      // left out: onto the plate after the last, where it was on its own
      const from = body.plate && oldPlates ? plateOrigin(body.plate - 1, oldPlates, bed) : { x: 0, y: 0 };
      const to = plateOrigin(sheets, count, bed);
      world = mul(shift((to.x - from.x) / mmPerUnit, (to.y - from.y) / mmPerUnit), old);
      onPlate.push({ object, plate: sheets });
      leftOverList.push({ item, object });
    }
    const written = setAttr(item, "transform", writeTransform(world));
    if (copy >= part.bodies.length) cloneItems.push(written); else newItems[body.item] = written;
  }

  for (const x of untouched) {
    const old = plateOfObject.get(x.object) ?? 0, n = plateCount(anyLeft) + keptPlates.indexOf(old);
    const from = old && oldPlates ? plateOrigin(old - 1, oldPlates, bed) : { x: 0, y: 0 }, to = plateOrigin(n, count, bed);
    newItems[x.i] = setAttr(x.item, "transform", writeTransform(mul(shift((to.x - from.x) / mmPerUnit, (to.y - from.y) / mmPerUnit), readTransform(attr(x.item, "transform")))));
    onPlate.push({ object: x.object, plate: n });
  }

  // the model: the new build (and the clones' objects)
  const build = buildMatch[0].replace(buildMatch[2], `\n  ${[...newItems, ...cloneItems].join("\n  ")}\n `);
  model = model.replace(buildMatch[0], build);
  if (clonedObjects.length) model = model.replace(/<\/((?:\w+:)?resources)>/, `${clonedObjects.join("\n")}\n</$1>`);
  files[rootPath] = strToU8(model);

  // the slicer's plates: one per sheet (plus one for what was left out), each listing its objects
  if (settings) {
    const plates = [...settings.matchAll(/<plate>[\s\S]*?<\/plate>/g)].map((m) => m[0]);
    const template = (plates[0] ?? "<plate>\n  </plate>")
      .replace(/\s*<model_instance>[\s\S]*?<\/model_instance>/g, "")
      .replace(/\s*<metadata key="(thumbnail_file|thumbnail_no_light_file|top_file|pick_file|pattern_file|pattern_bbox_file|gcode_file)"[^>]*\/>/g, "")
      .replace(/(<metadata key="plater_name" value=")[^"]*"/, '$1"')
      .replace(/(<metadata key="locked" value=")[^"]*"/, '$1false"');
    const identifyOf = new Map<string, string>();
    for (const m of settings.matchAll(/<model_instance>([\s\S]*?)<\/model_instance>/g)) {
      const o = /object_id" value="(\d+)"/.exec(m[1])?.[1], id = /identify_id" value="(\d+)"/.exec(m[1])?.[1];
      if (o && id) identifyOf.set(o, id);
    }
    const out: string[] = [];
    for (let n = 0; n < count; n++) {
      const instances = onPlate.filter((x) => x.plate === n).map((x) =>
        `    <model_instance>\n      <metadata key="object_id" value="${x.object}"/>\n      <metadata key="instance_id" value="0"/>\n      <metadata key="identify_id" value="${identifyOf.get(x.object) ?? String(identify++)}"/>\n    </model_instance>`);
      const name = (names[n] ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");
      out.push(template.replace(/(<metadata key="plater_id" value=")\d+"/, `$1${n + 1}"`).replace(/(<metadata key="plater_name" value=")"/, `$1${name}"`)
        .replace(/\s*<\/plate>$/, `\n${instances.join("\n")}\n  </plate>`));
    }
    const first = settings.search(/<plate>/);
    settings = settings.replace(/\s*<plate>[\s\S]*?<\/plate>/g, "");
    const at = first >= 0 ? Math.min(first, settings.length) : settings.search(/<\/config>/);
    settings = `${settings.slice(0, at)}${out.join("\n  ")}\n  ${settings.slice(at)}`;
    if (clonedSettings.length) settings = settings.replace(/(<config>)/, `$1\n  ${clonedSettings.join("\n  ")}`);
    files["Metadata/model_settings.config"] = strToU8(settings);
  }

  // what the slicer made from the old plates goes
  const stale = /^Metadata\/(plate_\d+(_small)?\.png|plate_no_light_\d+\.png|top_\d+\.png|pick_\d+\.png|plate_\d+\.json|plate_\d+\.gcode(\.md5)?|slice_info\.config)$/;
  const gone = Object.keys(files).filter((k) => stale.test(k) || /\.gcode(\.md5)?$/.test(k));
  for (const k of gone) delete files[k];
  for (const k of Object.keys(files).filter((k) => k.endsWith(".rels"))) {
    files[k] = strToU8(strFromU8(files[k]).replace(/\s*<Relationship\b[^>]*Target="\/?([^"]+)"[^>]*\/>/g, (all, target: string) => (gone.includes(target) ? "" : all)));
  }
  return { bytes: zipSync(files, { level: 6 }), plates: count, leftOver: leftOverList.length, clones };
}
