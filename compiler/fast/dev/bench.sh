#!/bin/bash
# bench.sh ref|try [filter]: outputs of the bench programs with the port, or with nomenf, compared
cd "$(dirname "$0")/../build"; ulimit -s 65520
B=../../../bench; mkdir -p ref new
args() { case $1 in
 pidigits) echo 500;; edigits) echo 500;; fannkuch-redux) echo 8;; binarytrees|binarytrees) echo 10;; merkletrees) echo 8;; nsieve) echo 5;; lru) echo 100 50000;;
 knucleotide) echo $B/knucleotide_input.txt;; json-serde*) echo $B/sample.json 20;; regex-redux) echo $B/25000_in;; nbody) echo 5000;; spectral-norm) echo 100;; mandelbrot) echo 200;;
 components) echo 1000 5;; particles) echo 1000 10;; wordcount) echo 2000 5;; carts) echo 5000;; orders) echo 1000 5;; fibonacci) echo 30;; loops) echo 5;; levenshtein) echo abcde bcdef xxabc;;
 fannkuch-redux-mt) echo 8 4;; binarytrees-mt) echo 10 4;; mandelbrot-mt) echo 200 4;; spectral-norm-mt) echo 100 4;; *) echo;; esac; }
for f in $B/nomen/*$2*.nm; do n=$(basename $f .nm)
 if [ $1 = ref ]; then
  NOMEN_SKIP_DEBUG=1 ../../build/work/pall/compiler_o2 build --release --arch c --in $f --out ref/$n > ref/$n.log 2>&1
  [ -x ref/$n ] && { timeout 60 ref/$n $(args $n) > ref/$n.txt 2> ref/$n.err; echo "exit $?" >> ref/$n.txt; } || echo "$n: no reference"
 else
  rm -f new/$n
  if ! ./nomenf target $f -o new/$n ${MODE---release} --names > new/$n.log 2>&1; then echo "$n: ERRORS $(grep -c ^Error new/$n.log) $(head -c 300 new/$n.log | tr '\n' ' ')"; continue; fi
  timeout 60 new/$n $(args $n) > new/$n.txt 2> new/$n.err; echo "exit $?" >> new/$n.txt
  cmp -s new/$n.txt ref/$n.txt && echo "$n: ok" || echo "$n: DIFFERS $(tail -1 new/$n.txt) $(head -c 200 new/$n.err)"
 fi
done
