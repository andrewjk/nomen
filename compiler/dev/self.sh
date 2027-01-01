#!/bin/bash
# self.sh: the compiler has to make itself again exactly, also through C (MODE=--c) and without optimising (MODE=)
cd "$(dirname "$0")/../build" && rm -rf t/self1 t/self2 && mkdir -p t/self1 t/self2; ulimit -s 65520
# (`clang` puts the name of what it makes into it, so that has to be the same too: each is made as t/nomen.)
make() {
	"$1" own ../src/main.nm $MODE -o t/nomen --times | tail -1 && mv t/nomen "$2/nomen"
}
make ./nomen t/self1 && make t/self1/nomen t/self2 > /dev/null || exit 1
cmp t/self1/nomen t/self2/nomen && echo "it makes itself"
