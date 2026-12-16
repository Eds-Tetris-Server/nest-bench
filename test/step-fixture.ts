// A STEP made here for the browser tests, with the OpenCascade module itself: an assembly of two plates, 6 mm thick:
// "bracket" (120 x 80, a corner rounded, a round hole and a slot) twice, moved, and "strip" (100 x 20) once.
import { writeFileSync } from "node:fs";

export async function writeStepFixture(path: string) {
  // @ts-expect-error: Emscripten's module has no types
  const m = await (await import("../public/occt/nest-step.mjs")).default();
  const answer = (p: number) => { const s = m.UTF8ToString(p); m._nb_free(p); const v = JSON.parse(s); if (v?.error) throw new Error(v.error); return v; };
  const call = (q: object) => { const t = JSON.stringify(q), n = m.lengthBytesUTF8(t) + 1, p = m._malloc(n); m.stringToUTF8(t, p, n); try { return answer(m._nb_call(p)); } finally { m._free(p); } };
  call({ op: "clearProducts" });
  call({ op: "extrude", t: 6, outline: [0, 0, 0, 120, 0, 0, 120, 70, Math.tan(Math.PI / 8), 110, 80, 0, 0, 80, 0],
    holes: [[30, 35, -1, 30, 45, -1], [70, 40, 0, 90, 40, -1, 90, 30, 0, 70, 30, -1]] });
  call({ op: "extrude", t: 6, outline: [0, 0, 0, 100, 0, 0, 100, 20, 0, 0, 20, 0], holes: [] });
  const I = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
  const job = { name: "plates", products: ["bracket", "strip"], sheets: [{ name: "plates", w: 0, h: 0, t: 0, at: I, placed: [
    { product: 0, name: "bracket 1", m: I },
    { product: 0, name: "bracket 2", m: [1, 0, 0, 300, 0, 1, 0, 0, 0, 0, 1, 0] },
    { product: 1, name: "strip 1", m: [1, 0, 0, 0, 0, 1, 0, 200, 0, 0, 1, 0] },
  ] }] };
  const t = JSON.stringify(job), n = m.lengthBytesUTF8(t) + 1, p = m._malloc(n);
  m.stringToUTF8(t, p, n);
  try { answer(m._nb_write(p)); } finally { m._free(p); }
  writeFileSync(path, m.HEAPU8.slice(m._nb_bytes(), m._nb_bytes() + m._nb_size()));
}
