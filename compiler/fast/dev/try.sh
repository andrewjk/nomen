#!/bin/bash
# try.sh: rebuild, then check hello, the suite and the benches; stops at the first thing that is broken
cd "$(dirname "$0")/../build"
cp suite.txt suite.old 2>/dev/null
../dev.sh > dev.log 2>&1; if grep -q "Error" dev.log; then grep -A5 "Error" dev.log | head -60; exit 1; fi
./nomenf target t/hello.nm -o t/h > t/h.log 2>&1 || { tail -5 t/h.log; exit 1; }
J=6 ../dev/suite.sh
# What got worse
join <(awk '{print $2,$1}' suite.old | sort) <(awk '{print $2,$1}' suite.txt | sort) | awk '($2=="ok" && $3!="ok") || ($2=="rejected" && $3!="rejected") || ($3=="compiler-crash" && $2!="compiler-crash")' | head -${W:-30}
../dev/bench.sh try 2>&1 | grep -v ": ok" | grep -v -- "-mt:" | cut -c1-160
