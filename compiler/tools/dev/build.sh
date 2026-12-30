#!/bin/bash
# build.sh: build compiler/src (or $SRC) with the TypeScript CLI into pall/compiler_o2. About 10 minutes.
# `CHECK=1` checks the hand-written files, and those using owned lists, against stubs of the rest first. That takes
# longer than the build does, now that most files use them.
. "$(dirname "$0")/env.sh"
P=$W/pall; PARTS=8; ulimit -s 65520
package='{\n\t"name": "Compiler",\n\t"imports": { "System": "../../../../core" },\n\t"entry": "src/main.nm"\n}\n'
errors() { grep -a "^Error" -A6 "$1" | head -40; grep -a "error:" "$1" | head -20; }

if [ -n "$CHECK" ]; then
	python3 "$DEV/clichk.py"; printf "$package" > "$W/clichk/package.jsonc"
	bash "$DEV/cap.sh" 4000 node "$W/dist/index.mjs" check --in "$W/clichk/src/main.nm" > "$W/clichk.log" 2>&1
	errors "$W/clichk.log"
fi

# (The old binaries go first, so a build that fails can't be mistaken for a new one.)
mkdir -p "$P/stub"; rm -rf "$P/src" "$P/build" "$P/split" "$P/compiler_c" "$P/compiler_o2"
cp -r "${SRC:-compiler/src}" "$P/src"; printf "$package" > "$P/package.jsonc"
# The CLI's own clang is a stand-in: the generated C is compiled below, in parts, which needs less memory.
printf '#!/bin/bash\nwhile [ $# -gt 0 ]; do [ "$1" = -o ] && touch "$2" && chmod +x "$2"; shift; done\n' > "$P/stub/clang"
chmod +x "$P/stub/clang"
# `PORT=<binary>` builds it with a port that is known to write the same C, which takes half as long.
builder=(node --stack-size=60000 --max-old-space-size=6500 "$W/dist/index.mjs"); [ -n "$PORT" ] && builder=("$PORT")
(time PATH=$P/stub:$PATH NOMEN_SKIP_DEBUG=1 bash "$DEV/cap.sh" "${BUILD_CAP:-6500}" "${builder[@]}" \
	build --release --arch c --in "$P/src/main.nm" --out "$P/compiler_c") > "$P/build.log" 2>&1
errors "$P/build.log"; tail -4 "$P/build.log"
[ -f "$P/compiler_c" ] || exit 1
bash "$DEV/link_parts.sh" "$P/build" "$P/compiler_o2" $PARTS; tail -2 "$W/cap.log" | cut -c1-60
