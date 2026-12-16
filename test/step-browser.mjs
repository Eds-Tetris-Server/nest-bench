// A STEP through the page in headless Chromium (chromium-browser): read (the OpenCascade worker), its plates as parts
// with their copies, nested, and the nest written back as a STEP that reads again. `npm run test:step`.
import { spawn, execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { readFileSync, readdirSync, mkdirSync, rmSync } from "node:fs";
import { join, extname, resolve } from "node:path";
import assert from "node:assert/strict";
import { writeStepFixture } from "./step-fixture.ts";
import { unzipSync } from "fflate";

const root = resolve(import.meta.dirname, "..");
execFileSync("node", ["build.mjs"], { cwd: root, stdio: "ignore" });
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".wasm": "application/wasm", ".css": "text/css", ".svg": "image/svg+xml", ".md": "text/plain" };
const requested = [];
const server = createServer((req, res) => {
  const path = join(root, "dist", decodeURIComponent(new URL(req.url, "http://x").pathname).replace(/\/$/, "/index.html"));
  requested.push(req.url);
  try { const body = readFileSync(path); res.writeHead(200, { "content-type": TYPES[extname(path)] || "application/octet-stream" }); res.end(body); }
  catch { res.writeHead(404); res.end(); }
}).listen(0);
const url = `http://127.0.0.1:${server.address().port}/`;
const profile = join(root, ".browser-test-step");
rmSync(profile, { recursive: true, force: true });
mkdirSync(profile);
const fixture = join(profile, "plates.step");
await writeStepFixture(fixture);
const port = 9300 + Math.floor(Math.random() * 600);
const chrome = spawn("chromium-browser", ["--headless=new", "--no-proxy-server", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}/chrome`, "--window-size=1200,2400", "about:blank"], { stdio: "ignore" });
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
if (ws.readyState !== WebSocket.OPEN) await new Promise((r) => ws.addEventListener("open", r));
let id = 0;
const pending = new Map(), errors = [];
ws.addEventListener("message", (m) => {
  const d = JSON.parse(m.data);
  if (d.id && pending.has(d.id)) { pending.get(d.id)(d.result); pending.delete(d.id); }
  else if (d.method === "Runtime.exceptionThrown") errors.push(d.params.exceptionDetails.exception?.description);
  else if (d.method === "Log.entryAdded" && d.params.entry.level === "error") errors.push(d.params.entry.text);
});
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expr) => (await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true })).result?.value;
const text = (id) => ev(`document.getElementById(${JSON.stringify(id)}).textContent`);
const until = async (what, ok, seconds = 30) => {
  for (let i = 0; i < seconds * 10; i++) { const v = await what(); if (ok(v)) return v; await sleep(100); }
  return what();
};

try {
  await send("Runtime.enable"); await send("Page.enable"); await send("DOM.enable"); await send("Log.enable");
  await send("Page.navigate", { url });
  await sleep(1000);
  const doc = await send("DOM.getDocument");
  const q = await send("DOM.querySelector", { nodeId: doc.root.nodeId, selector: "#files" });
  // what the import says while it reads: seen through an observer (the fixture reads quickly)
  await ev(`window.said = []; new MutationObserver(() => window.said.push(document.getElementById("importing").hidden ? "" : document.getElementById("importtext").textContent + " / " + document.getElementById("importnote").textContent)).observe(document.getElementById("importing"), { attributes: true, subtree: true, childList: true, characterData: true }); 1`);
  await send("DOM.setFileInputFiles", { nodeId: q.nodeId, files: [fixture] });
  const sum = await until(() => text("partsum"), (s) => /parts?, /.test(s));
  const said = await ev("window.said.join(' | ')");
  assert.match(said, /Reading plates\.step…/, said);
  assert.match(said, /Loading the STEP reader/, said);
  assert.equal(await ev('document.getElementById("importing").hidden'), true);
  assert.equal(sum, "2 parts, 3 copies to nest.", `${sum} / ${await text("importtext")} / ${await text("importproblem")} / ${errors.join(" ")}`);
  const sizes = await ev(`[...document.querySelectorAll("#partrows .num")].map((t) => t.textContent).join(" | ")`);
  assert.match(sizes, /120 × 80/, sizes);
  assert.match(sizes, /100 × 20/, sizes);
  // a STEP plate: Allow flip (its own side up, not "This side up"), and Rotation
  assert.equal(await ev(`[...document.querySelectorAll("#partrows input.flip")].filter((c) => c.offsetParent).length`), 2);
  assert.equal(await ev(`[...document.querySelectorAll("#partrows input.top")].filter((c) => c.offsetParent).length`), 0);
  assert.match(await ev(`document.querySelector("#partrows tr:not(.grouphead)").textContent`), /Rotation/);
  // a group's thickness is the plates' own; a part set to another material is a group of its own, and back
  assert.equal(await ev(`document.querySelector("#partrows .groupkind input.thick").disabled`), true);
  const heads = () => ev(`[...document.querySelectorAll("#partrows tr.grouphead .fold")].map((b) => b.firstChild.textContent ?? "").join(" | ")`);
  assert.equal(await ev(`document.querySelectorAll("#partrows tr.grouphead").length`), 1);
  const setMat = (row, v) => ev(`(() => { const i = [...document.querySelectorAll("#partrows tr:not(.grouphead)")].find((r) => r.querySelector(".name").value === "${row}").querySelector("input.mat"); i.value = "${v}"; i.dispatchEvent(new Event("change")); })()`);
  await setMat("strip", "Plastic");
  await sleep(300);
  assert.equal(await ev(`document.querySelectorAll("#partrows tr.grouphead").length`), 2, await heads());
  assert.match(await ev(`document.querySelector("#partrows").textContent`), /Plastic, 6 mm/);
  await setMat("strip", "");
  await sleep(300);
  assert.equal(await ev(`document.querySelectorAll("#partrows tr.grouphead").length`), 1);
  assert.ok(requested.some((r) => /^\/occt\/nest-step\.wasm\?v=[0-9a-f]{12}$/.test(r)), `the module's version: ${requested.join(" ")}`);
  await ev('document.querySelector("#nestgo").click()');
  await sleep(4000);
  await ev('document.querySelector("#neststop").click()');
  await sleep(500);
  assert.match(await text("nesthead"), /^All 3 copies on 1 sheet/);
  assert.equal(await ev('document.getElementById("neststep").hidden'), false);
  const downloads = join(profile, "downloads");
  mkdirSync(downloads);
  await send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: downloads });
  await ev('document.querySelector("#neststep").click()');
  const saved = await until(() => text("nestsaid"), (s) => /^STEP saved|couldn't/.test(s));
  assert.match(saved, /^STEP saved: 1 sheet/, saved);
  await sleep(500);
  const [file] = readdirSync(downloads);
  assert.match(file, /nested\.step$/);
  // read back: the sheet's stock and the three plates, in it
  // @ts-ignore
  const m = await (await import("../public/occt/nest-step.mjs")).default();
  const bytes = readFileSync(join(downloads, file));
  const p = m._malloc(bytes.length); m.HEAPU8.set(bytes, p);
  const back = JSON.parse(m.UTF8ToString(m._nb_load(p, bytes.length)));
  assert.deepEqual(back.bodies.map((b) => b.name).sort(), ["Sheet 1 stock", "bracket", "bracket", "strip"]);
  for (let s = 0; s < back.bodies.length; s++) {
    const t = JSON.stringify({ op: "box", s, o: [0, 0, 0], x: [1, 0, 0], z: [0, 0, 1] }), n = m.lengthBytesUTF8(t) + 1, q2 = m._malloc(n);
    m.stringToUTF8(t, q2, n);
    const box = JSON.parse(m.UTF8ToString(m._nb_call(q2)));
    if (back.bodies[s].name.endsWith("stock")) { assert.ok(Math.abs(box.min[2]) < 1e-6 && Math.abs(box.max[2] - 6) < 1e-6, JSON.stringify(box)); continue; }
    assert.ok(Math.abs(box.min[2]) < 1e-6 && Math.abs(box.max[2] - 6) < 1e-6, `${back.bodies[s].name} lies on the sheet: ${JSON.stringify(box)}`);
    assert.ok(box.min[0] >= -1e-6 && box.min[1] >= -1e-6 && box.max[0] <= 1000 + 1e-6 && box.max[1] <= 600 + 1e-6, `${back.bodies[s].name} is on the sheet: ${JSON.stringify(box)}`);
  }
  // Stock unticked: the parts alone
  await ev('document.querySelector("#neststock").click()');
  for (const f of readdirSync(downloads)) rmSync(join(downloads, f));
  await ev('document.querySelector("#neststep").click()');
  assert.match(await until(() => text("nestsaid"), (s) => /^STEP saved|couldn't/.test(s)), /each an assembly of its parts/);
  await sleep(500);
  {
    const b2 = readFileSync(join(downloads, readdirSync(downloads)[0]));
    const p2 = m._malloc(b2.length); m.HEAPU8.set(b2, p2);
    assert.deepEqual(JSON.parse(m.UTF8ToString(m._nb_load(p2, b2.length))).bodies.map((b) => b.name).sort(), ["bracket", "bracket", "strip"]);
  }
  await ev('document.querySelector("#neststock").click()');
  assert.equal(await ev("localStorage.getItem('nest-bench step stock')"), "yes");

  // one file per sheet: a small sheet takes the plates on several sheets, the STEP comes as a zip of one per sheet
  await ev(`(() => { for (const [id, v] of [["sw", "150"], ["sh", "100"]]) { const i = document.getElementById(id); i.value = v; i.dispatchEvent(new Event("input")); i.dispatchEvent(new Event("change")); } })()`);
  await ev('document.querySelector("#nestgo").click()');
  await sleep(4000);
  await ev('document.querySelector("#neststop").click()');
  await sleep(500);
  const sheetsNow = Number((await text("nesthead")).match(/on (\d+) sheets?/)?.[1]);
  assert.ok(sheetsNow >= 2, await text("nesthead"));
  await ev('(() => { const f = document.getElementById("nestfiles"); f.value = "sheet"; f.dispatchEvent(new Event("change")); })()');
  for (const f of readdirSync(downloads)) rmSync(join(downloads, f));
  await ev('document.querySelector("#neststep").click()');
  const saidZip = await until(() => text("nestsaid"), (s) => /^\d+ STEPs saved|couldn't/.test(s), 60);
  assert.match(saidZip, new RegExp(`^${sheetsNow} STEPs saved \\(a zip\\)`), saidZip);
  await sleep(500);
  const [zipFile] = readdirSync(downloads);
  assert.match(zipFile, /STEPs\.zip$/, zipFile);
  const inZip = Object.keys(unzipSync(new Uint8Array(readFileSync(join(downloads, zipFile)))));
  assert.equal(inZip.length, sheetsNow, inZip.join(", "));
  assert.ok(inZip.every((n) => /Sheet \d+ nested\.step$/.test(n)), inZip.join(", "));
  assert.equal(await ev("localStorage.getItem('nest-bench files')"), "sheet");

  // a sheet too small for the bracket: marked on its row, its group and the summary, before any nest
  await ev(`(() => { for (const [id, v] of [["sw", "60"], ["sh", "60"]]) { const i = document.getElementById(id); i.value = v; i.dispatchEvent(new Event("input")); i.dispatchEvent(new Event("change")); } })()`);
  await sleep(500);
  const marked = await ev(`[...document.querySelectorAll("#partrows tr.toobig .name")].map((i) => i.value).join(",")`);
  assert.equal(marked, "bracket", marked);
  assert.match(await text("partbig"), /^1 part is too big for the 60 × 60 mm sheet/);
  assert.equal(await ev('document.getElementById("partbig").hidden'), false);
  // a job saved by an older page (its plates read before colours were): opened again, its STEP is read again
  const db = (body) => ev(`new Promise((done, fail) => { const r = indexedDB.open("nest-bench"); r.onerror = fail; r.onsuccess = () => {
    const st = r.result.transaction("jobs", "readwrite").objectStore("jobs"); const all = st.getAll();
    all.onsuccess = () => { const jobs = all.result; ${body} }; }; })`);
  await sleep(1000);
  assert.equal(await db(`done(jobs.flatMap((j) => j.sources).filter((s) => s.kind === "step").map((s) => s.reader).join())`), "2");
  await db(`for (const j of jobs) for (const s of j.sources) if (s.kind === "step") { delete s.reader; st.put(j); } done(1);`);
  await send("Page.reload");
  await sleep(1500);
  const reread = await until(() => db(`done(jobs.flatMap((j) => j.sources).filter((s) => s.kind === "step").map((s) => s.reader ?? 1).join())`), (v) => v === "2", 30);
  assert.equal(reread, "2");
  assert.equal(await ev(`document.querySelectorAll("#partrows tr:not(.grouphead)").length`), 2);
  // the CNC demo: 6995's plates, its router, clamps and part-used sheet
  await ev('document.getElementById("jobnew").click()');
  await sleep(300);
  await ev(`document.querySelectorAll("#demos button")[0].click()`);
  await until(() => ev(`[document.getElementById("importing").hidden, document.getElementById("partsum").textContent].join("|")`), (v) => /^true\|\d+ parts?, /.test(v), 90);
  assert.equal(await text("partsum"), "17 parts, 17 copies to nest.");
  assert.equal(await ev(`[...document.querySelectorAll("#partrows tr.grouphead .fold")].map((b) => b.firstChild.nextSibling?.textContent ?? b.textContent).length`), 4);
  assert.equal(await ev(`document.getElementById("sw").value`), "609.6");
  assert.match(await text("holdnote"), /"Toe clamps \(demo\)" \(5 zones\)/);
  assert.match(await text("stocknote"), /"Leftover Aluminium, 6.35 mm \(demo\)" is the first of the Aluminium, 6.35 mm parts' sheets/);
  assert.deepEqual(errors, []);
  console.log("STEP browser test: passed");
} finally {
  ws?.close();
  chrome.kill();
  server.closeAllConnections();
  server.close();
  await sleep(300);
  rmSync(profile, { recursive: true, force: true });
}
