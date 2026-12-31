#!/bin/bash
# ref.sh x.nm: what the current compiler (the port) says of a program
ulimit -s 65520; cd "$(dirname "$0")/../build"; NOMEN_SKIP_DEBUG=1 ../../build/work/pall/compiler_o2 build --arch c --in $1 --out t/ref.out 2>&1 | head -${N:-60}
