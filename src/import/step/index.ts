// STEP files, through the STEP worker (worker.ts): read into plates, and a nested job written as a STEP assembly.
// The worker and its OpenCascade module (about 19 MB, 4.7 MB as served) load only when a STEP is first read or written.
import type { Part } from "nest-pack";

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
  error?: string;
}

/** A job to write as STEP: its products (each once), and per sheet the copies placed (3 x 4, rows x, y, z, mm). */
export interface StepWrite {
  products: ({ name: string; file: number; body: number; flat: number[] } | { name: string; outline: unknown[]; holes: unknown[][]; t: number })[];
  /** The STEP files the products come from, by number. */
  files: Uint8Array[];
  sheets: { name: string; w: number; h: number; t: number; at: number[]; placed: { product: number; name: string; m: number[] }[] }[];
  name: string;
}

let worker: Worker | undefined;
let next = 1;
const waiting = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();

function ask<T>(message: object, transfer: Transferable[] = []): Promise<T> {
  if (!worker) {
    // the page's version, when the build gave it one (main.ts does the same for nest-pack's worker)
    worker = new Worker(new URL(`./step.js${new URL(import.meta.url).search}`, import.meta.url), { type: "module" });
    worker.onmessage = (e: MessageEvent) => {
      const w = waiting.get(e.data.id);
      if (!w) return;
      waiting.delete(e.data.id);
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

export const isStep = (name: string) => /\.(step|stp)$/i.test(name);
