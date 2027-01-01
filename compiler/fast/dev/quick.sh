#!/bin/bash
# quick.sh: build the compiler with the last one that went well (build/from), in half a second. The library stays as it is.
cd "$(dirname "$0")/../build" || exit 1
ulimit -s 65520
../dev/own.sh target own && from/nomenf own ../src/main.nm --release -o nomenf.new > quick.log || { grep -A3 "^Error" quick.log | head -40; exit 1; }
mv nomenf.new nomenf
