#!/bin/bash
# heap.sh <port args…>: what is in memory when the port is about to exit, by size. Run from the target folder.
. "$(dirname "$0")/env.sh"
cd "$OLDPWD" || exit 1; rm -f "$W/heap.stop"
printf 'breakpoint set -n exit\nprocess launch -o /dev/null -e %s/heap.err\nplatform shell touch %s/heap.stop\nplatform shell sleep 60\nquit\n' "$W" "$W" > "$W/heap.lldb"
NOMEN_POOLS=1 bash "$DEV/cap.sh" "${CAP:-5000}" lldb -b -s "$W/heap.lldb" -- "$W/pall/compiler_o2" "$@" > "$W/heap.log" 2>&1 &
until [ -f "$W/heap.stop" ]; do sleep 1; kill -0 $! 2>/dev/null || { tail -5 "$W/heap.log"; exit 1; }; done
p=$(pgrep -x compiler_o2 | tail -1)
footprint -p "$p" | grep phys_footprint:; vmmap --summary "$p" | grep "Malloc\|MallocZone"; heap -s "$p" > "$W/heap.txt" 2>&1
pkill -P "$(pgrep -x lldb | tail -1)" sleep; wait
