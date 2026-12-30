#!/bin/bash
# watch.sh <seconds> <port args…>: run the port, and print its CPU time and memory every so often. CAP: MB; LIM: seconds.
. "$(dirname "$0")/env.sh"
port=${PORT:-$W/pall/compiler_o2}; every=$1; shift; cd "$OLDPWD" || exit 1
(time bash "$DEV/cap.sh" "${CAP:-6500}" timeout "${LIM:-500}" "$port" "$@") > "$W/watch.log" 2>&1 & job=$!
while kill -0 $job 2>/dev/null; do
	sleep "$every"; p=$(pgrep -x "$(basename "$port")" | tail -1)
	[ -n "$p" ] && echo "$(ps -p "$p" -o etime=,time=) $(footprint -p "$p" 2>/dev/null | grep phys_footprint:)"
done
grep -v "^$" "$W/watch.log" | tail -"${N:-8}" | cut -c1-200; tail -1 "$W/cap.log" | cut -c1-80
