# GUI rework (later)

Jupiter's list for the page's rework. Until then, work goes to the fundamentals: import, export, saving.

- **Spunwave branding, subtle.** The brand kit is on the workstation (spunwave-brand). The site is likely to move to
  nest.spunwave.com.
- **Several panes, for large screens and real work:** parts, sheet and the nesting side by side rather than one long
  page. Nestbolt's and sparrow's sites already work this way.
- **Onshape's colours instead of the blue accent,** as in fs-gui. This is for the interface only: parts keep their
  own colours.
- **Isometric previews for mesh parts** (STL, OBJ, 3MF) in the review and the part list, not the view from above.
- **Sheet labels:** nest-pack's drawing writes "Sheet 1" in a size that fills a small sheet (a 100 mm bed). Draw our
  own labels, or ask nest-pack (through the parity session) to scale them.
- The nested sheets: draw the parts in their filament's colour and label each sheet with its material (nest-pack's
  `svg()` colours by part and writes "Sheet N"; `job.result.names` has each sheet's material).
