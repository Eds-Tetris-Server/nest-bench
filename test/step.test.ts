// STEP in and out through the OpenCascade module (public/occt/) and Nest's rules: plates drawn here are stood up,
// written as STEP, and read back as Sheet layout would read them. (Nest's own parity with Sheet layout is checked
// against Onshape-made files outside this repo: docs/STEP.md.)
import { test } from "node:test";
import assert from "node:assert/strict";
import { type Call, type StepPart, exportPart, stepPart } from "../src/import/step/rules.ts";

type Bridge = Record<string, any>;
// @ts-expect-error: Emscripten's module has no types
const nestStep = (await import("../public/occt/nest-step.mjs")).default as () => Promise<Bridge>;
const m = await nestStep();

function answer(p: number) {
  const s = m.UTF8ToString(p);
  m._nb_free(p);
  const v = JSON.parse(s);
  if (v && v.error) throw new Error(v.error);
  return v;
}
function text(s: string) { const n = m.lengthBytesUTF8(s) + 1, p = m._malloc(n); m.stringToUTF8(s, p, n); return p; }
const call: Call = (q) => { const p = text(JSON.stringify(q)); try { return answer(m._nb_call(p)); } finally { m._free(p); } };
function load(bytes: Uint8Array): { bodies: { name: string; solid: boolean }[] } {
  const p = m._malloc(bytes.length);
  m.HEAPU8.set(bytes, p);
  try { return answer(m._nb_load(p, bytes.length)); } finally { m._free(p); }
}
function write(job: object): Uint8Array {
  const p = text(JSON.stringify(job));
  try { answer(m._nb_write(p)); } finally { m._free(p); }
  return m.HEAPU8.slice(m._nb_bytes(), m._nb_bytes() + m._nb_size());
}

const I = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
const near = (a: number, b: number, tol = 0.002) => assert.ok(Math.abs(a - b) <= tol, `${a} is not ${b} (±${tol})`);

// 120 x 80, one corner rounded (r 10), a round hole (d 10) and a slot; 6 thick
const outline = [0, 0, 0, 120, 0, 0, 120, 70, Math.tan(Math.PI / 8), 110, 80, 0, 0, 80, 0];
const round = [30, 35, -1, 30, 45, -1];
const slot = [70, 40, 0, 90, 40, -1, 90, 30, 0, 70, 30, -1];

let firstPart: StepPart | undefined;

test("a plate drawn, written as STEP and read back is the same plate", () => {
  call({ op: "clearProducts" });
  call({ op: "extrude", outline, holes: [round, slot], t: 6 });
  const bytes = write({ name: "test", products: ["plate"], sheets: [{ name: "Sheet 1", w: 0, h: 0, t: 0, at: I, placed: [{ product: 0, name: "plate 1", m: I }] }] });
  assert.match(new TextDecoder().decode(bytes.subarray(0, 100)), /^ISO-10303-21;/);
  const read = load(bytes);
  assert.equal(read.bodies.length, 1);
  assert.equal(read.bodies[0].name, "plate");
  const part = stepPart(call, 0);
  assert.ok(!("error" in part));
  firstPart = part;
  const p = exportPart(part, "plate");
  near(p.w, 120); near(p.h, 80); near(p.t!, 6);
  assert.equal(p.up, "any");
  assert.equal(part.exact, true);
  assert.equal(p.holes?.length, 2);
  // lines and the rounded corner: 5 entries, one an arc of a quarter turn
  assert.equal(p.outline.length, 15);
  assert.equal(p.outline.filter((e, i) => i % 3 === 2 && typeof e === "number" && Math.abs(Math.abs(e) - Math.tan(Math.PI / 8)) < 1e-6).length, 1);
  // check: 120 x 80 µm, footprint area less the holes, in hundredths of mm²
  const area = 120 * 80 - (100 - Math.PI * 25) - Math.PI * 25 - (20 * 10 + Math.PI * 25);
  const [w, h, a] = p.check.split(",").map(Number);
  assert.equal(w, 120000); assert.equal(h, 80000);
  near(a / 100, area, 0.01);
});

test("a plate placed turned and flipped in a sheet reads back the same", () => {
  call({ op: "clearProducts" });
  call({ op: "extrude", outline, holes: [round, slot], t: 6 });
  // turned a quarter, flipped (x -> w - x, z -> t - z), moved; the sheet itself moved too
  const flip = [-1, 0, 0, 120, 0, 1, 0, 0, 0, 0, -1, 6];
  const quarter = [0, -1, 0, 300, 1, 0, 0, 50, 0, 0, 1, 0];
  const mul = (a: number[], b: number[]) => {
    const o: number[] = [];
    for (let r = 0; r < 3; r++) for (let c = 0; c < 4; c++) {
      let s = c === 3 ? a[r * 4 + 3] : 0;
      for (let k = 0; k < 3; k++) s += a[r * 4 + k] * b[k * 4 + c];
      o.push(s);
    }
    return o;
  };
  const bytes = write({
    name: "test", products: ["plate"],
    sheets: [{ name: "Sheet 1", w: 1000, h: 600, t: 6, at: [1, 0, 0, 0, 0, 1, 0, 700, 0, 0, 1, 0], placed: [{ product: 0, name: "plate 1", m: mul(quarter, flip) }] }],
  });
  const read = load(bytes);
  assert.deepEqual(read.bodies.map((b) => b.name), ["Sheet 1 stock", "plate"]);
  const part = stepPart(call, 1);
  assert.ok(!("error" in part));
  const p = exportPart(part, "plate");
  // as drawn (Sheet layout's frame keeps the file's turn): standing the other way now
  near(p.w, 80); near(p.h, 120); near(p.t!, 6);
  assert.equal(p.holes?.length, 2);
  assert.equal(p.check.split(",").slice(2, 5).join(), exportPart(firstPart!, "plate").check.split(",").slice(2, 5).join());
  // the plate's top is at z = 6 above the sheet moved by 700 in y: (300 - y, x + 50 + 700, 6 - z) for the drawn (x, y, z)
  const box = call({ op: "box", s: 1, o: [0, 0, 0], x: [1, 0, 0], z: [0, 0, 1] });
  near(box.min[0], 220); near(box.max[0], 300); near(box.min[1], 750); near(box.max[1], 870); near(box.min[2], 0); near(box.max[2], 6);
});
