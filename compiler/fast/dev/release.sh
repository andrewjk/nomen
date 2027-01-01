#!/bin/bash
# release.sh [system…]: the compiler for every system it runs on, in build/release: macos-arm64, macos-x64, linux-arm64 and
# linux-x64. Those for x64 are made through C: with clang, and with zig for Linux.
cd "$(dirname "$0")/../build" || exit 1; ulimit -s 65520; mkdir -p release
make() {
	local to=release/nomen-$1
	case $1 in
	macos-arm64) ./nomenf target ../src/main.nm --macos --release -o $to ;;
	linux-arm64) ./nomenf target ../src/main.nm --linux --release -o $to ;;
	macos-x64) NOMEN_CC="clang -arch x86_64 -mmacosx-version-min=13.0" ./nomenf target ../src/main.nm --macos --c --release -o $to ;;
	linux-x64) NOMEN_CC="zig cc -target x86_64-linux-gnu.2.36 -s" ./nomenf target ../src/main.nm --linux --c --release -o $to ;;
	*) echo "no such system: $1"; return 1 ;;
	esac > release/$1.log 2>&1 && [ -x $to ] && echo "$1: $(($(stat -f %z $to) / 1024)) KB" || { echo "$1: failed"; grep -A4 "rror" release/$1.log | head -20; }
}
for system in ${@:-macos-arm64 macos-x64 linux-arm64 linux-x64}; do make $system & done; wait
