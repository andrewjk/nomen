#!/bin/bash
# js.sh TO: compile runtime_js.c to WebAssembly, and put it in TO/js_runtime.mjs with runtime_js.mjs. What both of them
# have for programs to call is in TO/js_names.txt.
cd "$(dirname "$0")" || exit 1
zig cc -target wasm32-freestanding -O2 -fno-builtin -mmultivalue -msimd128 -mbulk-memory -mnontrapping-fptoint \
	-Xclang -target-abi -Xclang experimental-mv -Wl,--no-entry -Wl,--export-table -Wl,--growable-table \
	-Wl,--export=__stack_pointer -Wl,--export=__heap_base -Wl,-z,stack-size=4194304 -s runtime_js.c -o "$1/js_runtime.wasm" || exit 1
node js.mjs "$1"
