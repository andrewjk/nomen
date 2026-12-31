#!/bin/bash
# bt.sh TEST: build a test and show where it crashes
cd "$(dirname "$0")/../build"; ./nomenf target tests/$1/src/main.nm -o t/bt --names > /dev/null && lldb -b -o run -k "bt 14" -k "register read x0 x1 x2 x8 x9 x16 x17" -k "disassemble -c 3" -k quit t/bt 2>&1 | grep -v "^(lldb)" | sed -n '/stop reason/,$p' | cut -c1-140 | head -${N:-22}
