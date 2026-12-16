// STEP files, through the STEP worker (worker.ts): read into plates, and a nested job written as a STEP assembly.
// The worker and its OpenCascade module (about 19 MB, 4.7 MB as served) load only when a STEP is first read or written.
import type { Part } from "nest-pack";
import type { PlateFacts } from "./rules.ts";

/** A body of a STEP file: a part as Sheet layout would export it, or why it isn't one. */
export interface Plate {
  /** Its name in the file (the product's), or "Part n". */
  name: string;
  /** Its number among the file's bodies, as the worker reads them. */
  body: number;
  part?: Part;
  /** Its outline is the file's own (not the box: Sheet layout's rectangle when the shape can't be told). */
  exact?: boolean;
  /** From the file to the part's frame: p' = (x·p, y·p, up·p) − min, mm. */
  flat?: { x: number[]; y: number[]; up: number[]; min: number[] };
  /** What the reader found, for the review (plates read before this was kept have none). */
  facts?: PlateFacts;
  /** Its colour in the file (#rrggbb), for the previews. */
  colour?: string;
  error?: string;
}

/** A job to write as STEP: its products (each once), and per sheet the copies placed (3 x 4, rows x, y, z, mm). */
export interface StepWrite {
  products: ({ name: string; file: number; body: number; flat: number[] } | { name: string; outline: unknown[]; holes: unknown[][]; t: number; colour?: string })[];
  /** The STEP files the products come from, by number. */
  files: Uint8Array[];
  sheets: { name: string; w: number; h: number; t: number; at: number[]; placed: { product: number; name: string; m: number[] }[] }[];
  name: string;
}

let worker: Worker | undefined;
let next = 1;
let loaded = false;

/** The STEP reader has answered once (its module is downloaded and compiled). */
export function stepLoaded(): boolean { return loaded; }
const waiting = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();

function ask<T>(message: object, transfer: Transferable[] = []): Promise<T> {
  if (!worker) {
    // the page's version, when the build gave it one (main.ts does the same for nest-pack's worker)
    worker = new Worker(new URL(`./step.js${new URL(import.meta.url).search}`, import.meta.url), { type: "module" });
    worker.onmessage = (e: MessageEvent) => {
      const w = waiting.get(e.data.id);
      if (!w) return;
      waiting.delete(e.data.id);
      loaded = true;
      if (e.data.error) w.reject(new Error(e.data.error)); else w.resolve(e.data);
    };
    worker.onerror = (e) => {
      e.preventDefault();
      const err = new Error(`The STEP reader couldn't start${e.message ? ` (${e.message})` : ""}.`);
      for (const w of waiting.values()) w.reject(err);
      waiting.clear();
      worker?.terminate();
      worker = undefined;
    };
  }
  const id = next++;
  return new Promise<T>((resolve, reject) => {
    waiting.set(id, { resolve: resolve as (v: unknown) => void, reject });
    worker!.postMessage({ id, ...message }, transfer);
  });
}

/** A STEP file's bodies as plates. */
export async function readStep(bytes: Uint8Array): Promise<Plate[]> {
  return (await ask<{ plates: Plate[] }>({ bytes: bytes.slice() })).plates;
}

/** A nested job as one STEP file. */
export async function writeStep(job: StepWrite): Promise<Uint8Array> {
  return (await ask<{ bytes: Uint8Array }>({ write: job })).bytes;
}

/** A plate's move from the file to its frame, 3 x 4 (rows x, y, z): p' = (x·p, y·p, up·p) − min. */
export function flatMatrix(f: NonNullable<Plate["flat"]>): number[] {
  return [...f.x, -f.min[0], ...f.y, -f.min[1], ...f.up, -f.min[2]];
}

/**
 * A copy's move from its part's frame onto its sheet, 3 x 4: flip (a half turn about the upright line through the
 * part's middle: x → w − x, z → t − z), turn, move, as FORMAT.md places a part.
 */
export function placeMatrix(pl: { x: number; y: number; angle?: number; flip?: boolean }, w: number, t: number): number[] {
  const a = ((pl.angle ?? 0) * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  const f = pl.flip ? -1 : 1, fx = pl.flip ? w : 0, fz = pl.flip ? t : 0;
  return [c * f, -s, 0, c * fx + pl.x, s * f, c, 0, s * fx + pl.y, 0, 0, f, fz];
}

export const isStep = (name: string) => /\.(step|stp)$/i.test(name);
