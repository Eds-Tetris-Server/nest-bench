#!/usr/bin/env bash
# Builds nest-bench's STEP bridge (bridge/nest_step.cpp) against OpenCascade's WebAssembly libraries (build-occt-wasm.sh).
# Usage: build-bridge.sh <work dir with occt-wasm/> <out dir>. Needs emsdk activated. Out: nest-step.mjs and nest-step.wasm.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
occt=$1/occt-wasm out=$2
mkdir -p "$out"
libs=$(cd "$occt/lib" && ls libTK*.a | sed 's/^lib\(.*\)\.a$/-l\1/' | tr '\n' ' ')
nice -n 19 em++ ${OPT:--O2} -std=c++17 -fexceptions -ffile-prefix-map="$here"=occt -I"$occt/include/opencascade" "$here/bridge/nest_step.cpp" \
  -L"$occt/lib" -Wl,--start-group $libs -Wl,--end-group \
  -fexceptions -sMODULARIZE=1 -sEXPORT_ES6=1 -sEXPORT_NAME=nestStep -sENVIRONMENT=web,worker,node \
  -sALLOW_MEMORY_GROWTH=1 -sINITIAL_MEMORY=67108864 -sSTACK_SIZE=8388608 -sDYNAMIC_EXECUTION=0 \
  -sEXPORTED_FUNCTIONS=_nb_load,_nb_call,_nb_free,_nb_write,_nb_bytes,_nb_size,_malloc,_free \
  -sEXPORTED_RUNTIME_METHODS=HEAPU8,UTF8ToString,stringToUTF8,lengthBytesUTF8 \
  -o "$out/nest-step.mjs"
ls -la "$out"
