// The nest-bench page: files into parts (each file reviewed), the part list, the sheet, the run, and saved jobs.
// nest-pack is used only through its stable API (its API.md).
import { canWatch, checkLayout, commonLines, frameSvg, lastSheetUse, parseExport, startNesting, svg, toDxf } from "nest-pack";
import { uuid } from "./uuid.ts";
import type { ExportData, Frame, Best, Layout } from "nest-pack";
import { COMMON_MATERIALS, COMMON_THICKNESSES, parseThickness, showThickness } from "./materials.ts";
import { LENGTH_UNITS, type LengthUnit, UNIT_SETTINGS, parseLength, sayLength, sayNumber, sayPair, setAllUnits, setUnitSetting, showLength as lengthIn, unitById, unitSetting } from "./units.ts";
import { type Group, fileLabel, groupExport, groupStocks, joinedExport, joinLayouts, nestGroups, partGroups, sheetKind, splitLayout, stockFits, stockKey, stockOn } from "./groups.ts";
import { strToU8, unzipSync, zipSync } from "fflate";
import { BUILT_IN, type JobType, applyDefaults, usesLibrary, defaultsOf, hasPrints, loadTypes, newTypeId, sameAs, saveTypes, typeOf, usedType } from "./defaults.ts";
import { loopPieces, piecesPath, fillOf, thumbnail } from "./draw.ts";
import { isometric } from "./isometric.ts";
import { JOIN, type Kind, importDrawing, layerRole } from "./import/index.ts";
import { describePlate } from "./import/step/describe.ts";
import { surelyTooBig, withoutTooBig } from "./fits.ts";
import { type FileSplit, dxfFiles, sheetSets, splitName, subStep } from "./export/split.ts";
import { type Plate, type StepWrite, isStep, placeMatrix, readStep, stepLoaded, writeStep } from "./import/step/index.ts";

/** What a layer's name makes of its contours, said beside it. */
const ROLE: Record<string, string> = { outline: ", outlines", hole: ", holes", sheet: ", the sheet's edge" };
import { type Job, type JobPart, type PartEdit, type Source, type Turn, drawingOf, forget, fromBase64, importOf, isFreeSide, jobParts, newJob, ownThickness, settingsFrom, sourceFrom, STEP_READER, stocksOf, toExport } from "./job.ts";
import { type PrintPart, bedOf, write3mf } from "./export/threemf.ts";
import { usedArea } from "./offcut.ts";
import { type StockSheet, storeEvents, backup, deleteHolding, deleteJob, deleteSheet, keepStorage, listHoldings, listJobs, listSheets, loadJob, restoreBackup, saveHolding, saveJob, saveSheet } from "./store.ts";
import { DEMOS, type Demo } from "./demos.ts";
import { type Holding, type HoldItem, circleItem, itemLabel, itemsFromDrawing, jobHolding, rectItem } from "./holding.ts";


const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...kids: (Node | string)[]): HTMLElementTagNameMap[K] => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids);
  return e;
};
const plural = (n: number, word: string, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;
const mm = (v: number) => (Math.round(v * 100) / 100).toLocaleString("en-US");

/** A new job, with the defaults of the cutting type used last (a first print switches it to a printing type). */
function freshJob(): Job {
  const j = newJob();
  applyDefaults(j, typeOf(j).defaults);
  return j;
}
let job: Job = freshJob();
let parts: JobPart[] = [];
/** Parts nest-pack said fit on no sheet, in the last nest (besides those found before it: fits.ts). */
/** The library's sheets, as last listed (their materials and thicknesses are offered in the part list). */
let librarySheets: StockSheet[] = [];
let nestTooBig = new Set<string>();

const workspace = document.querySelector("main")!;
const panes = workspace.querySelectorAll("nav button");
function selectPane(id: string) {
  workspace.dataset.pane = id;
  for (const button of panes) button.setAttribute("aria-pressed", String(button.getAttribute("aria-controls") === id));
}
for (const button of panes) button.addEventListener("click", () => selectPane(button.getAttribute("aria-controls")!));
// wider than a phone, the layout is beside the list (no Layout tab): back to the parts if it was chosen
const phone = matchMedia("(max-width: 46rem)");
phone.addEventListener("change", () => { if (!phone.matches && workspace.dataset.pane === "nest") selectPane("parts"); });
const jobsDialog = $<HTMLDialogElement>("jobs");
const unitsDialog = $<HTMLDialogElement>("units");
$("manage").addEventListener("click", () => jobsDialog.showModal());

// ---------------------------------------------------------------- saving

let saveTimer = 0;
let kept: boolean | null = null;
function changed(what: { sources?: boolean; parts?: boolean } = { parts: true }) {
  job.updated = Date.now();
  showDemo();
  parts = jobParts(job);
  if (what.sources) renderSources(); else updateSources();
  // (what the last nest said fits on no sheet holds for that job only: the sheet or the parts may have changed)
  nestTooBig = new Set();
  renderParts();
  renderDefaults();
  // which library sheets fit hangs on the parts' materials and thicknesses
  if (!$("library").hidden) renderLibrary();
  showResultState();
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(save, 400);
}
async function save() {
  try {
    await saveJob(job);
    renderJobs();
    // asking the browser to keep the data for good: Firefox asks the user, and the answer may never come, so it is
    // never waited on (saving, New and the job list went on hold until it was answered)
    if (kept === null) {
      kept = false;
      keepStorage().then((k) => { kept = k; renderJobs(); }, () => {});
    }
  } catch (e) {
    $("jobsnote").textContent = `Could not save in this browser: ${(e as Error).message}`;
  }
}

// another tab in the way of the saved jobs: said where it is seen, instead of saving quietly doing nothing
const storeNote = el("p", { className: "problem storenote", role: "alert", hidden: true });
document.querySelector("header")!.append(storeNote);
storeEvents.addEventListener("blocked", () => {
  storeNote.textContent = "Another nest-bench tab, an older version, is holding the saved jobs: close it, and this one goes on saving.";
  storeNote.hidden = false;
});
storeEvents.addEventListener("open", () => { storeNote.hidden = true; });
storeEvents.addEventListener("newer", () => {
  storeNote.textContent = "A newer nest-bench was opened in another tab: reload this one to go on saving.";
  storeNote.hidden = false;
});

// ---------------------------------------------------------------- files in

/** A zip that isn't a backup (a job split by group, say): the files in it, opened as if dropped one by one. */
async function unzipped(files: FileList | File[]): Promise<File[]> {
  const out: File[] = [];
  for (const f of Array.from(files)) {
    if (!/\.zip$/i.test(f.name)) { out.push(f); continue; }
    const zip = unzipSync(new Uint8Array(await f.arrayBuffer()));
    if (zip["backup.json"]) { out.push(f); continue; }
    for (const [name, bytes] of Object.entries(zip)) if (!name.endsWith("/")) out.push(new File([bytes as Uint8Array<ArrayBuffer>], name.split("/").pop()!));
  }
  return out;
}

// what an import is doing, while it does it: the file, how far through, for how long
const importing = { file: "", at: 0, of: 0, since: 0, timer: 0 };
function showImporting() {
  const { file, at, of, since } = importing;
  const seconds = Math.floor((performance.now() - since) / 1000);
  $("importtext").textContent = `Reading ${of > 1 ? `${at} of ${of}: ` : ""}${file}…${seconds >= 2 ? ` ${seconds} s` : ""}`;
  $("importnote").textContent = isStep(file) && !stepLoaded()
    ? "Loading the STEP reader first (about 5 MB, once; the browser keeps it)."
    : of > 1 ? "Parts show below as they are read." : "";
}
function importStep(file: string, at: number, of: number) {
  Object.assign(importing, { file, at, of, since: performance.now() });
  showImporting();
  if (!importing.timer) importing.timer = window.setInterval(showImporting, 1000);
  $("importing").hidden = false;
}
function importDone() {
  clearInterval(importing.timer);
  importing.timer = 0;
  $("importing").hidden = true;
}
/** A moment for the page to draw (the status, and the parts so far); a tab out of sight draws no frames, so not waited for. */
const paint = () => new Promise((r) => { requestAnimationFrame(() => setTimeout(r)); setTimeout(r, 50); });

async function addFiles(list: FileList | File[]) {
  // copied first: the file input empties its list as soon as this returns to it
  const given = [...list];
  for (const ext of new Set(given.map(extOf))) count(`import-${ext}`);
  selectPane("parts");
  $("importproblem").hidden = true;
  const problems: string[] = [];
  let files: File[];
  importStep(given.length === 1 ? given[0].name : `${given.length} files`, 0, 0);
  await paint();
  try { files = await unzipped(given); } catch { files = []; problems.push("A zip couldn't be read."); }
  let shown = performance.now();
  for (const [i, f] of files.entries()) {
    importStep(f.name, i + 1, files.length);
    await paint();
    // the parts read so far, every second or so (not after every file: a page of parts takes a while to draw)
    if (i && performance.now() - shown > 1000) { changed({ sources: true }); shown = performance.now(); await paint(); }
    try {
      const binary = /\.(stl|3mf|step|stp)$/i.test(f.name);
      const text = binary ? "" : await f.text();
      if (f.name.toLowerCase().endsWith(".json") && text.includes('"nest-bench backup')) { await restore(new TextEncoder().encode(text)); continue; }
      if (/\.zip$/i.test(f.name)) { await restore(new Uint8Array(await f.arrayBuffer())); continue; }
      const bytes = binary ? new Uint8Array(await f.arrayBuffer()) : undefined;
      let plates: Plate[] | undefined;
      if (bytes && isStep(f.name)) {
        try { plates = await readStep(bytes); } catch (e) { throw new Error(`${f.name}: ${(e as Error).message}`); }
        if (!plates.length) throw new Error(`${f.name}: no bodies in it.`);
      }
      const s = sourceFrom(f.name, bytes ?? text, plates);
      if (s.kind === "json") {
        const parsed = parseExport(text);
        if (parsed.error) throw new Error(`${f.name}: ${parsed.error}`);
        if (!job.sources.length) {
          settingsFrom(job, text);
          // the job's type, when nest-bench wrote it (by name: ids are this browser's)
          const info = (JSON.parse(text) as { job?: { name?: string; type?: string } }).job;
          const t = loadTypes().find((x) => x.name === info?.type);
          if (t) job.type = t.id;
          if (info?.name && job.name === "New job") { job.name = info.name; $<HTMLInputElement>("jobname").value = job.name; }
        }
        renderSheet();
      } else {
        const { error } = drawingOf(s);
        if (error) throw new Error(`${f.name}: ${error}`);
        // the first file sets the job's type (a print: a printing type), with its defaults unless the type was
        // chosen or the sheet set by hand; a slicer project's bed is the sheet
        if (!job.sources.length) {
          if (!job.type) {
            const was = typeOf(job), now = typeOf({ ...job, sources: [s] });
            if (now.id !== was.id && sameAs(job, was.defaults)) applyDefaults(job, now.defaults);
            job.type = sameAs(job, now.defaults) ? now.id : was.id;
          }
          if (s.kind === "3mf") applyBed(s);
          renderSheet();
        }
      }
      if (job.name === "New job" && !job.sources.length) { job.name = f.name.replace(/\.[^.]*$/, ""); $<HTMLInputElement>("jobname").value = job.name; }
      for (const o of job.sources) o.open = false;
      job.sources.push(s);
    } catch (e) {
      problems.push((e as Error).message);
    }
  }
  importDone();
  if (problems.length) { $("importproblem").textContent = problems.join(" "); $("importproblem").hidden = false; }
  changed({ sources: true });
}

$("openfiles").addEventListener("click", () => $("files").click());
$<HTMLInputElement>("files").addEventListener("change", (e) => {
  const input = e.target as HTMLInputElement;
  if (input.files) addFiles(input.files);
  input.value = "";
});
document.addEventListener("dragover", (e) => {
  if (!e.dataTransfer?.types.includes("Files")) return;
  e.preventDefault();
  $("drop").classList.add("over");
});
document.addEventListener("dragleave", (e) => { if (!e.relatedTarget) $("drop").classList.remove("over"); });
document.addEventListener("drop", (e) => {
  $("drop").classList.remove("over");
  if (!e.dataTransfer?.files.length) return;
  e.preventDefault();
  addFiles(e.dataTransfer.files);
});

// ---------------------------------------------------------------- the review: one card per file

const UNITS: [string, number][] = [["mm", 1], ["cm", 10], ["m", 1000], ["inches", 25.4], ["feet", 304.8], ["px, 96 to the inch", 25.4 / 96], ["pt, 72 to the inch", 25.4 / 72]];
const cards = new Map<string, { out: HTMLElement; summary: HTMLElement; preview: HTMLElement; mmPer: HTMLInputElement; unit: HTMLSelectElement }>();

function renderSources() {
  cards.clear();
  $("sources").replaceChildren(...job.sources.map(sourceCard));
  updateSources();
}

function sourceCard(s: Source): HTMLElement {
  const summary = el("span", { className: "small" });
  const remove = el("button", { type: "button", className: "linkish small", textContent: "Remove" });
  remove.addEventListener("click", (e) => {
    e.preventDefault();
    job.sources = job.sources.filter((x) => x !== s);
    for (const k of Object.keys(job.edits)) if (k.startsWith(`${s.id}:`)) delete job.edits[k];
    changed({ sources: true });
  });
  const card = el("details", { className: "source", open: !!s.open }, el("summary", {}, el("strong", { textContent: s.name }), " ", summary, " ", remove));
  card.addEventListener("toggle", () => { s.open = card.open; });
  const out = el("div", { className: "review" });
  const preview = el("figure", { className: "view preview" });
  if (s.kind === "json") {
    card.append(out);
    cards.set(s.id, { out, summary, preview, mmPer: el("input"), unit: el("select") });
    return card;
  }
  const { drawing } = drawingOf(s);
  importOf(s);                                         // (sets the options on a new source)
  const o = s.options!;

  // units: a list, and the number itself
  const unit = el("select");
  const mmPer = el("input", { type: "number", min: "0", step: "any", value: String(+o.mmPerUnit.toPrecision(10)) });
  for (const [name, v] of UNITS) unit.append(el("option", { value: String(v), textContent: name }));
  unit.append(el("option", { value: "", textContent: "other" }));
  const syncUnit = () => {
    const hit = UNITS.find(([, v]) => Math.abs(v - o.mmPerUnit) < 1e-12 * v);
    unit.value = hit ? String(hit[1]) : "";
  };
  syncUnit();
  unit.addEventListener("change", () => {
    if (!unit.value) { mmPer.focus(); return; }
    o.mmPerUnit = +unit.value;
    s.unitsSet = true;
    mmPer.value = String(+o.mmPerUnit.toPrecision(10));
    changed();
  });
  mmPer.addEventListener("input", () => { if (+mmPer.value > 0) { o.mmPerUnit = +mmPer.value; s.unitsSet = true; syncUnit(); changed(); } });
  const units = el("div", { className: "row" },
    el("label", {}, "One unit is ", unit), el("label", {}, mmPer, " mm"),
    el("span", { className: "small", textContent: !drawing ? "" : drawing.units.mmPerUnit === null ? `The file doesn't say (${drawing.units.from})` : `From the file: ${+drawing.units.mmPerUnit.toPrecision(6)} mm (${drawing.units.from}).` }));

  // layers
  const mesh = !!drawing?.bodies, step = !!drawing?.plates;
  const layers = el("fieldset", { className: "layers" }, el("legend", { textContent: mesh || step ? "Select parts" : "Select layers" }));
  const thumbnails = new Map<string, HTMLElement>();
  for (const l of drawing?.layers || []) {
    const box = el("input", { type: "checkbox", checked: (o.layers ?? []).includes(l.name) });
    box.addEventListener("change", () => {
      const set = new Set(o.layers ?? []);
      if (box.checked) set.add(l.name); else set.delete(l.name);
      o.layers = drawing!.layers.map((x) => x.name).filter((n) => set.has(n));
      changed();
    });
    const row = el("label", {}, box);
    if (mesh) {
      const thumb = el("span", { className: "preview" });
      thumbnails.set(l.name, thumb);
      row.append(thumb);
    }
    if (step) {
      // what the reader found in the body (the first of that name; a name may be several bodies)
      const plate = drawing!.plates!.find((p) => p.name === l.name)!;
      const facts = describePlate(plate).map((t) => el("small", { textContent: t }));
      row.append(el("span", {}, l.name, l.pieces > 1 ? el("small", { textContent: `${l.pieces} bodies of this name; the first:` }) : "", ...facts));
      layers.append(row);
      continue;
    }
    const detail = mesh ? plural(l.pieces, "triangle") :
      `${plural(l.pieces, "piece")}${l.off ? ", off in the file" : ""}${ROLE[layerRole(l.name) ?? ""] ?? ""}`;
    row.append(el("span", {}, l.name, el("small", { textContent: detail })));
    layers.append(row);
  }

  // Draw all bodies, including unchecked ones, so they can be identified and
  // selected again. The importer caches each body's orientation per scale.
  if (drawing?.bodies) {
    const bodies = drawing.bodies;
    const showBodies = () => {
      if (!card.open || layers.dataset.scale === String(o.mmPerUnit)) return;
      const all = importDrawing(drawing, { ...o, layers: [...thumbnails.keys()] });
      const shapes = new Map(all.shapes.map((shape) => [shape.layers[0], shape]));
      for (const body of bodies) {
        const shape = shapes.get(body.name);
        thumbnails.get(body.name)!.replaceChildren(shape ? isometric(shape, body) : "—");
      }
      layers.dataset.scale = String(o.mmPerUnit);
    };
    card.addEventListener("toggle", showBodies);
    unit.addEventListener("change", showBodies);
    mmPer.addEventListener("input", showBodies);
    showBodies();
  }

  // joining and closing
  const join = el("input", { type: "number", min: "0", step: "any", value: String(o.join ?? JOIN) });
  join.addEventListener("input", () => { if (+join.value >= 0 && join.value !== "") { o.join = +join.value; changed(); } });
  const close = el("input", { type: "checkbox", checked: !!o.closeOpen });
  close.addEventListener("change", () => { o.closeOpen = close.checked; changed(); });
  const repairs = el("div", { className: "row" },
    el("label", {}, "Join ends closer than ", join, " mm"),
    el("label", { className: "check" }, close, " Close open contours with a straight line"));

  if (step) {
    card.append(layers, out, preview);
  } else if (mesh) {
    card.append(units, layers,
      el("p", { className: "small", textContent: (drawing!.bodies!.some((b) => b.placed) ? "Each body stays as it lies on the build plate" : "Each body lies on its largest flat face") +
        "; it is nested by its outline seen from above, and never turned over." }), out);
  } else card.append(units, layers, repairs, out, preview);
  cards.set(s.id, { out, summary, preview, mmPer, unit });
  return card;
}

function updateSources() {
  for (const s of job.sources) {
    const c = cards.get(s.id);
    if (!c) continue;
    const mine = parts.filter((p) => p.source === s);
    const copies = mine.reduce((n, p) => n + p.part.copies, 0);
    if (s.kind === "json") {
      let zones = 0;
      try { zones = (JSON.parse(s.text) as ExportData).settings?.keepOut?.length ?? 0; } catch { /* (said when it was opened) */ }
      const kept = zones && job.keepOut?.length;
      c.summary.textContent = `nest-layout export · ${plural(mine.length, "part")}, ${plural(copies, "copy", "copies")}` +
        (zones ? (kept ? ` · ${plural(zones, "no-go zone")}` : ` · its ${plural(zones, "no-go zone")} left out (only a job's first export brings its sheet)`) : "");
      continue;
    }
    const { drawing, error } = drawingOf(s);
    const r = importOf(s);
    if (!drawing || !r) { c.summary.textContent = error || ""; continue; }
    const warn: string[] = [];
    const unsure = drawing.units.mmPerUnit === null && !s.unitsSet;
    if (unsure) {
      const now = UNITS.find(([, v]) => Math.abs(v - s.options!.mmPerUnit) < 1e-12 * v)?.[0] ?? `${s.options!.mmPerUnit} mm`;
      warn.push(`The file doesn't say its units: taken as ${now}. Check the sizes in the part list, and choose the units above.`);
    }
    if (r.open.length) warn.push(`${plural(r.open.length, "open contour")} (red): not parts. Join the ends from further apart, or close them with a line.`);
    if (r.closedByLine) warn.push(`${plural(r.closedByLine, "open contour")} closed with a straight line.`);
    if (r.crossing) warn.push(`${plural(r.crossing, "loop")} crossing another: the parts there may be wrong.`);
    if (r.branches.length) warn.push(`${plural(r.branches.length, "point")} where more than two ends meet (red dots): check the parts there.`);
    if (r.leftOut.length) warn.push(`Left out: ${r.leftOut.join("; ")}.`);
    if (r.duplicates) warn.push(`${plural(r.duplicates, "piece")} drawn twice, used once.`);
    if (r.tiny) warn.push(`${plural(r.tiny, "loop")} with no area left out.`);
    if (r.widestJoin > 1e-4) warn.push(`Ends up to ${mm(r.widestJoin * 1000)} µm apart joined.`);
    const left = Object.entries(drawing.skipped).map(([k, n]) => `${k} ×${n}`);
    if (left.length) warn.push(`Left out: ${left.join(", ")}.`);
    warn.push(...drawing.problems);
    c.summary.textContent = `${plural(mine.length, "part")}, ${plural(copies, "copy", "copies")}` + (r.open.length || r.crossing || unsure ? " · needs a look" : "");
    c.out.replaceChildren(el("p", {}, `${plural(r.shapes.length, drawing.bodies || drawing.plates ? "selected body" : "closed shape", drawing.bodies || drawing.plates ? "selected bodies" : "closed shapes")} → ${plural(mine.length, "part")}, ` +
      `${plural(copies, "copy", "copies")}.`), ...(warn.length ? [el("ul", { className: "warnings" }, ...warn.map((w) => el("li", { textContent: w })))] : []));
    if (!drawing.bodies) c.preview.innerHTML = previewSvg(r);
  }
}
function previewSvg(r: NonNullable<ReturnType<typeof importOf>>): string {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const grow = (x: number, y: number) => { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); };
  const out: string[] = [];
  for (const s of r.shapes) {
    grow(s.at.x, s.at.y); grow(s.at.x + s.w, s.at.y + s.h);
    out.push(`<path class="shape" fill-rule="evenodd"${fillOf(s.material?.colour ?? s.colour)} transform="translate(${s.at.x} ${-s.at.y})" d="${[s.outline, ...s.holes].map((l) => piecesPath(l)).join("")}"/>`);
  }
  for (const c of r.open) {
    for (const p of c.pieces) { grow(p.a.x, p.a.y); grow(p.b.x, p.b.y); }
    out.push(`<path class="open" d="${piecesPath(c.pieces, false)}"/>`);
  }
  if (!Number.isFinite(x0)) return `<p class="small">Nothing on the layers chosen.</p>`;
  const size = Math.max(x1 - x0, y1 - y0, 1e-6), pad = size * 0.03;
  for (const b of r.branches) out.push(`<circle class="branch" cx="${b.x}" cy="${-b.y}" r="${size / 80}"/>`);
  return `<svg viewBox="${x0 - pad} ${-y1 - pad} ${x1 - x0 + 2 * pad} ${y1 - y0 + 2 * pad}" role="img" aria-label="The parts found">${out.join("")}</svg>`;
}

// ---------------------------------------------------------------- the part list

// Preserve unchanged mesh rows, including their canvas backing stores.
/** Groups whose parts are folded away in the part list (until the page is reloaded). */
const foldedGroups = new Set<string>();

// Only the current list owns rows, so removing a file releases its controls.
type MeshRow = { state: string; row: HTMLTableRowElement };
let meshRows = new Map<number[], MeshRow>();

/** Whether a part goes on no sheet of the job at any angle it may take: found before nesting, or by the last nest. */
function tooBigNow(p: JobPart, settings: ExportData["settings"]): boolean {
  return nestTooBig.has(p.part.id) || surelyTooBig(p.part, settings);
}

/** The material and thickness choices: the job's own, the library's, then the usual. */
function fillKindLists(groups: Group[]) {
  const mats = new Set<string>(), ts = new Set<string>();
  for (const g of groups) { if (g.material) mats.add(g.material.name); if (g.t !== undefined) ts.add(showThickness(g.t)); }
  for (const s of librarySheets) { if (s.material) mats.add(s.material); if (s.t !== undefined) ts.add(showThickness(s.t)); }
  for (const m of COMMON_MATERIALS) mats.add(m);
  for (const t of COMMON_THICKNESSES) ts.add(t);
  $("matlist").replaceChildren(...[...mats].map((v) => el("option", { value: v })));
  $("tlist").replaceChildren(...[...ts].map((v) => el("option", { value: v })));
}

/** A group's material and thickness, set for all its parts at once (to one another group has: they join it). A
 * print's are its own; so is a STEP plate's thickness. */
function groupKind(g: Group): HTMLElement {
  const free = g.parts.filter((p) => !(p.members && p.source.kind !== "step"));
  const box = el("div", { className: "groupkind small" });
  const setAll = (f: (e: PartEdit, p: JobPart) => void, who = free) => {
    for (const p of who) f(job.edits[p.key] ??= {}, p);
    changed();
  };
  if (free.length) {
    const mat = el("input", { type: "text", value: g.material?.name ?? "", placeholder: "none", className: "mat", spellcheck: false });
    mat.setAttribute("list", "matlist");
    mat.addEventListener("change", () => setAll((e) => { e.material = mat.value.trim(); }));
    box.append(el("label", {}, "Material ", mat));
    const own = free.some(ownThickness);
    // (its unit: auto, as before (inches when a whole number of 64ths, else mm), or one chosen, for all groups)
    const unit = thicknessUnit(), fixed = unit === "auto" ? null : unitById(unit);
    // (shown from a part's own thickness: the group's is rounded to 0.01 mm, and 1/8" would come back as 0.1252 in)
    const exact = g.t !== undefined ? free.find((p) => p.part.t !== undefined)?.part.t ?? g.t : undefined;
    const t = el("input", { type: "text", value: exact !== undefined ? (fixed ? lengthIn(exact, fixed) : showThickness(exact)) : "", placeholder: "not set", className: "thick", spellcheck: false, disabled: own,
      title: own ? "The STEP plates' own thickness" : fixed ? `In ${fixed.name}, or with a unit: 1/4", 6 mm` : "In mm, or inches: 1/4\" or 0.25 in" });
    t.setAttribute("list", "tlist");
    t.addEventListener("change", () => {
      const typed = t.value.trim();
      const read = !typed ? undefined : fixed ? parseLength(typed, fixed) : parseThickness(typed);
      const v = read !== undefined && read > 0 && read < 1000 ? read : undefined;
      if (typed && v === undefined) { t.setCustomValidity(fixed ? `A thickness in ${fixed.name}, or with a unit: 1/4", 6 mm` : "A thickness in mm, or inches: 6.35, 1/4\", 0.25 in"); t.reportValidity(); return; }
      t.setCustomValidity("");
      setAll((e) => { if (v === undefined) delete e.t; else e.t = v; }, free.filter((p) => !ownThickness(p)));
    });
    const menu = el("select", { className: "unit", disabled: own }) as HTMLSelectElement;
    menu.setAttribute("aria-label", "Thickness units");
    menu.replaceChildren(el("option", { value: "auto", textContent: "auto" }), ...LENGTH_UNITS.map((u) => el("option", { value: u.id, textContent: u.name })));
    menu.value = unit;
    menu.addEventListener("change", () => {
      setUnitSetting("thickness", menu.value, unitStore());
      renderParts();
    });
    box.append(el("label", {}, "Thickness ", el("span", { className: "len" }, t, menu)));
  }
  return box;
}

function renderParts() {
  const next = new Map<number[], MeshRow>();
  const settings = toExport(job, []).settings;
  const sheetWords = `the ${sheetSize(job.sheet.width, job.sheet.height)} sheet`;
  const big = new Set(parts.filter((p) => tooBigNow(p, settings)));
  // (part sizes in the unit chosen for them, named in the column's heading)
  const sizes = unitOf("parts");
  $("sizehead").textContent = `Size (× thickness), ${sizes.name}`;
  const rows = parts.map((p) => {
    const e = job.edits[p.key] ??= {};
    const move = p.members?.[0]?.move;
    const state = move ? JSON.stringify([p.key, p.part.id, p.part.copies, p.part.angles, e.removed, p.material?.name, p.material?.colour, p.colour, big.has(p), sheetWords]) : "";
    const previous = move && meshRows.get(move);
    if (move && previous?.state === state) {
      next.set(move, previous);
      return previous.row;
    }
    const edit = () => {
      if (move) meshRows.delete(move); // Refill edited fields with their validated values.
      job.edits[p.key] = e;
      changed();
    };
    const name = el("input", { type: "text", value: p.part.id, spellcheck: false, className: "name" });
    name.addEventListener("change", () => { e.name = name.value; edit(); });
    const copies = el("input", { type: "number", min: "0", step: "1", value: String(p.part.copies), className: "copies" });
    copies.addEventListener("change", () => { e.copies = Math.max(0, Math.round(+copies.value || 0)); edit(); });
    // prints are never turned over; a STEP plate's side up is its own (Allow flip only, no face to keep on top)
    const print = !!p.members && p.source.kind !== "step";
    const top = el("input", { type: "checkbox", className: "top", checked: p.topAssigned, hidden: !!p.members });
    top.addEventListener("change", () => { e.topAssigned = top.checked; edit(); });
    const flip = el("input", { type: "checkbox", className: "flip", checked: p.part.up === "any", disabled: p.topAssigned, hidden: print });
    flip.addEventListener("change", () => { e.flip = flip.checked; edit(); });
    const turn = el("select", {}, el("option", { value: "any", textContent: "any way" }), el("option", { value: "grain", textContent: "with the grain" }), el("option", { value: "none", textContent: "as drawn" }));
    turn.value = p.part.angles ? (p.part.angles.length === 1 ? "none" : "grain") : "any";
    turn.title = "With the grain: the part's drawn width lies along the sheet's grain (half turns only)";
    turn.addEventListener("change", () => { e.turn = turn.value as Turn; edit(); });
    const remove = el("button", { type: "button", className: "linkish small", textContent: e.removed ? "Put back" : "Leave out" });
    remove.addEventListener("click", () => { e.removed = !e.removed; edit(); });
    const thumb = el("td", { className: "thumbcell" });
    const member = p.members?.[0];
    const body = member && drawingOf(p.source).drawing?.bodies?.find((b) => b.name === member.layers[0]);
    if (member && body) thumb.append(isometric(member, body));
    else thumb.innerHTML = thumbnail(p.outline, p.holes, p.part.w, p.part.h, 56, p.material?.colour ?? p.colour);
    name.setAttribute("aria-label", "Part name");
    const from = el("div", { className: "small", textContent: p.source.name });
    // what it is made of: set here (a part of its own kind is a group of its own); a print's is its filament
    const matField = print ? null : el("input", { type: "text", value: p.material?.name ?? "", placeholder: "none", className: "mat", spellcheck: false });
    matField?.setAttribute("list", "matlist");
    matField?.setAttribute("aria-label", "Material");
    matField?.addEventListener("change", () => { e.material = matField.value.trim(); edit(); });
    if (p.material && print) {
      const sw = el("span", { className: "swatch" + (p.material.colour ? "" : " mixed"), title: p.material.colour ?? "several filaments" });
      if (p.material.colour) sw.style.setProperty("--swatch", p.material.colour);
      from.replaceChildren(sw, ` ${p.material.name}${p.material.kind && !p.material.name.includes(p.material.kind) ? ` (${p.material.kind})` : ""} · ${p.source.name}`);
    }
    // too big for the sheet: said on the row, in red, so it isn't found only after a nest
    if (big.has(p)) from.after(el("div", { className: "toobignote", textContent: `Too big for ${sheetWords} at any angle it may take: it won't be nested.` }));
    const tr = el("tr", { className: [e.removed ? "removed" : "", big.has(p) ? "toobig" : ""].filter(Boolean).join(" ") }, thumb, el("td", {}, name, from, ...(matField ? [el("label", { className: "small matrow" }, "Material ", matField)] : [])),
      el("td", { className: "num", textContent: `${sayNumber(p.part.w, sizes)} × ${sayNumber(p.part.h, sizes)}${p.part.t !== undefined ? ` × ${sayNumber(p.part.t, sizes)}` : p.height !== undefined ? `, ${sayNumber(p.height, sizes)} high` : ""}` }), el("td", {}, el("label", {}, "Copies ", copies)),
      el("td", { hidden: flip.hidden, className: "faces" },
        el("label", { className: "check", title: "Keep the face shown in the preview on top", hidden: top.hidden }, top, "This side up"),
        el("label", { className: "check", title: p.source.kind === "step" ? "Turned over, its pockets would face down: off when the reader found it one side up" : "" }, flip, "Allow flip")),
      el("td", {}, el("label", {}, "Rotation ", turn)), el("td", {}, remove));
    if (move) next.set(move, { state, row: tr });
    return tr;
  });
  if ($("nestcard").hidden) {
    const { width, height } = job.sheet;
    $("blank").innerHTML = sheetSvg(width, height, [...(job.keepOut ?? []).filter((z) => !z.sheet), ...(stocksOf(job)[0]?.keepOut ?? []), ...(job.holdings ?? []).flatMap((h) => h.zones)]);
    $("blank").prepend(el("figcaption", {}, `Sheet 1 · ${sheetSize(width, height)}`));
    $("blank").append(el("p", { className: "small" }, parts.length ? "Choose Nest to arrange the parts." : "Open files or drop them anywhere to begin."));
  }
  meshRows = next;
  // by group (material, thickness), each under its own heading, when there are several
  const groups = partGroups(parts);
  let ordered: HTMLTableRowElement[] = rows;
  for (const r of rows) r.hidden = false;
  fillKindLists(groups);
  if (groups.length) {
    const rowOf = new Map(parts.map((p, i) => [p, rows[i]]));
    ordered = groups.flatMap((g) => {
      const folded = foldedGroups.has(g.key);
      const toggle = el("button", { type: "button", className: "fold", ariaExpanded: String(!folded), title: folded ? "Show these parts" : "Hide these parts" });
      toggle.addEventListener("click", () => { if (folded) foldedGroups.delete(g.key); else foldedGroups.add(g.key); renderParts(); });
      const head = el("th", { colSpan: 7 });
      if (g.material) {
        const sw = el("span", { className: "swatch" + (g.material.colour ? "" : " mixed") });
        if (g.material.colour) sw.style.setProperty("--swatch", g.material.colour);
        head.append(sw, " ");
      }
      const bigHere = g.parts.filter((p) => big.has(p) && p.part.copies > 0).length;
      toggle.append(...head.childNodes, g.label, el("span", { className: "small" }, ` · ${plural(g.parts.length, "part")}, ${plural(g.copies, "copy", "copies")}`),
        ...(bigHere ? [el("span", { className: "toobigcount" }, ` · ${bigHere} too big`)] : []));
      head.append(toggle, groupKind(g));
      const members = g.parts.map((p) => rowOf.get(p)!);
      for (const r of members) r.hidden = folded;
      return [el("tr", { className: "grouphead" + (folded ? " folded" : "") }, head), ...members];
    });
  }
  const list = $("partrows");
  const keep = new Set(ordered);
  for (const child of Array.from(list.children)) {
    if (!keep.has(child as HTMLTableRowElement)) child.remove();
  }
  let cursor = list.firstElementChild;
  for (const row of ordered) {
    if (row === cursor) cursor = cursor.nextElementSibling;
    else list.insertBefore(row, cursor);
  }
  $("partlist").hidden = !parts.length;
  const used = parts.filter((p) => p.part.copies > 0);
  const usedGroups = partGroups(used);
  $("sbymatl").hidden = usedGroups.length < 2;
  $("sbymatl").title = `${plural(usedGroups.length, "group")}: ${usedGroups.map((g) => g.label).join("; ")}`;
  const ts = [...new Set(used.filter((p) => p.part.t !== undefined).map((p) => Math.round(p.part.t! * 100) / 100))].sort((a, b) => a - b);
  $("partsum").textContent = parts.length ? `${plural(used.length, "part")}, ${plural(used.reduce((n, p) => n + p.part.copies, 0), "copy", "copies")} to nest.` +
    (ts.length > 1 && !nestGroups(job, parts).length ? ` They are not all one thickness (${ts.map(sayThickness).join(", ")}): one sheet is one thickness, so leave some out.` : "") : "";
  const bigUsed = used.filter((p) => big.has(p) && !job.edits[p.key]?.removed);
  $("partbig").textContent = bigUsed.length ? `${plural(bigUsed.length, "part is", "parts are")} too big for ${sheetWords} (marked red): ${bigUsed.length > 1 ? "they" : "it"} won't be nested. A bigger sheet, or leave ${bigUsed.length > 1 ? "them" : "it"} out.` : "";
  $("partbig").hidden = !bigUsed.length;
}

// ---------------------------------------------------------------- the sheet

const sheetInputs = { sw: "width", sh: "height", sm: "margin" } as const;
/** A slicer project's bed as the sheet, its no-go corner too (the margin stays the job's). */
function applyBed(s: Source | undefined = job.sources.find((x) => x.kind === "3mf")) {
  const b = s && bedOf(fromBase64(s.text));
  if (!b) return;
  job.sheet = { ...job.sheet, width: b.bed.width, height: b.bed.height };
  job.keepOut = b.exclude.length >= 3 ? [{ outline: b.exclude.flatMap((p) => [p.x - b.bed.x, p.y - b.bed.y, 0]) }] : undefined;
}

/** The layout and its bar (status, saving, downloads) shown or not. */
function showCard(on: boolean) {
  $("nestcard").hidden = !on;
  $("nestbar").hidden = !on;
  if (!on) { $("sheets").hidden = true; $("neststop").hidden = true; }
}

const hasBed = () => job.sources.some((s) => s.kind === "3mf");

/** The job type picker and its defaults line. */
function renderDefaults() {
  const types = loadTypes(), t = typeOf(job, types);
  const sel = $<HTMLSelectElement>("jobtype");
  sel.replaceChildren(...types.map((x) => el("option", { value: x.id, textContent: x.name })), el("option", { value: "+", textContent: "New type…" }));
  sel.value = t.id;
  const same = sameAs(job, t.defaults, hasBed());
  $("defsave").textContent = `Save as ${t.name} defaults`;
  $("defuse").textContent = `Use the ${t.name} defaults`;
  $("defsave").hidden = same;
  $("defuse").hidden = same;
  $("typeremove").hidden = types.length < 2 || BUILT_IN.some((x) => x.id === t.id);
  const lib = usesLibrary(t);
  $<HTMLInputElement>("typelib").checked = lib;
  $("typelibname").textContent = t.name;
  $("library").hidden = !lib;
  document.querySelector<HTMLElement>("#nestbar .ascut")!.hidden = !lib;
  showStock();
}

// ---------------------------------------------------------------- lengths, each field in its own unit (units.ts)

/** This browser's storage, for the units (none when it can't be had). */
function unitStore(): Storage | null { try { return localStorage; } catch { return null; } }
/** The unit a length is typed or shown in (the Units window, or the field's own menu: one setting; mm until set). */
function unitOf(field: string): LengthUnit { return unitById(unitSetting(field, unitStore())); }
/** A field's unit menu: chosen, it is kept and the field shown again in it (`again`). */
function unitMenu(select: HTMLSelectElement, field: string, again: () => void) {
  select.replaceChildren(...LENGTH_UNITS.map((u) => el("option", { value: u.id, textContent: u.name })));
  select.value = unitOf(field).id;
  select.addEventListener("change", () => {
    setUnitSetting(field, select.value, unitStore());
    again();
  });
}
/** A length field's value in mm (a number alone in its unit, or with one: "24 in", 1/4"), if `ok` allows it; else
 * undefined, and the field says what it takes (an empty field is undefined, and not marked). */
function readLength(input: HTMLInputElement, field: string, ok: (mm: number) => boolean): number | undefined {
  const v = parseLength(input.value, unitOf(field)), good = v !== undefined && ok(v);
  input.setCustomValidity(good || !input.value.trim() ? "" : `A length in ${unitOf(field).name}, or with its unit: 24 in, 1/4", 610 mm`);
  return good ? v : undefined;
}
/** The unit thicknesses are shown in: "auto" (inches when a whole number of 64ths, else mm), or a unit's id. */
function thicknessUnit(): string { return unitSetting("thickness", unitStore()); }
/** A thickness in a sentence, in the thickness unit ("auto": 1/4", or 6 mm). */
function sayThickness(t: number): string { const u = thicknessUnit(); return u === "auto" ? showThickness(t) : sayLength(t, unitById(u)); }
/** A sheet's size in a sentence: "24 × 48 in". */
const sheetSize = (w: number, h: number) => sayPair(w, h, unitOf("sheets"));
/** A length shown in a field's unit. */
function inUnit(mm: number, field: string): string { return lengthIn(mm, unitOf(field)); }

/** The Units window: a menu for each setting (units.ts's UNIT_SETTINGS), typed-in ones first. */
function renderUnits() {
  const row = (x: (typeof UNIT_SETTINGS)[number]) => {
    const menu = el("select", { className: "unit" }) as HTMLSelectElement;
    menu.setAttribute("aria-label", `${x.label} units`);
    menu.dataset.setting = x.key;
    menu.replaceChildren(...(x.auto ? [el("option", { value: "auto", textContent: "auto" })] : []),
      ...LENGTH_UNITS.map((u) => el("option", { value: u.id, textContent: u.name })));
    menu.value = unitSetting(x.key, unitStore());
    menu.addEventListener("change", () => { setUnitSetting(x.key, menu.value, unitStore()); unitsChanged(); });
    const words = el("td", {}, x.label, ...(x.auto ? [el("div", { className: "small", textContent: `auto: ${x.autoSays}` })] : []));
    return el("tr", {}, words, el("td", {}, menu));
  };
  $("unitstyped").replaceChildren(...UNIT_SETTINGS.filter((x) => x.typed).map(row));
  $("unitsshown").replaceChildren(...UNIT_SETTINGS.filter((x) => !x.typed).map(row));
}
/** Units changed: everything that shows a length, shown again. */
function unitsChanged() {
  renderUnits();
  for (const sel of document.querySelectorAll<HTMLSelectElement>("select.unit[data-for]")) sel.value = unitOf(sel.dataset.for!).id;
  renderSheet();
  renderParts();
  showState();
}
$("unitsbtn").addEventListener("click", () => { renderUnits(); unitsDialog.showModal(); });
$("unitsmm").addEventListener("click", () => { setAllUnits("mm", unitStore()); unitsChanged(); });
$("unitsin").addEventListener("click", () => { setAllUnits("in", unitStore()); unitsChanged(); });
$("unitsreset").addEventListener("click", () => {
  for (const x of UNIT_SETTINGS) setUnitSetting(x.key, x.auto ? "auto" : "mm", unitStore());
  unitsChanged();
});

function renderSheet() {
  renderDefaults();
  renderLibrary();
  renderHoldings();
  for (const [id, k] of Object.entries(sheetInputs)) $<HTMLInputElement>(id).value = inUnit(job.sheet[k], id);
  $<HTMLInputElement>("sd").value = inUnit(job.distance, "sd");
  $<HTMLSelectElement>("sg").value = job.grain ?? "";
  $<HTMLInputElement>("smax").value = job.maxSheets ? String(job.maxSheets) : "";
  $<HTMLSelectElement>("sfree").value = job.freeSide ?? "";
  $<HTMLInputElement>("sbymat").checked = job.byMaterial !== false;
  $<HTMLInputElement>("sholes").checked = job.partsInHoles;
  // (common-line cutting: for cutting, not printing; the kerf only while it's on)
  $("scommonl").hidden = typeOf(job).prints;
  $<HTMLInputElement>("scommon").checked = !!job.commonLine;
  $("skerfl").hidden = typeOf(job).prints;
  $<HTMLInputElement>("skerf").value = job.kerf ? inUnit(job.kerf, "skerf") : "";
  for (const input of ["sw", "sh", "sm", "sd", "skerf"]) $<HTMLInputElement>(input).setCustomValidity("");
  showKerf();
}
/** A kerf wider than the gap: the cut paths of neighbours would overlap. */
const showKerf = () => {
  $("kerfwide").hidden = typeOf(job).prints || !((job.kerf ?? 0) > job.distance);
  $("nestcutl").hidden = !((job.kerf ?? 0) > 0);
};
for (const [id, k] of Object.entries(sheetInputs)) {
  $<HTMLInputElement>(id).addEventListener("input", (e) => {
    const v = readLength(e.target as HTMLInputElement, id, (x) => (k === "margin" ? x >= 0 : x > 0));
    if (v !== undefined) { job.sheet[k] = v; changed(); if (k !== "margin") { renderLibrary(); renderHoldings(); } }
  });
}
$<HTMLInputElement>("sd").addEventListener("input", (e) => {
  const v = readLength(e.target as HTMLInputElement, "sd", (x) => x >= 0);
  if (v !== undefined) { job.distance = v; showKerf(); changed(); }
});
// (typed with a unit, "24 in", a field shows the length in its own unit once left)
for (const [id, mmOf] of [...Object.entries(sheetInputs).map(([id, k]) => [id, () => job.sheet[k]] as const),
  ["sd", () => job.distance] as const, ["skerf", () => job.kerf ?? 0] as const]) {
  const input = $<HTMLInputElement>(id);
  input.addEventListener("change", () => {
    if (input.validationMessage || !input.value.trim()) return;
    input.value = id === "skerf" && !job.kerf ? "" : inUnit(mmOf(), id);
  });
  unitMenu(document.querySelector<HTMLSelectElement>(`select.unit[data-for="${id}"]`)!, id, () => {
    input.setCustomValidity("");
    input.value = id === "skerf" && !job.kerf ? "" : inUnit(mmOf(), id);
  });
}
$<HTMLSelectElement>("sg").addEventListener("change", (e) => { const v = (e.target as HTMLSelectElement).value; job.grain = v === "width" || v === "height" ? v : undefined; changed(); });
$<HTMLInputElement>("sbymat").addEventListener("change", (e) => { job.byMaterial = (e.target as HTMLInputElement).checked; changed(); });
$<HTMLInputElement>("smax").addEventListener("input", (e) => { const v = Math.round(+(e.target as HTMLInputElement).value); job.maxSheets = v >= 1 ? v : undefined; changed(); });
$<HTMLSelectElement>("sfree").addEventListener("change", (e) => {
  const v = (e.target as HTMLSelectElement).value;
  if (isFreeSide(v)) job.freeSide = v; else delete job.freeSide;
  changed();
});
$<HTMLInputElement>("sholes").addEventListener("change", (e) => { job.partsInHoles = (e.target as HTMLInputElement).checked; changed(); });
$<HTMLInputElement>("scommon").addEventListener("change", (e) => {
  if ((e.target as HTMLInputElement).checked) job.commonLine = true; else delete job.commonLine;
  changed();
});
$<HTMLInputElement>("skerf").addEventListener("input", (e) => {
  const input = e.target as HTMLInputElement, v = readLength(input, "skerf", (x) => x >= 0);
  if (!input.value.trim() || v === 0) delete job.kerf; else if (v !== undefined) job.kerf = v; else return;
  showKerf();
  changed();
});
/** The type's defaults onto the job (a 3MF's bed keeps the size). */
function useType(t: JobType) {
  job.type = t.id;
  usedType(t);
  if (!usesLibrary(t)) { delete job.stock; delete job.stocks; }
  // its workholding instead of the last type's (renderHoldings fills it in)
  delete job.holdings;
  applyDefaults(job, t.defaults);
  applyBed();
  renderSheet(); changed();
}
$<HTMLSelectElement>("jobtype").addEventListener("change", (e) => {
  const sel = e.target as HTMLSelectElement, types = loadTypes();
  $("defsaid").textContent = "";
  if (sel.value === "+") {
    const name = prompt("Name of the new job type (it starts with this job's settings):")?.trim();
    if (!name) { renderDefaults(); return; }
    const d = defaultsOf(job);
    if (hasBed()) d.sheet = { ...d.sheet, ...{ width: typeOf(job, types).defaults.sheet.width, height: typeOf(job, types).defaults.sheet.height } };
    const t: JobType = { id: newTypeId(name, types), name, prints: hasPrints(job), defaults: d };
    saveTypes([...types, t]);
    job.type = t.id; usedType(t);
    renderSheet(); changed();
    return;
  }
  const t = types.find((x) => x.id === sel.value);
  if (t) useType(t);
});
$("defsave").addEventListener("click", () => {
  const types = loadTypes(), t = typeOf(job, types);
  const d = defaultsOf(job);
  // a 3MF's bed isn't kept as the size: its own bed sets it each time
  if (hasBed()) d.sheet = { ...d.sheet, width: t.defaults.sheet.width, height: t.defaults.sheet.height };
  t.defaults = d;
  saveTypes(types);
  job.type = t.id; usedType(t);
  $("defsaid").textContent = `New ${t.name} jobs start with these${hasBed() ? " (a 3MF's own bed still sets the size)" : ""}.`;
  renderSheet();
});
$<HTMLInputElement>("typelib").addEventListener("change", (e) => {
  const types = loadTypes(), t = typeOf(job, types);
  t.library = (e.target as HTMLInputElement).checked;
  saveTypes(types);
  job.type = t.id;
  if (!t.library && stocksOf(job).length) { delete job.stock; delete job.stocks; renderLibrary(); }
  renderSheet(); changed();
});
$("defuse").addEventListener("click", () => { $("defsaid").textContent = ""; useType(typeOf(job)); });
$("typeremove").addEventListener("click", () => {
  const types = loadTypes(), t = typeOf(job, types);
  if (!confirm(`Remove the job type "${t.name}"? Jobs of this type keep their settings.`)) return;
  saveTypes(types.filter((x) => x.id !== t.id));
  delete job.type;
  renderSheet(); changed();
});
$<HTMLInputElement>("jobname").addEventListener("input", (e) => { job.name = (e.target as HTMLInputElement).value || "Untitled"; changed(); });

// ---------------------------------------------------------------- nesting

let run: { stop(): void; watch(on: boolean): void } | null = null;
let data: ExportData | null = null;
let best: (Best & { efficiency?: number; shared?: { saved: number; total: number } }) | null = null;
let started = 0, tries = 0, ended = "", timer = 0;
let latest: Frame | null = null, drawQueued = false;

/** What a layout was made for: the job's export, and whether each material had its own sheets. */
const resultKey = () => exportKey(toExport(job, parts)) + (nestGroups(job, parts).length ? " by material" : "");
const exportKey = (e: ExportData) => { const t = JSON.stringify(e); let h = 0x811c9dc5; for (let i = 0; i < t.length; i++) { h ^= t.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; } return `${t.length}:${h.toString(16)}`; };

function createWorker() {
  // (the page's version, when the build gave it one: the worker built with this script, not a cached older one)
  return new Worker(new URL(`./worker.js${new URL(import.meta.url).search}`, import.meta.url), { type: "module" });
}

function stopRun() {
  run?.stop();
  run = null;
  clearInterval(timer);
}

/** A length cut: mm under a metre, else m. */
// (the cutting saved: "auto" as before, mm or from 1 m in m; else in the unit chosen for it)
const showLength = (mm: number) => unitSetting("cutting", unitStore()) !== "auto" ? sayLength(mm, unitOf("cutting")) :
  mm < 1000 ? `${Math.round(mm)} mm` : `${(mm / 1000).toFixed(mm < 10000 ? 2 : 1)} m`;

function showState() {
  if (!data) return;
  const seconds = Math.floor((performance.now() - started) / 1000);
  const total = data.parts.reduce((n, p) => n + p.copies, 0);
  let head: string;
  if (!best) head = ended ? "No layout found" : "Nesting...";
  else {
    const placed = best.layout.placements.length;
    head = `${placed === total ? "All" : `${placed} of`} ${plural(total, "copy", "copies")} on ${plural(best.sheets, "sheet")}`;
  }
  const groups = best ? new Set(sheetNames).size : 0;
  $("nesthead").textContent = head + (groups > 1 ? `, ${plural(groups, "group")} apart` : "");
  const use = best?.efficiency !== undefined ? `${Math.round(best.efficiency * 100)}% packed. ` : "";
  // (common-line cutting: how much less there is to cut)
  const cl = best?.shared;
  const shared = cl && cl.total > 0 && cl.saved > 0 ? `Shared cuts: ${Math.round((100 * cl.saved) / cl.total)}% less cutting (${showLength(cl.saved)}). ` : "";
  $("neststate").textContent = use + shared + (started ? `${plural(tries, "try", "tries")} in ${seconds} s.\n` : "\n") + (ended || "Press Stop when it is good enough.");
  $("nestbar").classList.toggle("finished", !!ended);
  $("neststop").hidden = !run;
}

/** Each sheet's group (material, thickness) when the job was nested by group; empty otherwise. */
let sheetNames: string[] = [];

/** The groups' runs of sheets, in order. */
function sheetGroups(): { label: string; from: number; to: number }[] {
  const out: { label: string; from: number; to: number }[] = [];
  sheetNames.forEach((label, i) => {
    const last = out[out.length - 1];
    if (last && last.label === label && last.to === i - 1) last.to = i;
    else out.push({ label, from: i, to: i });
  });
  return out.length > 1 ? out : [];
}

// Keep titles in screen pixels and crop the reserved title space out of the SVG.
function drawSheets(id: string, markup: string, first = 0) {
  const view = $(id);
  view.innerHTML = markup;
  view.querySelectorAll("svg").forEach((drawing, i) => {
    drawing.querySelector(".sheetname")?.remove();
    const sheet = drawing.querySelector<SVGRectElement>("rect.sheet")!;
    const [x, y, width, height] = [sheet.x, sheet.y, sheet.width, sheet.height].map((v) => v.baseVal.value);
    const pad = Math.max(width, height) * 0.008;
    drawing.setAttribute("viewBox", [x-pad, y-pad, width+2*pad, height+2*pad].join(" "));
    const title = "Sheet " + (first + i + 1) + (id === "nestview" && sheetNames[first + i] ? ` · ${sheetNames[first + i]}` : "");
    drawing.setAttribute("aria-label", title);
    drawing.before(el("figcaption", {}, title));
  });
}
const cutSheet = $<HTMLSelectElement>("cutsheet");
const which = $<HTMLSelectElement>("which");
function selectSheet() {
  $("nestview").querySelectorAll("svg").forEach((svg, i) => {
    // "" all; "3" one sheet; "2-4" a group's sheets
    const [x, y] = which.value.split("-");
    const a = which.value ? +x : 0, b = which.value ? +(y ?? x) : Infinity;
    const hide = i < a || i > b;
    svg.toggleAttribute("hidden", hide);
    svg.previousElementSibling?.toggleAttribute("hidden", hide);
  });
}
which.addEventListener("change", selectSheet);

function showBest() {
  if (!data || !best) return;
  const check = checkLayout(data, best.layout);
  best.efficiency = lastSheetUse(data, check.placed)?.efficiency;
  const common = data.settings.commonLine ? commonLines(data, best.layout, check.placed) : undefined;
  best.shared = common && { saved: common.saved, total: common.total };
  drawSheets("nestview", svg(data, check.placed, best.sheets, 0, { lying: true, common: common?.sheets }));
  const shown = which.value;
  const range = (a: number, b: number) => (a === b ? `sheet ${a + 1}` : `sheets ${a + 1}–${b + 1}`);
  which.replaceChildren(el("option", { value: "", textContent: "All sheets" }),
    ...sheetGroups().map((g) => el("option", { value: `${g.from}-${g.to}`, textContent: `${g.label} (${range(g.from, g.to)})` })),
    ...Array.from({ length: best.sheets }, (_, i) => el("option", { value: String(i), textContent: "Sheet " + (i + 1) + (sheetNames[i] ? ` · ${sheetNames[i]}` : "") })));
  which.value = [...which.options].some((o) => o.value === shown) ? shown : "";
  $("sheets").hidden = best.sheets < 2;
  selectSheet();
  const list = $("nestmissing");
  const tooBig = new Set(best.tooBig || []);
  if ([...tooBig].sort().join("\n") !== [...nestTooBig].sort().join("\n")) { nestTooBig = tooBig; renderParts(); }
  list.replaceChildren(...check.missing.map((m) => el("li", {
    textContent: `${plural(m.count, "copy", "copies")} of "${m.id}" ${tooBig.has(m.id) ? "fit on the sheet at no allowed angle." : "did not fit."}`,
  })), ...check.problems.map((p) => el("li", { textContent: p })));
  list.hidden = !list.children.length;
  for (const id of ["nestdxf", "nestlayout"]) $<HTMLButtonElement>(id).disabled = !!check.problems.length;
  $("nest3mf").hidden = typeof printJob() === "string";
  $("neststep").hidden = $("neststockl").hidden = typeof stepJob() === "string";
  $("nestcutl").hidden = !((job.kerf ?? 0) > 0);
  $("nestonshape").hidden = !onshapeExport();
  $<HTMLButtonElement>("neststep").disabled = !!check.problems.length;
  $<HTMLButtonElement>("nest3mf").disabled = !!check.problems.length;
  const selected = cutSheet.value;
  cutSheet.replaceChildren(el("option", { value: "last", textContent: "Last sheet" }),
    ...Array.from({ length: best.sheets }, (_, i) => el("option", { value: String(i), textContent: `Sheet ${i + 1}${sheetNames[i] ? ` · ${sheetNames[i]}` : ""}` })));
  if (selected !== "" && +selected < best.sheets) cutSheet.value = selected;
  $<HTMLButtonElement>("cutsave").disabled = !!check.problems.length;
}

function showResultState() {
  if (run || !job.result) return;
  const stale = !data || resultKey() !== job.result.madeFor;
  $("nestsaid").textContent = stale ? "The job has changed since this layout was made: nest again." : "";
}

function startRun() {
  stopRun();
  $("nestproblem").hidden = true;
  const e = toExport(job, parts);
  const groups = nestGroups(job, parts);
  // parts that surely fit on no sheet are left out of the nest (nest-pack filled their holes, and lost what it put in
  // them: fits.ts) and
  // listed as too big; a job of only those is nested as it is, for nest-pack to say nothing fits
  const setAside: string[] = [];
  const exports = (groups.length ? groups.map((g) => groupExport(job, g, groups)) : [e]).map((x) => {
    const w = withoutTooBig(x);
    if (!w.e.parts.length) return x;
    setAside.push(...w.tooBig);
    return w.e;
  });
  let error = e.parts.length ? undefined : "There are no parts to nest: add some files.";
  const datas: ExportData[] = [];
  exports.forEach((x, k) => {
    if (error) return;
    const p = parseExport(x);
    if (p.error || !p.data) error = groups.length ? `${groups[k].material?.name || "Parts with no material"}: ${p.error}` : p.error;
    else datas.push(p.data);
  });
  if (!error && !canWatch() && e.settings.maxSheets) error = "A limit on the sheets needs WebAssembly, which is off in this browser.";
  // (what the layout is checked against: every part, those set aside too, so they are listed as left out)
  const whole = groups.length && !error ? parseExport(joinedExport(job, parts)) : setAside.length && !error ? parseExport(e) : { data: datas[0], error: undefined };
  if (error || whole.error || !whole.data) {
    $("nestproblem").textContent = error ?? whole.error ?? "";
    $("nestproblem").hidden = false;
    return;
  }
  data = whole.data;
  count("nest");
  best = null; tries = 0; ended = ""; started = performance.now(); latest = null;
  cutSheet.replaceChildren();
  $("sheets").hidden = true;
  $<HTMLButtonElement>("cutsave").disabled = true;
  drawSheets("nestview", svg(data, [], 1, 0, { lying: true }));
  $("nestmissing").hidden = true;
  $("nestsaid").textContent = "";
  $("cutsaid").textContent = "";
  for (const id of ["nestdxf", "nestlayout", "nest3mf", "neststep"]) $<HTMLButtonElement>(id).disabled = true;
  showCard(true);
  const can = canWatch();
  $("nestliveview").innerHTML = "";
  $("nestlivestate").textContent = can ? (groups.length ? `Starting (watching ${groups[0].material?.name || "the first material"})...` : "Starting...") : "Watching needs WebAssembly, which is off in this browser.";
  showState();
  timer = window.setInterval(showState, 200);
  const madeFor = resultKey();
  // several materials: their nests run side by side, the cores shared out (at least 2 workers each)
  const cores = navigator.hardwareConcurrency || 4;
  const workers = groups.length ? Math.max(2, Math.floor(Math.min(16, cores - 1) / groups.length)) : undefined;
  const bests: (Best | null)[] = datas.map(() => null), triesOf = datas.map(() => 0);
  sheetNames = [];
  const onBest = (k: number, b: Best) => {
    bests[k] = b; triesOf[k] = b.tries; tries = triesOf.reduce((a, t) => a + t, 0);
    if (groups.length) {
      const j = joinLayouts(groups, bests, data!.settings as Layout["settings"]);
      sheetNames = j.names;
      // (the library sheets' zones on each group's first sheets, wherever they now are)
      if (stocksOf(job).length) data = parseExport(joinedExport(job, parts, j.names)).data ?? data;
      best = { layout: j.layout, sheets: j.sheets, tries, tooBig: [...setAside, ...bests.flatMap((x) => x?.tooBig ?? [])] };
    } else best = { ...b, tooBig: [...setAside, ...b.tooBig] };
    showBest(); showState();
    job.result = { layout: best.layout, sheets: best.sheets, efficiency: best.efficiency, madeFor, at: Date.now(), ...(sheetNames.length ? { names: sheetNames } : {}) };
    clearTimeout(saveTimer); saveTimer = window.setTimeout(save, 1000);
  };
  const handles = datas.map((d, k) => startNesting(d, {
    createWorker,
    ...(workers ? { workers } : {}),
    onBest: (b) => onBest(k, b),
    onProgress: (p) => { triesOf[k] = p.tries; tries = triesOf.reduce((a, t) => a + t, 0); },
    ...(can && k === 0 ? { onFrame, watching: $<HTMLDetailsElement>("nestlive").open } : {}),
  }));
  const mine = run = { stop: () => handles.forEach((h) => h.stop()), watch: (on: boolean) => handles[0].watch(on) };
  Promise.all(handles.map((h) => h.done)).then((results) => {
    if (run !== mine || results.some((r) => r.stopped)) return;
    const none = results.map((r, k) => (r.none ? groups[k]?.material?.name ?? "" : null)).filter((x) => x !== null);
    ended = none.length === results.length ? "No part fits on the sheet." : none.length ? `No part of ${none.join(", ")} fits on the sheet.` : "No better layout in the last minute, so it stopped.";
    run = null; clearInterval(timer); showState();
  }, (err: Error) => {
    if (run !== mine) return;
    handles.forEach((h) => h.stop());
    ended = `The browser could not run the nesting: ${err.message}`;
    run = null; clearInterval(timer); showState();
  });
}

function onFrame(frame: Frame) {
  if (!$<HTMLDetailsElement>("nestlive").open) return;
  latest = frame;
  if (drawQueued) return;
  drawQueued = true;
  requestAnimationFrame(() => {
    drawQueued = false;
    if (!latest || !data) return;
    drawSheets("nestliveview", frameSvg(data, latest, { lying: true }), latest.window ?? latest.sheet);
    $("nestlivestate").textContent = `Try ${latest.pass + 1} · sheet ${latest.sheet + 1} · ${latest.stage}`;
  });
}
$("nestlive").addEventListener("toggle", () => run?.watch($<HTMLDetailsElement>("nestlive").open));
$("nestgo").addEventListener("click", startRun);
$("neststop").addEventListener("click", () => { stopRun(); ended = "Stopped."; showState(); });

// Anonymous usage counts for spunwave's own Umami (stats.spunwave.com/s.js, on nest.spunwave.com and
// beta.nest.spunwave.com only, and not when the browser asks for Do Not Track): an event name such as "nest" or
// "export-dxf", never a file name or anything in the job. Does nothing when the script isn't there, and this fork's
// index.html doesn't load it: its GitHub Pages site counts nothing.
function count(event: string) {
  try { (window as { umami?: { track?: (name: string) => void } }).umami?.track?.(event); } catch { /* counting never gets in the way */ }
}
function extOf(f: { name: string }) { return /\.([a-z0-9]{1,5})$/i.exec(f.name)?.[1].toLowerCase() ?? "other"; }
function download(name: string, text: string, type: string) { downloadBytes(name, text, type); }
function downloadBytes(name: string, data: string | Uint8Array, type: string) {
  count(`export-${extOf({ name })}`);
  const a = el("a", { href: URL.createObjectURL(new Blob([data as BlobPart], { type })), download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}
const fileBase = () => (job.name || "job").replace(/[\\/:*?"<>|]+/g, " ").trim() || "job";
// How the DXF and the STEP come: one file for the job, one per group, or one per sheet (this browser remembers it)
const FILES_KEY = "nest-bench files";
const filesSelect = $<HTMLSelectElement>("nestfiles");
filesSelect.value = ["job", "group", "sheet"].includes(localStorage.getItem(FILES_KEY) ?? "") ? localStorage.getItem(FILES_KEY)! : "job";
filesSelect.addEventListener("change", () => localStorage.setItem(FILES_KEY, filesSelect.value));
const fileSplit = () => filesSelect.value as FileSplit;

/** Files out: one downloaded as it is, several in a zip. */
function downloadFiles(files: { name: string; bytes: Uint8Array | string }[], type: string, zipName: string) {
  if (files.length === 1) { downloadBytes(files[0].name, files[0].bytes, type); return; }
  const z: Record<string, Uint8Array> = {};
  for (const f of files) z[f.name] = typeof f.bytes === "string" ? strToU8(f.bytes) : f.bytes;
  downloadBytes(zipName, zipSync(z), "application/zip");
}

$("nestdxf").addEventListener("click", () => {
  if (!data || !best) return;
  try {
    const paths = cutPaths();
    const files = dxfFiles(fileSplit(), job, parts, data, best.layout, best.sheets, sheetNames, paths)
      .map((f) => ({ name: `${splitName(fileBase(), f.label)} ${plural(f.sheets, "sheet")}.dxf`, bytes: f.text }));
    downloadFiles(files, "application/dxf", `${fileBase()} ${plural(files.length, "DXF", "DXFs")}.zip`);
    const what = paths ? `the cut paths of a ${sayLength(job.kerf!, unitOf("skerf"))} kerf` : "the parts' lines";
    const common = data.settings.commonLine ? ", shared cuts on COMMON" : "";
    $("nestsaid").textContent = `${files.length > 1 ? `${files.length} DXFs saved (a zip)` : "DXF saved"}, in mm, ${what}: outlines on CUT-OUTSIDE, holes on CUT-INSIDE (cut those first)${common}, the sheets' edges on SHEET.`;
  } catch (e) { $("nestsaid").textContent = (e as Error).message; }
});
/**
 * The nested job as a STEP assembly, when a part comes from a STEP: each sheet its stock and its parts placed as the
 * layout says (a STEP's plate as its own solid, a drawn part stood up to the plates' thickness), else why not.
 */
/** Whether the DXF has the kerf's cut paths (kept in this browser; only with a kerf). */
const CUT_KEY = "nest-bench dxf cut paths";
const cutPaths = () => (job.kerf ?? 0) > 0 && $<HTMLInputElement>("nestcut").checked;
$<HTMLInputElement>("nestcut").checked = localStorage.getItem(CUT_KEY) !== "no";
$<HTMLInputElement>("nestcut").addEventListener("change", () => localStorage.setItem(CUT_KEY, $<HTMLInputElement>("nestcut").checked ? "yes" : "no"));
/** Whether the STEP has each sheet's stock (kept in this browser). */
const STOCK_KEY = "nest-bench step stock";
const withStock = () => $<HTMLInputElement>("neststock").checked;
$<HTMLInputElement>("neststock").checked = localStorage.getItem(STOCK_KEY) !== "no";
$<HTMLInputElement>("neststock").addEventListener("change", () => localStorage.setItem(STOCK_KEY, withStock() ? "yes" : "no"));

function stepJob(): StepWrite | string {
  if (!data || !best) return "Nothing nested yet.";
  const used = parts.filter((p) => !p.edit.removed && p.part.copies > 0);
  if (!used.some((p) => p.members?.[0]?.step)) return "A STEP can be written when a part comes from a STEP file.";
  const ts = used.map((p) => p.part.t).filter((t): t is number => t !== undefined);
  const t = ts.length ? Math.max(...ts) : 0;
  const flat = ts.every((x) => Math.abs(x - ts[0]) <= 0.01);
  const files: Uint8Array[] = [], fileOf = new Map<Source, number>();
  const products: StepWrite["products"] = [];
  const productOf = new Map<string, number>();
  const product = (key: string, make: () => StepWrite["products"][number]) => {
    let i = productOf.get(key);
    if (i === undefined) { i = products.length; products.push(make()); productOf.set(key, i); }
    return i;
  };
  const byId = new Map(used.map((p) => [p.part.id, p]));
  const w = data.settings.sheet.width, h = data.settings.sheet.height;
  const sheets: StepWrite["sheets"] = Array.from({ length: best.sheets }, (_, i) => ({
    name: `Sheet ${i + 1}${sheetNames[i] ? ` · ${sheetNames[i]}` : ""}`, w, h, t: 0,
    at: [1, 0, 0, i * (w + 100), 0, 1, 0, 0, 0, 0, 1, 0], placed: [],
  }));
  for (const pl of best.layout.placements) {
    const p = byId.get(pl.id);
    if (!p) continue;
    const pt = p.part.t ?? (flat ? t : undefined);
    if (pt === undefined) return `"${p.part.id}" has no thickness to stand it up to (the STEP's plates differ).`;
    const member = p.members?.[(pl.copy ?? 0) % p.members.length];
    let i: number;
    if (member?.step) {
      const src = p.source;
      if (!fileOf.has(src)) { fileOf.set(src, files.length); files.push(fromBase64(src.text)); }
      const f = fileOf.get(src)!, st = member.step;
      i = product(`${src.id}:${st.body}`, () => ({ name: p.part.id, file: f, body: st.body, flat: st.flat }));
    } else {
      const colour = p.material?.colour ?? p.colour;
      i = product(`drawn:${p.part.id}`, () => ({ name: p.part.id, outline: p.part.outline, holes: p.part.holes ?? [], t: pt, ...(colour ? { colour } : {}) }));
    }
    const m = placeMatrix(pl, p.part.w, pt);
    const sheet = sheets[pl.sheet ?? 0];
    if (!sheet) continue;
    sheet.placed.push({ product: i, name: `${p.part.id} ${(pl.copy ?? 0) + 1}`, m });
    // each sheet's stock as thick as its parts (a job split by thickness has sheets of several); none when left out
    if (withStock()) sheet.t = Math.max(sheet.t, pt);
  }
  return { name: job.name || "nested", products, files, sheets };
}
$("neststep").addEventListener("click", async () => {
  const sj = stepJob();
  if (typeof sj === "string") { $("nestsaid").textContent = sj; return; }
  const button = $<HTMLButtonElement>("neststep");
  button.disabled = true;
  $("nestsaid").textContent = "Writing the STEP…";
  try {
    const sets = sheetSets(fileSplit(), sj.sheets.length, sheetNames);
    const files: { name: string; bytes: Uint8Array }[] = [];
    for (const set of sets) {
      if (sets.length > 1) $("nestsaid").textContent = `Writing the STEPs… ${files.length + 1} of ${sets.length}`;
      const one = sets.length === 1 ? sj : { ...subStep(sj, set.sheets), name: `${sj.name} - ${set.label}` };
      files.push({ name: `${splitName(fileBase(), set.label)} nested.step`, bytes: await writeStep(one) });
    }
    downloadFiles(files, "model/step", `${fileBase()} ${plural(files.length, "STEP", "STEPs")}.zip`);
    $("nestsaid").textContent = `${files.length > 1 ? `${files.length} STEPs saved (a zip)` : "STEP saved"}: ${plural(sj.sheets.length, "sheet")}, each an assembly of ${withStock() ? "its stock and " : ""}its parts, in mm.`;
  } catch (e) { $("nestsaid").textContent = `The STEP couldn't be written: ${(e as Error).message}`; } finally { button.disabled = false; }
});
/** The job's parts as one 3MF's bodies, when they all are (a 3MF's prints can go back into it), else why not. */
function printJob(): { source: Source; parts: PrintPart[] } | string {
  const used = parts.filter((p) => !p.edit.removed);
  const sources = [...new Set(used.map((p) => p.source))];
  if (sources.length !== 1 || sources[0].kind !== "3mf" || used.some((p) => !p.members)) return "A 3MF can be written when every part comes from one 3MF file.";
  const source = sources[0];
  const bodies = drawingOf(source).drawing?.bodies ?? [];
  const byName = new Map(bodies.map((b) => [b.name, b]));
  return {
    source,
    parts: used.map((p) => ({
      id: p.part.id,
      bodies: p.members!.map((m) => { const b = byName.get(m.layers[0])!; return { item: b.item!, object: b.object!, plate: b.plate, move: m.move! }; }),
    })),
  };
}
$("nest3mf").addEventListener("click", () => {
  if (!best) return;
  const pj = printJob();
  if (typeof pj === "string") { $("nestsaid").textContent = pj; return; }
  try {
    const bytes = fromBase64(pj.source.text);
    const bed = bedOf(bytes)?.bed ?? { x: 0, y: 0, width: job.sheet.width, height: job.sheet.height };
    importOf(pj.source);
    const mmPerUnit = pj.source.options!.mmPerUnit;
    const w = write3mf(bytes, mmPerUnit, pj.parts, best.layout.placements, bed, sheetNames);
    downloadBytes(`${fileBase()} nested.3mf`, w.bytes, "model/3mf");
    $("nestsaid").textContent = `3MF saved: ${plural(best.sheets, "plate")} nested` + (w.plates > best.sheets ? `, then ${plural(w.plates - best.sheets, "plate")} of what wasn't in the job or didn't fit` : "") +
      (w.clones ? `; ${plural(w.clones, "copy", "copies")} added` : "") + ". Open it in Bambu Studio or OrcaSlicer and slice.";
  } catch (e) { $("nestsaid").textContent = (e as Error).message; }
});
// A job nested by group is one nest-pack job per group: its JSON downloads are a zip of one file per group, each as
// nest-pack takes it (and nest-bench opens the job files back into one job, grouped again by their parts' material).
function perGroup(what: (g: ReturnType<typeof nestGroups>[number], k: number, groups: ReturnType<typeof nestGroups>) => unknown, suffix: string) {
  const groups = nestGroups(job, parts);
  const files: Record<string, Uint8Array> = {};
  groups.forEach((g, k) => { files[`${fileBase()} - ${fileLabel(g.label)}${suffix}.json`] = strToU8(JSON.stringify(what(g, k, groups))); });
  downloadBytes(`${fileBase()}${suffix}.zip`, zipSync(files), "application/zip");
}
/** What nest-pack doesn't read but nest-bench does: the job's name and type (and, split by group, which group). */
const jobInfo = (group?: string) => ({ job: { name: job.name, type: typeOf(job).name, ...(group ? { group } : {}) } });
$("nestjson").addEventListener("click", () => {
  if (nestGroups(job, parts).length) perGroup((g, _k, groups) => ({ ...jobInfo(g.label), ...groupExport(job, g, groups) }), "");
  else download(`${fileBase()}.json`, JSON.stringify({ ...jobInfo(), ...toExport(job, parts) }), "application/json");
});
$("nestlayout").addEventListener("click", () => {
  if (!best) return;
  const groups = nestGroups(job, parts);
  if (groups.length && sheetNames.length) {
    const layouts = splitLayout(job, groups, best.layout, sheetNames);
    perGroup((_, k) => layouts[k], " layout");
  } else download(`${fileBase()} layout.json`, JSON.stringify(best.layout), "application/json");
});

/** A saved job's last layout, shown as it was (when the job is still the same). */
function showSaved() {
  stopRun();
  data = null; best = null; ended = ""; sheetNames = [];
  showCard(false);
  $("cutsaid").textContent = "";
  $("nestonshape").hidden = true;
  if (!job.result) return;
  if (resultKey() !== job.result.madeFor) return;
  const parsed = parseExport(nestGroups(job, parts).length ? joinedExport(job, parts, job.result.names ?? []) : toExport(job, parts));
  if (!parsed.data) return;
  data = parsed.data;
  best = { layout: job.result.layout, sheets: job.result.sheets, tries: 0, tooBig: [] };
  sheetNames = job.result.names ?? [];
  started = 0; ended = `Saved ${new Date(job.result.at).toLocaleString()}.`;
  showCard(true);
  showBest(); showState();
}

// ---------------------------------------------------------------- the sheet library

/** A sheet with its no-go zones, small. */
function sheetSvg(width: number, height: number, zones: StockSheet["keepOut"]): string {
  const d = zones.map((z) => piecesPathOf(z.outline) + (z.holes || []).map(piecesPathOf).join("")).join("");
  // a sheet taller than wide lies down, a quarter turn clockwise (its bottom edge on the left), as the layout draws it:
  // (x, y) goes to (y, width - x)
  const tall = height > width;
  const [w, h] = tall ? [height, width] : [width, height];
  return `<svg class="stocksheet" viewBox="-2 ${-h - 2} ${w + 4} ${h + 4}" role="img" aria-label="The sheet, its used part grey">` +
    `<defs><clipPath id="c${width}x${height}"><rect x="0" y="${-height}" width="${width}" height="${height}"/></clipPath></defs>` +
    `<g${tall ? ` transform="matrix(0 1 -1 0 0 ${-width})"` : ""}>` +
    `<rect class="sheet" x="0" y="${-height}" width="${width}" height="${height}"/>` +
    `<path class="zone" fill-rule="evenodd" clip-path="url(#c${width}x${height})" d="${d}"/></g></svg>`;
}
const piecesPathOf = (loop: StockSheet["keepOut"][number]["outline"]) => piecesPath(loopPieces(loop));

/** Saves the sheet chosen as cut: its parts' rough used area, with what it had used before when it came from the library. */
$("cutsave").addEventListener("click", async () => {
  if (!data || !best) return;
  const sheet = cutSheet.value === "last" ? best.sheets - 1 : Number(cutSheet.value);
  const check = checkLayout(data, best.layout);
  const loops = check.placed.filter((p) => p.sheet === sheet).map((p) => p.outline);
  // the library sheet the job started on is sheet 1, when a group (or the whole job) is of its kind
  const groups = nestGroups(job, parts);
  // the library sheet this sheet was cut from, if any: saving updates it
  const stock = stockOn(job, parts, sheet, sheetNames);
  const before = stock ? stock.keepOut : [];
  const u = usedArea(data.settings.sheet, loops, before);
  if (!u) { $("cutsaid").textContent = "Nothing is on that sheet."; return; }
  const old = stock ? (await listSheets()).find((s) => s.id === stock.id) : undefined;
  // what the sheet is: its group's material and thickness (or the parts on it, all one kind)
  const onIt = new Set(check.placed.filter((p) => p.sheet === sheet).map((p) => p.id));
  const group = groups.find((g) => g.label === sheetNames[sheet]);
  const kind = old && stockKey(old) ? { material: old.material, t: old.t } : sheetKind(group ? group.parts : parts.filter((p) => onIt.has(p.part.id)));
  const s: StockSheet = {
    id: old?.id ?? uuid(),
    name: old?.name ?? leftoverName(kind, (await listSheets()).map((x) => x.name)),
    width: data.settings.sheet.width, height: data.settings.sheet.height, margin: data.settings.sheet.margin,
    keepOut: [u.zone], used: u.used, jobs: [...(old?.jobs ?? []), job.name], updated: Date.now(),
    ...(kind.material !== undefined ? { material: kind.material } : {}), ...(kind.t !== undefined ? { t: kind.t } : {}),
  };
  await saveSheet(s);
  if (u.used > 0.97) $("cutsaid").textContent = `Saved, but ${Math.round(u.used * 100)}% of it is used.`;
  else $("cutsaid").textContent = `${old ? "Updated" : "Saved"} "${s.name}": ${Math.round((1 - u.used) * 100)}% of it left.`;
  renderLibrary();
});

/** A new library sheet's name: what it is ("Leftover Aluminium, 6.35 mm"), numbered on when the library has one. */
function leftoverName(kind: { material?: string; t?: number }, taken: string[]): string {
  const base = `Leftover ${kindLabel(kind) || "sheet"}`;
  let name = base;
  for (let k = 2; taken.includes(name); k++) name = `${base} (${k})`;
  return name;
}

async function renderLibrary() {
  let sheets: StockSheet[] = [];
  try { sheets = await listSheets(); } catch { /* (no IndexedDB) */ }
  librarySheets = sheets;
  // a library sheet fits this job when it is the job's sheet size and, when it says, of a material and thickness the
  // job has parts of: the others are greyed out, after the ones that fit
  const kinds = partGroups(parts.filter((p) => p.part.copies > 0));
  const sized = (s: StockSheet) => Math.abs(s.width - job.sheet.width) < 0.5 && Math.abs(s.height - job.sheet.height) < 0.5;
  const ofKind = (s: StockSheet) => !stockKey(s) || !kinds.length || kinds.some((g) => stockFits(s, g));
  const fits = (s: StockSheet) => sized(s) && ofKind(s);
  sheets = [...sheets.filter(fits), ...sheets.filter((s) => !fits(s))];
  const fitting = sheets.filter(fits).length;
  $("librarycount").textContent = sheets.length ? `(${fitting === sheets.length ? sheets.length : `${fitting} of ${sheets.length} for this job`})` : "(empty)";
  $("libitems").replaceChildren(...sheets.map((s) => {
    const pic = el("div");
    pic.innerHTML = sheetSvg(s.width, s.height, s.keepOut);
    const name = el("input", { type: "text", value: s.name, spellcheck: false });
    name.addEventListener("change", async () => { s.name = name.value || s.name; await saveSheet(s); const mine = stocksOf(job).find((x) => x.id === s.id); if (mine) { mine.name = s.name; showStock(); } });
    // several can be chosen: each goes to the parts of its kind (two of one kind: their sheets 1 and 2)
    const chosen = stocksOf(job).some((x) => x.id === s.id);
    const use = el("button", { type: "button", className: chosen ? "linkish" : "button", textContent: chosen ? "Don't use it" : "Use it in this job", disabled: !chosen && !fits(s),
      title: !sized(s) ? `Not this job's sheet size (${sheetSize(job.sheet.width, job.sheet.height)})` : !ofKind(s) ? `This job has no parts of ${kindLabel(s)}` : "" });
    use.addEventListener("click", () => {
      const list = stocksOf(job).filter((x) => x.id !== s.id);
      if (!chosen) {
        list.push({ id: s.id, name: s.name, keepOut: s.keepOut, ...(s.material !== undefined ? { material: s.material } : {}), ...(s.t !== undefined ? { t: s.t } : {}) });
        job.sheet = { width: s.width, height: s.height, margin: s.margin };
      }
      delete job.stock;
      if (list.length) job.stocks = list; else delete job.stocks;
      renderSheet();
      changed();
      renderLibrary();
    });
    const del = el("button", { type: "button", className: "linkish small", textContent: "Delete" });
    del.addEventListener("click", async () => {
      if (!confirm(`Delete "${s.name}" from the sheet library?`)) return;
      await deleteSheet(s.id);
      renderLibrary();
    });
    return el("div", { className: `libitem${chosen ? " current" : ""}${fits(s) || chosen ? "" : " unfit"}` }, pic, name,
      el("p", { className: "small", textContent: `${stockKey(s) ? `${kindLabel(s)} · ` : ""}${sheetSize(s.width, s.height)} · ${Math.round((1 - s.used) * 100)}% left · cut for ${s.jobs.join(", ")}` }),
      el("div", { className: "row" }, use, del));
  }));
  showStock();
}

// ---------------------------------------------------------------- workholding: zones on every sheet, kept for good

let holdingList: Holding[] = [];

/** The workholding library, and which of it this job uses (a new job: its type's). */
async function renderHoldings() {
  try { holdingList = await listHoldings(); } catch { /* (no IndexedDB) */ }
  const types = loadTypes(), t = typeOf(job, types);
  $("holdlib").hidden = t.prints;
  if (job.holdings === undefined) {
    job.holdings = holdingList.filter((h) => t.holdings?.includes(h.id)).map(jobHolding);
    // (an empty new job isn't saved for it: only drawn)
    if (job.holdings.length) { if (job.sources.length) changed(); else renderParts(); }
  }
  $("holdcount").textContent = holdingList.length ? `(${holdingList.length})` : "";
  const using = job.holdings ?? [];
  $("holdnote").hidden = t.prints || !using.length;
  $("holdnote").textContent = using.length
    ? `Workholding on every sheet: ${using.map((h) => `"${h.name}" (${plural(h.zones.length, "zone")})`).join(", ")}.` : "";
  $("holditems").replaceChildren(...holdingList.map((h) => holdingCard(h, t, types)));
}

/** An entry changed: saved, and the job's copy of it too. */
async function holdingChanged(h: Holding) {
  h.updated = Date.now();
  await saveHolding(h);
  const k = (job.holdings ?? []).findIndex((x) => x.id === h.id);
  if (k >= 0) { job.holdings![k] = jobHolding(h); changed(); }
  renderHoldings();
}

function holdingCard(h: Holding, t: JobType, types: JobType[]): HTMLElement {
  const used = (job.holdings ?? []).some((x) => x.id === h.id);
  const pic = el("div");
  pic.innerHTML = sheetSvg(job.sheet.width, job.sheet.height, h.items.map((i) => i.zone));
  const name = el("input", { type: "text", value: h.name, className: "name" });
  name.setAttribute("aria-label", "Workholding name");
  name.addEventListener("change", () => { h.name = name.value.trim() || h.name; holdingChanged(h); });
  const use = el("button", { type: "button", className: `holduse ${used ? "linkish" : "button"}`, textContent: used ? "Don't use it" : "Use it in this job" });
  use.addEventListener("click", () => {
    const rest = (job.holdings ?? []).filter((x) => x.id !== h.id);
    job.holdings = used ? rest : [...rest, jobHolding(h)];
    changed();
    renderHoldings();
  });
  const always = el("input", { type: "checkbox", checked: !!t.holdings?.includes(h.id) });
  always.addEventListener("change", () => {
    const mine = (t.holdings ?? []).filter((id) => id !== h.id);
    t.holdings = always.checked ? [...mine, h.id] : mine;
    saveTypes(types.map((x) => (x.id === t.id ? t : x)));
  });
  const del = el("button", { type: "button", className: "linkish small", textContent: "Delete" });
  del.addEventListener("click", async () => {
    if (!confirm(`Delete "${h.name}" from the workholding library?`)) return;
    await deleteHolding(h.id);
    if (used) { job.holdings = (job.holdings ?? []).filter((x) => x.id !== h.id); changed(); }
    renderHoldings();
  });
  // its zones, each to take out, and one more typed in
  const list = el("ul", { className: "holdzones small" }, ...h.items.map((item, k) => {
    const out = el("button", { type: "button", className: "linkish small", textContent: "Take out", title: `Take out ${item.label}` });
    out.addEventListener("click", () => { h.items.splice(k, 1); holdingChanged(h); });
    const zu = unitOf("holding");
    return el("li", {}, el("span", { textContent: itemLabel(item.label, (v) => sayNumber(v, zu), zu.name) }), out);
  }));
  const kind = el("select", {}, el("option", { value: "rect", textContent: "Rectangle" }), el("option", { value: "circle", textContent: "Circle" }));
  const field = (label: string) => { const i = el("input", { type: "text", spellcheck: false, autocomplete: "off", className: "holdnum" }); i.setAttribute("aria-label", label); return [i, el("label", {}, `${label} `, i)] as const; };
  const [x, xl] = field("x"), [y, yl] = field("y"), [w, wl] = field("w"), [hh, hl] = field("h"), [d, dl] = field("⌀");
  dl.hidden = true;
  kind.addEventListener("change", () => { const c = kind.value === "circle"; wl.hidden = hl.hidden = c; dl.hidden = !c; });
  // (the zone's numbers in one unit, chosen here for every holding's form: a number alone is in it, "2 in" in inches)
  const unit = el("select", { className: "unit" }) as HTMLSelectElement;
  unit.setAttribute("aria-label", "Zone units");
  unitMenu(unit, "holding", () => renderHoldings());
  const add = el("button", { type: "button", className: "linkish", textContent: "Add" });
  add.addEventListener("click", () => {
    const v = (i: HTMLInputElement) => parseLength(i.value, unitOf("holding")) ?? NaN;
    let item: HoldItem | null = null;
    if (kind.value === "circle" && v(d) > 0 && Number.isFinite(v(x)) && Number.isFinite(v(y))) item = circleItem(v(x), v(y), v(d));
    if (kind.value === "rect" && v(w) > 0 && v(hh) > 0 && Number.isFinite(v(x)) && Number.isFinite(v(y))) item = rectItem(v(x), v(y), v(w), v(hh));
    if (!item) { $("holdsaid").textContent = `A zone needs x, y and a size over 0 (${unitOf("holding").name}, from the sheet's lower left corner).`; return; }
    $("holdsaid").textContent = "";
    h.items.push(item);
    holdingChanged(h);
  });
  const zones = el("details", {}, el("summary", { className: "small", textContent: `${plural(h.items.length, "zone")}${h.from ? ` · from ${h.from}` : ""}` }), list,
    el("div", { className: "holdform small" }, kind, xl, yl, wl, hl, dl, unit, add));
  return el("div", { className: `libitem${used ? " current" : ""}` }, pic, name, zones,
    el("label", { className: "check small" }, always, ` Always for ${t.name} jobs`),
    el("div", { className: "row" }, use, del));
}

$<HTMLInputElement>("holdfile").addEventListener("change", async (e) => {
  const input = e.target as HTMLInputElement, f = input.files?.[0];
  input.value = "";
  if (!f) return;
  try {
    const { items, origin } = itemsFromDrawing(f.name, await f.text());
    const h: Holding = { id: uuid(), name: f.name.replace(/\.[^.]*$/, ""), items, updated: Date.now(), from: f.name };
    await saveHolding(h);
    $("holdsaid").textContent = `Added "${h.name}": ${plural(items.length, "zone")}, from ${origin === "sheet" ? "the corner of its sheet layer" : "the drawing's origin"}.`;
    renderHoldings();
  } catch (err) { $("holdsaid").textContent = (err as Error).message; }
});
$("holdnew").addEventListener("click", async () => {
  const h: Holding = { id: uuid(), name: "Workholding", items: [], updated: Date.now() };
  await saveHolding(h);
  await renderHoldings();
  const cards = $("holditems").querySelectorAll<HTMLDetailsElement>(".libitem details");
  const k = holdingList.findIndex((x) => x.id === h.id);
  if (cards[k]) cards[k].open = true;
});

/** A library sheet's material and thickness, as words. */
const kindLabel = (s: { material?: string; t?: number }) => [s.material, s.t !== undefined ? sayThickness(s.t) : ""].filter(Boolean).join(", ");

function showStock() {
  const stocks = stocksOf(job);
  $("stock").hidden = !stocks.length || $("library").hidden;
  if (!stocks.length) return;
  const groups = nestGroups(job, parts);
  const nth = (i: number) => (i === 0 ? "first" : i === 1 ? "second" : i === 2 ? "third" : `${i + 1}th`);
  let lines: string[];
  if (!groups.length) lines = stocks.map((st, i) => `"${st.name}" is sheet ${i + 1}`);
  else {
    const per = groupStocks(job, groups);
    const used = new Set(per.flat());
    lines = groups.flatMap((g, k) => per[k].map((st, i) => `"${st.name}" is the ${nth(i)} of the ${g.label} parts' sheets`));
    for (const st of stocks) if (!used.has(st)) lines.push(`"${st.name}" (${kindLabel(st)}) isn't used: no part of the job is of that`);
  }
  $("stocknote").textContent = `Starts on ${plural(stocks.length, "sheet")} from the sheet library, their used parts no-go zones: ${lines.join("; ")}. Any more sheets are new.`;
}
$("stockclear").addEventListener("click", () => { delete job.stock; delete job.stocks; changed(); renderLibrary(); });

// ---------------------------------------------------------------- saved jobs

async function renderJobs() {
  let jobs: Job[] = [];
  try { jobs = await listJobs(); } catch { /* (no IndexedDB: said by save) */ }
  $("joblist").replaceChildren(...jobs.map((j) => {
    const open = el("button", { type: "button", className: "linkish", textContent: j.name || "Untitled" });
    open.addEventListener("click", () => openJob(j.id));
    const del = el("button", { type: "button", className: "linkish small", textContent: "Delete" });
    del.addEventListener("click", async () => {
      if (!confirm(`Delete the job "${j.name}" from this browser?`)) return;
      await deleteJob(j.id);
      if (j.id === job.id) { job = freshJob(); load(); }
      renderJobs();
    });
    return el("li", { className: j.id === job.id ? "current" : "" }, open, " ",
      el("span", { className: "small", textContent: `${new Date(j.updated).toLocaleString()} · ${plural(j.sources.length, "file")}` }), " ", del);
  }));
  $("jobsnote").textContent = kept ? "Kept in this browser. Download a backup now and then: a backup is the only copy that is safe from clearing the browser's data."
    : "Kept in this browser, which may clear them (Safari after 7 days without a visit): download a backup now and then.";
}

async function openJob(id: string) {
  const j = await loadJob(id);
  if (!j) return;
  job = j;
  load();
  void rereadPlates();
}

/** A saved job's STEP files read by an older reader (before colours, say): read again in the background, so the job
 * gets what the reader finds now. Its edits stay: they are keyed by the plates' shapes, which don't change. */
async function rereadPlates() {
  const j = job;
  const old = j.sources.filter((s) => s.kind === "step" && (s.reader ?? 1) < STEP_READER && s.text);
  if (!old.length) return;
  for (const s of old) {
    try {
      const plates = await readStep(fromBase64(s.text));
      if (job !== j) return;
      s.plates = plates;
      s.reader = STEP_READER;
      forget(s);
    } catch { /* kept as it was read */ }
  }
  if (job === j) changed({ sources: true, parts: true });
}

function load() {
  meshRows.clear();
  showDemo();
  jobsDialog.close();
  which.value = "";
  cutSheet.replaceChildren();
  showCard(false);
  $("nestproblem").hidden = true;
  $("nestliveview").replaceChildren();
  $("nestlivestate").textContent = "";
  for (const s of job.sources) s.open = false;
  $<HTMLInputElement>("jobname").value = job.name;
  parts = jobParts(job);
  renderSources();
  renderParts();
  renderSheet();
  showSaved();
  renderJobs();
  renderLibrary();
}

async function restore(bytes: Uint8Array, from = "the backup") {
  const { jobs, sheets, holdings, types } = await restoreBackup(bytes);
  await renderJobs();
  renderSheet();
  const what = [plural(jobs, "job"), plural(sheets, "library sheet"), plural(holdings, "workholding"), plural(types, "job type")];
  $("jobsnote").textContent = `${what.slice(0, -1).join(", ")} and ${what[what.length - 1]} opened from ${from}.`;
}

// ---------------------------------------------------------------- demos: a job each, with its machine and libraries

for (const d of DEMOS) {
  const b = el("button", { type: "button", className: "linkish", textContent: d.title });
  b.addEventListener("click", () => loadDemo(d));
  $("demos").append(b);
}
$("demohide").addEventListener("click", () => { delete job.demo; showDemo(); changed(); });

/** The demo's line (only on an empty job) and its notes (on a job made from one). */
function showDemo() {
  $("demos").hidden = job.sources.length > 0;
  const d = DEMOS.find((x) => x.id === job.demo);
  $("demotips").hidden = !d;
  if (!d) return;
  $("demotitle").textContent = `About this demo: ${d.title}`;
  $("demotiplist").replaceChildren(...d.tips.map((t) => el("li", { textContent: t })));
}

/** A demo as a new job: its machine, workholding and part-used sheets added where they aren't (as they were left, if
 * they are), then its files. */
async function loadDemo(d: Demo) {
  const types = loadTypes();
  if (!types.some((t) => t.id === d.type.id)) saveTypes([...types, d.type]);
  try {
    const holds = await listHoldings(), sheets = await listSheets();
    for (const h of d.holdings ?? []) if (!holds.some((x) => x.id === h.id)) await saveHolding({ ...h, updated: Date.now() });
    for (const s of d.leftovers ?? []) if (!sheets.some((x) => x.id === s.id)) await saveSheet({ ...s, updated: Date.now() });
  } catch { /* (no IndexedDB: the job alone) */ }
  clearTimeout(saveTimer);
  if (job.sources.length) await save();
  job = freshJob();
  job.name = d.job;
  job.type = d.type.id;
  job.demo = d.id;
  applyDefaults(job, typeOf(job).defaults);
  let stocks: StockSheet[] = [];
  try { stocks = (await listSheets()).filter((s) => d.leftovers?.some((x) => x.id === s.id)); } catch { /* none */ }
  if (stocks.length) job.stocks = stocks.map((s) => ({ id: s.id, name: s.name, keepOut: s.keepOut, ...(s.material !== undefined ? { material: s.material } : {}), ...(s.t !== undefined ? { t: s.t } : {}) }));
  load();
  try {
    const files = await Promise.all(d.files.map(async (f) => {
      const r = await fetch(`demos/${encodeURIComponent(f)}`);
      if (!r.ok) throw new Error(`The demo's file "${f}" couldn't be fetched (${r.status}).`);
      return new File([await r.blob()], f);
    }));
    await addFiles(files);
  } catch (e) { $("importproblem").hidden = false; $("importproblem").textContent = (e as Error).message; }
}

async function startNew() {
  clearTimeout(saveTimer);
  if (job.sources.length) await save();
  job = freshJob(); load();
  $<HTMLInputElement>("jobname").select();
}
$("jobnew").addEventListener("click", startNew);
$("newjob").addEventListener("click", startNew);
$("jobbackup").addEventListener("click", async () => {
  try { downloadBytes(`nest-bench backup ${new Date().toISOString().slice(0, 10)}.zip`, await backup(), "application/zip"); }
  catch (e) { $("jobsnote").textContent = `Could not make the backup: ${(e as Error).message}`; }
});
$("jobrestore").addEventListener("click", () => $("backupfile").click());

// The beta copies the main site's data (bridge.ts on the main site; `?copyfrom=<origin>` names another, for tests).
const MAIN_SITE = new URLSearchParams(location.search).get("copyfrom") || "https://nest.spunwave.com";
$("jobcopymain").hidden = !(location.hostname === "beta.nest.spunwave.com" || new URLSearchParams(location.search).has("copyfrom"));
$("jobcopymain").addEventListener("click", async () => {
  const from = new URL(MAIN_SITE).host;
  if (!confirm(`Copy all jobs, library sheets, workholding and job types from ${from} into this site? What has the same name here is replaced by ${from}'s.`)) return;
  $("jobsnote").textContent = `Copying from ${from}...`;
  try { await restore(await copyFromMain(), from); }
  catch (e) { $("jobsnote").textContent = `Could not copy from ${from}: ${(e as Error).message}`; }
});
/** The main site's data as a backup, through its bridge page in a hidden frame. */
function copyFromMain(): Promise<Uint8Array> {
  const origin = new URL(MAIN_SITE).origin;
  const frame = el("iframe", { src: `${origin}/bridge.html`, hidden: true, title: "copy" }) as HTMLIFrameElement;
  return new Promise<Uint8Array>((resolve, reject) => {
    const done = () => { clearTimeout(timer); window.removeEventListener("message", on); frame.remove(); };
    const timer = setTimeout(() => { done(); reject(new Error("it did not answer")); }, 30000);
    const on = (e: MessageEvent) => {
      if (e.origin !== origin || e.source !== frame.contentWindow) return;
      if (e.data?.type === "nest-bench bridge ready") frame.contentWindow!.postMessage({ type: "nest-bench copy" }, origin);
      else if (e.data?.type === "nest-bench copy") {
        done();
        if (e.data.error) reject(new Error(e.data.error)); else resolve(new Uint8Array(e.data.bytes));
      }
    };
    window.addEventListener("message", on);
    document.body.append(frame);
  });
}
$<HTMLInputElement>("backupfile").addEventListener("change", async (e) => {
  const input = e.target as HTMLInputElement;
  const f = input.files?.[0];
  input.value = "";
  if (!f) return;
  try { await restore(new Uint8Array(await f.arrayBuffer())); } catch (err) { $("jobsnote").textContent = (err as Error).message; }
});

// ---------------------------------------------------------------- Onshape: Nest's External tab

// Its Link opens this page with #nest=<export>: a new job of those parts, nested at once; Copy layout for Onshape gives
// the layout to paste back into its Layout box. The address then goes back to the plain page, so a reload or a bookmark
// doesn't carry the parts.
function exportInAddress(): string | null {
  if (!location.hash.startsWith("#nest=")) return null;
  let text = location.hash.slice("#nest=".length);
  history.replaceState(null, "", location.pathname + location.search);
  try { text = decodeURIComponent(text); } catch { /* not encoded right: the review says what is wrong */ }
  return text;
}
async function openFromOnshape(text: string) {
  clearTimeout(saveTimer);
  if (job.sources.length) await save();
  job = freshJob();
  // (as Nest lays them out: one run of sheets whatever the materials, and no workholding unless asked for)
  job.byMaterial = false;
  job.holdings = [];
  job.name = `From Onshape, ${new Date().toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}`;
  load();
  await addFiles([new File([text], "Onshape export.json", { type: "application/json" })]);
  if (parts.length) { selectPane("layout"); startRun(); }
}
addEventListener("hashchange", () => { const text = exportInAddress(); if (text) void openFromOnshape(text); });

/** The export a job was made from, when it is only that (from Onshape: its layout can go back), parsed. */
function onshapeExport(): ExportData | null {
  if (job.sources.length !== 1 || job.sources[0].kind !== "json") return null;
  return parseExport(job.sources[0].text).data ?? null;
}
$("nestonshape").addEventListener("click", async () => {
  const e = onshapeExport();
  if (!e || !best) return;
  // (checked against the export as Onshape has it: a part renamed or the sheet changed here would not go back)
  const check = checkLayout(e, best.layout);
  if (check.problems.length) { $("nestsaid").textContent = `Onshape can't take this layout: ${check.problems[0]}`; return; }
  const text = JSON.stringify(best.layout);
  let copied = false;
  try { await navigator.clipboard.writeText(text); copied = true; } catch { /* no clipboard: shown to copy by hand */ }
  if (copied) { $("nestsaid").textContent = "Copied. Paste it into Layout in Nest's External tab."; return; }
  const box = el("textarea", { readOnly: true, value: text, rows: 3, className: "copybox" });
  $("nestsaid").replaceChildren("Copy this (Ctrl+C) and paste it into Layout in Nest's External tab: ", box);
  box.select();
});

// ---------------------------------------------------------------- start: the last job, or a new one; or Onshape's

(async () => {
  const fromOnshape = exportInAddress();
  try {
    const jobs = await listJobs();
    if (jobs.length) job = (await loadJob(jobs[0].id)) ?? job;
  } catch { /* a new job */ }
  load();
  void rereadPlates();
  if (fromOnshape) await openFromOnshape(fromOnshape);
})();

export type { Kind };
