#!/bin/bash
# phases.sh <seconds> <port args…>: run the port, and print its memory every so often with the pass it is in.
. "$(dirname "$0")/env.sh"
every=$1; shift; ulimit -s 65520; cp "${PORT:-$W/pall/compiler_o2}" "$W/port_phases"
PATH="$W/pall/stub:$PATH" bash "$DEV/cap.sh" "${CAP:-6000}" "$W/port_phases" "$@" > "$W/phases.log" 2>&1 & job=$!
while kill -0 $job 2>/dev/null; do
	p=$(pgrep -x port_phases | tail -1); [ -n "$p" ] || { sleep 1; continue; }
	m=$(footprint -p "$p" 2>/dev/null | awk '/phys_footprint:/ {print $2, $3}')
	s=$(sample "$p" 1 100 -mayDie 2>/dev/null | grep -oE '(process_file|get_library|check_node|emit_warnings|build_impl[a-z_]*|[a-z0-9_]+_lines|drop_tree|release|build_node[a-z0-9_]*|write_companion|lift_functions[a-z_]*|first_skipped_reference|join_lines|text_replace[a-z_]*)  \(in' | sed 's/  (in//' | awk '!s[$0]++' | head -5 | tr '\n' ' ')
	echo "$(date +%M:%S) $m  $s"; sleep "$every"
done
tail -1 "$W/cap.log" | cut -c1-60
