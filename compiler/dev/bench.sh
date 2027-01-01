#!/bin/bash
# bench.sh [filter]: do the programs in bench/ print the same however they are compiled: as they are for debugging, with --release,
# through C, and as JavaScript? (bench/benchmark.sh compares their speed, and what they print, with those in other languages.)
cd "$(dirname "$0")/../build" || exit 1; ulimit -s 65520; export B=../../bench; mkdir -p bench
args() { case $1 in
 pidigits|edigits) echo 500;; fannkuch-redux) echo 8;; binarytrees) echo 10;; merkletrees) echo 8;; nsieve) echo 5;; lru) echo 100 50000;;
 knucleotide) echo $B/knucleotide_input.txt;; json-serde*) echo $B/sample.json 20;; regex-redux) echo $B/25000_in;; nbody) echo 5000;; spectral-norm) echo 100;; mandelbrot) echo 200;;
 components) echo 1000 5;; particles) echo 1000 10;; wordcount) echo 2000 5;; carts) echo 5000;; orders) echo 1000 5;; fibonacci) echo 30;; loops) echo 5;; levenshtein) echo abcde bcdef xxabc;;
 fannkuch-redux-mt) echo 8 4;; binarytrees-mt) echo 10 4;; mandelbrot-mt) echo 200 4;; spectral-norm-mt) echo 100 4;; esac; }
one() {
	local n=$(basename "$1" .nm) said= how
	for how in "" --release "--release --c" --js; do
		local to=bench/$n${how// /}; local run=$to
		[ "$how" = --js ] && to=$to.mjs && run="node $to"
		./nomen target "$1" $how -o "$to" > "$to.log" 2>&1 || { said+=" REFUSED($how): $(grep -m1 ^Error "$to.log")"; continue; }
		timeout 60 $run $(args $n) > "$to.txt" 2> "$to.err"; echo "exit $?" >> "$to.txt"
		cmp -s "$to.txt" "bench/$n.txt" || said+=" DIFFERS($how): $(tail -1 "$to.txt")"
	done
	echo "$n:${said:- the same}"
}
export -f one args
ls $B/nomen/*$1*.nm | xargs -P 4 -I{} bash -c 'one {}' | sort
