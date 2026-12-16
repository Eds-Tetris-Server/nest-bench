# OpenCascade for the browser

nest-bench's STEP bridge (`docs/STEP.md`) links OpenCascade (LGPL-2.1) built as static WebAssembly libraries.

- Source: OpenCascade V7_9_3 (the same as local-featurescript's `tools/build_occt.sh`).
- Compiler: Emscripten 7.0.5 (emsdk `latest` on 2026-12-16).
- Build: `build-occt-wasm.sh <OCCT source> <work dir>` with emsdk activated; about 8 minutes on 16 cores. Built on
  the workstation; the libraries are not in this repo (the bridge's .wasm will be, with this script to rebuild it).
