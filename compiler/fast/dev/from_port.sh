#!/bin/bash
# from_port.sh: the first one, made by the port (`compiler/src`, built by compiler/tools/dev/build.sh), as build/from. Only needed
# until there is a release that build.sh can start from.
cd "$(dirname "$0")/../../.." || exit 1
W=$PWD/compiler/build/work; B=$PWD/compiler/fast/build; mkdir -p "$B/lib"
rm -rf "$B/lib/core" "$B/src"; cp -r core "$B/lib/core"; cp compiler/fast/core/System/Memory.nm "$B/lib/core/System/"
cp -r compiler/fast/src "$B/src"
printf '{\n\t"name": "Fast",\n\t"imports": { "System": "lib/core" },\n\t"entry": "src/main.nm"\n}\n' > "$B/package.jsonc"
ulimit -s 65520; rm -f "$B/nomenf"
NOMEN_SKIP_DEBUG=1 "$W/pall/compiler_o2" build ${MODE---release} --arch c --in "$B/src/main.nm" --out "$B/nomenf" > "$B/log" 2>&1
grep -a -A8 -E "Error|error:" "$B/log" | head -${LINES_SHOWN:-60}; [ -x "$B/nomenf" ]
mkdir -p "$B/from" && cp "$B/nomenf" "$B/from/" && { [ -d "$B/target" ] || compiler/fast/library.sh; } && rm -rf "$B/from/target" && cp -R "$B/target" "$B/from/target"
