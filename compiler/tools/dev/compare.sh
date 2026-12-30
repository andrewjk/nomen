#!/bin/bash
# compare.sh <c|aarch64|js|all> [list]: what both compilers make of each file, four files at a time. The TypeScript
# side is kept, in ts_<arch>/, until `REF=1` asks for it again. The binary is $PORT, or the latest build.
. "$(dirname "$0")/env.sh"
arches=$1; list=${2:-$W/sample.txt}; export PORT=${PORT:-$W/pall/compiler_o2}
[ "$arches" = all ] && arches="c aarch64 js"
for arch in $arches; do
	ts=$W/ts_$arch
	if [ -n "$REF" ] || [ ! -d "$ts" ]; then
		rm -rf "$ts" "$W/parts"; mkdir -p "$W/parts"; split -l 60 -a 3 "$list" "$W/parts/p"
		for p in "$W"/parts/p*; do bash "$DEV/cap.sh" 5000 node --max-old-space-size=3500 "$W/dist/emit_all.mjs" "$arch" "$p" "$ts"; done
	fi
	rm -rf "$W/nm_$arch"; mkdir -p "$W/nm_$arch"
done
[ "$REF" = only ] && exit
cat > "$W/one.sh" <<'O'
o=$NOMEN_WORK/nm_$1/$(echo "$2" | tr / _)
timeout 120 "$PORT" dump "$1" core "$2" > "$o" 2> "$o.err" < /dev/null || echo "exit $?" >> "$o"
O
for arch in $arches; do sed "s/^/$arch /" "$list"; done | tr '\n' '\0' > "$W/jobs.txt"
bash "$DEV/cap.sh" "${MAX:-5000}" xargs -0 -P "${JOBS:-4}" -I{} bash -c 'bash "$NOMEN_WORK/one.sh" $1' _ {} < "$W/jobs.txt"
for arch in $arches; do
	echo "$arch: $(python3 "$DEV/cmpout.py" "$W/ts_$arch" "$W/nm_$arch" | cut -c1-170 | tail -r | head -"${N:-90}" | tail -r)"
done
