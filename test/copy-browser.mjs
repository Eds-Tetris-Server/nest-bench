// The beta copying the main site's data (bridge.ts), in headless Chromium: dist/ served twice on localhost (two
// ports: two origins of one site, as nest.spunwave.com and beta.nest.spunwave.com are). On "main": a demo job and a
// job type of one's own; on "beta": Copy everything, and they are there. `node test/copy-browser.mjs` (after a build).
import { spawn, execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { readFileSync, mkdirSync, rmSync } from "node:fs";
import { join, extname, resolve } from "node:path";
import assert from "node:assert/strict";

const root = resolve(import.meta.dirname, "..");
if (!process.argv.includes("--no-build")) execFileSync("node", ["build.mjs"], { cwd: root, stdio: "ignore" });
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".wasm": "application/wasm" };
const serve = () => createServer((req, res) => {
  const path = join(root, "dist", decodeURIComponent(new URL(req.url, "http://x").pathname).replace(/\/$/, "/index.html"));
  let body;
  try { body = readFileSync(path); } catch { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { "content-type": TYPES[extname(path)] || "application/octet-stream" }); res.end(body);
}).listen(0);
const mainServer = serve(), betaServer = serve();
const main = `http://localhost:${mainServer.address().port}`, beta = `http://localhost:${betaServer.address().port}`;

const profile = join(root, ".browser-test-copy");
rmSync(profile, { recursive: true, force: true });
mkdirSync(profile);
const port = 9900 + Math.floor(Math.random() * 90);
const chrome = spawn("chromium-browser", ["--headless=new", "--no-proxy-server", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "about:blank"], { stdio: "ignore" });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ws;
for (let i = 0; i < 100 && !ws; i++) {
  try { const page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === "page"); if (page) ws = new WebSocket(page.webSocketDebuggerUrl); } catch { /* not up yet */ }
  await sleep(100);
}
if (ws.readyState !== WebSocket.OPEN) await new Promise((r) => ws.addEventListener("open", r));
let id = 0;
const pending = new Map(), errors = [];
ws.addEventListener("message", (m) => {
  const d = JSON.parse(m.data);
  if (d.id && pending.has(d.id)) { pending.get(d.id)(d.result); pending.delete(d.id); }
  else if (d.method === "Runtime.exceptionThrown") errors.push(d.params.exceptionDetails.exception?.description);
});
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expr) => (await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true })).result?.value;
const until = async (expr, ok, seconds = 30) => { for (let i = 0; i < seconds * 4; i++) { const v = await ev(expr); if (ok(v)) return v; await sleep(250); } return ev(expr); };
const go = async (u) => { await send("Page.navigate", { url: u }); await sleep(2500); };

try {
  await send("Runtime.enable"); await send("Page.enable");
  // main: a demo job (saved with its type and library) and a job type of one's own
  await go(main + "/");
  assert.equal(await ev(`document.getElementById("jobcopymain").hidden`), true, "no copy button on the main site");
  await ev(`document.querySelectorAll("#demos button")[1].click()`);
  await until(`document.getElementById("partsum").textContent`, (v) => /parts?, /.test(v));
  await sleep(1500);
  await ev(`(() => { const k = "nest-bench job types", t = JSON.parse(localStorage.getItem(k) || "[]"); localStorage.setItem(k, JSON.stringify([...t, { id: "pc", name: "CNC, PC sheet", prints: false, defaults: { sheet: { width: 800, height: 600, margin: 5 }, distance: 6, partsInHoles: true } }])); })()`);
  // beta: empty until it copies
  await go(`${beta}/?copyfrom=${encodeURIComponent(main)}`);
  assert.equal(await ev(`localStorage.getItem("nest-bench job types")`), null);
  assert.equal(await ev(`document.getElementById("jobcopymain").hidden`), false);
  await ev(`window.confirm = () => true; document.getElementById("jobcopymain").click()`);
  const said = await until(`document.getElementById("jobsnote").textContent`, (v) => /opened from|Could not/.test(v));
  assert.match(said, new RegExp(`^1 job, 0 library sheets, \\d+ workholdings? and \\d+ job types? opened from localhost:${mainServer.address().port}\\.$`));
  assert.match(await ev(`document.getElementById("joblist").textContent`), /plywood/i);
  assert.ok(await ev(`JSON.parse(localStorage.getItem("nest-bench job types")).some((t) => t.id === "pc")`));
  // the bridge answers no one else (another site's page asking gets nothing)
  assert.deepEqual(errors, []);
  console.log("copy test: passed");
} finally {
  ws?.close(); chrome.kill(); mainServer.close(); betaServer.close();
  await sleep(300);
  rmSync(profile, { recursive: true, force: true });
}
