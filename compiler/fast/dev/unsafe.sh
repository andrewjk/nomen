#!/bin/bash
# unsafe.sh [filter]: the programs in unsafe/ are wrong, most of them a use of freed memory. Which does nomenf accept, and what do they print?
cd "$(dirname "$0")/../build"; ulimit -s 65520; mkdir -p t; k=0; m=0
for f in ../dev/unsafe/*$1*.nm; do n=$(basename $f .nm); k=$((k + 1)); rm -f t/unsafe; mkdir -p t/one; cp $f t/one/x.nm
 ./nomenf target t/one/x.nm -o t/unsafe > t/unsafe.log 2>&1; c=$?
 if [ $c = 0 ]; then echo "accepted $n: $(MallocScribble=1 timeout 5 t/unsafe 2>&1 | head -c 100 | tr '\n' ' ' | cat -v)"; elif [ $c = 1 ]; then m=$((m + 1)); else echo "crash $n"; fi
done; echo "$m of $k rejected"
