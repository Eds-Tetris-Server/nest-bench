# nest-bench

Make nesting jobs in the browser: import parts from DXF, SVG, STEP and 3D-print meshes (STL, OBJ, 3MF), set up the sheets,
nest them with [nest-pack](https://github.com/ItsJupiter21/nest-pack), and keep what you made.

On the web: https://itsjupiter21.github.io/nest-bench/

Work in progress.

- `src/import/`: the importers. DXF (lines, arcs, circles, polylines with bulges, splines, ellipses, blocks) and SVG
  (paths, shapes, groups, `<use>`, transforms) into nest-pack's `nest-layout 4` parts, exact: arcs stay arcs, Béziers
  become B-splines and ellipses rational splines. Pieces are joined into loops (ends within 5 µm by default), loops
  into parts with holes, and the same part drawn several times is counted as copies.
- `src/import/mesh.ts`: STL, OBJ and 3MF (with Bambu Studio / OrcaSlicer plates). Each body is laid flat by Nest's
  rules (largest flat face down, thickness, turned by its shape, outline from its bottom or top, holes only where they
  go through, turned over only when it is the same either side up); outlines are polygons.
- `src/import/step/`: STEP. Each solid read as Onshape's Sheet layout reads it (Nest's rules over OpenCascade built to
  WebAssembly, in a worker loaded only for a STEP), exact; a nest written back as a STEP assembly. `docs/STEP.md`.
- nest-pack is a dependency, pinned to a tag, used only through its stable API (its `API.md`).

- The page: `public/index.html` and `src/main.ts` (the review of each file, the part list, the sheet, the run, saved
  jobs in IndexedDB with backup files). `npm run build` bundles it with esbuild into `dist/`, nest-pack's worker as an
  entry of its own (`createWorker`), its engine in a chunk only the worker loads.
- The sheet library (`src/offcut.ts`): a sheet saved "as cut" keeps a rough outline of its used area (a staircase in
  bands across the sheet, a 40th of its short side) as one no-go zone, and a job can start on it.

```
npm install
npm test           # the importers, the job, the used area, in Node
npm run test:browser   # the page in headless Chromium: import, nest, save as cut, a job on the offcut
npm run test:firefox   # the page in headless Firefox: a 3MF, New, saved jobs, a backup out and in, a STEP
npm run test:step      # a STEP in headless Chromium: read, nested, written back as STEP
npm run typecheck
npm run serve      # http://localhost:8417/, rebuilt on every change
npm run build      # dist/: what GitHub Pages serves (.github/workflows/pages.yml builds it on every push to main)
```
