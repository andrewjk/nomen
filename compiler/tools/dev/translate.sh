#!/bin/bash
# translate.sh: translate the TypeScript compiler into new/, and look for clashing names.
. "$(dirname "$0")/env.sh"
rm -rf "$W/new"; node compiler/tools/translate/translate.mjs "$W/new" --lines 2>&1 | tail -"${N:-8}" | cut -c1-300
python3 "$DEV/kinds.py" "$W/new" | tail -3; python3 "$DEV/dups.py" "$W/new" | tail -3
