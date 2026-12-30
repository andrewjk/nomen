#!/bin/bash
# files.sh: list every Nomen file (files.txt) and one in 25 of them (sample.txt), copying the ones
# that test runs rewrite.
. "$(dirname "$0")/env.sh"
rm -rf "$W/corpus"; mkdir -p "$W/corpus"
git ls-files 'core/*.nm' 'demos/*.nm' 'bench/*.nm' 'site/*.nm' > "$W/files.txt"
find test/out -name '*.nm' -path '*main.nm' | grep -v system_lib | sort > "$W/out.txt"
tar cf - -T "$W/out.txt" | tar xf - -C "$W/corpus"
sed "s#^#compiler/build/work/corpus/#" "$W/out.txt" >> "$W/files.txt"; rm "$W/out.txt"
awk 'NR%25==1' "$W/files.txt" > "$W/sample.txt"; wc -l "$W/files.txt" "$W/sample.txt"
