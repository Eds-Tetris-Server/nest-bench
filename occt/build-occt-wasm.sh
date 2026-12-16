#!/usr/bin/env bash
# OpenCascade (LGPL-2.1) built as static WebAssembly libraries with Emscripten, for nest-bench's STEP bridge.
# Usage: build-occt-wasm.sh <OCCT source, V7_9_3> <work dir>
# Needs emsdk activated (source ~/emsdk/emsdk_env.sh). Runs at nice 19. Out: <work dir>/occt-wasm (headers + .a).
set -euo pipefail
src=$1 work=$2
# the source's own path out of the build (OpenCascade's asserts name their files): occt/src/...
map="-ffile-prefix-map=$(cd "$src" && pwd)=occt"
jobs=${OCCT_BUILD_JOBS:-$(nproc)}
[[ "$(git -C "$src" describe --tags 2>/dev/null || true)" == V7_9_3* ]] || echo "warning: $src is not tagged V7_9_3" >&2
mkdir -p "$work"
emcmake cmake -S "$src" -B "$work/build" -G Ninja \
  -DCMAKE_BUILD_TYPE=Release -DCMAKE_INSTALL_PREFIX="$work/occt-wasm" \
  -DBUILD_LIBRARY_TYPE=Static -DBUILD_USE_PCH=OFF -DBUILD_DOC_Overview=OFF \
  -DBUILD_MODULE_Draw=OFF -DBUILD_MODULE_DETools=OFF \
  -DBUILD_MODULE_FoundationClasses=ON -DBUILD_MODULE_ModelingData=ON -DBUILD_MODULE_ModelingAlgorithms=ON \
  -DBUILD_MODULE_DataExchange=ON -DBUILD_MODULE_ApplicationFramework=ON -DBUILD_MODULE_Visualization=ON \
  -DUSE_OPENGL=OFF -DUSE_GLES2=OFF -DUSE_FREETYPE=OFF -DUSE_FREEIMAGE=OFF -DUSE_FFMPEG=OFF -DUSE_OPENVR=OFF \
  -DUSE_RAPIDJSON=OFF -DUSE_DRACO=OFF -DUSE_TBB=OFF -DUSE_VTK=OFF -DUSE_TK=OFF -DUSE_XLIB=OFF \
  -DCMAKE_CXX_FLAGS="-O3 -fexceptions $map" -DCMAKE_C_FLAGS="-O3 $map"
nice -n 19 cmake --build "$work/build" --parallel "$jobs"
cmake --install "$work/build"
echo "done: $work/occt-wasm"
