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
  try { res.writeHead(200, { "content-type": TYPES[extname(path)] || "application/octet-stream" }); res.end(readFileSync(path)); }
  catch { res.writeHead(404); res.end(); }
}).listen(0);
const url = `http://127.0.0.1:${server.address().port}/`;

// (the browser's profile in the repo, git-ignored: some sandboxes keep Chromium out of /tmp)
const profile = join(root, ".browser-test");
rmSync(profile, { recursive: true, force: true });
mkdirSync(profile);
const port = 9300 + Math.floor(Math.random() * 600);
const chrome = spawn("chromium-browser", ["--headless=new", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "--window-size=1200,2400", "about:blank"], { stdio: "ignore" });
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
  await shot("1-import");

  const head = await nest(6);
  assert.match(head, /^All 6 copies on 1 sheet/, head);
  await click("#cutsave");
  await sleep(500);
  assert.match(await text("cutsaid"), /^Saved ".*": \d+% of it left\.$/);
  await shot("2-nested");

  await click("#jobnew");
  await sleep(300);
  await upload([join(root, "test/fixtures/brackets.svg")]);
  await ev(`document.getElementById("library").open = true`);
  await click("#libitems .button");
  await sleep(300);
  assert.match(await text("stocknote"), /^Starts on /);
  const head2 = await nest(6);
  assert.match(head2, /^All 4 copies on 1 sheet/, head2);
  assert.equal(await ev(`document.querySelectorAll("#nestview .zone").length`), 1);
  await shot("3-on-the-offcut");

  // a slicer project: its bed is the sheet, prints aren't turned over, the nested plates go back into a 3MF
  await click("#jobnew");
  await sleep(300);
  await upload([join(root, "test/fixtures/two-plates.3mf")]);
  assert.equal(await ev(`document.getElementById("sw").value`), "100");
  assert.equal(await ev(`[...document.querySelectorAll("#partrows input[type=checkbox]")].filter((c) => !c.hidden).length`), 0);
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
  assert.match(await text("jobsnote"), /^3 jobs and 1 library sheet opened from the backup\.$/);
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
