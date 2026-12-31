#!/bin/bash
# must.sh: which programs with constraints that don't hold are still accepted
cd "$(dirname "$0")/../build"; export B=$PWD; ulimit -s 65520; mkdir -p ms; rm -f ms/*
one() { for n in "$@"; do timeout 20 ./nomenf target tests/$n/src/main.nm -o ms/$n.bin --prove > ms/$n.log 2>&1; c=$?; rm -f ms/$n.bin; [ $c = 0 ] && echo "accepted $n $(grep -m1 -A1 "^Error\|^  Error\|:" truth/$n.txt | head -2 | tr '\n' ' ' | cut -c1-150)"; [ $c -gt 1 ] && echo "CRASH $n"; done; }
export -f one
xargs -P 6 -n 20 bash -c 'one "$@"' _ < must.txt | sort > must.out; grep -c accepted must.out; cat must.out
