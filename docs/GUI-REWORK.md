# GUI rework

- The desktop workspace keeps Parts, Layout and Sheet visible. Below 74 rem, Parts and Sheet share a sidebar.
  Choose Layout to hide the sidebar. Saved jobs and backups live in the header.
- The Spunwave seal, favicon and Instrument Sans are served locally. The font licence is in `public/font/OFL.txt`.
  Light and dark interface colours follow fs-gui. The nesting drawings keep their own part colours.
- `src/isometric.ts` renders STL, OBJ and 3MF triangles in the imported print orientation for review and part
  thumbnails. Nesting still uses the top-down outline.
- Live and finished sheets have HTML captions outside the SVG so their type stays legible at any bed size.
  The sheet viewer can display one sheet or all of them. The save-as-cut selector remains independent.
