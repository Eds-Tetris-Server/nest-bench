// The page in headless Chromium (chromium-browser), over the DevTools protocol: build, serve dist/, import the test
// files, nest, save the sheet as cut, start a second job on it and nest again. `npm run test:browser`.
// Screenshots go to $SHOTS when it is set.
import { spawn, execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { readFileSync, readdirSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { join, extname, resolve } from "node:path";
import assert from "node:assert/strict";
import { read3mf } from "../src/import/mesh.ts";

const root = resolve(import.meta.dirname, "..");
execFileSync("node", ["build.mjs"], { cwd: root, stdio: "inherit" });
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".md": "text/plain" };
const server = createServer((req, res) => {
  const path = join(root, "dist", decodeURIComponent(new URL(req.url, "http://x").pathname).replace(/\/$/, "/index.html"));
  try { const body = readFileSync(path); res.writeHead(200, { "content-type": TYPES[extname(path)] || "application/octet-stream" }); res.end(body); }
  catch { res.writeHead(404); res.end(); }
}).listen(0);
// A non-loopback HTTP origin exercises startup and storage without secure-context APIs.
const host = process.env.TEST_LOCALHOST ? "127.0.0.1" : "preview.test";
const url = `http://${host}:${server.address().port}/`;

// (the browser's profile in the repo, git-ignored: some sandboxes keep Chromium out of /tmp)
const profile = join(root, ".browser-test");
rmSync(profile, { recursive: true, force: true });
mkdirSync(profile);
const port = 9300 + Math.floor(Math.random() * 600);
const chrome = spawn("chromium-browser", ["--headless=new", "--host-resolver-rules=MAP preview.test 127.0.0.1", "--no-proxy-server", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "--window-size=1200,2400", "about:blank"], { stdio: "ignore" });
const log = (...a) => process.env.DEBUG && console.error(...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ws;
for (let i = 0; i < 100 && !ws; i++) {
  try {
    const page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === "page");
    if (page) ws = new WebSocket(page.webSocketDebuggerUrl);
  } catch { /* not up yet */ }
  await sleep(100);
}
if (!ws) { chrome.kill(); server.close(); throw new Error("Chromium (chromium-browser) did not start."); }
log("ws", ws?.url);
if (ws.readyState !== WebSocket.OPEN) await new Promise((r) => ws.addEventListener("open", r));
log("open");
let id = 0;
const pending = new Map(), errors = [];
ws.addEventListener("message", (m) => {
  const d = JSON.parse(m.data);
  if (d.id && pending.has(d.id)) { pending.get(d.id)(d.result); pending.delete(d.id); }
  else if (d.method === "Runtime.exceptionThrown") errors.push(d.params.exceptionDetails.exception?.description);
});
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expr) => (await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true })).result?.value;
const text = (id) => ev(`document.getElementById(${JSON.stringify(id)}).textContent`);
const click = (sel) => ev(`document.querySelector(${JSON.stringify(sel)}).click()`);
const shot = async (name) => {
  if (!process.env.SHOTS) return;
  const s = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true });
  writeFileSync(join(process.env.SHOTS, `${name}.png`), Buffer.from(s.data, "base64"));
};
async function upload(files) {
  const doc = await send("DOM.getDocument");
  const q = await send("DOM.querySelector", { nodeId: doc.root.nodeId, selector: "#files" });
  await send("DOM.setFileInputFiles", { nodeId: q.nodeId, files });
  await sleep(1000);
}
const until = async (what, ok, seconds = 30) => {
  for (let i = 0; i < seconds * 4; i++) { const v = await what(); if (ok(v)) return v; await sleep(250); }
  return what();
};
async function nest(seconds) {
  log("nest");
  await click("#nestgo");
  await sleep(seconds * 1000);
  await click("#neststop");
  await sleep(300);
  return text("nesthead");
}

try {
  await send("Runtime.enable"); await send("Page.enable"); await send("DOM.enable");
  await send("Page.navigate", { url });
  await sleep(1000);

  assert.equal(await ev("window.isSecureContext"), host === "127.0.0.1");
  assert.equal(await ev("typeof crypto.randomUUID"), host === "127.0.0.1" ? "function" : "undefined");
  await send("Page.setInterceptFileChooserDialog", { enabled: true });
  let chooser = false;
  ws.addEventListener("message", (m) => { if (JSON.parse(m.data).method === "Page.fileChooserOpened") chooser = true; });
  await send("Runtime.evaluate", { expression: 'document.querySelector("#openfiles").click()', userGesture: true });
  await sleep(200);
  assert.ok(chooser, "Open files did not invoke the file picker");
  await send("Page.setInterceptFileChooserDialog", { enabled: false });

  // a DXF made here: a plate in inches with a hole
  const dxf = join(profile, "plate.dxf");
  writeFileSync(dxf, ["0", "SECTION", "2", "HEADER", "9", "$INSUNITS", "70", "1", "0", "ENDSEC", "0", "SECTION", "2", "ENTITIES",
    "0", "LWPOLYLINE", "8", "0", "90", "4", "70", "1", "10", "0", "20", "0", "10", "4", "20", "0", "42", "0.414214", "10", "5", "20", "1", "10", "0", "20", "1",
    "0", "CIRCLE", "8", "0", "10", "1", "20", "0.5", "40", "0.25", "0", "ENDSEC", "0", "EOF", ""].join("\n"));
  await upload([join(root, "test/fixtures/brackets.svg"), dxf, join(root, "test/fixtures/pocket-plate.stl")]);
  const sum = await text("partsum");
  assert.equal(sum, "5 parts, 6 copies to nest.", sum);
  const sizes = await ev(`[...document.querySelectorAll("#partrows .num")].map((t) => t.textContent).join(" | ")`);
  assert.match(sizes, /127 × 25\.4/);
  assert.match(sizes, /50 × 30, 3 high/);
  const resize = (width) => send("Emulation.setDeviceMetricsOverride", { width, height: 800, deviceScaleFactor: 1, mobile: false });
  await resize(1440);
  assert.equal(await ev('document.fonts.check("14px Instrument Sans")'), true);
  assert.equal(await ev('document.querySelectorAll(".preview canvas, #partrows canvas").length'), 2);
  assert.ok(await ev('document.querySelector(".preview canvas").getContext("2d").getImageData(0,0,240,240).data.some(v => v > 0)'));
  await shot("1-import");
  await resize(1024);
  await click('[aria-controls="sheetsec"]');
  assert.ok(await ev('sheetsec.offsetWidth && nest.offsetWidth && !parts.offsetWidth'));
  await shot("laptop");
  await click('[aria-controls="parts"]');
  assert.ok(await ev('parts.offsetWidth && nest.offsetWidth && parts.scrollWidth <= parts.clientWidth'));
  await ev('document.querySelector(".source[open]").open = false; parts.scrollTop = parts.scrollHeight');
  await shot("parts");
  await click("#partrows .top");
  assert.ok(await ev('document.querySelector(".flip").disabled && !document.querySelector(".flip").checked'));
  await click("#partrows .top");
  assert.ok(await ev('!document.querySelector(".flip").disabled && document.querySelector(".flip").checked'));
  // the layout is beside the list: no Layout tab; on a phone it is one, and back wider, the parts again
  assert.equal(await ev('document.querySelector(\'[aria-controls="nest"]\').offsetWidth'), 0);
  await resize(600);
  assert.ok(await ev('!nest.offsetWidth && parts.offsetWidth'));
  await click('[aria-controls="nest"]');
  assert.ok(await ev('nest.offsetWidth && !parts.offsetWidth'));
  await resize(1024);
  await sleep(200);
  assert.ok(await ev('nest.offsetWidth && parts.offsetWidth'));
  await resize(1440);
  await click("#manage");
  assert.ok(await ev('document.querySelector("#jobs").open'));
  await click("#jobs form button");
  await click("#nestlive summary");

  const head = await nest(6);
  assert.match(head, /^All 6 copies on 1 sheet/, head);
  assert.ok(await ev('document.querySelector("#nestliveview figcaption") !== null'));
  await click("#nestlive summary");
  await click("#cutsave");
  await sleep(500);
  assert.match(await text("cutsaid"), /^Saved "Leftover [^"]+": \d+% of it left\.$/);
  await shot("2-nested");
  assert.ok(await ev('nestlayout.getBoundingClientRect().bottom <= nest.getBoundingClientRect().bottom'));

  await click("#jobnew");
  await sleep(300);
  await upload([join(root, "test/fixtures/brackets.svg")]);
  await ev(`document.getElementById("library").open = true`);
  await click("#libitems .button");
  await sleep(300);
  assert.match(await text("stocknote"), /^Starts on 1 sheet from the sheet library/);
  assert.equal(await ev(`document.querySelector("#libitems .libitem.current .linkish").textContent`), "Don't use it");
  const head2 = await nest(6);
  assert.match(head2, /^All 4 copies on 1 sheet/, head2);
  assert.equal(await ev(`document.querySelectorAll("#nestview .zone").length`), 1);
  await shot("3-on-the-offcut");

  // workholding from a drawing: its sheet layer sets the corner, the clamps (a strip 60 wide on the right) are a zone on every sheet
  const bed = join(profile, "bed.dxf");
  const poly = (layer, pts) => ["0", "LWPOLYLINE", "8", layer, "90", String(pts.length), "70", "1", ...pts.flatMap(([x, y]) => ["10", String(x), "20", String(y)])];
  writeFileSync(bed, ["0", "SECTION", "2", "HEADER", "9", "$INSUNITS", "70", "4", "0", "ENDSEC", "0", "SECTION", "2", "ENTITIES",
    ...poly("Sheet", [[100, 100], [1100, 100], [1100, 700], [100, 700]]), ...poly("clamps", [[1040, 100], [1100, 100], [1100, 700], [1040, 700]]),
    "0", "ENDSEC", "0", "EOF", ""].join("\n"));
  await ev(`document.getElementById("holdlib").open = true`);
  {
    const doc = await send("DOM.getDocument");
    const q = await send("DOM.querySelector", { nodeId: doc.root.nodeId, selector: "#holdfile" });
    await send("DOM.setFileInputFiles", { nodeId: q.nodeId, files: [bed] });
  }
  await sleep(800);
  assert.equal(await text("holdsaid"), 'Added "bed": 1 zone, from the corner of its sheet layer.');
  assert.match(await ev(`document.querySelector("#holditems .holdzones").textContent`), /Shape 60 × 600 at 940, 0/);
  await click("#holditems .holduse");
  await sleep(300);
  assert.equal(await text("holdnote"), 'Workholding on every sheet: "bed" (1 zone).');
  const headHeld = await nest(6);
  assert.match(headHeld, /^All 4 copies on 1 sheet/, headHeld);
  // the offcut's used part and the clamps: one path of the sheet's zones, two loops
  assert.equal(await ev(`(document.querySelector("#nestview .zone").getAttribute("d").match(/M/g) ?? []).length`), 2);
  await shot("3b-workholding");
  // a type's workholding: its new jobs start with it
  await ev(`document.querySelector("#holditems input[type=checkbox]").click()`);
  await click("#jobnew");
  await sleep(500);
  assert.equal(await text("holdnote"), 'Workholding on every sheet: "bed" (1 zone).');
  await ev(`document.querySelector("#holditems input[type=checkbox]").click()`);
  assert.equal(await ev(`document.querySelector("#holditems .holduse").textContent`), "Don't use it");
  await click("#holditems .holduse");
  await sleep(300);
  assert.equal(await ev(`document.getElementById("holdnote").hidden`), true);

  // a slicer project: its bed is the sheet, prints aren't turned over, the nested plates go back into a 3MF
  await click("#jobnew");
  await sleep(300);
  await upload([join(root, "test/fixtures/two-plates.3mf")]);
  assert.equal(await ev(`document.getElementById("sw").value`), "100");
  assert.equal(await ev(`[...document.querySelectorAll("#partrows input[type=checkbox]")].filter((c) => !c.hidden).length`), 0);
  assert.equal(await ev('document.querySelectorAll(".layers label:has(input:checked) canvas").length'), 3);
  assert.ok(await ev('document.querySelector(".layers label").getBoundingClientRect().top >= document.querySelector(".layers legend").getBoundingClientRect().bottom'));
  await shot("selection");
  await ev('const unaffected = document.querySelector("#partrows tr:last-child canvas")');
  await click(".layers label canvas");
  assert.ok(await ev('unaffected === document.querySelector("#partrows tr:last-child canvas")'));
  assert.equal(await text("partsum"), "2 parts, 2 copies to nest.");
  assert.equal(await ev('document.querySelectorAll(".layers canvas").length'), 3);
  await click(".layers label input");
  // repeated parts are always copies of one part: there is no choice to make
  assert.equal(await ev('document.querySelector(".grouping")'), null);
  assert.equal(await text("partsum"), "2 parts, 3 copies to nest.");
  const head3 = await nest(4);
  assert.match(head3, /^All 3 copies on 1 sheet/, head3);
  const downloads = join(profile, "downloads");
  mkdirSync(downloads);
  await send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: downloads });
  await click("#nest3mf");
  await sleep(1500);
  assert.match(await text("nestsaid"), /^3MF saved: 1 plate nested/);
  const [file] = readdirSync(downloads);
  const back = read3mf(new Uint8Array(readFileSync(join(downloads, file))));
  assert.deepEqual(back.bodies.map((b) => b.plate), [1, 1, 1]);
  assert.equal(await ev('document.querySelector("#nestview figcaption").textContent'), "Sheet 1");
  assert.equal(await ev('document.querySelectorAll("#nestview .sheetname").length'), 0);
  assert.ok(await ev('document.querySelectorAll("#partrows canvas").length === 2'));
  await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] });
  await ev('parts.scrollTop = parts.scrollHeight');
  await shot("4-plates");

  // saving: the job comes back after a reload; its file is kept apart, so the job's record is small
  await sleep(800);
  await send("Page.reload");
  await sleep(2500);
  assert.equal(await ev(`document.getElementById("jobname").value`), "two-plates");
  assert.equal(await text("partsum"), "2 parts, 3 copies to nest.");
  const sizes2 = await ev(`new Promise((ok) => { const r = indexedDB.open("nest-bench"); r.onsuccess = () => {
    const t = r.result.transaction(["jobs", "files"]); const jobs = t.objectStore("jobs").getAll(), files = t.objectStore("files").getAll();
    t.oncomplete = () => ok({ job: Math.max(...jobs.result.map((j) => JSON.stringify(j).length)), files: files.result.length, blob: files.result.some((f) => f.data instanceof Blob) });
  }; })`);
  assert.ok(sizes2.job < 20000, `a saved job is ${sizes2.job} characters`);
  assert.equal(sizes2.blob, true);
  // a backup (a zip) opens again
  await click("#jobbackup");
  await sleep(1500);
  const zip = readdirSync(downloads).find((f) => f.endsWith(".zip"));
  assert.ok(zip, "no backup downloaded");
  const doc2 = await send("DOM.getDocument");
  const q2 = await send("DOM.querySelector", { nodeId: doc2.root.nodeId, selector: "#backupfile" });
  await send("DOM.setFileInputFiles", { nodeId: q2.nodeId, files: [join(downloads, zip)] });
  await sleep(1500);
  assert.match(await text("jobsnote"), /^3 jobs, 1 library sheet, \d+ workholdings? and \d+ job types? opened from the backup\.$/);
  // An OBJ cube and a bed that fits just one copy.
  await click("#manage");
  await click("#jobnew");
  const cube = join(profile, "cube.obj");
  writeFileSync(cube, ["v 0 0 0", "v 40 0 0", "v 40 40 0", "v 0 40 0", "v 0 0 40", "v 40 0 40", "v 40 40 40", "v 0 40 40",
    "f 4 3 2 1", "f 5 6 7 8", "f 1 2 6 5", "f 2 3 7 6", "f 3 4 8 7", "f 4 1 5 8"].join("\n"));
  await upload([cube]);
  assert.equal(await ev('document.querySelectorAll(".preview canvas, #partrows canvas").length'), 2);
  await ev(`for (const field of [sw, sh]) { field.value = 65; field.dispatchEvent(new Event("input")); }
    const copies = document.querySelector(".copies"); copies.value = 2; copies.dispatchEvent(new Event("change"));`);
  assert.match(await nest(3), /^All 2 copies on 2 sheets/);
  assert.equal(await ev("cutsheet.selectedOptions[0].textContent"), "Last sheet");
  await click("#cutsave");
  await sleep(400);
  const savedLast = await text("cutsaid");
  assert.match(savedLast, /^Saved "Leftover sheet \(\d+\)"/);
  await ev('cutsheet.value = "0"');
  await click("#cutsave");
  await sleep(400);
  const savedFirst = await text("cutsaid");
  assert.match(savedFirst, /^Saved "Leftover sheet \(\d+\)"/);
  assert.notEqual(savedFirst, savedLast);
  await ev('which.value = "1"; which.dispatchEvent(new Event("change"))');
  assert.equal(await ev('document.querySelector("#nestview figcaption:not([hidden])").textContent'), "Sheet 2");
  assert.equal(await ev('document.querySelectorAll("#nestview svg:not([hidden])").length'), 1);
  // the demos: each a job with its machine, its notes shown
  const demo = async (k) => {
    await ev(`document.querySelectorAll("#demos button")[${k}].click()`);
    await until(() => ev(`[document.getElementById("importing").hidden, document.getElementById("partsum").textContent].join("|")`), (v) => /^true\|\d+ parts?, /.test(v), 30);
    return { sum: await text("partsum"), type: await ev(`document.getElementById("jobtype").selectedOptions[0].textContent`), groups: await ev(`document.querySelectorAll("#partrows tr.grouphead").length`) };
  };
  await click("#jobnew");
  await sleep(300);
  assert.equal(await ev(`document.getElementById("demos").hidden`), false);
  const laserDemo = await demo(1);
  assert.deepEqual(laserDemo, { sum: "8 parts, 9 copies to nest.", type: "Laser 600 × 400 plywood (demo)", groups: 1 });
  assert.equal(await ev(`document.getElementById("sg").value`), "width");
  assert.match(await text("demotitle"), /Laser: plywood parts/);
  // common-line cutting: the shared cuts drawn and counted
  assert.equal(await ev(`document.getElementById("scommonl").hidden`), false);
  // (the kerf: for cutting jobs; one wider than the gap is said)
  assert.equal(await ev(`document.getElementById("skerfl").hidden`), false);
  await ev(`{ const k = document.getElementById("skerf"); k.value = "5"; k.dispatchEvent(new Event("input")); }`);
  assert.equal(await ev(`document.getElementById("kerfwide").hidden`), false);
  await ev(`{ const k = document.getElementById("skerf"); k.value = "0.2"; k.dispatchEvent(new Event("input")); }`);
  assert.equal(await ev(`document.getElementById("kerfwide").hidden`), true);
  await click("#scommon");
  await nest(8);
  const sharedSaid = await text("neststate"), sharedDrawn = await ev(`document.querySelectorAll("#nestview .common").length`);
  log(`common line: ${sharedDrawn} drawn; ${sharedSaid}`);
  assert.match(sharedSaid, /Shared cuts: \d+% less cutting/);
  assert.ok(sharedDrawn > 0);
  // its DXF: the kerf's cut paths and the shared cuts; or the parts' lines
  assert.equal(await ev(`document.getElementById("nestcutl").hidden`), false);
  await click("#nestdxf");
  assert.match(await text("nestsaid"), /^DXF saved, in mm, the cut paths of a 0\.2 mm kerf: .*shared cuts on COMMON/);
  await click("#nestcut");
  await click("#nestdxf");
  assert.match(await text("nestsaid"), /^DXF saved, in mm, the parts' lines: .*shared cuts on COMMON/);
  await click("#nestcut");
  assert.equal(await ev(`document.getElementById("demos").hidden`), true);
  await click("#jobnew");
  await sleep(300);
  const printDemo = await demo(2);
  assert.deepEqual(printDemo, { sum: "3 parts, 8 copies to nest.", type: "3D printer 256 mm (demo)", groups: 2 });
  assert.equal(await ev(`document.getElementById("scommonl").hidden`), true);
  assert.equal(await ev(`document.getElementById("skerfl").hidden`), true);
  await click("#demohide");
  assert.equal(await ev(`document.getElementById("demotips").hidden`), true);
  // Onshape: Nest's External tab's Link opens a job of its export, nested at once; the layout goes back to paste
  const onshape = { format: "nest-layout 4", units: "mm", settings: { sheet: { width: 400, height: 300, margin: 5 }, distance: 4, partsInHoles: false },
    parts: [{ id: "Plate, Alu, Bracket", copies: 3, w: 80, h: 50, up: "any", check: "b1", outline: [0, 0, 0, 80, 0, 0, 80, 50, 0, 0, 50, 0], holes: [[20, 25, 1, 40, 25, 1]] },
      { id: "Gusset", copies: 2, w: 60, h: 60, up: "fixed", check: "g1", outline: [0, 0, 0, 60, 0, 0, 0, 60, 0] }] };
  await send("Page.navigate", { url: url + "#nest=" + encodeURIComponent(JSON.stringify(onshape)) });
  await sleep(3000);
  assert.match(await ev(`document.getElementById("jobname").value`), /^From Onshape, /);
  assert.equal(await ev(`location.hash`), "", "the parts leave the address");
  assert.equal(await text("partsum"), "2 parts, 5 copies to nest.");
  assert.equal(await ev(`document.getElementById("sw").value`), "400");
  await sleep(4000);
  await click("#neststop");
  await sleep(500);
  assert.match(await text("nesthead"), /^All 5 copies on 1 sheet/);
  assert.equal(await ev(`document.getElementById("nestonshape").hidden`), false);
  await ev(`navigator.clipboard.writeText = () => Promise.reject(new Error("no"))`);
  await click("#nestonshape");
  await sleep(300);
  const toOnshape = JSON.parse(await ev(`document.querySelector("#nestsaid textarea").value`));
  assert.equal(toOnshape.placements.length, 5);
  assert.deepEqual(toOnshape.settings.sheet, onshape.settings.sheet);
  const { parseExport, checkLayout } = await import("nest-pack");
  assert.deepEqual(checkLayout(parseExport(JSON.stringify(onshape)).data, toOnshape).problems, []);
  // a job of files is no Onshape job
  await click("#newjob");
  await sleep(500);
  assert.equal(await ev(`document.getElementById("nestonshape").hidden`), true);
  assert.deepEqual(errors, []);
  console.log("browser test: passed");
} finally {
  ws?.close();
  chrome.kill();
  server.closeAllConnections();
  server.close();
  await sleep(300);
  rmSync(profile, { recursive: true, force: true });
}
