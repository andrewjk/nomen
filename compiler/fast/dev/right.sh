#!/bin/bash
# right.sh: small programs that once went wrong, each with what it has to print ("== name: output", with ~ for a new line)
cd "$(dirname "$0")/../build"; ulimit -s 65520; rm -rf right; mkdir -p right
awk '/^== /{f=$2; sub(":", "", f); f="right/" f; system("mkdir -p " f); print substr($0, index($0, ": ") + 2) > (f "/want"); f=f "/x.nm"; print "import System" > f; next}{print >> f}' ../dev/right.txt
one() { d=$1; got=$(out=$(./nomenf target ${d}x.nm $MODE -o ${d}o 2>&1) || { printf "%s" "$out"; exit 1; }; /usr/bin/timeout 5 ${d}o 2>&1); got=$(printf '%s' "$got" | tr '\n' '~')
if [ "$got" = "$(cat ${d}want)" ]; then echo right; else echo "WRONG $(basename $d): $got"; fi; }
export -f one; printf '%s\0' right/*/ | xargs -0 -P 6 -I{} bash -c 'one {}' > right.out
grep WRONG right.out; echo "$(grep -c ^right right.out) of $(wc -l < right.out | tr -d ' ') right"
