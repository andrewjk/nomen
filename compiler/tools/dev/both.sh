#!/bin/bash
# both.sh <c|aarch64>: both compilers build the port (or $SRC; `ONLY=port` keeps the last TypeScript output). Do they write the same, how long do they take, and how much memory?
. "$(dirname "$0")/env.sh"; arch=${1:-c}; out=main.m; [ "$arch" = aarch64 ] && out=main.s; ulimit -s 65520
export NOMEN_SKIP_DEBUG=1 LIMIT=2400 SPARE=600 CAP_WAIT=60 TURN=14400
tidy() { grep -v '^#line' "$1" | sed -E "s#compiler/build/work/own_(ts|port)/#DIR/#g; s#$W/own_(ts|port)/#DIR/#g" | python3 "$DEV/renumber.py"; }
for v in ${ONLY:-ts port}; do
	S=$W/own_$v; rm -rf "$S"; mkdir -p "$S"; cp -r "${SRC:-compiler/src}" "$S/src"
	sed 's#"\.\./core"#"../../../../core"#' compiler/package.jsonc > "$S/package.jsonc"
	run="$W/pall/compiler_o2"; cap=7800; [ $v = ts ] && { run="node --stack-size=60000 --max-old-space-size=6500 $W/dist/index.mjs"; cap=7400; }
	bash "$DEV/turn.sh" $((cap + 700)) env PATH="$W/pall/stub:$PATH" bash "$DEV/cap.sh" $cap /usr/bin/time -l $run \
		build --release --arch "$arch" --in "$S/src/main.nm" --out "$S/x" > "$S/log" 2>&1
	echo "$arch, $v: $(grep -a ' real \|peak mem\|^cap\|^turn\|^Error' "$S/log" | head -8 | tr -s ' ' | tr '\n' ' ') load now $(sysctl -n vm.loadavg)"
	grep -aq ' real ' "$S/log" && [ -s "$S/build/$out" ] || { echo "STOPPED: $v did not finish"; exit 1; }
	tidy "$S/build/$out" > "$W/tidy_$v"
done
if cmp -s "$W/tidy_ts" "$W/tidy_port"; then echo "same: $(wc -l < "$W/tidy_ts") lines"; else
	diff --speed-large-files "$W/tidy_ts" "$W/tidy_port" > "$W/both.diff"; echo "$(grep -c '^[<>]' "$W/both.diff") lines differ"; head -12 "$W/both.diff" | cut -c1-200
fi
