#!/bin/bash
# quick_list.sh: write quick.txt, about 200 varied programs that take a minute to compare: the samples, the ones about
# number rules, those that once came out different (compiler/tools/dev/once_different.txt), and every 80th test program.
. "$(dirname "$0")/env.sh"
{
	cat "$W/sample.txt" "$W/fractions.txt"
	sed "s#^#compiler/build/work/tests/#; s#\$#/src/main.nm#" "$DEV/once_different.txt"
	awk 'NR % 80 == 0' "$W/tests/list.txt"
} | awk '!seen[$0]++' | while read -r f; do [ -f "$f" ] && echo "$f"; done > "$W/quick.txt"
wc -l < "$W/quick.txt"
