# STEP in and out: the plan

Not built yet. STEP needs a B-rep kernel: OpenCascade (LGPL-2.1) compiled to WebAssembly, as a file of its own,
loaded only when a STEP is opened or written, replaceable as the LGPL asks. Ready-made builds such as occt-import-js
only give meshes, so this is a small build of our own: a C++ layer that hands back only what is listed below.

## In: plates from a STEP

The rules are Nest's (nest-pack `featurescript/nestCommon.fs` and `nestExternal.fs`), so a part comes out of
nest-bench as it would out of Onshape. The code is new; only the logic is kept.

1. **Bodies.** Every solid in the file is a part. Same thickness: within 10 µm (`NEST_SAME_THICKNESS`).
2. **Which side is down** (`nestUp`): the largest planar face goes down, so pockets face up; between faces of equal area
   (within 1e-6) the one whose normal points further down (then -Y, then -X) wins. A top face picked in the review
   overrides it. No planar face: not a plate, said in the review.
3. **Thickness** (`nestThickness`): the tight box along that normal.
4. **Its turn in the plane** (`nestFlat`): the candidate angles are those of the straight edges of the faces lying
   straight up or down, modulo 90° (none: every 5°). For each, the tight box; the part is turned to its box's long side
   along x (square: all four quarter turns), and the candidate that comes first by (box area, −width, centroid x,
   centroid y, with tolerances 1e-6·area, 1e-5·w, 1e-3·w) wins. So the result depends on the shape, not on how it
   lies in the file. With a grain edge: that edge along x, half turns only.
5. **Outline and holes** (`nestShape`): the loops of the faces lying flat at the bottom (z ≈ 0) and at the top
   (z ≈ t), each chained into loops, largest first, valid when the first holds all the others. The larger of the two
   outer loops is the outline, when it holds the other's box; otherwise (or with no valid level) the part's
   rectangle. A hole counts only when the other side has a hole there too (same box within `NEST_NEAR`, or one inside
   the other); the smaller of the two is the hole. Pockets are not holes.
6. **Edges exactly**: lines; circles and arcs as bulges; B-splines as they are (knots on 0 to 1, weights kept,
   periodic flag); everything in the flat frame, seen from above.
7. **May turn over** (`nestUpAny`): only when no top face was picked and every planar face lies at the bottom or the
   top or stands upright, and every curved face stands upright (its normal horizontal at 3 × 3 points).
8. **check**: `w,h,area` in micrometres and hundredths of mm², as Nest writes it.

Kept from the file per part: the transform from the file to the flat frame (step 4), so the layout can be applied
back to the 3D solids.

## Out: one STEP assembly of the nested job

The parts placed as the layout says, each sheet an assembly (a sheet body plus the placed parts, as instances of
one product per part), all sheets in one file. The placement per copy is: the part's flat transform, then
FORMAT.md's flip (a half turn about the upright line through its middle: x → w − x, z → t − z), turn and move,
then the sheet's own place. Parts from DXF or SVG are extruded to the job's thickness first.

## The build

- OpenCascade's version and options as local-featurescript's `tools/build_occt.sh` (the modules for STEP read and
  write, B-rep, geometry; no visualisation), with Emscripten.
- A C++ bridge: `readStep(bytes) → bodies` with planar faces (normal, origin, area), their edges (line, circle with
  its centre and axis, B-spline with its poles, weights and knots), tight boxes along a direction, centroids, and the
  tangent planes of curved faces at given parameters; `writeStep(assembly) → bytes`.
- Built on the workstation (heavy job), the .wasm committed or published as a release file, with its source and
  build script in this repo (LGPL: anyone can rebuild and replace it).
