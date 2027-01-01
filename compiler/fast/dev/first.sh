#!/bin/bash
# first.sh: make first.mjs.br again: this compiler as WebAssembly, for Node, which build.sh starts from where there is no other. Only
# needed when it can't compile the sources or the library any more, and not once there is a release that can.
cd "$(dirname "$0")/../build" || exit 1; ulimit -s 65520
./nomenf own ../src/main.nm --js --no-debug -o first.mjs > first.log 2>&1 || { grep -A4 Error first.log; exit 1; }
node -e '
const fs = require("fs"), zlib = require("zlib"), { BROTLI_PARAM_LGWIN } = zlib.constants;
fs.writeFileSync("../first.mjs.br", zlib.brotliCompressSync(fs.readFileSync("first.mjs"), { params: { [BROTLI_PARAM_LGWIN]: 24 } }));'
echo "first.mjs.br: $(($(wc -c < ../first.mjs.br) / 1024)) KB"
