#!/bin/bash
# dict_test.sh: does the same random things to an owned `Dict` and one in the pool, and looks for a difference or a leak.
. "$(dirname "$0")/env.sh"
T=$W/dict_test; mkdir -p "$T/src"; cp "$DEV/dict_test/main.nm" "$ROOT/compiler/tools/translate/runtime/shared.nm" "$T/src/"
timeout 100 node "$W/dist/index.mjs" build --arch c --in "$T/src/main.nm" --out "$T/x" 2>&1 | grep -a -A6 "^Error"
timeout 20 "$T/x" && leaks --atExit -- "$T/x" 2>/dev/null | grep "leaks for"
