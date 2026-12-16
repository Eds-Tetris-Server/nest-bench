// The STEP worker: OpenCascade (occt/, built to WebAssembly) reads the file, and Nest's rules (rules.ts) make each
// solid a part, as Sheet layout would. Run apart from the page: the module is big and a file can take seconds.
// Asked: { id, bytes } -> { id, plates } or { id, error }; { id, write } -> { id, bytes } or { id, error }.
import { type Call, exportPart, stepPart } from "./rules.ts";
import type { Plate, StepWrite } from "./index.ts";

interface Bridge {
  _malloc(n: number): number; _free(p: number): void; _nb_load(p: number, n: number): number; _nb_call(p: number): number; _nb_free(p: number): void;
  _nb_write(p: number): number; _nb_bytes(): number; _nb_size(): number;
  HEAPU8: Uint8Array; UTF8ToString(p: number): string; stringToUTF8(s: string, p: number, n: number): void; lengthBytesUTF8(s: string): number;
}

let bridge: Promise<Bridge> | undefined;
function load(): Promise<Bridge> {
  // the module's files carry this script's version, so a new build never pairs with an old .wasm
  const v = new URL(import.meta.url).search;
  const glue = new URL(`./occt/nest-step.mjs${v}`, import.meta.url).href;
  return (bridge ??= import(/* the module isn't bundled */ glue).then((m: { default: (o: object) => Promise<Bridge> }) =>
    m.default({ locateFile: (file: string) => new URL(`./occt/${file}${v}`, import.meta.url).href })));
}

function answer(m: Bridge, p: number) {
  const text = m.UTF8ToString(p);
  m._nb_free(p);
  const v = JSON.parse(text);
  if (v && typeof v === "object" && "error" in v && Object.keys(v).length === 1) throw new Error(String(v.error));
  return v;
}

function text(m: Bridge, s: string): number {
  const n = m.lengthBytesUTF8(s) + 1, p = m._malloc(n);
  m.stringToUTF8(s, p, n);
  return p;
}

async function read(bytes: Uint8Array): Promise<Plate[]> {
  const m = await load();
  const p = m._malloc(bytes.length);
  m.HEAPU8.set(bytes, p);
  let loaded: { bodies: { name: string; solid: boolean; colour?: string }[] };
  try { loaded = answer(m, m._nb_load(p, bytes.length)); } finally { m._free(p); }
  const call: Call = (q) => { const t = text(m, JSON.stringify(q)); try { return answer(m, m._nb_call(t)); } finally { m._free(t); } };
  const plates: Plate[] = [];
  let n = 0;
  loaded.bodies.forEach((body, s) => {
    const name = body.name || `Part ${n + 1}`;
    n++;
    const colour = body.colour ? { colour: body.colour } : {};
    if (!body.solid) { plates.push({ name, body: s, ...colour, error: "isn't a solid (a surface or a shell)" }); return; }
    try {
      const part = stepPart(call, s);
      if ("error" in part) { plates.push({ name, body: s, ...colour, error: part.error }); return; }
      const f = part.flat;
      plates.push({
        name, body: s, part: exportPart(part, name), exact: part.exact, facts: part.facts, ...colour,
        flat: { x: f.x, y: f.y, up: f.up, min: f.min },
      });
    } catch (e) {
      plates.push({ name, body: s, error: `couldn't be read (${(e as Error).message})` });
    }
  });
  return plates;
}

async function write(job: StepWrite): Promise<Uint8Array> {
  const m = await load();
  const call: Call = (q) => { const t = text(m, JSON.stringify(q)); try { return answer(m, m._nb_call(t)); } finally { m._free(t); } };
  call({ op: "clearProducts" });
  // the bridge numbers products as they come: file by file, then the drawn ones
  const index: number[] = [], names: string[] = [];
  const add = (i: number, made: { product: number }) => { index[i] = made.product; names[made.product] = job.products[i].name; };
  job.files.forEach((bytes, f) => {
    const p = m._malloc(bytes.length);
    m.HEAPU8.set(bytes, p);
    try { answer(m, m._nb_load(p, bytes.length)); } finally { m._free(p); }
    job.products.forEach((d, i) => { if ("file" in d && d.file === f) add(i, call({ op: "product", s: d.body, m: d.flat })); });
  });
  job.products.forEach((d, i) => { if (!("file" in d)) add(i, call({ op: "extrude", outline: d.outline, holes: d.holes, t: d.t, ...(d.colour ? { colour: d.colour } : {}) })); });
  const sheets = job.sheets.map((s) => ({ ...s, placed: s.placed.map((x) => ({ ...x, product: index[x.product] })) }));
  const t = text(m, JSON.stringify({ name: job.name, products: names, sheets }));
  try { answer(m, m._nb_write(t)); } finally { m._free(t); }
  return m.HEAPU8.slice(m._nb_bytes(), m._nb_bytes() + m._nb_size());
}

self.onmessage = async (e: MessageEvent) => {
  const { id, bytes, write: job } = e.data as { id: number; bytes?: Uint8Array; write?: StepWrite };
  try {
    if (job) {
      const out = await write(job);
      (self as unknown as Worker).postMessage({ id, bytes: out }, [out.buffer]);
    } else {
      (self as unknown as Worker).postMessage({ id, plates: await read(bytes!) });
    }
  } catch (err) {
    (self as unknown as Worker).postMessage({ id, error: (err as Error).message || String(err) });
  }
};
