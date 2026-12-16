# STEP in and out

STEP needs a B-rep kernel: OpenCascade 7.9.3 (LGPL-2.1 with its exception), built to WebAssembly with a small C++
bridge of our own (`occt/`), served as `occt/nest-step.wasm` and loaded only when a STEP is first read or written, in a
worker of its own (`src/import/step/worker.ts`). About 19 MB, 4.7 MB as served compressed. Ready-made builds such as
occt-import-js only give meshes.

## In: plates as Sheet layout reads them

`src/import/step/rules.ts` is Nest's Sheet layout path (nest-pack `featurescript/`, Nest V30: `nestFlat` as drawn,
`nestShape`, `nestUpAny`, `nestMeasure`), ported line for line over the bridge's calls, which give what
local-featurescript's OpenCascade bridge gives (edge points by arc length, tight boxes, areas, centroids, edge
inertia, B-splines as `evApproximateBSplineCurve` makes them). So each solid comes out as Onshape's Sheet layout would
export it:

1. **Which side is down**: the largest planar face (ties: the normal pointing further down, then −Y, then −X).
2. **The frame, as drawn**: x is the reference direction square to up, the origin the tight box's low corner; w and h
   rounded up to the micrometre, t to the nearest.
3. **Outline and holes**: the loops of the faces lying at the bottom and at the top; the larger outer loop is the
   outline, the holes those that go through (a hole on the other side there too, the smaller of the two; or nothing
   of the part straight above it). A side sticking out between the two levels: the section at half the thickness.
   No valid level: the part's rectangle.
4. **May turn over** when every face lies flat at the bottom or the top, or stands upright.
5. **check**: Sheet layout's ten numbers (box, footprint area, its edges' count, length, middle and spread).

Every solid of the file is a part, named for its product; shells are listed as left out. One difference from Sheet
layout, by choice: Sheet layout makes each solid a part of its own (copies 1, ids "name", "name (2)"...), while
nest-bench counts plates that are the same as drawn as copies of one part (always: there is no setting). A copy
turned in the file is not the same as drawn (its w and h differ), so it is a part of its own.

### Checked against Sheet layout

Every STEP file in nest-pack's private data (183 files, 194 solids: robot plates from several teams, rounded and
stepped plates, pockets, splines, assemblies) was run through Sheet layout (master's featurescript on
local-featurescript's `fsrun`) and through nest-bench, and the exports compared: w, h, t to 2 µm, `up`, the check
within `nestCheckSame`'s tolerances, and each loop's entries (kinds, points to 5 µm, bulges, splines), or the loop as
drawn to 5 µm where the entries are cut up differently.

- 192 solids are the same.
- One differs: a pocket at the top over two equal through holes at the bottom. Sheet layout keeps only one of the two
  holes (`nestShape` takes the first hole of the other side that overlaps), and which one comes down to a tie in the
  last bit of their areas: Sheet layout keeps one, nest-bench the other. Both lose a hole; that is Nest's own rule.
- One file can't be run in local-featurescript (it stops in `evPlane`), so it has no reference.

## Out: one STEP of the nested job

Download → STEP (shown when a part comes from a STEP): an assembly named for the job, one assembly per sheet (its
stock, z 0 to its thickness, the parts in it, unless Stock is unticked; then its parts), each part a product placed
once per copy, in its colour from the file: the STEP's own solid moved into its frame, or a part drawn in 2D (DXF,
SVG) stood up to the plates' thickness. The placement is FORMAT.md's: flip (a half
turn about the upright line through the part's middle: x → w − x, z → t − z), turn, move; sheets side by side along x.

## The build

- `occt/build-occt-wasm.sh`: OpenCascade's static libraries for WebAssembly (about 8 minutes on 16 cores).
- `occt/build-bridge.sh`: the bridge (`occt/bridge/nest_step.cpp`) linked with them into `nest-step.mjs` and
  `nest-step.wasm`; copy both into `public/occt/`. Plain C exports and JSON, no `eval`, so the page's CSP holds.
- `npm test` (`test/step.test.ts`) and `npm run test:step` (in Chromium) draw plates, write them as STEP and read them
  back; `npm run test:firefox` reads one in Firefox.
