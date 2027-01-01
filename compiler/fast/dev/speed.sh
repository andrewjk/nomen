#!/bin/bash
# speed.sh [filter]: run time of the benches, made by nomenf (MODE="--release --c": through C) and by the current compiler through clang -O2 (best of 3)
cd "$(dirname "$0")/../build"; ulimit -s 65520; B=../../../bench
args() { case $1 in
 pidigits) echo 4000;; edigits) echo 100000;; fannkuch-redux) echo 10;; binarytrees) echo 16;; merkletrees) echo 15;; nsieve) echo 11;; lru) echo 1000 2000000;;
 knucleotide) echo $B/knucleotide_input.txt;; json-serde*) echo $B/sample.json 3000;; regex-redux) echo $B/25000_in;; nbody) echo 2000000;; spectral-norm) echo 1000;; mandelbrot) echo 1000;;
 components) echo 10000 500;; particles) echo 10000 500;; wordcount) echo 20000 50;; carts) echo 100000;; orders) echo 10000 100;; fibonacci) echo 38;; loops) echo 40;; levenshtein) echo abcdefghijklmnopqrstuvw bcdefabcdefghijklmnop xxabcabcdefghijklm;; esac; }
for n in fibonacci fannkuch-redux binarytrees merkletrees nsieve lru knucleotide json-serde json-serde-typed regex-redux nbody spectral-norm mandelbrot components particles wordcount carts orders loops pidigits edigits; do
 [[ $n == *$1* ]] || continue
 ./nomenf target $B/nomen/$n.nm -o new/$n ${MODE---release} --names > new/$n.log 2>&1 || { echo "$n fails"; continue; }
 python3 - $n $(args $n) <<'P'
import subprocess,sys,time,resource
n=sys.argv[1]; a=sys.argv[2:]
def t(p):
    best=9e9
    for _ in range(3):
        r0=resource.getrusage(resource.RUSAGE_CHILDREN).ru_utime; s=resource.getrusage(resource.RUSAGE_CHILDREN).ru_stime
        r=subprocess.run([p]+a,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=120)
        u=resource.getrusage(resource.RUSAGE_CHILDREN)
        best=min(best,u.ru_utime-r0+u.ru_stime-s)
    return best,r.returncode
x,c=t('new/'+n); y,d=t('ref/'+n)
print(f"{n:18} {x:7.3f} {y:7.3f}  {x/max(y,1e-4):5.2f}x {'' if c==d else 'exit %d %d'%(c,d)}",flush=True)
P
done
