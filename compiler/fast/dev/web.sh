#!/bin/bash
# web.sh [TO]: the compiler for a page, in build/web: itself as WebAssembly, the library in one file, and the worker that uses them.
cd "$(dirname "$0")/../build" || exit 1; ulimit -s 65520; to=${1:-web}; mkdir -p "$to"
./nomenf target ../src/main.nm --js --no-debug -o "$to/compiler.mjs" > "$to/log" 2>&1 || { grep -A4 Error "$to/log"; exit 1; }
rm "$to/log"; cp ../web/*.mjs "$to/"
node -e '
const fs = require("fs"), all = {};
for (const name of fs.readdirSync("target", { recursive: true }))
	if (/^(System\/.*\.nm|js_runtime\.mjs|js_names\.txt|package\.jsonc)$/.test(name) && !/^System\/Controls\//.test(name))
		all[`/target/${name}`] = fs.readFileSync(`target/${name}`, "utf8");
fs.writeFileSync(process.argv[1], JSON.stringify(all));' "$to/library.json"
for file in compiler.mjs library.json; do echo "$file: $(($(stat -f %z "$to/$file") / 1024)) KB, $(($(gzip -9 -c "$to/$file" | wc -c) / 1024)) KB compressed"; done
