#!/bin/bash
# where.sh ARGS...: run nomenf itself on something and show where it panics
cd "$(dirname "$0")/../build"; ulimit -s 65520
lldb -b -o "breakpoint set -n exit -n abort -n _exit" -o run -o "bt ${N:-16}" -k "bt ${N:-16}" -o quit -- ./nomenf target "$@" 2>&1 | grep "frame #\|stop reason" | cut -c1-170
