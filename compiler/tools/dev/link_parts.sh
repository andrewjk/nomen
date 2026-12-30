#!/bin/bash
# link_parts.sh <folder with main.m and main.h> <binary> [parts]: compile generated C at -O2 in parts,
# three at a time, which takes far less memory than one file of 200 MB.
. "$(dirname "$0")/env.sh"
from=$1; to=$2; n=${3:-8}; d=$from/../split; rm -rf "$d"; mkdir -p "$d"
grep -v '^#line' "$from/main.m" > "$d/all.m"
# Definitions in the header are for one file: `extern` or weak, so that each part can have them.
grep -v '^#line' "$from/main.h" |
	sed -E -e '/=/!s/^static (struct nomen_closure _nomen_closure_desc)/extern \1/' \
		-e '1,20000s/^((unsigned char|long long|nomen_string|double|void ?\*) ?[A-Za-z_0-9]+ = )/__attribute__((weak)) \1/' |
	sed -E '/^static/!s/^([a-z].*__nomen_(weak_(register|get|gen|invalidate)|spawn_(double|must)_start_abort|channel_send_closed_abort)[(].*[{])/__attribute__((weak)) \1/' > "$d/main.h"
python3 "$DEV/csplit.py" "$d/all.m" "$n" || exit 1
cd "$d" || exit 1
seq 0 $((n - 1)) | bash "$DEV/cap.sh" "${CLANG_CAP:-6500}" xargs -P "${CLANGS:-3}" -I{} clang -O2 -w -DNOMEN_LOCAL= -Wno-int-conversion -fno-strict-aliasing -c -o part{}.o part{}.m 2>&1 | grep -E "error" | head -20
clang -Wl,-stack_size,0x20000000 -o "$to" part*.o -framework Foundation -framework AppKit 2>&1 | head -20
ls -la "$to"
