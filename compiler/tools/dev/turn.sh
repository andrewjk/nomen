#!/bin/bash
# turn.sh <MB> <command…>: run a big build in turn with every worktree's test runs, by holding their lock. Side by side
# each slows the other so much that both run out of time. Others wait for the lock, so it is only taken once there is
# room for <MB>, and given back at once if there no longer is: never wait for anything while holding it.
need=$1; shift; from=$SECONDS
L=$(git rev-parse --path-format=absolute --git-common-dir)/nomen-full-test.lock
total=$(($(sysctl -n hw.memsize) / 1048576 / 100))
export LOAD=${LOAD:-90} # (High, as it is still that of the run before.)
free() { echo $(($(memory_pressure | awk '/free percentage/{print $5+0}') * total)); }
has_room() { [ "$(sysctl -n vm.loadavg | awk '{print int($2)}')" -lt "$LOAD" ] && [ "$(free)" -gt "$need" ]; }
trap 'exit 130' INT TERM
while :; do
	if [ ! -d "$L" ] && has_room && mkdir "$L" 2>/dev/null; then
		trap 'rmdir "$L"' EXIT
		has_room && break
		trap - EXIT; rmdir "$L"
	fi
	[ $((SECONDS - from)) -gt "${TURN:-7200}" ] && { echo "turn: no turn in ${TURN:-7200} s ($(free) MB free, needs $need, load $(sysctl -n vm.loadavg))"; exit 75; }
	sleep 2
done
echo "turn: waited $((SECONDS - from)) s"
# (`cap.sh` gives up rather than wait.)
CAP_WAIT=${CAP_WAIT:-20} "$@"
