#!/bin/bash
# self.sh: the port ($PORT, or the latest build) builds itself, and the result builds itself again. All three C
# programs, the first by the TypeScript compiler (build.sh), must be the same but for their numbering. ~10 min.
. "$(dirname "$0")/env.sh"
# (Not a folder called `self`: the paths in `#line` would count as uses of a parameter.)
S=$W/own; mkdir -p "$S"; rm -rf "$S/src" "$S/build" "$S"/stage*; cp -r compiler/src "$S/src"
cp "$W/pall/package.jsonc" "$S/"; cd "$S" || exit 1; ulimit -s 65520; port=${PORT:-$W/pall/compiler_o2}
tidy() { grep -v "^#line" "$1" | python3 "$DEV/renumber.py"; }
tidy "$W/pall/build/main.m" > "$S/stage0.m"
for n in 1 2; do
	(time PATH=$W/pall/stub:$PATH bash "$DEV/cap.sh" "${CAP:-7800}" timeout 1500 "$port" build --arch c --in src/main.nm --out "$S/stage$n") > "$S/stage$n.log" 2>&1
	grep -a "^Error" -A6 "$S/stage$n.log" | head -30; grep -aE "errors? found|^real|^user|cap:" "$S/stage$n.log"; tail -1 "$W/cap.log" | cut -c1-40
	# (A stand-in for clang, as in build.sh: the program is compiled in parts, at -O2, with a large stack.)
	rm -f "$S/stage$n"; grep -q "^Built" "$S/stage$n.log" && bash "$DEV/link_parts.sh" "$S/build" "$S/stage$n" 8 | tail -1 | cut -c1-60
	[ -x "$S/stage$n" ] || { echo "stage $n: no program"; exit 1; }
	tidy build/main.m > "$S/stage$n.m"
	d=$(diff "$S/stage$((n - 1)).m" "$S/stage$n.m" | grep -c "^[<>]"); echo "stage $n: $d lines unlike the one before"
	port=$S/stage$n
done
