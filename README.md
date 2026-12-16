# nest-bench

Make nesting jobs in the browser: import parts from DXF and SVG, set up the sheets, nest them with
[nest-pack](https://github.com/ItsJupiter21/nest-pack), and keep what you made.

Work in progress.

- `src/import/`: the importers. DXF (lines, arcs, circles, polylines with bulges, splines, ellipses, blocks) and SVG
  (paths, shapes, groups, `<use>`, transforms) into nest-pack's `nest-layout 4` parts, exact: arcs stay arcs, Béziers
  become B-splines and ellipses rational splines. Pieces are joined into loops (ends within 5 µm by default), loops
  into parts with holes, and the same part drawn several times is counted as copies.
- nest-pack is a dependency, pinned to a tag, used only through its stable API (its `API.md`).

```
npm install
npm test           # the importers, in Node
npm run typecheck
```
