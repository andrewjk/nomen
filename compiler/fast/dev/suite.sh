#!/bin/bash
# suite.sh [filter]: the test programs with nomenf, against truth/. Results in suite.txt: ok, output, crash, refused (it should run), accepted (it shouldn't)
cd "$(dirname "$0")/../build"; export B=$PWD; mkdir -p sx; ulimit -s 65520
one() { n=$(basename $(dirname $(dirname $1))); t=truth/$n.txt; [ -s $t ] || return; k=$(head -1 $t); x=sx/$n
 rm -f $x.*; timeout 20 ./nomenf target tests/$n/src/main.nm $MODE -o $x.bin --names > $x.log 2>&1; c=$?
 if [ $k = ERRORS ]; then if [ $c = 0 ]; then echo "accepted $n $(grep -o '#[a-z_0-9]*$' $t | sort -u | head -3 | tr '\n' ' ')"; elif [ $c = 1 ]; then echo "rejected $n"; else echo "compiler-crash $n"; fi; rm -f $x.bin; return; fi
 if [ $c != 0 ]; then [ $c = 1 ] && echo "refused $n $(grep -m1 ^Error $x.log)" || echo "compiler-crash $n $c"; return; fi
 mkdir -p $x.d; echo RUN > $x.out; (cd $x.d; timeout 10 ../$n.bin < /dev/null >> ../$n.out 2> ../$n.err; echo "exit $?" >> ../$n.out) 2>/dev/null; rm -rf $x.d $x.bin
 if cmp -s $x.out $t; then echo "ok $n"; else e=$(tail -1 $x.out); case "$e" in "exit 13"*) echo "crash $n $e";; *) echo "output $n $e";; esac; fi; }
export -f one
grep "$1" tests/run.txt | tr '\n' '\0' | xargs -0 -P ${J:-4} -I{} bash -c 'one {}' > suite.txt 2> suite.err
awk '{print $1}' suite.txt | sort | uniq -c
