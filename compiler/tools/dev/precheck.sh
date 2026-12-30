#!/bin/bash
# precheck.sh: check new/ with a build of the port ($PORT, or the latest), which takes a third as long as the TypeScript version.
. "$(dirname "$0")/env.sh"
port=${PORT:-$W/pall/compiler_o2}
rm -rf "$W/self/src"; cp -r "$W/new" "$W/self/src"; cd "$W/self" || exit 1
(time bash "$DEV/cap.sh" "${CAP:-5000}" timeout 900 "$port" check --in src/main.nm) > "$W/precheck.log" 2>&1
grep -a "^Error" -A6 "$W/precheck.log" | head -"${N:-60}"; grep -aE "errors? found|^real|^user|cap:" "$W/precheck.log"; tail -1 "$W/cap.log" | cut -c1-60
