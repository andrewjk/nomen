#!/bin/bash
# library.sh: make the library that programs are compiled against, in build/target. The task runtime is only compiled
# when it is newer than what is there.
cd "$(dirname "$0")" || exit 1
R=build/runtime.bin
if [ ! -s $R ] || [ -n "$(find library/runtime.c library/runtime.mts ../../src/build_c/build_spawn_node.ts ../../src/build_common -newer $R -print -quit)" ]; then
	npx tsx library/runtime.mts "$PWD/$R" || exit 1
fi
N=build/native.bin
if [ ! -s $N ] || [ $R -nt $N ] || [ library/native.mjs -nt $N ] || [ -n "$(find ../../core/System/Net/Tls.nm ../../core/System/Crypto/CryptoOs.nm ../../core/System/ConsoleOs.nm -newer $N -print -quit)" ]; then
	npx tsx library/runtime.mts "$PWD/$N" --native || exit 1
fi
A=build/audit.bin
if [ ! -s $A ] || [ $N -nt $A ] || [ ../../src/audit_runtime.c -nt $A ]; then
	npx tsx library/runtime.mts "$PWD/$A" --native --audit || exit 1
fi
node library.mjs ../../core build/target && cp $R $N $A build/target/ || exit 1
# What is different from last time has to be shown to be right (or be in library/unproven.txt).
[ ! -x build/nomenf ] || dev/library.py > build/library.log || { cat build/library.log; exit 1; }
