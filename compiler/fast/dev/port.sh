#!/bin/bash
# port.sh: compile the port with nomenf
cd "$(dirname "$0")/../build"; /usr/bin/time -l ./nomenf target ../../src/main.nm -o t/port --times --names $@ > t/port.log 2>&1
grep "^Error" t/port.log | sed 's/[0-9]\{2,\}/N/g' | sort | uniq -c | sort -rn | head -${N:-30}; grep "us,\|tokens\|maximum res\|real\|panic\|  at " t/port.log
