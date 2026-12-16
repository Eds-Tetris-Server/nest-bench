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
function load(bytes: Uint8Array): { bodies: { name: string; solid: boolean; colour?: string }[] } {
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
  // the stock is the sheet the plate is cut from: z 0 to 6, the plate in it
  const stock = call({ op: "box", s: 0, o: [0, 0, 0], x: [1, 0, 0], z: [0, 0, 1] });
  near(stock.min[2], 0); near(stock.max[2], 6); near(stock.min[1], 700); near(stock.max[1], 1300);
});

test("each copy lands where the layout puts it (FORMAT.md's placePoint), from a STEP's own located solids", async () => {
  const { writeStepFixture } = await import("./step-fixture.ts");
  const { flatMatrix, placeMatrix } = await import("../src/import/step/index.ts");
  const { mkdtempSync, readFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const file = join(mkdtempSync(join(tmpdir(), "nest-step-")), "plates.step");
  await writeStepFixture(file);
  const read = load(readFileSync(file));
  // the fixture's bodies: bracket at the origin, bracket moved, strip moved: each with its frame from the rules
  const plates = read.bodies.map((b, s) => { const p = stepPart(call, s); assert.ok(!("error" in p)); return { name: b.name, p, flat: flatMatrix(p.flat) }; });
  call({ op: "clearProducts" });
  plates.forEach((pl, s) => call({ op: "product", s, m: pl.flat }));
  // FORMAT.md: X = flip ? w − x : x, then turned by angle about (0, 0), then moved by (x, y)
  const placePoint = (q: { x: number; y: number }, w: number, at: { x: number; y: number; angle: number; flip: boolean }) => {
    const X = at.flip ? w - q.x : q.x, a = (at.angle * Math.PI) / 180;
    return { x: at.x + X * Math.cos(a) - q.y * Math.sin(a), y: at.y + X * Math.sin(a) + q.y * Math.cos(a) };
  };
  const placed: { product: number; name: string; m: number[]; box: number[]; hole?: { x: number; y: number } }[] = [];
  let k = 0;
  for (const angle of [0, 90, 180, 270]) for (const flip of [false, true]) {
    const s = k % plates.length, { p } = plates[s], w = p.w / 1000, h = p.h / 1000, t = p.t / 1000;
    const at = { x: 200 + 250 * (k % 4), y: 200 + 250 * Math.floor(k / 4), angle, flip };
    const corners = [[0, 0], [w, 0], [w, h], [0, h]].map(([x, y]) => placePoint({ x, y }, w, at));
    placed.push({ product: s, name: `copy ${k}`, m: placeMatrix(at, w, t),
      box: [Math.min(...corners.map((c) => c.x)), Math.min(...corners.map((c) => c.y)), Math.max(...corners.map((c) => c.x)), Math.max(...corners.map((c) => c.y)), t],
      // the bracket's round hole (d 10 at 30, 40 as drawn): where a flip shows
      ...(plates[s].name === "bracket" ? { hole: placePoint({ x: 30, y: 40 }, w, at) } : {}) });
    k++;
  }
  const bytes = write({ name: "test", products: plates.map((pl) => pl.name), sheets: [{ name: "Sheet 1", w: 0, h: 0, t: 0, at: I, placed }] });
  const back = load(bytes);
  assert.equal(back.bodies.length, placed.length);
  back.bodies.forEach((b, s) => {
    const box = call({ op: "box", s, o: [0, 0, 0], x: [1, 0, 0], z: [0, 0, 1] });
    const want = placed[s].box;
    const got = [box.min[0], box.min[1], box.max[0], box.max[1], box.max[2] - box.min[2]];
    want.forEach((v, i) => near(got[i], v, 0.01));
    near(box.min[2], 0, 1e-6);
    const hole = placed[s].hole;
    if (hole) near(call({ op: "lineDistance", s, p: [hole.x, hole.y, 0], d: [0, 0, 1] }), 5, 0.01);
  });
  assert.equal(placed.filter((x) => x.hole).length, 6);
});

test("a body's colour in the file is read (for the previews); a body without one has none", () => {
  call({ op: "clearProducts" });
  call({ op: "extrude", outline, holes: [], t: 6 });
  const plain = new TextDecoder().decode(write({ name: "test", products: ["plate"], sheets: [{ name: "Sheet 1", w: 0, h: 0, t: 0, at: I, placed: [{ product: 0, name: "plate 1", m: I }] }] }));
  assert.equal(load(new TextEncoder().encode(plain)).bodies[0].colour, undefined);
  // the styling Onshape writes: a colour on the solid, through a presentation representation in the shape's context
  const brep = plain.match(/#(\d+)\s*=\s*MANIFOLD_SOLID_BREP/)![1];
  const context = plain.match(/ADVANCED_BREP_SHAPE_REPRESENTATION\('[^']*',\s*\([^)]*\),\s*#(\d+)\)/)![1];
  const styled = [
    "#90001=COLOUR_RGB('',0.556862745098039,0.749019607843137,0.168627450980392);",
    "#90002=FILL_AREA_STYLE_COLOUR('',#90001);", "#90003=FILL_AREA_STYLE('',(#90002));", "#90004=SURFACE_STYLE_FILL_AREA(#90003);",
    "#90005=SURFACE_SIDE_STYLE('',(#90004));", "#90006=SURFACE_STYLE_USAGE(.BOTH.,#90005);", "#90007=PRESENTATION_STYLE_ASSIGNMENT((#90006));",
    `#90008=STYLED_ITEM('',(#90007),#${brep});`,
    `#90009=MECHANICAL_DESIGN_GEOMETRIC_PRESENTATION_REPRESENTATION('',(#90008),#${context});`,
  ].join("\n");
  const coloured = plain.replace(/\nENDSEC;\s*END-ISO-10303-21;\s*$/, `\n${styled}\nENDSEC;\nEND-ISO-10303-21;\n`);
  assert.notEqual(coloured, plain);
  assert.equal(load(new TextEncoder().encode(coloured)).bodies[0].colour, "#8ebf2b");
});

test("colours go out with the parts: a STEP body's, read back, and a drawn part's", () => {
  call({ op: "clearProducts" });
  call({ op: "extrude", outline, holes: [], t: 6, colour: "#8ebf2b" });
  const once = load(write({ name: "test", products: ["green"], sheets: [{ name: "Sheet 1", w: 0, h: 0, t: 0, at: I, placed: [{ product: 0, name: "green 1", m: I }] }] }));
  assert.equal(once.bodies[0].colour, "#8ebf2b");
  // read, then written again from the file's body: the colour carries over
  call({ op: "clearProducts" });
  call({ op: "product", s: 0, m: I });
  const twice = load(write({ name: "test", products: ["green"], sheets: [{ name: "Sheet 1", w: 0, h: 0, t: 0, at: I, placed: [{ product: 0, name: "green 1", m: I }] }] }));
  assert.equal(twice.bodies[0].colour, "#8ebf2b");
});
