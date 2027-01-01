#!/bin/bash
# build.sh: the compiler, made by an earlier version of itself, and the library it compiles against. In build/: `nomenf`, and
# `target` with the library. The earlier version is, with the library that came with it, in the first of these that is there:
#   $NOMEN_FROM               a folder with `nomenf` or `bin/nomen-…`, and `target`: what the npm package has
#   build/from                what this made the last time that it went well
#   node_modules/nomen-lang   the released one
#   first.mjs.br              one as WebAssembly, which Node runs (dev/first.sh)
# That makes one from the sources, which makes the library and then itself, which has to make itself again exactly.
cd "$(dirname "$0")" || exit 1
ulimit -s 65520; mkdir -p build; B=$PWD/build
case $(uname -s)-$(uname -m) in Darwin-arm64) system=macos-arm64 ;; Darwin-*) system=macos-x64 ;; *-aarch64) system=linux-arm64 ;; *) system=linux-x64 ;; esac
for from in "$NOMEN_FROM" "$B/from" ../../node_modules/nomen-lang; do
	for it in "$from/nomenf" "$from/bin/nomen-$system"; do [ -x "$it" ] && [ -d "$from/target" ] && break 2; done
	it=
done
if [ -z "$it" ]; then # Without one, Node runs the compiler in first.mjs.br, with the library as it is here.
	from=$B/first; rm -rf "$from"; mkdir "$from"; it=$from/nomenf
	node -e 'const fs = require("fs"); fs.writeFileSync(process.argv[2], require("zlib").brotliDecompressSync(fs.readFileSync(process.argv[1])))' \
		first.mjs.br "$from/first.mjs" || exit 1
	printf '#!/bin/sh\nexec node "%s/first.mjs" "$@"\n' "$from" > "$it"; chmod +x "$it"; rm -f "$B/nomenf"
	./library.sh > "$B/library.out" 2>&1 || { tail -12 "$B/library.out"; exit 1; }
	cp -R "$B/target" "$from/target"
fi
make() { # COMPILER LIBRARY
	(cd "$B" && "$1" "$2" ../src/main.nm --release -o nomenf.new) > "$B/log" 2>&1 || { grep -a -A8 "^Error\|panic\|rror:" "$B/log" | head -${LINES_SHOWN:-60}; exit 1; }
}
it=$(cd "$(dirname "$it")" && pwd)/$(basename "$it"); from=$(cd "$from" && pwd)
dev/own.sh "$from/target" "$B/own" && make "$it" own && mv "$B/nomenf.new" "$B/nomenf"
cp docs/NOMEN_AGENTS.md "$B/"
./library.sh > "$B/library.out" 2>&1 || { tail -12 "$B/library.out"; exit 1; }
dev/own.sh "$B/target" "$B/own" || exit 1
make ./nomenf own && mv "$B/nomenf.new" "$B/nomenf"
make ./nomenf own
cmp "$B/nomenf" "$B/nomenf.new" || { echo "It doesn't make itself again exactly"; exit 1; }
# (Kept for the next time.)
rm -rf "$B/from.new"; mkdir "$B/from.new" && mv "$B/nomenf.new" "$B/from.new/nomenf" && cp -R "$B/target" "$B/from.new/target" &&
	rm -rf "$B/from" && mv "$B/from.new" "$B/from"
