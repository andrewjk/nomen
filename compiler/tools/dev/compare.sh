#!/bin/bash
# compare.sh <c|aarch64|js|all> [list]: what both compilers make of each file, four files at a time. The TypeScript
# side takes most of the time, so it is kept in ts_<arch>/ until `src/` or `core/` changes, and made three at a time.
# The binary is $PORT, or the latest build. After a small change use quick.txt (quick_list.sh); compare every file once
# per batch of changes.
. "$(dirname "$0")/env.sh"
arches=$1; list=${2:-$W/quick.txt}; export PORT=${PORT:-$W/pall/compiler_o2}
[ "$arches" = all ] && arches="c aarch64 js"
key=$( (cat "$W/dist/emit_all.mjs"; find core -name '*.nm' | sort | xargs cat) | shasum | cut -c1-40)
for arch in $arches; do
	ts=$W/ts_$arch; mkdir -p "$ts"
	[ "$(cat "$ts/.key" 2>/dev/null)" = "$key" ] || { rm -rf "$ts"; mkdir -p "$ts"; echo "$key" > "$ts/.key"; }
	rm -rf "$W/parts"; mkdir -p "$W/parts"
	while read -r f; do [ -f "$ts/${f//\//_}" ] || echo "$f"; done < "$list" > "$W/parts/todo"
	if [ -s "$W/parts/todo" ]; then
		split -l 40 -a 3 "$W/parts/todo" "$W/parts/p"
		ls "$W"/parts/p* | bash "$DEV/cap.sh" 5000 xargs -P "${REF_JOBS:-3}" -I{} \
			node --max-old-space-size=2000 "$W/dist/emit_all.mjs" "$arch" {} "$ts"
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
