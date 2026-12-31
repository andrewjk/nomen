#!/bin/bash
# truth.sh: what the current compiler makes of each test program: its errors, or what it prints when it runs (C backend)
cd "$(dirname "$0")/../../.."; export B=$PWD/compiler/fast/build NOMEN_SKIP_DEBUG=1; mkdir -p $B/truth $B/tx; ulimit -s 65520
one() { n=$(basename $(dirname $(dirname $1))); [ -s $B/truth/$n.txt ] && return
 x=$B/tx/$n; mkdir -p $x
 timeout 100 compiler/build/work/pall/compiler_o2 build --arch c --in $1 --out $x/x > $x/log 2>&1
 if [ -x $x/x ]; then echo "RUN" > $x/out; (cd $x; timeout 10 ./x < /dev/null >> out 2>> err; echo "exit $?" >> out)
 else echo "ERRORS" > $x/out; grep -a "^Error\|errors#" $x/log >> $x/out; fi
 mv $x/out $B/truth/$n.txt; rm -rf $x; }
export -f one
grep -v -i "control\|gui\|window\|appkit\|uikit" $B/tests/list.txt | while read -r f; do grep -q "Controls\|Window(\|UI\b\|System/UI" $f || echo $f; done > $B/tests/run.txt
wc -l < $B/tests/run.txt
tr '\n' '\0' < $B/tests/run.txt | xargs -0 -P ${J:-4} -I{} bash -c 'one {}' 2> $B/truth.err
