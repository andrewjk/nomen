#!/bin/bash
# profile.sh <seconds between> <port args…>: sample a long run for 5 s every so often, into prof/.
. "$(dirname "$0")/env.sh"
port=${PORT:-$W/pall/compiler_o2}; every=$1; shift; cd "$OLDPWD" || exit 1; rm -rf "$W/prof"; mkdir -p "$W/prof"
bash "$DEV/cap.sh" "${CAP:-7800}" timeout "${LIM:-900}" "$port" "$@" > "$W/prof/log" 2>&1 & job=$!
while kill -0 $job 2>/dev/null; do
	sleep "$every"; p=$(pgrep -x "$(basename "$port")" | tail -1)
	[ -n "$p" ] && sample "$p" 5 5 -mayDie -file "$W/prof/$(ps -p "$p" -o etime= | tr -d ' :')" > /dev/null 2>&1
done
