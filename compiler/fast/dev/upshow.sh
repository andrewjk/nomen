#!/bin/bash
# upshow.sh: the first thing the prover can't show in each program of unproven.sh
cd "$(dirname "$0")/../build"
for n in $(head -${N:-60} unproven.txt); do grep -am1 "^Unproven" up/$n.log | sed "s|Unproven tests/||;s|/src/main.nm||;s/Parameter constraint cannot be verified/PC?/;s/9223372036854775807/MAX/g;s/9223372036854775808/MAX/g;s/281474976710656/LONG/g" | cut -c1-330; done
