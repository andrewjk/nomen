#!/bin/bash
# unsafe.sh [filter]: the programs in unsafe/ are wrong, most of them a use of freed memory. Which does nomenf accept, and what do they print?
cd "$(dirname "$0")/../build"; ulimit -s 65520; rm -rf t/unsafes; mkdir -p t/unsafes
one() { n=$(basename $1 .nm); d=t/unsafes/$n; mkdir -p $d; cp $1 $d/x.nm
 ./nomenf target $d/x.nm $MODE -o $d/o > $d/log 2>&1; c=$?
 if [ $c = 0 ]; then echo "accepted $n: $(MallocScribble=1 /usr/bin/timeout 5 $d/o 2>&1 | head -c 100 | tr '\n' ' ' | cat -v)"; elif [ $c = 1 ]; then echo rejected; else echo "crash $n"; fi; }
export -f one; printf '%s\0' ../dev/unsafe/*$1*.nm | xargs -0 -P 6 -I{} bash -c 'one {}' > t/unsafe.out
grep -v ^rejected t/unsafe.out | sort; echo "$(grep -c ^rejected t/unsafe.out) of $(wc -l < t/unsafe.out | tr -d ' ') rejected"
