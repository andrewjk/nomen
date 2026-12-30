#!/bin/bash
# cap.sh <MB> <command…>: run one heavy job at a time, once the machine is quiet with room for it, and stop
# it (only it) if it goes above <MB> of memory, or runs for more than $LIMIT seconds (30 minutes). It waits an hour at
# most, or $CAP_WAIT seconds, for $SPARE MB (3000) more than that. Its peak goes to cap.log.
W=${NOMEN_WORK:?}; max=$1; shift
if [ -z "$CAP_HELD" ]; then
	until mkdir "$W/cap.lock" 2>/dev/null; do sleep 2; done
	trap 'rmdir "$W/cap.lock"' EXIT; export CAP_HELD=1
fi
total=$(($(sysctl -n hw.memsize) / 1048576 / 100))
tries=$((${CAP_WAIT:-3600} / 5 + 1))
for i in $(seq $tries); do
	free=$(memory_pressure | awk '/free percentage/{print $5+0}')
	load=$(sysctl -n vm.loadavg | awk '{print int($2)}')
	[ $((free * total)) -gt $((max + ${SPARE:-3000})) ] && [ "$load" -lt "${LOAD:-24}" ] && break
	[ "$i" = $tries ] && { echo "cap: no room for $max MB (free $free%, load $load)"; exit 75; }
	sleep 5
done
nice timeout -k 5 "${LIMIT:-1800}" "$@" <&0 & pid=$!; peak=0
trap 'kill $tree $pid 2>/dev/null; [ -d "$W/cap.lock" ] && rmdir "$W/cap.lock"' INT TERM
while kill -0 $pid 2>/dev/null; do
	# (The footprint, since resident memory leaves out what macOS has compressed.)
	tree=$(ps axo pid=,ppid= | awk -v root=$pid '{p[$1]=$2} END {for (x in p) {y=x; while (y in p && y != root) y=p[y]; if (y == root) print x}}')
	now=$(for p in $tree; do footprint -p $p 2>/dev/null; done | awk '/phys_footprint:/ {t += $2 * ($3 == "GB" ? 1024 : $3 == "KB" ? 1 / 1024 : $3 == "B" ? 0 : 1)} END {print int(t)}')
	[ "$now" -gt $peak ] && peak=$now
	if [ "$now" -gt "$max" ]; then
		echo "cap: stopped at $now MB: $*" | cut -c1-200 | tee -a "$W/cap.log"; kill $tree 2>/dev/null; sleep 1; kill -9 $tree 2>/dev/null # (All of it: a wrapper like `time` leaves its own child running.)
	fi
	sleep 1
done
wait $pid; code=$?; [ "$code" = 124 ] && echo "cap: stopped after ${LIMIT:-1800} s: $*" | cut -c1-200; echo "$peak MB $(echo "$*" | cut -c1-150)" >> "$W/cap.log"; exit $code
