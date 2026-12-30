#!/bin/bash
# round.sh: build, compare the samples, then have the port check its own source. About 10 minutes.
. "$(dirname "$0")/env.sh"; D=$DEV
bash $D/build.sh > $W/round.log 2>&1; tail -5 $W/round.log | cut -c1-200
[ -x $W/pall/compiler_o2 ] || { echo BUILD FAILED; exit 1; }
for a in aarch64 c js; do bash $D/compare.sh $a 2>&1 | tail -8; done
rm -rf $W/self/src; cp -r $W/new $W/self/src; cd $W/self
[ -n "$NO_SELF_CHECK" ] || NOMEN_POOLS=1 CAP=${CAP:-7500} bash ../../../tools/dev/watch.sh 15 check --in src/main.nm 2>&1 | cut -c1-120
if [ -z "$NO_SELF_BUILD" ]; then rm -rf out; mkdir -p out; PATH=$W/pall/stub:$PATH NOMEN_SKIP_DEBUG=1 NOMEN_POOLS=1 CAP=${CAP:-7500} bash $DEV/watch.sh 15 build --release --arch c --in src/main.nm --out out/compiler | cut -c1-120; fi
