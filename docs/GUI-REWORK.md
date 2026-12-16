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
