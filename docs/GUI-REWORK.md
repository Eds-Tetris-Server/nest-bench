# GUI rework

- The desktop workspace keeps Parts, Layout and Sheet visible. Below 74 rem, Parts and Sheet share a sidebar.
  Choose Layout to hide the sidebar. Saved jobs and backups live in the header.
- The Spunwave seal, favicon and Instrument Sans are served locally. The font licence is in `public/font/OFL.txt`.
  Light and dark interface colours follow fs-gui. The nesting drawings keep their own part colours.
- `src/isometric.ts` renders STL, OBJ and 3MF triangles in the imported print orientation for review and part
  thumbnails. Nesting still uses the top-down outline.
- Live and finished sheets have HTML captions outside the SVG so their type stays legible at any bed size.
  The sheet viewer can display one sheet or all of them. The save-as-cut selector remains independent.

## Face controls

“This side up” assigns the face shown in the preview as the top. While assigned, “Allow flip” is off and disabled.
Clearing the assignment restores the previous flip permission. Both can be off. “Turn” controls rotation separately.

An importer can set `Shape.topAssigned` when it has oriented the part with a specific face up. Set `Shape.up` to
the flip permission to use when the assignment is cleared. Job edits override these defaults. Print meshes stay
fixed. Saved jobs and backups retain the assignment. The nest-layout format carries only the effective `up` value,
so importing a fixed layout alone leaves “Allow flip” off without assuming a specific face was assigned.

## Next: nested sheets by material

Draw the nested parts in their filament's colour and label each sheet with its material. nest-pack's `svg()` colours
by part; `job.result.names` has each sheet's material (when nested by material).

## Job types and groups (2026-12-16)

- Job types (`src/defaults.ts`): Laser cut, CNC, Printed, and any added with "New type…". Each type keeps defaults for
  what the files don't give (sheet, margin, gap, parts in holes, grain, sheet limit, groups apart), in this browser.
  The first file picks the type (prints: Printed; otherwise the cutting type used last); a 3MF's bed still sets the
  sheet size and no-go corner.
- Groups (`src/groups.ts`): parts of one material and thickness. The part list is headed by group, each group nests on
  its own sheets, and View offers each group's sheets as well as single sheets.
- Layout pane: Stop and View beside Nest; status, Save as cut and downloads in a fixed bar at the bottom.
- Sheet library: on or off per job type ("Sheet library for … jobs"; off for Printed by default: it hides the library,
  the starting sheet and Save as cut). Sheets of another size than the job's are greyed out and listed last.
- Logo: nest-bench's own mark (`public/logo/nest-bench.svg`, also the favicon): a lagoon sheet with an L plate and a disc
  nested in its corner, in the Spunwave colours. Footer: "nest-bench is [a spunwave project]" (Jupiter's by-spunwave artwork;
  the light version is the same with the lockup's ink and lagoon).
- A job nested by group is one nest-pack job per group. Its Job JSON and Layout JSON downloads are zips of one file per
  group, each as nest-pack takes it; the job files carry `job: { name, type, group }` (nest-pack ignores it). A zip that
  isn't a backup opens as its files, so the job zip opens back as one job, grouped again.
