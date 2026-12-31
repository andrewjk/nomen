#!/bin/bash
# self.sh: the fast compiler, built by itself: it has to make itself again, and the port, exactly as the one built by
# the port does
cd "$(dirname "$0")/../build"; mkdir -p t; rm -f t/self1 t/self2 t/port1 t/port2
./nomenf target ../src/main.nm $MODE -o t/self1 --times | tail -1 && ./t/self1 target ../src/main.nm $MODE -o t/self2 > /dev/null || exit 1
cmp t/self1 t/self2 && echo "it makes itself"
./nomenf target ../../src/main.nm $MODE -o t/port1 > t/self.log 2>&1 || { grep "^Error" t/self.log | sort | uniq -c | head -5; echo "THE PORT IS REFUSED"; exit 1; }
./t/self1 target ../../src/main.nm $MODE -o t/port2 --times | tail -1
cmp t/port1 t/port2 && echo "and the port"
