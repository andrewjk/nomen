#!/bin/bash
# self.sh: the compiler has to make itself again exactly, also through C (MODE=--c) and without optimising (MODE=)
cd "$(dirname "$0")/../build" && mkdir -p t && rm -f t/self1 t/self2; ulimit -s 65520
./nomen own ../src/main.nm $MODE -o t/self1 --times | tail -1 && ./t/self1 own ../src/main.nm $MODE -o t/self2 > /dev/null || exit 1
cmp t/self1 t/self2 && echo "it makes itself"
