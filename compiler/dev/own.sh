#!/bin/bash
# own.sh LIBRARY TO: the library that the compiler itself is compiled against: LIBRARY, with what only the compiler may use
# (library/own). Programs don't get that, as it reads and writes at any address.
set -e
from=$(cd "$1" && pwd); rm -rf "$2"; mkdir -p "$2"; to=$(cd "$2" && pwd)
cp -R "$from/System" "$to/System"; cp "$(dirname "$0")"/../library/own/*.nm "$to/System/"
for it in "$from"/*; do [ "${it##*/}" = System ] || ln -s "$it" "$to/"; done
