#!/bin/bash
# dis.sh PROGRAM NAME: the code of the functions whose names contain NAME
otool -tvV "$1" | awk -v n="$2" '/:$/ {on = index($0, n) > 0} on' | head -${N:-120}
