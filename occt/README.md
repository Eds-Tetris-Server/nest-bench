# OpenCascade for the browser

nest-bench's STEP reader and writer (`docs/STEP.md`): OpenCascade (LGPL-2.1 with Open CASCADE's exception, texts in
`licenses/`) built as static WebAssembly libraries, and linked with the bridge in `bridge/` into
`public/occt/nest-step.{mjs,wasm}`. To change the bridge or OpenCascade, build both again and replace those two files.

- Source: OpenCascade V7_9_3 (the same as local-featurescript's `tools/build_occt.sh`).
- Compiler: Emscripten 7.0.5 (emsdk `latest` on 2026-12-16), activated with `source <emsdk>/emsdk_env.sh`.
- `build-occt-wasm.sh <OCCT source> <work dir>`: the libraries into `<work dir>/occt-wasm`; about 8 minutes on 16
  cores. Built on the workstation; the libraries are not in this repo.
- `build-bridge.sh <work dir> <out dir>`: the bridge linked with them, in a few seconds. `-O2` by default (`OPT=-Oz`
  makes it 15% smaller and twice as slow).
- The bridge: `nb_load(bytes, n)` reads a STEP (its solids, then the shells outside a solid, each with its product's
  name and its colour, when the file gives one); `nb_call(json)` answers one request about them (topology, boxes, edges, areas, a cut...); `nb_write(json)`
  writes the products made by `product` and `extrude` calls as one assembly (`nb_bytes`, `nb_size`). Answers are JSON,
  freed with `nb_free`.
