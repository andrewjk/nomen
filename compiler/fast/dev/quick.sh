#!/bin/bash
# quick.sh: build the compiler with the last one that worked (build/nomenf.ok), in a second. It is stricter than the port.
cd "$(dirname "$0")/../build" || exit 1
ulimit -s 65520
# (The port wants each name once, and this compiler doesn't mind.)
twice=$(grep -hoE "^(pub )?(func|var|const|mv) [a-zA-Z_0-9]+ =" ../src/*.nm | sed 's/^pub //' | awk '{print $2}' | sort | uniq -d)
if [ -n "$twice" ]; then echo "Declared twice: $twice"; exit 1; fi
./nomenf.ok target ../src/main.nm --release -o nomenf.new > quick.log || { grep -A3 "^Error" quick.log | head -40; exit 1; }
mv nomenf.new nomenf
