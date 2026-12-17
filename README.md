# nest-bench

Make nesting jobs in the browser: import parts from DXF, SVG, STEP and 3D-print meshes (STL, OBJ, 3MF), set up the
sheets, nest them with [nest-pack](https://github.com/ItsJupiter21/nest-pack), and take the result back out. Everything
stays in your browser.

On the web: https://nest.spunwave.com, built from `main` (the beta, built from `beta`: https://beta.nest.spunwave.com).

## What the page does

- **Parts:** drop or open files (a zip of them too). Each file gets a review: its preview, layers, units, joins and
  repairs (a STEP: its bodies). The same part drawn several times counts as copies of one part. In the part list: copies,
  which face up and whether it may be turned over, its rotation, or leave it out; parts too big for the sheet are
  marked red. Parts are grouped by material and thickness: each group's heading sets them for all its parts, and a
  part's own Material field moves it to another group. A part's material is the file's (a 3MF's filament), else what
  its name says ("Plate, Alu, Gearbox": Aluminium; STEP files from Onshape carry no material); a STEP plate's
  thickness is its own.
- **Demos:** on an empty job, "Or try a demo": a CNC job of FRC team 6995's robot plates (one Onshape STEP) on a
  24 × 12 in router with toe clamps and a part-used aluminium sheet; plywood parts on a laser with grain (DXF and SVG);
  a slicer project with two filaments (3MF). Each adds its machine (a job type), workholding and sheets, marked
  "(demo)", and shows notes on what to look at. Files in `public/demos/` (`test/make-demo-3mf.mjs` makes the 3MF).
- **Job types:** Laser cut, CNC, Printed, and your own. Each keeps the defaults for what the files don't say (sheet,
  margin, gap...). A job's type is guessed from its first file; a slicer 3MF's bed sets the sheet.
- **Sheet:** size, margin, gap, parts in holes, and each material and thickness on its own sheets (a 3MF's filaments,
  a STEP's plate thicknesses). The sheet library keeps sheets saved "as cut", and a job can start on any of them (each
  with the parts of its material and thickness). The workholding library keeps clamps, screws and fixtures for good,
  for any material: no-go zones on every sheet, from a DXF or SVG (a shape on a layer named "sheet" sets the corner)
  or typed in; a job type can start its jobs with some.
- **Keep free** (a sheet option): the side of the last sheet (right, left, top or bottom) kept clear for parts added
  later: nest-pack packs that sheet against the other side (`settings.freeSide`); earlier sheets are filled as ever.
  Automatic: nest-pack picks. Kept with a job type's defaults, so a type can open every Onshape link with it.
- **Units:** every length typed in has a unit menu beside it (mm, cm, m, in, ft), and takes a unit typed with the
  number ("24 in", 1/4", "610 mm") whatever the menu says. The Units window (top right) sets them all in one place,
  each on its own, and the units lengths are shown in (part sizes, sheet sizes, the cutting saved); All mm, All
  inches, or back to the defaults (mm; thickness "auto": 1/4" or mm). Kept in this browser and in the backup; jobs keep mm.
- **Kerf** (a sheet option, for cutting): the cut's width. The DXF then draws the cut paths: each outline half the
  kerf outside its part and each hole half the kerf inside it, outside corners rounded, so a laser's parts come out
  true (untick "Cut paths" by the DXF button for the parts' own lines, for CAM that offsets the tool itself). 0: the
  lines as drawn.
- **Common-line cutting** (a sheet option, for cutting): straight edges of two parts are lined up a kerf apart so one
  cut does both. The DXF draws each shared cut once, on its own layer (`COMMON`), and leaves it out of the parts'
  outlines.
- **Layout:** Nest runs until you press Stop, trying better layouts as it goes. Out of it: DXF, STEP (an assembly of
  the plates on their sheets), 3MF plates (back into the 3MF it came from), the job JSON and the layout JSON.
- **Saved jobs:** kept in the browser (IndexedDB), with a backup file of all jobs (a zip) to download and open again.
  Browsers may clear their storage, so keep a backup.

## The code

- `src/import/`: the importers.
  - DXF (lines, arcs, circles, polylines with bulges, splines, ellipses, blocks) and SVG (paths, shapes, groups,
    `<use>`, transforms) into nest-pack's `nest-layout 4` parts, exact: arcs stay arcs, Béziers become B-splines and
    ellipses rational splines. Pieces are joined into loops (ends within 5 µm by default), loops into parts with holes.
  - `mesh.ts`: STL, OBJ and 3MF (with Bambu Studio / OrcaSlicer plates). Each body is laid flat by Nest's rules
    (largest flat face down, thickness, turned by its shape, outline from its bottom or top, holes only where they go
    through, turned over only when it is the same either side up); outlines are polygons.
  - `step/`: STEP. Each solid read as Onshape's Sheet layout reads it (Nest's rules over OpenCascade built to
    WebAssembly, in a worker loaded only for a STEP), exact. See `docs/STEP.md`.
- `src/export/threemf.ts`: a nest written back into its 3MF, a build plate per sheet. A nest as STEP is written by the
  STEP worker.
- `src/job.ts`: a job (its files, the choices in their review, changes to parts, the sheet) and the nest-layout export
  made from it. `src/groups.ts`: each material and thickness nested on its own sheets. `src/defaults.ts`: job types.
- `src/offcut.ts`: the sheet library. A sheet saved "as cut" keeps a rough outline of its used area (a staircase in
  bands across the sheet, a 40th of its short side) as one no-go zone.
- `src/store.ts`, `src/backup.ts`: saved jobs (each file kept once, by its SHA-256) and the backup zip.
- The page: `public/index.html` and `src/main.ts`. `npm run build` bundles it with esbuild into `dist/`: nest-pack's
  worker as an entry of its own (`createWorker`), its engine in a chunk only the worker loads, and the STEP worker with
  its OpenCascade module (`public/occt/`, built by the scripts in `occt/`), loaded only for a STEP.
- nest-pack is a dependency, pinned to a tag, used only through its stable API (its `API.md`).

```
npm install
npm test               # the importers, the job, the used area, STEP in and out, in Node
npm run test:browser   # the page in headless Chromium: import, nest, save as cut, a job on the offcut
npm run test:firefox   # the page in headless Firefox: a 3MF, New, saved jobs, a backup out and in, a STEP
npm run test:step      # a STEP in headless Chromium: read, nested, written back as STEP
npm run typecheck
npm run serve          # http://localhost:8417/, rebuilt on every change
npm run build          # dist/: the site (see Deploys)
```

Licences: nest-bench is MIT. What it bundles (nest-pack and its engine, OpenCascade under the LGPL 2.1 with its
exception, and the rest) is listed in the THIRD-PARTY.md the build writes into `dist/`.

## Deploys

- `main` is the site, https://nest.spunwave.com. `beta` is a second copy to try changes on before they go to `main`,
  https://beta.nest.spunwave.com (kept out of search engines).
- A push to `main` or `beta` deploys it: `.github/workflows/deploy.yml` runs the typecheck and tests, builds `dist/` and
  pushes it as the one-commit branch `site-main` or `site-beta` (not to be pushed by hand). The spunwave server checks
  those branches every minute and switches to a new build at once, so a push is live within about two minutes. A build
  whose tests fail is not published. `/SOURCE_COMMIT` on each site gives the commit it was built from.
- Rollback: revert the commit and push, or on the server `nest-pull rollback main` (or `beta`), which serves the build
  before it until the next push. `nest-pull list` shows the last five builds.
- `.github/workflows/pages.yml` also still publishes `main` on GitHub Pages (https://itsjupiter21.github.io/nest-bench/).
  This fork (Eds-Tetris-Server) publishes its `main` there too: https://eds-tetris-server.github.io/nest-bench/, with
  nest-pack from the fork's Keep free commit and without the visit counter.
