#!/bin/bash
# library.sh: make the library that programs are compiled against, in build/target. The task runtime is only compiled
# when it is newer than what is there.
cd "$(dirname "$0")" || exit 1
R=build/runtime.bin
if [ ! -s $R ] || [ -n "$(find library/runtime.c library/tasks.c library/runtime.mts -newer $R -print -quit)" ]; then
	npx tsx library/runtime.mts "$PWD/$R" || exit 1
fi
N=build/native.bin
if [ ! -s $N ] || [ $R -nt $N ] || [ library/native.mjs -nt $N ] || [ -n "$(find ../../core/System/Net/Tls.nm ../../core/System/Crypto/CryptoOs.nm ../../core/System/ConsoleOs.nm -newer $N -print -quit)" ]; then
	npx tsx library/runtime.mts "$PWD/$N" --native || exit 1
fi
A=build/audit.bin
if [ ! -s $A ] || [ $N -nt $A ] || [ library/audit.c -nt $A ] || [ library/trace.c -nt $A ]; then
	npx tsx library/runtime.mts "$PWD/$A" --native --audit || exit 1
fi
for K in gui audit_gui; do
	G=build/$K.bin
	if [ ! -s $G ] || [ build/audit.bin -nt $G ] || [ library/gui.mjs -nt $G ] || [ -n "$(find ../../core/System/Controls -newer $G -print -quit)" ]; then
		npx tsx library/runtime.mts "$PWD/$G" --native --gui $([ $K = audit_gui ] && echo --audit) || exit 1
	fi
done
# (Side by side, and each removes what it was making if that fails.)
object() {
	local to=$PWD/build/$1; shift
	npx tsx library/runtime.mts "$to" --native --c "$@" || { rm -f "$to"; touch build/failed; }
}
rm -f build/failed
for K in native audit gui audit_gui; do
	for X in "" x64_; do
		C=build/$X${K}_c.o
		if [ ! -s $C ] || [ build/$K.bin -nt $C ] || [ library/runtime.mts -nt $C ]; then
			object $X${K}_c.o $([ -n "$X" ] && echo --x64) $([[ $K = audit* ]] && echo --audit) $([[ $K = *gui ]] && echo --gui) &
		fi
	done
	wait
done
[ ! -f build/failed ] || exit 1
# For Linux, if there is something to compile C for it with.
L=build/linux_audit.bin
if { command -v zig > /dev/null || [ -n "$NOMEN_CC" ]; } && { [ ! -s $L ] || [ build/audit.bin -nt $L ] || [ library/elf.mts -nt $L ] || [ library/runtime.mts -nt $L ]; }; then
	npx tsx library/runtime.mts "$PWD/build/linux_runtime.bin" --linux && npx tsx library/runtime.mts "$PWD/build/linux_native.bin" --linux --native &&
		npx tsx library/runtime.mts "$PWD/$L" --linux --native --audit || exit 1
	for X in "" x64_; do
		object linux_${X}native_c.o --linux $([ -n "$X" ] && echo --x64) &
		object linux_${X}audit_c.o --linux --audit $([ -n "$X" ] && echo --x64) &
	done
	wait; [ ! -f build/failed ] || exit 1
fi
# For JavaScript, if there is something to compile C to WebAssembly with.
mkdir -p build/js
if command -v zig > /dev/null && { [ ! -s build/js/js_names.txt ] || [ -n "$(find library/runtime_js.c library/runtime_js.mjs library/js.sh library/js.mjs -newer build/js/js_names.txt -print -quit)" ]; }; then
	library/js.sh "$PWD/build/js" || exit 1
fi
node library.mjs ../../core build/target && cp build/{runtime,native,audit,gui,audit_gui}.bin build/{,x64_}{native,audit,gui,audit_gui}_c.o build/target/ || exit 1
[ ! -s $L ] || cp build/linux_*.bin build/linux_*_c.o build/target/
[ ! -s build/js/js_names.txt ] || cp build/js/js_names.txt build/js/js_runtime.mjs build/target/
# What is different from last time has to be shown to be right (or be in library/unproven.txt).
[ ! -x build/nomenf ] || dev/library.py > build/library.log || { cat build/library.log; exit 1; }
