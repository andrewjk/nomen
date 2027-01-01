#!/bin/bash
# quick.sh: build the compiler with the last one that worked (build/nomenf.ok), in a second. It is stricter than the port.
cd "$(dirname "$0")/../build" || exit 1
ulimit -s 65520
./nomenf.ok target ../src/main.nm --release -o nomenf.new > quick.log || { grep -A3 "^Error" quick.log | head -40; exit 1; }
mv nomenf.new nomenf
