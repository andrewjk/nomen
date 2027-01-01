#!/bin/bash
# js_diff.sh: after MODE=--js suite.sh, what the programs that print something else print
cd "$(dirname "$0")/../build"
for n in $(grep "^output\|^crash" js.txt | cut -d' ' -f2); do echo "## $n"; diff -a sx-js/$n.out truth/$n.txt | head -${LINES_SHOWN:-5} | cut -c1-160; head -c 200 sx-js/$n.err; done
