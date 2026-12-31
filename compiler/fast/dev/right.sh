#!/bin/bash
# right.sh: small programs that once went wrong, each with what it has to print ("== name: output", with ~ for a new line)
cd "$(dirname "$0")/../build"; rm -rf right; mkdir -p right; bad=0; all=0
awk '/^== /{f=$2; sub(":", "", f); f="right/" f; system("mkdir -p " f); print substr($0, index($0, ": ") + 2) > (f "/want"); f=f "/x.nm"; print "import System" > f; next}{print >> f}' ../dev/right.txt
for d in right/*/; do all=$((all+1)); got=$(./nomenf target ${d}x.nm $MODE -o ${d}o 2>&1 && /usr/bin/timeout 5 ${d}o 2>&1); got=$(printf '%s' "$got" | tr '\n' '~')
if [ "$got" != "$(cat ${d}want)" ]; then bad=$((bad+1)); echo "WRONG $(basename $d): $got"; fi; done
echo "$((all-bad)) of $all right"
