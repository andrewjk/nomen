#!/bin/bash
# unproven.sh: what the prover can't show in the programs that have to compile
cd "$(dirname "$0")/../build"; export B=$PWD; ulimit -s 65520; mkdir -p up; rm -f up/*
one() { for n in "$@"; do timeout 20 ./nomenf target tests/$n/src/main.nm -o up/$n.bin --unproven > up/$n.log 2>&1; c=$?; [ $c -gt 1 ] && echo "CRASH $c" >> up/$n.log; rm -f up/$n.bin; done; }
export -f one
grep "^${K-ok} " suite.keep | cut -d' ' -f2 | xargs -P 6 -n 40 bash -c 'one "$@"' _
grep -la "^Unproven" up/*.log | sed 's|up/||;s|.log||' > unproven.txt; grep -la "CRASH\|index out of range" up/*.log | sed 's|up/||;s|.log||' > crashed.txt
wc -l unproven.txt crashed.txt | head -2; grep -ha "^Unproven" up/*.log | wc -l
