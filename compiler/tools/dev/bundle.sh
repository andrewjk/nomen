#!/bin/bash
# bundle.sh: bundle the TypeScript CLI (dist/index.mjs) and emit_all.mts, so that they start quickly.
. "$(dirname "$0")/env.sh"
b() { node_modules/.bin/esbuild "$1" --bundle --platform=node --format=esm --log-level=error --outfile="$2" "${@:3}"; }
b cli/src/index.ts "$W/dist/index.mjs" --banner:js='import {createRequire as __cr} from "node:module"; const require=__cr(import.meta.url);'
b "$DEV/emit_all.mts" "$W/dist/emit_all.mjs"
cp -n cli/audit_runtime.c cli/trace_runtime.c "$W/" 2>/dev/null; true
