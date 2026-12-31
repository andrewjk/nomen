#!/bin/bash
# pcmp.sh LIST [ARCH]: does the port built by nomenf write what the one built through clang does?
L=$(cd "$(dirname "$1")" && pwd)/$(basename "$1"); cd "$(dirname "$0")/../../.."; B=compiler/fast/build; A=${2:-c}; mkdir -p $B/pref_$A $B/pnew_$A; ulimit -s 65520; export NOMEN_SKIP_DEBUG=1 A B
one() { n=$(echo $1 | tr / _); [ -s $B/pref_$A/$n ] || timeout 60 compiler/build/work/pall/compiler_o2 dump $A core $1 > $B/pref_$A/$n 2>&1
 timeout 60 $B/t/port dump $A core $1 > $B/pnew_$A/$n 2>&1; c=$?
 cmp -s $B/pnew_$A/$n $B/pref_$A/$n && echo "ok $1" || echo "DIFFERS exit $c $1"; }
export -f one
tr '\n' '\0' < "$L" | xargs -0 -P 4 -I{} bash -c 'one {}' > $B/pcmp.txt 2> $B/pcmp.err
grep -c ^ok $B/pcmp.txt; grep ^DIFF $B/pcmp.txt | awk '{print $1,$2,$3}' | sort | uniq -c; grep ^DIFF $B/pcmp.txt | head -${N:-10}
