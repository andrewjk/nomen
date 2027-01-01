#!/bin/bash
# js_bench.sh [filter]: the bench programs as JavaScript: whether they print what native ones do (ref/, from bench.sh ref), and
# how many seconds they take: native, as JavaScript, and with the TypeScript compiler's JavaScript (OLD=1, kept in oldjs/)
cd "$(dirname "$0")/../build"; ulimit -s 65520
B=../../../bench; mkdir -p new ref oldjs
args() { case $1 in
 pidigits|edigits) echo 2000;; fannkuch-redux) echo 9;; binarytrees) echo 14;; merkletrees) echo 13;; nsieve) echo 9;; lru) echo 1000 1000000;;
 knucleotide) echo $B/knucleotide_input.txt;; json-serde*) echo $B/sample.json 300;; regex-redux) echo $B/25000_in;; nbody) echo 1000000;; spectral-norm) echo 500;; mandelbrot) echo 800;;
 components) echo 10000 50;; particles) echo 10000 50;; wordcount) echo 20000 20;; carts) echo 100000;; orders) echo 10000 20;; fibonacci) echo 36;; loops) echo 40;; levenshtein) echo abcde bcdef xxabc;;
 fannkuch-redux-mt) echo 9 4;; binarytrees-mt) echo 12 4;; mandelbrot-mt) echo 400 4;; spectral-norm-mt) echo 300 4;; *) echo;; esac; }
now() { perl -MTime::HiRes=time -e 'printf "%.3f", time'; }
timed() { local a=$(now); timeout 60 "${@:2}" > "$1" 2> "$1.err"; echo "exit $?" >> "$1"; perl -e "printf '%8.2f', $(now) - $a"; }
for f in $B/nomen/*$1*.nm; do n=$(basename $f .nm)
 ./nomenf target $f -o new/$n --release > new/$n.log 2>&1 || { echo "$n: refused"; continue; }
 ./nomenf target $f -o new/$n.mjs --js --names > new/$n.log 2>&1 || { echo "$n: refused for js: $(grep -m1 ^Error new/$n.log)"; continue; }
 printf '%-20s' $n; timed new/$n.t new/$n $(args $n); timed new/$n.j node new/$n.mjs $(args $n)
 if [ -n "$OLD" ]; then
  [ -s oldjs/$n.mjs ] || npx tsx ../../../cli/src/index.ts build --arch js --release --in $f --out oldjs/$n.mjs > oldjs/$n.log 2>&1; [ -s oldjs/$n.mjs ] || mv $B/nomen/build/$n.mjs oldjs/
  [ -s oldjs/$n.mjs ] && timed new/$n.o node oldjs/$n.mjs $(args $n) || printf '%8s' -
 fi
 cmp -s new/$n.t new/$n.j && echo "  ok" || echo "  DIFFERS $(tail -1 new/$n.j) $(head -c 150 new/$n.j.err)"
done
