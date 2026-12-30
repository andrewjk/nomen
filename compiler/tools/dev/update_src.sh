#!/bin/bash
# update_src.sh: translate the TypeScript, and write it to compiler/src in the same folders.
. "$(dirname "$0")/env.sh"
set -e
node compiler/tools/translate/translate.mjs "$W/new" --lines | tail -1
node compiler/tools/translate/folders.mjs "$W/new" "$W/folders"
node_modules/.bin/esbuild "$DEV/format_all.mts" --bundle --platform=node --format=esm --log-level=error \
	--outfile="$W/dist/format_all.mjs"
node "$W/dist/format_all.mjs" "$W/folders"
rm -rf compiler/src; mv "$W/folders" compiler/src
find compiler/src -name '*.nm' | wc -l
