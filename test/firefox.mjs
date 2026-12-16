// The page in headless Firefox (firefox), over WebDriver BiDi: a 3MF in, New, the saved jobs, a backup out and back in,
// then a STEP read (OpenCascade in its worker).
// `npm run test:firefox`; give a URL to try another copy of the page (the live site, say). Firefox differs from Chromium
// where it asks the user (storage kept for good) and in its downloads.
import { spawn, execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdirSync, rmSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, extname, resolve } from "node:path";
import assert from "node:assert/strict";
import { writeStepFixture } from "./step-fixture.ts";
const root = resolve(import.meta.dirname, "..");
let url = process.argv[2], server;
if (!url) {
  execFileSync("node", ["build.mjs"], { cwd: root, stdio: "ignore" });
  const TYPES = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".wasm": "application/wasm", ".css": "text/css", ".svg": "image/svg+xml", ".md": "text/plain" };
  server = createServer((req, res) => {
    const path = join(root, "dist", decodeURIComponent(new URL(req.url, "http://x").pathname).replace(/\/$/, "/index.html"));
    try { const body = readFileSync(path); res.writeHead(200, { "content-type": TYPES[extname(path)] || "application/octet-stream" }); res.end(body); }
    catch { res.writeHead(404); res.end(); }
  }).listen(0);
  url = `http://127.0.0.1:${server.address().port}/`;
}
const profile = join(root, ".browser-test-ff"); rmSync(profile, { recursive: true, force: true }); mkdirSync(profile);
const downloads = join(profile, "dl"); mkdirSync(downloads);
writeFileSync(join(profile, "user.js"), `user_pref("browser.download.dir", ${JSON.stringify(downloads)});\nuser_pref("browser.download.folderList", 2);\nuser_pref("browser.download.useDownloadDir", true);\nuser_pref("browser.download.always_ask_before_handling_new_types", false);\n`);
const port = 9400 + Math.floor(Math.random() * 500);
const ff = spawn("firefox", ["--headless", "--remote-debugging-port", String(port), "--profile", profile, "--no-remote"], { stdio: "ignore" });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ws;
for (let i = 0; i < 150 && !ws; i++) { await sleep(200); try { const w = new WebSocket(`ws://127.0.0.1:${port}/session`); await new Promise((ok, no) => { w.onopen = ok; w.onerror = no; }); ws = w; } catch {} }
let id = 0; const pending = new Map(), errors = [];
ws.onmessage = (m) => { const d = JSON.parse(m.data);
  if (d.id && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id); }
  else if (d.method === "log.entryAdded" && (d.params.level === "error" || d.params.level === "warn")) errors.push(`${d.params.level}: ${d.params.text}`); };
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
await send("session.new", { capabilities: {} });
await send("session.subscribe", { events: ["log.entryAdded"] });
const ctx = (await send("browsingContext.getTree", {})).result.contexts[0].context;
const ev = async (expression) => { const r = await send("script.evaluate", { expression, target: { context: ctx }, awaitPromise: true }); return r.result?.result?.value ?? r.result?.exceptionDetails?.text ?? r.error; };
async function upload(files) {
  const r = await send("script.evaluate", { expression: `document.getElementById("files")`, target: { context: ctx }, awaitPromise: false, resultOwnership: "root" });
  const done = await send("input.setFiles", { context: ctx, element: { sharedId: r.result.result.sharedId }, files });
  if (done.error) throw new Error(`input.setFiles: ${done.error} ${done.message ?? ""}`);
  await sleep(3000);
}
try {
  await send("browsingContext.navigate", { context: ctx, url, wait: "complete" }); await sleep(2500);
  await upload([join(root, "test/fixtures/two-plates.3mf")]);
  assert.equal(await ev(`document.getElementById("partsum").textContent`), "2 parts, 3 copies to nest.");
  await sleep(1500);
  await ev(`document.getElementById("newjob").click()`); await sleep(1500);
  assert.equal(await ev(`document.getElementById("jobname").value`), "New job", "New starts a new job");
  await ev(`document.getElementById("manage").click()`); await sleep(800);
  assert.match(await ev(`document.getElementById("joblist").textContent`), /two-plates/, "the first job was saved");
  // (a job type of one's own goes with the backup: gone from this browser, it comes back with it)
  await ev(`(() => { const k = "nest-bench job types", t = JSON.parse(localStorage.getItem(k) || "null") || []; localStorage.setItem(k, JSON.stringify([...t.filter((x) => x.id !== "pc"), { id: "pc", name: "CNC, PC sheet", prints: false, defaults: { sheet: { width: 800, height: 600, margin: 5 }, distance: 6, partsInHoles: true } }])); })()`);
  await ev(`document.getElementById("jobbackup").click()`); await sleep(2500);
  await ev(`localStorage.removeItem("nest-bench job types")`);
  const zip = readdirSync(downloads).find((n) => n.endsWith(".zip"));
  assert.ok(zip, "the backup was downloaded");
  const r = await send("script.evaluate", { expression: `document.getElementById("backupfile")`, target: { context: ctx }, awaitPromise: false, resultOwnership: "root" });
  await send("input.setFiles", { context: ctx, element: { sharedId: r.result.result.sharedId }, files: [join(downloads, zip)] });
  await sleep(3000);
  assert.match(await ev(`document.getElementById("jobsnote").textContent`), /^1 job, 0 library sheets, 0 workholdings and \d+ job types? opened from the backup\.$/);
  assert.ok(await ev(`JSON.parse(localStorage.getItem("nest-bench job types")).some((t) => t.id === "pc" && t.defaults.sheet.width === 800)`), "the job type came back");
  await ev(`document.getElementById("jobs").close(); document.getElementById("newjob").click()`); await sleep(1500);
  const step = join(profile, "plates.step");
  await writeStepFixture(step);
  await upload([step]);
  for (let i = 0; i < 100 && !/parts?, /.test(await ev(`document.getElementById("partsum").textContent`)); i++) await sleep(200);
  assert.equal(await ev(`document.getElementById("partsum").textContent`), "2 parts, 3 copies to nest.", "the STEP's plates");
  // saved with its plates: the job opens again without reading the file
  await sleep(1500);
  await send("browsingContext.reload", { context: ctx, wait: "complete" }); await sleep(2500);
  assert.equal(await ev(`document.getElementById("partsum").textContent`), "2 parts, 3 copies to nest.", "the STEP job after a reload");
  const mine = errors.filter((e) => !/downloadable font/.test(e));
  assert.deepEqual(mine, [], "no errors in the console");
  console.log("firefox test: passed");
} finally { ws.close(); ff.kill(); server?.close(); }
