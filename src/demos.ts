// Demos: a job each, with the machine (job type), workholding and part-used sheet it shows off. Their files are in
// public/demos/; what they add to this browser's job types and libraries is marked "(demo)", to delete like any other.
import type { JobType } from "./defaults.ts";
import { type Holding, circleItem, rectItem } from "./holding.ts";
import type { StockSheet } from "./store.ts";

export interface Demo {
  id: string;
  title: string;
  /** Its job's name. */
  job: string;
  files: string[];
  /** Its machine: a job type, added to this browser's when it isn't there. */
  type: JobType;
  holdings?: Holding[];
  leftovers?: StockSheet[];
  /** What to look at, in order. */
  tips: string[];
}

/** Inches in mm, rounded (24 × 25.4 is 609.5999… in floating point). */
const inch = (v: number) => Math.round(v * 25.4 * 1e6) / 1e6;

/** A router for 24 × 12 in sheets, with 6995's clearances (0.625" from the edge and between parts) and four toe clamps. */
const clamps: Holding = {
  id: "demo-toe-clamps", name: "Toe clamps (demo)", updated: 0,
  items: [rectItem(150, 0, 40, 30), rectItem(420, 0, 40, 30), rectItem(150, inch(12) - 30, 40, 30), rectItem(420, inch(12) - 30, 40, 30), circleItem(inch(12), inch(6), 12)],
};
const router: JobType = {
  id: "demo-router", name: "CNC router 24 × 12 in (demo)", prints: false, library: true, holdings: [clamps.id],
  defaults: { sheet: { width: inch(24), height: inch(12), margin: inch(0.625) }, distance: inch(0.625), partsInHoles: true },
};
/** The part-used aluminium: the left third cut, in steps. */
const leftover: StockSheet = {
  id: "demo-leftover-alu", name: "Leftover Aluminium, 6.35 mm (demo)", width: inch(24), height: inch(12), margin: inch(0.625),
  keepOut: [{ outline: [0, 0, 0, 240, 0, 0, 240, 120, 0, 190, 120, 0, 190, 220, 0, 150, 220, 0, 150, inch(12), 0, 0, inch(12), 0] }],
  used: 0.3, jobs: ["a demo"], updated: 0, material: "Aluminium", t: 6.35,
};
const laser: JobType = {
  id: "demo-laser", name: "Laser 600 × 400 plywood (demo)", prints: false, library: true,
  defaults: { sheet: { width: 600, height: 400, margin: 5 }, distance: 3, partsInHoles: true, grain: "width" },
};
const printer: JobType = {
  id: "demo-printer", name: "3D printer 256 mm (demo)", prints: true, library: false,
  defaults: { sheet: { width: 256, height: 256, margin: 1 }, distance: 5, partsInHoles: true },
};

export const DEMOS: Demo[] = [
  {
    id: "cnc", title: "CNC: an FRC robot's plates (STEP)", job: "6995's plates (demo)", files: ["6995-plates.step"],
    type: router, holdings: [clamps], leftovers: [leftover],
    tips: [
      "17 plates from one Onshape STEP, by team 6995. The reader lays each flat and finds its half pockets: those plates keep their pocketed side up (Allow flip off). Open the file's review to see what it found per plate.",
      "STEP files carry no material: it comes from the names (\"Plate, Alu, …\"). Each material and thickness is a group, nested on sheets of its own; the plastic Top Hardstop is one. Change a part's Material to move it to another group.",
      "The machine is a router for 24 × 12 in sheets, 0.625\" from the edge and between parts (Sheet). Its toe clamps are workholding: no-go zones on every sheet (Sheet → Workholding).",
      "The 6.35 mm aluminium starts on a part-used sheet from the Sheet library: its cut part is a no-go zone.",
      "Press Nest. Then Download → STEP: each sheet with its stock (the parts in it, in their colours from the file), as one file, one per group or one per sheet.",
    ],
  },
  {
    id: "laser", title: "Laser: plywood parts (DXF and SVG)", job: "Plywood parts (demo)", files: ["plywood-parts.dxf", "plywood-brackets.svg"],
    type: laser,
    tips: [
      "A DXF in mm with cut layers, and an SVG: the review shows each file's units, layers and the parts it makes. Two drawn brackets of the same shape are one part with 2 copies.",
      "The plywood's grain runs along the sheet's width: set a part's Rotation to \"with the grain\" to keep it so (the long rib, for one).",
      "Parts in holes: the disc and the small parts may go inside the ring.",
      "The parts are guessed to be wood (the files say plywood): set the group's Thickness, say 3 mm, and a sheet saved as cut keeps it.",
      "Press Nest, then Save the last sheet as cut: the Sheet library keeps the rest for the next job. Download → DXF for the laser.",
    ],
  },
  {
    id: "print", title: "3D printing: a slicer project (3MF)", job: "Printed parts (demo)", files: ["printed-parts.3mf"],
    type: printer,
    tips: [
      "A 3MF from a slicer: its bed is the sheet (its corner a no-go zone, as the slicer says), its filaments are the parts' materials, and each filament is nested on plates of its own.",
      "The same object placed several times is one part with copies. Prints are never turned over; set copies and rotation per part.",
      "Press Nest, then Download → 3MF plates: the nested plates go back into the project, ready to slice.",
    ],
  },
];
