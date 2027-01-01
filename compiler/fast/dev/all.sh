#!/bin/bash
# all.sh: make the library and the compiler, and format its sources
cd "$(dirname "$0")/.." || exit 1
./library.sh > build/library.out 2>&1 || { tail -12 build/library.out; exit 1; }
LINES_SHOWN=${LINES_SHOWN:-40} ./build.sh || exit 1
while [ "$(build/nomenf format --in src | tail -1 | cut -d' ' -f2)" != 0 ]; do :; done
